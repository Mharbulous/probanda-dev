// Day chunking: src/time-review/chunks.ts, on synthetic days only.

import assert from "node:assert/strict";
import { test } from "node:test";

import { Y_CHARS, Z_CHARS, blockFitsChunk, chunkLinesFor, chunkPlan, chunkReport, startsInChunk } from "../build/time-review/chunks.js";
import { linesFromRows } from "../build/time-review/day-read.js";
import { BIG_DAY_GAPS, bigDayRecord, chunkedDayRecord } from "./helpers/chunked-day.mjs";

const DAY = "2026-07-31";
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const size = (line) => [...line].length;
const plan = (record, read = new Set()) => chunkPlan(record, record.legend, read);
// A planted gap measures EVERY seconds longer: a gap runs from the last capture's start (spec 5.1),
// and every fixture capture lasts EVERY seconds.
const EVERY = 3;

/** Stretches laid end to end from `startIso`: a part is {rows} (a capture every 3 seconds) or a
 * number, the quiet gap in seconds before the next stretch. */
function lay(startIso, parts) {
  const spec = [];
  let at = Date.parse(startIso);
  for (const part of parts) {
    if (typeof part === "number") {
      at += part * 1000;
      continue;
    }
    spec.push({ start: iso(at), seconds: part.rows * 3, every: 3, title: part.title ?? "WINWORD.EXE" });
    at += part.rows * 3 * 1000;
  }
  return spec;
}

const anchorIds = (lines) => lines.filter((l) => l.startsWith("sc\t[")).map((l) => l.split("\t")[1]);
const withEvent = (record, summary, start, end) => ({
  ...record,
  rows: [...record.rows, { source: "gcal_events", kind: "line", ids: [`g-${summary}`], count: 1, start, end, abuts: "0", summary }],
});

// Three stretches of about 160,000 characters with equal one-hour gaps: over Y in all.
const equalGaps = () => chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, [{ rows: 1750 }, 3600, { rows: 1750 }, 3600, { rows: 1750 }]));

test("a day at or under 400,000 characters is one whole chunk owning the whole day", () => {
  const record = chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, [{ rows: 400 }, 7200, { rows: 400 }]));
  const read = new Set(["cap3"]);
  const p = plan(record, read);
  assert.equal(p.plan, "whole");
  assert.equal(p.chunks.length, 1);
  const [chunk] = p.chunks;
  assert.equal(chunk.index, 1);
  assert.equal(chunk.owns_from, null);
  assert.equal(chunk.owns_to, null);
  assert.equal(p.cut_gap_seconds, null);
  assert.ok(chunk.chars <= Y_CHARS);
  // The same lines the day has always had, byte for byte.
  assert.deepEqual(chunk.lines, linesFromRows(DAY, record.legend, record.rows, read));
  assert.equal(p.plan_sha, plan(record).plan_sha);
  assert.deepEqual(chunkLinesFor(p, 1), chunk);
  assert.equal(chunkLinesFor(p, 2), undefined);
});

test("a day over 1,100,000 characters is cut at its longest gaps only", () => {
  const record = bigDayRecord(DAY);
  const p = plan(record);
  assert.equal(p.plan, "gaps");
  assert.equal(p.cut_gap_seconds, 7200 + EVERY);
  // The captures in time order: a cut sits before each capture that follows a gap of 7,200 s or more.
  const captures = record.rows.filter((r) => r.source === "syncopaid_captures");
  const expected = [];
  captures.forEach((row, i) => {
    if (i > 0 && (Date.parse(row.start) - Date.parse(captures[i - 1].start)) / 1000 >= 7200 + EVERY) expected.push(row.start);
  });
  assert.equal(expected.length, 3);
  assert.deepEqual(p.chunks.slice(1).map((c) => c.owns_from), expected);
  assert.deepEqual(p.chunks.map((c) => c.owns_to), [...expected, null]);
  for (const chunk of p.chunks) assert.ok(chunk.chars <= Z_CHARS, `chunk ${chunk.index} has ${chunk.chars}`);
  assert.deepEqual(p.gaps.map((g) => g.seconds), [BIG_DAY_GAPS[0], 7200, 2400, 600].map((g) => g + EVERY));
  assert.equal(p.gaps[1].count, 2);
  assert.ok(p.chunks.every((c) => !c.forced));
});

