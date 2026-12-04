// The time review page's server (build plan slice 7), on the local-page listener
// (../local-page/listener.ts) as /housekeeping's approval page is, on its own fixed port
// (probanda.json `page_ports.timekeeping`, 47617 by default): each bundle answers its own routes only.
//
// The page is at /t/<link id>/. The id is a link record beside probanda.json (../local-page/links.ts)
// naming the screenshot folder, so no folder path reaches the URL. Nothing is kept in memory:
// whichever process on the device holds the port resolves the link from disk. Each serve drops every
// earlier link, so an old tab stops working, and clears clicks left over from the earlier page.
//
// The page opens in two steps so it is quick whatever the number of days: GET /t/<id>/ is the shell
// (controls, one index line a block, the clear marks), and GET /t/<id>/day/<date> gives one day's
// cards with their evidence rows and screenshot readings when the page shows that day. Every read
// these routes make is asynchronous and kept for as long as the store is unchanged (snapshot below),
// so a day being read never holds up a screenshot or a click.
//
// Screenshots: the page's <img> points at /t/<id>/img/<capture id>, and this listener reads
// `<capture id>.png` from the served `syncopaid-screens` folder when the browser asks. The PNGs are
// the ones the screenshot reader already uses; the listener decrypts nothing and writes no file
// (the CLI that decrypts writes its own output file, so decrypting on request would add a copy).
//
// A click is a POST to /t/<id>/click, saved as a `page_click:` record in the store (the same store
// every process reads), and time_review__wait_click returns the oldest. A click whose act is
// approve, correct or write_off and that names a block is first saved to that block (act.ts): that
// click is the only way a block records an act. GET /t/<id>/state gives the page the lines the
// session writes afterwards (the TimeCamp result) and each day's clear mark.

import { randomBytes } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { win32 as pathWin32 } from "node:path";

import { BUILD_STAMP } from "../build-stamp.js";
import { DataServerError, ValidationError } from "../errors.js";
import { deviceLink, dropLinks, resolveLink, sweepLinks } from "../local-page/links.js";
import { type PageListener, probeHolder, startPageListener } from "../local-page/listener.js";
import { STRICT_CSP, file as sendFile, html, json, readBody, text } from "../local-page/reply.js";
import { waitFor } from "../local-page/wait.js";
import { pythonTimeoutMs } from "../python-timeout.js";
import { pluginVersion } from "../repo-root.js";
import { kvStoreMarker } from "../kv/backend.js";
import { resolveTimePipelineDbPath, timePipelineDelete, timePipelineGet, timePipelineList, timePipelineWriteIf } from "../time-pipeline/backend.js";
import { type ActFields, applyAct, isAct } from "./act.js";
import { citedEntryIds } from "./fingerprint.js";
import { type Readings, type ReviewShell, loadDay, loadReadings, loadShell, renderDayCards, renderReviewPage, soleCallNumber, timecampLine } from "./page.js";
import { readCallDetails } from "./day-read.js";
import { type CallDetail, type DayEvidenceRecord, NAMESPACE, blockKey, parseBlock } from "./records.js";
import { mergeBlocks, splitBlock, undoRestructure } from "./restructure.js";

const KIND = "time-review";
const CLICK_PREFIX = "page_click:";
const SCREENS_FOLDER = "syncopaid-screens";
const IMAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
/** In a user agent: the host showing the page (SyncoPaid) answers the image requests itself. */
const HOST_IMAGES = /\bHostImages\/1\b/;
const ACT = /^[a-z_]{1,40}$/;
const BLOCK = /^\d{4}-\d{2}-\d{2}:\d{3}$/;
const MAX_BODY = 8 * 1024;
const REPLY = { csp: STRICT_CSP };
/** Days of evidence kept in memory at once: each is up to a megabyte. */
const DAYS_KEPT = 4;

export const WAIT_TIMEOUT_MS = 45_000;
const POLL_MS = 1_000;

