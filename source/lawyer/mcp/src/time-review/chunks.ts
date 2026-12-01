// Day chunking (docs/Specs/2026-11-30_day-chunking-spec.md): a day whose saved lines are over Y
// characters is cut by code, at its longest quiet gaps, into chunks that one reviewer each can read.
// The plan is a pure function of the saved day-evidence rows. Nothing about it is stored.

import { createHash } from "node:crypto";

import { timePipelineList } from "../time-pipeline/backend.js";
import type { ReviewDateSeams } from "../time-pipeline/review-date.js";
import { linesFromRows } from "./day-read.js";
import { READING_PREFIX } from "./page.js";
import { type DayEvidenceRecord, type DayEvidenceRow, NAMESPACE, envOf, readDayEvidence } from "./records.js";
import { clockMinutes } from "./restructure.js";

export const Y_CHARS = 400_000; // The most one reviewer reads (day-reviewer.md step 2).
export const Z_CHARS = 250_000; // Preferred chunk size: an ordinary day, which reviewers already judge well.
export const FLOOR_SECONDS = 300; // /timecamping Step 5's block of screen work: captures under 5 minutes apart.

export interface Chunk {
  index: number; // 1-based
  owns_from: string | null; // the `start` string of the chunk's first anchor row, verbatim; null for chunk 1
  owns_to: string | null; // the next chunk's owns_from; null for the last chunk
  lines: string[]; // DAY header, CHUNK line, legend, the chunk's FACT/evidence lines, its SHOT lines
  line_count: number; // the header's N: lines.length - 1
  chars: number; // the header's M
  continuous: boolean; // no anchor gap >= FLOOR_SECONDS inside the owned interval
  forced: boolean; // owns an end made by a forced cut (a gap under FLOOR_SECONDS)
}

export interface ChunkPlan {
  plan: "whole" | "gaps" | "forced";
  plan_sha: string; // sha256 hex of JSON.stringify(chunks.slice(1).map(c => c.owns_from)); "[]" for whole
  cut_gap_seconds: number | null; // gk; null for whole, and for forced when no gap >= floor was cut
  gaps: { seconds: number; count: number }[]; // distinct anchor gaps >= FLOOR_SECONDS, longest first
  chunks: Chunk[];
}

export interface ChunkReport {
  day: { lines: number; chars: number };
  by_kind: Record<string, { lines: number; chars: number }>;
  shared_chars: number;
  gaps: { seconds: number; count: number }[];
  cut_gap_seconds: number | null;
  chunk_plan: ChunkPlan["plan"];
  chunks: { index: number; owns_from: string | null; owns_to: string | null; lines: number; chars: number; continuous: boolean; forced: boolean }[];
  anchors: { day: number; served: number; each_once: boolean };
  min_chunks: number | null;
  stop: "shared_near_z" | null;
  pass: boolean;
}

const ANCHOR_SOURCES = new Set(["timecamp_computer_activities", "syncopaid_captures", "telus_calls", "telus_calls:iphone", "sent_mail"]);
/** A capture is an instant. Its saved end is the next capture's start, set at import, so a gap is
 * measured from its start only (spec 5.1). */
const START_ONLY_SOURCE = "syncopaid_captures";

/** The alias each source has in splice.sql's legend, for the report's size by kind. */
const KIND_OF: Record<string, string> = {
  timecamp_computer_activities: "tca",
  syncopaid_captures: "sc",
  telus_calls: "tc",
  "telus_calls:iphone": "ip",
  sent_mail: "sm",
  timecamp_time_entries: "tte",
  gcal_events: "gc",
  icloud_events: "ic",
};

const SHARED_CHARS_STOP = Z_CHARS / 2;

const sizeOf = (line: string): number => [...line].length;

type Kind = "anchor" | "spanning" | "shared";

interface Info {
  index: number;
  kind: Kind;
  startMs: number; // anchors and spanning rows only
  endMs: number; // an open end is +Infinity for a spanning row
  chars: number; // the evidence line and its SHOT lines
  lines: number;
  lineChars: number; // the evidence line alone
  shotLines: number;
  shotChars: number;
  pos: number; // anchors: the position in the sorted anchors
}