test("gaps of equal length are cut together", () => {
  const p = plan(equalGaps());
  assert.equal(p.plan, "gaps");
  assert.equal(p.cut_gap_seconds, 3600 + EVERY);
  assert.equal(p.chunks.length, 3);
  for (const chunk of p.chunks) assert.ok(chunk.chars <= Z_CHARS);
});

test("screen captures count at their start only, so captures chained end to start still leave their gaps", () => {
  // As the import saves them: each capture ends at the next capture's start, the last one at its own.
  const record = equalGaps();
  const captures = record.rows.filter((r) => r.source === "syncopaid_captures");
  captures.forEach((row, i) => (row.end = (captures[i + 1] ?? row).start));
  const p = plan(record);
  assert.equal(p.plan, "gaps");
  assert.equal(p.cut_gap_seconds, 3600 + EVERY);
  assert.equal(p.chunks.length, 3);
});

test("the same rows give the same plan and plan_sha twice", () => {
  const record = bigDayRecord(DAY);
  const first = plan(record);
  const second = plan(structuredClone(record));
  assert.deepEqual(first, second);
  assert.match(first.plan_sha, /^[0-9a-f]{64}$/);
  assert.notEqual(first.plan_sha, plan(equalGaps()).plan_sha);
});

test("a spanning line across a cut is served whole to both chunks", () => {
  const p = plan(bigDayRecord(DAY));
  const holding = p.chunks.filter((c) => c.lines.some((l) => l.startsWith("tte\t[e1]")));
  assert.deepEqual(holding.map((c) => c.index), [2, 3]);
  const lineOf = (c) => c.lines.find((l) => l.startsWith("tte\t[e1]"));
  assert.equal(lineOf(holding[0]), lineOf(holding[1]));
});

test("a spanning line inside a gap goes to the chunk before the gap", () => {
  const base = equalGaps();
  const firstEnd = Date.parse(`${DAY}T08:00:00Z`) + 1750 * 3 * 1000;
  const record = withEvent(base, "Hearing away from the desk", iso(firstEnd + 1200 * 1000), iso(firstEnd + 2400 * 1000));
  const holding = plan(record).chunks.filter((c) => c.lines.some((l) => l.includes("Hearing away from the desk")));
  assert.deepEqual(holding.map((c) => c.index), [1]);
});

test("FACT lines, start-less lines and all-day events are in every chunk", () => {
  const record = bigDayRecord(DAY);
  record.rows.push({ source: "gcal_events", kind: "line", ids: ["g-nostart"], count: 1, abuts: "0", summary: "A line with no start" });
  const p = plan(record);
  assert.equal(p.chunks.length, 4);
  for (const needle of ["FACT\tgc\tcalendar", "FACT\ttte\ttask 2", "[all-day] L8212 reply due", "A line with no start"]) {
    for (const chunk of p.chunks) assert.ok(chunk.lines.some((l) => l.includes(needle)), `chunk ${chunk.index} lacks ${needle}`);
  }
});

test("a SHOT line is served at the end of its sc line's chunk and in no other", () => {
  const record = bigDayRecord(DAY);
  const read = new Set(["cap5", "cap2500", "cap5000", "cap8000"]);
  const p = plan(record, read);
  for (const [id, capture] of [["s5", "cap5"], ["s2500", "cap2500"], ["s5000", "cap5000"], ["s8000", "cap8000"]]) {
    const holding = p.chunks.filter((c) => c.lines.includes(`SHOT ${id} ${capture}`));
    assert.equal(holding.length, 1, `${capture} is in ${holding.length} chunks`);
    const lines = holding[0].lines;
    assert.ok(lines.indexOf(`SHOT ${id} ${capture}`) > lines.findLastIndex((l) => !l.startsWith("SHOT ")));
    assert.ok(lines.some((l) => l.startsWith("sc\t[") && l.split("\t")[1] === `[${id}]`));
  }
});

