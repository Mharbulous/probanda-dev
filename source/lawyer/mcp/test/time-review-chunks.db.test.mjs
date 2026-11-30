// Reading, staging and re-checking a large day one chunk at a time (docs/Plans/2026-11-30_day-chunking-plan.md
// 4.3 to 4.6). The day is bigDayRecord, put into the store whole. Every fixture is synthetic.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { reviewDateClaim, reviewDateJudge, reviewDateRelease } = await import("../build/time-pipeline/review-date.js");
const { timePipelineGet, timePipelineList } = await import("../build/time-pipeline/backend.js");
const { timeReviewReadDay, timeReviewStageDay } = await import("../build/time-review/tools.js");
const { timeReviewRecheckDay } = await import("../build/time-review/recheck.js");
const { chunkPlan } = await import("../build/time-review/chunks.js");
const { linesFromRows } = await import("../build/time-review/day-read.js");
const { dayEvidenceKey, putRecord } = await import("../build/time-review/records.js");
const { bigDayRecord, chunkedDayRecord } = await import("./helpers/chunked-day.mjs");

const DAY = "2030-06-07";
const NOW = new Date("2030-06-07T20:00:00Z");

function fixture(t, record = bigDayRecord(DAY)) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-chunks-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const appData = join(scratch, "appdata");
  mkdirSync(join(appData, "Coclerk"), { recursive: true });
  const root = join(scratch, "0. CASE DATA");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(appData, "Coclerk", "coclerk.json"), JSON.stringify({ case_data_root: root }));
  const env = { APPDATA: appData, LOCALAPPDATA: process.env.LOCALAPPDATA, COCLERK_PYTHON: process.env.COCLERK_PYTHON };
  const seams = { env, now: () => NOW };
  putRecord("test", dayEvidenceKey(DAY), record, seams);
  const plan = chunkPlan(record, record.legend, new Set());
  return { env, seams, record, plan };
}

const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

/** The n-th (from 0) one-minute block inside chunk k of the plan, two minutes apart. */
function blockIn(f, k, n, extra = {}) {
  const chunk = f.plan.chunks[k - 1];
  const base = Date.parse(chunk.owns_from ?? f.record.rows[0].start) + 120_000 * n;
  return {
    start: iso(base),
    end: iso(base + 60_000),
    matter: "Synthetic Matter A",
    description: `Synthetic work ${k}.${n}`,
    matter_basis: "evidence_names_matter",
    bill_basis: [],
    evidence: [{ source: "syncopaid_captures", ref: "s1" }],
    ...extra,
  };
}

const stage = (f, token, k, blocks) => timeReviewStageDay(DAY, token, blocks, f.seams, k);
const blockIds = (f) => timePipelineList("item", `block:${DAY}:`, f.env).items.map((i) => i.key.slice("block:".length));
const reviewRecord = (f) => JSON.parse(timePipelineGet("item", `review_date:${DAY}`, f.env).value);

test("the fixture day is cut into four chunks", (t) => {
  const f = fixture(t);
  assert.equal(f.plan.chunks.length, 4);
});

// ---- read_day ----------------------------------------------------------------------------------

test("read_day with chunk and format lines serves the chunk's header, CHUNK line, legend and lines", (t) => {
  const f = fixture(t);
  const day = timeReviewReadDay(DAY, f.seams, "lines", undefined, undefined, 2);
  const chunk = f.plan.chunks[1];
  assert.deepEqual(day.evidence.lines, chunk.lines);
  assert.match(day.evidence.lines[0], /^DAY 2030-06-07 \| lines \d+ \| chars \d+$/);
  assert.match(day.evidence.lines[1], /^CHUNK 2 of 4 \| owns \S+\.\.\S+$/);
  assert.deepEqual(day.evidence.lines.slice(2, 4), f.record.legend);
  assert.deepEqual(day.evidence.sources, f.record.sources);
  assert.deepEqual(day.chunk, { index: 2, count: 4, owns_from: chunk.owns_from, owns_to: chunk.owns_to, plan_sha: f.plan.plan_sha });
  assert.deepEqual(Object.keys(day).sort(), ["blocks", "chunk", "clear", "date", "evidence", "readings"]);
  assert.equal(timeReviewReadDay(DAY, f.seams, "lines", undefined, undefined, 1).chunk.owns_from, null);
  assert.equal(timeReviewReadDay(DAY, f.seams, "lines", undefined, undefined, 4).chunk.owns_to, null);
});

