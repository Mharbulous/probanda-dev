// Multi-device one-writer-per-file KV stores (#318, stage 1):
// Each of the three KV stores (`practice.db`, `time_pipeline.db`, `loose_threads.db`)
// writes ONLY to `<stem>/<device_id>.db` and merges the legacy `<stem>.db` (read-only)
// with every `*.db` in `<stem>/` on read. Deletes write tombstones so a delete on B
// removes a record written on A or in the legacy file.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startFakeCloud } from "./helpers/fake-cloud.mjs";

const { runKv } = await import("../build/kv/backend.js");
const { callTool, createDispatchContext } = await import("../build/index.js");
const {
  timePipelineGet,
  timePipelineSet,
  timePipelineList,
  timePipelineDelete,
  timePipelineBulkApply,
  timePipelineExport,
} = await import("../build/time-pipeline/backend.js");
const { readThreads, writeThreads } = await import("../build/loose-threads/backend.js");
const { config_set_root, config_status } = await import("../build/tools/practice/config.js");

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function twoDevices(t, prefix) {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });

  const makeDevice = (id, name) => {
    const appData = join(scratch, `appdata-${id}`);
    mkdirSync(join(appData, "Probanda"), { recursive: true });
    writeFileSync(
      join(appData, "Probanda", "probanda.json"),
      JSON.stringify({ version: 1, case_data_root: root, device_id: id, device_name: name }),
    );
    return {
      id,
      name,
      env: {
        APPDATA: appData,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        COCLERK_PYTHON: process.env.COCLERK_PYTHON,
      },
    };
  };

  return {
    scratch,
    root,
    practiceDir: join(root, "_practice"),
    a: makeDevice("dev-a", "Office PC"),
    b: makeDevice("dev-b", "Home PC"),
  };
}

test("time_pipeline: two devices share one folder, each writes only its own file, deletes propagate via tombstones, legacy file stays read-only", (t) => {
  const f = twoDevices(t, "coclerk-kv-md-tp-");
  const legacyPath = join(f.practiceDir, "time_pipeline.db");

  // Seed legacy single file (no device_id) before either device writes.
  runKv(
    { op: "set", db_path: legacyPath, namespace: "timeline", key: "legacy:1", value: '"from-legacy"' },
    { label: "seed legacy", timeoutMs: 30000, env: process.env },
  );
  const legacyHashBefore = sha256File(legacyPath);

  // Device A writes a record; B reads it and the legacy record.
  timePipelineSet("timeline", "activity:a1", '{"from":"a"}', {}, f.a.env);
  assert.equal(existsSync(join(f.practiceDir, "time_pipeline", "dev-a.db")), true);
  assert.equal(existsSync(join(f.practiceDir, "time_pipeline", "dev-b.db")), false);
  assert.equal(timePipelineGet("timeline", "activity:a1", f.b.env).value, '{"from":"a"}');
  assert.equal(timePipelineGet("timeline", "legacy:1", f.b.env).value, '"from-legacy"');

  // Device B deletes the record written by A AND deletes the legacy record; A sees both absent.
  assert.equal(timePipelineDelete("timeline", "activity:a1", f.b.env).deleted, true);
  assert.equal(timePipelineDelete("timeline", "legacy:1", f.b.env).deleted, true);
  assert.equal(existsSync(join(f.practiceDir, "time_pipeline", "dev-b.db")), true);
  assert.equal(timePipelineGet("timeline", "activity:a1", f.a.env).value, null);
  assert.equal(timePipelineGet("timeline", "legacy:1", f.a.env).value, null);
  assert.deepEqual(timePipelineList("timeline", "", f.a.env).items, []);

  // A record changed on both A and B reads as the newer version on both.
  timePipelineSet("timeline", "shared:1", '"v1-from-a"', {}, f.a.env);
  timePipelineSet("timeline", "shared:1", '"v2-from-b"', {}, f.b.env);
  assert.equal(timePipelineGet("timeline", "shared:1", f.a.env).value, '"v2-from-b"');
  assert.equal(timePipelineGet("timeline", "shared:1", f.b.env).value, '"v2-from-b"');

  // Conditional set_if / delete_if check against the merged view.
  const { sha256 } = timePipelineGet("timeline", "shared:1", f.a.env);
  timePipelineSet("timeline", "shared:1", '"v3-from-a"', { expect_sha256: sha256 }, f.a.env);
  assert.throws(
    () => timePipelineSet("timeline", "shared:1", '"stale-from-b"', { expect_sha256: sha256 }, f.b.env),
    /stale_write|changed since it was read/,
  );
  assert.equal(timePipelineGet("timeline", "shared:1", f.b.env).value, '"v3-from-a"');

  // bulk_apply and export work across the merged view.
  const bulkFile = join(f.scratch, "bulk.jsonl");
  writeFileSync(bulkFile, [
    JSON.stringify({ op: "set", key: "k:1", value: '"b1"' }),
    JSON.stringify({ op: "delete", key: "shared:1" }),
  ].join("\n") + "\n");
  const preview = timePipelineBulkApply("timeline", bulkFile, { preview: true }, f.b.env);
  assert.equal(preview.added, 1);
  assert.equal(preview.removed, 1);
  timePipelineBulkApply("timeline", bulkFile, {
    expect: { added: preview.added, replaced: preview.replaced, removed: preview.removed, file_sha256: preview.file_sha256 },
  }, f.b.env);
  assert.equal(timePipelineGet("timeline", "shared:1", f.a.env).value, null);
  assert.equal(timePipelineGet("timeline", "k:1", f.a.env).value, '"b1"');

  const exportFile = join(f.scratch, "exported.jsonl");
  const exp = timePipelineExport("timeline", "", exportFile, f.a.env);
  assert.equal(exp.items, 1);
  assert.equal(readFileSync(exportFile, "utf-8").trim(), JSON.stringify({ op: "set", key: "k:1", value: '"b1"' }));

  // Legacy file was never modified.
  assert.equal(sha256File(legacyPath), legacyHashBefore, "legacy time_pipeline.db is never written");
});

