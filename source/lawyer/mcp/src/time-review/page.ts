// The time review page (build plan slice 7): a fixed template filled from the store. No model draws,
// lays out or reads it, and building it opens no image. The page comes in two parts so it opens at
// once whatever the number of days: the shell (the controls and one index line a block, from the
// block and review-date records alone) and each day's cards, which the page asks for when it shows
// that day (server.ts). A screenshot is an <img> whose address the script sets when its slide shows;
// the listener serves the file then. The Approve, Correct and Write off buttons post to the listener,
// which saves the act to the block (act.ts); building the page writes nothing.
//
// Every read here is asynchronous: a store read starts Python, and the listener answering images
// and clicks on this event loop must not wait for it.

import { timePipelineGetAsync, timePipelineListAsync } from "../time-pipeline/backend.js";
import { judgedDates } from "../time-pipeline/review-date.js";
import { phoneDigits } from "../contact-match.js";
import { noneFlagged } from "./act.js";
import { BLOCK_PREFIX, type BlockRecord, type CallDetail, type DayEvidenceRecord, type DayEvidenceRow, NAMESPACE, dayEvidenceKey, listHas, parseBlock, rowFor } from "./records.js";
import type { ReviewDateSeams } from "../time-pipeline/review-date.js";
import CSS from "./templates/review.css.js";
import HTML from "./templates/review.html.js";
import JS from "./templates/review.js.js";

/** What a saved screenshot reading holds (`capture_reading` record, slice 3). Shown as it was saved. */
export interface CaptureReading {
  reading?: Record<string, unknown>;
  answers?: unknown[];
  /** SyncoPaid's `screenshotState` for a capture it kept no screenshot of: the card says so in
   * place of an image. */
  screenshot_state?: string;
}

/** What the shell needs: every staged block, and per date whether it is clear. */
export interface ReviewShell {
  blocks: BlockRecord[];
  /** Per date: judged, with no flagged block. */
  clear: Record<string, boolean>;
}

/** Saved screenshot readings by capture id. */
export type Readings = Record<string, CaptureReading>;

const SHOT_SOURCE = "syncopaid_captures";
export const READING_PREFIX = "capture_reading:";
const MAX_FIELDS = 8;
const MAX_VALUE = 200;

/** Every staged block in page order, and nothing else from the store. */
export async function loadBlocks(seams: ReviewDateSeams = {}): Promise<BlockRecord[]> {
  const items = await timePipelineListAsync(NAMESPACE, BLOCK_PREFIX, seams.env ?? process.env);
  return items.map((item) => parseBlock(item.value)).sort(byTime);
}

/** The blocks and each date's clear mark, in two reads whatever the number of days. Reads no
 * day's evidence and no screenshot reading. */
export async function loadShell(seams: ReviewDateSeams = {}): Promise<ReviewShell> {
  const [blocks, judged] = await Promise.all([loadBlocks(seams), judgedDates(seams)]);
  return { blocks, clear: clearByDate(blocks, judged) };
}

/** Per date of the blocks: judged, with no flagged block (the rule dayIsClear states for one date). */
export function clearByDate(blocks: BlockRecord[], judged: Set<string>): ReviewShell["clear"] {
  const clear: ReviewShell["clear"] = {};
  for (const date of new Set(blocks.map((b) => b.date))) clear[date] = judged.has(date) && noneFlagged(date, blocks);
  return clear;
}

/** One day's saved evidence, or null. */
export async function loadDay(date: string, seams: ReviewDateSeams = {}): Promise<DayEvidenceRecord | null> {
  const value = await timePipelineGetAsync(NAMESPACE, dayEvidenceKey(date), seams.env ?? process.env);
  return value === null ? null : (JSON.parse(value) as DayEvidenceRecord);
}

/** Every saved screenshot reading, in one read: one read a screenshot took a third of a second each. */
export async function loadReadings(seams: ReviewDateSeams = {}): Promise<Readings> {
  const items = await timePipelineListAsync(NAMESPACE, READING_PREFIX, seams.env ?? process.env);
  return Object.fromEntries(items.map((item) => [item.key.slice(READING_PREFIX.length), JSON.parse(item.value) as CaptureReading]));
}

/** The line a card shows for what the click recorded, or "". */
export function reviewText(block: BlockRecord): string {
  const r = block.review;
  if (!r) return "";
  if (r.act === "approved") return `Approved by ${r.by} at ${r.at}.`;
  if (r.act === "corrected") return `Corrected by ${r.by} at ${r.at}. Was: ${r.before?.matter ?? ""}, ${r.before?.start ?? ""} to ${r.before?.end ?? ""}, ${r.before?.description ?? ""}`;
  return `Written off by ${r.by} at ${r.at}. Reason: ${r.reason ?? ""}`;
}