test("a continuous stretch between Z and Y stays one chunk", () => {
  const record = chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, [{ rows: 3300 }, 3600, { rows: 1500 }]));
  const p = plan(record);
  assert.equal(p.plan, "gaps");
  assert.equal(p.chunks.length, 2);
  assert.ok(p.chunks[0].chars > Z_CHARS && p.chunks[0].chars <= Y_CHARS);
  assert.ok(p.chunks[0].continuous);
  assert.ok(p.chunks[1].chars <= Z_CHARS);
});

test("a second continuous stretch over Z is a forced split at its own longest gaps under 5 minutes", () => {
  const record = chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, [{ rows: 1500 }, 120, { rows: 1500 }, 3600, { rows: 1500 }, 120, { rows: 1500 }]));
  const p = plan(record);
  assert.equal(p.plan, "forced");
  assert.equal(p.chunks.length, 3);
  const kept = p.chunks.filter((c) => c.chars > Z_CHARS);
  assert.equal(kept.length, 1);
  assert.ok(kept[0].chars <= Y_CHARS && kept[0].continuous && !kept[0].forced);
  assert.deepEqual(p.chunks.filter((c) => c.forced).map((c) => c.index).length, 2);
  for (const chunk of p.chunks.filter((c) => c !== kept[0])) assert.ok(chunk.chars <= Z_CHARS);
  assert.equal(p.cut_gap_seconds, 3600 + EVERY);
});

test("a continuous stretch over Y is forced and the exception goes to the largest stretch at or under Y", () => {
  const parts = [{ rows: 1000 }, 120, { rows: 1000 }, 120, { rows: 1000 }, 120, { rows: 1000 }, 120, { rows: 1000 }, 3600, { rows: 3200 }];
  const p = plan(chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, parts)));
  assert.equal(p.plan, "forced");
  const last = p.chunks.at(-1);
  assert.ok(last.chars > Z_CHARS && last.chars <= Y_CHARS, `last chunk has ${last.chars}`);
  assert.equal(last.forced, false);
  assert.ok(p.chunks.length > 2);
  for (const chunk of p.chunks.slice(0, -1)) {
    assert.ok(chunk.forced);
    assert.ok(chunk.chars <= Z_CHARS);
  }
});

