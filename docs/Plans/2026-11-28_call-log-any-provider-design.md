# Call logs from any provider: design, phase 1

Status: draft, 2026-11-28. Designs `docs/Specs/2026-11-03_call-log-any-provider-spec.md`, which stays the source for the goals, rules and success criteria. This document says only how they are built.

## Scope

Phase 1 builds goals 1, 2, 4 and 6 and success criteria 1, 2, 7, 8 and 9: a call log in any row-and-column format comes in with no code change, each call names its provider and source file, and billing knows which dates are covered, missing or served by no provider.

Phase 2 builds goals 3 and 5 and criteria 3 to 6: watching source files, the 3-year warning, the fee-dispute check and the history-limit warning. It is designed only after phase 1 has loaded Rogers. Phase 1 records the source file of every call, which is all phase 2 needs from it.

## What exists

- `source/skills/timecamping-data/scripts/import_calls.py` reads the Telus archive into the table `telus_calls`. Its column names, date forms, file-name coverage rules and row-merge rules are Telus's, in code.
- `timecamping_data__calls` (`source/lawyer/mcp/src/timecamping/calls.ts`) reads `telus_calls` and the `telus_calls` rows of `source_fetch_log`. The spec's note that this tool was missing from the installed tools no longer holds: it is installed.
- The table name `telus_calls` is also read by the assembly gate and contact directory (`references/splice.sql`), `references/backfill.sql`, `source/lawyer/mcp/src/time-review/sources.ts`, `scripts/coverage_report.py`, `source/skills/practice-data/scripts/defend_line.py` and the source lists in the `timecamping-data` and `time-pipeline-data` skills.
- `source_fetch_log` records, per source and date, whether that date was read (`fetched`, `empty`, `failed` or `skipped`). Nothing records which provider served the line on a date.

## Decisions

1. **One table for every provider.** `telus_calls` becomes `phone_calls`, by a migration that renames it and adds two columns: `provider` (text, `telus` for every existing row) and `source_file` (the path of the file the call was read from, null for existing Telus rows until a re-import fills it). Every reader listed above changes in the same commit to the new name. The gate's source alias `tc` stays. Existing Telus `native_id` values do not change, so annotations that name them survive.

2. **Telus keeps its importer.** `import_calls.py` keeps every Telus rule and writes `phone_calls` rows with `provider: "telus"` and `source_file`. Rewriting Telus as a format would change nothing a user sees and would risk criterion 2. A new provider never goes through it.

3. **A new provider is a format, not code.** A format is a JSON object saved in that provider's entry in `probanda.json` → `time_tracking.sources`, beside its `folder`. It names:
   - the exact header row, which is how a file is matched to its format
   - which column holds each call field: date, time (or one date-time column), duration, the counterparty number, direction and outcome, and optionally the contact name
   - the date order (`ymd`, `mdy` or `dmy`), the time form and the duration form, each from a short fixed list
   - which rows are calls, as one column and its kept values (for example `Type` in `Voice`)
   - how rows that are one call are merged: the columns that must match and a window in seconds, keeping the longest. This is the general form of Telus's extension and RingOut rules, and it is how one forwarded Rogers call counts once.
   
   A new script, `scripts/import_call_file.py`, applies a format to a file. It holds no provider's name, column or value. Standard library only, like `import_calls.py`, and it never opens the database.

4. **First use of a format.** The skill runs `import_call_file.py --sample` on the file, which prints the header and the first rows. The model drafts the format from them. `--preview` then prints about 10 calls as read, each beside the row it came from, and says whether the data proves the date order: a day over 12 in one position proves it, and otherwise the preview says the order is unproven. The lawyer checks and approves, and only then is the format saved. A later file whose header matches loads without asking. A file whose header matches no saved format, or any of whose rows fails to parse, stops with a plain "no", the line and value that failed, and what to try next. Nothing from that file is kept. A PDF or other file with no rows gets the same "no".

5. **What a file covers.** A file covers every date from its first call's date to its last call's date. Days at either end with no calls stay uncovered, which can understate coverage but never overstates it. A provider's file never covers a date outside that provider's service dates.

6. **Service dates.** A new table, `phone_services`, holds one row per provider per stretch of service: `provider`, `from_date`, `to_date` (null while it continues) and a note. The lawyer states the dates and the skill writes them with `bulk_upsert`. It is rows, not a table per provider, so it obeys Commandment 5. Overlapping rows are allowed, because a lawyer may log one line through two providers.

7. **The calls tool.** `timecamping_data__calls` reads `phone_calls` and adds `provider` and `source_file` to each call. It splits today's `uncovered_dates` in two: `missing_dates`, served by some provider but not covered by that provider's files, and `no_provider_dates`, served by none. Only `missing_dates` is a gap. A date with no `phone_services` row at all counts as missing, so a lawyer who has recorded no service dates sees what they see today. The coverage report (`coverage_report.py`) and the assembly gate use the same three cases.

8. **Where it runs.** The import stays at the point of use, the phone step of `/get-candidate-dates` and the call source of `/build-timeline`, as the store spec decided. `build-timeline/reference/TelusConnect.md` becomes the Telus page of a general call-log reference, and the line saying a Rogers adapter waits for a sample goes.

9. **Release.** The rename and the new tool output change a tool's results and need a migration, so this is a minor release of `lawyer` and `billing` under the version rule in `CLAUDE.md`.

## Not built, on purpose

- A Rogers adapter, a Rogers table or any Rogers sample in the plugin. The Rogers format is made by the first-use step on the developer's machine and lives only in that machine's `probanda.json`.
- Asking the lawyer for each file's date range. Decision 5 needs no question, and one question per file is priced across every file.
- A general expression language for formats. The fixed lists in decision 3 cover Telus's and Rogers's known quirks. A third provider that needs more is a code change, which is what the spec's accepted limit says one sample cannot rule out.

## Checks

- Criterion 1 runs in a fresh session after release, on `2026-11-03_15-40-23_CallDetails.csv`, with no code change. If the format fields in decision 3 cannot express it, phase 1 has failed and the design changes, not the Rogers file.
- Criterion 2: after the migration, `phone_calls` holds the same 2,084 Telus calls, and `timecamping_data__calls` over 2024-06-01 to 2026-08-31 returns the same calls as before the migration.
- Criterion 9 runs on the developer's machine once Telus's last day and Rogers's start (2026-09-05) are recorded.
- Tests: `import_call_file.py` gets unit tests on synthetic files only (day-first, month-first, a two-row call, a bad row, a PDF). No real export is committed (Commandment 3).

## Open

- **Telus's last day of service.** Needed for the Telus row of `phone_services` and for criterion 9. The archive's last month file ends on 2026-08-31.
- **The Rogers export from 2026-11-03 to today.** Needed before loading. Only the developer can download it.