interface Ctx {
  date: string;
  legend: string[];
  rows: DayEvidenceRow[];
  read: Set<string>;
  legendChars: number;
  infos: Info[];
  anchors: Info[]; // sorted by start
  spans: Info[];
  sharedLines: number;
  sharedChars: number;
  gapAt: number[]; // gapAt[i]: whole seconds between the latest end before anchor i and its start, 0 when none
  preLines: number[]; // preLines[i]: lines of anchors [0, i)
  preChars: number[];
  bigPre: number[]; // bigPre[i]: gaps >= FLOOR_SECONDS among anchors 1..i
}

function describe(date: string, legend: string[], rows: DayEvidenceRow[], read: Set<string>): Ctx {
  const infos: Info[] = rows.map((row, index) => {
    const body = linesFromRows(date, legend, [row], read).slice(1 + legend.length);
    const start = typeof row.start === "string" ? Date.parse(row.start) : Number.NaN;
    const summary = typeof row.summary === "string" ? row.summary : "";
    let kind: Kind;
    if (row.kind === "fact" || !Number.isFinite(start) || summary.includes("[all-day]")) kind = "shared";
    else if (ANCHOR_SOURCES.has(row.source)) kind = "anchor";
    else kind = "spanning";
    const end = typeof row.end === "string" ? Date.parse(row.end) : Number.NaN;
    const endMs = row.source === START_ONLY_SOURCE ? start : Number.isFinite(end) ? end : kind === "spanning" ? Number.POSITIVE_INFINITY : start;
    const lineChars = sizeOf(body[0]);
    const shotChars = body.slice(1).reduce((n, line) => n + sizeOf(line), 0);
    return { index, kind, startMs: start, endMs: kind === "anchor" ? Math.max(start, endMs) : endMs, chars: lineChars + shotChars, lines: body.length, lineChars, shotLines: body.length - 1, shotChars, pos: -1 };
  });
  const anchors = infos.filter((i) => i.kind === "anchor").sort((a, b) => a.startMs - b.startMs || a.index - b.index);
  anchors.forEach((a, pos) => (a.pos = pos));
  const gapAt = new Array<number>(anchors.length).fill(0);
  const bigPre = new Array<number>(anchors.length).fill(0);
  let latest = Number.NEGATIVE_INFINITY;
  anchors.forEach((a, i) => {
    if (i > 0) {
      const gap = Math.floor((a.startMs - latest) / 1000);
      gapAt[i] = gap > 0 ? gap : 0;
      bigPre[i] = bigPre[i - 1] + (gapAt[i] >= FLOOR_SECONDS ? 1 : 0);
    }
    latest = Math.max(latest, a.endMs);
  });
  const preLines = [0];
  const preChars = [0];
  for (const a of anchors) {
    preLines.push(preLines[preLines.length - 1] + a.lines);
    preChars.push(preChars[preChars.length - 1] + a.chars);
  }
  const shared = infos.filter((i) => i.kind === "shared");
  return {
    date,
    legend,
    rows,
    read,
    legendChars: legend.reduce((n, line) => n + sizeOf(line), 0),
    infos,
    anchors,
    spans: infos.filter((i) => i.kind === "spanning"),
    sharedLines: shared.reduce((n, i) => n + i.lines, 0),
    sharedChars: shared.reduce((n, i) => n + i.chars, 0),
    gapAt,
    preLines,
    preChars,
    bigPre,
  };
}

/** A layout is the sorted-anchor positions where a chunk after the first begins. */
interface Bounds {
  from: number; // first anchor position
  to: number; // one past the last anchor position
  fromMs: number;
  toMs: number;
  owns_from: string | null;
  owns_to: string | null;
}

const startStrOf = (ctx: Ctx, pos: number): string => String(ctx.rows[ctx.anchors[pos].index].start);

function boundsOf(ctx: Ctx, cuts: number[]): Bounds[] {
  const startStr = (pos: number): string => startStrOf(ctx, pos);
  return Array.from({ length: cuts.length + 1 }, (_, j) => {
    const from = j === 0 ? 0 : cuts[j - 1];
    const to = j === cuts.length ? ctx.anchors.length : cuts[j];
    return {
      from,
      to,
      fromMs: j === 0 ? Number.NEGATIVE_INFINITY : ctx.anchors[from].startMs,
      toMs: j === cuts.length ? Number.POSITIVE_INFINITY : ctx.anchors[to].startMs,
      owns_from: j === 0 ? null : startStr(from),
      owns_to: j === cuts.length ? null : startStr(to),
    };
  });
}

