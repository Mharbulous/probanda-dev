// Narrow reads for /timecamping's review loop: read_day of one block or as a summary, a wait_click
// that carries what an approve or correct needs, compare_day from the connector's rows file, and
// read_day's lines form as one line of the day a line. Every fixture is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { reviewDateClaim, reviewDateJudge } = await import("../build/time-pipeline/review-date.js");
const { timePipelineGet, timePipelineSet, timePipelineWriteIf } = await import("../build/time-pipeline/backend.js");
const { timeReviewReadDay, timeReviewSaveEvidence, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { citedEntryIds, timeReviewCompareDay } = await import("../build/time-review/fingerprint.js");
const { applyAct } = await import("../build/time-review/act.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { closeReviewPages, serveReviewPage, waitClick } = await import("../build/time-review/server.js");
const { replyText } = await import("../build/timekeeping-dispatch.js");

const DAY = "2030-06-03";

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function device(t) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-narrow-")));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  const config = join(scratch, "probanda.json");
  writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
  const env = { ...process.env, COCLERK_CONFIG_PATH: config };
  t.after(async () => {
    await closeReviewPages();
    rmSync(scratch, { recursive: true, force: true });
  });
  return { env, seams: { env }, scratch };
}

const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
const tcEntry = (id, n) => ({ id, start: `0${n}:00:00`, end: `0${n}:30:00`, task: "77", note: `Synthetic note ${n}` });
const rows = [
  { source: "timecamp_time_entries", kind: "line", ids: ["r1", "r2"], entries: [tcEntry("901", 1), tcEntry("902", 2)], summary: "Synthetic entries" },
  { source: "syncopaid_captures", kind: "line", ids: ["m1", "m2"], capture_ids: ["cap-a", "cap-b"], summary: "Synthetic window" },
  { source: "gcal_events", id: "e1", summary: "Synthetic call" },
];
const block = (n, extra = {}) => ({
  start: `0${n}:00`,
  end: `0${n}:30`,
  matter: "L0001",
  description: `Synthetic work ${n}`,
  matter_basis: "evidence_names_matter",
  bill_basis: [],
  evidence: [{ source: "gcal_events", ref: "e1" }],
  ...extra,
});

function stage(f) {
  assert.equal(timeReviewSaveEvidence(DAY, sources, rows, f.seams).status, "saved");
  const claim = reviewDateClaim(DAY, "test:narrow", f.seams);
  const blocks = [
    block(1, { evidence: [{ source: "timecamp_time_entries", ref: "r2" }, { source: "syncopaid_captures", ref: "m1" }] }),
    block(2, { bill_basis: ["staff_inferred"], evidence: [{ source: "timecamp_time_entries", ref: "0" }] }),
    block(3),
  ];
  assert.equal(timeReviewStageDay(DAY, claim.token, blocks, f.seams).status, "staged");
  const reading = { kind: "capture_reading", capture_id: "cap-a", read_at: "2030-06-03T18:00:00.000Z", reading: { on_screen: "A synthetic draft" }, answers: [] };
  timePipelineSet("item", "capture_reading:cap-a", JSON.stringify(reading), { expect_absent: true }, f.env);
  return claim.token;
}

test("read_day given a block gives that block, the rows it cites and its readings only", async (t) => {
  const f = await device(t);
  stage(f);
  const one = timeReviewReadDay(undefined, f.seams, undefined, undefined, `${DAY}:001`);
  assert.equal(one.date, DAY);
  assert.equal(one.block.id, `${DAY}:001`);
  assert.equal(one.clear, false);
  assert.deepEqual(one.rows.map((r) => [r.source, r.ref, r.row?.summary]), [
    ["timecamp_time_entries", "r2", "Synthetic entries"],
    ["syncopaid_captures", "m1", "Synthetic window"],
  ]);
  assert.deepEqual(Object.keys(one.readings), ["cap-a"]);
  assert.equal(one.readings["cap-a"].reading.on_screen, "A synthetic draft");
  assert.ok(!("evidence" in one) && !("blocks" in one));
  assert.deepEqual(timeReviewReadDay(DAY, f.seams, "rows", undefined, `${DAY}:001`), one);

  const none = timeReviewReadDay(undefined, f.seams, undefined, undefined, `${DAY}:003`);
  assert.deepEqual(none.readings, {});
  assert.throws(() => timeReviewReadDay(undefined, f.seams, undefined, undefined, `${DAY}:009`), /no block 2030-06-03:009 is staged/);
  assert.throws(() => timeReviewReadDay("2030-06-04", f.seams, undefined, undefined, `${DAY}:001`), /is not on 2030-06-04/);
  assert.throws(() => timeReviewReadDay(undefined, f.seams, "lines", undefined, `${DAY}:001`), /block takes no format/);
  assert.throws(() => timeReviewReadDay(undefined, f.seams, undefined, undefined, "001"), /block must be a block id/);
});

test("read_day as a summary gives clear, each block's id and state and the readings' keys, with no evidence", async (t) => {
  const f = await device(t);
  stage(f);
  assert.deepEqual(timeReviewReadDay(DAY, f.seams, "summary"), {
    date: DAY,
    clear: false,
    blocks: [
      { id: `${DAY}:001`, state: "auto_assigned" },
      { id: `${DAY}:002`, state: "flagged" },
      { id: `${DAY}:003`, state: "auto_assigned" },
    ],
    readings: ["cap-a"],
  });
});

test("an approve or correct click carries the block's matter, description, entry ids and staff mark", async (t) => {
  const f = await device(t);
  stage(f);
  const served = await serveReviewPage(undefined, f.env);
  const post = (body) => fetch(`${served.url}click`, { method: "POST", body: JSON.stringify(body) });
  const wait = () => waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "2000" });

  assert.equal((await post({ act: "approve", block: `${DAY}:001` })).status, 200);
  const first = await wait();
  assert.deepEqual([first.matter, first.description, first.entry_ids, first.staff_inferred], ["L0001", "Synthetic work 1", ["902"], false]);

  assert.equal((await post({ act: "correct", block: `${DAY}:002`, matter: "L0002", description: "Synthetic fix", start: "02:00", end: "02:30" })).status, 200);
  const second = await wait();
  assert.deepEqual([second.matter, second.description, second.entry_ids, second.staff_inferred], ["L0002", "Synthetic fix", ["901", "902"], true]);

  assert.equal((await post({ act: "approve", block: `${DAY}:003` })).status, 200);
  assert.deepEqual((await wait()).entry_ids, []);

  assert.equal((await post({ act: "write_off", block: `${DAY}:003`, reason: "Synthetic goodwill" })).status, 200);
  const off = await wait();
  assert.equal(off.act, "write_off");
  assert.ok(!("matter" in off) && !("entry_ids" in off));
});

