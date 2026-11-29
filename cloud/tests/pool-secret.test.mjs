// Unit and roundtrip tests for the shared maintainer secret source (cloud/pool-secret.mjs)
// and its PowerShell 5.1-safe save script (cloud/save-pool-secret.ps1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const {
  MISSING_SECRET_MESSAGE,
  POOL_SECRET_TARGET,
  SAVE_COMMAND,
  loadPoolSecret,
  requirePoolSecret,
  savePoolSecret,
} = await import("../pool-secret.mjs");

const { deleteCredential, readCredential, writeCredential } = await import(
  "../../source/mcp-shared/credential-manager.js"
);

function fakeStore(initial = null) {
  return {
    secret: initial,
    reads: 0,
    writes: 0,
    async read() {
      this.reads++;
      return this.secret;
    },
    async write(value) {
      this.writes++;
      this.secret = value;
    },
  };
}

test("target is separate from Probanda/cloud-key", () => {
  assert.equal(POOL_SECRET_TARGET, "Probanda/pool-secret-key");
  assert.notEqual(POOL_SECRET_TARGET, "Probanda/cloud-key");
});

test("env POOL_SECRET_KEY wins without touching the store", async () => {
  const store = fakeStore("sb_secret_STORED");
  const key = await loadPoolSecret({ POOL_SECRET_KEY: "  sb_secret_ENV  " }, store);
  assert.equal(key, "sb_secret_ENV");
  assert.equal(store.reads, 0);
});

test("falls back to store when env POOL_SECRET_KEY is absent or blank", async () => {
  const store = fakeStore("sb_secret_STORED");
  assert.equal(await loadPoolSecret({}, store), "sb_secret_STORED");
  assert.equal(await loadPoolSecret({ POOL_SECRET_KEY: "   " }, store), "sb_secret_STORED");
  assert.equal(store.reads, 2);
});

test("requirePoolSecret throws set POOL_SECRET_KEY first naming the save command when absent", async () => {
  const store = fakeStore(null);
  await assert.rejects(
    () => requirePoolSecret({}, store),
    (err) => {
      assert.match(err.message, /^set POOL_SECRET_KEY first/);
      assert.ok(err.message.includes(SAVE_COMMAND), `expected save command in: ${err.message}`);
      assert.equal(err.message, MISSING_SECRET_MESSAGE);
      return true;
    },
  );
});

test("savePoolSecret trims and writes valid secret, refuses empty or publishable key", async () => {
  const store = fakeStore("sb_secret_EXISTING");
  await assert.rejects(() => savePoolSecret("", store), /empty/i);
  await assert.rejects(() => savePoolSecret("   \r\n  ", store), /empty/i);
  await assert.rejects(() => savePoolSecret("sb_publishable_abc123", store), /publishable/i);
  assert.equal(store.writes, 0, "refused writes must leave existing entry untouched");
  assert.equal(store.secret, "sb_secret_EXISTING");

  await savePoolSecret("  sb_secret_NEW  \n", store);
  assert.equal(store.writes, 1);
  assert.equal(store.secret, "sb_secret_NEW");
});

const onWindows = process.platform === "win32";

test("real Credential Manager roundtrip on a throwaway target", { skip: !onWindows }, async (t) => {
  const target = `Probanda/pool-secret-test-${process.pid}`;
  t.after(() => deleteCredential(target));
  const store = {
    read: () => readCredential(target),
    write: (secret) => writeCredential(target, secret),
  };
  assert.equal(await loadPoolSecret({}, store), null);
  await savePoolSecret("sb_secret_ROUNDTRIP_TEST", store);
  assert.equal(await requirePoolSecret({}, store), "sb_secret_ROUNDTRIP_TEST");
});

test("save-pool-secret.ps1 avoids -MaskInput and parses cleanly in Windows PowerShell 5.1", () => {
  const ps1Path = fileURLToPath(new URL("../save-pool-secret.ps1", import.meta.url));
  const text = readFileSync(ps1Path, "utf8");
  assert.equal(text.includes("-MaskInput"), false, "-MaskInput fails on Windows PowerShell 5.1");
  assert.ok(text.includes("-AsSecureString"), "must use Read-Host -AsSecureString");

  if (!onWindows) return;
  const check = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(check.status, 0, `PowerShell 5.1 parse failed: ${check.stderr}`);
});

test("pool-secret.mjs --write-stdin refuses empty input without touching Credential Manager", () => {
  const helperPath = fileURLToPath(new URL("../pool-secret.mjs", import.meta.url));
  const res = spawnSync(process.execPath, [helperPath, "--write-stdin"], {
    input: "   \n",
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /cannot be empty/i);
});
