---
name: build-timeline
description: >-
  Use to build, refresh, or re-import raw time-tracking evidence for a date, or to
  run the Chrometa historical import. Raw data only; do not use for classifying time or billing.
metadata:
  author: Probanda Legal
  tags: [billing, time-tracking, timeline, ingestion]
allowed-tools: Read Skill Write Bash(python:*) Bash(SyncoPaid.Diagnostics:*)
---

<!-- billing v0.13.5 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.

## Contents

| Section | Read when |
|---|---|
| Purpose | Confirming the skill's role before running |
| Prerequisites | Checking required stores, connectors, and tools |
| Scope | Deciding whether a request or source falls inside this skill's job |
| Core primitives | Deciding whether a record is an activity or an event |
| Data model | Building row ids, keys, indexes or row schemas |
| Instructions | Every build, refresh or re-import run |
| Available Scripts | Running the Chrometa historical export converter |
| Queries | Mapping a practitioner request to the action that answers it |
| Examples | Reviewing sample requests and report outputs |
| Timeline display | The practitioner asks to see the raw timeline |
| Integration with other skills | Working out how downstream skills use these rows |
| Limitations | Checking source boundaries and scale constraints |
| Troubleshooting | Handling missing registries, connector failures, or skipped sources |
| Critical constraints | Always |

This skill deliberately carries no `disable-model-invocation` line: `/timecamping`'s source ingestion opens it
through the Skill tool, which refuses a skill carrying that line. It is a stated
exception. Do not add the line back.

# Build-Timeline

## Purpose

Fetch raw activities and events from time-stamped sources and store them in a
continuous, source-attributed chronology. This skill is strictly a data
assembly layer — it records what sources observed, without interpretation.

## Prerequisites

- `time-pipeline-data` — continuous timeline store under the `timeline` namespace.
- `timecamping-data` — the Telus source's importer and its bulk ingest.
- `google-calendar-mcp` — calendar events (optional; degrades gracefully if unavailable).
- Calendar tools of the lawyer plugin's `contacts-calendars-email` server — iCloud calendar events (`Work` and `Home` calendars only), read-only (an unconfigured calendar records that source `failed`).
- Mail tools of the lawyer plugin's `contacts-calendars-email` server — sent mail (`Sent Items`, `Sent Messages`, and their LEAP subfolders only), metadata only.

## Scope

This skill handles:

- Fetching TimeCamp computer activities, Telus Business Connect telephony
  records, Google Calendar events, iCloud calendar events, sent mail, and
  SyncoPaid screen-activity blocks for a requested date or date range.
- Running Chrometa's one-time historical bulk import (2019-01 to 2020-03) on
  request (a closed data window outside the per-date source loop; see Queries).
- Storing each record as an **activity** (start + end) or an **event** (single
  timestamp) in the time-pipeline store under the `timeline` namespace, with
  its raw source payload preserved verbatim.
- Replacing previously-fetched data from a source within the requested range
  while preserving deterministic row IDs so downstream annotations survive.

This skill does NOT handle:

- Choosing an activity type when sources overlap (both are stored; reconciliation is classification).
- Filling quiet periods with untracked segments or inferring activities from event clusters.
- Assigning activities to matters, projects, or categories.
- Displaying a full day as a unified table (display is capped at 60-minute windows on request).

## Core primitives

- **Activity** — an observation with a start and end time (e.g., TimeCamp session,
  Telus call, calendar event). Activities have duration and can overlap.
- **Event** — an observation at a single instant (e.g., file download, email
  send, Git commit). Events have no duration and serve as enrichment signals
  for downstream classification rather than zero-duration activities.

## Data model

All data lives in the `timeline` namespace of the time-pipeline store (``time-pipeline-data``).

### Row identity

Each activity or event row has a deterministic ID derived from its source and
the source's native record identifier:

