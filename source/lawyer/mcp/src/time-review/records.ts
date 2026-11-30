// Day-evidence and block records for billing's `timekeeping` server (build plan slice 5). Both are
// records in namespace `item`, key `<kind>:<native id>`, with `kind` a value of the record:
//   day_evidence:<YYYY-MM-DD>   one day's evidence rows, each row naming its `source`, and which of
//                               the assembly gate's sources were gathered for the day
//   block:<YYYY-MM-DD>:<nnn>    one reviewed block, with the flags and state that code decided
// Never a field per source or per link role: sources and links are lists of values.

import { DataServerError, ValidationError } from "../errors.js";
import {
  REVIEW_DATE_NAMESPACE,
  timePipelineGet,
  timePipelineWriteIf,
} from "../time-pipeline/backend.js";
import { normalizeMattNum } from "../tools/practice/shared.js";
import type { ReviewDateSeams } from "../time-pipeline/review-date.js";
import type { Entry } from "./fingerprint.js";
import type { BillBasis, BlockState, MatterBasis } from "./flags.js";
import { GATE_SOURCES, type GateSource, TERMINAL_STATUSES } from "./sources.js";

export const NAMESPACE = REVIEW_DATE_NAMESPACE;
export const DAY_EVIDENCE_PREFIX = "day_evidence:";
export const BLOCK_PREFIX = "block:";

export interface SourceStatus {
  source: GateSource;
  status: string;
}

/** One evidence row. Rows the server read itself (day-read.ts) have one of two shapes:
 *   { source, kind: "line", ids, count, start, end, abuts, summary, capture_ids?, entries? }  one
 *     line of the consolidated day: its member row ids, their count, the UTC span, the abuts marker
 *     and the summary; a syncopaid_captures line also holds SyncoPaid's capture id of each member,
 *     and a timecamp_time_entries line each member's entry { id, start, end, task, note } in
 *     TimeCamp's own form (id being TimeCamp's entry id), both in the order of `ids`
 *     A telus_calls line also holds `calls`, each member call's CallDetail in the order of `ids`
 *     (null where day_save.sql returned none). Days saved before `calls` existed lack it: the page
 *     reads the detail live (day-read.ts readCallDetails).
 *   { source, kind: "fact", detail, summary }  a standing fact, not an event of the day
 * Rows a caller passed inline keep whatever fields it gave. */
export type DayEvidenceRow = { source: GateSource; entries?: Entry[]; calls?: (CallDetail | null)[] } & Record<string, unknown>;

/** One call's facts, as day_save.sql's `call` rows give them. `number` is null when withheld;
 * `known_as` is every name any call on any date gives a number with the same last 10 digits. */
export interface CallDetail {
  number: string | null;
  direction: string | null;
  name: string | null;
  known_as: string[];
  provider: string;
  result: string | null;
  seconds: number | null;
}

export interface DayEvidenceRecord {
  kind: "day_evidence";
  date: string;
  saved_at: string;
  sources: SourceStatus[];
  rows: DayEvidenceRow[];
  /** The SOURCES and FORMAT lines of the day read, as text, so a read with format "lines" carries
   * splice.sql's own legend. Absent on a record passed inline or saved before it existed. */
  legend?: string[];
}

export interface EvidenceRef {
  source: GateSource;
  ref: string;
}

/** What a click on the block recorded: the act, who, when and, for a write-off, the reason. */
export interface BlockReview {
  act: "approved" | "corrected" | "written_off";
  by: string;
  at: string;
  reason?: string;
  /** The fields a correction replaced, as they were. */
  before?: Pick<BlockRecord, "matter" | "description" | "start" | "end">;
}

/** How the write to TimeCamp after an approval or correction went (time_review__record_timecamp).
 * `pending` is set by the click and replaced by the waiting session. */
export interface TimecampResult {
  status: "pending" | "saved" | "unchanged" | "staff_left_alone" | "error";
  message?: string;
  at: string;
}

