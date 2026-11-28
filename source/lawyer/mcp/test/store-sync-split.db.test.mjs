// Sync conflict copies beside the stores that had no check (#323): the three kv stores
// (practice.db, time_pipeline.db, loose_threads.db, all through kv/backend.ts), timecamping.db,
// and matter-data's wider copy names. A write refuses and names the copy; a read still works;
// backups and staging siblings are never read as copies.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { runKv } = await import("../build/kv/backend.js");
const { timecampingDataExecute, timecampingDataQuery } = await import("../build/timecamping/backend.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");
const { caseDataExecute } = await import("../build/case/backend.js");

const kv = (request) => runKv(request, { label: "kv test", timeoutMs: 30000, env: process.env });

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function refusal(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  assert.fail("expected a refusal");
}

async function asyncRefusal(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail("expected a refusal");
}

const COPY_SUFFIXES = ["-DESKTOP-4F2K9", " (1)", " - Copy", " - Copy (2)"];

for (const store of ["practice", "time_pipeline", "loose_threads"]) {
  for (const suffix of COPY_SUFFIXES) {
    test(`${store}.db: a write refuses while "${store}${suffix}.db" sits beside it, and a read works`, (t) => {
      const dir = scratch(t, "coclerk-kv-split-");
      const dbPath = join(dir, `${store}.db`);
      kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "\"before\"" });
      writeFileSync(join(dir, `${store}${suffix}.db`), "a copy");
      const err = refusal(() => kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "\"after\"" }));
      assert.match(err.message, /sync_conflict_copies/);
      assert.ok(err.message.includes(`${store}${suffix}.db`), err.message);
      assert.equal(kv({ op: "get", db_path: dbPath, namespace: "n", key: "k" }).value, "\"before\"");
    });
  }
}

test("a kv store's backups and staging files are never read as copies", (t) => {
  const dir = scratch(t, "coclerk-kv-split-");
  const dbPath = join(dir, "practice.db");
  kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "1" });
  writeFileSync(join(dir, "practice.db.bak-2026-11-27"), "backup");
  writeFileSync(join(dir, "coclerk_practice_replace_abc.db"), "staging");
  kv({ op: "set", db_path: dbPath, namespace: "n", key: "k", value: "2" });
  assert.equal(kv({ op: "get", db_path: dbPath, namespace: "n", key: "k" }).value, "2");
});

function timecampingFixture(t) {
  const dir = scratch(t, "coclerk-timecamping-split-");
  const appData = join(dir, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(dir, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  return { env: { ...process.env, APPDATA: appData }, practice: join(root, "_practice") };
}

for (const suffix of COPY_SUFFIXES) {
  test(`timecamping.db: a write refuses while "timecamping${suffix}.db" sits beside it, and a read works`, async (t) => {
    const f = timecampingFixture(t);
    await timecampingDataMigrate(f.env);
    writeFileSync(join(f.practice, `timecamping${suffix}.db`), "a copy");
    const err = await asyncRefusal(Promise.resolve().then(() =>
      timecampingDataExecute("CREATE TABLE IF NOT EXISTS split_probe (x);", f.env)));
    assert.match(err.message, /sync_conflict_copies/);
    assert.ok(err.message.includes(`timecamping${suffix}.db`), err.message);
    await timecampingDataQuery("SELECT 1 AS one", undefined, f.env);
  });
}

function caseFixture(t, copyName) {
  const dir = scratch(t, "coclerk-case-split-wide-");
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
  writeFileSync(join(caseDataDir, copyName), "a copy");
  const triggers = join(dir, "repo", "source", "skills", "matter-data", "references");
  mkdirSync(triggers, { recursive: true });
  writeFileSync(join(triggers, "triggers.sql"), "SELECT 1;");
  return { matterRoot, env: { ...process.env, COCLERK_REPO_ROOT: join(dir, "repo"), COCLERK_CASE_LOCK_ROOT: join(dir, "locks") } };
}

for (const copyName of ["main (1).sqlite", "main - Copy.sqlite", "main - Copy (2).sqlite"]) {
  test(`matter-data: a write refuses on "${copyName}"`, async (t) => {
    const f = caseFixture(t, copyName);
    const err = await asyncRefusal(caseDataExecute(f.matterRoot, "CREATE TABLE t (x);", f.env));
    assert.equal(err.code, "sync_conflict_copies");
    assert.ok(err.message.includes(copyName), err.message);
  });
}