/** The line a card shows for the TimeCamp write, with the class that colours it. */
export function timecampLine(block: BlockRecord): { text: string; cls: string } {
  const t = block.timecamp;
  if (!t) return { text: "", cls: "" };
  switch (t.status) {
    case "saved":
      return { text: "Saved to TimeCamp.", cls: "tc-saved" };
    case "unchanged":
      return { text: "TimeCamp already held this matter and description.", cls: "tc-saved" };
    case "staff_left_alone":
      return { text: "Staff entry: its TimeCamp note was left as the staff member wrote it.", cls: "" };
    case "error":
      return { text: `TimeCamp error: ${t.message ?? "the write did not go through"}`, cls: "tc-error" };
    default:
      return { text: "Waiting for the session to write this to TimeCamp.", cls: "" };
  }
}

/** Days in order, and within a day by start time, then id: a split's new halves sit where their
 * time is, not at the end of the day. */
function byTime(a: BlockRecord, b: BlockRecord): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const x = startValue(a.start);
  const y = startValue(b.start);
  if (x !== y && Number.isFinite(x - y)) return x - y;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function startValue(text: string): number {
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const instant = Date.parse(text);
  return Number.isFinite(instant) ? instant : Number.POSITIVE_INFINITY;
}

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The id a screenshot's file and saved reading go by: the row's capture id, else the reference. */
export function captureId(day: DayEvidenceRecord | null | undefined, ref: string): string {
  const row = rowFor(day, SHOT_SOURCE, ref);
  if (row && typeof row.capture_id === "string" && row.capture_id !== "") return row.capture_id;
  if (row && Array.isArray(row.capture_ids) && !listHas(row.capture_ids, ref)) {
    // A member id names its own capture; a position names the line's first.
    const at = Array.isArray(row.ids) ? row.ids.findIndex((id) => String(id) === ref) : -1;
    const id = row.capture_ids[Math.max(at, 0)];
    if (typeof id === "string" && id !== "") return id;
  }
  return ref;
}

/** The capture id of each screenshot a block's card shows, in the order it shows them: one per
 * `syncopaid_captures` reference the block cites. The one rule for which screenshots the page
 * shows; `time_review__read_day` lists the same ones. */
export function shownCaptureIds(block: BlockRecord, day: DayEvidenceRecord | null | undefined): string[] {
  return block.evidence.filter((ref) => ref.source === SHOT_SOURCE).map((ref) => captureId(day, ref.ref));
}

function shortText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text;
}

function fieldRows(row: Record<string, unknown>): string {
  const fields = Object.entries(row)
    .filter(([name, value]) => name !== "source" && value !== null && value !== undefined && value !== "")
    .slice(0, MAX_FIELDS);
  return fields.map(([name, value]) => `<tr><th>${escapeHtml(name)}</th><td>${escapeHtml(shortText(value))}</td></tr>`).join("");
}

const CALL_SOURCE = "telus_calls";

/** A stored number made readable: an 11-digit North American number as `+1 604-555-0101`, anything
 * else as stored, and null as null. */
export function formatPhoneNumber(number: string | null | undefined): string | null {
  if (number === null || number === undefined || number === "") return null;
  const nanp = /^\+?1(\d{3})(\d{3})(\d{4})$/.exec(number.replace(/[\s().-]/g, ""));
  return nanp ? `+1 ${nanp[1]}-${nanp[2]}-${nanp[3]}` : number;
}

/** A UTC timestamp as HH:MM on this computer's clock (the practice's, since the page is served on
 * the practitioner's own machine); anything else as given. */
function clockTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const at = new Date(value);
  if (!/T\d{2}:\d{2}/.test(value) || Number.isNaN(at.getTime())) return value;
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

function minutesAndSeconds(seconds: number | null): string {
  if (seconds === null) return "";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m === 0 ? `${s} s` : s === 0 ? `${m} min` : `${m} min ${s} s`;
}

