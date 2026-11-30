// The timecamp server's `entries` entry_ids and fields, and `update_entry` verify, against a stubbed TimeCamp.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { dispatchTimecampTool } from "../build/timecamp/tools.js";

const entry = (id, task_id, description, duration) => ({
  id, task_id, description, duration, user_id: "1", user_name: "Synthetic User", date: "2026-09-01",
  start_time: "09:00:00", end_time: "09:30:00", billable: 1, locked: "0",
});
let ROWS;
let calls;

const DIR = await mkdtemp(join(tmpdir(), "probanda-timecamp-entries-"));
after(() => rm(DIR, { recursive: true, force: true }));

function stub({ userStatus = 200, applyPut = true } = {}) {
  ROWS = [entry("101", "7", "", "1800"), entry("102", "8", "old", "600")];
  calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname.replace("/third_party/api/", "");
    calls.push(`${init.method} ${path}`);
    if (path === "user/") return new Response(JSON.stringify({ user_id: "1", display_name: "Synthetic User" }), { status: userStatus });
    if (init.method === "PUT") {
      const form = new URLSearchParams(init.body);
      const row = ROWS.find((r) => r.id === form.get("id"));
      if (applyPut && row) Object.assign(row, { task_id: form.get("task_id"), description: form.get("note") });
      return new Response(JSON.stringify({ entry_id: form.get("id"), task_id: form.get("task_id"), note: form.get("note") }), { status: 200 });
    }
    return new Response(JSON.stringify(ROWS), { status: 200 });
  };
}

async function call(name, args) {
  const result = await dispatchTimecampTool({ token: "fake" }, name, args);
  return { isError: result.isError, body: JSON.parse(result.content[0].text) };
}

const DAY = { from: "2026-09-01", to: "2026-09-01" };

test("entries with entry_ids returns only those entries, totals over them", async () => {
  stub();
  const { body } = await call("entries", { ...DAY, entry_ids: ["102"] });
  assert.deepEqual(body.rows, [ROWS[1]]);
  assert.equal(body.totals.seconds, 600);
});

test("entries with fields returns only those keys, totals still over whole rows", async () => {
  stub();
  const { body } = await call("entries", { ...DAY, fields: ["id", "description", "no_such_key"] });
  assert.deepEqual(body.rows, [{ id: "101", description: "" }, { id: "102", description: "old" }]);
  assert.equal(body.totals.seconds, 2400);
});

test("entry_ids and fields apply also to out_file", async () => {
  stub();
  const out_file = join(DIR, "rows.json");
  const { body } = await call("entries", { ...DAY, entry_ids: ["101"], fields: ["id", "task_id"], out_file });
  assert.equal(body.rows, undefined);
  assert.equal(body.count, 1);
  assert.deepEqual(JSON.parse(await readFile(out_file, "utf8")), [{ id: "101", task_id: "7" }]);
});

test("update_entry without verify is unchanged: one PUT, the echo and the re-read instruction", async () => {
  stub();
  const { body } = await call("update_entry", { entry_id: "101", task_id: "9", note: "Synthetic note" });
  assert.deepEqual(calls, ["PUT entries/"]);
  assert.deepEqual(body.sent, { entry_id: "101", task_id: "9", note: "Synthetic note" });
  assert.match(body.next, /Re-read/);
});

test("update_entry with verify checks status, sends, re-reads and reports a match", async () => {
  stub();
  const { body } = await call("update_entry", { entry_id: "101", task_id: "9", note: "Synthetic note", verify: true, date: "2026-09-01" });
  assert.deepEqual(calls, ["GET user/", "PUT entries/", "GET entries/"]);
  assert.deepEqual(body, { id: "101", start: "09:00:00", end: "09:30:00", task: "9", note: "Synthetic note", matches: true });
});

test("update_entry with verify reports matches false when the re-read differs", async () => {
  stub({ applyPut: false });
  const { body } = await call("update_entry", { entry_id: "102", task_id: "9", note: "new", verify: true, date: "2026-09-01" });
  assert.equal(body.matches, false);
  assert.equal(body.task, "8");
  assert.equal(body.note, "old");
});

test("update_entry with verify sends nothing when the status check fails or date is missing", async () => {
  stub({ userStatus: 401 });
  const refused = await call("update_entry", { entry_id: "101", task_id: "9", note: "n", verify: true, date: "2026-09-01" });
  assert.equal(refused.isError, true);
  assert.equal(refused.body.error.code, "timecamp_auth");
  assert.match(refused.body.error.message, /not sent/);
  assert.deepEqual(calls, ["GET user/"]);

  stub();
  const noDate = await call("update_entry", { entry_id: "101", task_id: "9", note: "n", verify: true });
  assert.equal(noDate.isError, true);
  assert.match(noDate.body.error.message, /update_entry\.date/);
  assert.deepEqual(calls, []);
});

test("update_entry with verify names the date when the entry is not on it", async () => {
  stub();
  const { isError, body } = await call("update_entry", { entry_id: "999", task_id: "9", note: "n", verify: true, date: "2026-09-01" });
  assert.equal(isError, true);
  assert.match(body.error.message, /entry 999 is not among 2026-09-01's entries/);
});
