// timecamping_data__calls: a matter's calls matched through practice contacts on phone digits,
// the contacts it could not search, the dates no archive covers, and the no-matter mode.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startFakeCloud } from "./helpers/fake-cloud.mjs";

const { PracticeStore } = await import("../build/practice/store.js");
const writes = await import("../build/tools/practice/writes.js");
const contacts = await import("../build/tools/practice/contacts.js");
const { timecampingDataBulkUpsert, timecampingDataQuery } = await import("../build/timecamping/backend.js");
const { GATE_SOURCES } = await import("../build/time-review/sources.js");
const { timecampingCalls } = await import("../build/timecamping/calls.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");

function call(nativeId, date, number, extra = {}) {
  return {
    table: "telus_calls",
    key: ["native_id"],
    row: {
      native_id: nativeId, start_ts: `${date}T20:00:00Z`, end_ts: `${date}T20:12:18Z`, local_date: date,
      phone_number: number, contact_name: "", action: "VoIP Call", action_result: "Call connected",
      result_description: "", duration_seconds: 738, raw_type: "phone_call", is_internal: 0,
      raw_payload: JSON.stringify({ direction: "Outgoing" }), fetched_at: "2026-11-03T00:00:00Z", ...extra,
    },
  };
}

function covered(date, status = "fetched") {
  return {
    table: "source_fetch_log",
    key: ["source_name", "local_date"],
    row: { source_name: "telus_calls", local_date: date, status, row_count: 0, error_detail: null, fetched_at: "2026-11-03T00:00:00Z" },
  };
}

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "coclerk-timecamping-calls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const appData = join(dir, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(dir, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const cloud = await startFakeCloud(t);
  const env = { ...process.env, ...cloud.env, APPDATA: appData, COCLERK_DB_PATH: join(dir, `${randomUUID()}.db`) };
  await timecampingDataMigrate(env);
  const store = new PracticeStore(env);

  await writes.upsert_client_matter(store, { client_num: "C-1", name: "Client One", matt_num: "L101", file_number: "F-1" });
  await writes.upsert_client_matter(store, { client_num: "C-2", name: "Client Two", matt_num: "L102", file_number: "F-2" });
  const client = await contacts.upsert_contact(store, { entity: "person", name: "Dana Client", phones: ["604.555.0101"] });
  const counsel = await contacts.upsert_contact(store, { entity: "person", name: "Robin Counsel", phones: ["(604) 555-0102", "1-604-555-0103"] });
  const nophone = await contacts.upsert_contact(store, { entity: "person", name: "Sam Nophone" });
  const stranger = await contacts.upsert_contact(store, { entity: "person", name: "Other Matter", phones: ["604-555-0104"] });
  await contacts.upsert_matter_role(store, { matt_num: "L101", contact_id: client.contact_id, role: "client" });
  await contacts.upsert_matter_role(store, { matt_num: "L101", contact_id: counsel.contact_id, role: "opposing_counsel" });
  await contacts.upsert_matter_role(store, { matt_num: "L101", contact_id: nophone.contact_id, role: "witness" });
  await contacts.upsert_matter_role(store, { matt_num: "L102", contact_id: stranger.contact_id, role: "client" });

  const ingest = join(dir, "calls.jsonl");
  const lines = [
    call("c2026-05-28T13:08+16045550101", "2026-05-28", "+16045550101"),
    call("c2026-05-28T13:09+16045550101", "2026-05-28", "+16045550101", {
      action_result: "Missed", duration_seconds: 0, raw_payload: JSON.stringify({ direction: "Incoming" }),
    }),
    call("c2026-05-28T14:00+16045550103", "2026-05-28", "+16045550103", { contact_name: "R Counsel" }),
    call("c2026-05-29T10:00+16045550104", "2026-05-29", "+16045550104"),
    call("c2026-05-29T11:00+16045550105", "2026-05-29", "+16045550105", { raw_payload: "{}" }),
    call("c2026-05-29T12:00anonymous", "2026-05-29", "anonymous"),
    call("c2026-05-29T12:30+10", "2026-05-29", "10", { is_internal: 1 }),
    covered("2026-05-28"),
    covered("2026-05-29", "empty"),
    covered("2026-05-30", "skipped"),
  ];
  writeFileSync(ingest, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  await timecampingDataBulkUpsert(ingest, env);
  return { store, env, client, counsel, nophone, stranger, appData, root };
}

