// Device identity (#321): the server stamps a random device_id and the computer's name as
// device_name into the device probanda.json on first use, keeps them, and returns both from
// practice_data__config_status and research__preflight.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { fakeCloudKeyStore } from "./helpers/fake-cloud-key-store.mjs";

const { setCloudKeyStore } = await import("../../../mcp-shared/commons-key.js");
setCloudKeyStore(fakeCloudKeyStore());
const { config_status } = await import("../build/tools/practice/config.js");
const { researchPreflight } = await import("../build/research/preflight.js");

const SETTINGS = { version: 1, person: "pe", review: { scope: "full", comments: "at_end" }, page_api_port: 47615 };

const workingExtract = (paths) => paths.map((path) => ({ path, file_name: "probe", kind: "other", pages: null, text_by_page: null, error: "No such file" }));

function device(t) {
  const scratch = mkdtempSync(join(tmpdir(), "probanda-device-identity-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  const localAppData = join(scratch, "localappdata");
  mkdirSync(join(appData, "Probanda"), { recursive: true });
  mkdirSync(localAppData);
  const configPath = join(appData, "Probanda", "probanda.json");
  writeFileSync(configPath, JSON.stringify(SETTINGS, null, 2));
  return { env: { APPDATA: appData, LOCALAPPDATA: localAppData, COCLERK_REPO_ROOT_AUTODETECT: "0" }, configPath };
}

const onFile = (f) => JSON.parse(readFileSync(f.configPath, "utf-8"));

test("first use stamps device_id and device_name, and a second call returns the same", async (t) => {
  const f = device(t);
  const first = await config_status({}, f.env);
  assert.equal(typeof first.device_id, "string");
  assert.ok(first.device_id.length >= 16);
  assert.equal(first.device_name, hostname());
  assert.equal(onFile(f).device_id, first.device_id);
  assert.equal(onFile(f).device_name, first.device_name);
  const second = await config_status({}, f.env);
  assert.equal(second.device_id, first.device_id);
  assert.equal(second.device_name, first.device_name);
});

test("two settings files report different ids", async (t) => {
  const a = await config_status({}, device(t).env);
  const b = await config_status({}, device(t).env);
  assert.equal(typeof a.device_id, "string");
  assert.notEqual(a.device_id, b.device_id);
});

test("stamping keeps every other field unchanged", async (t) => {
  const f = device(t);
  await config_status({}, f.env);
  const { device_id, device_name, ...rest } = onFile(f);
  assert.equal(typeof device_id, "string");
  assert.equal(typeof device_name, "string");
  assert.deepEqual(rest, SETTINGS);
});

test("an edited device_name is kept", async (t) => {
  const f = device(t);
  await config_status({}, f.env);
  writeFileSync(f.configPath, JSON.stringify({ ...onFile(f), device_name: "Office PC" }, null, 2));
  assert.equal((await config_status({}, f.env)).device_name, "Office PC");
});

test("research__preflight returns the same device as config_status", async (t) => {
  const f = device(t);
  const status = await config_status({}, f.env);
  const result = researchPreflight({ env: f.env, installRoot: join(f.env.APPDATA, "none"), extract: workingExtract });
  assert.equal(typeof result.device_id, "string");
  assert.equal(result.device_id, status.device_id);
  assert.equal(result.device_name, status.device_name);
});

test("no settings file: nulls, and nothing is created", async (t) => {
  const f = device(t);
  rmSync(f.configPath);
  const status = await config_status({}, f.env);
  assert.equal(status.exists, false);
  assert.equal(status.device_id, null);
  assert.equal(status.device_name, null);
  assert.throws(() => readFileSync(f.configPath));
});
