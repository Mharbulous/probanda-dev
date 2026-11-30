// The time_review__* tools on billing's `timekeeping` server (build plan slice 5): save a day's
// evidence, stage a reviewer's blocks for the day, read the day back. Code decides every block's
// flags and state (flags.ts); the reviewer states only the bases.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { win32 as pathWin32 } from "node:path";
import { DataServerError, ValidationError } from "../errors.js";
import type { KvCheck, KvWrite } from "../kv/backend.js";
import { REVIEW_DATE_PREFIX, timePipelineApplyIf, timePipelineGet, timePipelineList } from "../time-pipeline/backend.js";
import {
  type ReviewDateSeams,
  reviewDateJudgment,
  reviewDateStageGate,
} from "../time-pipeline/review-date.js";
import { dayIsClear, recordTimecamp } from "./act.js";
import { type Chunk, type ChunkPlan, blockFitsChunk, chunkLinesFor, chunkPlan } from "./chunks.js";
import { nextIndex } from "./restructure.js";
import { linesFromRows, readDayFromStore } from "./day-read.js";
import { acceptEntry, normalizeEntry } from "./fingerprint.js";
import { READING_PREFIX, shownCaptureIds } from "./page.js";
import { checkScreensDir } from "./server.js";
import { checkBillBasis, checkMatterBasis, decideFlags, MATTER_BASIS } from "./flags.js";
import {
  BLOCK_PREFIX,
  type BlockRecord,
  type DayEvidenceRecord,
  type DayEvidenceRow,
  type EvidenceRef,
  NAMESPACE,
  type SourceStatus,
  blockId,
  blockKey,
  blockMatter,
  dayEvidenceKey,
  envOf,
  nowOf,
  parseBlock,
  NAMESPACE as ITEM,
  putRecord,
  readDayEvidence,
  rowFor,
  sourcesShort,
} from "./records.js";
import { GATE_SOURCES, type GateSource } from "./sources.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BLOCK_ID = /^\d{4}-\d{2}-\d{2}:\d{3}$/;
const MAX_BLOCKS = 999;
const STAGE_ATTEMPTS = 5;

