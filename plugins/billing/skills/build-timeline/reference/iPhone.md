# iPhone call history

The calls on the practitioner's iPhone, read from its encrypted local backup made by Apple's **Apple Devices** app on Windows. Only an encrypted backup holds call history, and iCloud is not a source. `timecamping-data/scripts/import_iphone_calls.py` holds every reading and decryption rule, so never open a backup by hand. The backup holds the whole phone, so it stays where Apple Devices keeps it, and its decrypted contents exist only in the script's memory.

## Configuration

The `iphone` entry in `time_tracking.sources` holds:

| Key | Value |
|---|---|
| `id` | `"iphone"` |
| `type` | `"telephony"` |
| `enabled` | `true` |
| `reference` | `"build-timeline/reference/iPhone.md"` |
| `auth` | `"none"` |
| `device_id` | The iPhone's id, as `--list` prints it |
| `service` | `[{"from": "YYYY-MM-DD", "to": null}]`, from the day the practitioner began forwarding calls to the iPhone |
| `export_folder` | Optional. A folder the practitioner chose for monthly call files. Set only when the practitioner asks for them |

Once only, the practitioner installs Apple Devices from the Microsoft Store, connects the iPhone by USB cable, turns on **Encrypt local backup** and sets the backup password.

## First use

1. Run `python import_iphone_calls.py --list`. It prints each backup it finds, by device name and id, with its folder. Ask the practitioner which is the iPhone, and save that `device_id` to the entry. A backup of another device, such as an iPad, is never read.
2. Check that the iPhone's backup folder is not inside a folder that a cloud service syncs. If it is, stop and tell the practitioner: the backup would be copied off this machine.
3. Run the preview below, and check the columns and calls before anything is loaded.

## When it runs

Never on every run. The import needs the practitioner at the phone, so it runs only when a run reaches a date the iPhone serves and no loaded backup covers: a date in the iPhone's list in `uncovered_by_provider` of a `/timecamping-data` calls read. `/build-timeline`, `/triage-billing-dates` and `/bill` (through `/triage-billing-dates`) each reach such dates.

## Asking for a backup

1. If the only such date is today, ask for nothing. A backup made today cannot cover today, so `/timecamping` files the iPhone `skipped` for today, with the reason that today's calls are readable only from a backup made on a later day, and the day reports as incomplete.
2. Otherwise ask once in the run, whatever the number of dates: one backup covers every earlier date the phone still holds. Name the earliest and latest date it would cover, and say why: forwarded calls answered on the iPhone may be in no carrier's log.
3. On the practitioner's yes, ask them to connect the iPhone by USB cable and click **Back Up Now** in Apple Devices, with **Encrypt local backup** on. Then give them the password prompt and the import command below, to run in the same PowerShell tab, and read only the printed summary.
4. Load the summary's `out` with one `/timecamping-data` bulk ingest, and only when this run's summary names it.
5. Confirm the load: one `/timecamping-data` query counting the `source_fetch_log` lines with `source_name` `telus_calls:iphone` and status `fetched` or `empty` from `first_covered` to `last_covered`. When the count equals `dates_covered`, delete the bulk file, the one path this run's summary names in `out`: `Remove-Item -LiteralPath '<out>'`. Probanda wrote it, and it holds every call on the phone. When the count falls short, keep the file, load it again and confirm again. Never delete any other path.
6. Read the calls again. A date still short is reported, never asked for twice in one run.

If the practitioner says no, nothing is filed for those dates: they wait at the gate, and the run reports them as not covered by the iPhone.

## The password prompt

The backup password never reaches the conversation. Ask the practitioner to paste this into their own PowerShell tab. It asks for the password without showing it, and keeps it in that tab only:

```powershell
$env:PROBANDA_IPHONE_BACKUP_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host "iPhone backup password" -AsSecureString)))
```

Then give them the import command to run in the same tab, and read only its printed summary. When the run is done, they can clear the password from the tab with:

```powershell
$env:PROBANDA_IPHONE_BACKUP_PASSWORD = $null
```

## The preview

```
python import_iphone_calls.py --preview --timezone TZ
```

It prints `columns`, the call table's column names, and `shown`: up to 10 of the newest calls, each with its row as stored beside how it was read. It always includes a connected outgoing call and a missed incoming call when the backup holds one. Show them to the practitioner as a table beside the Recents list on the phone. Load nothing until the practitioner says they agree. A missing column, or a call read with the wrong direction or outcome, is a code fix, never a guess.

## Running it

Before the import, the practitioner clicks **Back Up Now** in Apple Devices with the iPhone connected. Run the script with the host Python (`python`; if that is the WindowsApps stub, the interpreter `COCLERK_PYTHON` names) and `--timezone` from `time_tracking.timezone`:

```
python import_iphone_calls.py --timezone TZ
```

It writes one bulk-ingest file and names its path in the summary's `out`. Load only a path that this run's summary names: a summary with no `out` wrote nothing, and any file at that path is from an earlier run. Load `out` with one `/timecamping-data` bulk ingest. Re-running is safe: rows upsert in place.

Read the outcome from the printed summary:

- `usable` false: tell the practitioner the `error` in plain words. Nothing was written. A wrong password, an unencrypted backup or no backup of the iPhone each say what to do next.
- `earliest_call` is the oldest call the phone still holds. If it is less than about three months before `backup_made`, tell the practitioner: the phone keeps a short history, and dates before it cannot be read from any later backup.
- `first_covered` and `last_covered` are the dates the backup covers: the day after the earliest call through the day before the backup was made. Both end days are left out, because each may be partial.
- `files_written`, when the entry holds `export_folder`: the monthly files this run added calls to, each `<YYYY>\<last day of month> CL iPhone re <Month YYYY>.csv` under that folder. A call already in a file stays there, so a later backup that no longer holds it removes nothing. An empty list means every call was already filed. These files are the practitioner's own records: never delete one. If the folder does not exist, the run stops with `usable` false and writes nothing.

## What a result means

- Every call is kept, FaceTime and app calls too, each with its `service`.
- An incoming call is `answered` or `missed` as the phone records it. An outgoing call is `answered` when it connected for more than 0 seconds.
- Each call records `provider: "iphone"` and its `source_file`, the backup's folder name.
- A forwarded call shows as an ordinary incoming call from the original caller, and may also be in the carrier's log.
- Today's date is never covered: a backup made today cannot hold all of today's calls.
- A forwarded call the carrier also logged is read once, as the carrier's call marked as also on the iPhone. Every read pairs them: a calls read, the day timeline and the assembly gate.
- No row means no call only on a covered date, and only if the practitioner did not remove calls from Recents.
