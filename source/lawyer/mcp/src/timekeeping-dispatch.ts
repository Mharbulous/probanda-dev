// Dispatch for the billing plugin's `timekeeping` server (src/timekeeping-index.ts): the
// time_pipeline__* store tools, the review_date__* records (issue 284) and the time_review__* day
// records (build plan slice 5), and nothing else.
// Kept apart from dispatch.ts so the `timekeeping` bundle holds only the modules these tools use.
import type { BulkApplyExpect } from "./kv/backend.js";
import { buildTimekeepingToolDefinitions } from "./schema-gen.js";
import { defineTool, dispatchFrom, jsonText, type ToolReply } from "./tool-list.js";
import {
  timePipelineBulkApply,
  timePipelineDelete,
  timePipelineExport,
  timePipelineGet,
  timePipelineList,
  timePipelineSet,
} from "./time-pipeline/backend.js";
import {
  reviewDateClaim,
  reviewDateRejudge,
  reviewDateExport,
  reviewDateImportFile,
  reviewDateJudge,
  reviewDateRelease,
  reviewDateRenew,
  reviewDateStatus,
} from "./time-pipeline/review-date.js";
import { timeReviewCompareDay } from "./time-review/fingerprint.js";
import { timeReviewExportBlocks } from "./time-review/export.js";
import { timeReviewRecheckDay } from "./time-review/recheck.js";
import { markIssued, redraftBlock } from "./time-review/restructure.js";
import { serveReviewPage, waitClick } from "./time-review/server.js";
import { timeReviewReadDay, timeReviewRecordTimecamp, timeReviewSaveEvidence, timeReviewStageDay } from "./time-review/tools.js";

type DateToken = { date: string; token: string };