test("a click whose block facts cannot be read still returns, without them and with block_facts_error", async (t) => {
  const f = await device(t);
  stage(f);
  // Corrupt the day's evidence below the store tools, which refuse to write it.
  const key = `day_evidence:${DAY}`;
  const { sha256 } = timePipelineGet("item", key, f.env);
  assert.ok(timePipelineWriteIf("item", key, "{not json", { expect_sha256: sha256 }, f.env).ok);
  const served = await serveReviewPage(undefined, f.env);
  assert.equal((await fetch(`${served.url}click`, { method: "POST", body: JSON.stringify({ act: "approve", block: `${DAY}:001` }) })).status, 200);
  const click = await waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "2000" });
  assert.equal(click.status, "clicked");
  assert.equal(click.block, `${DAY}:001`);
  assert.equal(typeof click.block_facts_error, "string");
  assert.ok(!("entry_ids" in click) && !("matter" in click));
  assert.equal((await waitClick({ ...f.env, COCLERK_TIME_REVIEW_WAIT_MS: "200" })).status, "pending");
});

test("entry ids are only ids that resolve to a TimeCamp entry, never the block's own reference", async (t) => {
  const f = await device(t);
  const other = "2030-06-05";
  const tc = "timecamp_time_entries";
  const legacy = [
    { source: tc, summary: "Synthetic row with no id" },
    { source: tc, kind: "line", ids: ["r7"], summary: "Synthetic line with no entries" },
    { source: tc, id: "555", summary: "Synthetic single entry" },
  ];
  assert.equal(timeReviewSaveEvidence(other, sources, legacy, f.seams).status, "saved");
  const cites = (date, ...refs) => citedEntryIds({ date, evidence: refs.map((ref) => ({ source: tc, ref })) }, f.seams);
  assert.deepEqual(cites(other, "r7"), []);
  assert.deepEqual(cites(other, "0"), []);
  assert.deepEqual(cites(other, "555"), ["555"]);
  assert.deepEqual(cites(other, "nowhere"), []);
  assert.deepEqual(cites("2030-06-09", "r1"), []);
});