const chunkLine = (k: number, n: number, b: Bounds): string => `CHUNK ${k} of ${n} | owns ${b.owns_from ?? ""}..${b.owns_to ?? ""}`;

function spanServed(row: Info, b: Bounds): boolean {
  return row.startMs === row.endMs ? b.fromMs <= row.startMs && row.startMs < b.toMs : row.startMs < b.toMs && row.endMs > b.fromMs;
}

/** One chunk's size; `line` is its CHUNK line, null when the day is one chunk. */
function sizeIn(ctx: Ctx, b: Bounds, line: string | null): { lines: number; chars: number } {
  let lines = ctx.legend.length + ctx.sharedLines + ctx.preLines[b.to] - ctx.preLines[b.from];
  let chars = ctx.legendChars + ctx.sharedChars + ctx.preChars[b.to] - ctx.preChars[b.from];
  if (line !== null) {
    lines += 1;
    chars += sizeOf(line);
  }
  for (const s of ctx.spans) {
    if (!spanServed(s, b)) continue;
    lines += s.lines;
    chars += s.chars;
  }
  return { lines, chars };
}

function measure(ctx: Ctx, bounds: Bounds[]): { lines: number; chars: number }[] {
  const n = bounds.length;
  return bounds.map((b, j) => sizeIn(ctx, b, n > 1 ? chunkLine(j + 1, n, b) : null));
}

const continuousIn = (ctx: Ctx, b: Bounds): boolean => b.to - 1 <= b.from || ctx.bigPre[b.to - 1] - ctx.bigPre[b.from] === 0;

/** Which rows (by index, in saved order) each chunk is served. */
function serve(ctx: Ctx, bounds: Bounds[]): number[][] {
  const chunkOfPos = new Array<number>(ctx.anchors.length);
  bounds.forEach((b, j) => {
    for (let p = b.from; p < b.to; p += 1) chunkOfPos[p] = j;
  });
  const served: number[][] = bounds.map(() => []);
  for (const info of ctx.infos) {
    if (info.kind === "shared") served.forEach((list) => list.push(info.index));
    else if (info.kind === "anchor") served[chunkOfPos[info.pos]].push(info.index);
    else bounds.forEach((b, j) => spanServed(info, b) && served[j].push(info.index));
  }
  return served;
}

const shaOf = (starts: (string | null)[]): string => createHash("sha256").update(JSON.stringify(starts)).digest("hex");

function gapSummary(ctx: Ctx): { seconds: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const gap of ctx.gapAt) if (gap >= FLOOR_SECONDS) counts.set(gap, (counts.get(gap) ?? 0) + 1);
  return [...counts].map(([seconds, count]) => ({ seconds, count })).sort((a, b) => b.seconds - a.seconds);
}

function build(ctx: Ctx, plan: ChunkPlan["plan"], cuts: number[], forcedCuts: Set<number>, cutGap: number | null, gaps: ChunkPlan["gaps"]): ChunkPlan {
  const bounds = boundsOf(ctx, cuts);
  const served = serve(ctx, bounds);
  const n = bounds.length;
  const chunks: Chunk[] = bounds.map((b, j) => {
    let lines = linesFromRows(ctx.date, ctx.legend, served[j].map((i) => ctx.rows[i]), ctx.read);
    if (n > 1) {
      const body = [chunkLine(j + 1, n, b), ...lines.slice(1)];
      const chars = body.reduce((sum, line) => sum + sizeOf(line), 0);
      lines = [`DAY ${ctx.date} | lines ${body.length} | chars ${chars}`, ...body];
    }
    const chars = lines.slice(1).reduce((sum, line) => sum + sizeOf(line), 0);
    return {
      index: j + 1,
      owns_from: b.owns_from,
      owns_to: b.owns_to,
      lines,
      line_count: lines.length - 1,
      chars,
      continuous: continuousIn(ctx, b),
      forced: (j > 0 && forcedCuts.has(b.from)) || (j < n - 1 && forcedCuts.has(b.to)),
    };
  });
  return { plan, plan_sha: shaOf(chunks.slice(1).map((c) => c.owns_from)), cut_gap_seconds: cutGap, gaps, chunks };
}

