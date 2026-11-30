// save_evidence's chunk plan (docs/Plans/2026-11-30_day-chunking-plan.md 4.2), through the store.
// Every fixture is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { timecampingDataExecute } = await import("../build/timecamping/backend.js");
const { timecampingDataMigrate } = await import("../build/timecamping/migrate.js");
const { timeReviewSaveEvidence } = await import("../build/time-review/tools.js");
const { Y_CHARS, Z_CHARS } = await import("../build/time-review/chunks.js");
const { volumeDaySql } = await import("./helpers/volume-day.mjs");
const { chunkedDaySql, CHUNKED_DAY_GAPS } = await import("./helpers/chunked-day-sql.mjs");

async function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-chunks-save-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(join(root, "_practice"), { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const env = { ...process.env, APPDATA: appData };
  await timecampingDataMigrate(env);
  return { env, seams: { env } };
}

test("save_evidence on a day over 400,000 characters returns chunk_plan gaps and each chunk's lines, chars, from and to", async (t) => {
  const f = await fixture(t);
  const day = "2026-09-12";
  await timecampingDataExecute(chunkedDaySql(day), f.env);
  const saved = timeReviewSaveEvidence(day, undefined, undefined, f.seams);
  t.diagnostic(`chunked day: ${saved.lines} lines, ${saved.chars} chars`);
  assert.equal(saved.status, "saved");
  assert.ok(saved.chars > Y_CHARS, `the fixture day is ${saved.chars} characters`);
  assert.equal(saved.chunk_plan, "gaps");
  assert.equal(saved.chunks.length, CHUNKED_DAY_GAPS.length + 1);
  saved.chunks.forEach((chunk, i) => {
    assert.deepEqual(Object.keys(chunk).sort(), ["chars", "from", "index", "lines", "to"]);
    assert.equal(chunk.index, i + 1);
    assert.ok(chunk.chars > 0 && chunk.chars <= Z_CHARS, `chunk ${chunk.index} has ${chunk.chars} characters`);
    assert.ok(chunk.lines > 0);
    assert.equal(chunk.from, i === 0 ? null : saved.chunks[i].from);
    assert.equal(chunk.to, i === saved.chunks.length - 1 ? null : saved.chunks[i + 1].from);
  });
  assert.equal(typeof saved.chunks[1].from, "string");
  assert.equal(typeof saved.chunks[2].from, "string");
});

test("save_evidence on the volume day returns one chunk and whole", async (t) => {
  const f = await fixture(t);
  const day = "2026-09-10";
  await timecampingDataExecute(volumeDaySql(day), f.env);
  const saved = timeReviewSaveEvidence(day, undefined, undefined, f.seams);
  assert.equal(saved.status, "saved");
  assert.ok(saved.chars <= Y_CHARS);
  assert.equal(saved.chunk_plan, "whole");
  assert.deepEqual(saved.chunks, [{ index: 1, lines: saved.lines, chars: saved.chars, from: null, to: null }]);
});