function recordService(appData, root, service) {
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  writeFileSync(join(appData, "Probanda", "probanda.json"), JSON.stringify({
    case_data_root: root,
    time_tracking: { sources: [{ id: "acme", type: "telephony", enabled: true, service }, { id: "gcal", type: "calendar", service: [{ from: "2000-01-01", to: null }] }] },
  }));
}

test("each call names its provider, Telus when its payload names none, and its source file", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-29", to: "2026-05-29", numbers: ["6045550105"] }, store, env);
  assert.deepEqual(result.calls.map((c) => [c.provider, c.source_file]), [["telus", null]]);
});

test("dates outside every telephony source's service are no-provider dates, not uncovered", async (t) => {
  const { store, env, appData, root } = await setup(t);
  recordService(appData, root, [{ from: "2026-05-01", to: "2026-05-30" }, { from: "2026-06-01", to: null }]);
  const result = await timecampingCalls({ from: "2026-05-28", to: "2026-06-02", matter: "L101" }, store, env);
  assert.deepEqual(result.uncovered_dates, ["2026-05-30", "2026-06-01", "2026-06-02"]);
  assert.deepEqual(result.no_provider_dates, ["2026-05-31"]);
});

test("with no service dates recorded every date counts as served", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-30", to: "2026-05-31", matter: "L101" }, store, env);
  assert.deepEqual(result.no_provider_dates, []);
});

test("a matter's calls match its contacts' numbers across formats, with every outcome", async (t) => {
  const { store, env, client, counsel, nophone } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-28", to: "2026-05-29", matter: "L101" }, store, env);
  assert.deepEqual(result.calls.map((c) => [c.date, c.time, c.direction, c.duration_seconds, c.action_result, c.number]), [
    ["2026-05-28", "13:08", "Outgoing", 738, "Call connected", "+16045550101"],
    ["2026-05-28", "13:09", "Incoming", 0, "Missed", "+16045550101"],
    ["2026-05-28", "14:00", "Outgoing", 738, "Call connected", "+16045550103"],
  ]);
  assert.deepEqual(result.calls[0].contacts, [{ contact_id: client.contact_id, name: "Dana Client", role: "client", matt_num: "L101" }]);
  assert.equal(result.calls[2].contact_name, "R Counsel");
  assert.equal(result.calls[2].contacts[0].contact_id, counsel.contact_id);
  assert.deepEqual(result.contacts_without_phone, [{ contact_id: nophone.contact_id, name: "Sam Nophone", role: "witness" }]);
  assert.deepEqual([...result.numbers_searched].sort(), ["6045550101", "6045550102", "6045550103"]);
  assert.deepEqual(result.uncovered_dates, []);
});

test("numbers from an intake form are searched alongside the matter's contacts", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-29", to: "2026-05-29", matter: "L101", numbers: ["604 555 0105"] }, store, env);
  assert.deepEqual(result.calls.map((c) => [c.number, c.direction, c.contacts]), [["+16045550105", null, []]]);
  assert.ok(result.numbers_searched.includes("6045550105"));
});

test("a date no archive read is uncovered, and a skipped date is not covered", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-28", to: "2026-06-01", matter: "L101" }, store, env);
  assert.deepEqual(result.uncovered_dates, ["2026-05-30", "2026-05-31", "2026-06-01"]);
});

test("without a matter every call returns, each with its contacts and their matters", async (t) => {
  const { store, env, stranger } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-29", to: "2026-05-29" }, store, env);
  assert.deepEqual(result.calls.map((c) => c.number), ["+16045550104", "+16045550105", "anonymous", "10"]);
  assert.deepEqual(result.calls[0].contacts, [{ contact_id: stranger.contact_id, name: "Other Matter", role: "client", matt_num: "L102" }]);
  assert.deepEqual(result.calls[3].contacts, [], "an extension never matches a contact");
  assert.deepEqual(result.contacts_without_phone, []);
});