- **Format:** `{source}:{native_id}`
- **Examples:**
  - `timecamp:a48291` — TimeCamp activity with internal id 48291
  - `telus:c2026-04-15T14:30+{phone}` — Telus call record (composite key
    from normalized timestamp + E.164 phone number; the real export has no
    call-id column — see `reference/TelusConnect.md`)
  - `gcal:{ical-uid}` — Google Calendar event by its iCal UID
  - `icloud:{uid}_{YYYY-MM-DD}` — iCloud calendar event by its iCalendar UID (`#2`, `#3` for further same-day occurrences)
    and local start date, since repeating occurrences share one UID (see
    `reference/ICloudCalendar.md`)
  - `sent_mail:{message-id}` — sent email, an event, by its RFC 5322
    Message-ID with the angle brackets stripped (see `reference/SentMail.md`)
  - `syncopaid:2026-04-15T16:02:00Z` — SyncoPaid activity block, keyed by its
    normalized UTC start instant
  - `download:{filename}:{mtime}` — file in Downloads folder (future source)

The source produces a stable `native_id`, or composes one from immutable fields
(timestamp + phone, filename + mtime) — never random or fetch-time values.
Where immutable fields are long freeform text or contain `:`, hash the composite
(e.g. `chrometa:{sha1-16}`) and document the pre-hash string in the source's
reference file. Fixed-width timestamps containing `:` need no hashing because
IDs split on the first `:` only. Stable IDs preserve downstream classification
and correction records across re-fetches.

> **Resolved 2026-08-28 (ticket #420):** Telus CSV exports lack a call-id column
> and use the composite key above (`reference/TelusConnect.md`).

### Key layout

| Key pattern | Value | Purpose |
|-------------|-------|---------|
| `source:{source}:fetched_at` | ISO 8601 UTC timestamp (trailing `Z`) | Last successful fetch for this source |
| `source:{source}:ranges` | JSON array of `[start, end]` UTC timestamps | Ranges of time this source has been fetched for |
| `activity:{id}` | JSON activity row | A single activity observation |
| `event:{id}` | JSON event row | A single event observation |
| `index:activity:by-date:{YYYY-MM-DD}` | JSON array of activity ids | Activities whose interval overlaps this **local** date |
| `index:event:by-date:{YYYY-MM-DD}` | JSON array of event ids | Events whose timestamp falls on this **local** date |
| `index:activity:by-source:{source}` | JSON array of activity ids | All activities from a given source |
| `index:event:by-source:{source}` | JSON array of event ids | All events from a given source |

Relational queries over the key-value store load the relevant by-date indexes
and filter in Python.

### Reference data is not stored here

TimeCamp's Projects/Tasks tree is reference data (no temporal dimension) and
lives in the `timesort` namespace under `time-sorting`. Build-timeline stores
each source's taxonomy foreign keys (TimeCamp `task_id`, SyncoPaid `matterId` /
`matterDisplay`) verbatim inside `raw_payload` and never resolves them.

### Activity row schema

```json
{
  "id": "timecamp:a48291",
  "source": "timecamp",
  "native_id": "a48291",
  "start_ts": "2026-04-15T16:02:00Z",
  "end_ts": "2026-04-15T16:47:00Z",
  "raw_type": "screen_work",
  "raw_payload": {
    "application": "LEAP",
    "window_title": "Smith v Jones (L8948) - Settlement Memo",
    "task_id": "0"
  },
  "fetched_at": "2026-04-16T02:30:00Z"
}
```

- `start_ts` / `end_ts` — ISO 8601 in **UTC** (trailing `Z`). User input and
  display use the practitioner's local timezone from `probanda.json` →
  `time_tracking.timezone` (default `"America/Vancouver"`), converted to UTC
  for storage and back to local for display.
- `raw_type` — the source's native classification, or `null` when none exists:
  TimeCamp → `"screen_work"`; Telus → `"phone_call"`, `"voicemail"`, `"text"`;
  GCal → `null`; iCloud → `null`; Sent mail → `"email_sent"` (`reference/SentMail.md`).
  Never infer `raw_type` from unstructured text such as a title string.
- `raw_payload` — the source's native fields, kept verbatim.
- `fetched_at` — UTC write timestamp, overwritten on re-fetch.

### Event row schema

```json
{
  "id": "download:Settlement-Memo.docx:1713193820",
  "source": "download",
  "native_id": "Settlement-Memo.docx:1713193820",
  "ts": "2026-04-15T20:43:40Z",
  "raw_type": "file_download",
  "raw_payload": {
    "filename": "Settlement-Memo.docx",
    "path": "/path/to/Downloads/Settlement-Memo.docx",
    "size_bytes": 48213
  },
  "fetched_at": "2026-04-16T02:30:00Z"
}
```

