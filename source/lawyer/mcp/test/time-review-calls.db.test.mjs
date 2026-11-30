// Time Review call blocks name the other party (docs/Plans/2026-11-29_time-review-call-numbers.md):
// a saved telus_calls line carries each call's number, direction and names, the card shows them in
// plain words, and a day saved before that reads them live. Every fixture is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { timecampingDataBulkUpsert } = await import("../build/timecamping/backend.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");
const { timeReviewSaveEvidence, timeReviewReadDay, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { reviewDateClaim } = await import("../build/time-pipeline/review-date.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { formatPhoneNumber, renderDayCards } = await import("../build/time-review/page.js");
const { readCallDetails } = await import("../build/time-review/day-read.js");
const { closeReviewPages, serveReviewPage } = await import("../build/time-review/server.js");

const DAY = "2030-04-02";
const OTHER_DAY = "2030-03-20";
const FETCHED = "2030-04-03T01:00:00Z";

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
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "coclerk-review-calls-")));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  const config = join(scratch, "probanda.json");
  writeFileSync(config, JSON.stringify({ case_data_root: root, page_ports: { timekeeping: await freePort() } }));
  const env = { ...process.env, COCLERK_CONFIG_PATH: config, COCLERK_TIMECAMPING_DB_PATH: join(root, "_practice", "timecamping.db") };
  t.after(async () => {
    await closeReviewPages();
    rmSync(scratch, { recursive: true, force: true });
  });
  return { scratch, env, seams: { env } };
}

function call(nativeId, date, startTs, number, seconds, provider, direction, contactName = "") {
  return {
    table: "telus_calls",
    key: ["native_id"],
    row: {
      native_id: nativeId, start_ts: startTs, end_ts: startTs, local_date: date, phone_number: number,
      contact_name: contactName, action: "", action_result: "answered", result_description: "", duration_seconds: seconds,
      raw_type: "phone_call", is_internal: 0, fetched_at: FETCHED,
      raw_payload: JSON.stringify({ direction, provider }),
    },
  };
}

const fetchLog = (source) => ({
  table: "source_fetch_log",
  key: ["source_name", "local_date"],
  row: { source_name: source, local_date: DAY, status: "fetched", row_count: 0, error_detail: null, fetched_at: FETCHED },
});