test("without a matter, numbers narrow the result", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-28", to: "2026-05-29", numbers: ["6045550105"] }, store, env);
  assert.deepEqual(result.calls.map((c) => c.number), ["+16045550105"]);
});

// --- the iPhone: pairing with a carrier twin, and its own coverage --------------------------------

function phoneCall(nativeId, startTs, number, seconds, provider, direction) {
  const date = startTs.slice(0, 10);
  return {
    table: "telus_calls",
    key: ["native_id"],
    row: {
      native_id: nativeId, start_ts: startTs, end_ts: startTs, local_date: date, phone_number: number,
      contact_name: "", action: "", action_result: "answered", result_description: "", duration_seconds: seconds,
      raw_type: "phone_call", is_internal: 0, fetched_at: "2026-11-29T00:00:00Z",
      raw_payload: JSON.stringify({ direction, provider, source_file: `${provider}-file` }),
    },
  };
}

function coverage(source, date) {
  return { ...covered(date), row: { ...covered(date).row, source_name: source } };
}

async function load(dir, env, lines) {
  const path = join(dir, `${randomUUID()}.jsonl`);
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  await timecampingDataBulkUpsert(path, env);
}

function registry(appData, root, sources) {
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  writeFileSync(join(appData, "Probanda", "probanda.json"), JSON.stringify({ case_data_root: root, time_tracking: { sources } }));
}

const ROGERS = { id: "rogers", type: "telephony", service: [{ from: "2026-09-05", to: null }] };
const IPHONE = { id: "iphone", type: "telephony", service: [{ from: "2026-10-01", to: null }] };

test("a forwarded call shows once, as the carrier's call marked as also on the iPhone", async (t) => {
  const { store, env, appData, root } = await setup(t);
  await load(appData, env, [
    phoneCall("c2026-10-06T09:00+16045550101@rogers", "2026-10-06T16:00:00Z", "+16045550101", 300, "rogers", "Incoming"),
    phoneCall("i2026-10-06T09:01+16045550101", "2026-10-06T16:01:30Z", "+16045550101", 330, "iphone", "Incoming"),
    // Starts 3 minutes after the carrier call: no twin, shown as itself.
    phoneCall("i2026-10-06T10:03+16045550102", "2026-10-06T17:03:00Z", "+16045550102", 60, "iphone", "Incoming"),
    phoneCall("c2026-10-06T10:00+16045550102@rogers", "2026-10-06T17:00:00Z", "+16045550102", 60, "rogers", "Incoming"),
    // Durations 90 seconds apart: no twin.
    phoneCall("c2026-10-06T11:00+16045550103@rogers", "2026-10-06T18:00:00Z", "+16045550103", 100, "rogers", "Incoming"),
    phoneCall("i2026-10-06T11:00+16045550103", "2026-10-06T18:00:10Z", "+16045550103", 190, "iphone", "Incoming"),
    // An outgoing iPhone call never pairs.
    phoneCall("c2026-10-06T12:00+16045550104@rogers", "2026-10-06T19:00:00Z", "+16045550104", 60, "rogers", "Outgoing"),
    phoneCall("i2026-10-06T12:00+16045550104", "2026-10-06T19:00:00Z", "+16045550104", 60, "iphone", "Outgoing"),
  ]);
  registry(appData, root, [ROGERS, IPHONE]);
  const result = await timecampingCalls({ from: "2026-10-06", to: "2026-10-06" }, store, env);
  assert.deepEqual(result.calls.map((c) => [c.provider, c.time, c.number, c.also_on_iphone ?? false]), [
    ["rogers", "09:00", "+16045550101", true],
    ["rogers", "10:00", "+16045550102", false],
    ["iphone", "10:03", "+16045550102", false],
    ["rogers", "11:00", "+16045550103", false],
    ["iphone", "11:00", "+16045550103", false],
    ["rogers", "12:00", "+16045550104", false],
    ["iphone", "12:00", "+16045550104", false],
  ]);
  assert.equal(result.calls[0].pair_flag, undefined);
  assert.equal(result.calls[0].native_id, undefined, "a timeline-only column stays out of the read");
});