- `ts` — a single ISO 8601 instant in UTC (same rule as `start_ts` / `end_ts`
  on activity rows). Events have no duration, so there is no corresponding
  end field.
- `source`, `native_id`, `raw_type`, `raw_payload`, `fetched_at` — same
  semantics as on the activity row schema above.

## Instructions

- Read the machine-level `probanda.json` registry before running any fetch.
- Convert the requested local date or range to UTC `[start_ts, end_ts]` bounds.
- Call each enabled source's fetch procedure, normalize rows, and apply one bulk update per date.
- Update `source:{source}:fetched_at` and `source:{source}:ranges` only for sources that succeed.

## Workflow

### Step 0: First-run setup

Read the time-tracking registry: `time_tracking` in the machine-level
`probanda.json` (location and No-registry rule:
`time-sorting/protocols/FirstSetup.md`). If `time_tracking.sources` is absent
or empty, stop and run that protocol first; never proceed without a
registry. On subsequent runs this check passes through immediately.

### Step 1: Resolve target range

Default target is today in the practitioner's local timezone. Accepted inputs:
a single date ("build timeline for 2026-04-15"), a relative date ("yesterday",
"today"), a range ("build timeline for this week"), or a list of dates (each
run once). Interpret in local time (`probanda.json` → `time_tracking.timezone`,
default `"America/Vancouver"`), then convert to UTC `[start_ts, end_ts]`
(e.g., `2026-04-15` in Vancouver PDT becomes `[2026-04-15T07:00:00Z, 2026-04-16T07:00:00Z)`).
British Columbia stays on -07:00 all year from 2026-11-01, so a Vancouver date
from then on also starts at `07:00:00Z`.

### Step 2: Iterate over enabled sources

For each `probanda.json` → `time_tracking.sources` entry with `enabled: true`,
run the fetch per `source.reference` (`time-sorting/protocols/FirstSetup.md`).
A failed source never blocks other sources: record the failure, continue, and
surface all failures in the final summary.

**Phone calls.** Run the import of each `telephony` entry except `iphone`,
whose import runs only when asked for (`reference/iPhone.md`, "When it runs"),
and load each. Then make one `/timecamping-data` calls read for the date with
`timeline_file`, a new scratch file, and no `matter`. That file holds the day's
calls from every provider, paired: a forwarded call the iPhone also logged is
one call, the carrier's, with `also_on_iphone` in its payload. Use it for every
phone source's lines in Step 4, in place of the imports' own `--timeline-file`.
A date in `uncovered_by_provider` is handled as the provider's reference says
(`reference/CallLogs.md`, "A date no file covers", or `reference/iPhone.md`,
"Asking for a backup"), at most one iPhone backup per run.

### Step 3: Normalize each raw record

TimeCamp's rows stay in the `activities` out_file: Step 4's script normalizes
them, and the session never reads them. Phone calls are already rows in the
calls read's `timeline_file`. For each raw record of any other source:

1. Classify as **activity** (start + end) or **event** (single instant).
2. Compute row ID `{source}:{native_id}` per the source's reference file.
3. Build the row per the schemas above. Store each source's records
   independently without collapsing overlaps or classifying.
4. Write it to a scratch file as one `set` line:
   `{"op":"set","key":"activity:{id}","value":"{the row as compact JSON}"}`
   (`event:{id}` for an event).

### Step 4: Replace-by-source within range

A date's replacement is **one `/time-pipeline-data` bulk apply** covering every
source fetched for that date (once per date for a range), written by
`scripts/replace_by_source.py`. Never delete rows one at a time, and never write
the file by hand.

1. For each source fetched, export three prefixes of namespace `timeline` through
   `/time-pipeline-data` (`time_pipeline__export`), each to a new scratch file:
   its by-source index, `index:activity:by-source:{source}`, its stored rows,
   `activity:{source}:`, and its metadata, `source:{source}:`. Sent mail's first
   two are `index:event:by-source:sent_mail` and `event:sent_mail:`.
