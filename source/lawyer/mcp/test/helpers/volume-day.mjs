// The volume day timecamping.db.test.mjs and time-review-save-day.db.test.mjs both read. Every
// fixture is synthetic.

// Every gate source with an outcome for `day`.
export const ALL_TERMINAL = (day) =>
  `INSERT INTO source_fetch_log (source_name, local_date, status, row_count, fetched_at) VALUES
     ('timecamp_time_entries', '${day}', 'fetched', 1, '2026-09-30T00:00:00Z'),
     ('timecamp_computer_activities', '${day}', 'fetched', 1, '2026-09-30T00:00:00Z'),
     ('syncopaid_captures', '${day}', 'fetched', 1, '2026-09-30T00:00:00Z'),
     ('telus_calls', '${day}', 'fetched', 1, '2026-09-30T00:00:00Z'),
     ('telus_calls:iphone', '${day}', 'skipped', 0, '2026-09-30T00:00:00Z'),
     ('gcal_events', '${day}', 'fetched', 1, '2026-09-30T00:00:00Z'),
     ('icloud_events', '${day}', 'empty', 0, '2026-09-30T00:00:00Z'),
     ('sent_mail', '${day}', 'empty', 0, '2026-09-30T00:00:00Z');`;

// A working day at real volume: SyncoPaid captures every 3 seconds for four
// hours, interleaved with TimeCamp activity rows chunked at 60 seconds, over
// focus stretches from 3 seconds to 30 minutes long with titles that recur,
// an OCR flag on every 40th capture, and a few entries, calls and events --
// one calendar event crossing UTC midnight.
export function volumeDaySql(day) {
  const titles = [
    ["WINWORD.EXE", "L8212 - Notice of Civil Claim - Draft 3.docx - Word"],
    ["OUTLOOK.EXE", "Inbox - lawyer@example.com - Outlook"],
    ["chrome.exe", "CanLII - 2024 BCSC 1234 - Google Chrome"],
    ["claude", "Claude"],
    ["Acrobat.exe", "2026-08-12 L8212 Affidavit #1 of J Marlowe.pdf - Adobe Acrobat"],
    ["OUTLOOK.EXE", "RE: L8212 settlement offer - Message (HTML)"],
    ["EXCEL.EXE", "Trust ledger 2026.xlsx - Excel"],
  ];
  const durations = [5, 40, 300, 12, 900, 60, 3, 120, 1800, 25, 600, 8];
  const t0 = Date.parse(`${day}T16:00:00Z`);
  const span = 4 * 3600;
  const iso = (sec) => new Date(t0 + sec * 1000).toISOString().replace(".000Z", "Z");
  const q = (s) => `'${s.replace(/'/g, "''")}'`;

  const stretches = [];
  for (let s = 0, i = 0; s < span; i++) {
    const end = Math.min(s + durations[i % durations.length], span);
    stretches.push({ start: s, end, title: titles[(i * 3) % titles.length] });
    s = end;
  }
  const titleAt = (sec) => stretches.find((st) => sec >= st.start && sec < st.end).title;

  const tca = [];
  for (const st of stretches) {
    for (let s = st.start; s < st.end; s += 60) {
      tca.push(`(${q(`a${tca.length}`)}, ${q(iso(s))}, ${q(iso(Math.min(s + 60, st.end)))}, ${q(day)}, ${q(st.title[0])}, ${q(st.title[1])}, '2026-09-30T00:00:00Z')`);
    }
  }
  const sc = [];
  for (let s = 0; s < span; s += 3) {
    const [processName, title] = titleAt(s);
    const end = s + 3 < span ? q(iso(s + 3)) : "NULL";
    const ocr = sc.length % 40 === 7 ? "'visible text'" : "NULL";
    sc.push(`(${q(iso(s))}, ${q(iso(s))}, ${end}, ${q(day)}, ${q(processName)}, ${q(title)}, ${ocr}, '2026-09-30T00:00:00Z')`);
  }
  const chunks = (rows, head) => {
    const out = [];
    for (let i = 0; i < rows.length; i += 400) out.push(`${head}\n VALUES ${rows.slice(i, i + 400).join(",\n ")};`);
    return out.join("\n");
  };
  return [
    ALL_TERMINAL(day),
    chunks(tca, "INSERT INTO timecamp_computer_activities (native_id, start_ts, end_ts, local_date, application, window_title, fetched_at)"),
    chunks(sc, "INSERT INTO syncopaid_captures (native_id, captured_at, end_ts, local_date, process_name, window_title, ocr_text, fetched_at)"),
    `INSERT INTO timecamp_time_entries
       (native_id, start_ts, end_ts, local_date, duration_seconds, timecamp_task_id, task_display, task_color, description, billable, locked, fetched_at)
     VALUES
       ('e1', ${q(iso(0))}, ${q(iso(3600))}, ${q(day)}, 3600, '1', 'Clio work queue', '#E5C947', '', 1, 0, '2026-09-30T00:00:00Z'),
       ('e2', ${q(iso(3600))}, ${q(iso(3700))}, ${q(day)}, 100, '80544222', 'Switching File', '#8B5A2B', '', 0, 0, '2026-09-30T00:00:00Z'),
       ('e3', ${q(iso(3700))}, ${q(iso(7200))}, ${q(day)}, 3500, '2', 'L8212 Debt Collection', '#5CCB72', 'Draft notice of claim', 1, 0, '2026-09-30T00:00:00Z');`,
    `INSERT INTO telus_calls
       (native_id, start_ts, end_ts, local_date, phone_number, contact_name, action, action_result, duration_seconds, raw_type, fetched_at)
     VALUES
       ('c1', ${q(iso(5000))}, ${q(iso(5134))}, ${q(day)}, '+16045550172', 'Jesse Marlowe', 'Voice', 'Call connected', 134, 'phone_call', '2026-09-30T00:00:00Z'),
       ('c2', ${q(iso(9000))}, ${q(iso(9041))}, ${q(day)}, '+16045550000', NULL, 'Voice', 'Missed', 41, 'phone_call', '2026-09-30T00:00:00Z');`,
    `INSERT INTO gcal_events
       (native_id, calendar_id, start_ts, end_ts, local_date, all_day, title, fetched_at)
     VALUES
       ('gcal:1', 'lawyer@example.com', '${day}T07:00:00Z', '2026-09-11T07:00:00Z', ${q(day)}, 1, 'L8212 reply due', '2026-09-30T00:00:00Z'),
       ('gcal:2', 'lawyer@example.com', '${day}T23:30:00Z', '2026-09-11T00:30:00Z', ${q(day)}, 0, 'Call with J Marlowe', '2026-09-30T00:00:00Z');`,
  ].join("\n\n");
}
