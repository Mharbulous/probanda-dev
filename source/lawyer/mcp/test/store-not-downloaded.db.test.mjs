// A database the file sync has not finished downloading (#323): a OneDrive cloud-only placeholder
// carries FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_OFFLINE. Every store refuses it,
// before it is opened or copied, for a read as for a write. The attributes exist only on Windows,
// so helpers/cloud-only/sitecustomize.py makes Python's os.stat report them for the files named in
// COCLERK_TEST_CLOUD_ONLY.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { runKv } = await import("../build/kv/backend.js");
const { timecampingDataQuery, timecampingDataExecute } = await import("../build/timecamping/backend.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");
const { submissionDataExecute } = await import("../build/submission/backend.js");
const { freshSubmissionDb } = await import("./helpers/template-db.mjs");

const SITE = join(dirname(fileURLToPath(import.meta.url)), "helpers", "cloud-only");
const cloudOnly = (name) => ({
  ...process.env,
  PYTHONPATH: [SITE, process.env.PYTHONPATH].filter(Boolean).join(process.platform === "win32" ? ";" : ":"),
  COCLERK_TEST_CLOUD_ONLY: name,
});
const NOT_DOWNLOADED = /not finished downloading/;

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function refusal(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  assert.fail("expected a refusal");
}

test("a kv store that has not finished downloading refuses a read and a write", async (t) => {
  const dbPath = join(scratch(t, "coclerk-kv-cloud-only-"), "practice.db");
  const kv = (request, env) => runKv(request, { label: "kv test", timeoutMs: 30000, env });
  kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "1" }, process.env);
  const before = readFileSync(dbPath);
  const env = cloudOnly("practice.db");
  assert.match((await refusal(() => kv({ op: "get", db_path: dbPath, namespace: "n", key: "k" }, env))).message, NOT_DOWNLOADED);
  assert.match((await refusal(() => kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "2" }, env))).message, NOT_DOWNLOADED);
  assert.deepEqual(readFileSync(dbPath), before, "the file is untouched");
});

test("timecamping.db that has not finished downloading refuses a query and a write", async (t) => {
  const dir = scratch(t, "coclerk-timecamping-cloud-only-");
  const appData = join(dir, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(dir, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const env = { ...process.env, APPDATA: appData };
  await timecampingDataMigrate(env);
  const placeholder = { ...cloudOnly("timecamping.db"), APPDATA: appData };
  assert.match((await refusal(() => timecampingDataQuery("SELECT 1 AS one", undefined, placeholder))).message, NOT_DOWNLOADED);
  assert.match((await refusal(() => timecampingDataExecute("CREATE TABLE IF NOT EXISTS probe (x);", placeholder))).message, NOT_DOWNLOADED);
});

test("a drafting database that has not finished downloading refuses a write", async (t) => {
  const caseData = join(scratch(t, "coclerk-drafting-cloud-only-"), "T9999 Scratch", "0. CASE DATA");
  mkdirSync(caseData, { recursive: true });
  const dbPath = join(caseData, "submission.sqlite");
  await freshSubmissionDb(dbPath);
  const env = cloudOnly("submission.sqlite");
  assert.match((await refusal(() => submissionDataExecute(dbPath, "CREATE TABLE IF NOT EXISTS probe (x);", env))).message, NOT_DOWNLOADED);
});

test("a matter-data store that has not finished downloading refuses a write before it is staged", async (t) => {
  const { caseDataExecute } = await import("../build/case/backend.js");
  const dir = scratch(t, "coclerk-case-cloud-only-");
  const matterRoot = join(dir, "T9999 Scratch Matter");
  const caseDataDir = join(matterRoot, "0. CASE DATA");
  mkdirSync(caseDataDir, { recursive: true });
  writeFileSync(join(matterRoot, "probanda.json"), JSON.stringify({
    schema_version: 5,
    matter_root: matterRoot,
    case_data_dir: "0. CASE DATA",
    evidence_sql_path: join("0. CASE DATA", "evidence.sql"),
  }));
  writeFileSync(join(caseDataDir, "main.sqlite"), "");
  const triggers = join(dir, "repo", "source", "skills", "matter-data", "references");
  mkdirSync(triggers, { recursive: true });
  writeFileSync(join(triggers, "triggers.sql"), "SELECT 1;");
  const env = { ...cloudOnly("main.sqlite"), COCLERK_REPO_ROOT: join(dir, "repo"), COCLERK_CASE_LOCK_ROOT: join(dir, "locks") };
  assert.match((await refusal(() => caseDataExecute(matterRoot, "CREATE TABLE t (x);", env))).message, NOT_DOWNLOADED);
});