function callTable(call: CallDetail, row: DayEvidenceRow, alsoOnIphone: boolean, single: boolean): string {
  const direction = call.direction === "Incoming" ? "Incoming call" : call.direction === "Outgoing" ? "Outgoing call" : call.direction ? `${call.direction} call` : "Call (direction not recorded)";
  const shown = formatPhoneNumber(call.number);
  const number = shown === null || call.number === null ? "Withheld" : `<a href="tel:${escapeHtml(call.number)}">${escapeHtml(shown)}</a>`;
  const name = call.name ?? (call.known_as.length > 0 ? call.known_as.join(" / ") : null);
  const duration = minutesAndSeconds(call.seconds);
  const result = [call.result ?? "", duration].filter((p) => p !== "").join(", ");
  const provider = call.provider === "iphone" ? "iPhone" : call.provider.charAt(0).toUpperCase() + call.provider.slice(1);
  const when = single ? [clockTime(row.start), clockTime(row.end)].filter((t) => t !== "").join(" to ") : "";
  const cells: [string, string][] = [
    ["Call", escapeHtml(direction)],
    ["Number", number],
    ...(name === null ? [] : ([["Name", escapeHtml(name)]] as [string, string][])),
    ["Result", escapeHtml(result)],
    ...(when === "" ? [] : ([["When", escapeHtml(when)]] as [string, string][])),
    ["Logged by", escapeHtml(provider + (alsoOnIphone ? ", also on iPhone" : ""))],
  ];
  return `<table class="rows call">${cells.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${v}</td></tr>`).join("")}</table>`;
}

/** A telus_calls line's member calls: the saved details, else the ones read live (undefined when
 * not read, null when the read failed), with null for a call whose detail is unknown. */
function callDetails(row: DayEvidenceRow, live: Map<string, CallDetail> | null | undefined): (CallDetail | null)[] {
  const ids = Array.isArray(row.ids) ? row.ids.map(String) : [];
  if (Array.isArray(row.calls)) return row.calls;
  return live ? ids.map((id) => live.get(id) ?? null) : [];
}

/** The one 10-digit number a block's calls share, or null. Null unless every evidence reference is a
 * telus_calls line, every member call's number is known, and all give the same ten digits: a
 * withheld number, an internal extension, two numbers or any other evidence all give null. */
export function soleCallNumber(block: BlockRecord, day: DayEvidenceRecord | null | undefined, live?: Map<string, CallDetail> | null): string | null {
  const numbers = new Set<string>();
  if (block.evidence.length === 0) return null;
  for (const ref of block.evidence) {
    const row = ref.source === CALL_SOURCE ? rowFor(day, ref.source, ref.ref) : null;
    if (!row || row.kind !== "line") return null;
    const details = callDetails(row, live);
    if (details.length === 0) return null;
    for (const d of details) {
      if (d === null || d.number === null) return null;
      numbers.add(phoneDigits(d.number));
    }
  }
  const [only] = numbers;
  return numbers.size === 1 && /^\d{10}$/.test(only) ? only : null;
}

/** A telus_calls row as one plain table a member call, then the raw summary the reviewer saw.
 * `live` is the detail read now for a row saved without `calls`: undefined when not read, null when
 * the read failed. */
function callRowHtml(row: DayEvidenceRow, live: Map<string, CallDetail> | null | undefined): string {
  const details = callDetails(row, live);
  const summary = typeof row.summary === "string" ? row.summary : "";
  const alsoOnIphone = summary.includes("[also on iPhone");
  const tables = details.filter((d): d is CallDetail => d !== null).map((d) => callTable(d, row, alsoOnIphone, details.length === 1));
  const missing = tables.length === 0 ? `<p class="none">Call details could not be read on this computer.</p>` : "";
  return `${tables.join("")}${missing}<table class="rows">${fieldRows({ summary })}</table>`;
}

/** Minutes from start to end when both read as HH:MM or as dates, else null. */
export function minutesBetween(start: string, end: string): number | null {
  const clock = /^(\d{1,2}):(\d{2})$/;
  const a = clock.exec(start);
  const b = clock.exec(end);
  if (a && b) {
    const span = Number(b[1]) * 60 + Number(b[2]) - (Number(a[1]) * 60 + Number(a[2]));
    return span >= 0 ? span : null;
  }
  const span = (Date.parse(end) - Date.parse(start)) / 60000;
  return Number.isFinite(span) && span >= 0 ? Math.round(span) : null;
}

const label = (token: string): string => token.replace(/_/g, " ");

function readingHtml(reading: CaptureReading | undefined): string {
  if (!reading) return `<p class="reading none">No saved reading.</p>`;
  const parts = Object.entries(reading.reading ?? {})
    .map(([name, value]) => `<tr><th>${escapeHtml(label(name))}</th><td>${escapeHtml(shortText(value))}</td></tr>`)
    .join("");
  const answers = (reading.answers ?? []).map((a) => `<tr><th>answer</th><td>${escapeHtml(shortText(a))}</td></tr>`).join("");
  return `<table class="rows reading">${parts}${answers}</table>`;
}

/** What every card of one day is built from. */
interface DayParts {
  blocks: BlockRecord[];
  day: DayEvidenceRecord | null;
  readings: Readings;
  imgBase: string | null;
  matters: string[];
  /** Call details read live for a day saved before its call lines carried them (server.ts). */
  liveCalls?: Map<string, CallDetail> | null;
}

function cardHtml(block: BlockRecord, parts: DayParts): string {
  const { day, readings, imgBase, matters } = parts;
  const minutes = minutesBetween(block.start, block.end);
  const shots = shownCaptureIds(block, day).map((id) => {
    const state = readings[id]?.screenshot_state;
    if (state !== undefined) {
      return `<div class="shot" data-capture="${escapeHtml(id)}" hidden><p class="none">SyncoPaid kept no screenshot of capture ${escapeHtml(id)} (${escapeHtml(state)}).</p></div>`;
    }
    // data-src, not src: the script asks for the file when this slide shows (review.js slide).
    const image = imgBase === null ? "" : `<img data-src="${escapeHtml(imgBase)}${encodeURIComponent(id)}" alt="Screenshot ${escapeHtml(id)}">`;
    return `<div class="shot" data-capture="${escapeHtml(id)}" hidden><div>${image}</div>${readingHtml(readings[id])}</div>`;
  });
  const rows: string[] = [];
  for (const ref of block.evidence) {
    if (ref.source === SHOT_SOURCE) continue;
    const row = rowFor(day, ref.source, ref.ref);
    rows.push(
      `<h3 class="src">${escapeHtml(label(ref.source))}: ${escapeHtml(ref.ref)}</h3>` +
        (!row
          ? `<p class="none">This row is not in the day's saved evidence.</p>`
          : ref.source === CALL_SOURCE && row.kind === "line"
            ? callRowHtml(row, parts.liveCalls)
            : `<table class="rows">${fieldRows(row)}</table>`)
    );
  }
  const slideshow =
    shots.length === 0
      ? ""
      : `<h2>Screenshots</h2><div class="shots"><div class="shot-bar"><button type="button" class="shot-prev">&larr;</button><span class="shot-count"></span><button type="button" class="shot-next">&rarr;</button>${block.state === "merged" || block.state === "split" ? "" : `<button type="button" class="act-split">Split here</button>`}</div>${shots.join("")}</div>`;
  // Screenshots come first; the Evidence heading shows only over something.
  const evidence =
    rows.length > 0 ? `<h2>Evidence</h2>${rows.join("")}` : shots.length === 0 ? `<h2>Evidence</h2><p class="none">No evidence is cited for this block.</p>` : "";
  const flags = block.flags.length === 0 ? "" : `<ul class="flags">${block.flags.map((f) => `<li>${escapeHtml(label(f))}</li>`).join("")}</ul>`;
  const duration = minutes === null ? "" : ` (${minutes} min)`;
  const links = block.links.length === 0 ? "" : `<p class="times">${block.links.map((l) => `${escapeHtml(label(l.role))} ${escapeHtml(l.block)}`).join("; ")}</p>`;
  const tc = timecampLine(block);
  return (
    `<article class="card" data-id="${escapeHtml(block.id)}" data-date="${escapeHtml(block.date)}" data-matter="${escapeHtml(block.matter)}" hidden>` +
    `<div class="top"><span class="matter">${escapeHtml(block.matter)}</span><span class="state state-${escapeHtml(block.state)}">${escapeHtml(label(block.state))}</span></div>` +
    `<div class="times">${escapeHtml(block.date)} ${escapeHtml(block.start)} to ${escapeHtml(block.end)}${duration}</div>` +
    `<p class="desc">${escapeHtml(block.description)}</p>${flags}${links}` +
    actionsHtml(block, matters, undoable(block, parts.blocks), soleCallNumber(block, day, parts.liveCalls)) +
    `<p class="review-text">${escapeHtml(reviewText(block))}</p>` +
    `<p class="tc-text ${tc.cls}">${escapeHtml(tc.text)}</p>` +
    `${slideshow}${evidence}</article>`
  );
}