test("read_day with chunk 1 and format summary adds the chunk count", (t) => {
  const f = fixture(t);
  const day = timeReviewReadDay(DAY, f.seams, "summary", undefined, undefined, 1);
  assert.equal(day.chunk.count, 4);
  assert.equal(day.chunk.index, 1);
  assert.deepEqual(day.blocks, []);
  assert.equal("chunk" in timeReviewReadDay(DAY, f.seams, "summary"), false);
});

test("read_day refuses a chunk outside the plan as no_such_chunk", (t) => {
  const f = fixture(t);
  assert.throws(
    () => timeReviewReadDay(DAY, f.seams, "lines", undefined, undefined, 5),
    (err) => err.code === "no_such_chunk" && /4 chunks/.test(err.message)
  );
  assert.throws(() => timeReviewReadDay(DAY, f.seams, "summary", undefined, undefined, 9), (err) => err.code === "no_such_chunk");
  assert.throws(() => timeReviewReadDay(DAY, f.seams, "rows", undefined, undefined, 1), /chunk needs format "lines" or "summary"/);
  assert.throws(() => timeReviewReadDay(DAY, f.seams, undefined, undefined, undefined, 1), /chunk needs format "lines" or "summary"/);
  assert.throws(() => timeReviewReadDay(DAY, f.seams, "lines", undefined, `${DAY}:001`, 1), /chunk/);
});

test("read_day without chunk on a chunked day replies as before", (t) => {
  const f = fixture(t);
  const day = timeReviewReadDay(DAY, f.seams, "lines");
  assert.deepEqual(day.evidence.lines, linesFromRows(DAY, f.record.legend, f.record.rows, new Set()));
  assert.equal("chunk" in day, false);
  assert.ok(day.evidence.lines.every((line) => !line.startsWith("CHUNK ")));
});

// ---- stage_day ---------------------------------------------------------------------------------

test("stage_day without chunk on a chunked day is refused chunk_required and writes nothing", (t) => {
  const f = fixture(t);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  const before = timePipelineGet("item", `review_date:${DAY}`, f.env).sha256;
  assert.deepEqual(timeReviewStageDay(DAY, token, [blockIn(f, 1, 0)], f.seams), { status: "chunk_required", date: DAY, chunks: 4 });
  assert.deepEqual(blockIds(f), []);
  assert.equal(timePipelineGet("item", `review_date:${DAY}`, f.env).sha256, before);
  assert.deepEqual(stage(f, token, 5, [blockIn(f, 1, 0)]), { status: "no_such_chunk", date: DAY, chunks: 4 });
  assert.deepEqual(blockIds(f), []);
});