test("compare_day reads the connector's rows file, by TimeCamp's own field names, for the date only", async (t) => {
  const f = await device(t);
  const token = stage(f);
  assert.equal(reviewDateJudge(DAY, token, f.seams).status, "judged");
  for (const n of [1, 2, 3]) applyAct("approve", `${DAY}:00${n}`, {}, f.seams);
  const raw = (e, extra = {}) => ({ id: e.id, task_id: e.task, start_time: e.start, end_time: e.end, description: e.note, user_id: "5", duration: "1800", date: DAY, ...extra });
  const file = (name, list) => {
    const path = join(f.scratch, name);
    writeFileSync(path, JSON.stringify(list));
    return path;
  };
  // A field named as the gather step names it does not outweigh TimeCamp's own; a row of another date is left out.
  const same = file("same.json", [raw(tcEntry("901", 1), { note: "stale" }), raw(tcEntry("902", 2)), raw(tcEntry("903", 3), { date: "2030-06-04" })]);
  assert.equal(timeReviewCompareDay(DAY, undefined, f.seams, same).status, "unchanged");

  const changed = file("changed.json", [raw(tcEntry("901", 1)), raw({ ...tcEntry("902", 2), note: "Synthetic note changed" })]);
  const result = timeReviewCompareDay(DAY, undefined, f.seams, changed);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.changed, ["902"]);

  assert.throws(() => timeReviewCompareDay(DAY, [], f.seams, same), /exactly one of entries and entries_file/);
  assert.throws(() => timeReviewCompareDay(DAY, undefined, f.seams), /exactly one of entries and entries_file/);
  assert.throws(() => timeReviewCompareDay(DAY, undefined, f.seams, "same.json"), /entries_file must be an absolute path/);
  assert.throws(() => timeReviewCompareDay(DAY, undefined, f.seams, file("bad.json", { id: 1 })), /not a list/);
});

test("read_day's lines form replies with one line of JSON, then each line of the day as it is", () => {
  const lines = ["DAY 2030-06-03 | lines 2 | chars 20", "SOURCES tc=\"x\"", "tc\t[r1]\t1"];
  const result = { date: DAY, clear: false, evidence: { sources: [{ source: "gcal_events", status: "fetched" }], lines }, blocks: [], readings: {} };
  const text = replyText("time_review__read_day", result);
  const [head, ...rest] = text.split("\n");
  assert.deepEqual(rest, lines);
  assert.deepEqual(JSON.parse(head), { date: DAY, clear: false, blocks: [], readings: {}, evidence: { sources: result.evidence.sources } });
  // Rows form, and every other tool, keep the indented JSON reply.
  const rows = { ...result, evidence: null };
  assert.equal(replyText("time_review__read_day", rows), JSON.stringify(rows, null, 2));
  assert.equal(replyText("time_review__wait_click", { status: "pending" }), JSON.stringify({ status: "pending" }, null, 2));
});

test("a day line holding a line break, or starting with a double quote, is sent JSON-encoded", () => {
  const lines = ["tc\t[r1]\tSynthetic\nsplit", "plain line", "tc\t[r2]\tcarriage\rreturn", "\"quoted start"];
  const text = replyText("time_review__read_day", { date: DAY, evidence: { sources: [], lines } });
  const [, ...rest] = text.split("\n");
  assert.equal(rest.length, lines.length);
  assert.equal(rest[1], "plain line");
  assert.deepEqual(rest.map((line, i) => (line === lines[i] ? line : JSON.parse(line))), lines);
});
