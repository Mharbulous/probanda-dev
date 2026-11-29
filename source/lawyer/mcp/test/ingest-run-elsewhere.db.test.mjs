// An ingest begun on one computer is named on the other (#327): matter_data__ingest_run's begin
// leaves a small marker in the matter's synced case-data folder naming the computer, removed when the
// run ends. On another computer (another settings file and another run folder), a begin says the
// ingest was started there and has not finished, and a resume of that run is refused naming it.
// Every name is invented.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { callTool } = await import("../build/dispatch.js");
const { writeCaseDataStores } = await import("./helpers/matter-data-fixture.mjs");
const { dropMarkers, markersElsewhere, readMarkers, writeMarker } = await import("../build/case/ingest-marker.js");

function computers(t) {
  const base = mkdtempSync(join(tmpdir(), "coclerk-ingest-elsewhere-"));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const matterRoot = join(base, "T9999 Scratch Matter");
  const caseDataDir = join(base, "0. CASE DATA", "T9999 Scratch Matter");
  mkdirSync(matterRoot, { recursive: true });
  mkdirSync(caseDataDir, { recursive: true });
  writeFileSync(
    join(matterRoot, "coclerk.json"),
    JSON.stringify({ schema_version: 5, matter_root: matterRoot, case_data_dir: caseDataDir, evidence_sql_path: "4. LAWYER BRIEF\\CoWork\\evidence.sql" }),
    "utf-8"
  );
  writeCaseDataStores(caseDataDir, "");
  /** One computer: its own settings file, run folders and locks. */
  const computer = (name, id) => {
    const home = join(base, name);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "probanda.json"), JSON.stringify({ version: 1, device_id: id.repeat(32), device_name: name }), "utf-8");
    return {
      env: { ...process.env, COCLERK_CONFIG_PATH: join(home, "probanda.json"), COCLERK_INGEST_RUN_ROOT: join(home, "runs"), COCLERK_CASE_LOCK_ROOT: join(home, "locks") },
    };
  };
  return { matterRoot, caseDataDir, office: computer("OFFICE-PC", "a"), home: computer("HOME-PC", "b") };
}

/** Runs the tool as `computer` does: its env for the call. */
async function on(computer, args) {
  const saved = { ...process.env };
  Object.assign(process.env, computer.env);
  try {
    return await callTool({}, "matter_data__ingest_run", args);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test("an ingest begun on one computer and not ended is named when the other computer begins or resumes it", async (t) => {
  const m = computers(t);
  const first = await on(m.office, { matter_root: m.matterRoot, action: "begin", mode: "attended" });
  assert.equal(first.ok, true);
  const second = await on(m.home, { matter_root: m.matterRoot, action: "begin", mode: "attended" });
  assert.match(JSON.stringify(second), /started on OFFICE-PC/);
  const resumed = await on(m.home, { matter_root: m.matterRoot, action: "begin", mode: "attended", resume: first.run_id });
  assert.match(JSON.stringify(resumed), /started on OFFICE-PC/);
});

test("a marker is removed only by the computer that wrote it", async (t) => {
  const m = computers(t);
  const run = "0f0e0d0c-0b0a-4908-8706-050403020100";
  writeMarker(m.matterRoot, run, run, new Date().toISOString(), m.office.env);
  assert.deepEqual(markersElsewhere(m.matterRoot, m.home.env).map((x) => [x.run, x.device_name]), [[run, "OFFICE-PC"]]);
  assert.deepEqual(markersElsewhere(m.matterRoot, m.office.env), []);
  dropMarkers(m.matterRoot, [run], m.home.env);
  assert.equal(readMarkers(m.matterRoot, m.office.env).length, 1);
  dropMarkers(m.matterRoot, [run], m.office.env);
  assert.equal(readMarkers(m.matterRoot, m.office.env).length, 0);
});

// The run folders are Windows paths (ingest-run.ts), so a run's end is found only on Windows.
test("an ingest that ended leaves no marker, so the other computer names nothing", { skip: process.platform !== "win32" && "ingest run folders resolve only on Windows" }, async (t) => {
  const m = computers(t);
  const first = await on(m.office, { matter_root: m.matterRoot, action: "begin", mode: "attended" });
  const ended = await on(m.office, { matter_root: m.matterRoot, action: "end", run_id: first.run_id });
  assert.equal(ended.ok, true, JSON.stringify(ended));
  const second = await on(m.home, { matter_root: m.matterRoot, action: "begin", mode: "attended" });
  assert.equal(second.ok, true);
  assert.doesNotMatch(JSON.stringify(second), /OFFICE-PC/);
});