test("a carrier call with no direction pairs, the nearest start wins, and a tie or a withheld caller is flagged", async (t) => {
  const { store, env, appData, root } = await setup(t);
  await load(appData, env, [
    phoneCall("c2026-10-07T09:00+16045550101", "2026-10-07T16:00:00Z", "+16045550101", 120, "telus", null),
    phoneCall("c2026-10-07T09:01+16045550101", "2026-10-07T16:01:00Z", "+16045550101", 120, "telus", null),
    phoneCall("i2026-10-07T09:01+16045550101", "2026-10-07T16:01:10Z", "+16045550101", 120, "iphone", "Incoming"),
    phoneCall("c2026-10-07T10:00+16045550102", "2026-10-07T17:00:00Z", "+16045550102", 60, "telus", "Incoming"),
    phoneCall("c2026-10-07T10:02+16045550102", "2026-10-07T17:02:00Z", "+16045550102", 60, "telus", "Incoming"),
    phoneCall("i2026-10-07T10:01+16045550102", "2026-10-07T17:01:00Z", "+16045550102", 60, "iphone", "Incoming"),
    phoneCall("c2026-10-07T11:00anonymous", "2026-10-07T18:00:00Z", "anonymous", 60, "telus", "Incoming"),
    phoneCall("i2026-10-07T11:00anonymous", "2026-10-07T18:00:20Z", "anonymous", 60, "iphone", "Incoming"),
  ]);
  registry(appData, root, [IPHONE, { id: "telus", type: "telephony", service: [{ from: "2020-01-01", to: null }] }]);
  const result = await timecampingCalls({ from: "2026-10-07", to: "2026-10-07" }, store, env);
  assert.deepEqual(result.calls.map((c) => [c.provider, c.time, c.also_on_iphone ?? false, c.pair_flag ?? null]), [
    ["telus", "09:00", false, null],
    ["telus", "09:01", true, null],
    ["telus", "10:00", true, "ambiguous"],
    ["telus", "10:02", true, "ambiguous"],
    ["telus", "11:00", true, "withheld"],
  ]);
});

test("an uncovered date inside the iPhone's service dates is uncovered, and outside them only the carrier counts", async (t) => {
  const { store, env, appData, root } = await setup(t);
  await load(appData, env, [
    ...["2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02"].map((d) => coverage("telus_calls", d)),
    coverage("telus_calls:iphone", "2026-10-01"),
    // An iPhone line before forwarding began counts for nothing.
    coverage("telus_calls:iphone", "2026-09-29"),
  ]);
  registry(appData, root, [ROGERS, IPHONE]);
  const result = await timecampingCalls({ from: "2026-09-29", to: "2026-10-03" }, store, env);
  assert.deepEqual(result.uncovered_dates, ["2026-10-02", "2026-10-03"]);
  assert.deepEqual(result.uncovered_by_provider, { iphone: ["2026-10-02", "2026-10-03"], rogers: ["2026-10-03"] });
  assert.deepEqual(result.no_provider_dates, []);
  assert.deepEqual(result.unserved_dates, { telus_calls: [], "telus_calls:iphone": ["2026-09-29", "2026-09-30"] });
});

test("with no service dates recorded, the iPhone is never required", async (t) => {
  const { store, env } = await setup(t);
  const result = await timecampingCalls({ from: "2026-05-28", to: "2026-05-29" }, store, env);
  assert.deepEqual(result.uncovered_dates, []);
  assert.deepEqual(result.uncovered_by_provider, {});
  assert.deepEqual(result.unserved_dates, { telus_calls: [], "telus_calls:iphone": ["2026-05-28", "2026-05-29"] });
});