const cutsAtOrOver = (ctx: Ctx, threshold: number, from = 1, to = ctx.anchors.length): number[] => {
  const cuts: number[] = [];
  for (let i = Math.max(from, 1); i < to; i += 1) if (ctx.gapAt[i] >= threshold) cuts.push(i);
  return cuts;
};

function gapsAcceptable(ctx: Ctx, bounds: Bounds[]): boolean {
  const sizes = measure(ctx, bounds);
  const over = sizes.map((s, j) => j).filter((j) => sizes[j].chars > Z_CHARS);
  if (over.length === 0) return true;
  return over.length === 1 && sizes[over[0]].chars <= Y_CHARS && continuousIn(ctx, bounds[over[0]]);
}

interface Choice {
  gaps: number[]; // the cut gaps, shortest first
  cuts: number[];
}

/** Fewer cuts first; then the longer shortest cut gap, the longer next shortest, and so on; then the earlier cuts. */
function better(a: Choice, b: Choice): boolean {
  if (a.cuts.length !== b.cuts.length) return a.cuts.length < b.cuts.length;
  for (let i = 0; i < a.gaps.length; i += 1) if (a.gaps[i] !== b.gaps[i]) return a.gaps[i] > b.gaps[i];
  for (let i = 0; i < a.cuts.length; i += 1) if (a.cuts[i] !== b.cuts[i]) return a.cuts[i] < b.cuts[i];
  return false;
}

/** The forced cuts inside one stretch over Z (spec section 12 decision 2). Candidates are its gaps at
 * or above the longest gap length at which cutting them all brings every part to Z or under. From
 * them, the fewest cuts that still do, at the longest gaps. With no such length, every gap is cut. */
function stretchCuts(ctx: Ctx, stretch: Bounds): number[] {
  const partOf = (p: number, q: number): Bounds => ({
    from: p,
    to: q,
    fromMs: p === stretch.from ? stretch.fromMs : ctx.anchors[p].startMs,
    toMs: q === stretch.to ? stretch.toMs : ctx.anchors[q].startMs,
    owns_from: p === stretch.from ? stretch.owns_from : startStrOf(ctx, p),
    owns_to: q === stretch.to ? stretch.owns_to : startStrOf(ctx, q),
  });
  // A part's CHUNK line is measured at the highest chunk number a day can have, so a part that fits
  // here fits under its real number. The plan stays a function of the rows alone.
  const most = ctx.anchors.length + 1;
  const fits = (p: number, q: number): boolean => {
    const b = partOf(p, q);
    return sizeIn(ctx, b, chunkLine(most, most, b)).chars <= Z_CHARS;
  };
  const inside = new Set<number>();
  for (let i = stretch.from + 1; i < stretch.to; i += 1) if (ctx.gapAt[i] > 0) inside.add(ctx.gapAt[i]);
  const thresholds = [...inside].sort((x, y) => y - x);
  let candidates: number[] | null = null;
  for (const t of thresholds) {
    const nodes = [stretch.from, ...cutsAtOrOver(ctx, t, stretch.from + 1, stretch.to), stretch.to];
    if (nodes.slice(1).every((q, k) => fits(nodes[k], q))) {
      candidates = nodes.slice(1, -1);
      break;
    }
  }
  if (candidates === null) return thresholds.length ? cutsAtOrOver(ctx, thresholds[thresholds.length - 1], stretch.from + 1, stretch.to) : [];

  // best[k]: the best choice of cuts for the stretch up to nodes[k], with a cut at nodes[k] unless it is the end.
  const nodes = [stretch.from, ...candidates, stretch.to];
  const best: (Choice | null)[] = nodes.map((_, k) => (k === 0 ? { gaps: [], cuts: [] } : null));
  for (let k = 1; k < nodes.length; k += 1) {
    const q = nodes[k];
    const last = k === nodes.length - 1;
    // A part only grows as its start moves earlier, so stop at the first start that no longer fits.
    for (let i = k - 1; i >= 0 && fits(nodes[i], q); i -= 1) {
      const prev = best[i];
      if (prev === null) continue;
      const next = last ? prev : { gaps: [...prev.gaps, ctx.gapAt[q]].sort((x, y) => x - y), cuts: [...prev.cuts, q] };
      if (best[k] === null || better(next, best[k] as Choice)) best[k] = next;
    }
  }
  return (best[nodes.length - 1] as Choice).cuts;
}

