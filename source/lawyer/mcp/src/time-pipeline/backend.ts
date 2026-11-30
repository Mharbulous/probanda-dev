// Time-pipeline key-value backend (Step 0 — port off the retired cowork-db Go
// binary, decided 2026-08-26: planning/1. Design/2026-08-26_time-pipeline-store-design.md).
//
// Serves the `time_pipeline__*` tool surface (billing's `timekeeping` server) from a local
// SQLite database, reached through the host Python `sqlite3` module (the same
// ratified exception the practice and matter-data backends use: shelling out to
// host Python keeps the Node >=20 pin and adds no node:sqlite dependency or
// build step). The three former cowork-db namespaces (`timeline`, `timesort`,
// `tedraft`) are not relational -- they are JSON blobs under string keys, so
// the schema stays a single generic table rather than a relational rewrite:
//
//   CREATE TABLE kv_store (
//     namespace  TEXT NOT NULL,
//     key        TEXT NOT NULL,
//     value      TEXT NOT NULL,   -- JSON, stored verbatim
//     updated_at TEXT NOT NULL,
//     PRIMARY KEY (namespace, key)
//   );
//
// This backend holds no knowledge of what a namespace or key means -- that
// stays inside the /time-pipeline-data skill and its consumers
// (build-timeline, time-sorting, time-entry-drafting), matching the
// matter_data__query/execute connection-discipline pattern.

import { createHash } from "node:crypto";
import { join } from "node:path";

import { deviceIdentity } from "../device-identity.js";
import { DataServerError, ValidationError } from "../errors.js";
import { type BulkApplyExpect, isKvRead, type KvCallOptions, type KvCheck, type KvOp, type KvRequest, type KvWrite, runKv, runKvAsync } from "../kv/backend.js";
import { resolveCaseDataRoot } from "../practice/matter-data-root.js";
import { EXECUTE_TIMEOUT_MS, pythonTimeoutMs, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS } from "../python-timeout.js";

// COCLERK_TIME_PIPELINE_DB_PATH is a full-path test override, mirroring
// COCLERK_DB_PATH for practice.db; otherwise the file sits alongside
// practice.db under the same case_data_root\_practice\ folder.
export function resolveTimePipelineDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COCLERK_TIME_PIPELINE_DB_PATH) return env.COCLERK_TIME_PIPELINE_DB_PATH;
  const root = resolveCaseDataRoot(env);
  return join(root, "_practice", env.COCLERK_TIME_PIPELINE_DB_NAME || "time_pipeline.db");
}

type TimePipelineOp = KvOp;

export interface BulkApplyCounts {
  lines: number;
  sets: number;
  deletes: number;
  merges: number;
  deleted_by_prefix: number;
  added: number;
  replaced: number;
  removed: number;
  file_sha256: string;
  applied: boolean;
}

/** Issue #693. bulk_apply is the ~58k-row Chrometa import in one transaction: killing a slow but
 * healthy import is worse than letting it finish, so it takes the migrate budget. */
export function timePipelineTimeoutMs(op: TimePipelineOp, env: NodeJS.ProcessEnv = process.env): number {
  const defaultMs = isKvRead(op) ? READ_TIMEOUT_MS : op === "bulk_apply" ? WRITE_TIMEOUT_MS : EXECUTE_TIMEOUT_MS;
  return pythonTimeoutMs(env, defaultMs, "COCLERK_TIME_PIPELINE_PYTHON_TIMEOUT_MS");
}

// The helper writes in DELETE journal mode, one transaction per call (a whole bulk_apply file
// included): a kill before COMMIT is rolled back when the database next opens, and a kill after
// it leaves the write in place.
const KILLED_WRITE_ADVICE =
  "The write may already have committed: verify it by reading it back before retrying (/time-pipeline-data Conventions).";

function helperCall(request: KvRequest, env: NodeJS.ProcessEnv): [KvRequest, KvCallOptions] {
  const device_id = request.device_id ?? deviceIdentity(env).device_id ?? undefined;
  return [{ ...request, device_id }, {
    label: "time-pipeline sqlite helper",
    env,
    timeoutMs: timePipelineTimeoutMs(request.op, env),
    timeoutAdvice: isKvRead(request.op) ? undefined : KILLED_WRITE_ADVICE,
  }];
}

function runHelper(request: KvRequest, env: NodeJS.ProcessEnv): Record<string, unknown> {
  return runKv(...helperCall(request, env));
}

/** The SHA-256 of a stored value's UTF-8 text: what a read returns and a conditional save names. */
export function valueSha256(value: string): string {
  return createHash("sha256").update(value, "utf-8").digest("hex");
}

/** Review-date records (review-date.ts) live under this prefix in namespace `item`. Only the
 * review_date__* tools write them, so a claim cannot be bypassed through the generic tools. */
