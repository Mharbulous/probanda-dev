// time_review__save_evidence's own read of a day (decision 4 of docs/Plans/2026-11-11_bill-multi-device.md):
// the server reads the consolidated day from the day-evidence store, so a day of about 1,900 lines
// never has to pass through a tool call. The SQL is the /timecamping-data skill's own: splice.sql,
// the one sanctioned read of a day with the assembly gate inside it, and day_save.sql, the fetch
// outcomes and SyncoPaid's capture ids. Both are read from the shipped skill at call time, so this
// module holds no table or column name. The read is read-only and holds no lock, like
// timecamping_data__query. linesFromRows rebuilds those lines from the saved rows, for a reader
// that needs the compact form splice.sql printed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { DataServerError } from "../errors.js";
import { pythonDriverFile } from "../python-driver.js";
import { runPythonDriver, runPythonDriverAsync } from "../python-spawn.js";
import { READ_TIMEOUT_MS, pythonTimeoutMs } from "../python-timeout.js";
import { resolveShippedRoot } from "../repo-root.js";
import { SYNC_GUARD_PY } from "../sync-guard.js";
import { resolveTimecampingDbPath } from "../timecamping-db-path.js";
import { ENTRY_SOURCE, type Entry, normalizeEntry } from "./fingerprint.js";
import type { CallDetail, DayEvidenceRow, SourceStatus } from "./records.js";
import { GATE_SOURCES, type GateSource } from "./sources.js";

const PY_HELPER = String.raw`
import json, os, re, sqlite3, sys

${SYNC_GUARD_PY}


def main():
    req = json.load(sys.stdin)
    db_path = req['db_path']
    if not os.path.exists(db_path):
        raise SystemExit(f"No day-evidence database found at {db_path}: no day has been gathered on this computer yet.")
    refuse_not_downloaded(db_path)
    uri = 'file:' + db_path.replace('\\', '/').replace('?', '%3f').replace('#', '%23') + '?mode=ro'
    con = sqlite3.connect(uri, uri=True)
    try:
        lines = [row[0] for row in con.execute(req['splice'], [req['date']])] if req.get('splice') else []
        extra = [list(row) for row in con.execute(req['extra'], [req['date']])]
    finally:
        con.close()
    return {"lines": lines, "extra": extra}


print(json.dumps(main()))
`.trim();

export type DayRead =
  | { gate: "passed"; sources: SourceStatus[]; rows: DayEvidenceRow[]; legend: string[] }
  | { gate: "violation"; missing: string[] };

function referenceSql(name: string, env: NodeJS.ProcessEnv): string {
  const rel = `timecamping-data/references/${name}`;
  const shipped = resolveShippedRoot(rel, env, { plugin: "billing" });
  const path = join(shipped.root, ...rel.split("/"));
  if (!existsSync(path)) throw new DataServerError(`${name} not found at ${path}: this install of the billing plugin is incomplete`, "skills_root_missing");
  return readFileSync(path, "utf-8");
}

const SHOT_SOURCE = "syncopaid_captures";

/** The SOURCES and FORMAT lines: splice.sql's own legend, kept as text. */
const isLegend = (line: string): boolean => line.startsWith("SOURCES ") || line.startsWith("FORMAT ");

/** A line's `end` as printed (HH:MM:SS when on start's UTC date) made a full UTC timestamp. */
function fullEnd(start: string, end: string): string {
  return /^\d{2}:\d{2}:\d{2}$/.test(end) ? start.slice(0, 11) + end + start.slice(19) : end;
}

/** The lines splice.sql printed, as saved rows. `captures` maps a syncopaid_captures member id to
 * SyncoPaid's capture id, `entries` a timecamp_time_entries member id to the entry in TimeCamp's
 * form. Exported for the unit test. */