interface Target {
  screens_dir: string | null;
  serve: string;
  /** false when no time tracker takes the approved blocks: a click then leaves no write waiting. */
  write_back?: boolean;
}

let listener: Promise<PageListener> | undefined;

export interface ServeResult {
  url: string;
  /** Whether screenshots are served: false when no screenshot folder was given. */
  screenshots: boolean;
  blocks: number;
  /** Another process on another build holds the port, so it, not this one, answers the link. */
  warning?: "older_holder";
}

export interface ReviewPagesOptions {
  log?: (line: string) => void;
  retryMs?: number;
}

export function startReviewPages(env: NodeJS.ProcessEnv = process.env, options: ReviewPagesOptions = {}): Promise<PageListener> {
  if (!listener) {
    const starting = (async () => {
      sweepLinks(env);
      return startPageListener({
        bundle: "timekeeping",
        port: "fixed",
        routes: [
          { method: "GET", kind: KIND, path: /^\/t\/([A-Za-z0-9_-]+)\/?$/, handle: (_req, res, m) => withTarget(m[1], env, res, (t) => page(t, m[1], env, res)) },
          { method: "GET", kind: KIND, path: /^\/t\/([A-Za-z0-9_-]+)\/img\/([^/]+)\/?$/, handle: (_req, res, m) => withTarget(m[1], env, res, (t) => image(t, decodeId(m[2]), res)) },
          { method: "GET", kind: KIND, path: /^\/t\/([A-Za-z0-9_-]+)\/day\/(\d{4}-\d{2}-\d{2})\/?$/, handle: (req, res, m) => withTarget(m[1], env, res, (t) => day(t, m[1], m[2], HOST_IMAGES.test(req.headers["user-agent"] ?? ""), env, res)) },
          { method: "GET", kind: KIND, path: /^\/t\/([A-Za-z0-9_-]+)\/state\/?$/, handle: (_req, res, m) => withTarget(m[1], env, res, () => state(res, env)) },
          { method: "POST", kind: KIND, path: /^\/t\/([A-Za-z0-9_-]+)\/click\/?$/, handle: (req, res, m) => withTarget(m[1], env, res, (t) => click(m[1], t, req, res, env)) },
        ],
        env,
        about: { build_stamp: BUILD_STAMP, plugin_version: pluginVersion() },
        log: options.log,
        retryMs: options.retryMs,
      });
    })();
    listener = starting;
    starting.catch(() => {
      if (listener === starting) listener = undefined;
    });
  }
  return listener;
}

/** The screenshot folder as the page may serve it: absolute, an existing folder named
 * `syncopaid-screens`, the one folder the screenshot reader reads from. */
export function checkScreensDir(raw: unknown, tool = "time_review__serve_page"): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !pathWin32.isAbsolute(raw)) {
    throw new ValidationError(`${tool}: screens_dir must be the absolute path of the syncopaid-screens folder`);
  }
  const real = existsSync(raw) && statSync(raw).isDirectory() ? realpathSync.native(raw) : null;
  if (real === null || pathWin32.basename(real).toLowerCase() !== SCREENS_FOLDER) {
    throw new ValidationError(`${tool}: screens_dir must be an existing folder named ${SCREENS_FOLDER}`);
  }
  return real;
}

/** Serves the page and returns its URL. Every earlier link and unread click stops counting. */
export async function serveReviewPage(screensDirIn: unknown, env: NodeJS.ProcessEnv = process.env, writeBackIn: unknown = true): Promise<ServeResult> {
  const screens = checkScreensDir(screensDirIn);
  if (writeBackIn !== undefined && typeof writeBackIn !== "boolean") {
    throw new ValidationError("time_review__serve_page: write_back must be true or false");
  }
  const pages = await startReviewPages(env);
  const { port } = pages;
  const failure = pages.holding() ? null : pages.failure();
  if (failure) {
    throw new DataServerError(
      `the page listener cannot listen on port ${port} (${failure.message}); set another port for "timekeeping" under page_ports in probanda.json`,
      "page_port_taken",
    );
  }
  const warning = pages.holding() ? null : await holderWarning(port);
  dropLinks(KIND, () => true, env);
  clearClicks(env);
  const target: Target = { screens_dir: screens, serve: randomBytes(9).toString("base64url"), ...(writeBackIn === false ? { write_back: false } : {}) };
  const id = deviceLink(KIND, JSON.stringify(target), env);
  // Reading the shell now means the practitioner's first request is answered from memory.
  const served: ServeResult = { url: `http://127.0.0.1:${port}/t/${id}/`, screenshots: screens !== null, blocks: (await current(env).shell).blocks.length };
  return warning ? { ...served, warning } : served;
}