async function seedCalls(f) {
  await timecampingDataMigrate(f.env);
  const lines = [
    // Only the iPhone logged this call, so it has no name of its own; a carrier's log named the
    // same number on another day.
    call("i2030-04-02T09:00+16045550101", DAY, `${DAY}T16:00:00Z`, "+16045550101", 167, "iphone", "Incoming"),
    call("c2030-03-20T10:00+16045550101", OTHER_DAY, `${OTHER_DAY}T17:00:00Z`, "+16045550101", 60, "telus", "Outgoing", "Pat <Synthetic>"),
    call("i2030-04-02T11:00anonymous", DAY, `${DAY}T18:00:00Z`, "anonymous", 60, "iphone", "Incoming"),
    ...GATE_SOURCES.map(fetchLog),
  ];
  const path = join(f.scratch, "calls.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  await timecampingDataBulkUpsert(path, f.env);
}

function stage(f, blocks) {
  const claim = reviewDateClaim(DAY, "test:calls", f.seams);
  assert.equal(claim.status, "claimed");
  assert.equal(timeReviewStageDay(DAY, claim.token, blocks, f.seams).status, "staged");
}

const callBlock = (ref) => ({
  start: "09:00", end: "09:05", matter: "Synthetic Matter A", description: "Telephone call", matter_basis: "no_evidence",
  bill_basis: ["no_evidence"], evidence: [{ source: "telus_calls", ref }],
});

test("formatPhoneNumber spaces a North American number and leaves anything else as stored", () => {
  assert.equal(formatPhoneNumber("+16045550101"), "+1 604-555-0101");
  assert.equal(formatPhoneNumber("16045550101"), "+1 604-555-0101");
  assert.equal(formatPhoneNumber("+442071234567"), "+442071234567");
  assert.equal(formatPhoneNumber("10"), "10");
  assert.equal(formatPhoneNumber(null), null);
  assert.equal(formatPhoneNumber(""), null);
});

test("a saved telus_calls line carries each call's number, direction and the names its number goes by", async (t) => {
  const f = await device(t);
  await seedCalls(f);
  assert.equal(timeReviewSaveEvidence(DAY, undefined, undefined, f.seams).status, "saved");
  const lines = timeReviewReadDay(DAY, f.seams).evidence.rows.filter((r) => r.source === "telus_calls" && r.kind === "line");
  assert.equal(lines.length, 2);
  const [named, withheld] = lines;
  assert.match(named.summary, /^Incoming \+16045550101 \(answered, 167s\) \[iPhone\]$/);
  assert.deepEqual(named.calls, [
    { number: "+16045550101", direction: "Incoming", name: null, known_as: ["Pat <Synthetic>"], provider: "iphone", result: "answered", seconds: 167 },
  ]);
  assert.match(withheld.summary, /^Incoming withheld number /);
  assert.deepEqual(withheld.calls, [{ number: null, direction: "Incoming", name: null, known_as: [], provider: "iphone", result: "answered", seconds: 60 }]);
});

test("a call card shows the direction, the number as a link and the name, escaped", () => {
  const row = {
    source: "telus_calls", kind: "line", ids: ["1"], count: 1, start: `${DAY}T16:00:00Z`, end: `${DAY}T16:02:47Z`, abuts: "-",
    summary: "Incoming +16045550101 (answered, 167s) [iPhone]",
    calls: [{ number: "+16045550101", direction: "Incoming", name: null, known_as: ["Pat <Synthetic>"], provider: "iphone", result: "answered", seconds: 167 }],
  };
  const block = { kind: "block", id: `${DAY}:001`, date: DAY, ...callBlock("1"), flags: [], state: "flagged", links: [], staged_at: FETCHED };
  const [card] = renderDayCards(DAY, [block], { kind: "day_evidence", date: DAY, saved_at: FETCHED, sources: [], rows: [row] }, {}, null);
  assert.match(card.html, /<th>Call<\/th><td>Incoming call<\/td>/);
  assert.match(card.html, /<a href="tel:\+16045550101">\+1 604-555-0101<\/a>/);
  assert.match(card.html, /<th>Name<\/th><td>Pat &lt;Synthetic&gt;<\/td>/);
  assert.match(card.html, /answered, 2 min 47 s/);
  assert.match(card.html, /<th>Logged by<\/th><td>iPhone<\/td>/);
  assert.ok(!card.html.includes("<Synthetic>"));
  // The summary the reviewer saw stays on the card.
  assert.match(card.html, /Incoming \+16045550101 \(answered, 167s\) \[iPhone\]/);
});

test("a day saved before call details existed shows them, read live, on the served page", async (t) => {
  const f = await device(t);
  await seedCalls(f);
  const details = (await readCallDetails(DAY, f.env)) ?? new Map();
  const [callId] = [...details.entries()].find(([, c]) => c.number === "+16045550101");
  // An old save: the line as splice.sql printed it then, with no `calls`.
  const old = { source: "telus_calls", kind: "line", ids: [callId], count: 1, start: `${DAY}T16:00:00Z`, end: `${DAY}T16:02:47Z`, abuts: "-", summary: " (answered, 167s) [iPhone]" };
  const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
  assert.equal(timeReviewSaveEvidence(DAY, sources, [old], f.seams).status, "saved");
  stage(f, [callBlock(callId)]);

  const served = await serveReviewPage(undefined, f.env);
  const day = await (await fetch(`${served.url}day/${DAY}`)).json();
  const [card] = day.cards.map((c) => c.html);
  assert.match(card, /Incoming call/);
  assert.match(card, /\+1 604-555-0101/);
  assert.match(card, /Pat &lt;Synthetic&gt;/);
});

test("with no day-evidence database the call card still renders and says the details could not be read", async (t) => {
  const f = await device(t);
  assert.equal(await readCallDetails(DAY, f.env), null);
  const old = { source: "telus_calls", kind: "line", ids: ["7"], count: 1, start: `${DAY}T16:00:00Z`, end: `${DAY}T16:01:00Z`, abuts: "-", summary: " (answered, 60s) [iPhone]" };
  const sources = GATE_SOURCES.map((source) => ({ source, status: "fetched" }));
  assert.equal(timeReviewSaveEvidence(DAY, sources, [old], f.seams).status, "saved");
  stage(f, [callBlock("7")]);

  const served = await serveReviewPage(undefined, f.env);
  const day = await (await fetch(`${served.url}day/${DAY}`)).json();
  assert.equal(day.cards.length, 1);
  assert.match(day.cards[0].html, /Call details could not be read on this computer\./);
  assert.match(day.cards[0].html, /\(answered, 60s\) \[iPhone\]/);
});
