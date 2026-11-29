#!/usr/bin/env node
// Mints one per-machine install key (pb_install_...) for Probanda's Cloud,
// inserts its SHA-256 hash into access.install_key through the Supabase CLI,
// and writes the key straight into this computer's Windows Credential Manager
// entry (Probanda/cloud-key) via source/mcp-shared/commons-key.js. Never prints
// the key. Private maintainer script, never shipped in any plugin.
//
//   node scripts/mint_install_key.mjs [--label <machine>] [--tenant <uuid>]
//     [--practice-db <path>] [--scopes <csv>] [--workdir <dir>]
//
// Design: docs/Plans/2026-10-14_install-keys.md (stage 4) and
// docs/Plans/2026-10-18_lawyer-only-access.md (section 10).

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLOUD_KEY_TARGET, saveCommonsKey } from "../source/mcp-shared/commons-key.js";

export const PROJECT_REF = "nbzkuhgiqscjkypedqff";
export const INSTALL_PREFIX = "pb_install_";
export const ALLOWED_SCOPES = ["commons:read", "items:write", "suggestions:write"];
export const DEFAULT_SCOPES = [...ALLOWED_SCOPES];

const SHA256_HEX = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE =
  "usage: node scripts/mint_install_key.mjs [--label <machine>] [--tenant <uuid>] " +
  "[--practice-db <path>] [--scopes <csv>] [--workdir <dir>]";

export function generateInstallKey() {
  const key = INSTALL_PREFIX + randomBytes(32).toString("base64url");
  const keyHash = createHash("sha256").update(key).digest("hex");
  return { key, keyHash };
}

export function parseArgs(argv, defaultLabel = hostname()) {
  const parsed = {
    label: defaultLabel,
    tenant: null,
    practiceDbPath: null,
    scopes: [...DEFAULT_SCOPES],
    workdir: null,
    help: false,
  };
  const seen = new Set();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (!arg.startsWith("--") || i + 1 >= argv.length) throw new Error(USAGE);
    const flag = arg.slice(2);
    const value = argv[++i];
    if (seen.has(flag)) throw new Error(`duplicate flag --${flag}\n${USAGE}`);
    seen.add(flag);

    if (flag === "label") {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("--label must not be empty (use a machine name, never a person's name)");
      parsed.label = trimmed;
    } else if (flag === "tenant") {
      const trimmed = value.trim().toLowerCase();
      if (!UUID_RE.test(trimmed)) throw new Error(`--tenant must be a UUID, got: ${value}`);
      parsed.tenant = trimmed;
    } else if (flag === "practice-db") {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("--practice-db must not be empty");
      parsed.practiceDbPath = trimmed;
    } else if (flag === "scopes") {
      const list = value.split(",").map((s) => s.trim()).filter(Boolean);
      if (!list.length) throw new Error("--scopes must list at least one scope");
      for (const scope of list) {
        if (!ALLOWED_SCOPES.includes(scope)) {
          throw new Error(`unknown scope "${scope}"; allowed: ${ALLOWED_SCOPES.join(", ")}`);
        }
      }
      parsed.scopes = [...new Set(list)];
    } else if (flag === "workdir") {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("--workdir must not be empty");
      parsed.workdir = trimmed;
    } else {
      throw new Error(USAGE);
    }
  }

  if (!parsed.label || !parsed.label.trim()) {
    throw new Error("a non-empty --label (machine name) is required");
  }
  return parsed;
}

function candidateConfigPaths(env) {
  if (env.COCLERK_CONFIG_PATH) return [env.COCLERK_CONFIG_PATH];
  const roaming = env.APPDATA || join(homedir(), "AppData", "Roaming");
  const candidates = [
    join(roaming, "Probanda", "probanda.json"),
    join(roaming, "Coclerk", "probanda.json"),
    join(roaming, "Coclerk", "coclerk.json"),
  ];
  const packagesDir = join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Packages");
  try {
    for (const name of readdirSync(packagesDir)) {
      if (!name.startsWith("Claude_")) continue;
      candidates.push(join(packagesDir, name, "LocalCache", "Roaming", "Probanda", "probanda.json"));
    }
  } catch {
    // No Packages folder on this machine.
  }
  return candidates;
}

export function resolvePracticeDbPath(env = process.env) {
  if (env.COCLERK_DB_PATH) return env.COCLERK_DB_PATH;
  const dbName = env.COCLERK_DB_NAME || "practice.db";
  for (const configFile of candidateConfigPaths(env)) {
    if (!existsSync(configFile)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(configFile, "utf8"));
    } catch {
      continue;
    }
    if (typeof parsed?.case_data_root === "string" && parsed.case_data_root.trim()) {
      return join(parsed.case_data_root.trim(), "_practice", dbName);
    }
  }
  throw new Error(
    "could not locate practice.db from probanda.json; pass --practice-db <path> or --tenant <uuid>",
  );
}

