# Call logs from any phone provider

A phone provider's call history, read from the CSV files (plain or zipped) the lawyer exports from that provider. `timecamping-data/scripts/import_call_file.py` reads them through a saved format and holds every parsing and validation rule, so never read an export by hand. Telus Business Connect archives have their own importer and page, `TelusConnect.md`. Every provider's calls land in one table and are looked up the same way.

## Configuration

Each provider is one entry in `time_tracking.sources` with `type: "telephony"` and `reference: "build-timeline/reference/CallLogs.md"`:

| Key | Value |
|---|---|
| `id` | A short name the lawyer chooses for the provider, such as `rogers`. It is stored on every call and never changes |
| `auth` | `"none"` |
| `folder` | The folder the lawyer saves this provider's exports in, on this machine |
| `format` | The approved format, written by the first-use check below |
| `service` | A list of `{"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}` stretches when this provider served the lawyer's work line, `"to": null` while it continues |

`service` matters for every telephony entry, Telus's included: a date no provider served is reported as served by no provider, never as missing calls. Ask the lawyer for a provider's first day of service when its entry is made, and for its last day when they say they have left it. Save both to the entry. While no entry has a `service` list, every date counts as served.

## First use of a format

Run this once per export layout, when an entry has no `format` or a file is refused because its header matches no approved format.

1. Run `python import_call_file.py --sample FILE` on one export. The result shows the first rows. If `usable` is false, tell the lawyer its `error` in plain words and stop: nothing is imported.
2. From those rows, write a draft format to a scratch file. Its keys:
   - `header`: the header row exactly as the file writes it.
   - `columns`: `datetime` (one date-and-time column) or both `date` and `time`; `duration`; `number`, either one column or `{"incoming": column, "outgoing": column}` when the file has a calling and a called number; and optionally `direction`, `outcome` and `name`.
   - `direction_values`: `{"incoming": [...], "outgoing": [...]}`, the values the direction column writes, when there is one.
   - `date_order`: `ymd`, `mdy` or `dmy`. A slash date such as `11/03/2026` is ambiguous: read the provider's own report title or settings, or a row whose day is over 12, before choosing.
   - `duration_form`: `hms` for `1:02:03` or `2:03`, `seconds` for a count of seconds.
   - `times_in`: `utc` when the export states its times in UTC. A zone name, such as `America/Los_Angeles`, when the provider's clock follows that zone's rule rather than the lawyer's: the sign is a forwarded call whose time is a whole hour from its iPhone copy. Otherwise leave it out.
   - `keep`: a list of `{"column": ..., "values": [...]}`, every one of which a row must meet to be a call (for example only voice calls, or only the lawyer's own line).
   - `merge_window_seconds`: when one call can take two rows (a forwarded call often does), the seconds within which rows with the same number and direction are one call. The longer row is kept.
3. Run `python import_call_file.py --preview FILE --format-file DRAFT --provider ID`. Show the lawyer the `shown` calls as a table: each row's original cells beside the date, time, direction, number, duration and outcome as read, and any `merged_lines`. Say how many rows were left out and merged, the first and last day, and whether `date_order_proven` is true. If it is false, say that no row proves the date order and how you chose it.
4. Ask the lawyer to check the calls against what they know, and to approve. Fix the draft and preview again until they do.
5. Save the approved draft as the entry's `format`. Later files with the same header load without asking.

## Running it

Run the script with the host Python (`python`; if that is the WindowsApps stub, the interpreter `COCLERK_PYTHON` names) and `--timezone` from `time_tracking.timezone`:

```
python import_call_file.py --source ID --timezone TZ --out O [--timeline-out DATE --timeline-file P]
```

It reads every `.csv` and `.zip` at the top of the entry's `folder`. Load `O` with one `/timecamping-data` bulk ingest. Re-running is safe: rows upsert in place. `P` holds that date's calls as bulk-apply `set` lines for Step 4 of `/build-timeline`.

Read the outcome from the printed summary as `TelusConnect.md` says for Telus's, and also:

- `first_covered` and `last_covered` are the first and last dates the files cover. A file covers the days from its first call to its last, inside the entry's `service`.
- `files_failed` names each refused file and what to try next. Tell the lawyer each one. A file whose header matches no approved format goes back through the first-use check, never a guess.
- `files_ignored` names files in the folder that are not CSV or zip. Say so if one looks like a call log, such as a PDF statement: it cannot be read, and the lawyer should export CSV instead.

## A date no file covers

A date inside a provider's `service` that no loaded file covers is a gap, never a day with no calls: it is in that provider's list in `uncovered_by_provider` of a `/timecamping-data` calls read.

- Today: ask for nothing. An export cannot hold all of today's calls, so `/timecamping` files the carriers `skipped` for today, and the day reports as incomplete.
- An earlier date: ask the practitioner once in the run for a newer export from that provider, saved to the entry's `folder` (or, for Telus, the archive folder), naming the dates it must reach. Then run the import again and read the calls again. If they say no, nothing is filed for those dates: they wait at the gate.
- A date the provider can no longer supply, such as one past its log's retention window, is `skipped` with `unavailable: ` and the reason, only on the practitioner's word.

## What a result means

- Every outcome is kept, missed and voicemail too, each with its duration.
- Each call records its `provider` and the path of its `source_file`, the export it came from.
- No row means no call only on a covered date.
