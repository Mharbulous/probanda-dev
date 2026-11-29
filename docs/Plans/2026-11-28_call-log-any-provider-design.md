# Call logs from any provider: design, phase 1

Status: approved 2026-11-28, then revised the same day before building: the approved draft renamed `telus_calls` and added a `phone_services` table, which is schema DDL in a legacy store and edits to its `.sql` files, and `CLAUDE.md` ("No change may add any") and CI's publish check refuse both. This version changes no schema and no `.sql` file. Designs `docs/Specs/2026-11-03_call-log-any-provider-spec.md`, which stays the source for the goals, rules and success criteria. This document says only how they are built.

## Scope

Phase 1 builds goals 1, 2, 4 and 6 and success criteria 1, 2, 7, 8 and 9: a call log in any row-and-column format comes in with no code change, each call names its provider and source file, and billing knows which dates are covered, missing or served by no provider.

Phase 2 builds goals 3 and 5 and criteria 3 to 6: watching source files, the 3-year warning, the fee-dispute check and the history-limit warning. It is designed only after phase 1 has loaded Rogers. Phase 1 records the source file of every call, which is all phase 2 needs from it.

## What exists

- `source/skills/timecamping-data/scripts/import_calls.py` reads the Telus archive into the table `telus_calls`. Its column names, date forms, file-name coverage rules and row-merge rules are Telus's, in code.
- `timecamping_data__calls` (`source/lawyer/mcp/src/timecamping/calls.ts`) reads `telus_calls` and the `telus_calls` rows of `source_fetch_log`. The spec's note that this tool was missing from the installed tools no longer holds: it is installed.
- `source_fetch_log` records, per source and date, whether that date was read. Nothing records which provider served the line on a date.
- The source registry is `time_tracking.sources` in the machine's `probanda.json`, one entry per source, with `type: "telephony"` for a call log.

## Decisions