async function holderWarning(port: number): Promise<"older_holder" | null> {
  const holder = await probeHolder(port, "timekeeping");
  if (holder.kind === "none") return null;
  if (holder.kind === "other") {
    throw new DataServerError(
      `port ${port} is held by a program that is not a Probanda timekeeping page listener (${holder.reason}); set another port for "timekeeping" under page_ports in probanda.json`,
      "page_port_taken",
    );
  }
  return holder.build_stamp === BUILD_STAMP ? null : "older_holder";
}

/** Test seam: stops this process's listener. Link records stay on disk. */
export async function closeReviewPages(): Promise<void> {
  const current = listener;
  listener = undefined;
  if (!current) return;
  let started: PageListener;
  try {
    started = await current;
  } catch {
    return;
  }
  await started.close();
}

function parseTarget(raw: string | null): Target | null {
  if (raw === null) return null;
  try {
    const t = JSON.parse(raw) as Partial<Target> | null;
    return t !== null && typeof t === "object" && (t.screens_dir === null || typeof t.screens_dir === "string") ? (t as Target) : null;
  } catch {
    return null;
  }
}

function withTarget(id: string, env: NodeJS.ProcessEnv, res: ServerResponse, then: (target: Target) => void | Promise<void>): void | Promise<void> {
  const target = parseTarget(resolveLink(KIND, id, env));
  if (target) return then(target);
  html(res, 410, "<!doctype html><meta charset=\"utf-8\"><title>Out of date</title><p>This page is out of date: a newer one has been served, or the link is more than 30 days old. Ask Claude for the page again.</p>", REPLY);
}

const decodeId = (raw: string): string => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
};

/** What the store held at one change marker (kvStoreMarker): the shell, and the readings and days
 * read since. Each is a promise, so requests arriving while a read runs share it. Any write to the
 * store (a click included) changes the marker, and the next request starts a new snapshot. */
interface Snapshot {
  marker: string;
  shell: Promise<ReviewShell>;
  readings?: Promise<Readings>;
  days: Map<string, Promise<DayEvidenceRecord | null>>;
  /** Call details read live, per date, for a day saved before its call lines carried them. */
  calls: Map<string, Promise<Map<string, CallDetail> | null>>;
}

let snapshot: Snapshot | undefined;

/** A failed read is not kept: the next request reads again. */
function keep<T>(marker: string, read: Promise<T>): Promise<T> {
  read.catch(() => {
    if (snapshot?.marker === marker) snapshot = undefined;
  });
  return read;
}

function current(env: NodeJS.ProcessEnv): Snapshot {
  // Taken before the read, so a write landing during the read changes it again.
  const marker = kvStoreMarker(resolveTimePipelineDbPath(env));
  if (snapshot?.marker !== marker) snapshot = { marker, shell: keep(marker, loadShell({ env })), days: new Map(), calls: new Map() };
  return snapshot;
}

function readingsOf(snap: Snapshot, env: NodeJS.ProcessEnv): Promise<Readings> {
  snap.readings ??= keep(snap.marker, loadReadings({ env }));
  return snap.readings;
}