function forcedCutsFor(ctx: Ctx, baseCuts: number[]): Set<number> {
  const forced = new Set<number>();
  const base = boundsOf(ctx, baseCuts);
  const sizes = measure(ctx, base);
  let exception = -1;
  sizes.forEach((s, j) => {
    if (s.chars > Z_CHARS && s.chars <= Y_CHARS && (exception < 0 || s.chars > sizes[exception].chars)) exception = j;
  });
  base.forEach((b, j) => {
    if (j === exception || sizes[j].chars <= Z_CHARS) return;
    for (const c of stretchCuts(ctx, b)) forced.add(c);
  });
  return forced;
}

interface Decision {
  plan: ChunkPlan["plan"];
  cuts: number[];
  forced: Set<number>;
  cutGap: number | null;
  gaps: ChunkPlan["gaps"];
}

function decide(ctx: Ctx): Decision {
  const gaps = gapSummary(ctx);
  const day = ctx.legendChars + ctx.sharedChars + ctx.preChars[ctx.anchors.length] + ctx.spans.reduce((n, s) => n + s.chars, 0);
  if (day <= Y_CHARS) return { plan: "whole", cuts: [], forced: new Set(), cutGap: null, gaps };

  for (const { seconds } of gaps) {
    const cuts = cutsAtOrOver(ctx, seconds);
    if (gapsAcceptable(ctx, boundsOf(ctx, cuts))) return { plan: "gaps", cuts, forced: new Set(), cutGap: seconds, gaps };
  }

  const base = cutsAtOrOver(ctx, FLOOR_SECONDS);
  const forced = forcedCutsFor(ctx, base);
  return { plan: "forced", cuts: [...base, ...forced].sort((a, b) => a - b), forced, cutGap: gaps.length ? gaps[gaps.length - 1].seconds : null, gaps };
}

export function chunkPlan(record: DayEvidenceRecord, legend: string[], read: Set<string>): ChunkPlan {
  const ctx = describe(record.date, legend, record.rows, read);
  const d = decide(ctx);
  return build(ctx, d.plan, d.cuts, d.forced, d.cutGap, d.gaps);
}

/** null when no day_evidence is saved. A record with no legend gives a whole plan of one chunk whose lines are []. */
export function loadChunkPlan(date: string, seams: ReviewDateSeams): ChunkPlan | null {
  const record = readDayEvidence(date, seams);
  if (record === null) return null;
  if (!record.legend) {
    const chunk: Chunk = { index: 1, owns_from: null, owns_to: null, lines: [], line_count: 0, chars: 0, continuous: true, forced: false };
    return { plan: "whole", plan_sha: shaOf([]), cut_gap_seconds: null, gaps: [], chunks: [chunk] };
  }
  const read = new Set(timePipelineList(NAMESPACE, READING_PREFIX, envOf(seams)).items.map((item) => item.key.slice(READING_PREFIX.length)));
  return chunkPlan(record, record.legend, read);
}

export function chunkLinesFor(plan: ChunkPlan, k: number): Chunk | undefined {
  return Number.isInteger(k) ? plan.chunks[k - 1] : undefined;
}

// ---- Block placement ---------------------------------------------------------------------------

type Read = { kind: "clock"; value: number } | { kind: "instant"; value: number } | null;

function readTime(text: string): Read {
  const clock = clockMinutes(text);
  if (clock !== null) return { kind: "clock", value: clock };
  const instant = Date.parse(text);
  return Number.isFinite(instant) ? { kind: "instant", value: instant } : null;
}

/** A chunk's bounds as local clock minutes, rounded outward to the whole minute. */
function clockBounds(chunk: Chunk): { from: number; to: number } {
  const localMinutes = (iso: string): { floor: number; ceil: number } => {
    const d = new Date(Date.parse(iso));
    const floor = d.getHours() * 60 + d.getMinutes();
    return { floor, ceil: floor + (d.getSeconds() > 0 || d.getMilliseconds() > 0 ? 1 : 0) };
  };
  return {
    from: chunk.owns_from === null ? Number.NEGATIVE_INFINITY : localMinutes(chunk.owns_from).floor,
    to: chunk.owns_to === null ? Number.POSITIVE_INFINITY : localMinutes(chunk.owns_to).ceil,
  };
}