test("practice: two devices share one _practice folder, each writes only its own file, legacy practice.db stays read-only", async (t) => {
  const f = twoDevices(t, "coclerk-kv-md-practice-");
  const legacyPath = join(f.practiceDir, "practice.db");
  const cloud = await startFakeCloud(t);

  // Seed legacy practice.db directly (single-file mode, no device_id) via a separate env with no APPDATA config.
  const emptyAppData = join(f.scratch, "empty-appdata");
  mkdirSync(emptyAppData, { recursive: true });
  const legacyCtx = await createDispatchContext({
    ...process.env,
    ...cloud.env,
    APPDATA: emptyAppData,
    COCLERK_DB_PATH: legacyPath,
  });
  await callTool(legacyCtx, "practice_data__upsert_client_matter", { client_num: "C-0", name: "Legacy Co", matt_num: "L001" });
  assert.equal(existsSync(legacyPath), true);
  const legacyHashBefore = sha256File(legacyPath);

  const ctxA = await createDispatchContext({ ...process.env, ...cloud.env, ...f.a.env });
  const ctxB = await createDispatchContext({ ...process.env, ...cloud.env, ...f.b.env });

  // Device A writes a new matter and task; Device B reads both + the legacy matter.
  await callTool(ctxA, "practice_data__upsert_client_matter", { client_num: "C-1", name: "Acme Co", matt_num: "L100" });
  await callTool(ctxA, "practice_data__upsert_task", { matt_num: "L100", task_type: "client", description: "From A" });
  assert.equal(existsSync(join(f.practiceDir, "practice", "dev-a.db")), true);
  assert.equal(existsSync(join(f.practiceDir, "practice", "dev-b.db")), false);

  assert.equal((await callTool(ctxB, "practice_data__matter_lookup", { matt_num: "L001" })).rows.length, 1);
  assert.equal((await callTool(ctxB, "practice_data__matter_lookup", { matt_num: "L100" })).rows.length, 1);
  assert.deepEqual(
    (await callTool(ctxB, "practice_data__open_tasks", {})).rows.map((r) => r.description),
    ["From A"],
  );

  // Device B updates the task (and adds another); Device A reads the newer version.
  const taskId = (await callTool(ctxB, "practice_data__open_tasks", {})).rows[0].id;
  await callTool(ctxB, "practice_data__upsert_task", { id: taskId, matt_num: "L100", task_type: "client", description: "Updated on B" });
  assert.equal(existsSync(join(f.practiceDir, "practice", "dev-b.db")), true);
  assert.deepEqual(
    (await callTool(ctxA, "practice_data__open_tasks", {})).rows.map((r) => r.description),
    ["Updated on B"],
  );

  // Legacy practice.db is completely untouched.
  assert.equal(sha256File(legacyPath), legacyHashBefore, "legacy practice.db is never written");
});