function evidenceOf(snap: Snapshot, date: string, env: NodeJS.ProcessEnv): Promise<DayEvidenceRecord | null> {
  let read = snap.days.get(date);
  if (!read) {
    read = keep(snap.marker, loadDay(date, { env }));
    snap.days.set(date, read);
    // The oldest day read goes first.
    if (snap.days.size > DAYS_KEPT) snap.days.delete(snap.days.keys().next().value as string);
  }
  return read;
}

/** The day's call details read live, once a snapshot, only when a saved call line lacks them. */
async function liveCallsOf(snap: Snapshot, date: string, evidence: DayEvidenceRecord | null, env: NodeJS.ProcessEnv): Promise<Map<string, CallDetail> | null | undefined> {
  const needed = (evidence?.rows ?? []).some((r) => r.source === "telus_calls" && r.kind === "line" && !Array.isArray(r.calls));
  if (!needed) return undefined;
  if (!snap.calls.has(date)) {
    snap.calls.set(date, readCallDetails(date, env));
    if (snap.calls.size > DAYS_KEPT) snap.calls.delete(snap.calls.keys().next().value as string);
  }
  return snap.calls.get(date);
}

async function page(_target: Target, _id: string, env: NodeJS.ProcessEnv, res: ServerResponse): Promise<void> {
  html(res, 200, renderReviewPage(await current(env).shell), REPLY);
}

/** One day's cards, with the evidence rows and screenshot readings they show. A date with no
 * staged block has no card, and reads nothing more. */
async function day(target: Target, id: string, date: string, hostImages: boolean, env: NodeJS.ProcessEnv, res: ServerResponse): Promise<void> {
  const snap = current(env);
  const { blocks } = await snap.shell;
  if (!blocks.some((b) => b.date === date)) return json(res, 200, { date, cards: [] }, REPLY);
  const [evidence, readings] = await Promise.all([evidenceOf(snap, date, env), readingsOf(snap, env)]);
  const liveCalls = await liveCallsOf(snap, date, evidence, env);
  const cards = renderDayCards(date, blocks, evidence, readings, target.screens_dir === null && !hostImages ? null : `/t/${id}/img/`, liveCalls);
  json(res, 200, { date, cards }, REPLY);
}

/** Streams one screenshot PNG from the served folder, and nothing else. */
function image(target: Target, captureId: string, res: ServerResponse): void {
  if (target.screens_dir === null || !IMAGE_ID.test(captureId)) return text(res, 404, "No such screenshot", REPLY);
  let real: string;
  try {
    real = realpathSync.native(pathWin32.join(target.screens_dir, `${captureId}.png`));
    if (!statSync(real).isFile()) throw new Error("not a file");
  } catch {
    return text(res, 404, "The screenshot is not in the folder", REPLY);
  }
  const inside = pathWin32.relative(target.screens_dir, real);
  if (inside.startsWith("..") || pathWin32.isAbsolute(inside) || pathWin32.dirname(real).toLowerCase() !== target.screens_dir.toLowerCase()) {
    return text(res, 403, "This file is not served", REPLY);
  }
  sendFile(res, real, pathWin32.basename(real), "image/png");
}

interface StateReply {
  blocks: Record<string, { timecamp_text: string; timecamp_class: string }>;
  clear: Record<string, boolean>;
}

/** Each open tab polls this every few seconds. It is built from the shell alone (the block records
 * and the review dates, never a day's evidence), and an unchanged store is answered from memory
 * with no Python started. */
async function state(res: ServerResponse, env: NodeJS.ProcessEnv): Promise<void> {
  const shell = await current(env).shell;
  const blocks: StateReply["blocks"] = {};
  for (const b of shell.blocks) {
    const line = timecampLine(b);
    blocks[b.id] = { timecamp_text: line.text, timecamp_class: line.cls };
  }
  json(res, 200, { blocks, clear: shell.clear } satisfies StateReply, REPLY);
}

