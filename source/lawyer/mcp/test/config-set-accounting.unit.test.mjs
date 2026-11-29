import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { fakeCloudKeyStore } from "./helpers/fake-cloud-key-store.mjs";

// accounting.* is written through the server's own config path (configWritePaths), never by hand,
// so the copy a session writes is the copy config_status and the import skills read (#337).
const { setCloudKeyStore } = await import("../../../mcp-shared/commons-key.js");
setCloudKeyStore(fakeCloudKeyStore());
const config = await import("../build/tools/practice/config.js");

function fixture(t, { legacy = false } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "probanda-config-accounting-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  if (legacy) mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const path = join(appData, "Probanda", "probanda.json");
  writeFileSync(path, JSON.stringify({ version: 1, person: "pe", accounting: { system: "Example Ledger", invoice_mapping: { a: "b" } } }));
  return { scratch, appData, path, env: { APPDATA: appData, LOCALAPPDATA: join(scratch, "local") } };
}

test("config_set_accounting merges accounting keys through every config write path and keeps the rest", async (t) => {
  assert.equal(typeof config.config_set_accounting, "function", "the data server exports config_set_accounting");
  const f = fixture(t, { legacy: true });
  const mapping = { date_format: "YYYY-MM-DD", sign_convention: "negative_is_funded", column_map: { matterID: "Matter" } };
  await config.config_set_accounting({ exclude_client_names: true, csv_mapping: mapping }, f.env);
  for (const target of [f.path, join(f.appData, "Coclerk", "probanda.json"), join(f.appData, "Coclerk", "coclerk.json")]) {
    assert.ok(existsSync(target), `written to ${target}`);
    const saved = JSON.parse(readFileSync(target, "utf-8"));
    assert.equal(saved.person, "pe");
    assert.equal(saved.accounting.system, "Example Ledger");
    assert.deepEqual(saved.accounting.invoice_mapping, { a: "b" });
    assert.equal(saved.accounting.exclude_client_names, true);
    assert.deepEqual(saved.accounting.csv_mapping, mapping);
  }
  const status = await config.config_status({}, f.env);
  assert.deepEqual(status.accounting.csv_mapping, mapping, "config_status returns the accounting block it reads");
});
