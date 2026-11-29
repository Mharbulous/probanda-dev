// timecamping_data__calls: the phone calls in a date range, matched to contacts on the digits of
// their numbers. Matching needs code on both sides, practice.db's contacts and the timecamping
// call rows, so this one module is the stated exception to backend.ts's rule that the server
// holds no table or column name: it names telus_calls and source_fetch_log. telus_calls is a
// historical name: it holds every provider's calls, each payload naming its provider and source
// file (docs/Plans/2026-11-28_call-log-any-provider-design.md). /timecamping-data stays the
// gatekeeper.
//
// The iPhone (docs/Plans/2026-11-28_iphone-call-history-import.md) is the one provider with its
// own coverage lines, under COVERAGE.iphone; every carrier shares COVERAGE.carrier. A forwarded
// call the iPhone answered is paired with its carrier twin here, at every read, never at import:
// splice.sql applies the same rule to the day's evidence, and a test holds the two together.

import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

import { configPath } from "../config-path.js";
import { ValidationError } from "../errors.js";
import { rowsOf, type Row } from "../practice/items.js";
import type { PracticeStore } from "../practice/store.js";
import { phoneDigits } from "../contact-match.js";
import { addDaysIso, requireMatter, resolveMatter } from "../tools/practice/shared.js";
import { timecampingDataQuery } from "./backend.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Shorter than this is an internal extension, never a match on a contact's number.
const MIN_MATCH_DIGITS = 7;
const IPHONE = "iphone";
const COVERAGE = { carrier: "telus_calls", iphone: "telus_calls:iphone" } as const;
// The matching rule's limits: an estimate the design tests before release.
export const PAIR_START_SECONDS = 120;
export const PAIR_DURATION_SECONDS = 60;

// The native id is c{local date}T{local HH:MM}{number} (i... for the iPhone), so the local time
// needs no timezone here.
const CALLS_SQL = `
  SELECT local_date AS date, substr(native_id, 13, 5) AS time,
         json_extract(raw_payload, '$.direction') AS direction,
         duration_seconds, action_result, phone_number AS number, contact_name,
         coalesce(json_extract(raw_payload, '$.provider'), 'telus') AS provider,
         json_extract(raw_payload, '$.source_file') AS source_file,
         id, native_id, start_ts, end_ts, raw_type, raw_payload, fetched_at
    FROM telus_calls
   WHERE local_date BETWEEN ? AND ?
   ORDER BY local_date, time, id`;

const COVERED_SQL = `
  SELECT source_name, local_date FROM source_fetch_log
   WHERE source_name IN ('${COVERAGE.carrier}', '${COVERAGE.iphone}')
     AND status IN ('fetched', 'empty') AND local_date BETWEEN ? AND ?`;

// What pairing and a timeline row need beyond what the read returns.
const TIMELINE_ONLY = ["id", "native_id", "start_ts", "end_ts", "raw_type", "raw_payload", "fetched_at"] as const;

export interface CallsArgs {
  from: string;
  to: string;
  matter?: string;
  numbers?: string[];
  timeline_file?: string;
}

interface CallContact {
  contact_id: unknown;
  name: unknown;
  role: unknown;
  matt_num: unknown;
}

interface Stretch {
  from: string;
  to: string | null;
}

interface Provider {
  id: string;
  service: Stretch[];
}

/** Every telephony entry in the registry in probanda.json with its service dates, or null when no
 * entry records any (or the file cannot be read), in which case every carrier serves every date
 * and the iPhone none. */
function telephonyProviders(env: NodeJS.ProcessEnv): Provider[] | null {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(configPath(env), "utf-8"));
  } catch {
    return null;
  }
  const sources = (config as { time_tracking?: { sources?: unknown } } | null)?.time_tracking?.sources;
  const providers: Provider[] = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (source?.type !== "telephony" || typeof source.id !== "string") continue;
    const service: Stretch[] = [];
    for (const stretch of Array.isArray(source.service) ? source.service : []) {
      if (typeof stretch?.from !== "string" || !DATE.test(stretch.from)) continue;
      service.push({ from: stretch.from, to: typeof stretch.to === "string" && DATE.test(stretch.to) ? stretch.to : null });
    }
    providers.push({ id: source.id, service });
  }
  return providers.some((p) => p.service.length) ? providers : null;
}

const serves = (provider: Provider, day: string) =>
  provider.service.some((s) => s.from <= day && (s.to === null || day <= s.to));

function phonesOf(contact: Row): string[] {
  return Array.isArray(contact.phones) ? contact.phones.filter((phone): phone is string => typeof phone === "string") : [];
}