test("a block across a chunk boundary is refused, naming the block", (t) => {
  const f = fixture(t);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  const elsewhere = blockIn(f, 1, 0);
  assert.throws(() => stage(f, token, 2, [blockIn(f, 2, 0), elsewhere]), (err) => {
    assert.match(err.message, /^time_review__stage_day: blocks\[1\] \(/);
    assert.ok(err.message.includes(`${elsewhere.start} to ${elsewhere.end}`));
    assert.match(err.message, /is outside chunk 2, which owns 2030-06-07T\S+\.\.2030-06-07T\S+$/);
    return true;
  });
  const bound = Date.parse(f.plan.chunks[1].owns_to);
  const across = blockIn(f, 2, 0, { start: iso(bound - 60_000), end: iso(bound + 60_000) });
  assert.throws(() => stage(f, token, 2, [across]), /blocks\[0\] .* is outside chunk 2/);
  assert.throws(() => stage(f, token, 2, [blockIn(f, 2, 0, { start: "nonsense", end: "later" })]), /cannot be placed in chunk 2/);
  assert.deepEqual(blockIds(f), []);
});

test("staging chunk 2 again replaces only chunk 2's blocks and numbers above the highest id", (t) => {
  const f = fixture(t);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  assert.equal(stage(f, token, 1, [blockIn(f, 1, 0), blockIn(f, 1, 1)]).status, "staged");
  const second = stage(f, token, 2, [blockIn(f, 2, 0), blockIn(f, 2, 1)]);
  assert.deepEqual(second.blocks.map((b) => b.id), [`${DAY}:003`, `${DAY}:004`]);
  assert.equal(second.chunk, 2);
  assert.equal(stage(f, token, 3, [blockIn(f, 3, 0)]).status, "staged");
  const again = stage(f, token, 2, [blockIn(f, 2, 5)]);
  assert.deepEqual(again.blocks.map((b) => b.id), [`${DAY}:006`]);
  assert.deepEqual(blockIds(f), [`${DAY}:001`, `${DAY}:002`, `${DAY}:005`, `${DAY}:006`]);
  assert.deepEqual(reviewRecord(f).chunks_staged.chunks["2"].blocks, [`${DAY}:006`]);
});

test("chunks_staged holds the token, plan_sha and each chunk's block ids and staged_at", (t) => {
  const f = fixture(t);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  stage(f, token, 1, [blockIn(f, 1, 0), blockIn(f, 1, 1)]);
  stage(f, token, 3, [blockIn(f, 3, 0)]);
  const record = reviewRecord(f);
  assert.deepEqual(record.chunks_staged, {
    token,
    plan_sha: f.plan.plan_sha,
    chunks: {
      1: { blocks: [`${DAY}:001`, `${DAY}:002`], staged_at: NOW.toISOString() },
      3: { blocks: [`${DAY}:003`], staged_at: NOW.toISOString() },
    },
  });
  assert.equal(record.claim.token, token, "the claim is kept");
  assert.equal(record.judged_at, null);
});

test("a stage under a new token deletes the day's blocks and starts chunks_staged again from 001", (t) => {
  const f = fixture(t);
  const first = reviewDateClaim(DAY, "test:chunks", f.seams).token;
  stage(f, first, 1, [blockIn(f, 1, 0), blockIn(f, 1, 1)]);
  stage(f, first, 2, [blockIn(f, 2, 0)]);
  assert.equal(reviewDateRelease(DAY, first, f.seams).status, "released");
  const second = reviewDateClaim(DAY, "test:chunks-again", f.seams).token;
  assert.notEqual(second, first);
  const staged = stage(f, second, 3, [blockIn(f, 3, 0)]);
  assert.deepEqual(staged.blocks.map((b) => b.id), [`${DAY}:001`]);
  assert.deepEqual(blockIds(f), [`${DAY}:001`]);
  const { chunks_staged } = reviewRecord(f);
  assert.equal(chunks_staged.token, second);
  assert.deepEqual(Object.keys(chunks_staged.chunks), ["3"]);
});

test("a changed plan is refused as plan_changed", (t) => {
  const f = fixture(t);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  assert.equal(stage(f, token, 1, [blockIn(f, 1, 0)]).status, "staged");
  // The day's evidence is saved again with the first line of the third chunk gone: its cut moves.
  const moved = { ...f.record, rows: f.record.rows.filter((row) => row.start !== f.plan.chunks[2].owns_from) };
  assert.notEqual(chunkPlan(moved, moved.legend, new Set()).plan_sha, f.plan.plan_sha);
  putRecord("test", dayEvidenceKey(DAY), moved, f.seams);
  const before = blockIds(f);
  assert.deepEqual(stage(f, token, 1, [blockIn(f, 1, 1)]), { status: "plan_changed", date: DAY });
  assert.deepEqual(blockIds(f), before);
});

test("chunk 1 on a one-chunk day stages exactly as without chunk", (t) => {
  const small = chunkedDayRecord(DAY, [{ start: `${DAY}T15:00:00Z`, seconds: 300, every: 3 }]);
  const blocks = (f) => [blockIn(f, 1, 0), blockIn(f, 1, 1)];
  const run = (chunk) => {
    const f = fixture(t, small);
    assert.equal(f.plan.chunks.length, 1);
    const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
    const result = timeReviewStageDay(DAY, token, blocks(f), f.seams, chunk);
    return { result, review: reviewRecord(f), ids: blockIds(f) };
  };
  const without = run(undefined);
  const withOne = run(1);
  assert.equal(without.result.status, "staged");
  assert.deepEqual(withOne.result, without.result);
  assert.deepEqual(withOne.ids, without.ids);
  assert.equal("chunk" in withOne.result, false);
  assert.equal("chunks_staged" in withOne.review, false);
  const f = fixture(t, small);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  assert.deepEqual(timeReviewStageDay(DAY, token, blocks(f), f.seams, 2), { status: "no_such_chunk", date: DAY, chunks: 1 });
});

// ---- recheck_day -------------------------------------------------------------------------------

/** Every chunk staged (2, 2, 1, 1 blocks) and the day judged. */
function judgedDay(t) {
  // Judging fingerprints the day's TimeCamp rows, which must each carry an id. The shared day's fact rows do not.
  const base = bigDayRecord(DAY);
  const rows = base.rows.map((r, i) => (r.source === "timecamp_time_entries" && r.kind !== "line" && r.id === undefined ? { ...r, id: `tc-${i}` } : r));
  const f = fixture(t, { ...base, rows });
  assert.equal(f.plan.chunks.length, 4);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  const counts = [2, 2, 1, 1];
  counts.forEach((count, i) => {
    const blocks = Array.from({ length: count }, (_, n) => blockIn(f, i + 1, n));
    assert.equal(stage(f, token, i + 1, blocks).status, "staged");
  });
  assert.equal(reviewDateJudge(DAY, token, f.seams).status, "judged");
  return f;
}

test("recheck_day without chunk on a chunked day is refused chunk_required", (t) => {
  const f = judgedDay(t);
  assert.deepEqual(timeReviewRecheckDay(DAY, [blockIn(f, 1, 0)], f.seams), { status: "chunk_required", date: DAY, chunks: 4 });
  assert.deepEqual(timeReviewRecheckDay(DAY, [blockIn(f, 1, 0)], f.seams, 5), { status: "no_such_chunk", date: DAY, chunks: 4 });
  assert.deepEqual(timePipelineList("item", `day_recheck:${DAY}:`, f.env).items, []);
});

test("recheck_day with chunk compares only stored blocks that start in that chunk and names the chunk in day_recheck", (t) => {
  const f = judgedDay(t);
  const storedBefore = Object.fromEntries(timePipelineList("item", `block:${DAY}:`, f.env).items.map((i) => [i.key, i.sha256]));
  // Chunk 2 holds blocks 003 and 004. The fresh judgment agrees on the first and names another matter on the second.
  const result = timeReviewRecheckDay(DAY, [blockIn(f, 2, 0), blockIn(f, 2, 1, { matter: "Synthetic Matter B" })], f.seams, 2);
  assert.equal(result.status, "differs");
  assert.equal(result.chunk, 2);
  assert.deepEqual(result.flagged, [`${DAY}:004`]);
  assert.deepEqual(result.differing, [{ block: `${DAY}:004`, reasons: ["matter_differs"] }]);

  const storedAfter = Object.fromEntries(timePipelineList("item", `block:${DAY}:`, f.env).items.map((i) => [i.key, i.sha256]));
  const changed = Object.keys(storedAfter).filter((k) => storedAfter[k] !== storedBefore[k]);
  assert.deepEqual(changed, [`block:${DAY}:004`], "blocks of the other chunks are not compared, so not touched");

  const saved = JSON.parse(timePipelineGet("item", `day_recheck:${DAY}:001`, f.env).value);
  assert.equal(saved.chunk, 2);
  assert.equal(saved.blocks.length, 2);

  // The first chunk's two blocks are compared with a fresh judgment that agrees on both.
  const agreed = timeReviewRecheckDay(DAY, [blockIn(f, 1, 0), blockIn(f, 1, 1)], f.seams, 1);
  assert.equal(agreed.status, "agreed");
  assert.equal(agreed.chunk, 1);
  assert.equal(JSON.parse(timePipelineGet("item", `day_recheck:${DAY}:002`, f.env).value).chunk, 1);

  assert.throws(() => timeReviewRecheckDay(DAY, [blockIn(f, 1, 0)], f.seams, 2), /^.*time_review__recheck_day: blocks\[0\] .* is outside chunk 2/);
});

test("recheck_day on a day of one chunk takes no chunk filter", (t) => {
  const small = chunkedDayRecord(DAY, [{ start: `${DAY}T15:00:00Z`, seconds: 300, every: 3 }]);
  const f = fixture(t, small);
  const { token } = reviewDateClaim(DAY, "test:chunks", f.seams);
  const blocks = [blockIn(f, 1, 0)];
  assert.equal(timeReviewStageDay(DAY, token, blocks, f.seams).status, "staged");
  assert.equal(reviewDateJudge(DAY, token, f.seams).status, "judged");
  assert.equal(timeReviewRecheckDay(DAY, blocks, f.seams).status, "agreed");
});