export function rowsFromLines(
  lines: string[],
  captures: Map<string, string>,
  entries: Map<string, Entry> = new Map(),
  calls: Map<string, CallDetail> = new Map()
): DayEvidenceRow[] {
  const header = /^DAY \S+ \| lines (\d+) \| chars \d+$/.exec(lines[0] ?? "");
  if (!header) throw new DataServerError(`the day read did not start with its DAY line: ${JSON.stringify((lines[0] ?? "").slice(0, 80))}`, "day_read_malformed");
  // The header counts every line after it: fewer means the read was cut short.
  if (Number(header[1]) !== lines.length - 1) {
    throw new DataServerError(`the day read promised ${header[1]} lines and returned ${lines.length - 1}; nothing was saved`, "day_read_malformed");
  }
  const legend = lines.find((line) => line.startsWith("SOURCES "));
  if (!legend) throw new DataServerError("the day read has no SOURCES line", "day_read_malformed");
  const aliases = new Map(legend.slice("SOURCES ".length).split(" ").map((pair) => pair.split("=") as [string, string]));
  const sourceOf = (alias: string): GateSource => {
    const name = aliases.get(alias) ?? alias;
    if (!(GATE_SOURCES as readonly string[]).includes(name)) throw new DataServerError(`the day read names an unknown source ${alias}`, "day_read_malformed");
    return name as GateSource;
  };

  const rows: DayEvidenceRow[] = [];
  for (const line of lines.slice(1)) {
    if (isLegend(line)) continue;
    const fields = line.split("\t");
    if (fields[0] === "FACT") {
      rows.push({ source: sourceOf(fields[1]), kind: "fact", detail: fields[2], summary: fields.slice(3).join("\t") });
      continue;
    }
    const [alias, idList, count, start, end, abuts] = fields;
    const source = sourceOf(alias);
    const ids = idList.replace(/^\[|\]$/g, "").split(",").filter((id) => id !== "");
    const row: DayEvidenceRow = {
      source,
      kind: "line",
      ids,
      count: Number(count),
      start,
      end: fullEnd(start, end),
      abuts,
      summary: fields.slice(6).join("\t"),
    };
    // A missing call detail is not an error, unlike an entry: the line still says what it can.
    if (source === "telus_calls") row.calls = ids.map((id) => calls.get(id) ?? null);
    if (source === SHOT_SOURCE) row.capture_ids = ids.map((id) => captures.get(id) ?? null);
    if (source === ENTRY_SOURCE) {
      row.entries = ids.map((id) => {
        const entry = entries.get(id);
        if (!entry) throw new DataServerError(`the day read names TimeCamp entry row ${id}, which day_save.sql did not return`, "day_read_malformed");
        return entry;
      });
    }
    rows.push(row);
  }
  return rows;
}

/** Read one day from the store: the gate's verdict and, when it passes, each source's outcome and
 * the day's rows. */
export function readDayFromStore(date: string, env: NodeJS.ProcessEnv): DayRead {
  const reply = runPythonDriver({
    label: "day-evidence reader",
    driver: pythonDriverFile("day-evidence-read", PY_HELPER),
    payload: JSON.stringify({ db_path: resolveTimecampingDbPath(env), date, splice: referenceSql("splice.sql", env), extra: referenceSql("day_save.sql", env) }),
    env,
    timeoutMs: pythonTimeoutMs(env, READ_TIMEOUT_MS, "COCLERK_TIMECAMPING_PYTHON_TIMEOUT_MS"),
  }) as { lines: string[]; extra: [string, string, string | null][] };

  const violation = reply.lines.find((line) => line.startsWith("GATE VIOLATION: missing "));
  if (violation) return { gate: "violation", missing: violation.slice("GATE VIOLATION: missing ".length).split(", ") };

  const outcomes = new Map<string, string>();
  const captures = new Map<string, string>();
  const entries = new Map<string, Entry>();
  const calls = callsFrom(reply.extra);
  for (const [kind, key, value] of reply.extra) {
    if (kind === "outcome" && value !== null) outcomes.set(key, value);
    if (kind === "capture" && value !== null) captures.set(key, value);
    if (kind === "entry" && value !== null) entries.set(key, normalizeEntry(`TimeCamp entry row ${key}`, JSON.parse(value)));
  }
  const sources = GATE_SOURCES.map((source) => ({ source, status: outcomes.get(source) ?? "missing" }));
  return { gate: "passed", sources, rows: rowsFromLines(reply.lines, captures, entries, calls), legend: reply.lines.slice(1).filter(isLegend) };
}

