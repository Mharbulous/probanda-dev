# iPhone call history as call evidence: design

Status: approved by the developer, 2026-11-28. Build decision: later, after phase 1 of the any-provider design lands and that design states the two requirements listed under Open. The four choices below (source, cadence, matching, storage) were each agreed with the developer in conversation on 2026-11-28.

Revised 2026-11-28: phase 1 landed with one call table, `telus_calls`, and service dates in each registry entry. Read `phone_calls` as `telus_calls`, `phone_services` as the entry's `service` list, and `phone_calls:iphone` as `telus_calls:iphone`. The import script, its tests and `build-timeline/reference/iPhone.md` are built. AES runs in Node's built-in `crypto`.

`docs/Plans/2026-11-28_call-log-any-provider-design.md` is the source for the call table (`phone_calls`, with `provider` and `source_file`), the service-dates table (`phone_services`) and the calls tool's split of `uncovered_dates` into `missing_dates` and `no_provider_dates`. This document adds the iPhone as one more provider on that base and says only what is different about it.

## Why

The developer forwards incoming business calls to their personal iPhone. A forwarded call the developer answers may appear in no carrier log, or in the carrier log with nothing to say it was answered. Billing review must see those calls, and must know which dates the iPhone has not been read for.

## Source

An encrypted local backup of the iPhone, made by Apple's **Apple Devices** app on Windows. Apple lists call history among the things only an encrypted backup holds ([About encrypted backups](https://support.apple.com/en-us/108353)). iCloud is not a source: Apple shows synced call history only on an iPhone, iPad, Mac or Apple Vision Pro, and iCloud for Windows does not sync it ([Sync Phone and FaceTime data with iCloud](https://support.apple.com/guide/icloud/icloud-phone-facetime-mmc2662aa6e0/icloud)). A paid export tool (iMazing) was considered and not chosen.

The call log is the SQLite database `CallHistory.storedata` (domain `HomeDomain`, path `Library/CallHistoryDB/`), table `ZCALLRECORD`. The import reads, per call:

| Column | Meaning | Becomes |
|---|---|---|
| `ZDATE` | Start, in seconds since 2001-01-01 UTC | `start_ts`, and `local_date` in `time_tracking.timezone` |
| `ZDURATION` | Seconds connected | `duration_seconds`, `end_ts` |
| `ZORIGINATED` | 1 outgoing, 0 incoming | `direction` |
| `ZANSWERED` | Answered or not, on an incoming call | `action_result` (`answered`, `missed`). An outgoing call is `answered` when `ZDURATION > 0`, because the flag is described for incoming calls only |
| `ZADDRESS` | The other party's number | `phone_number`, normalized as `import_calls.py` does |
| `ZSERVICE_PROVIDER` | Phone, FaceTime or an app's calls | `raw_payload.service`. Every service is kept, as Telus keeps every outcome |
| `ZUNIQUE_ID` | Apple's id for the call | `raw_payload.apple_id` |

These column names come from forensic references, not from Apple. The first real backup confirms them before anything is loaded (see Checks).

Nothing documented marks a call as forwarded. A forwarded call is expected to show as an ordinary incoming call from the original caller.

## Steps

The import runs when billing needs it: when `/bill`, `/triage-billing-dates` or `/build-timeline` reaches a date inside the iPhone's service dates that the iPhone import does not cover. That step then asks the practitioner to:

1. Connect the iPhone by USB cable and click **Back Up Now** in Apple Devices, with "Encrypt local backup" on.
2. Paste a masked password prompt into their own PowerShell tab, which puts the backup password in an environment variable of that tab only. The model never sees the password. The prompt's exact text ships in the call-log reference under `build-timeline/reference/`, so the step relies on no skill outside the plugin.
3. Run the import command it is given in the same tab. The model reads only the printed summary.

Then the model loads the import's output with one `timecamping_data__bulk_upsert`.

Once only, the practitioner installs Apple Devices from the Microsoft Store and sets the backup password.

If the first backup shows a history shorter than about three months, a weekly backup reminder is added then. It is not built before.

## The import

A new script, `source/skills/timecamping-data/scripts/import_iphone_calls.py`, beside `import_calls.py`. Like it, the script never opens Probanda's database and never changes a file in the backup folder. It:

- finds the backup of the iPhone whose device id its `iphone` entry in `time_tracking.sources` holds, looking in both the Apple Devices folder (under `%USERPROFILE%`) and the iTunes folder (under `%APPDATA%`). On the first run it lists the backups it finds, each by device name, and the practitioner picks the iPhone, whose id is then saved to the entry. A backup of another device, such as an iPad, is never read
- reads the backup's key bag with the password from the environment variable, decrypts `Manifest.db`, finds `CallHistory.storedata` in it and decrypts that file, all in memory
- writes `phone_calls` rows with `provider: "iphone"` and `source_file` set to the backup's folder name, then one `source_fetch_log` line per covered date with `source_name` `phone_calls:iphone`, and prints a JSON summary. The per-provider name keeps the iPhone's coverage row and the carrier's coverage row for one date from overwriting each other, since `source_fetch_log` upserts on `(source_name, local_date)`

`native_id` is `i{date}T{time}{phone}`, the Telus form with `i` in place of `c`. The iPhone twin of a forwarded Telus call then never collides with it, and the local time still sits at characters 13 to 17, where the calls tool reads it. Same-minute calls take `#2`, `#3`, as Telus's do.

Standard library first. Python has PBKDF2, SQLite and binary plists, but no AES. The build picks the smallest way to add AES (a small vendored pure-Python AES, or the decryption step in Node, whose `crypto` module has AES) and measures its speed on the first real backup.

