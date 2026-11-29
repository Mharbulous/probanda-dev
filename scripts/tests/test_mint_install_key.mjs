// Unit tests for scripts/mint_install_key.mjs (install-keys stage 4).
// Uses injected query runner and fake Credential Manager store; never touches live
// Supabase or the real Probanda/cloud-key entry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const {
  ALLOWED_SCOPES,
  DEFAULT_SCOPES,
  buildDeleteSql,
  buildInsertSql,
  generateInstallKey,
  mintInstallKey,
  parseArgs,
  readTenantFromPracticeDb,
  resolvePracticeDbPath,
} = await import("../mint_install_key.mjs");

const TENANT = "11111111-2222-4333-8444-555555555555";

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "probanda-mint-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const KV_BACKEND_SOURCE = fileURLToPath(
  new URL("../../source/lawyer/mcp/src/kv/backend.ts", import.meta.url),
);

function kvSchema() {
  // Read kv_store DDL from the data server's own source so this test file holds none.
  const text = readFileSync(KV_BACKEND_SOURCE, "utf8");
  const match = text.match(/SCHEMA = """([\s\S]*?)"""/);
  assert.ok(match, `kv_store SCHEMA not found in ${KV_BACKEND_SOURCE}`);
  return match[1].trim();
}

function createPracticeDb(dbPath, tenantValue) {
  const py = [
    "import json, sqlite3, sys",
    "con = sqlite3.connect(sys.argv[1])",
    "con.executescript(sys.argv[2])",
    "if len(sys.argv) > 3:",
    "    con.execute('insert into kv_store values (?, ?, ?, ?)', ('meta', 'tenant', json.dumps(sys.argv[3]), '2026-11-28T00:00:00Z'))",
    "con.commit()",
    "con.close()",
  ].join("\n");
  const args = ["-c", py, dbPath, kvSchema(), ...(tenantValue === undefined ? [] : [tenantValue])];
  const res = spawnSync("python", args, { encoding: "utf8" });
  assert.equal(res.status, 0, `python fixture creation failed: ${res.stderr}`);
}

test("generateInstallKey creates pb_install_ key with 32 random bytes and matching sha256 hex", () => {
  const a = generateInstallKey();
  const b = generateInstallKey();
  assert.match(a.key, /^pb_install_[A-Za-z0-9_-]{43}$/);
  assert.match(a.keyHash, /^[0-9a-f]{64}$/);
  assert.equal(a.keyHash, createHash("sha256").update(a.key).digest("hex"));
  assert.notEqual(a.key, b.key);
});

test("parseArgs applies defaults and validates flags", () => {
  const def = parseArgs([], "workstation-1");
  assert.equal(def.label, "workstation-1");
  assert.deepEqual(def.scopes, DEFAULT_SCOPES);
  assert.deepEqual(def.scopes, ALLOWED_SCOPES);

  const custom = parseArgs(
    ["--label", "office-pc", "--tenant", TENANT, "--scopes", "commons:read,suggestions:write", "--workdir", "/tmp/w"],
    "ignored",
  );
  assert.equal(custom.label, "office-pc");
  assert.equal(custom.tenant, TENANT);
  assert.deepEqual(custom.scopes, ["commons:read", "suggestions:write"]);
  assert.equal(custom.workdir, "/tmp/w");

  assert.throws(() => parseArgs(["--label", "   "], "h"), /label/i);
  assert.throws(() => parseArgs(["--tenant", "not-a-uuid"], "h"), /tenant/i);
  assert.throws(() => parseArgs(["--scopes", "commons:read,bogus"], "h"), /scope/i);
  assert.throws(() => parseArgs(["--unknown"], "h"), /usage/i);
});

test("resolvePracticeDbPath honors COCLERK_DB_PATH, probanda.json, and packaged Claude LocalCache", (t) => {
  const dir = makeTempDir(t);
  assert.equal(resolvePracticeDbPath({ COCLERK_DB_PATH: join(dir, "custom.db") }), join(dir, "custom.db"));

  const caseRoot = join(dir, "0. CASE DATA");
  mkdirSync(join(caseRoot, "_practice"), { recursive: true });
  const appData = join(dir, "Roaming");
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  writeFileSync(join(appData, "Probanda", "probanda.json"), JSON.stringify({ case_data_root: caseRoot }));
  assert.equal(
    resolvePracticeDbPath({ APPDATA: appData, LOCALAPPDATA: join(dir, "Local") }),
    join(caseRoot, "_practice", "practice.db"),
  );

  // Fallback to packaged Claude LocalCache when plain APPDATA has no probanda.json.
  const localAppData = join(dir, "LocalOnly");
  const pkgRoaming = join(localAppData, "Packages", "Claude_testpkg", "LocalCache", "Roaming", "Probanda");
  mkdirSync(pkgRoaming, { recursive: true });
  writeFileSync(join(pkgRoaming, "probanda.json"), JSON.stringify({ case_data_root: caseRoot }));
  assert.equal(
    resolvePracticeDbPath({ APPDATA: join(dir, "EmptyRoaming"), LOCALAPPDATA: localAppData }),
    join(caseRoot, "_practice", "practice.db"),
  );
});