export function readTenantFromPracticeDb(dbPath) {
  if (!existsSync(dbPath)) {
    throw new Error(`practice.db not found at ${dbPath}; pass --practice-db <path> or --tenant <uuid>`);
  }
  const pyCode = [
    "import json, pathlib, sqlite3, sys",
    "uri = pathlib.Path(sys.argv[1]).resolve().as_uri() + '?mode=ro'",
    "con = sqlite3.connect(uri, uri=True)",
    "try:",
    "    row = con.execute(\"select value from kv_store where namespace = 'meta' and key = 'tenant'\").fetchone()",
    "finally:",
    "    con.close()",
    "if not row:",
    "    sys.exit(3)",
    "val = json.loads(row[0])",
    "print(val if isinstance(val, str) else '')",
  ].join("\n");

  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  let res = spawnSync(pythonCmd, ["-c", pyCode, dbPath], { encoding: "utf8" });
  if (res.error?.code === "ENOENT" && pythonCmd !== "python") {
    res = spawnSync("python", ["-c", pyCode, dbPath], { encoding: "utf8" });
  }
  if (res.error) throw new Error(`failed to run Python to read ${dbPath}: ${res.error.message}`);
  if (res.status === 3) {
    throw new Error(`${dbPath} has no meta.tenant entry; pass --tenant <uuid> explicitly`);
  }
  if (res.status !== 0) {
    throw new Error(`could not read tenant from ${dbPath}: ${(res.stderr || "").trim()}`);
  }
  const tenant = (res.stdout || "").trim().toLowerCase();
  if (!UUID_RE.test(tenant)) {
    throw new Error(`meta.tenant in ${dbPath} is not a valid UUID`);
  }
  return tenant;
}

function sqlLiteral(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

export function buildInsertSql({ keyHash, label, tenant, scopes }) {
  if (!SHA256_HEX.test(keyHash)) throw new Error("keyHash must be 64 lowercase hex characters");
  if (!label || !label.trim()) throw new Error("label must not be empty");
  if (!Array.isArray(scopes) || scopes.length === 0) throw new Error("at least one scope is required");
  for (const s of scopes) {
    if (!ALLOWED_SCOPES.includes(s)) throw new Error(`unknown scope "${s}"`);
  }
  if (scopes.includes("items:write") && !tenant) {
    throw new Error("a tenant UUID is required when scopes include items:write");
  }
  if (tenant !== null && !UUID_RE.test(tenant)) {
    throw new Error(`tenant must be a UUID, got: ${tenant}`);
  }

  const tenantExpr = tenant ? `${sqlLiteral(tenant.toLowerCase())}::uuid` : "null";
  const scopesExpr = `array[${scopes.map(sqlLiteral).join(",")}]::text[]`;
  return (
    `insert into access.install_key (key_hash, label, tenant, scopes) ` +
    `values (${sqlLiteral(keyHash)}, ${sqlLiteral(label.trim())}, ${tenantExpr}, ${scopesExpr}) ` +
    `returning key_hash, label, tenant, scopes, created_at;`
  );
}

export function buildDeleteSql(keyHash) {
  if (!SHA256_HEX.test(keyHash)) throw new Error("keyHash must be 64 lowercase hex characters");
  return `delete from access.install_key where key_hash = ${sqlLiteral(keyHash)};`;
}

function findSupabaseCli(env = process.env) {
  const candidates = [
    env.SUPABASE_CLI_JS,
    join(homedir(), "tools/supabase-cli/node_modules/supabase/dist/supabase.js"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return [process.execPath, candidate];
  }
  return ["supabase"];
}

export function runSupabaseQuery(sqlText, { workdir = null, env = process.env } = {}) {
  const scratchDir = workdir ? null : mkdtempSync(join(tmpdir(), "probanda-mint-"));
  const effectiveWorkdir = workdir || scratchDir;
  try {
    const [cmd, ...prefix] = findSupabaseCli(env);
    const args = [
      ...prefix,
      "db",
      "query",
      "--linked",
      "--project-ref",
      PROJECT_REF,
      "--workdir",
      effectiveWorkdir,
      "--output-format",
      "json",
      sqlText,
    ];
    const res = spawnSync(cmd, args, { encoding: "utf8", env });
    if (res.error) {
      throw new Error(
        `Supabase CLI could not be started (${res.error.message}). ` +
        `Set SUPABASE_CLI_JS or put supabase on PATH.`,
      );
    }
    if (res.status !== 0) {
      throw new Error(`supabase db query exited ${res.status}: ${(res.stderr || res.stdout || "").trim().slice(0, 400)}`);
    }
    const parsed = JSON.parse(res.stdout || "{}");
    return parsed.rows ?? [];
  } finally {
    if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function mintInstallKey({
  label = hostname(),
  tenant = null,
  practiceDbPath = null,
  scopes = DEFAULT_SCOPES,
  workdir = null,
  env = process.env,
  runQuery = (sqlText) => runSupabaseQuery(sqlText, { workdir, env }),
  saveKey = (key) => saveCommonsKey(key, env),
} = {}) {
  const needsTenant = scopes.includes("items:write");
  const resolvedTenant =
    tenant || (needsTenant ? readTenantFromPracticeDb(practiceDbPath || resolvePracticeDbPath(env)) : null);

  const { key, keyHash } = generateInstallKey();
  const insertSql = buildInsertSql({ keyHash, label, tenant: resolvedTenant, scopes });
  const rows = await runQuery(insertSql);
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error("access.install_key insert did not return the new row");
  }

  try {
    await saveKey(key);
  } catch (err) {
    try {
      await runQuery(buildDeleteSql(keyHash));
    } catch {
      // Best-effort cleanup; surface the primary save failure with the hash prefix so it can be revoked.
      throw new Error(
        `saved row ${keyHash.slice(0, 12)} in access.install_key, failed to save locally (${err instanceof Error ? err.message : String(err)}), and cleanup failed`,
      );
    }
    throw err;
  }

  return {
    label: label.trim(),
    tenant: resolvedTenant,
    scopes: [...scopes],
    key_hash_prefix: keyHash.slice(0, 12),
    stored_in: CLOUD_KEY_TARGET,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const summary = await mintInstallKey(opts);
  console.log(JSON.stringify(summary, null, 2));
}