export interface BlockRecord {
  kind: "block";
  id: string;
  date: string;
  start: string;
  end: string;
  matter: string;
  description: string;
  matter_basis: MatterBasis;
  bill_basis: BillBasis[];
  flags: string[];
  state: BlockState;
  evidence: EvidenceRef[];
  links: { role: string; block: string }[];
  staged_at: string;
  review?: BlockReview;
  /** The approval or correction a changed TimeCamp entry sent back to flagged (fingerprint.ts). */
  superseded_review?: BlockReview;
  timecamp?: TimecampResult;
  /** A half made by a split: `pending` until the waiting session redrafts it from the evidence. */
  redraft?: { status: "pending" | "done"; at: string };
  /** Set when the time is on an issued invoice: split, merge and undo then refuse the block. */
  issued?: { invoice_number: string; at: string };
}

export const dayEvidenceKey = (date: string): string => DAY_EVIDENCE_PREFIX + date;
export const blockId = (date: string, index: number): string => `${date}:${String(index + 1).padStart(3, "0")}`;
export const blockKey = (id: string): string => BLOCK_PREFIX + id;

/** A stored block, its matter as the matter number alone whatever form an older save left. */
export const parseBlock = (value: string): BlockRecord => {
  const block = JSON.parse(value) as BlockRecord;
  return { ...block, matter: normalizeMattNum(block.matter) };
};

/** A matter being saved to a block: trimmed, with any `{client}.` in front dropped. */
export function blockMatter(label: string, value: string): string {
  const matter = normalizeMattNum(value.trim()).trim();
  if (matter === "") throw new ValidationError(`${label}: matter names no matter number`);
  return matter;
}

export function envOf(seams: ReviewDateSeams): NodeJS.ProcessEnv {
  return seams.env ?? process.env;
}

export function nowOf(seams: ReviewDateSeams): Date {
  return seams.now ? seams.now() : new Date();
}

/** The sources of a day's evidence with no outcome yet, in the gate's order. */
export function sourcesShort(record: DayEvidenceRecord): GateSource[] {
  const done = new Set(
    record.sources.filter((s) => (TERMINAL_STATUSES as readonly string[]).includes(s.status)).map((s) => s.source)
  );
  return GATE_SOURCES.filter((source) => !done.has(source));
}

export function readDayEvidence(date: string, seams: ReviewDateSeams): DayEvidenceRecord | null {
  const { value } = timePipelineGet(NAMESPACE, dayEvidenceKey(date), envOf(seams));
  return value === null ? null : (JSON.parse(value) as DayEvidenceRecord);
}

const ID_FIELDS = ["id", "native_id", "capture_id", "entry_id"];

export const listHas = (value: unknown, ref: string): boolean => Array.isArray(value) && value.some((v) => v !== null && String(v) === ref);

/** The evidence row a block's reference points at, or null: by an id field, by a member id or
 * capture id of a consolidated line, else by the row's position in the day's rows. */
export function rowFor(day: DayEvidenceRecord | null | undefined, source: string, ref: string): DayEvidenceRow | null {
  const rows = day?.rows ?? [];
  const byId = rows.find(
    (r) => r.source === source && (ID_FIELDS.some((f) => r[f] !== undefined && String(r[f]) === ref) || listHas(r.ids, ref) || listHas(r.capture_ids, ref))
  );
  if (byId) return byId;
  const byPosition = /^\d+$/.test(ref) ? rows[Number(ref)] : undefined;
  return byPosition?.source === source ? byPosition : null;
}

/** Replace a record whole: read its hash, write if unchanged, and on a lost race read again. */
export function putRecord(tool: string, key: string, value: unknown, seams: ReviewDateSeams): string {
  const attempts = 5;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const current = timePipelineGet(NAMESPACE, key, envOf(seams));
    const expectation = current.sha256 === null ? { expect_absent: true } : { expect_sha256: current.sha256 };
    const reply = timePipelineWriteIf(NAMESPACE, key, JSON.stringify(value), expectation, envOf(seams));
    if (!("stale" in reply)) return reply.sha256;
  }
  throw new DataServerError(`${tool}: ${key} changed ${attempts} times while this call was writing; try again`, "contended");
}