function checkDate(tool: string, date: unknown): string {
  if (typeof date !== "string" || !DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new ValidationError(`${tool}: ${JSON.stringify(date)} is not a date as YYYY-MM-DD`);
  }
  return date;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkSource(label: string, value: unknown): GateSource {
  if (typeof value !== "string" || !(GATE_SOURCES as readonly string[]).includes(value)) {
    throw new ValidationError(`${label}: source must be one of ${GATE_SOURCES.join(", ")}`);
  }
  return value as GateSource;
}

function nonEmpty(label: string, field: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new ValidationError(`${label}: ${field} must be a non-empty string`);
  return value;
}

export type SaveEvidenceResult =
  | {
      status: "saved";
      date: string;
      sha256: string;
      complete: boolean;
      short: GateSource[];
      rows: number;
      lines?: number;
      chars?: number;
      chunk_plan?: ChunkPlan["plan"];
      chunks?: { index: number; lines: number; chars: number; from: string | null; to: string | null }[];
    }
  | { status: "judged"; date: string; judged_at: string; judged_by: string | null }
  | { status: "gate_violation"; date: string; missing: string[] };

/** Save one day's `day_evidence` record whole. With `sources` and `rows` left out, the server reads
 * the day from the store itself (day-read.ts), and a day whose gate does not pass is refused,
 * writing nothing. Otherwise `sources` says what the gather step got from each source and `rows`
 * are the evidence rows, each naming its `source`. A day that is judged keeps the evidence its
 * blocks were judged on. A day read from the store keeps the read's legend, and the result gives
 * its size as lines: the `lines` and `chars` of its DAY header. */
export function timeReviewSaveEvidence(
  dateIn: unknown,
  sourcesIn: unknown,
  rowsIn: unknown,
  seams: ReviewDateSeams = {}
): SaveEvidenceResult {
  const tool = "time_review__save_evidence";
  const date = checkDate(tool, dateIn);
  if ((sourcesIn === undefined) !== (rowsIn === undefined)) {
    throw new ValidationError(`${tool}: pass both sources and rows, or neither to have the day read from the store`);
  }
  let sources: SourceStatus[];
  let rows: DayEvidenceRow[];
  let legend: string[] | undefined;
  if (sourcesIn === undefined) {
    const judgedFirst = reviewDateJudgment(date, seams);
    if (judgedFirst) return { status: "judged", date, ...judgedFirst };
    const read = readDayFromStore(date, envOf(seams));
    if (read.gate === "violation") return { status: "gate_violation", date, missing: read.missing };
    ({ sources, rows, legend } = read);
  } else {
    ({ sources, rows } = checkInline(tool, sourcesIn, rowsIn));
  }

  const judged = reviewDateJudgment(date, seams);
  if (judged) return { status: "judged", date, ...judged };
  const record: DayEvidenceRecord = { kind: "day_evidence", date, saved_at: nowOf(seams).toISOString(), sources, rows, ...(legend && { legend }) };
  const sha256 = putRecord(tool, dayEvidenceKey(date), record, seams);
  const short = sourcesShort(record);
  const saved = { status: "saved" as const, date, sha256, complete: short.length === 0, short, rows: rows.length };
  if (!legend) return saved;
  const header = /\| lines (\d+) \| chars (\d+)$/.exec(dayLines(record, legend, seams)[0]) as RegExpExecArray;
  const plan = chunkPlan(record, legend, readingsSet(envOf(seams)));
  return {
    ...saved,
    lines: Number(header[1]),
    chars: Number(header[2]),
    chunk_plan: plan.plan,
    chunks: plan.chunks.map((c) => ({ index: c.index, lines: c.line_count, chars: c.chars, from: c.owns_from, to: c.owns_to })),
  };
}

/** The capture ids whose reading is saved: each gets a SHOT line in the day's lines. */
function readingsSet(env: NodeJS.ProcessEnv): Set<string> {
  return new Set(timePipelineList(NAMESPACE, READING_PREFIX, env).items.map((item) => item.key.slice(READING_PREFIX.length)));
}

/** The day as lines (day-read.ts linesFromRows), with a SHOT line for each capture whose reading is saved. */
function dayLines(record: DayEvidenceRecord, legend: string[], seams: ReviewDateSeams): string[] {
  return linesFromRows(record.date, legend, record.rows, readingsSet(envOf(seams)));
}

/** A day's chunk plan from its saved record. A record with no legend is one whole chunk, as
 * loadChunkPlan gives it. */
export function planOfRecord(record: DayEvidenceRecord, env: NodeJS.ProcessEnv): ChunkPlan {
  if (record.legend) return chunkPlan(record, record.legend, readingsSet(env));
  const chunk: Chunk = { index: 1, owns_from: null, owns_to: null, lines: [], line_count: 0, chars: 0, continuous: true, forced: false };
  return { plan: "whole", plan_sha: createHash("sha256").update("[]").digest("hex"), cut_gap_seconds: null, gaps: [], chunks: [chunk] };
}

/** Refuse a block that does not sit inside chunk `k`'s interval. */
export function checkBlocksInChunk(tool: string, blocks: { start: string; end: string }[], chunk: Chunk, k: number): void {
  blocks.forEach((b, i) => {
    const fits = blockFitsChunk(b.start, b.end, chunk);
    if (fits === true) return;
    const label = `${tool}: blocks[${i}] (${b.start} to ${b.end})`;
    if (fits === "unreadable") throw new ValidationError(`${label} cannot be placed in chunk ${k}`);
    throw new ValidationError(`${label} is outside chunk ${k}, which owns ${chunk.owns_from ?? ""}..${chunk.owns_to ?? ""}`);
  });
}

function checkInline(tool: string, sourcesIn: unknown, rowsIn: unknown): { sources: SourceStatus[]; rows: DayEvidenceRow[] } {
  if (!Array.isArray(sourcesIn)) throw new ValidationError(`${tool}: sources must be a list of {source, status}`);
  if (!Array.isArray(rowsIn)) throw new ValidationError(`${tool}: rows must be a list of evidence rows`);
  const sources: SourceStatus[] = [];
  sourcesIn.forEach((entry, i) => {
    const label = `${tool} sources[${i}]`;
    if (!isObject(entry)) throw new ValidationError(`${label} must be {source, status}`);
    const source = checkSource(label, entry.source);
    if (sources.some((s) => s.source === source)) throw new ValidationError(`${label}: ${source} is listed twice`);
    sources.push({ source, status: nonEmpty(label, "status", entry.status) });
  });
  const rows = rowsIn.map((row, i) => {
    const label = `${tool} rows[${i}]`;
    if (!isObject(row)) throw new ValidationError(`${label} must be an object naming its source`);
    const source = checkSource(label, row.source);
    if (!sources.some((s) => s.source === source)) {
      throw new ValidationError(`${label}: ${source} has a row but is not listed in sources`);
    }
    return { ...row, source };
  });
  return { sources, rows };
}

export type StageDayResult =
  | { status: "staged"; date: string; chunk?: number; blocks: { id: string; state: string; flags: string[] }[] }
  | { status: "chunk_required"; date: string; chunks: number }
  | { status: "no_such_chunk"; date: string; chunks: number }
  | { status: "plan_changed"; date: string }
  | { status: "judged"; date: string; judged_at: string; judged_by: string | null }
  | { status: "held"; date: string; holder: string; expires_at: string }
  | { status: "claim_lost"; date: string }
  | { status: "evidence_missing"; date: string }
  | { status: "evidence_short"; date: string; short: GateSource[] };

const BLOCK_FIELDS = ["start", "end", "matter", "description", "matter_basis", "bill_basis", "evidence"];

export type NewBlock =Omit<BlockRecord, "kind" | "id" | "date" | "links" | "staged_at">;

export function checkBlock(tool: string, index: number, raw: unknown): NewBlock {
  const label = `${tool} blocks[${index}]`;
  if (!isObject(raw)) throw new ValidationError(`${label} must be an object`);
  for (const field of Object.keys(raw)) {
    if (!BLOCK_FIELDS.includes(field)) {
      const why = field === "flags" || field === "state" ? "code sets flags and state from the bases" : "not a block field";
      throw new ValidationError(`${label}: ${field} is ${why}; allowed: ${BLOCK_FIELDS.join(", ")}`);
    }
  }
  const matter_basis = checkMatterBasis(label, raw.matter_basis);
  const bill_basis = checkBillBasis(label, raw.bill_basis);
  if (!Array.isArray(raw.evidence)) throw new ValidationError(`${label}: evidence must be a list of {source, ref}`);
  const evidence: EvidenceRef[] = raw.evidence.map((entry, i) => {
    const elabel = `${label} evidence[${i}]`;
    if (!isObject(entry)) throw new ValidationError(`${elabel} must be {source, ref}`);
    return { source: checkSource(elabel, entry.source), ref: nonEmpty(elabel, "ref", entry.ref) };
  });
  if (!MATTER_BASIS[matter_basis] && evidence.length === 0) {
    throw new ValidationError(
      `${label}: matter_basis ${matter_basis} says the evidence carries the matter, so evidence must list at least one {source, ref}; state no_evidence if there is none`
    );
  }
  return {
    start: nonEmpty(label, "start", raw.start),
    end: nonEmpty(label, "end", raw.end),
    matter: blockMatter(label, nonEmpty(label, "matter", raw.matter)),
    description: nonEmpty(label, "description", raw.description),
    matter_basis,
    bill_basis,
    ...decideFlags(matter_basis, bill_basis),
    evidence,
  };
}

/** Stage one day's blocks for the run holding `token`. Refused, writing nothing, when the day is
 * judged, another run holds its claim, the run holds none, the day has no saved evidence, or any
 * gate source is short in it. Staging again before the day is judged replaces the day's blocks.
 * The check and every write are one transaction, so a claim that is lost or a day that is judged
 * between the check and the write leaves nothing behind. */
export function timeReviewStageDay(
  dateIn: unknown,
  token: unknown,
  blocksIn: unknown,
  seams: ReviewDateSeams = {},
  chunkIn?: unknown
): StageDayResult {
  const tool = "time_review__stage_day";
  const date = checkDate(tool, dateIn);
  const chunkNo = checkChunkNo(tool, chunkIn);
  if (typeof token !== "string" || token === "") throw new ValidationError(`${tool}: token must be the claim token review_date__claim gave`);
  if (!Array.isArray(blocksIn)) throw new ValidationError(`${tool}: blocks must be a list`);
  if (blocksIn.length > MAX_BLOCKS) throw new ValidationError(`${tool}: at most ${MAX_BLOCKS} blocks a day`);
  const checked = blocksIn.map((raw, i) => checkBlock(tool, i, raw));

  // The claim check and the writes are one transaction: the writes land only if the review-date
  // record (the claim, the judged mark) and the day's evidence are still the ones this call read. A
  // run that loses that race reads and decides again.
  const env = envOf(seams);
  for (let attempt = 0; attempt < STAGE_ATTEMPTS; attempt += 1) {
    const gate = reviewDateStageGate(date, token, seams);
    if (!gate.ok) {
      const { ok: _ok, record_sha256: _sha, ...refusal } = gate;
      return { ...refusal, date };
    }
    const read = timePipelineGet(ITEM, dayEvidenceKey(date), env);
    if (read.value === null) return { status: "evidence_missing", date };
    const evidenceRecord = JSON.parse(read.value) as DayEvidenceRecord;
    const short = sourcesShort(evidenceRecord);
    if (short.length > 0) return { status: "evidence_short", date, short };

    const plan = planOfRecord(evidenceRecord, env);
    const count = plan.chunks.length;
    if (count > 1 && chunkNo === undefined) return { status: "chunk_required", date, chunks: count };
    if (chunkNo !== undefined && chunkNo > count) return { status: "no_such_chunk", date, chunks: count };
    if (count > 1 && chunkNo !== undefined) {
      const chunk = chunkLinesFor(plan, chunkNo) as Chunk;
      checkBlocksInChunk(tool, checked, chunk, chunkNo);
      const done = stageChunk(date, token, checked, chunkNo, plan, gate.record_sha256, read.sha256 as string, seams);
      if (done === "stale") continue;
      return done;
    }

    const staged_at = nowOf(seams).toISOString();
    const written = checked.map((fields, i): BlockRecord => ({
      kind: "block",
      id: blockId(date, i),
      date,
      ...fields,
      links: [],
      staged_at,
    }));
    const keep = new Set(written.map((b) => blockKey(b.id)));
    const existing = timePipelineList(NAMESPACE, `${BLOCK_PREFIX}${date}:`, env).items;
    const checks: KvCheck[] = [
      { namespace: NAMESPACE, key: REVIEW_DATE_PREFIX + date, ...(gate.record_sha256 === null ? { expect_absent: true } : { expect_sha256: gate.record_sha256 }) },
      { namespace: NAMESPACE, key: dayEvidenceKey(date), expect_sha256: read.sha256 as string },
      // A block written meanwhile by another call to this tool is a change this call did not read.
      ...existing.map((item): KvCheck => ({ namespace: NAMESPACE, key: item.key, expect_sha256: item.sha256 })),
    ];
    const writes: KvWrite[] = [
      ...written.map((block): KvWrite => ({ op: "set", namespace: NAMESPACE, key: blockKey(block.id), value: JSON.stringify(block) })),
      ...existing.filter((item) => !keep.has(item.key)).map((item): KvWrite => ({ op: "delete", namespace: NAMESPACE, key: item.key })),
    ];
    if ("stale" in timePipelineApplyIf(checks, writes, env)) continue;
    return { status: "staged", date, blocks: written.map((b) => ({ id: b.id, state: b.state, flags: b.flags })) };
  }
  throw new DataServerError(`${tool}: ${date} changed ${STAGE_ATTEMPTS} times while this call was staging; nothing was written. Try again`, "contended");
}

/** `chunk` as an integer of at least 1, or undefined when not given. */
export function checkChunkNo(tool: string, chunk: unknown): number | undefined {
  if (chunk === undefined) return undefined;
  if (typeof chunk !== "number" || !Number.isInteger(chunk) || chunk < 1) throw new ValidationError(`${tool}: chunk must be an integer of at least 1`);
  return chunk;
}

/** One attempt to stage chunk `k` of a chunked day: one transaction over the new blocks, the
 * deletions and the review-date record's `chunks_staged` (shape: docs plan 4.6). "stale" when the
 * records changed since they were read, so the caller reads and decides again. */
function stageChunk(
  date: string,
  token: string,
  checked: NewBlock[],
  k: number,
  plan: ChunkPlan,
  gateSha: string | null,
  evidenceSha: string,
  seams: ReviewDateSeams
): StageDayResult | "stale" {
  const env = envOf(seams);
  const rdKey = REVIEW_DATE_PREFIX + date;
  const rd = timePipelineGet(NAMESPACE, rdKey, env);
  if (rd.sha256 !== gateSha) return "stale";
  const current = rd.value === null ? {} : (JSON.parse(rd.value) as Record<string, unknown>);
  const prior = current.chunks_staged as ChunksStaged | undefined;
  const fresh = !prior || typeof prior !== "object" || prior.token !== token;
  if (!fresh && prior.plan_sha !== plan.plan_sha) return { status: "plan_changed", date };

  const existing = timePipelineList(NAMESPACE, `${BLOCK_PREFIX}${date}:`, env).items;
  const doomed = fresh ? new Set(existing.map((item) => item.key)) : new Set((prior.chunks?.[String(k)]?.blocks ?? []).map(blockKey));
  const first = fresh ? 0 : nextIndex(existing.map((item) => parseBlock(item.value)));
  const staged_at = nowOf(seams).toISOString();
  const written = checked.map((fields, i): BlockRecord => ({ kind: "block", id: blockId(date, first + i), date, ...fields, links: [], staged_at }));
  const chunks_staged: ChunksStaged = {
    token,
    plan_sha: plan.plan_sha,
    chunks: { ...(fresh ? {} : prior.chunks), [String(k)]: { blocks: written.map((b) => b.id), staged_at } },
  };
  const checks: KvCheck[] = [
    { namespace: NAMESPACE, key: rdKey, ...(rd.sha256 === null ? { expect_absent: true } : { expect_sha256: rd.sha256 }) },
    { namespace: NAMESPACE, key: dayEvidenceKey(date), expect_sha256: evidenceSha },
    ...existing.map((item): KvCheck => ({ namespace: NAMESPACE, key: item.key, expect_sha256: item.sha256 })),
  ];
  const keep = new Set(written.map((b) => blockKey(b.id)));
  const writes: KvWrite[] = [
    { op: "set", namespace: NAMESPACE, key: rdKey, value: JSON.stringify({ ...current, chunks_staged }) },
    ...written.map((block): KvWrite => ({ op: "set", namespace: NAMESPACE, key: blockKey(block.id), value: JSON.stringify(block) })),
    ...existing.filter((item) => doomed.has(item.key) && !keep.has(item.key)).map((item): KvWrite => ({ op: "delete", namespace: NAMESPACE, key: item.key })),
  ];
  if ("stale" in timePipelineApplyIf(checks, writes, env)) return "stale";
  return { status: "staged", date, chunk: k, blocks: written.map((b) => ({ id: b.id, state: b.state, flags: b.flags })) };
}

/** The review-date record's `chunks_staged` (docs plan 4.6). */
interface ChunksStaged {
  token: string;
  plan_sha: string;
  chunks: Record<string, { blocks: string[]; staged_at: string }>;
}

type Missing = { missing_screenshots?: string[] };

export interface ChunkHead {
  index: number;
  count: number;
  owns_from: string | null;
  owns_to: string | null;
  plan_sha: string;
}

export type ReadDayResult =
  | ({
      date: string;
      clear: boolean;
      evidence: DayEvidenceRecord | { sources: SourceStatus[]; lines: string[] } | null;
      blocks: BlockRecord[];
      readings: Record<string, unknown>;
      chunk?: ChunkHead;
    } & Missing)
  | ({ date: string; clear: boolean; blocks: { id: string; state: string }[]; readings: string[]; chunk?: ChunkHead } & Missing)
  | ({
      date: string;
      clear: boolean;
      block: BlockRecord;
      rows: (EvidenceRef & { row: DayEvidenceRow | null })[];
      readings: Record<string, unknown>;
    } & Missing);

/** The day's saved evidence (or null), its staged blocks in order, whether the day is clear
 * (judged, with no flagged block) and the saved reading of each screenshot the page shows for the
 * day's blocks (shownCaptureIds), by capture id (null where none is saved). With `format` "lines"
 * the evidence is its sources and the day as lines (dayLines); a record with no legend takes the
 * store's, and is refused only when the store's read of the day does not pass its gate. Given the
 * `syncopaid-screens` folder, it also lists the shown screenshots whose PNG is not in it, leaving
 * out a capture whose saved reading has a `screenshot_state`. With `format` "summary" it gives each
 * block's id and state and the readings' capture ids, with no evidence. Given a `block` id (the date
 * then optional), it gives that block, each evidence row it cites ({ source, ref, row }, row null
 * where none is found) and the readings of that block alone. Writes nothing and opens no image. */
export function timeReviewReadDay(
  dateIn: unknown,
  seams: ReviewDateSeams = {},
  formatIn: unknown = "rows",
  screensDirIn?: unknown,
  blockArg?: unknown,
  chunkIn?: unknown
): ReadDayResult {
  const tool = "time_review__read_day";
  const chunkNo = checkChunkNo(tool, chunkIn);
  if (chunkNo !== undefined && formatIn !== "lines" && formatIn !== "summary") {
    throw new ValidationError(`${tool}: chunk needs format "lines" or "summary"`);
  }
  if (chunkNo !== undefined && blockArg !== undefined) throw new ValidationError(`${tool}: chunk cannot be used with block`);
  if (blockArg !== undefined && (typeof blockArg !== "string" || !BLOCK_ID.test(blockArg))) {
    throw new ValidationError(`${tool}: block must be a block id as YYYY-MM-DD:nnn`);
  }
  const blockIn = blockArg as string | undefined;
  const date = checkDate(tool, dateIn ?? blockIn?.slice(0, 10));
  if (blockIn !== undefined && blockIn.slice(0, 10) !== date) throw new ValidationError(`${tool}: block ${blockIn} is not on ${date}`);
  if (formatIn !== "rows" && formatIn !== "lines" && formatIn !== "summary") throw new ValidationError(`${tool}: format must be "rows", "lines" or "summary"`);
  if (blockIn !== undefined && formatIn !== "rows") throw new ValidationError(`${tool}: block takes no format: it always gives the block's own rows`);
  const screens = checkScreensDir(screensDirIn, tool);
  const env = envOf(seams);
  const { items } = timePipelineList(NAMESPACE, `${BLOCK_PREFIX}${date}:`, env);
  const blocks = items.map((item) => parseBlock(item.value));
  const shown = blockIn === undefined ? blocks : blocks.filter((b) => b.id === blockIn);
  if (shown.length === 0 && blockIn !== undefined) throw new ValidationError(`${tool}: no block ${blockIn} is staged`);
  const evidence = readDayEvidence(date, seams);
  const readings: Record<string, unknown> = {};
  for (const block of shown) {
    for (const id of shownCaptureIds(block, evidence)) {
      if (id in readings) continue;
      const { value } = timePipelineGet(NAMESPACE, `capture_reading:${id}`, env);
      readings[id] = value === null ? null : JSON.parse(value);
    }
  }
  const clear = dayIsClear(date, blocks, seams);
  const missing =
    screens === null
      ? {}
      : {
          missing_screenshots: Object.keys(readings).filter(
            (id) => (readings[id] as { screenshot_state?: unknown } | null)?.screenshot_state === undefined && !existsSync(pathWin32.join(screens, `${id}.png`))
          ),
        };
  if (blockIn !== undefined) {
    const [block] = shown;
    const rows = block.evidence.map((ref) => ({ ...ref, row: rowFor(evidence, ref.source, ref.ref) }));
    return { date, clear, block, rows, readings, ...missing };
  }
  if (formatIn === "summary") {
    const summary = { date, clear, blocks: blocks.map((b) => ({ id: b.id, state: b.state })), readings: Object.keys(readings) };
    if (chunkNo === undefined) return { ...summary, ...missing };
    if (evidence === null) throw noSuchChunk(tool, date, chunkNo, 0);
    const legend = evidence.legend ?? legendFromStore(date, env);
    const plan = legend ? chunkPlan(evidence, legend, readingsSet(env)) : planOfRecord(evidence, env);
    return { ...summary, chunk: chunkHead(tool, date, plan, chunkNo).head, ...missing };
  }
  if (formatIn === "rows" || evidence === null) {
    if (chunkNo !== undefined) throw noSuchChunk(tool, date, chunkNo, 0);
    return { date, clear, evidence, blocks, readings, ...missing };
  }
  // A record saved before records kept a legend takes it from a fresh read of the day: splice.sql
  // prints the same two legend lines for every date, so a judged day, which cannot be saved again,
  // can still be re-checked.
  const legend = evidence.legend ?? legendFromStore(date, env);
  if (!legend) {
    throw new ValidationError(`${tool}: the evidence saved for ${date} has no legend, so it cannot be read as lines; save the day's evidence again with time_review__save_evidence`);
  }
  if (chunkNo !== undefined) {
    const { head, chunk } = chunkHead(tool, date, chunkPlan(evidence, legend, readingsSet(env)), chunkNo);
    return { date, clear, evidence: { sources: evidence.sources, lines: chunk.lines }, blocks, readings, chunk: head, ...missing };
  }
  return { date, clear, evidence: { sources: evidence.sources, lines: dayLines(evidence, legend, seams) }, blocks, readings, ...missing };
}

function noSuchChunk(tool: string, date: string, k: number, count: number): DataServerError {
  return new DataServerError(`${tool}: ${date} has ${count} chunk${count === 1 ? "" : "s"}, so there is no chunk ${k}`, "no_such_chunk");
}

function chunkHead(tool: string, date: string, plan: ChunkPlan, k: number): { head: ChunkHead; chunk: Chunk } {
  const chunk = chunkLinesFor(plan, k);
  if (!chunk) throw noSuchChunk(tool, date, k, plan.chunks.length);
  return { head: { index: chunk.index, count: plan.chunks.length, owns_from: chunk.owns_from, owns_to: chunk.owns_to, plan_sha: plan.plan_sha }, chunk };
}

/** The legend of the day as the store reads it now, or undefined when its gate does not pass. */
function legendFromStore(date: string, env: NodeJS.ProcessEnv): string[] | undefined {
  const read = readDayFromStore(date, env);
  return read.gate === "passed" ? read.legend : undefined;
}

/** Save how the session's write of a block's matter or description to TimeCamp went, read back. */
export function timeReviewRecordTimecamp(
  blockIn: unknown,
  statusIn: unknown,
  messageIn: unknown,
  seams: ReviewDateSeams = {},
  entryIn?: unknown
): { block: string; timecamp: BlockRecord["timecamp"] } {
  const tool = "time_review__record_timecamp";
  if (typeof blockIn !== "string" || !BLOCK_ID.test(blockIn)) throw new ValidationError(`${tool}: block must be a block id as YYYY-MM-DD:nnn`);
  if (typeof statusIn !== "string") throw new ValidationError(`${tool}: status must be text`);
  if (messageIn !== undefined && typeof messageIn !== "string") throw new ValidationError(`${tool}: message must be text`);
  try {
    if (entryIn !== undefined) normalizeEntry(`${tool} entry`, entryIn);
    const saved = recordTimecamp(blockIn, statusIn, messageIn, seams);
    // The entry as read back after the write is the practitioner's own change: the day's
    // fingerprint takes it, so the next resume does not report it as a change.
    if (entryIn !== undefined && (statusIn === "saved" || statusIn === "unchanged")) acceptEntry(blockIn.slice(0, 10), entryIn, seams);
    return { block: blockIn, timecamp: saved.timecamp };
  } catch (err) {
    if (err instanceof ValidationError) throw new ValidationError(`${tool}: ${err.message}`);
    throw err;
  }
}