test("loose_threads: two devices share one matter folder, each writes only its own file, legacy loose_threads.db stays read-only", (t) => {
  const f = twoDevices(t, "coclerk-kv-md-threads-");
  const matterData = join(f.scratch, "matter", "0. CASE DATA");
  mkdirSync(matterData, { recursive: true });
  const submissionDb = join(matterData, "submission.sqlite");
  const legacyPath = join(matterData, "loose_threads.db");

  const makeThread = (id, idea) => ({
    id,
    kind: "idea",
    idea,
    surfaced_by: "test",
    created: "2026-11-28T10:00",
    proceeding_id: 1,
    filing_id: null,
    origin_job: null,
    charted_into: null,
    rank: null,
    rank_group: null,
    rank_reason: null,
    rank_job: null,
    deferred_at: null,
    discarded_at: null,
    suggested_at: null,
  });

  // Seed legacy loose_threads.db with no device_id.
  const emptyAppData = join(f.scratch, "empty-appdata");
  mkdirSync(emptyAppData, { recursive: true });
  const noDeviceEnv = { APPDATA: emptyAppData, LOCALAPPDATA: process.env.LOCALAPPDATA, COCLERK_PYTHON: process.env.COCLERK_PYTHON };
  writeThreads(submissionDb, [makeThread(1, "Legacy idea")], noDeviceEnv);
  assert.equal(existsSync(legacyPath), true);
  const legacyHashBefore = sha256File(legacyPath);

  // Device A writes thread 2; Device B sees threads 1 and 2.
  writeThreads(submissionDb, [makeThread(2, "Idea from A")], f.a.env);
  assert.equal(existsSync(join(matterData, "loose_threads", "dev-a.db")), true);
  assert.equal(existsSync(join(matterData, "loose_threads", "dev-b.db")), false);
  assert.deepEqual(
    readThreads(submissionDb, f.b.env).map((th) => [th.id, th.idea]),
    [[1, "Legacy idea"], [2, "Idea from A"]],
  );

  // Device B updates thread 2; both A and B read B's newer version.
  writeThreads(submissionDb, [makeThread(2, "Updated on B")], f.b.env);
  assert.equal(existsSync(join(matterData, "loose_threads", "dev-b.db")), true);
  assert.deepEqual(
    readThreads(submissionDb, f.a.env).map((th) => [th.id, th.idea]),
    [[1, "Legacy idea"], [2, "Updated on B"]],
  );
  assert.deepEqual(
    readThreads(submissionDb, f.b.env).map((th) => [th.id, th.idea]),
    [[1, "Legacy idea"], [2, "Updated on B"]],
  );

  // Legacy loose_threads.db was never modified.
  assert.equal(sha256File(legacyPath), legacyHashBefore, "legacy loose_threads.db is never written");
});

test("config_set_root initialize creates per-device practice/<device_id>.db and config_status recognizes it without a legacy practice.db", async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-kv-md-init-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(appData, { recursive: true });
  const root = join(scratch, "0. CASE DATA");
  const env = {
    APPDATA: appData,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    COCLERK_PYTHON: process.env.COCLERK_PYTHON,
  };

  const res = await config_set_root({ case_data_root: root, initialize: true }, env);
  assert.equal(res.initialized, true);
  assert.equal(existsSync(join(root, "_practice", "practice.db")), false, "no legacy single file created");
  const status = await config_status({}, env);
  assert.equal(status.practice_db_exists, true);
  assert.equal(status.pending_writes, 0);
  assert.equal(existsSync(join(root, "_practice", "practice", `${status.device_id}.db`)), true);
});