async function click(id: string, target: Target, req: IncomingMessage, res: ServerResponse, env: NodeJS.ProcessEnv): Promise<void> {
  let body: ActFields & { act?: unknown; block?: unknown; blocks?: unknown; capture?: unknown; remember?: unknown };
  try {
    body = JSON.parse(await readBody(req, MAX_BODY)) as typeof body;
  } catch (err) {
    return json(res, 400, { error: `The click could not be read: ${(err as Error).message}` }, REPLY);
  }
  if (typeof body !== "object" || body === null || typeof body.act !== "string" || !ACT.test(body.act)) {
    return json(res, 400, { error: "The click names no act." }, REPLY);
  }
  if (body.block !== undefined && (typeof body.block !== "string" || !BLOCK.test(body.block))) {
    return json(res, 400, { error: "The click names a block that is not a block id." }, REPLY);
  }
  // A ticked Remember box is only a request: the number and the matter come from the stored block.
  let number: string | null = null;
  if (body.remember !== undefined) {
    const block = typeof body.block === "string" ? await rememberable(body.block, env) : null;
    if (body.remember !== true || (body.act !== "approve" && body.act !== "correct") || block === null) {
      return json(res, 400, { error: "Only an Approve or Correct of a block whose evidence is calls with one number can remember that number." }, REPLY);
    }
    number = block;
  }
  let remember: { number: string; matter: string } | undefined;
  if (isAct(body.act)) {
    // An act is saved to the block the click names, before the session is told of it.
    if (typeof body.block !== "string") return json(res, 400, { error: "This act needs a block." }, REPLY);
    try {
      const saved = applyAct(body.act, body.block, body, { env }, target.write_back !== false);
      if (number !== null) remember = { number, matter: saved.matter };
    } catch (err) {
      if (err instanceof ValidationError) return json(res, 400, { error: err.message }, REPLY);
      return json(res, 500, { error: `The act could not be saved: ${(err as Error).message}` }, REPLY);
    }
  }
  let made: Restructured = { block: body.block ?? null, blocks: [] };
  if (isRestructureAct(body.act)) {
    // A split, merge or undo is saved to the blocks before the session is told of it. It reads no
    // image and calls no model; the session redrafts a split's halves afterwards.
    try {
      made = restructure(body.act, body, env);
    } catch (err) {
      if (err instanceof ValidationError) return json(res, 400, { error: err.message }, REPLY);
      return json(res, 500, { error: `The ${body.act} could not be saved: ${(err as Error).message}` }, REPLY);
    }
  }
  const clicked_at = new Date().toISOString();
  const key = `${CLICK_PREFIX}${clicked_at}:${randomBytes(4).toString("hex")}`;
  const record = { kind: "page_click", link: id, act: body.act, block: made.block, blocks: made.blocks, clicked_at, ...(remember ? { remember } : {}) };
  const saved = timePipelineWriteIf(NAMESPACE, key, JSON.stringify(record), { expect_absent: true }, env);
  if ("stale" in saved) return json(res, 409, { error: "The click could not be saved to tell the session. Click again." }, REPLY);
  json(res, 200, { ok: true, block: made.block, blocks: made.blocks }, REPLY);
}

/** The one call number of the staged block `id` (page.ts soleCallNumber), or null. */
async function rememberable(id: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const snap = current(env);
  const block = (await snap.shell).blocks.find((b) => b.id === id);
  if (!block) return null;
  const evidence = await evidenceOf(snap, block.date, env);
  return soleCallNumber(block, evidence, await liveCallsOf(snap, block.date, evidence, env));
}

const RESTRUCTURE_ACTS = ["split", "merge", "undo"] as const;
type RestructureAct = (typeof RESTRUCTURE_ACTS)[number];
const isRestructureAct = (value: string): value is RestructureAct => (RESTRUCTURE_ACTS as readonly string[]).includes(value);

interface Restructured {
  /** The block the page opens next. */
  block: string | null;
  /** The blocks the click made or restored. */
  blocks: string[];
}