test("a forced stretch is cut the fewest times, each cut at the longest gap its window offers", () => {
  // One continuous stretch over Y: 24 runs of 100 captures with mixed gaps under the floor, then a
  // dense run of 3,000 captures with one 20-second gap in its middle. The dense run is over Z, so its
  // 20-second gap must be cut, and every longer gap becomes a candidate. Fewest: one more cut, in the
  // runs, where both parts fit; the longest gap there is the 250-second one after run 16.
  const cycle = [40, 70, 100, 130, 160, 190, 220, 250];
  const parts = [];
  for (let r = 0; r < 24; r += 1) parts.push({ rows: 100 }, r < 23 ? cycle[r % cycle.length] : 200);
  parts.push({ rows: 1500 }, 20, { rows: 1500 });
  const record = chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, parts));
  const p = plan(record);
  assert.equal(p.plan, "forced");
  assert.equal(p.cut_gap_seconds, null);
  for (const chunk of p.chunks) assert.ok(chunk.chars <= Z_CHARS, `chunk ${chunk.index} has ${chunk.chars}`);

  const captures = record.rows.filter((r) => r.source === "syncopaid_captures");
  const startOf = (i) => Date.parse(captures[i].start);
  const gapBefore = (i) => (startOf(i) - startOf(i - 1)) / 1000;
  // Two chunks cannot fit: the dense run's middle is the only cut it allows, and everything before it is over Z.
  const lineSize = new Map(linesFromRows(DAY, record.legend, record.rows, new Set()).filter((l) => l.startsWith("sc\t[")).map((l) => [l.split("\t")[1], size(l)]));
  const sizeOfCaptures = (from, to) => captures.slice(from, to).reduce((n, row) => n + lineSize.get(`[${row.ids[0]}]`), 0);
  assert.ok(sizeOfCaptures(0, 2400 + 1500) > Z_CHARS);
  assert.equal(p.chunks.length, 3);
  assert.deepEqual(p.chunks.slice(1).map((c) => c.owns_from), [captures[1600].start, captures[2400 + 1500].start]);

  // Every anchor line is in exactly one chunk.
  const seen = new Map();
  for (const chunk of p.chunks) for (const id of anchorIds(chunk.lines)) seen.set(id, (seen.get(id) ?? 0) + 1);
  assert.equal(seen.size, captures.length);
  assert.ok([...seen.values()].every((n) => n === 1));

  // Each cut, moved alone to any other capture between its neighbouring cuts where both parts still
  // fit, would sit at a gap no longer than its own.
  const firstOf = p.chunks.map((c) => (c.owns_from === null ? 0 : captures.findIndex((r) => r.start === c.owns_from)));
  const overhead = p.chunks.map((c, j) => c.chars - sizeOfCaptures(firstOf[j], firstOf[j + 1] ?? captures.length));
  for (let j = 1; j < p.chunks.length; j += 1) {
    const lo = firstOf[j - 1];
    const hi = firstOf[j + 1] ?? captures.length;
    for (let i = lo + 1; i < hi; i += 1) {
      const fits = overhead[j - 1] + sizeOfCaptures(lo, i) <= Z_CHARS && overhead[j] + sizeOfCaptures(i, hi) <= Z_CHARS;
      if (fits) assert.ok(gapBefore(i) <= gapBefore(firstOf[j]), `cut ${j} at capture ${firstOf[j]} passes a longer gap at capture ${i}`);
    }
  }
});

test("blocks inside the owned interval fit and blocks across a bound do not, as ISO instants and as local clock times", () => {
  const p = plan(bigDayRecord(DAY));
  const chunk = p.chunks[1];
  const from = Date.parse(chunk.owns_from);
  const to = Date.parse(chunk.owns_to);
  assert.equal(blockFitsChunk(iso(from + 60_000), iso(to - 60_000), chunk), true);
  assert.equal(blockFitsChunk(iso(from), iso(to), chunk), true);
  assert.equal(blockFitsChunk(iso(from - 60_000), iso(to - 60_000), chunk), false);
  assert.equal(blockFitsChunk(iso(from + 60_000), iso(to + 60_000), chunk), false);
  assert.equal(startsInChunk(iso(from), chunk), true);
  assert.equal(startsInChunk(iso(to), chunk), false);
  assert.equal(startsInChunk(iso(from - 1000), chunk), false);
  assert.equal(blockFitsChunk(iso(0), iso(1000), p.chunks[0]), true);
  assert.equal(blockFitsChunk(iso(Date.parse(p.chunks[3].owns_from)), iso(to + 86_400_000), p.chunks[3]), true);

  const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  const lower = new Date(from).getHours() * 60 + new Date(from).getMinutes();
  const upper = new Date(to).getHours() * 60 + new Date(to).getMinutes() + (new Date(to).getSeconds() > 0 ? 1 : 0);
  if (lower + 2 < upper && upper < 24 * 60 && lower > 0) {
    assert.equal(blockFitsChunk(clock(lower + 1), clock(upper - 1), chunk), true);
    assert.equal(blockFitsChunk(clock(lower), clock(upper), chunk), true);
    assert.equal(blockFitsChunk(clock(lower - 1), clock(upper - 1), chunk), false);
    assert.equal(blockFitsChunk(clock(lower + 1), clock(upper + 1), chunk), false);
    assert.equal(startsInChunk(clock(lower), chunk), true);
    assert.equal(startsInChunk(clock(lower - 1), chunk), false);
  }
  assert.equal(blockFitsChunk("noon", "13:00", chunk), "unreadable");
  assert.equal(blockFitsChunk("10:00", iso(to), chunk), "unreadable");
  assert.equal(startsInChunk("later", chunk), "unreadable");
});

