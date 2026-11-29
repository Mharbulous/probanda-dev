// drafting_data__assign_job: a /draft session assigns a job (a tickets row) to itself in one call,
// the guarded assigning write followed by its confirm-read, as the /drafting-data gatekeeper
// documents them in jobs.md §4 and §2. A take-over names the holder it saw on the job's card and
// writes only while that holder is still on the row. The outcome is read off the confirm-read
// exactly as a session reads the hand-run SELECT: its own token is assigned, another token is a
// lost race (a changed holder on a take-over), no token means the guards matched nothing. A session
// that created any job (tickets.created_by, schema v72) is assigned only a job it created. A job is
// not assigned before its bring-forward date (tickets.bf_on, schema v74), a start date the
// practitioner alone sets, changes and clears; a take-over, which matches only a wip job, does not
// read it. A take-over names the last activity it saw on the card too, and writes only while the row still
// shows it, so a job that moved since the check is never taken. Without a take-over, a wip job whose lock has lapsed (job-activity.ts lapsedClause, ADR 0015)
// is assigned as a released one is, and the same transaction records the lapse in the job's history.
// Every claim raises the job's claim number (job-activity.ts claimSql) in the same transaction, and the
// call returns it: each holder-guarded write on the job then needs it (heldBy), so work begun under an
// earlier claim, even this session's own before a lapse, writes nothing.
// A reopen (reopen: true, jobs-closeout.md §10e) claims a completed job the same way, on the
// practitioner's yes, which the practitioner-words hook checks: the job goes back to wip under this
// session with its plan and done steps kept, its completion cleared, and the completion it lifts
// recorded in its history first (job-activity.ts recordReopenSql).
// One write, one read, never a retry. The job tables carry no revision triggers, so the revision does
// not move.

import { NotFoundError, ValidationError } from "../../errors.js";
import { submissionDataQuery, submissionDataWriteAll } from "../backend.js";
import { LAPSE_AFTER_MINUTES, claimSql, lapsedClause, lastActivitySql, nextClaimSql, recordLapseSql, recordReopenSql, touchStatements } from "./job-activity.js";
import { hasTable } from "../schema-capabilities.js";
import { deviceIdentity } from "../../device-identity.js";
import { bfOnHeld, createdByHeld, deletedAtHeld, liveTicketClause } from "./query.js";
import { nowMinuteSql, todaySql } from "./timings.js";

const TOOL = "drafting_data__assign_job";

export interface AssignJobArgs {
  db_path: string;
  ticket_id: number;
  /** This session's identity from open_session/bootstrap. Never minted here. */
  session_token: string;
  /** On the practitioner's yes to the take-over form or their instruction to take the job over. Never needed for a lapsed lock. */
  takeover?: boolean;
  /** The `holder:` tag off the job's card (the last 8 characters of its locked_by). Required with takeover. */
  expected_holder?: string;
  /** The `last activity:` minute off the same card. Required with takeover. */
  expected_last_activity?: string;
  /** Reopen a completed job, only on the practitioner's yes to reopening it (jobs-closeout.md §10e). Not with takeover. */
  reopen?: boolean;
}

export interface AssignJobResult {
  ticket_id: number;
  outcome: "assigned" | "lost_race" | "holder_changed" | "not_created_here" | "before_bf" | "no_match";
  /** Rows the UPDATE changed: 1 when this call assigned the job, 0 otherwise. */
  changes: number;
  /** The confirm-read, as the hand-run SELECT returned it. */
  locked_by: string | null;
  locked_at: string | null;
  status: string;
  rejected_at: string | null;
  /** The job's bring-forward date, a start date; null when none is set or the database is below v74. */
  bf_on: string | null;
  /** On assigned: the job's claim number, which every holder-guarded write on it takes; null when the job carries none (below v80, or held since before claims were numbered). */
  claim_no: number | null;
  note: string;
  warning?: string;
}

interface ConfirmRow {
  locked_by: string | null;
  locked_at: string | null;
  status: string;
  rejected_at: string | null;
  /** Read only on a database at schema v54 or later. */
  deleted_at?: string | null;
  /** Read only on a database at schema v72 or later. */
  created_by?: string | null;
  /** Read only on a database at schema v74 or later. */
  bf_on?: string | null;
  /** Whether bf_on is later than the local date, by the same SQLite clock as the guard. */
  before_bf?: number;
  /** Whether the job's lock has lapsed, by the same SQLite clock as the guard. */
  lapsed: number;
  last_activity: string | null;
  claim_no?: number | null;
}