const seconds = (ts: unknown) => Date.parse(String(ts)) / 1000;
// import_calls.py stores a withheld caller as `anonymous`. A FaceTime address has no digits either,
// but it is not withheld, so it never pairs on that ground.
const withheld = (number: unknown) => number == null || number === "" || number === "anonymous";
const sameCaller = (a: unknown, b: unknown) =>
  withheld(a) ? withheld(b) : !withheld(b) && phoneDigits(String(a)) !== "" && phoneDigits(String(a)) === phoneDigits(String(b));

/** The matching rule. An incoming iPhone call is the twin of a carrier call that is incoming or
 * has no recorded direction, whose number matches on its last 10 digits (or both are withheld),
 * that starts within PAIR_START_SECONDS and lasts within PAIR_DURATION_SECONDS of it. The nearest
 * start wins. A paired iPhone call is left out, and its twin is marked `also_on_iphone`, with
 * `pair_flag` `withheld` when neither call has a number and `ambiguous` when two carrier calls were
 * equally near (both are then marked). A carrier call is the twin of one iPhone call only: of the
 * iPhone calls that chose it, the nearest (then the lowest id) pairs, and the rest return as
 * themselves, so a call the carrier did not log is never hidden. Every other call returns as itself. */
export function pairCalls<T extends Row>(calls: T[]): (T & { also_on_iphone?: true; pair_flag?: string })[] {
  const out: (T & { also_on_iphone?: true; pair_flag?: string })[] = calls.map((call) => ({ ...call }));
  const carriers = out.filter((c) => c.provider !== IPHONE && (c.direction === "Incoming" || c.direction == null));
  const choices: { phone: Row; gap: number; twins: typeof carriers }[] = [];
  for (const phone of out) {
    if (phone.provider !== IPHONE || phone.direction !== "Incoming") continue;
    let best: { gap: number; twins: typeof carriers } = { gap: Infinity, twins: [] };
    for (const carrier of carriers) {
      if (!sameCaller(phone.number, carrier.number)) continue;
      const gap = Math.abs(seconds(carrier.start_ts) - seconds(phone.start_ts));
      if (gap > PAIR_START_SECONDS) continue;
      if (Math.abs(Number(carrier.duration_seconds) - Number(phone.duration_seconds)) > PAIR_DURATION_SECONDS) continue;
      if (gap < best.gap) best = { gap, twins: [carrier] };
      else if (gap === best.gap) best.twins.push(carrier);
    }
    if (best.twins.length) choices.push({ phone, ...best });
  }
  // Each carrier call goes to the nearest iPhone call that chose it, then the lowest id.
  const winner = new Map<Row, (typeof choices)[number]>();
  for (const choice of choices) {
    for (const twin of choice.twins) {
      const held = winner.get(twin);
      if (!held || choice.gap < held.gap || (choice.gap === held.gap && Number(choice.phone.id) < Number(held.phone.id))) {
        winner.set(twin, choice);
      }
    }
  }
  const paired = new Set<Row>();
  for (const [twin, choice] of winner) {
    paired.add(choice.phone);
    twin.also_on_iphone = true;
    const flag = choice.twins.length > 1 ? "ambiguous" : withheld(choice.phone.number) ? "withheld" : undefined;
    if (flag && twin.pair_flag !== "ambiguous") twin.pair_flag = flag;
  }
  return out.filter((call) => !paired.has(call));
}

/** A /build-timeline activity row, as a time_pipeline__bulk_apply set line: import_calls.py's
 * timeline_line, with the pairing marks in its payload. */
function timelineLine(call: Row): string {
  const source = String(call.provider);
  const payload = { ...JSON.parse(String(call.raw_payload || "{}")) };
  if (call.also_on_iphone) payload.also_on_iphone = true;
  if (call.pair_flag) payload.pair_flag = call.pair_flag;
  const value = {
    id: `${source}:${call.native_id}`,
    source,
    native_id: call.native_id,
    start_ts: call.start_ts,
    end_ts: call.end_ts,
    raw_type: call.raw_type,
    raw_payload: payload,
    fetched_at: call.fetched_at,
  };
  return JSON.stringify({ op: "set", key: `activity:${value.id}`, value: JSON.stringify(value) });
}

async function writeTimeline(path: string, calls: Row[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, calls.map((call) => timelineLine(call) + "\n").join(""), { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ValidationError(`timeline_file ${path} already exists; name a new file`);
    }
    throw err;
  }
}