test("readTenantFromPracticeDb reads meta.tenant read-only and rejects missing tenant", (t) => {
  const dir = makeTempDir(t);
  const dbPath = join(dir, "practice.db");
  createPracticeDb(dbPath, TENANT);
  assert.equal(readTenantFromPracticeDb(dbPath), TENANT);

  const emptyDb = join(dir, "empty.db");
  createPracticeDb(emptyDb);
  assert.throws(() => readTenantFromPracticeDb(emptyDb), /tenant/i);
  assert.throws(() => readTenantFromPracticeDb(join(dir, "missing.db")), /not found/i);
});

test("buildInsertSql escapes single quotes in label and enforces tenant when items:write is requested", () => {
  const { keyHash } = generateInstallKey();
  const sql = buildInsertSql({
    keyHash,
    label: "dev's-pc",
    tenant: TENANT,
    scopes: ["commons:read", "items:write"],
  });
  assert.ok(sql.includes(`'${keyHash}'`));
  assert.ok(sql.includes("'dev''s-pc'"));
  assert.ok(sql.includes(`'${TENANT}'::uuid`));
  assert.ok(sql.includes("array['commons:read','items:write']::text[]"));

  assert.throws(
    () => buildInsertSql({ keyHash, label: "pc", tenant: null, scopes: ["items:write"] }),
    /tenant/i,
  );
  const noTenantSql = buildInsertSql({ keyHash, label: "pc", tenant: null, scopes: ["commons:read"] });
  assert.ok(noTenantSql.includes("null"));

  const delSql = buildDeleteSql(keyHash);
  assert.ok(delSql.includes(`where key_hash = '${keyHash}'`));
});

test("mintInstallKey inserts hash, saves raw key to store, and returns no secret", async (t) => {
  const dir = makeTempDir(t);
  const dbPath = join(dir, "practice.db");
  createPracticeDb(dbPath, TENANT);

  const queries = [];
  let savedKey = null;
  const result = await mintInstallKey({
    label: "desktop-1",
    practiceDbPath: dbPath,
    scopes: DEFAULT_SCOPES,
    runQuery: (sql) => {
      queries.push(sql);
      return [{ key_hash: "ok" }];
    },
    saveKey: async (k) => {
      savedKey = k;
    },
  });

  assert.equal(queries.length, 1);
  assert.ok(savedKey && savedKey.startsWith("pb_install_"));
  const expectedHash = createHash("sha256").update(savedKey).digest("hex");
  assert.ok(queries[0].includes(expectedHash), "SQL must carry SHA-256 hash");
  assert.equal(queries[0].includes(savedKey), false, "SQL must never carry raw key");

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(savedKey), false, "summary must never leak raw key");
  assert.equal(serialized.includes(savedKey.slice("pb_install_".length)), false, "summary must never leak secret bytes");
  assert.equal(result.label, "desktop-1");
  assert.equal(result.tenant, TENANT);
  assert.deepEqual(result.scopes, DEFAULT_SCOPES);
  assert.equal(result.key_hash_prefix, expectedHash.slice(0, 12));
  assert.equal(result.stored_in, "Probanda/cloud-key");
});

test("mintInstallKey deletes inserted cloud row if local save fails", async () => {
  const queries = [];
  await assert.rejects(
    () =>
      mintInstallKey({
        label: "desktop-1",
        tenant: TENANT,
        scopes: DEFAULT_SCOPES,
        runQuery: (sql) => {
          queries.push(sql);
          return [{ key_hash: "ok" }];
        },
        saveKey: async () => {
          throw new Error("Credential Manager unavailable");
        },
      }),
    /Credential Manager unavailable/,
  );
  assert.equal(queries.length, 2, "must insert then delete on save failure");
  assert.match(queries[0], /^insert into access\.install_key/);
  assert.match(queries[1], /^delete from access\.install_key where key_hash = '[0-9a-f]{64}';$/);
});

test("mintInstallKey does not save locally if cloud insert fails", async () => {
  let saved = false;
  await assert.rejects(
    () =>
      mintInstallKey({
        label: "desktop-1",
        tenant: TENANT,
        scopes: DEFAULT_SCOPES,
        runQuery: () => {
          throw new Error("supabase db query failed");
        },
        saveKey: async () => {
          saved = true;
        },
      }),
    /supabase db query failed/,
  );
  assert.equal(saved, false);
});