test("timeline_file writes the paired calls as bulk-apply set lines, and refuses a matter or an existing file", async (t) => {
  const { store, env, appData, root } = await setup(t);
  await load(appData, env, [
    phoneCall("c2026-10-06T09:00+16045550101@rogers", "2026-10-06T16:00:00Z", "+16045550101", 300, "rogers", "Incoming"),
    phoneCall("i2026-10-06T09:01+16045550101", "2026-10-06T16:01:30Z", "+16045550101", 330, "iphone", "Incoming"),
  ]);
  registry(appData, root, [ROGERS, IPHONE]);
  const file = join(appData, "timeline", "calls.jsonl");
  const result = await timecampingCalls({ from: "2026-10-06", to: "2026-10-06", timeline_file: file }, store, env);
  assert.equal(result.timeline_rows, 1);
  const lines = readFileSync(file, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.op, l.key]), [["set", "activity:rogers:c2026-10-06T09:00+16045550101@rogers"]]);
  const value = JSON.parse(lines[0].value);
  assert.equal(value.source, "rogers");
  assert.equal(value.raw_payload.also_on_iphone, true);
  await assert.rejects(timecampingCalls({ from: "2026-10-06", to: "2026-10-06", timeline_file: file }, store, env), /already exists/);
  await assert.rejects(
    timecampingCalls({ from: "2026-10-06", to: "2026-10-06", matter: "L101", timeline_file: join(appData, "x.jsonl") }, store, env),
    /leave out matter/
  );
});

test("splice.sql pairs the day's calls exactly as the calls tool does", async (t) => {
  const { store, env, appData, root } = await setup(t);
  const day = "2026-10-07";
  await load(appData, env, [
    phoneCall("c2026-10-07T09:00+16045550101", "2026-10-07T16:00:00Z", "+16045550101", 120, "telus", null),
    phoneCall("c2026-10-07T09:01+16045550101", "2026-10-07T16:01:00Z", "+16045550101", 120, "telus", null),
    phoneCall("i2026-10-07T09:01+16045550101", "2026-10-07T16:01:10Z", "+16045550101", 120, "iphone", "Incoming"),
    phoneCall("c2026-10-07T10:00+16045550102", "2026-10-07T17:00:00Z", "+16045550102", 60, "telus", "Incoming"),
    phoneCall("c2026-10-07T10:02+16045550102", "2026-10-07T17:02:00Z", "+16045550102", 60, "telus", "Incoming"),
    phoneCall("i2026-10-07T10:01+16045550102", "2026-10-07T17:01:00Z", "+16045550102", 60, "iphone", "Incoming"),
    phoneCall("c2026-10-07T11:00anonymous", "2026-10-07T18:00:00Z", "anonymous", 60, "telus", "Incoming"),
    phoneCall("i2026-10-07T11:00anonymous", "2026-10-07T18:00:20Z", "anonymous", 60, "iphone", "Incoming"),
    phoneCall("c2026-10-07T12:00+16045550103", "2026-10-07T19:00:00Z", "+16045550103", 100, "telus", "Incoming"),
    phoneCall("i2026-10-07T12:00+16045550103", "2026-10-07T19:00:10Z", "+16045550103", 190, "iphone", "Incoming"),
    phoneCall("i2026-10-07T13:00+16045550104", "2026-10-07T20:00:00Z", "+16045550104", 60, "iphone", "Outgoing"),
    // Two iPhone calls choose one carrier call: the nearer pairs, and the answered redial the
    // carrier did not log stays.
    phoneCall("c2026-10-07T14:00+16045550105", "2026-10-07T21:00:00Z", "+16045550105", 0, "telus", "Incoming"),
    phoneCall("i2026-10-07T14:00+16045550105", "2026-10-07T21:00:05Z", "+16045550105", 0, "iphone", "Incoming"),
    phoneCall("i2026-10-07T14:01+16045550105", "2026-10-07T21:01:00Z", "+16045550105", 45, "iphone", "Incoming"),
    ...GATE_SOURCES.map((source) => coverage(source, day)),
  ]);
  registry(appData, root, [IPHONE, { id: "telus", type: "telephony", service: [{ from: "2020-01-01", to: null }] }]);
  const tool = (await timecampingCalls({ from: day, to: day }, store, env)).calls;
  const ids = new Map(timecampingDataQuery("SELECT id, native_id FROM telus_calls", [], env).rows.map((r) => [String(r.id), r.native_id]));
  const splice = readFileSync(new URL("../../../skills/timecamping-data/references/splice.sql", import.meta.url), "utf-8");
  const lines = timecampingDataQuery(splice, [day], env).rows.map((r) => r.line).filter((l) => l.startsWith("tc\t"));
  const fromSplice = lines.map((line) => {
    const [, members, , , , , summary] = line.split("\t");
    const mark = /\[also on iPhone(, withheld caller|, ambiguous twin)?\]/.exec(summary);
    const flag = mark?.[1] === ", withheld caller" ? "withheld" : mark?.[1] === ", ambiguous twin" ? "ambiguous" : null;
    return [ids.get(members.slice(1, -1)), Boolean(mark), flag];
  }).sort();
  const nativeIds = new Map(timecampingDataQuery("SELECT native_id, substr(native_id, 13, 5) AS time, coalesce(json_extract(raw_payload, '$.provider'), 'telus') AS provider FROM telus_calls", [], env)
    .rows.map((r) => [`${r.provider}${r.time}`, r.native_id]));
  const fromTool = tool.map((c) => [nativeIds.get(`${c.provider}${c.time}`), c.also_on_iphone ?? false, c.pair_flag ?? null]).sort();
  assert.equal(fromTool.length, 10);
  assert.ok(tool.some((c) => c.provider === "iphone" && c.time === "14:01"), "the redial the carrier did not log is shown");
  assert.ok(!tool.some((c) => c.provider === "iphone" && c.time === "14:00"), "the nearer iPhone call is paired");
  assert.deepEqual(fromSplice, fromTool);
  assert.ok(lines.some((l) => l.endsWith("[iPhone]")), "an unpaired iPhone call is marked as the iPhone's");
});

