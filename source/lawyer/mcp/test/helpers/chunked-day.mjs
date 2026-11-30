// Synthetic day-evidence records for the day-chunking tests (src/time-review/chunks.ts). Every
// value is invented. A record has the saved shape of src/time-review/records.ts DayEvidenceRecord:
// rows as the day read saved them, and the SOURCES and FORMAT legend lines.

export const CHUNK_LEGEND = [
  "SOURCES gc=gcal_events ic=icloud_events ip=telus_calls:iphone sc=syncopaid_captures sm=sent_mail tc=telus_calls tca=timecamp_computer_activities tte=timecamp_time_entries",
  "FORMAT fields are tab-separated; summary is last and verbatim",
];

const SOURCES = [
  "timecamp_time_entries",
  "timecamp_computer_activities",
  "syncopaid_captures",
  "telus_calls",
  "telus_calls:iphone",
  "gcal_events",
  "icloud_events",
  "sent_mail",
].map((source) => ({ source, status: "fetched" }));

const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

/** One stretch of screen captures: a row every `every` seconds for `seconds` seconds from `start`
 * (an ISO instant). Each capture has its own window title, so no two lines merge. `n` numbers the
 * captures across stretches so the ids stay unique. */
function captureRows(stretch, n) {
  const t0 = Date.parse(stretch.start);
  const every = stretch.every ?? 3;
  const rows = [];
  for (let s = 0; s + every <= stretch.seconds; s += every, n += 1) {
    rows.push({
      source: "syncopaid_captures",
      kind: "line",
      ids: [`s${n}`],
      count: 1,
      start: iso(t0 + s * 1000),
      end: iso(t0 + (s + every) * 1000),
      abuts: "0",
      summary: `${stretch.title ?? "WINWORD.EXE"} | Draft notice no ${n} of the invented file`,
      capture_ids: [`cap${n}`],
    });
  }
  return { rows, n };
}

function record(date, rows, legend = CHUNK_LEGEND) {
  return { kind: "day_evidence", date, saved_at: `${date}T23:00:00Z`, sources: SOURCES, rows, legend: [...legend] };
}

/** A record built from `spec`, a list of stretches `{start, seconds, every, title}` in time order.
 * The quiet time between one stretch and the next is the planted gap. `extra` rows are appended. */
export function chunkedDayRecord(date, spec, extra = []) {
  const rows = [];
  let n = 0;
  for (const stretch of spec) {
    const made = captureRows(stretch, n);
    rows.push(...made.rows);
    n = made.n;
  }
  return record(date, [...rows, ...extra]);
}

const HOUR = 3600;

/** The gaps, in seconds, planted between the seven stretches of bigDayRecord, in order. */
export const BIG_DAY_GAPS = [3 * HOUR, 2 * HOUR, 2 * HOUR, 40 * 60, 10 * 60, 2 * 60];

/** Captures in each of bigDayRecord's seven stretches. */
const BIG_DAY_CAPTURES = [2450, 2450, 2450, 600, 600, 600, 600];

/** A fixed day of about a million characters. Cut at its 3 h and two 2 h gaps it gives four chunks,
 * each under 250,000; the 40 min, 10 min and 2 min gaps fall inside the last chunk, and the 2 min
 * one is under the floor. It has one TimeCamp entry across the second 2 h cut, one calendar event
 * inside the 40 min gap, two FACT rows and one all-day event. */
export function bigDayRecord(date) {
  const every = 3;
  const spec = [];
  let at = Date.parse(`${date}T08:00:00Z`);
  BIG_DAY_CAPTURES.forEach((count, i) => {
    const seconds = count * every;
    spec.push({ start: iso(at), seconds, every, title: ["OUTLOOK.EXE", "WINWORD.EXE", "chrome.exe", "Acrobat.exe"][i % 4] });
    at += (seconds + (BIG_DAY_GAPS[i] ?? 0)) * 1000;
  });
  const [, s2, s3, s4] = spec.map((s) => ({ from: Date.parse(s.start), to: Date.parse(s.start) + s.seconds * 1000 }));
  const entryStart = s2.to - 600 * 1000;
  const entryEnd = s3.from + 900 * 1000;
  const extra = [
    { source: "timecamp_time_entries", kind: "fact", detail: "task 2", summary: "L8212 Debt Collection is a billable task" },
    { source: "gcal_events", kind: "fact", detail: "calendar", summary: "Work calendar of the invented practitioner" },
    {
      source: "gcal_events",
      kind: "line",
      ids: ["gcal:allday"],
      count: 1,
      start: `${date}T07:00:00Z`,
      end: iso(Date.parse(`${date}T07:00:00Z`) + 24 * 3600 * 1000),
      abuts: "0",
      summary: "[all-day] L8212 reply due",
    },
    {
      source: "timecamp_time_entries",
      kind: "line",
      ids: ["e1"],
      count: 1,
      start: iso(entryStart),
      end: iso(entryEnd),
      abuts: "0",
      summary: "L8212 Debt Collection | Draft notice of claim",
      entries: [{ id: "e1", start: iso(entryStart), end: iso(entryEnd), task: "L8212 Debt Collection", note: "Draft notice of claim" }],
    },
    {
      source: "gcal_events",
      kind: "line",
      ids: ["gcal:call"],
      count: 1,
      start: iso(s4.to + 600 * 1000),
      end: iso(s4.to + 1800 * 1000),
      abuts: "0",
      summary: "Call with J Marlowe",
    },
  ];
  return chunkedDayRecord(date, spec, extra);
}