/** Whether the block is part of a split or merge that Undo can reverse: an original kept behind a
 * new block, or one of the new blocks. */
function undoable(block: BlockRecord, all: BlockRecord[]): boolean {
  if (block.state === "merged" || block.state === "split") return true;
  if (block.links.some((l) => l.role === "split_from")) return true;
  return all.some((o) => o.links.some((l) => l.role === "merged_into" && l.block === block.id));
}

function undoLabel(block: BlockRecord): string {
  const split = block.state === "split" || block.links.some((l) => l.role === "split_from");
  return split ? "Unsplit" : "Unmerge";
}

/** The matter a call number may be remembered for when it is no client's. */
export const PERSONAL = "personal";

/** The buttons and the two small forms they open. The forms are plain elements, never
 * <form>s: the page's policy forbids form submission, and the script posts the click itself.
 * `number` is the block's one call number (soleCallNumber): the card then has a Remember box. */
function actionsHtml(block: BlockRecord, matters: string[], undo: boolean, number: string | null): string {
  const listed = matters.includes(block.matter) ? matters : [block.matter, ...matters];
  const options = (listed.includes(PERSONAL) ? listed : [...listed, PERSONAL])
    .map((m) => `<option value="${escapeHtml(m)}"${m === block.matter ? " selected" : ""}>${escapeHtml(m)}</option>`)
    .join("");
  // An original kept behind a split or merge takes no act: act on the new block, or undo.
  const off = block.state === "merged" || block.state === "split" ? " disabled" : "";
  return (
    `<div class="acts"><button type="button" class="act-approve"${off}>Approve</button>` +
    `<button type="button" class="act-correct-open"${off}>Correct</button>` +
    `<button type="button" class="act-writeoff-open"${off}>Write off</button>` +
    `<button type="button" class="act-merge"${off}>Merge with next</button>` +
    `<button type="button" class="act-undo"${undo ? "" : " disabled"}>${escapeHtml(undoLabel(block))}</button></div>` +
    (number === null || off !== "" ? "" : `<label class="remember"><input type="checkbox" class="f-remember"> Remember ${escapeHtml(formatPhoneNumber(`1${number}`) ?? number)} for this matter</label>`) +
    `<div class="edit edit-correct" hidden>` +
    `<label>Matter<select class="f-matter">${options}</select></label>` +
    `<label>Description<textarea class="f-description" rows="3">${escapeHtml(block.description)}</textarea></label>` +
    `<label>Start<input class="f-start" type="text" value="${escapeHtml(block.start)}"></label>` +
    `<label>End<input class="f-end" type="text" value="${escapeHtml(block.end)}"></label>` +
    `<div class="edit-buttons"><button type="button" class="correct-save">Save correction</button><button type="button" class="correct-cancel">Cancel</button></div></div>` +
    `<div class="edit edit-writeoff" hidden>` +
    `<label>Reason<input class="f-reason" type="text" maxlength="200"></label>` +
    `<div class="edit-buttons"><button type="button" class="writeoff-save">Write off this block</button><button type="button" class="writeoff-cancel">Cancel</button></div></div>` +
    `<p class="act-note" role="status"></p>`
  );
}

