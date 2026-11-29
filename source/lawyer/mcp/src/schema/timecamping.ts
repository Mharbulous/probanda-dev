import { type ToolDefinition, objectSchema, SQL_PARAMS } from "./shared.js";

function timecampingPrefixed(name: string): string {
  return `timecamping_data__${name}`;
}

// Timecamping-data connection-discipline surface (issue #430's evidence-first
// storage layer). Same generic query/execute/migrate pattern as
// matter_data__*/drafting_data__*: SQL and schema stay authored inside the
// /timecamping-data skill; this backend holds no table or column names. Path
// resolution is server-side and fixed (a single per-practitioner file, like
// practice.db/time_pipeline.db) -- unlike matter_data__*/drafting_data__*,
// there is no matter_root/db_path parameter to pass. Only the
// /timecamping-data skill may call these tools -- see the per-tool
// description suffixes below for how a caller from another skill's workflow
// satisfies that.
export function timecampingToolDefinitions(): ToolDefinition[] {
  return [
    {
      name: timecampingPrefixed("query"),
      description:
        "Run a read-only SELECT/WITH/PRAGMA statement against the timecamping database (a single, fixed, per-practitioner file -- no matter_root/db_path parameter). Only the /timecamping-data skill may call this tool -- you satisfy that by invoking it (Skill: billing:timecamping-data) and following the operation it routes you to, which directs you to call this tool yourself, whatever skill you started in.",
      inputSchema: {
        type: "object",
        properties: {
          sql: { type: "string" },
          params: SQL_PARAMS,
        },
        required: ["sql"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
      name: timecampingPrefixed("execute"),
      description:
        "Run a write SQL script against the timecamping database in a single transaction. " +
        "A non-success result (error, rejection, timeout, no response) does not prove the script did not commit -- a rejection or give-up after dispatch never reaches the backend at all. Re-read what the script targeted with timecamping_data__query before any further write or retry -- see /timecamping-data's Operation Routing table. " +
        "Only the /timecamping-data skill may call this tool -- you satisfy that by invoking it (Skill: billing:timecamping-data) and following the operation it routes you to, which directs you to call this tool yourself, whatever skill you started in.",
      inputSchema: objectSchema([
        { name: "sql_script", type: "str" },
      ], ["sql_script"]),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    {
      name: timecampingPrefixed("bulk_upsert"),
      description:
        "Upsert a whole file of rows into the timecamping database in a single transaction. `path` is an absolute path to a JSONL file on this machine, one JSON object per line: {\"table\":...,\"key\":[...],\"row\":{...}}. `row` maps column names to JSON scalars (null, boolean, number or string; a nested object or array is rejected), and `key` lists the row's columns that form the table's unique key. Each line inserts its row, or on a conflict over `key` updates the row's other columns in place, so a re-run keeps every row's id. The server reads the file itself, so the rows never pass through tool arguments. A missing file, a malformed line, an invalid identifier, a nested value or a SQLite error aborts the whole call before the commit and names the line number; nothing partial is written. Returns { lines, rows: { <table>: <count> } }. " +
        "A non-success result (error, rejection, timeout, no response) does not prove the file did not commit -- a rejection or give-up after dispatch never reaches the backend at all. Re-read what the file targeted with timecamping_data__query before any further write or retry -- see /timecamping-data's Operation Routing table. " +
        "Only the /timecamping-data skill may call this tool -- you satisfy that by invoking it (Skill: billing:timecamping-data) and following the operation it routes you to, which directs you to call this tool yourself, whatever skill you started in.",
      inputSchema: objectSchema([
        { name: "path", type: "str" },
      ], ["path"]),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    {
      name: timecampingPrefixed("calls"),
      description:
        "The phone calls in a local date range, every outcome and duration, matched to contacts on the last 10 digits of their numbers. `from` and `to` are YYYY-MM-DD. `matter` (a matter number, file number or matter id) returns only the calls with that matter's role-holding contacts and with `numbers`, numbers in any format; without `matter` every call in the range returns, or only those with `numbers` when given. Returns { calls: [{ date, time, direction, duration_seconds, action_result, number, contact_name, provider, source_file, also_on_iphone, pair_flag, contacts: [{ contact_id, name, role, matt_num }] }], contacts_without_phone, numbers_searched, uncovered_dates, uncovered_by_provider, no_provider_dates, unserved_dates }. `direction` is null on a call from the older files, which do not record it. `contact_name` is the carrier's. `provider` is the registry id of the call log it came from, and `source_file` the file it was read from, null on a call not yet re-imported. `contacts_without_phone` are the matter's contacts with no number to search. A call forwarded to the iPhone and also in a carrier's log returns once, as the carrier's call with `also_on_iphone` true; `pair_flag` is `withheld` when neither call has a number and `ambiguous` when two carrier calls were equally near, and either one is for the practitioner to check. `uncovered_dates` are the dates in the range that a provider served and no imported file or iPhone backup covers, so no call found there proves nothing; `uncovered_by_provider` maps each provider's registry id to the dates it is short (carriers share one coverage, the iPhone has its own). `no_provider_dates` are the dates no provider served, by the service dates in the source registry, so there were no calls to log. `unserved_dates` maps each of the assembly gate's two call sources, `telus_calls` (the carriers) and `telus_calls:iphone`, to the dates no provider of that kind served. With `timeline_file` (an absolute path of a file that does not exist yet, and no `matter` or `numbers`), also writes every call in the range, paired as above, as /build-timeline bulk-apply set lines, and returns `timeline_file` and `timeline_rows`. Reads only what `import_calls.py`, `import_call_file.py` or `import_iphone_calls.py` has loaded. " +
        "Only the /timecamping-data skill may call this tool -- you satisfy that by invoking it (Skill: billing:timecamping-data) and following the operation it routes you to, which directs you to call this tool yourself, whatever skill you started in.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          matter: { type: "string" },
          numbers: { type: "array", items: { type: "string" } },
          timeline_file: { type: "string" },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    {
      name: timecampingPrefixed("migrate"),
      description:
        "Apply every pending schema migration hop to the timecamping database, in order, creating it fresh if it doesn't exist yet. Takes no parameters -- the database path is resolved server-side. This is the only tool that bypasses the schema-version guard, and the only one that may create or upgrade the database's schema. Only the /timecamping-data skill may call this tool -- invoke it (Skill: billing:timecamping-data) and follow the operation it routes you to.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
  ];
}