test("each chunk's DAY header counts its own lines and characters, CHUNK line included", () => {
  const p = plan(bigDayRecord(DAY), new Set(["cap5", "cap2500"]));
  assert.equal(p.chunks.length, 4);
  p.chunks.forEach((chunk, i) => {
    const body = chunk.lines.slice(1);
    const header = /^DAY (\S+) \| lines (\d+) \| chars (\d+)$/.exec(chunk.lines[0]);
    assert.ok(header, chunk.lines[0]);
    assert.equal(header[1], DAY);
    assert.equal(Number(header[2]), body.length);
    assert.equal(Number(header[3]), body.reduce((n, l) => n + size(l), 0));
    assert.equal(chunk.line_count, body.length);
    assert.equal(chunk.chars, Number(header[3]));
    assert.equal(chunk.lines[1], `CHUNK ${i + 1} of 4 | owns ${chunk.owns_from ?? ""}..${chunk.owns_to ?? ""}`);
    assert.ok(chunk.lines[2].startsWith("SOURCES "));
  });
});

test("every anchor line is in exactly one chunk", () => {
  const record = bigDayRecord(DAY);
  const p = plan(record);
  const seen = new Map();
  for (const chunk of p.chunks) for (const id of anchorIds(chunk.lines)) seen.set(id, (seen.get(id) ?? 0) + 1);
  const wanted = record.rows.filter((r) => r.source === "syncopaid_captures");
  assert.equal(seen.size, wanted.length);
  assert.ok([...seen.values()].every((n) => n === 1));
});

test("chunkReport gives counts and no line text", () => {
  const record = bigDayRecord(DAY);
  const report = chunkReport(record, record.legend, new Set(["cap5", "cap9"]));
  const text = JSON.stringify(report);
  for (const secret of ["Draft notice", "OUTLOOK.EXE", "WINWORD.EXE", "Marlowe", "L8212", "Debt Collection"]) assert.ok(!text.includes(secret), secret);
  assert.equal(
    Object.values(report.by_kind).reduce((n, k) => n + k.chars, 0),
    report.day.chars
  );
  assert.equal(report.by_kind.SHOT.lines, 2);
  assert.equal(report.by_kind.FACT.lines, 2);
  assert.equal(report.by_kind.legend.lines, 2);
  assert.equal(report.chunks.length, 4);
  for (const chunk of report.chunks) assert.deepEqual(Object.keys(chunk).sort(), ["chars", "continuous", "forced", "index", "lines", "owns_from", "owns_to"]);
});

test("chunkReport passes section 10.1's condition on the big fixture", () => {
  const record = bigDayRecord(DAY);
  const report = chunkReport(record, record.legend, new Set());
  assert.equal(report.chunk_plan, "gaps");
  assert.equal(report.stop, null);
  assert.ok(report.shared_chars < 125_000);
  assert.equal(report.min_chunks, Math.ceil((report.day.chars - report.shared_chars) / (Z_CHARS - report.shared_chars)));
  assert.ok(report.chunks.length >= report.min_chunks);
  assert.equal(report.anchors.served, report.anchors.day);
  assert.equal(report.anchors.each_once, true);
  assert.equal(report.pass, true);
  assert.equal(chunkReport(chunkedDayRecord(DAY, lay(`${DAY}T08:00:00Z`, [{ rows: 100 }])), record.legend, new Set()).pass, false);
});
