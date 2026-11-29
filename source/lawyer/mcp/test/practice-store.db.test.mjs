// practice.db as one generic kv_store (docs/Plans/2026-10-14_practice-db-conversion.md, "Local
// storage"), through the real host-Python SQLite helper and a fake Probanda's Cloud: the file
// holds no other table, a file in the old format is refused naming its migration, and a write the
// cloud saved but practice.db did not apply is kept there and replayed.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startFakeCloud } from "./helpers/fake-cloud.mjs";

const { callTool, createDispatchContext } = await import("../build/index.js");
const { kvStoreDir } = await import("../build/kv/backend.js");
const { freshSubmissionDb } = await import("./helpers/template-db.mjs");

function runPython(script, dbPath) {
  const python = process.env.COCLERK_PYTHON || "python";
  const result = spawnSync(python, ["-c", script, dbPath], { encoding: "utf-8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

async function practice(t) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-practice-store-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const dbPath = join(scratch, `practice-${randomUUID()}.db`);
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  const deviceId = "device-a";
  writeFileSync(join(appData, "Probanda", "probanda.json"), JSON.stringify({ device_id: deviceId, device_name: "PC-A" }));
  const deviceDbPath = join(kvStoreDir(dbPath), `${deviceId}.db`);
  const cloud = await startFakeCloud(t);
  const env = { ...process.env, ...cloud.env, APPDATA: appData, COCLERK_DB_PATH: dbPath };
  const context = await createDispatchContext(env);
  return { dbPath, deviceDbPath, env, cloud, context };
}

const tables = (dbPath) => JSON.parse(runPython(
  "import json, sqlite3, sys; print(json.dumps(sorted(r[0] for r in sqlite3.connect(sys.argv[1]).execute(\"SELECT name FROM sqlite_master WHERE type = 'table'\"))))",
  dbPath
));
const namespaces = (dbPath) => JSON.parse(runPython(
  "import json, sqlite3, sys; print(json.dumps(sorted(r[0] for r in sqlite3.connect(sys.argv[1]).execute(\"SELECT DISTINCT namespace FROM kv_store WHERE namespace <> char(0) || 'tombstone'\"))))",
  dbPath
));

test("practice.db holds only kv_store, under the item, meta and pending namespaces", async (t) => {
  const { dbPath, deviceDbPath, cloud, context } = await practice(t);
  await callTool(context, "practice_data__upsert_client_matter", { client_num: "C-1", name: "Acme Co", matt_num: "L100" });
  await callTool(context, "practice_data__upsert_task", { matt_num: "L100", task_type: "client", description: "Settle it" });
  assert.equal(existsSync(dbPath), false, "writes land only in this device's file, never the legacy single file");
  assert.deepEqual(tables(deviceDbPath), ["kv_store"]);
  assert.deepEqual(namespaces(deviceDbPath), ["item", "meta"], "no write is left pending");

  cloud.mode = "sync-down";
  await assert.rejects(callTool(context, "practice_data__upsert_task", { matt_num: "L100", task_type: "admin", description: "File it" }), /saved this write/);
  assert.deepEqual(namespaces(deviceDbPath), ["item", "meta", "pending"]);
  assert.deepEqual(tables(deviceDbPath), ["kv_store"]);

  const status = await callTool(context, "practice_data__config_status", {});
  assert.equal(status.pending_writes, 1);
  assert.equal(status.cloud_credential, "present");

  cloud.mode = "ok";
  const open = await callTool(context, "practice_data__open_tasks", {});
  assert.deepEqual(open.rows.map((row) => row.description).sort(), ["File it", "Settle it"]);
  assert.equal(open.replayed_writes.length, 1);
  assert.equal(open.replayed_writes[0].tool, "upsert_task");
  assert.deepEqual(namespaces(deviceDbPath), ["item", "meta"]);
});

test("an unreachable cloud leaves practice.db's items as they were", async (t) => {
  const { deviceDbPath, env, cloud, context } = await practice(t);
  await callTool(context, "practice_data__upsert_client_matter", { client_num: "C-1", name: "Acme Co", matt_num: "L100" });
  const items = () => runPython("import json, sqlite3, sys; print(json.dumps(sqlite3.connect(sys.argv[1]).execute(\"SELECT namespace, key, value FROM kv_store WHERE namespace NOT IN ('meta', char(0) || 'tombstone') ORDER BY namespace, key\").fetchall()))", deviceDbPath);
  const before = items();
  // A closed port refuses the connection, so nothing reaches the cloud. A reset ("down") would keep the write pending.
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  const offline = await createDispatchContext({ ...env, SUPABASE_URL: `http://127.0.0.1:${port}` });
  await assert.rejects(
    callTool(offline, "practice_data__upsert_task", { matt_num: "L100", task_type: "admin", description: "File it" }),
    /^DataServerError: Probanda's Cloud did not answer|Probanda's Cloud did not answer \(.+\)\. Nothing was saved, in the cloud or in practice\.db\./
  );
  assert.equal(items(), before);
  // Reads still answer.
  assert.equal((await callTool(context, "practice_data__matter_lookup", { matt_num: "L100" })).rows.length, 1);
});

test("a practice.db holding any table but kv_store is refused, naming the migration, and left unchanged", async (t) => {
  const { dbPath, cloud, context } = await practice(t);
  // Any SQLite file with tables of its own will do: here, a fresh drafting database.
  await freshSubmissionDb(dbPath);
  const digest = () => createHash("sha256").update(readFileSync(dbPath)).digest("hex");
  const before = digest();

  for (const [name, args] of [["practice_data__matter_lookup", { matt_num: "L100" }], ["practice_data__upsert_task", { task_type: "admin", description: "x" }]]) {
    await assert.rejects(callTool(context, name, args), (err) => {
      assert.equal(err.code, "practice_db_legacy");
      assert.match(err.message, /holds tables other than kv_store/);
      assert.match(err.message, /scripts\/migrate_practice_db\.py/);
      return true;
    });
  }
  assert.equal(digest(), before, "the old file is not touched");
  assert.equal(cloud.requests.length, 0);
});