// Dispatch never passes the review-date seams: the clock is the real one and env is process.env.
const tools = [
  defineTool<{ namespace: string; key: string }>("time_pipeline__get", (args) => timePipelineGet(args.namespace, args.key)),
  defineTool<{ namespace: string; key: string; value: string; expect_sha256?: string; expect_absent?: boolean }>(
    "time_pipeline__set",
    (args) => timePipelineSet(args.namespace, args.key, args.value, { expect_sha256: args.expect_sha256, expect_absent: args.expect_absent })
  ),
  defineTool<{ namespace: string; prefix?: string; keys_only?: boolean }>("time_pipeline__list", (args) => {
    const listed = timePipelineList(args.namespace, args.prefix);
    return args.keys_only ? { keys: listed.items.map((item) => item.key) } : listed;
  }),
  defineTool<{ namespace: string; key: string; expect_sha256?: string }>("time_pipeline__delete", (args) =>
    timePipelineDelete(args.namespace, args.key, process.env, args.expect_sha256)
  ),
  defineTool<{ namespace: string; path: string; preview?: boolean; expect?: BulkApplyExpect }>("time_pipeline__bulk_apply", (args) =>
    timePipelineBulkApply(args.namespace, args.path, args)
  ),
  defineTool<{ namespace: string; prefix?: string; path: string }>("time_pipeline__export", (args) =>
    timePipelineExport(args.namespace, args.prefix, args.path)
  ),

  defineTool<{ date: string; holder: string }>("review_date__claim", (args) => reviewDateClaim(args.date, args.holder)),
  defineTool<{ date: string; holder: string }>("review_date__rejudge", (args) => reviewDateRejudge(args.date, args.holder)),
  defineTool<DateToken>("review_date__renew", (args) => reviewDateRenew(args.date, args.token)),
  defineTool<DateToken>("review_date__judge", (args) => reviewDateJudge(args.date, args.token)),
  defineTool<DateToken>("review_date__release", (args) => reviewDateRelease(args.date, args.token)),
  defineTool<{ dates: string[] }>("review_date__status", (args) => reviewDateStatus(args.dates)),
  defineTool<{ from: string; to: string; out_path: string }>("review_date__export", (args) =>
    reviewDateExport(args.from, args.to, args.out_path)
  ),
  defineTool<{ path: string; judged_by: string; dry_run: boolean }>("review_date__import_file", (args) =>
    reviewDateImportFile(args.path, args.judged_by, args.dry_run)
  ),

  defineTool<{ date: string; sources?: unknown[]; rows?: unknown[] }>("time_review__save_evidence", (args) =>
    timeReviewSaveEvidence(args.date, args.sources, args.rows)
  ),
  defineTool<{ date: string; token: string; blocks: unknown[]; chunk?: number }>("time_review__stage_day", (args) =>
    timeReviewStageDay(args.date, args.token, args.blocks, {}, args.chunk)
  ),
  defineTool<{ date?: string; format?: string; screens_dir?: string; block?: string; chunk?: number }>("time_review__read_day", (args) =>
    timeReviewReadDay(args.date, {}, args.format, args.screens_dir, args.block, args.chunk)
  ),
  defineTool<{ screens_dir?: string; write_back?: boolean }>("time_review__serve_page", (args) => serveReviewPage(args.screens_dir, undefined, args.write_back)),
  defineTool<Record<string, never>>("time_review__wait_click", () => waitClick()),
  defineTool<{ block: string; status: string; message?: string; entry?: unknown }>("time_review__record_timecamp", (args) =>
    timeReviewRecordTimecamp(args.block, args.status, args.message, {}, args.entry)
  ),
  defineTool<{ date: string; entries?: unknown[]; entries_file?: string }>("time_review__compare_day", (args) =>
    timeReviewCompareDay(args.date, args.entries, {}, args.entries_file)
  ),
  defineTool<{ date: string; blocks: unknown[]; chunk?: number }>("time_review__recheck_day", (args) => timeReviewRecheckDay(args.date, args.blocks, {}, args.chunk)),
  defineTool<{ block: string; matter: string; description: string }>("time_review__redraft", (args) => {
    const saved = redraftBlock(args.block, args.matter, args.description);
    return { block: saved.id, state: saved.state, flags: saved.flags, redraft: saved.redraft };
  }),
  defineTool<{ from: string; to: string; out_path: string }>("time_review__export_blocks", (args) =>
    timeReviewExportBlocks(args.from, args.to, args.out_path)
  ),
  defineTool<{ blocks: string[]; invoice: string }>("time_review__mark_issued", (args) => markIssued(args.blocks, args.invoice)),
];

/** A tool's reply text. time_review__read_day in lines form goes out as one line of JSON holding
 * everything but the lines, then each line of the day as it is, one to a line: JSON would quote and
 * escape every line, and indent it. A line holding a line break, or starting with a double quote, is
 * sent JSON-encoded instead, so every reply line is one day line and each decodes back exactly. */
export function replyText(name: string, result: unknown): string {
  const lines = name === "time_review__read_day" ? (result as { evidence?: { lines?: unknown } | null }).evidence?.lines : undefined;
  if (!Array.isArray(lines)) return jsonText(name, result);
  const { evidence, ...rest } = result as { evidence: { lines: string[] } };
  const { lines: _lines, ...head } = evidence;
  return [JSON.stringify({ ...rest, evidence: head }), ...lines.map(replyLine)].join("\n");
}

/** One day line as sent: as it is, or JSON-encoded when it holds \n or \r or starts with `"`. */
function replyLine(line: string): string {
  return /[\n\r]/.test(line) || line.startsWith('"') ? JSON.stringify(line) : line;
}

const server = dispatchFrom(buildTimekeepingToolDefinitions, tools, replyText);

export function dispatchTimekeepingTool(name: string, rawArgs: unknown): Promise<ToolReply> {
  return server.dispatch(undefined, name, rawArgs);
}

export function callTimekeepingTool(name: string, rawArgs: unknown): Promise<unknown> {
  return server.call(undefined, name, rawArgs);
}
