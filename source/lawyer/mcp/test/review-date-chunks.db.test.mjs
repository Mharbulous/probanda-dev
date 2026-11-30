// review_date__judge and review_date__status on a day cut into chunks (day-chunking plan 4.7): a
// chunked date is judged only once every chunk is staged under the caller's token. The test writes
// the review-date record's chunks_staged field directly (shape 4.6), so it does not depend on stage_day.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { reviewDateClaim, reviewDateJudge, reviewDateStatus } = await import("../build/time-pipeline/review-date.js");
const { REVIEW_DATE_NAMESPACE, REVIEW_DATE_PREFIX, timePipelineGet } = await import("../build/time-pipeline/backend.js");
const { putRecord, dayEvidenceKey } = await import("../build/time-review/records.js");
const { loadChunkPlan } = await import("../build/time-review/chunks.js");
const { bigDayRecord, chunkedDayRecord } = await import("./helpers/chunked-day.mjs");

const DATE = "2026-07-31";
const START = Date.parse("2026-11-30T09:00:00.000Z");

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-review-date-chunks-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const seams = {
    env: { APPDATA: appData, LOCALAPPDATA: process.env.LOCALAPPDATA, COCLERK_PYTHON: process.env.COCLERK_PYTHON },
    now: () => new Date(START),
  };
  return seams;
}

/** A big day saved as day_evidence, and a claim on it. */
function chunkedFixture(t) {
  const seams = fixture(t);
  // The helper's TimeCamp FACT row has no entry id, which the judge's fingerprint refuses, so it is left out.
  const record = bigDayRecord(DATE);
  record.rows = record.rows.filter((row) => !(row.source === "timecamp_time_entries" && row.kind === "fact"));
  putRecord("test", dayEvidenceKey(DATE), record, seams);
  const plan = loadChunkPlan(DATE, seams);
  assert.equal(plan.chunks.length, 4);
  const { token } = reviewDateClaim(DATE, "test:run", seams);
  return { seams, plan, token };
}

/** Write chunks_staged into the date's review record, as stage_day would. */
function stage(seams, chunksStaged) {
  const key = REVIEW_DATE_PREFIX + DATE;
  const record = JSON.parse(timePipelineGet(REVIEW_DATE_NAMESPACE, key, seams.env).value);
  putRecord("test", key, { ...record, chunks_staged: chunksStaged }, seams);
}

const stagedAs = (token, plan_sha, ks) => ({
  token,
  plan_sha,
  chunks: Object.fromEntries(ks.map((k) => [String(k), { blocks: [`${DATE}:${String(k).padStart(3, "0")}`], staged_at: "2026-11-30T09:01:00.000Z" }])),
});

test("judge on a chunked day with no chunk staged is refused chunks_missing listing every chunk", (t) => {
  const { seams, token } = chunkedFixture(t);
  assert.deepEqual(reviewDateJudge(DATE, token, seams), { status: "chunks_missing", date: DATE, missing: [1, 2, 3, 4] });
  assert.equal(reviewDateStatus([DATE], seams).dates[0].status, "in_progress");
});

test("judge lists only the chunks still missing", (t) => {
  const { seams, plan, token } = chunkedFixture(t);
  stage(seams, stagedAs(token, plan.plan_sha, [1, 3]));
  assert.deepEqual(reviewDateJudge(DATE, token, seams), { status: "chunks_missing", date: DATE, missing: [2, 4] });
});

test("judge refuses chunks staged under another token as chunks_missing", (t) => {
  const { seams, plan, token } = chunkedFixture(t);
  stage(seams, stagedAs("another-token", plan.plan_sha, [1, 2, 3, 4]));
  assert.deepEqual(reviewDateJudge(DATE, token, seams), { status: "chunks_missing", date: DATE, missing: [1, 2, 3, 4] });
});

test("judge refuses a changed plan as plan_changed", (t) => {
  const { seams, token } = chunkedFixture(t);
  stage(seams, stagedAs(token, "0".repeat(64), [1, 2, 3, 4]));
  assert.deepEqual(reviewDateJudge(DATE, token, seams), { status: "plan_changed", date: DATE });
  assert.equal(reviewDateStatus([DATE], seams).dates[0].status, "in_progress");
});

test("judge judges once every chunk is staged under the caller's token", (t) => {
  const { seams, plan, token } = chunkedFixture(t);
  stage(seams, stagedAs(token, plan.plan_sha, [1, 2, 3, 4]));
  const result = reviewDateJudge(DATE, token, seams);
  assert.equal(result.status, "judged");
  assert.equal(result.judged_by, "test:run");
  assert.equal(reviewDateStatus([DATE], seams).dates[0].status, "judged");
});

test("judge on a one-chunk day checks nothing new", (t) => {
  const seams = fixture(t);
  putRecord("test", dayEvidenceKey(DATE), chunkedDayRecord(DATE, [{ start: `${DATE}T09:00:00Z`, seconds: 300, every: 3, title: "OUTLOOK.EXE" }]), seams);
  assert.equal(loadChunkPlan(DATE, seams).chunks.length, 1);
  const { token } = reviewDateClaim(DATE, "test:run", seams);
  assert.equal(reviewDateJudge(DATE, token, seams).status, "judged");
});

test("status lists the chunks staged under the live claim", (t) => {
  const { seams, plan, token } = chunkedFixture(t);
  assert.equal("chunks_staged" in reviewDateStatus([DATE], seams).dates[0], false);
  stage(seams, stagedAs(token, plan.plan_sha, [3, 1]));
  assert.deepEqual(reviewDateStatus([DATE], seams).dates[0].chunks_staged, [1, 3]);
  stage(seams, stagedAs("another-token", plan.plan_sha, [1, 2]));
  assert.equal("chunks_staged" in reviewDateStatus([DATE], seams).dates[0], false);
});
