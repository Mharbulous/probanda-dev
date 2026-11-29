// time_review__save_evidence reading a whole day from the day-evidence store itself (decision 4 of
// docs/Plans/2026-11-11_bill-multi-device.md): a real day is about 1,900 consolidated lines, too many
// to pass inline. Every fixture is synthetic: no real matter, client or date of work.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { timecampingDataBulkUpsert } = await import("../build/timecamping/backend.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");
const { timeReviewSaveEvidence, timeReviewReadDay, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { timeReviewCompareDay } = await import("../build/time-review/fingerprint.js");
const { reviewDateClaim, reviewDateJudge } = await import("../build/time-pipeline/review-date.js");
const { timePipelineGet } = await import("../build/time-pipeline/backend.js");
const { captureId } = await import("../build/time-review/page.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { buildTimekeepingToolDefinitions } = await import("../build/schema-gen.js");

const DAY = "2030-03-04";
const FETCHED = "2030-03-05T01:00:00Z";

async function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-save-day-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const env = { ...process.env, APPDATA: appData };
  await timecampingDataMigrate(env);
  return { scratch, env, seams: { env } };
}

async function load(f, lines) {
  const path = join(f.scratch, `day-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  await timecampingDataBulkUpsert(path, f.env);
}

const fetchLog = (source, status) => ({
  table: "source_fetch_log",
  key: ["source_name", "local_date"],
  row: { source_name: source, local_date: DAY, status, row_count: 0, error_detail: null, fetched_at: FETCHED },
});

const pad = (n) => String(n).padStart(2, "0");

/** `count` captures a second apart from 15:00:00 UTC, each with its own window title, so no two
 * merge: one consolidated line each. */
function captures(count) {
  return Array.from({ length: count }, (_, i) => {
    const at = `${DAY}T${pad(15 + Math.floor(i / 3600))}:${pad(Math.floor(i / 60) % 60)}:${pad(i % 60)}Z`;
    return {
      table: "syncopaid_captures",
      key: ["native_id"],
      row: {
        native_id: at, captured_at: at, end_ts: null, local_date: DAY, process_name: "WINWORD",
        window_title: `Synthetic draft ${i}`, mouse_clicks: 0, keyboard_events: 1, screenshot_ref: `shot-${i}`,
        ocr_text: null, syncopaid_matter_id: null, syncopaid_matter_display: null,
        raw_payload: JSON.stringify({ id: `cap-${i}` }), fetched_at: FETCHED,
      },
    };
  });
}

test("a 1,900-line day saves from the date alone, and read_day returns it whole", async (t) => {
  const f = await fixture(t);
  await load(f, [...captures(1900), ...GATE_SOURCES.map((s) => fetchLog(s, s === "syncopaid_captures" ? "fetched" : "empty"))]);

  const saved = timeReviewSaveEvidence(DAY, undefined, undefined, f.seams);
  assert.equal(saved.status, "saved");
  assert.equal(saved.complete, true);
  assert.equal(saved.rows, 1900);

  const day = timeReviewReadDay(DAY, f.seams);
  assert.equal(day.evidence.rows.length, 1900);
  assert.deepEqual(
    day.evidence.sources,
    GATE_SOURCES.map((source) => ({ source, status: source === "syncopaid_captures" ? "fetched" : "empty" }))
  );
  const first = day.evidence.rows[0];
  assert.deepEqual(first, {
    source: "syncopaid_captures",
    kind: "line",
    ids: [first.ids[0]],
    count: 1,
    start: `${DAY}T15:00:00Z`,
    end: `${DAY}T15:00:00Z`,
    abuts: first.abuts,
    summary: "WINWORD: Synthetic draft 0",
    capture_ids: ["cap-0"],
  });
  assert.equal(day.evidence.rows[1899].summary, "WINWORD: Synthetic draft 1899");
  assert.equal(day.evidence.rows[1899].capture_ids[0], "cap-1899");
  // A block citing a member row id finds its capture's screenshot and reading.
  assert.equal(captureId(day.evidence, first.ids[0]), "cap-0");
  assert.equal(captureId(day.evidence, "cap-5"), "cap-5");
});

test("a day whose gate does not pass is refused and nothing is saved", async (t) => {
  const f = await fixture(t);
  await load(f, [...captures(3), ...GATE_SOURCES.filter((s) => s !== "sent_mail").map((s) => fetchLog(s, "fetched"))]);
  const refused = timeReviewSaveEvidence(DAY, undefined, undefined, f.seams);
  assert.deepEqual(refused, { status: "gate_violation", date: DAY, missing: ["sent_mail"] });
  assert.equal(timeReviewReadDay(DAY, f.seams).evidence, null);
});

test("standing facts are saved as fact rows, apart from the day's lines", async (t) => {
  const f = await fixture(t);
  const call = {
    table: "telus_calls",
    key: ["native_id"],
    row: {
      native_id: "c2030-03-01T09:00+16045550100", start_ts: "2030-03-01T17:00:00Z", end_ts: "2030-03-01T17:01:00Z",
      local_date: "2030-03-01", phone_number: "+16045550100", contact_name: "Synthetic Caller", action: "VoIP Call",
      action_result: "Call connected", result_description: "", duration_seconds: 60, raw_type: "phone_call",
      is_internal: false, raw_payload: "{}", fetched_at: FETCHED,
    },
  };
  await load(f, [call, ...captures(1), ...GATE_SOURCES.map((s) => fetchLog(s, "fetched"))]);
  const saved = timeReviewSaveEvidence(DAY, undefined, undefined, f.seams);
  assert.equal(saved.rows, 2);
  const [fact, line] = timeReviewReadDay(DAY, f.seams).evidence.rows;
  assert.deepEqual(fact, {
    source: "telus_calls",
    kind: "fact",
    detail: "seen 2030-03-01 to 2030-03-01 (1 calls)",
    summary: "+16045550100 = Synthetic Caller",
  });
  assert.equal(line.kind, "line");
});

test("sources and rows go together: one without the other is refused", async (t) => {
  const f = await fixture(t);
  assert.throws(() => timeReviewSaveEvidence(DAY, [], undefined, f.seams), /both sources and rows, or neither/);
  assert.throws(() => timeReviewSaveEvidence(DAY, undefined, [], f.seams), /both sources and rows, or neither/);
});

test("the tool asks only for the date", () => {
  const def = buildTimekeepingToolDefinitions().find((d) => d.name === "time_review__save_evidence");
  assert.deepEqual(def.inputSchema.required, ["date"]);
});

/** A TimeCamp entry as the store holds it, its raw payload being TimeCamp's own row. */
function tcEntry(n) {
  const raw = { id: `90000000${n}`, date: DAY, start_time: `0${n}:00:00`, end_time: `0${n}:30:00`, task_id: `T${n}`, description: `Synthetic note ${n}` };
  return {
    table: "timecamp_time_entries",
    key: ["native_id"],
    row: {
      native_id: raw.id, start_ts: `${DAY}T1${n}:00:00Z`, end_ts: `${DAY}T1${n}:30:00Z`, local_date: DAY, duration_seconds: 1800,
      timecamp_task_id: raw.task_id, task_display: `Synthetic task ${n}`, task_color: null, description: raw.description,
      billable: 1, locked: 0, raw_payload: JSON.stringify(raw), fetched_at: FETCHED,
    },
  };
}

/** The entry as TimeCamp's connector reports it now, in the form compare_day takes. */
const nowEntry = (n, extra = {}) => ({ id: `90000000${n}`, start: `0${n}:00:00`, end: `0${n}:30:00`, task: `T${n}`, note: `Synthetic note ${n}`, ...extra });

const blockCiting = (ref, n) => ({
  start: `0${n}:00`, end: `0${n}:30`, matter: "Synthetic Matter A", description: `Synthetic work ${n}`,
  matter_basis: "evidence_names_matter", bill_basis: [], evidence: [{ source: "timecamp_time_entries", ref }],
});

/** Two entries saved by date and judged: block 1 cites its line by position, as the reviewer does,
 * block 2 by the line's member row id. */
async function lineSavedJudgedDay(t) {
  const f = await fixture(t);
  await load(f, [tcEntry(1), tcEntry(2), ...GATE_SOURCES.map((s) => fetchLog(s, "fetched"))]);
  assert.equal(timeReviewSaveEvidence(DAY, undefined, undefined, f.seams).status, "saved");
  const rows = timeReviewReadDay(DAY, f.seams).evidence.rows;
  const at = (n) => rows.findIndex((r) => r.entries?.[0]?.id === `90000000${n}`);
  const claim = reviewDateClaim(DAY, "test:line-saved", f.seams);
  const blocks = [blockCiting(String(at(1)), 1), blockCiting(rows[at(2)].ids[0], 2)];
  assert.equal(timeReviewStageDay(DAY, claim.token, blocks, f.seams).status, "staged");
  assert.equal(reviewDateJudge(DAY, claim.token, f.seams).status, "judged");
  return { ...f, rows };
}

test("a day saved by date carries each line's TimeCamp entries and judges with their TimeCamp ids", async (t) => {
  const f = await lineSavedJudgedDay(t);
  const line = f.rows.find((r) => r.source === "timecamp_time_entries" && r.entries[0].id === "900000001");
  assert.deepEqual(line.entries, [{ id: "900000001", start: "01:00:00", end: "01:30:00", task: "T1", note: "Synthetic note 1" }]);
  const record = JSON.parse(timePipelineGet("item", `review_date:${DAY}`, f.env).value);
  assert.deepEqual(record.fingerprint.entries.map((e) => e.id), ["900000001", "900000002"]);
});

test("compare_day on a line-saved day: unchanged for the same entries, the citing block flagged for a changed one", async (t) => {
  const f = await lineSavedJudgedDay(t);
  assert.equal(timeReviewCompareDay(DAY, [nowEntry(1), nowEntry(2)], f.seams).status, "unchanged");
  for (const n of [1, 2]) {
    const g = n === 1 ? f : await lineSavedJudgedDay(t);
    const current = [1, 2].map((m) => (m === n ? nowEntry(m, { note: "Synthetic note changed" }) : nowEntry(m)));
    const result = timeReviewCompareDay(DAY, current, g.seams);
    assert.deepEqual([result.changed, result.flagged, result.new_blocks], [[`90000000${n}`], [`${DAY}:00${n}`], []]);
  }
});

test("a line saved before entries were kept is a clear error naming the date, never a crash on row 0", async (t) => {
  const f = await fixture(t);
  const old = { source: "timecamp_time_entries", kind: "line", ids: ["1"], count: 1, start: `${DAY}T11:00:00Z`, end: `${DAY}T11:30:00Z`, abuts: "", summary: "Synthetic task 1 [tracked 1800s]" };
  assert.equal(timeReviewSaveEvidence(DAY, GATE_SOURCES.map((source) => ({ source, status: "fetched" })), [old], f.seams).status, "saved");
  const claim = reviewDateClaim(DAY, "test:old-line", f.seams);
  assert.throws(() => reviewDateJudge(DAY, claim.token, f.seams), (e) => e.message.includes(DAY) && /save the day's evidence again/.test(e.message));
});