function instantBounds(chunk: Chunk): { from: number; to: number } {
  return {
    from: chunk.owns_from === null ? Number.NEGATIVE_INFINITY : Date.parse(chunk.owns_from),
    to: chunk.owns_to === null ? Number.POSITIVE_INFINITY : Date.parse(chunk.owns_to),
  };
}

/** ISO block times compare exactly. Clock times (HH:MM) compare in local minutes, the bounds rounded outward. */
export function blockFitsChunk(start: string, end: string, chunk: Chunk): boolean | "unreadable" {
  const s = readTime(start);
  const e = readTime(end);
  if (s === null || e === null || s.kind !== e.kind) return "unreadable";
  const { from, to } = s.kind === "clock" ? clockBounds(chunk) : instantBounds(chunk);
  return s.value >= from && e.value <= to;
}

export function startsInChunk(start: string, chunk: Chunk): boolean | "unreadable" {
  const s = readTime(start);
  if (s === null) return "unreadable";
  const { from, to } = s.kind === "clock" ? clockBounds(chunk) : instantBounds(chunk);
  return s.value >= from && s.value < to;
}

// ---- The size report (spec 10.1) ---------------------------------------------------------------

/** Counts and instants only, never a line's text. */
export function chunkReport(record: DayEvidenceRecord, legend: string[], read: Set<string>): ChunkReport {
  const ctx = describe(record.date, legend, record.rows, read);
  const d = decide(ctx);
  const plan = build(ctx, d.plan, d.cuts, d.forced, d.cutGap, d.gaps);

  const by_kind: ChunkReport["by_kind"] = {};
  const add = (key: string, lines: number, chars: number): void => {
    const slot = (by_kind[key] ??= { lines: 0, chars: 0 });
    slot.lines += lines;
    slot.chars += chars;
  };
  for (const key of ["legend", "FACT", "tca", "sc", "tc", "ip", "sm", "tte", "gc", "ic", "shared_other", "SHOT"]) by_kind[key] = { lines: 0, chars: 0 };
  add("legend", legend.length, ctx.legendChars);
  let dayLines = legend.length;
  let dayChars = ctx.legendChars;
  for (const info of ctx.infos) {
    const row = ctx.rows[info.index];
    const key = row.kind === "fact" ? "FACT" : info.kind === "shared" || !KIND_OF[row.source] ? "shared_other" : KIND_OF[row.source];
    add(key, 1, info.lineChars);
    if (info.shotLines > 0) add("SHOT", info.shotLines, info.shotChars);
    dayLines += info.lines;
    dayChars += info.chars;
  }
  const S = ctx.legendChars + ctx.sharedChars;

  const served = serve(ctx, boundsOf(ctx, d.cuts));
  const seen = new Map<number, number>();
  let servedAnchors = 0;
  for (const list of served) {
    for (const i of list) {
      if (ctx.infos[i].kind !== "anchor") continue;
      servedAnchors += 1;
      seen.set(i, (seen.get(i) ?? 0) + 1);
    }
  }
  const anchors = { day: ctx.anchors.length, served: servedAnchors, each_once: ctx.anchors.every((a) => seen.get(a.index) === 1) };

  const minChunks = Z_CHARS > S ? Math.ceil((dayChars - S) / (Z_CHARS - S)) : null;
  const stop = S >= SHARED_CHARS_STOP ? ("shared_near_z" as const) : null;
  const over = plan.chunks.filter((c) => c.chars > Z_CHARS);
  const sized = over.length === 0 || (over.length === 1 && over[0].continuous && over[0].chars <= Y_CHARS);
  const pass = plan.plan === "gaps" && stop === null && minChunks !== null && plan.chunks.length >= minChunks && sized && anchors.served === anchors.day && anchors.each_once;

  return {
    day: { lines: dayLines, chars: dayChars },
    by_kind,
    shared_chars: S,
    gaps: plan.gaps,
    cut_gap_seconds: plan.cut_gap_seconds,
    chunk_plan: plan.plan,
    chunks: plan.chunks.map(({ index, owns_from, owns_to, line_count, chars, continuous, forced }) => ({ index, owns_from, owns_to, lines: line_count, chars, continuous, forced })),
    anchors,
    min_chunks: minChunks,
    stop,
    pass,
  };
}