/** Replaces each `{{NAME}}` once, with plain text (no `$` patterns). */
function fill(template: string, parts: Record<string, string>): string {
  return template.replace(/\{\{([A-Z]+)\}\}/g, (_all, name: string) => parts[name] ?? "");
}

/** JSON safe inside a script element. */
const scriptJson = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");

const mattersOf = (blocks: BlockRecord[]): string[] => [...new Set(blocks.map((b) => b.matter))].sort();

/** The first response: the controls, one index line a block and the clear marks, with no card.
 * Pure: the same shell always gives the same text. */
export function renderReviewPage(shell: ReviewShell): string {
  const dates = [...new Set(shell.blocks.map((b) => b.date))];
  const matters = mattersOf(shell.blocks);
  const index = shell.blocks.map((b) => ({ id: b.id, date: b.date, matter: b.matter, flagged: b.state === "flagged", live: b.state !== "merged" && b.state !== "split" }));
  return fill(HTML, {
    CSS,
    JS,
    DATES: dates.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join(""),
    MATTERS: [`<option value="">All matters</option>`, ...matters.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)].join(""),
    EMPTY: shell.blocks.length === 0 ? `<p class="none">No day has staged blocks yet.</p>` : "",
    INDEX: scriptJson(index),
    CLEAR: scriptJson(shell.clear),
  });
}

/** The cards of one date, in page order, each as the markup the page adds when it shows that day.
 * Pure. `liveCalls` is the day's call details read live when its saved call lines lack them. `blocks` is every staged block (a card's matter list and Undo need the others); `imgBase`
 * is the URL prefix a screenshot's id is appended to, or null when no screenshot folder is served. */
export function renderDayCards(
  date: string,
  blocks: BlockRecord[],
  day: DayEvidenceRecord | null,
  readings: Readings,
  imgBase: string | null,
  liveCalls?: Map<string, CallDetail> | null
): { id: string; html: string }[] {
  const parts: DayParts = { blocks, day, readings, imgBase, matters: mattersOf(blocks), liveCalls };
  return blocks.filter((b) => b.date === date).map((b) => ({ id: b.id, html: cardHtml(b, parts) }));
}