export async function timecampingCalls(
  args: CallsArgs,
  store: PracticeStore,
  env: NodeJS.ProcessEnv = process.env
): Promise<Record<string, unknown>> {
  if (!DATE.test(args.from) || !DATE.test(args.to) || args.from > args.to) {
    throw new ValidationError("from and to must be YYYY-MM-DD dates, from no later than to");
  }
  if (args.timeline_file !== undefined) {
    if (!isAbsolute(args.timeline_file)) throw new ValidationError("timeline_file must be an absolute path");
    if (args.matter !== undefined || args.numbers !== undefined) {
      throw new ValidationError("timeline_file takes every call in the range: leave out matter and numbers");
    }
  }
  const items = store.items();
  const matterId = args.matter === undefined ? null : (
    resolveMatter(items, { matt_num: args.matter }) ??
    resolveMatter(items, { file_number: args.matter }) ??
    requireMatter(items, { matter_id: args.matter })
  ).id;

  const matters = new Map(rowsOf(items, "matter").map((row) => [String(row.id), row]));
  const roles = rowsOf(items, "matter_role").filter((row) => matterId === null || row.matter_id === matterId);
  const directory = new Map<string, CallContact[]>();
  const contactsWithoutPhone: Record<string, unknown>[] = [];
  for (const contact of rowsOf(items, "contact")) {
    const held = roles.filter((row) => row.contact_id === contact.id);
    if (matterId !== null && held.length === 0) continue;
    const entries: CallContact[] = (held.length ? held : [null]).map((row) => ({
      contact_id: contact.id,
      name: contact.name,
      role: row?.role ?? null,
      matt_num: row ? matters.get(String(row.matter_id))?.matt_num ?? null : null,
    }));
    const digits = phonesOf(contact).map(phoneDigits).filter((value) => value.length >= MIN_MATCH_DIGITS);
    if (digits.length === 0 && matterId !== null) {
      contactsWithoutPhone.push(...entries.map(({ contact_id, name, role }) => ({ contact_id, name, role })));
    }
    for (const value of new Set(digits)) directory.set(value, [...(directory.get(value) ?? []), ...entries]);
  }

  const given = new Set((args.numbers ?? []).map(phoneDigits).filter((value) => value.length >= MIN_MATCH_DIGITS));
  const wanted = matterId !== null
    ? (value: string) => directory.has(value) || given.has(value)
    : (value: string) => given.size === 0 || given.has(value);

  const range = [args.from, args.to];
  const paired = pairCalls(timecampingDataQuery(CALLS_SQL, range, env).rows);
  if (args.timeline_file !== undefined) await writeTimeline(args.timeline_file, paired);
  const calls = paired
    .filter((call) => wanted(phoneDigits(String(call.number))))
    .map((call) => {
      const shown: Row = { ...call, contacts: directory.get(phoneDigits(String(call.number))) ?? [] };
      for (const key of TIMELINE_ONLY) delete shown[key];
      return shown;
    });

  const covered = { carrier: new Set<unknown>(), iphone: new Set<unknown>() };
  for (const row of timecampingDataQuery(COVERED_SQL, range, env).rows) {
    covered[row.source_name === COVERAGE.iphone ? "iphone" : "carrier"].add(row.local_date);
  }
  const providers = telephonyProviders(env);
  const uncoveredDates: string[] = [];
  const noProviderDates: string[] = [];
  const uncoveredByProvider: Record<string, string[]> = {};
  const unserved: Record<string, string[]> = { [COVERAGE.carrier]: [], [COVERAGE.iphone]: [] };
  for (let day = args.from; day <= args.to; day = addDaysIso(day, 1)) {
    // With no service dates recorded, the carriers serve every date and the iPhone none.
    const serving = providers === null ? [{ id: "carrier", service: [] }] : providers.filter((p) => serves(p, day));
    const short = serving.filter((p) => !covered[p.id === IPHONE ? "iphone" : "carrier"].has(day));
    if (serving.length === 0) noProviderDates.push(day);
    if (!serving.some((p) => p.id !== IPHONE)) unserved[COVERAGE.carrier].push(day);
    if (!serving.some((p) => p.id === IPHONE)) unserved[COVERAGE.iphone].push(day);
    if (short.length) uncoveredDates.push(day);
    for (const p of short) if (providers !== null) (uncoveredByProvider[p.id] ??= []).push(day);
  }

  return {
    calls,
    contacts_without_phone: contactsWithoutPhone,
    numbers_searched: matterId !== null ? [...new Set([...directory.keys(), ...given])] : [...given],
    uncovered_dates: uncoveredDates,
    uncovered_by_provider: uncoveredByProvider,
    no_provider_dates: noProviderDates,
    unserved_dates: unserved,
    ...(args.timeline_file !== undefined ? { timeline_file: args.timeline_file, timeline_rows: paired.length } : {}),
  };
}