## Coverage rule

A backup covers each date from the day after its earliest call through the day before the backup was made. Both end days are left uncovered on purpose. The phone drops its oldest calls first, so the earliest day may be partial, and calls go on after the backup is made, so the backup's own day is partial. This is stricter than the any-provider rule (first call's date to last call's date), because an iPhone backup's ends are known to be partial.

The iPhone gets a `phone_services` row from the day forwarding began, with no end. Within that row a date the iPhone import does not cover is a `missing_dates` gap, never a day with no calls. Before that row's start date the iPhone is not required. The calls tool and the assembly gate read the iPhone's coverage from the `phone_calls:iphone` rows, and only for dates inside its `phone_services` row. A carrier sharing `phone_calls` needs its own per-provider name too, which the any-provider design must state (see Open).

Today's date is never asked for. A backup made today cannot cover it, so the step files the iPhone for today as `skipped`, with the reason that today's calls are readable from a backup made on a later day. The day then proceeds, and it still reports as incomplete. An earlier uncovered date asks for one backup, once per run.

The rule assumes the practitioner does not delete calls from the phone's Recents list. A deleted call is not in the backup.

## Matching rule

A call forwarded to the iPhone may also be in the carrier's log. Pairing happens each time calls are read, never at import, so the order of imports does not matter. An `iphone` incoming call is the twin of a carrier call that is incoming, or that has no recorded direction (as on calls read only from a Telus daily file), when:

- the numbers match on their last 10 digits, or both calls have no number (a withheld caller), in which case the pair is also flagged for the practitioner
- the starts are within 2 minutes of each other
- the durations differ by 60 seconds or less

A paired call is shown once, as the carrier's row marked as also on the iPhone. When two carrier calls could each be the twin, the nearest start wins. When they are equally near, both are shown and flagged for the practitioner. An outgoing iPhone call, or one with no carrier twin, is shown as itself. The same rule applies in `timecamping_data__calls` and in the day timeline (`/build-timeline`, `/time-sorting` and the assembly gate's reading of calls).

Pairing relies on a carrier row merged from several legs keeping the inbound leg's caller number and direction, never the forward leg to the iPhone's own number (see Open).

The 2-minute and 60-second limits are estimates. They are tested before release (see Checks).

## Privacy

The backup holds the whole phone, so it holds client information, and under Commandment 3 it stays on the developer's machine. It stays where Apple Devices puts it, encrypted, and Apple Devices replaces it on each backup. The decrypted `CallHistory.storedata` exists only in the import's memory and is never written to disk. The one file the import writes is the bulk-ingest file, at one fixed path in a temporary folder, overwritten on each run. The skill step deletes it once a re-read of `source_fetch_log` confirms the load. Probanda creates that file, and that delete still needs a ruling in `source/file-ops.json` when the step is built. The import never deletes the file: a successful run overwrites it, and a run that fails leaves any earlier copy in place (decided by the developer, 2026-11-28). The load step reads only the path a run's summary names. The calls then live only in the local timecamping database, beside the Telus calls. On the first run the skill checks that the backup folder is not inside a folder that a cloud service syncs, and stops if it is.

Revised 2026-11-29: at the developer's request, the import also files every call in monthly CSV files when the `iphone` entry holds `export_folder`, a folder the practitioner chose (code `CL`, dated the month's last day, under a year folder). A month file only gains calls, because the phone drops its oldest ones. This writes call records where the practitioner tells Probanda to. A cloud-synced folder is used only once Commandment 3 allows it (the developer's change, 2026-11-29). The decrypted backup and the bulk file are unchanged.

Personal calls are imported too. A calls read for one matter leaves out any number that matches no contact on that matter. A calls read with no matter returns every call, personal ones included, as it does for Telus calls today.

## Release

The import needs `phone_calls` and `phone_services` from the any-provider design, phase 1, so it is built after that lands. On its own it adds a provider, a script and the pairing in the calls read, with no schema change beyond phase 1's. It is still a minor release under the version rule in `CLAUDE.md`: an old copy reading `phone_calls` after iPhone rows land would show them unpaired, so an old copy and a new copy cannot safely share the data.

## Checks

- **Columns:** on the first real backup, the import's `--preview` prints the `ZCALLRECORD` column names and 10 calls as read, beside the developer's Recents list on the phone. Nothing loads until they agree. The preview includes a connected outgoing call and a missed incoming call, to confirm the outcome rule for each direction.
- **Rogers merge:** on the first Rogers load, a forwarded call's merged row is checked to hold the caller's number and the incoming direction.
- **Depth:** the summary prints the earliest call's date, which decides whether a weekly reminder is added.
- **Pairing:** if the backup reaches before 2026-08-31, the pairing rule runs against the Telus calls for those dates, and the developer checks a sample of pairs and non-pairs. The limits are adjusted there, before release.
- **Coverage:** a date inside the iPhone's service dates with no backup reports in `missing_dates`. A test covers this.
- **Tests:** unit tests on a synthetic encrypted backup built in the test, never a real one (Commandment 3).

## Settled

- **The day forwarding to the iPhone began:** no earlier than 2026-10-01, the developer's earliest possible day (2026-11-29). The iPhone entry's `service` is `[{"from": "2026-10-01", "to": null}]`.

The two requirements on the any-provider design are stated there (decisions 3 and 7, 2026-11-29). The matching rule is built in `timecamping_data__calls` (`source/lawyer/mcp/src/timecamping/calls.ts`) and in `splice.sql`, and `/build-timeline` takes the day's calls from the calls read, so `/time-sorting` sees them paired.