/** The day as splice.sql printed it, rebuilt from saved rows and the legend saved with them: the DAY
 * header, the legend, each row's FACT or evidence line in order, then a `SHOT <member id> <capture
 * id>` line for each screen capture whose capture id is in `read`. The header counts every line
 * after it, in characters as SQLite's LENGTH counts them. */
export function linesFromRows(date: string, legend: string[], rows: DayEvidenceRow[], read: Set<string>): string[] {
  const sources = legend.find((line) => line.startsWith("SOURCES ")) ?? "";
  const aliases = new Map(sources.slice("SOURCES ".length).split(" ").map((pair) => pair.split("=").reverse() as [string, string]));
  const alias = (source: string): string => aliases.get(source) ?? source;
  const body = [...legend];
  const shots: string[] = [];
  for (const row of rows) {
    if (row.kind === "fact") {
      body.push(["FACT", alias(row.source), row.detail, row.summary].join("\t"));
      continue;
    }
    const ids = row.ids as string[];
    const start = String(row.start);
    const end = String(row.end);
    const printedEnd = end.slice(0, 10) === start.slice(0, 10) ? end.slice(11, 19) : end;
    body.push([alias(row.source), `[${ids.join(",")}]`, row.count, start, printedEnd, row.abuts, row.summary].join("\t"));
    if (row.source !== SHOT_SOURCE) continue;
    ids.forEach((id, i) => {
      const capture = (row.capture_ids as (string | null)[] | undefined)?.[i];
      if (typeof capture === "string" && read.has(capture)) shots.push(`SHOT ${id} ${capture}`);
    });
  }
  body.push(...shots);
  const chars = body.reduce((n, line) => n + [...line].length, 0);
  return [`DAY ${date} | lines ${body.length} | chars ${chars}`, ...body];
}

type ExtraRow = [string, string, string | null];

function callsFrom(extra: ExtraRow[]): Map<string, CallDetail> {
  const calls = new Map<string, CallDetail>();
  for (const [kind, key, value] of extra) {
    if (kind !== "call" || value === null) continue;
    const raw = JSON.parse(value) as Partial<CallDetail> & { known_as?: unknown };
    calls.set(key, {
      number: typeof raw.number === "string" ? raw.number : null,
      direction: typeof raw.direction === "string" ? raw.direction : null,
      name: typeof raw.name === "string" ? raw.name : null,
      known_as: Array.isArray(raw.known_as) ? raw.known_as.filter((n): n is string => typeof n === "string") : [],
      provider: typeof raw.provider === "string" ? raw.provider : "telus",
      result: typeof raw.result === "string" ? raw.result : null,
      seconds: typeof raw.seconds === "number" ? raw.seconds : null,
    });
  }
  return calls;
}

/** The day's call details, read live for a day saved before its telus_calls lines carried `calls`.
 * Runs only day_save.sql, read-only, after the gate has released for the day. Never throws: when the
 * day-evidence database is absent or the read fails, returns null, and the page says so. Asynchronous,
 * so the page listener's event loop is not held. */
export async function readCallDetails(date: string, env: NodeJS.ProcessEnv): Promise<Map<string, CallDetail> | null> {
  try {
    const reply = (await runPythonDriverAsync({
      label: "day-evidence call reader",
      driver: pythonDriverFile("day-evidence-read", PY_HELPER),
      payload: JSON.stringify({ db_path: resolveTimecampingDbPath(env), date, splice: "", extra: referenceSql("day_save.sql", env) }),
      env,
      timeoutMs: pythonTimeoutMs(env, READ_TIMEOUT_MS, "COCLERK_TIMECAMPING_PYTHON_TIMEOUT_MS"),
    })) as { lines: string[]; extra: ExtraRow[] };
    return callsFrom(reply.extra);
  } catch {
    return null;
  }
}