function restructure(act: RestructureAct, body: { block?: unknown; blocks?: unknown; capture?: unknown }, env: NodeJS.ProcessEnv): Restructured {
  const seams = { env };
  if (act === "merge") {
    const made = mergeBlocks(body.blocks, seams);
    return { block: made.merged, blocks: [made.merged] };
  }
  if (typeof body.block !== "string") throw new ValidationError(`A ${act} needs a block.`);
  if (act === "split") {
    const made = splitBlock(body.block, body.capture, seams);
    return { block: made.halves[0], blocks: made.halves };
  }
  const undone = undoRestructure(body.block, seams);
  return { block: undone.restored[0], blocks: undone.restored };
}

function clearClicks(env: NodeJS.ProcessEnv): void {
  for (const item of timePipelineList(NAMESPACE, CLICK_PREFIX, env).items) timePipelineDelete(NAMESPACE, item.key, env, item.sha256);
}

/** What the session needs to write an approved or corrected block to TimeCamp, so it reads no day:
 * the block's saved matter and description, the TimeCamp entry ids it cites, and whether its
 * bill_basis holds staff_inferred. Nothing when the block is gone. */
interface SavedBlock {
  matter: string;
  description: string;
  entry_ids: string[];
  staff_inferred: boolean;
}

function savedBlock(id: string, env: NodeJS.ProcessEnv): SavedBlock | Record<string, never> {
  const { value } = timePipelineGet(NAMESPACE, blockKey(id), env);
  if (value === null) return {};
  const block = parseBlock(value);
  return {
    matter: block.matter,
    description: block.description,
    entry_ids: citedEntryIds(block, { env }),
    staff_inferred: block.bill_basis.includes("staff_inferred"),
  };
}

/** The block's saved facts, or `block_facts_error` when reading them failed. The click is already
 * consumed by then, so a failure here never loses it: the click returns without the facts. */
function savedBlockOrError(id: string, env: NodeJS.ProcessEnv): Partial<SavedBlock> | { block_facts_error: string } {
  try {
    return savedBlock(id, env);
  } catch (err) {
    return { block_facts_error: err instanceof Error ? err.message : String(err) };
  }
}

export type WaitClickResult =
  | ({ status: "clicked"; act: string; block: string | null; blocks: string[]; clicked_at: string; remember?: { number: string; matter: string }; block_facts_error?: string } & Partial<SavedBlock>)
  | { status: "pending"; waited_ms: number };

/** Returns the oldest unread click and consumes it, or `pending` when the budget runs out. The
 * session calls it again until a click arrives. The poll is a timer, never a blocking sleep: the
 * page listener on this event loop keeps answering while a wait is in flight. */
export async function waitClick(env: NodeJS.ProcessEnv = process.env): Promise<WaitClickResult> {
  const budget = pythonTimeoutMs(env, WAIT_TIMEOUT_MS, "COCLERK_TIME_REVIEW_WAIT_MS");
  const outcome = await waitFor<WaitClickResult>(
    () => {
      const [oldest] = timePipelineList(NAMESPACE, CLICK_PREFIX, env).items;
      if (!oldest) return undefined;
      try {
        timePipelineDelete(NAMESPACE, oldest.key, env, oldest.sha256);
      } catch (err) {
        // Another waiting session took this click first: look again.
        if (err instanceof DataServerError && err.code === "stale_write") return undefined;
        throw err;
      }
      const record = JSON.parse(oldest.value) as { act: string; block: string | null; blocks?: string[]; clicked_at: string; remember?: { number: string; matter: string } };
      const clicked = { status: "clicked" as const, act: record.act, block: record.block, blocks: record.blocks ?? [], clicked_at: record.clicked_at };
      const saved = (record.act === "approve" || record.act === "correct") && record.block !== null ? savedBlockOrError(record.block, env) : {};
      return { ...clicked, ...saved, ...(record.remember ? { remember: record.remember } : {}) };
    },
    { budgetMs: budget, pollMs: POLL_MS },
  );
  return "value" in outcome ? outcome.value : { status: "pending", waited_ms: outcome.waited_ms };
}
