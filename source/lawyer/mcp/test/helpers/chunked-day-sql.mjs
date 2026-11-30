// A synthetic store day that saves as more than 400,000 characters, for the day-chunking tests that
// go through the store (time-review-chunks-save.db.test.mjs). Built after volume-day.mjs: the same
// ALL_TERMINAL fetch log, and SyncoPaid captures inserted in batches. Every capture has its own
// window title, so no two merge and each is one line. Three stretches of captures are separated by
// quiet gaps of 2 h and 1 h, so the day is cut at both gaps into three chunks. Every value is invented.

import { ALL_TERMINAL } from "./volume-day.mjs";

export const CHUNKED_DAY_GAPS = [2 * 3600, 3600];

const CAPTURES_PER_STRETCH = 1200;
const EVERY = 3;

export function chunkedDaySql(day) {
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  const sc = [];
  let at = Date.parse(`${day}T14:00:00Z`);
  for (let stretch = 0; stretch < 3; stretch += 1) {
    for (let i = 0; i < CAPTURES_PER_STRETCH; i += 1, at += EVERY * 1000) {
      const title = `Synthetic notice of application draft ${sc.length} - invented-file-${sc.length}.docx - Word`;
      sc.push(`(${q(iso(at))}, ${q(iso(at))}, ${q(iso(at + EVERY * 1000))}, ${q(day)}, 'WINWORD.EXE', ${q(title)}, NULL, '2026-09-30T00:00:00Z')`);
    }
    at += (CHUNKED_DAY_GAPS[stretch] ?? 0) * 1000;
  }
  const inserts = [];
  for (let i = 0; i < sc.length; i += 400) {
    inserts.push(
      `INSERT INTO syncopaid_captures (native_id, captured_at, end_ts, local_date, process_name, window_title, ocr_text, fetched_at)\n VALUES ${sc.slice(i, i + 400).join(",\n ")};`
    );
  }
  return [ALL_TERMINAL(day), ...inserts].join("\n\n");
}