1. **One table for every provider, under its old name.** Every provider's calls go in `telus_calls`, whose name stays because renaming it is DDL. The name is historical: the table holds calls from any provider. Each call's `raw_payload` gains `provider` (the registry entry's `id`) and `source_file` (the path of the file it was read from). A Telus call with no `provider` key is Telus's. The assembly gate, `splice.sql`, `backfill.sql`, `sources.ts`, `coverage_report.py` and `defend_line.py` keep reading the one table, so they see every provider's calls with no change.

2. **Telus keeps its importer.** `import_calls.py` keeps every Telus rule and adds `provider: "telus"` and `source_file` to each payload. Rewriting Telus as a format would change nothing a user sees and would risk criterion 2. A new provider never goes through it.

3. **A new provider is a format, not code.** A format is a JSON object saved as the `format` key of that provider's registry entry, beside `folder`, the folder of its exports. It names:
   - the exact header row, which is how a file is matched to its format
   - which column holds each call field: date and time (or one date-time column), duration, the counterparty number (one column, or one per direction), direction and outcome, and optionally the contact name
   - the date order (`ymd`, `mdy` or `dmy`) and the duration form (`hms` or `seconds`)
   - which rows are calls, as columns and their kept values (for example `Type` in `Voice`)
   - how rows that are one call are merged: rows with the same number and direction whose start times fall within a window of seconds are one call, the longest kept. This is how one forwarded call that takes two rows counts once. A merge joins only rows with the same number and direction, so a merged call keeps the inbound leg's caller number and direction. A leg forwarded to the practitioner's own phone has another number and direction, so it is never merged: if a provider's export holds one, it stays its own outgoing row, and the first load of that provider checks for one (decided by the developer, 2026-11-29).

   A new script, `scripts/import_call_file.py`, applies a format. It holds no provider's name, column or value. Standard library only, like `import_calls.py`, and it never opens the database. It reads CSV files, plain or zipped. An Excel or PDF file gets a plain "no" that says to save it as CSV.

4. **First use of a format.** `import_call_file.py --sample FILE` prints the header and the first rows. The model drafts the format from them into a scratch file. `--preview FILE --format-file F` prints about 10 calls as read, each beside the row it came from, and says whether the data proves the date order: a day over 12 in one position proves it, and otherwise the preview says the order is unproven. The lawyer checks and approves, and only then is the format saved to the registry entry. A later file whose header matches loads without asking. A file whose header matches no saved format, or any of whose rows fails to parse, stops with a plain "no", the line and value that failed, and what to try next. Nothing from that file is kept, and the other files carry on.

5. **What a file covers.** A file covers every date from its first call's date to its last call's date. Days at either end with no calls stay uncovered, which can understate coverage but never overstates it. A provider's file never covers a date outside that provider's service dates.

6. **Service dates.** Each telephony entry in the registry gains `service`, a list of `{"from": "YYYY-MM-DD", "to": "YYYY-MM-DD" or null}`, `null` while it continues. The lawyer states them and the session saves them, as FirstSetup saves the other keys. They are entries in a settings file, not a table, so they obey Commandment 5. Stretches may overlap.

7. **The calls tool.** `timecamping_data__calls` adds `provider` and `source_file` to each call, and `no_provider_dates`: the dates no telephony entry's `service` includes. `uncovered_dates` keeps its name and its meaning, a date a file should have covered and did not, and leaves out the no-provider dates. While no entry has a `service` list, every date counts as served, so a lawyer who has recorded none sees what they see today. Coverage stays one set of dates for every carrier, because `source_fetch_log` keys on the table name. So when two carriers overlap, a date one of them covers counts as covered: an accepted limit until a lawyer has two at once.

   **Per-provider coverage (decided by the developer, 2026-11-29).** The iPhone is the one provider with its own coverage lines, under `source_name` `telus_calls:iphone`, and they count only inside the iPhone entry's `service`. `uncovered_dates` holds a date when any provider serving it is short. `uncovered_by_provider` maps each provider's registry id to the dates it is short. `unserved_dates` maps each of the gate's two call sources to the dates no provider of that kind serves. While no entry has a `service` list, the carriers serve every date and the iPhone none.

   **The gate.** The assembly gate requires `telus_calls:iphone` as an eighth source, beside `telus_calls`. Inside a provider's `service`, an earlier date no loaded file or backup covers gets no status: it waits at the gate, and the billing skills ask for a newer export or one iPhone backup. Today is filed `skipped` and shows as incomplete. A date outside every service of that kind is `skipped` as unavailable, and so is a date the practitioner says the provider can no longer supply. `/timecamping`'s `reference/sources.md` (Phone statuses) holds the table.

8. **Where it runs.** The import stays at the point of use, the phone step of `/get-candidate-dates` and the call source of `/build-timeline`, as the store spec decided. A new reference, `build-timeline/reference/CallLogs.md`, holds the first-use steps and the registry keys for any provider. `TelusConnect.md` keeps the Telus facts, and its line saying a Rogers adapter waits for a sample goes.

9. **Release.** New payload keys, a new output key and new optional registry keys break nothing an old copy reads or writes, so this is a patch release of `lawyer` and `billing` under the version rule in `CLAUDE.md`.

## Not built, on purpose

- A Rogers adapter, a Rogers table or any Rogers sample in the plugin. The Rogers format is made by the first-use step on the developer's machine and lives only in that machine's `probanda.json`.
- A rename of `telus_calls` or any new table, for the reason in the status line.
- Asking the lawyer for each file's date range. Decision 5 needs no question, and one question per file is priced across every file.
- An Excel reader. A CSV export covers Telus and Rogers, and Excel can save as CSV.
- A general expression language for formats. The fixed fields in decision 3 cover Telus's and Rogers's known quirks. A third provider that needs more is a code change, which is what the spec's accepted limit says one sample cannot rule out.

## Checks

- Criterion 1 runs in a fresh session after release, on `2026-11-03_15-40-23_CallDetails.csv`, with no code change. If the format fields in decision 3 cannot express it, phase 1 has failed and the design changes, not the Rogers file.
- Criterion 2: `import_calls.py`'s tests still pass, and a re-import of the Telus archive keeps 2,084 calls.
- Criterion 9 runs on the developer's machine once Telus's last day and Rogers's start (2026-09-05) are recorded.
- Tests: `import_call_file.py` gets unit tests on synthetic files only (day-first, month-first, a two-row call, a bad row, a PDF, an unknown header). No real export is committed (Commandment 3). The calls tool's test covers `provider`, `source_file` and `no_provider_dates`.

## Open

- **Telus's last day of service.** Needed for the Telus `service` entry and for criterion 9. The archive's last month file ends on 2026-08-31.
- **The Rogers export from 2026-11-03 to today.** Needed before loading. Only the developer can download it.