2. Run `python scripts/replace_by_source.py --date {YYYY-MM-DD} --store {the
   export files} --out {a scratch file}`, with `--timecamp` the `activities`
   out_file, `--rows` the calls read's `timeline_file` and Step 3's files, and
   `--sources` each source fetched with no row, so its stored rows on the date
   are still replaced. Add `--timezone` when `time_tracking.timezone` is not
   `America/Vancouver`. Read only the line it prints: per source, the rows
   fetched, new, replaced and removed, which Step 6 reports.
3. Apply the file once.

The file holds, per source: `delete` lines for its stored rows whose timestamp
or interval overlaps the date (even partially); `set` lines for its fetched
rows; a `set` line for each by-source index (in-range IDs removed, fresh IDs
added); and for each by-date index it touches, a `merge` line with
`drop_prefix` `{source}:` and `add` set to the source's IDs for that date after
the replace, so a neighbouring date a row reaches across midnight keeps its
other rows. Last, per source, come Step 5's two `set` lines. Re-fetching Telus for 2026-04-15 replaces only Telus rows on that
date; other sources and downstream annotations keyed to stable IDs stay intact.

**Scaling note:** Step 4.1 exports every stored row of the source, which is
O(all rows from that source). If fetches exceed a second or two, shard by date
(`index:activity:by-source-and-date:{source}:{YYYY-MM-DD}`).

### Step 5: Update source metadata

Step 4's file already holds it, for each source passed to the script:
`source:{source}:fetched_at` set to now, and `source:{source}:ranges` set to the
union of the stored ranges and the date's local day, its bounds converted to UTC
from the time zone (sorted, touching or overlapping pairs joined). Never write
either key by hand. A source that failed or was skipped is not passed to the
script, so both its keys stay untouched.

### Step 6: Report

Print a one-line summary per source plus an overall total:

```
TimeCamp:  47 activities fetched for 2026-04-15 (18 new, 29 replaced)
Telus:     3 activities fetched for 2026-04-15 (3 new, 0 replaced)
GCal:      4 activities fetched for 2026-04-15 (4 new, 0 replaced)
Downloads: 12 events fetched for 2026-04-15 (12 new, 0 replaced)

Total: 54 activities, 12 events stored in timeline.
```

If any source failed, list the failures explicitly:

```
Telus: failed — call archive folder not found
```

If a source was skipped (live access gate off), or no file or backup covers
the date, omit it from the counts block and report it on its own line:

```
SyncoPaid: skipped — evidence access disabled (lawyer opt-in off)
Rogers: not covered — no export covers 2026-11-20; a newer export was asked for
iPhone: not covered — today's calls are readable only from a backup made on a later day
```

Give each `enabled: false` registry entry from Step 0 its own skipped line:

```
GCal: skipped — disabled in the time-tracking registry
```

Do not present fetched rows as a table unless asked (see Queries).

## Available Scripts

| Script | Purpose | Arguments |
|---|---|---|
| `scripts/chrometa_to_jsonl.py` | Convert the Chrometa historical `.xlsx` export into a `time_pipeline__bulk_apply` JSONL write-operations file | `--out OUT [--xlsx XLSX] [--sheet SHEET] [--timezone TIMEZONE]` |
| `scripts/replace_by_source.py` | Write one date's Step 4 replace-by-source file from the fetched files and the stores' exports | `--date DATE --out OUT [--timecamp F] [--rows F ...] [--sources S ...] [--store F ...] [--timezone TIMEZONE]` |

Invoke via `run_script("scripts/chrometa_to_jsonl.py", args=["--out", "chrometa.jsonl"])` (or `python scripts/chrometa_to_jsonl.py --out chrometa.jsonl`), then pass the output file to `time-pipeline-data` `bulk apply`.

## Queries