export const REVIEW_DATE_NAMESPACE = "item";
export const REVIEW_DATE_PREFIX = "review_date:";
/** Day-evidence and block records (time-review/) live under these prefixes in namespace `item`.
 * Only the time_review__* tools write them, so a reviewer cannot save a block with its own flags. */
export const TIME_REVIEW_PREFIXES = ["day_evidence:", "block:", "day_recheck:"] as const;
/** Namespaces where a save must name what it read: two runs share these records. */
const CONDITIONAL_NAMESPACES = new Set(["bill", "item"]);

/** Keys only a dedicated tool family writes: a generic tool touching one is refused with `protected_key`. */
function denyPrefixes(namespace: string): string[] {
  return namespace === REVIEW_DATE_NAMESPACE ? [REVIEW_DATE_PREFIX, ...TIME_REVIEW_PREFIXES] : [];
}

function protectedKeyError(tool: string, keys: string[]): DataServerError {
  const dayOrBlock = keys.some((key) => TIME_REVIEW_PREFIXES.some((prefix) => key.startsWith(prefix)));
  const what = dayOrBlock ? "a day-evidence or block record, which only the time_review__* tools write" : "a review-date record, which only the review_date__* tools change or export";
  return new DataServerError(
    `${tool}: ${keys.join(", ")} ${keys.length === 1 ? "is" : "are"} ${what}; nothing was written`,
    "protected_key"
  );
}

function refuseDenied(tool: string, reply: Record<string, unknown>): void {
  if (Array.isArray(reply.denied)) throw protectedKeyError(tool, reply.denied as string[]);
}

export function timePipelineGet(
  namespace: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env
): { value: string | null; sha256: string | null } {
  const db_path = resolveTimePipelineDbPath(env);
  const { value } = runHelper({ op: "get", db_path, namespace, key }, env) as { value: string | null };
  return { value, sha256: value === null ? null : valueSha256(value) };
}

/** timePipelineGet's value without holding the event loop, for a read a page listener makes. */
export async function timePipelineGetAsync(namespace: string, key: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const db_path = resolveTimePipelineDbPath(env);
  const { value } = (await runKvAsync(...helperCall({ op: "get", db_path, namespace, key }, env))) as { value: string | null };
  return value;
}

/** timePipelineList's keys and values without holding the event loop, for a read a page listener makes. */
export async function timePipelineListAsync(namespace: string, prefix: string, env: NodeJS.ProcessEnv = process.env): Promise<{ key: string; value: string }[]> {
  const db_path = resolveTimePipelineDbPath(env);
  const { items } = (await runKvAsync(...helperCall({ op: "list", db_path, namespace, prefix }, env))) as { items: { key: string; value: string }[] };
  return items;
}

/** What a save names it read: the stored value's hash, or that the key was absent. */
export interface SaveExpectation {
  expect_sha256?: string;
  expect_absent?: boolean;
}

/** A write that lands only if the stored value is still the one the caller read; else `stale: true`
 * and nothing is written. The compare and the write are one transaction (kv/backend.ts set_if). */
export function timePipelineWriteIf(
  namespace: string,
  key: string,
  value: string,
  expectation: SaveExpectation,
  env: NodeJS.ProcessEnv = process.env
): { ok: true; sha256: string } | { stale: true } {
  const db_path = resolveTimePipelineDbPath(env);
  return runHelper({ op: "set_if", db_path, namespace, key, value, ...expectation }, env) as
    { ok: true; sha256: string } | { stale: true };
}

export function timePipelineSet(
  namespace: string,
  key: string,
  value: string,
  expectation: SaveExpectation = {},
  env: NodeJS.ProcessEnv = process.env
): { ok: true; sha256: string } {
  if (denyPrefixes(namespace).some((prefix) => key.startsWith(prefix))) throw protectedKeyError("time_pipeline__set", [key]);
  const { expect_sha256, expect_absent } = expectation;
  if (expect_sha256 !== undefined && expect_absent !== undefined) {
    throw new ValidationError("time_pipeline__set takes expect_sha256 or expect_absent, not both");
  }
  if (expect_absent === false) throw new ValidationError("time_pipeline__set: expect_absent can only be true");
  if (expect_sha256 === undefined && expect_absent === undefined) {
    if (CONDITIONAL_NAMESPACES.has(namespace)) {
      throw new DataServerError(
        `time_pipeline__set: a save in namespace ${namespace} must name what it read: expect_sha256 from the read, or expect_absent true for a new key; nothing was written`,
        "expectation_required"
      );
    }
    const db_path = resolveTimePipelineDbPath(env);
    runHelper({ op: "set", db_path, namespace, key, value }, env);
    return { ok: true, sha256: valueSha256(value) };
  }
  const reply = timePipelineWriteIf(namespace, key, value, { expect_sha256, expect_absent }, env);
  if ("stale" in reply) {
    throw new DataServerError(
      `time_pipeline__set: ${namespace}/${key} changed since it was read; nothing was written. Read it again with time_pipeline__get, make the same change to what it returns, and save with the new sha256`,
      "stale_write"
    );
  }
  return reply;
}