/** drafting_data__assign_job. Every refusal writes nothing. */
export async function submissionDataAssignJob(args: AssignJobArgs, env: NodeJS.ProcessEnv = process.env): Promise<AssignJobResult> {
  if (!Number.isInteger(args.ticket_id) || args.ticket_id <= 0) throw new ValidationError(`${TOOL}.ticket_id must be a positive integer`, "invalid_ticket_id");
  if (typeof args.session_token !== "string" || args.session_token.trim() === "") {
    throw new ValidationError(`${TOOL}.session_token must be the session_token open_session or bootstrap returned`, "invalid_session_token");
  }
  if (args.takeover === true && (typeof args.expected_holder !== "string" || args.expected_holder.trim().length !== 8)) {
    throw new ValidationError(`${TOOL}.expected_holder must be the 8-character holder: tag off the job's card`, "invalid_expected_holder");
  }
  if (args.takeover !== true && args.expected_holder !== undefined) {
    throw new ValidationError(`${TOOL}.expected_holder is passed only with takeover: true`, "invalid_expected_holder");
  }
  if (args.takeover === true ? typeof args.expected_last_activity !== "string" || args.expected_last_activity.trim() === "" : args.expected_last_activity !== undefined) {
    throw new ValidationError(`${TOOL}.expected_last_activity is the last activity: minute off the job's card, passed with takeover: true and only then`, "invalid_expected_last_activity");
  }
  if (args.reopen === true && args.takeover === true) throw new ValidationError(`${TOOL}.reopen and takeover are never passed together`, "invalid_reopen");
  const takeover = args.takeover === true;
  const reopen = args.reopen === true;
  // A deleted job (jobs-closeout.md §10a) is never assigned, by take-over or otherwise.
  const live = liveTicketClause(args.db_path);
  // A session that created any job is assigned only a job it created (jobs-run.md §4).
  const creatorHeld = createdByHeld(args.db_path);
  const creator = creatorHeld ? " AND (created_by = ? OR NOT EXISTS (SELECT 1 FROM tickets c WHERE c.created_by = ?))" : "";
  // A job is not assigned before its bring-forward date (jobs-run.md §4). A take-over holds a wip job, which the date does not move.
  const bfHeld = bfOnHeld(args.db_path);
  // True of a job with no bring-forward date, or one whose date is the local date or earlier.
  const arrived = `(bf_on IS NULL OR bf_on <= ${todaySql()})`;
  const notBefore = bfHeld && !takeover && !reopen ? ` AND ${arrived}` : "";
  // A lapsed lock reads as released (ADR 0015).
  const lapsed = lapsedClause(args.db_path);
  // A take-over lands only while the card it was decided on is still current.
  const last = lastActivitySql(args.db_path);
  const guard = (reopen ? `status = 'completed' AND rejected_at IS NULL${live}` : takeover ? `status IN ('queued', 'wip') AND rejected_at IS NULL${live} AND substr(locked_by, -8) = ? AND ${last} = ?` : `(status = 'queued' AND locked_by IS NULL OR ${lapsed}) AND rejected_at IS NULL${live}${notBefore}`) + creator;
  const guardParams = [...(takeover ? [(args.expected_holder as string).trim(), (args.expected_last_activity as string).trim()] : []), ...(creatorHeld ? [args.session_token, args.session_token] : [])];
  const kv = hasTable(args.db_path, "kv_store");
  const record = kv && (reopen || !takeover) ? [{ sql: reopen ? recordReopenSql(guard) : recordLapseSql(`id = ? AND status = 'wip' AND ${guard}`), params: [args.ticket_id, ...guardParams] }] : [];
  const claim = kv ? [{ sql: nextClaimSql(guard), params: [args.ticket_id, ...guardParams] }] : [];
  const written = await submissionDataWriteAll(
    args.db_path,
    [
      ...record,
      ...claim,
      { sql: `UPDATE tickets SET status = 'wip',${reopen ? " completed_at = NULL," : ""} locked_by = ?, locked_at = ${nowMinuteSql()} WHERE id = ? AND ${guard}`, params: [args.session_token, args.ticket_id, ...guardParams] },
      ...touchStatements(args.db_path, args.ticket_id, { sql: "locked_by = ?", params: [args.session_token] }),
      ...holderDeviceStatements(kv, args.ticket_id, args.session_token, env),
    ],
    env
  );
  const changes = written.ok ? written.results[record.length + claim.length].changes : written.changes;
  const tookLapsed = !reopen && written.ok && record.length === 1 && written.results[0].changes === 1;
  const columns = `locked_by, locked_at, status, rejected_at, ${lapsed} AS lapsed, ${last} AS last_activity${kv ? `, ${claimSql()} AS claim_no` : ""}${deletedAtHeld(args.db_path) ? ", deleted_at" : ""}${creatorHeld ? ", created_by" : ""}${bfHeld ? `, bf_on, NOT ${arrived} AS before_bf` : ""}`;
  const [read] = submissionDataQuery(args.db_path, `SELECT ${columns} FROM tickets WHERE id = ?`, [args.ticket_id]).rows as unknown as ConfirmRow[];
  if (read === undefined) throw new NotFoundError(`${TOOL}: no job ${args.ticket_id} in ${args.db_path}`, "not_found");
  const id = args.ticket_id;
  let outcome: AssignJobResult["outcome"];
  let note: string;
  // The date guard refused it, whatever the creator guard would have said.
  const beforeBf = !takeover && !reopen && read.before_bf === 1;
  // The creator guard alone refused it: every other guard would have matched the row.
  const otherwiseEligible = read.rejected_at === null && !read.deleted_at && !beforeBf
    && (reopen ? read.status === "completed" : takeover ? (read.status === "queued" || read.status === "wip") && read.locked_by !== null && read.locked_by.slice(-8) === (args.expected_holder as string).trim() && read.last_activity === (args.expected_last_activity as string).trim() : (read.status === "queued" && read.locked_by === null) || read.lapsed === 1);
  if (read.locked_by === args.session_token) {
    outcome = "assigned";
    note =
      changes !== 1
        ? `Job ${id} already carried this session's token; nothing was written.`
        : reopen
          ? `Job ${id} is reopened and assigned to this session, with its plan and done steps kept; the completion it lifts is recorded in its history.`
          : tookLapsed
          ? `Job ${id} is assigned to this session. Its lock had lapsed (no activity for ${LAPSE_AFTER_MINUTES} minutes), so it was taken as a released job, with its plan and done steps kept; the lapse is recorded in its history.`
          : `Job ${id} is assigned to this session.`;
  } else if (changes === 0 && creatorHeld && otherwiseEligible && read.created_by !== args.session_token && createdAny(args.db_path, args.session_token)) {
    outcome = "not_created_here";
    note = `Job ${id} was not assigned: this session created jobs, and may be assigned only one of those. Nothing was written; never re-run to win.`;
  } else if (read.locked_by !== null && takeover) {
    outcome = "holder_changed";
    const what = read.locked_by.slice(-8) === (args.expected_holder as string).trim() ? `its last activity moved since the card was read (now ${read.last_activity ?? "(unknown time)"})` : `its holder changed since the card was read (locked at ${read.locked_at ?? "(unknown time)"})`;
    note = `Job ${id} was not assigned: ${what}, so nothing was written. Re-render, show the take-over form again, and never re-run to win.`;
  } else if (read.locked_by !== null && read.lapsed !== 1) {
    outcome = "lost_race";
    note = `Job ${id} was not assigned: another session holds it. Re-render and say so; never re-run to win.`;
  } else if (read.deleted_at) {
    outcome = "no_match";
    note = `Job ${id} was not assigned: it is deleted (deleted_at=${read.deleted_at}), so the guards matched nothing. Re-render; never re-run to win.`;
  } else if (beforeBf && (read.status === "queued" || read.lapsed === 1) && read.rejected_at === null) {
    outcome = "before_bf";
    note = `Job ${id} was not assigned: it is held until its bring-forward date (bf_on=${read.bf_on}), so nothing was written. Say so in one line. Only the practitioner changes or clears that date; never propose it, and never re-run to win.`;
  } else {
    outcome = "no_match";
    note = `Job ${id} was not assigned: its row is status=${read.status}, rejected_at=${read.rejected_at ?? "NULL"}, so the guards matched nothing. Re-render; never re-run to win.`;
  }
  return {
    ticket_id: id,
    outcome,
    changes,
    locked_by: read.locked_by,
    locked_at: read.locked_at,
    status: read.status,
    rejected_at: read.rejected_at,
    bf_on: read.bf_on ?? null,
    claim_no: outcome === "assigned" ? (read.claim_no ?? null) : null,
    note,
    ...(written.warning ? { warning: written.warning } : {}),
  };
}