| Question | How to answer |
|----------|---------------|
| Build today's timeline | Full workflow for today. |
| Build the timeline for 2026-04-15 | Full workflow with target=2026-04-15. |
| Re-import the call archive for {date} | Run Telus source only, target={date}. Replaces only Telus rows in that range. |
| Fetch only {sources} for {date} | Run Step 2 for the named registry entries only, target={date}. Each must still be `enabled: true` and qualified per its own reference. Replace-by-source (Step 4) and the metadata update (Step 5) touch only those sources. The report lists only them, and names every other registry source as not fetched this run, not as skipped. The call archive re-import row above is this row with Telus. |
| Import Chrometa historical logs | Run the Chrometa import per `reference/Chrometa.md` against `%USERPROFILE%\Sync\ADMIN\TIME TRACKING\Chrometa Time Records\Consolidated Time Summaries.xlsx`, scoped to the full 2019-01–2020-03 range. |
| What sources are fetched for {date}? | Read `source:{source}:ranges` for each registry entry, plus Chrometa; report which cover {date}. |
| Show me the raw timeline for {window} | Require a window ≤ 60 minutes. Load `index:activity:by-date:{date}` and `index:event:by-date:{date}`, filter to the window, sort by start_ts/ts, present as a table with columns: Time, Duration (activities only), Source, Raw Type, Key Fields. |
| When was {source} last fetched? | ``time-pipeline-data`` `get` — `namespace: "timeline"`, `key: "source:{source}:fetched_at"` |

## Examples

```
User: Build the timeline for 2026-04-15
Assistant:
TimeCamp:  47 activities fetched for 2026-04-15 (18 new, 29 replaced)
Telus:     3 activities fetched for 2026-04-15 (3 new, 0 replaced)
GCal:      skipped — disabled in the time-tracking registry
Total: 50 activities, 0 events stored in timeline.
```

## Timeline display

When the practitioner asks to inspect the raw timeline:

- Require a window **≤ 60 minutes** (ask to narrow larger windows).
- Render the Time column in local time (`probanda.json` → `time_tracking.timezone`,
  default `"America/Vancouver"`), converting from UTC at render time only.
- Sort by start time; keep overlapping activities as separate rows and prefix
  any activity starting inside an already-printed activity with `↳ ` (U+21B3).
- Interleave events by timestamp with Duration set to `—`.
- Show `raw_type` and key `raw_payload` fields (window title for TimeCamp,
  phone number for Telus, event title for GCal/iCloud, `processName` for
  SyncoPaid). Never show `task`, `matter`, or `category` columns, even when
  `raw_payload` carries `matterId` / `matterDisplay`.

## Integration with other skills

| Skill | How it integrates |
|-------|-------------------|
| **time-sorting** | Consumes `activity:*` and `event:*` rows via the by-date indexes. Handles reconciliation, gap-filling, and task assignment. Writes its results under a separate namespace. |
| **retainer-tracking** | Independent — build-timeline does not need the matter list. Classification does. |
| **time-entry-drafting** | Reads the classified day from time-sorting, not from build-timeline directly. |

## Limitations

- Raw observation storage only: does not reconcile overlapping sources, fill untracked gaps, or assign matters.
- Raw timeline inspection is capped at a 60-minute window per request.
- Step 4.1 exports every stored row of a source until date-sharded indexes are added.

## Troubleshooting

| Symptom | Cause | Solution |
|---|---|---|
| `time_tracking.sources` missing or empty | First-run setup has not been completed | Stop and run `time-sorting/protocols/FirstSetup.md` |
| TimeCamp `status` reports `usable: false` | Missing or rejected API token | Record TimeCamp as `failed` with its reason and prompt via `configure_credential` |
| Windows Python fails `ZoneInfo` during Chrometa import | Host Python lacks IANA tzdata | Install `tzdata` (`pip install tzdata`) and re-run |

## Critical constraints

- **Read-only sources.** Never write back to TimeCamp, Google Calendar, the iCloud
  calendar, Telus, SyncoPaid, or any other source. This includes never changing a source's own
  access state: build-timeline reads SyncoPaid's `evidence status` but never
  calls `evidence enable` — that is the practitioner's act alone. This skill
  is strictly downstream of those systems.
- **TimeCamp only through its connector.** TimeCamp is read only through the
  `timecamp` connector's tools (`reference/TimeCamp.md`). If its `status`
  reports the API unusable, TimeCamp fails for the run with that reason, told
  to the practitioner. Never open the TimeCamp web app as a substitute.
- **No silent data loss.** Every source ends in exactly one of three loud
  outcomes: it succeeds (rows stored, indexes updated, metadata recorded), it
  fails (reported in the summary), it is skipped because its own live
  access gate is off or its registry entry is `enabled: false`, or no file or backup covers the date
  (each reported in the summary on its own line, metadata untouched). There is no middle state and no silent outcome.
- **No interpretation.** If there is a choice to make about what a period
  "really was," defer it. This skill's job is faithful recording.
