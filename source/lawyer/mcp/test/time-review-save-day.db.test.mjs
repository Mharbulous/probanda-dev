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
const { timeReviewSaveEvidence, timeReviewReadDay } = await import("../build/time-review/tools.js");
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