test("a tc line names the call's direction and its number, with a carrier's name before the number", async (t) => {
  const { env, appData } = await setup(t);
  const day = "2026-10-08";
  const named = phoneCall("c2026-10-08T10:00+16045550172", "2026-10-08T17:00:00Z", "+16045550172", 540, "telus", "Outgoing");
  named.row.contact_name = "Jesse Marlowe";
  await load(appData, env, [
    phoneCall("i2026-10-08T09:00+16045550101", "2026-10-08T16:00:00Z", "+16045550101", 167, "iphone", "Incoming"),
    named,
    phoneCall("c2026-10-08T11:00+16045550103", "2026-10-08T18:00:00Z", "+16045550103", 0, "telus", null),
    phoneCall("i2026-10-08T12:00anonymous", "2026-10-08T19:00:00Z", "anonymous", 60, "iphone", "Incoming"),
    ...GATE_SOURCES.map((source) => coverage(source, day)),
  ]);
  const splice = readFileSync(new URL("../../../skills/timecamping-data/references/splice.sql", import.meta.url), "utf-8");
  const summaries = timecampingDataQuery(splice, [day], env).rows.map((r) => r.line).filter((l) => l.startsWith("tc\t"))
    .map((line) => line.split("\t").slice(6).join("\t"));
  assert.deepEqual(summaries, [
    "Incoming +16045550101 (answered, 167s) [iPhone]",
    "Outgoing Jesse Marlowe +16045550172 (answered, 540s)",
    "+16045550103 (answered, 0s)",
    "Incoming withheld number (answered, 60s) [iPhone]",
  ]);
});

test("a bad range and an unknown matter are refused", async (t) => {
  const { store, env } = await setup(t);
  await assert.rejects(timecampingCalls({ from: "2026-06-01", to: "2026-05-01" }, store, env), /from and to/);
  await assert.rejects(timecampingCalls({ from: "May 1", to: "2026-05-01" }, store, env), /from and to/);
  await assert.rejects(timecampingCalls({ from: "2026-05-01", to: "2026-05-02", matter: "L999" }, store, env), /No matter matched/);
});