/** Whether any job records this session as its creator (tickets.created_by, schema v72). */
function createdAny(dbPath: string, sessionToken: string): boolean {
  return submissionDataQuery(dbPath, "SELECT 1 FROM tickets WHERE created_by = ? LIMIT 1", [sessionToken]).rows.length > 0;
}

/** The statement that records which computer the job is held from (#327): the kv_store row
 * `holder_device` / `tickets:<id>`, this computer's device_name as a JSON string, written only while
 * the caller's token holds the job, so it lands exactly when the assigning write does. With no device
 * name known here, an earlier holder's row is removed instead, so the board never names the wrong
 * computer. None on a database below v80. */
function holderDeviceStatements(kv: boolean, ticketId: number, token: string, env: NodeJS.ProcessEnv): { sql: string; params: unknown[] }[] {
  if (!kv) return [];
  const name = deviceIdentity(env).device_name;
  const held = "EXISTS (SELECT 1 FROM tickets WHERE id = ? AND locked_by = ? AND status = 'wip')";
  return [
    name === null
      ? { sql: `DELETE FROM kv_store WHERE namespace = 'holder_device' AND key = 'tickets:' || ? AND ${held}`, params: [ticketId, ticketId, token] }
      : {
          sql:
            "INSERT INTO kv_store (namespace, key, value, updated_at) " +
            `SELECT 'holder_device', 'tickets:' || id, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM tickets WHERE id = ? AND locked_by = ? AND status = 'wip' ` +
            "ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          params: [JSON.stringify(name), ticketId, token],
        },
  ];
}
