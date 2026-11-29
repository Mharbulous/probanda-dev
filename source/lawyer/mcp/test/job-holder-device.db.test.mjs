// A job held from a computer names that computer on its card (#327): drafting_data__assign_job
// records the device_name of the computer it ran on beside the job's claim, and board_card prints it
// after the holder tag, so a practitioner at the other computer can tell where the job is held.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const base = mkdtempSync(join(tmpdir(), "coclerk-holder-device-"));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
process.env.COCLERK_SUBMISSION_LOCK_ROOT = join(base, "locks");
process.env.COCLERK_CONFIG_PATH = join(base, "probanda.json");
writeFileSync(process.env.COCLERK_CONFIG_PATH, JSON.stringify({ version: 1, device_id: "0123456789abcdef0123456789abcdef", device_name: "OFFICE-PC" }), "utf-8");

const { freshSubmissionDb } = await import("./helpers/template-db.mjs");
const { submissionDataExecute } = await import("../build/submission/backend.js");
const { callTool } = await import("../build/dispatch.js");
const { awaitBackgroundJobs } = await import("../build/submission/render-job.js");

async function matter(t) {
  const root = mkdtempSync(join(base, "L9999 Test Matter "));
  t.after(() => awaitBackgroundJobs());
  const caseDataDir = join(root, "0. CASE DATA");
  mkdirSync(join(root, "0. DRAFT"), { recursive: true });
  mkdirSync(caseDataDir, { recursive: true });
  writeFileSync(join(root, "coclerk.json"), JSON.stringify({ schema_version: 5, matter_root: root, case_data_dir: "0. CASE DATA", evidence_sql_path: "x.sql" }), "utf-8");
  const dbPath = join(caseDataDir, "submission.sqlite");
  await freshSubmissionDb(dbPath);
  await submissionDataExecute(
    dbPath,
    `INSERT INTO proceedings (id, matter_reference, forum) VALUES (1, 'L9999 - Test', 'CAN/BC/Vancouver-International-Arbitration-Centre');
     INSERT INTO filings (id, proceeding_id, kind, round, title) VALUES (1, 1, 'submissions_package', 'opening', 'Opening Submissions Package');
     INSERT INTO tickets (id, proceeding_id, filing_id, title, intent, status, priority, kind, billing_anchor, created) VALUES (1, 1, 1, 'Ready job', 'Do it.', 'queued', 0, 'work', 'L9999', '2026-10-01 08:00');`
  );
  return dbPath;
}

test("a job assigned on a computer shows that computer's name beside its holder on the card", async (t) => {
  const dbPath = await matter(t);
  assert.equal((await callTool({}, "drafting_data__assign_job", { db_path: dbPath, ticket_id: 1, session_token: "sess-aaaa1111" })).outcome, "assigned");
  const { card } = await callTool({}, "drafting_forms__board_card", { db_path: dbPath, filing_id: 1, jobs: [1] });
  assert.match(card, /holder: aaaa1111 on OFFICE-PC/);
});