export function timePipelineList(
  namespace: string,
  prefix: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): { items: { key: string; value: string; sha256: string }[] } {
  const db_path = resolveTimePipelineDbPath(env);
  const { items } = runHelper({ op: "list", db_path, namespace, prefix: prefix ?? "" }, env) as {
    items: { key: string; value: string }[];
  };
  return { items: items.map((item) => ({ ...item, sha256: valueSha256(item.value) })) };
}

/** Delete one key. In namespaces `bill` and `item` it must name what it read (`expect_sha256`, the
 * hash a read returned): a delete naming nothing is refused with `expectation_required`, a changed
 * value with `stale_write`, a key the dedicated tool families own with `protected_key` (checked first). */
export function timePipelineDelete(
  namespace: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env,
  expect_sha256?: string
): { ok: true; deleted: boolean } {
  const tool = "time_pipeline__delete";
  if (denyPrefixes(namespace).some((prefix) => key.startsWith(prefix))) throw protectedKeyError(tool, [key]);
  if (expect_sha256 === undefined && CONDITIONAL_NAMESPACES.has(namespace)) {
    throw new DataServerError(
      `${tool}: a delete in namespace ${namespace} must name what it read: expect_sha256 from the read; nothing was deleted`,
      "expectation_required"
    );
  }
  const db_path = resolveTimePipelineDbPath(env);
  if (expect_sha256 === undefined) {
    const reply = runHelper({ op: "delete", db_path, namespace, key, deny_prefixes: denyPrefixes(namespace) }, env);
    refuseDenied(tool, reply);
    return reply as { ok: true; deleted: boolean };
  }
  const reply = runHelper({ op: "delete_if", db_path, namespace, key, expect_sha256, deny_prefixes: denyPrefixes(namespace) }, env);
  refuseDenied(tool, reply);
  if ("stale" in reply) {
    throw new DataServerError(
      `${tool}: ${namespace}/${key} changed since it was read, or is absent; nothing was deleted. Read it again with time_pipeline__get and delete with the new sha256`,
      "stale_write"
    );
  }
  return reply as { ok: true; deleted: boolean };
}

/** Writes across keys in one transaction, landing only if every check still holds. For the tool
 * families that own a record kind (time_review__*), which no generic tool may write. `stale` when a
 * check failed; nothing was written then. */
export function timePipelineApplyIf(
  checks: KvCheck[],
  writes: KvWrite[],
  env: NodeJS.ProcessEnv = process.env
): { ok: true } | { stale: true } {
  const db_path = resolveTimePipelineDbPath(env);
  const reply = runHelper({ op: "apply_if", db_path, checks, writes }, env);
  return "stale" in reply ? { stale: true } : { ok: true };
}

// Bulk writes arrive as a host-local JSONL file rather than as tool arguments:
// the Chrometa historical import is ~58k rows / ~25 MB, which fits neither an
// argument payload nor an agent loop of one `set` call per row. The helper
// reads the file itself and applies every line in a single transaction.
// `preview` rolls that transaction back and reports what it would do; `expect`
// carries those numbers back and commits only if they still hold. The approval
// gate is a hook that cannot see this machine in Cowork, so these are its only facts.
export function timePipelineBulkApply(
  namespace: string,
  path: string,
  mode: { preview?: boolean; expect?: BulkApplyExpect },
  env: NodeJS.ProcessEnv = process.env
): BulkApplyCounts {
  if ((mode.preview === true) === (mode.expect !== undefined)) {
    throw new ValidationError("time_pipeline__bulk_apply takes preview or expect, not both and not neither");
  }
  const db_path = resolveTimePipelineDbPath(env);
  const reply = runHelper({ op: "bulk_apply", db_path, namespace, path, expect: mode.expect, deny_prefixes: denyPrefixes(namespace) }, env);
  refuseDenied("time_pipeline__bulk_apply", reply);
  return reply as unknown as BulkApplyCounts;
}

// The read twin of bulk_apply: a whole prefix (a source's full history can run
// to megabytes) goes to a host-local JSONL file of bulk_apply `set` lines, so
// a consumer builds from the stored rows without them passing through tool
// output. Generic KV: no knowledge of what any key means.
export function timePipelineExport(
  namespace: string,
  prefix: string | undefined,
  path: string,
  env: NodeJS.ProcessEnv = process.env
): { items: number; path: string } {
  const db_path = resolveTimePipelineDbPath(env);
  const reply = runHelper({ op: "export", db_path, namespace, prefix: prefix ?? "", path, deny_prefixes: denyPrefixes(namespace) }, env);
  refuseDenied("time_pipeline__export", reply);
  return reply as { items: number; path: string };
}
