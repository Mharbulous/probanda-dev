#!/usr/bin/env python3
"""Read the iPhone's call history from its encrypted local backup, for
`timecamping_data__bulk_upsert`.

Design: docs/Plans/2026-11-28_iphone-call-history-import.md. This script NEVER
opens Probanda's database and never changes a file in the backup folder. It finds
the backup of the device whose id the `iphone` entry in `time_tracking.sources`
holds (`device_id`), in the Apple Devices folder (%USERPROFILE%) and the iTunes
folder (%APPDATA%). It reads the backup password from the environment variable
PROBANDA_IPHONE_BACKUP_PASSWORD, and decrypts the key bag, Manifest.db and
CallHistory.storedata in memory only: no decrypted byte is written to disk.

It writes the bulk-ingest file at BULK_FILE, which each successful run
overwrites. A run that fails leaves any earlier copy in place, so load only the
path a run's summary names in `out`. When the entry holds `export_folder`, it
also adds every call to one CSV file per month, `<YYYY>/<last day> CL iPhone re
<Month YYYY>.csv` under that folder, and never removes a call from one. It
writes no other file there. Every provider's calls go in the `telus_calls` table,
whose name is historical; each iPhone call's payload names `provider: "iphone"`
and `source_file`, the backup's folder name. Coverage lines use the source name
`telus_calls:iphone`, so they never overwrite a carrier's line for the same date.

Python has no AES, so the two AES steps (key unwrap and CBC decryption) run in
Node's built-in crypto, through pipes. Node is already on every machine Probanda
runs on: its MCP servers run on it (COCLERK_NODE names another node).

Three modes:
    --list                      the backups found, each by device name and id
    --preview                   ZCALLRECORD's columns and 10 calls as read
    (neither)                   every call, written to BULK_FILE, and a summary

Usage:
    python import_iphone_calls.py --list
    python import_iphone_calls.py --preview [--timezone TZ]
    python import_iphone_calls.py [--timezone TZ]
"""

import argparse
import calendar
import collections
import csv
import datetime
import hashlib
import json
import os
import plistlib
import sqlite3
import struct
import subprocess
import tempfile

from build_ingest import COMPACT, DEFAULT_TIMEZONE, UTC, fail, fetch_log_line, load_zone, now_utc, payload_json, source_line
from import_call_file import config_path
from import_calls import call_row, normalize_phone, write_lines

TABLE = "telus_calls"
COVERAGE_SOURCE = "telus_calls:iphone"
PROVIDER = "iphone"
PASSWORD_VARIABLE = "PROBANDA_IPHONE_BACKUP_PASSWORD"
BULK_FILE = os.path.join(tempfile.gettempdir(), "probanda-iphone-calls.jsonl")
CALL_HISTORY = ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")
APPLE_EPOCH = datetime.datetime(2001, 1, 1, tzinfo=UTC)
PREVIEW_CALLS = 10
MONTH_COLUMNS = ("date", "time", "direction", "number", "seconds", "outcome", "service", "start_utc", "apple_id", "call_id")
MONTH_NAMES = ("January", "February", "March", "April", "May", "June", "July", "August", "September",
               "October", "November", "December")
WRAP_PASSCODE = 2
CLASS_KEY_TAGS = ("CLAS", "WRAP", "WPKY", "KTYP", "PBKY")
INT_TAGS = ("CLAS", "WRAP", "KTYP", "ITER", "DPIC", "DPWT", "TYPE", "VERS")

# Reads one op byte (w = RFC 3394 unwrap, c = AES-256-CBC with a zero IV), a 32-byte
# key and the data from stdin, and writes the result to stdout. A failed unwrap
# (a wrong password) exits non-zero.
NODE_AES = r"""
const c = require('crypto'); const parts = [];
process.stdin.on('data', d => parts.push(d)).on('end', () => {
  const all = Buffer.concat(parts), op = String.fromCharCode(all[0]), key = all.subarray(1, 33), data = all.subarray(33);
  const d = op === 'w'
    ? c.createDecipheriv('id-aes256-wrap', key, Buffer.from('A6A6A6A6A6A6A6A6', 'hex'))
    : c.createDecipheriv('aes-256-cbc', key, Buffer.alloc(16));
  if (op !== 'w') d.setAutoPadding(false);
  process.stdout.write(Buffer.concat([d.update(data), d.final()]));
});
"""


class BackupError(Exception):
    """A backup that cannot be read. The summary says what to try next."""


# --- AES, in Node ---------------------------------------------------------------


def node_aes(op, key, data):
    node = os.environ.get("COCLERK_NODE") or "node"
    try:
        done = subprocess.run([node, "-e", NODE_AES], input=op + key + data, capture_output=True)
    except OSError:
        fail("cannot run %s, which decrypts the backup; Probanda's own servers need it too" % node)
    if done.returncode != 0:
        if op == b"w":
            raise BackupError("the backup password is wrong: a key in the backup would not unwrap with it")
        fail("node could not decrypt the backup: %s" % done.stderr.decode("utf-8", "replace").strip()[-300:])
    return done.stdout


def decrypt_cbc(key, data):
    """AES-256-CBC with a zero IV, its PKCS7 padding removed when present."""
    plain = node_aes(b"c", key, data)
    pad = plain[-1] if plain else 0
    if 1 <= pad <= 16 and plain[-pad:] == bytes([pad]) * pad:
        plain = plain[:-pad]
    return plain


# --- the key bag ----------------------------------------------------------------


def parse_keybag(blob):
    """(the key bag's own attributes, {protection class: its class key's tags})."""
    attrs, classes, current = {}, {}, None
    at = 0
    while at + 8 <= len(blob):
        tag = blob[at:at + 4].decode("ascii", "replace")
        length = struct.unpack(">I", blob[at + 4:at + 8])[0]
        value = blob[at + 8:at + 8 + length]
        at += 8 + length
        if tag in INT_TAGS and length == 4:
            value = struct.unpack(">I", value)[0]
        if tag == "UUID":
            if "UUID" not in attrs:
                attrs["UUID"] = value
                continue
            if current and "CLAS" in current:
                classes[current["CLAS"]] = current
            current = {"UUID": value}
        elif tag in CLASS_KEY_TAGS and current is not None:
            current[tag] = value
        else:
            attrs[tag] = value
    if current and "CLAS" in current:
        classes[current["CLAS"]] = current
    return attrs, classes


class Keybag:
    def __init__(self, blob, password):
        self.attrs, self.classes = parse_keybag(blob)
        secret = password.encode("utf-8")
        if "DPSL" in self.attrs:
            secret = hashlib.pbkdf2_hmac("sha256", secret, self.attrs["DPSL"], self.attrs["DPIC"], 32)
        self.passcode_key = hashlib.pbkdf2_hmac("sha1", secret, self.attrs["SALT"], self.attrs["ITER"], 32)
        self.unwrapped = {}

    def class_key(self, protection_class):
        if protection_class not in self.unwrapped:
            entry = self.classes.get(protection_class)
            if not entry or not entry.get("WRAP", 0) & WRAP_PASSCODE or "WPKY" not in entry:
                raise BackupError("the key bag holds no password-wrapped key for protection class %d" % protection_class)
            self.unwrapped[protection_class] = node_aes(b"w", self.passcode_key, entry["WPKY"])
        return self.unwrapped[protection_class]

    def unwrap(self, protection_class, wrapped):
        return node_aes(b"w", self.class_key(protection_class), wrapped)


# --- finding the backup ---------------------------------------------------------


def backup_roots():
    profile = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    roaming = os.environ.get("APPDATA") or os.path.join(profile, "AppData", "Roaming")
    return [os.path.join(profile, "Apple", "MobileSync", "Backup"),
            os.path.join(roaming, "Apple Computer", "MobileSync", "Backup")]


def read_plist(path):
    try:
        with open(path, "rb") as fh:
            return plistlib.load(fh)
    except (OSError, plistlib.InvalidFileException, ValueError):
        return None


def backups():
    """Every backup folder with a readable Info.plist, newest first."""
    found = []
    for root in backup_roots():
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root)):
            folder = os.path.join(root, name)
            info = read_plist(os.path.join(folder, "Info.plist"))
            if not isinstance(info, dict) or not info.get("Unique Identifier"):
                continue
            made = info.get("Last Backup Date")
            found.append({
                "folder": folder,
                "device_name": info.get("Device Name", ""),
                "device_id": str(info["Unique Identifier"]).lower(),
                "product": info.get("Product Type", ""),
                "made": made.replace(tzinfo=UTC) if isinstance(made, datetime.datetime) else None,
            })
    return sorted(found, key=lambda b: b["made"] or APPLE_EPOCH, reverse=True)


def iphone_entry():
    """The `iphone` entry in time_tracking.sources, which must hold `device_id`."""
    path = config_path()
    try:
        with open(path, encoding="utf-8") as fh:
            config = json.load(fh)
    except (OSError, ValueError):
        fail("cannot read %s" % path)
    sources = (config.get("time_tracking") or {}).get("sources") or []
    entry = next((s for s in sources if isinstance(s, dict) and s.get("id") == PROVIDER), None)
    if entry is None or not entry.get("device_id"):
        fail("the %r entry in time_tracking.sources has no `device_id`; run --list and save the iPhone's id" % PROVIDER)
    return entry


def chosen_backup(entry):
    wanted = str(entry["device_id"]).lower()
    match = next((b for b in backups() if b["device_id"] == wanted), None)
    if match is None:
        raise BackupError("no backup of device %s was found; back the iPhone up in Apple Devices first" % wanted)
    if match["made"] is None:
        raise BackupError("the backup's Info.plist has no Last Backup Date")
    return match


# --- decrypting in memory -------------------------------------------------------


def open_memory_db(data):
    """A read-only connection to SQLite bytes held in memory. The header is marked
    rollback-journal, because an in-memory database cannot be in WAL mode."""
    data = bytearray(data)
    if len(data) > 19:
        data[18] = data[19] = 1
    con = sqlite3.connect(":memory:")
    con.deserialize(bytes(data))
    return con


def apply_wal(db, wal):
    """The database as of the WAL's last commit, built in memory: each committed
    frame's page replaces that page. Frames from an older WAL generation (other
    salts) and frames after the last commit are left out."""
    if len(wal) < 32:
        return db
    magic, _, page_size, _, salt1, salt2 = struct.unpack(">6I", wal[:24])
    if magic not in (0x377F0682, 0x377F0683):
        return db
    pending, committed, pages = {}, {}, None
    at = 32
    while at + 24 + page_size <= len(wal):
        number, commit, s1, s2 = struct.unpack(">4I", wal[at:at + 16])
        if (s1, s2) != (salt1, salt2):
            break
        pending[number] = wal[at + 24:at + 24 + page_size]
        if commit:
            committed.update(pending)
            pending, pages = {}, commit
        at += 24 + page_size
    if pages is None:
        return db
    out = bytearray(db[:pages * page_size].ljust(pages * page_size, b"\0"))
    for number, page in committed.items():
        if number <= pages:
            out[(number - 1) * page_size:number * page_size] = page
    return bytes(out)


def read_backup_file(folder, keybag, manifest, domain, path):
    """One file of the backup, decrypted, or None when the backup does not hold it."""
    found = manifest.execute("SELECT fileID, file FROM Files WHERE domain = ? AND relativePath = ?",
                             (domain, path)).fetchone()
    if found is None:
        return None
    file_id, blob = found
    archive = plistlib.loads(blob)
    objects = archive["$objects"]
    record = objects[archive["$top"]["root"].data] if "$top" in archive else objects[1]
    key_object = record["EncryptionKey"]
    if isinstance(key_object, plistlib.UID):
        key_object = objects[key_object.data]
    wrapped = key_object["NS.data"] if isinstance(key_object, dict) else key_object
    key = keybag.unwrap(record["ProtectionClass"], wrapped[4:])
    try:
        with open(os.path.join(folder, file_id[:2], file_id), "rb") as fh:
            encrypted = fh.read()
    except OSError:
        raise BackupError("the backup lists %s but its file %s is missing" % (path, file_id))
    plain = decrypt_cbc(key, encrypted)
    size = record.get("Size")
    return plain[:size] if isinstance(size, int) and size <= len(plain) else plain


def call_history(backup, password):
    """The backup's call history as an in-memory SQLite connection."""
    folder = backup["folder"]
    manifest_plist = read_plist(os.path.join(folder, "Manifest.plist"))
    if not isinstance(manifest_plist, dict):
        raise BackupError("the backup has no readable Manifest.plist")
    if not manifest_plist.get("IsEncrypted"):
        raise BackupError("the backup is not encrypted, so it holds no call history; "
                          "turn on Encrypt local backup in Apple Devices and back up again")
    keybag = Keybag(manifest_plist["BackupKeyBag"], password)
    manifest_key = manifest_plist["ManifestKey"]
    manifest_class = struct.unpack("<I", manifest_key[:4])[0]
    key = keybag.unwrap(manifest_class, manifest_key[4:])
    try:
        with open(os.path.join(folder, "Manifest.db"), "rb") as fh:
            manifest = open_memory_db(decrypt_cbc(key, fh.read()))
    except OSError:
        raise BackupError("the backup has no Manifest.db")
    try:
        manifest.execute("SELECT 1 FROM Files LIMIT 1")
    except sqlite3.DatabaseError:
        raise BackupError("Manifest.db did not decrypt to a database")
    db = read_backup_file(folder, keybag, manifest, *CALL_HISTORY)
    if db is None:
        raise BackupError("the backup holds no call history")
    wal = read_backup_file(folder, keybag, manifest, CALL_HISTORY[0], CALL_HISTORY[1] + "-wal")
    return open_memory_db(apply_wal(db, wal) if wal else db)


# --- calls ----------------------------------------------------------------------


def text(value):
    return value.decode("utf-8", "replace") if isinstance(value, bytes) else ("" if value is None else str(value))


def read_calls(con, zone):
    """Every ZCALLRECORD row as a call. The outcome rule differs by direction: an
    incoming call is answered when ZANSWERED says so, an outgoing one when it
    connected for more than 0 seconds."""
    con.row_factory = sqlite3.Row
    calls = []
    for row in con.execute("SELECT * FROM ZCALLRECORD ORDER BY ZDATE"):
        start = (APPLE_EPOCH + datetime.timedelta(seconds=float(row["ZDATE"]))).astimezone(zone)
        seconds = int(round(float(row["ZDURATION"] or 0)))
        outgoing = bool(row["ZORIGINATED"])
        answered = seconds > 0 if outgoing else bool(row["ZANSWERED"])
        address = text(row["ZADDRESS"]).strip()
        if "@" in address:
            phone, flags = address.lower(), {"unnormalized": True}
        else:
            phone, flags = normalize_phone(address)
        calls.append({
            "kind": PROVIDER,
            "extension": None,
            "direction": "Outgoing" if outgoing else "Incoming",
            "phone": phone,
            "flags": flags,
            "day": start.date(),
            "at": start.time().replace(microsecond=0, tzinfo=None),
            "seconds": seconds,
            "name": "",
            "action": "",
            "result": "answered" if answered else "missed",
            "description": "",
            "service": text(row["ZSERVICE_PROVIDER"]),
            "apple_id": text(row["ZUNIQUE_ID"]),
            "raw": {key: text(row[key]) if isinstance(row[key], bytes) else row[key] for key in row.keys()},
        })
    return calls


def with_ids(calls):
    """(native_id, call). The Telus id with `i` in place of `c`; same-minute calls
    are ordered by duration, longest first, and the rest take #2, #3."""
    groups = collections.OrderedDict()
    for call in calls:
        key = "i%sT%s%s" % (call["day"].isoformat(), call["at"].strftime("%H:%M"), call["phone"])
        groups.setdefault(key, []).append(call)
    out = []
    for key, group in groups.items():
        for ordinal, call in enumerate(sorted(group, key=lambda c: -c["seconds"]), 1):
            out.append((key if ordinal == 1 else "%s#%d" % (key, ordinal), call))
    return out


def covered_dates(calls, made_on):
    """The day after the earliest call through the day before the backup was made.
    Both end days may be partial, so neither is covered."""
    if not calls:
        return []
    first = min(c["day"] for c in calls) + datetime.timedelta(days=1)
    last = made_on - datetime.timedelta(days=1)
    return [first + datetime.timedelta(days=i) for i in range((last - first).days + 1)]


def file_row(native_id, call, source_file, fetched_at, zone):
    row = call_row(native_id, call, zone, fetched_at)
    payload = json.loads(row["raw_payload"])
    payload.update({"provider": PROVIDER, "source_file": source_file,
                    "service": call["service"], "apple_id": call["apple_id"]})
    row["raw_payload"] = payload_json(payload)
    return row


# --- month files ----------------------------------------------------------------


def month_path(folder, month):
    """<folder>/<YYYY>/<YYYY-MM-DD> CL iPhone re <Month YYYY>.csv, dated the month's
    last day, so a month's file keeps one name for good."""
    year, number = int(month[:4]), int(month[5:7])
    last = datetime.date(year, number, calendar.monthrange(year, number)[1])
    title = "%s %d" % (MONTH_NAMES[number - 1], year)
    return os.path.join(folder, "%04d" % year, "%s CL iPhone re %s.csv" % (last.isoformat(), title))


def month_line(native_id, call, row):
    return {"date": call["day"].isoformat(), "time": call["at"].strftime("%H:%M:%S"),
            "direction": call["direction"], "number": call["phone"], "seconds": str(call["seconds"]),
            "outcome": call["result"], "service": call["service"], "start_utc": row["start_ts"],
            "apple_id": call["apple_id"], "call_id": native_id}


def read_month(path):
    """The calls already in a month file, by call_id; none when there is no file."""
    try:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            return {line["call_id"]: line for line in csv.DictReader(fh)}
    except FileNotFoundError:
        return {}


def write_months(folder, lines):
    """Adds this backup's calls to each month's file. A call already in a file stays
    there even when this backup no longer holds it, because the phone drops its
    oldest calls. A file is written only when its calls change. Returns the paths
    written."""
    months = collections.defaultdict(dict)
    for line in lines:
        months[line["date"][:7]][line["call_id"]] = line
    written = []
    for month in sorted(months):
        path = month_path(folder, month)
        before = read_month(path)
        after = dict(before, **months[month])
        if after == before:
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8-sig", newline="") as fh:
            out = csv.DictWriter(fh, fieldnames=MONTH_COLUMNS)
            out.writeheader()
            out.writerows(sorted(after.values(), key=lambda l: (l["start_utc"], l["call_id"])))
        written.append(path)
    return written


# --- modes ----------------------------------------------------------------------


def list_backups():
    return {"backups": [{"device_name": b["device_name"], "device_id": b["device_id"], "product": b["product"],
                         "made": b["made"].isoformat() if b["made"] else None,
                         "folder": b["folder"]} for b in backups()]}


def preview(con, calls):
    columns = [r[1] for r in con.execute("PRAGMA table_info(ZCALLRECORD)")]
    newest = list(reversed(calls))
    wanted = [next((c for c in newest if c["direction"] == "Outgoing" and c["result"] == "answered"), None),
              next((c for c in newest if c["direction"] == "Incoming" and c["result"] == "missed"), None)]
    shown = [c for c in wanted if c]
    shown += [c for c in newest if all(c is not s for s in shown)][:PREVIEW_CALLS - len(shown)]
    shown.sort(key=lambda c: (c["day"], c["at"]), reverse=True)
    return {
        "columns": columns,
        "calls": len(calls),
        "shown": [{
            "row": c["raw"],
            "read_as": {"date": c["day"].isoformat(), "time": c["at"].strftime("%H:%M:%S"),
                        "direction": c["direction"], "number": c["phone"], "duration_seconds": c["seconds"],
                        "outcome": c["result"], "service": c["service"]},
        } for c in shown],
    }


def run(args):
    if args.list:
        return list_backups()
    zone = load_zone(args.timezone)
    password = os.environ.get(PASSWORD_VARIABLE)
    if not password:
        fail("%s is not set in this terminal; paste the password prompt first" % PASSWORD_VARIABLE)
    entry = iphone_entry()
    export_folder = entry.get("export_folder")
    if export_folder and not args.preview and not os.path.isdir(export_folder):
        return {"usable": False, "error": "the export folder %s does not exist; create it or correct "
                                          "`export_folder` in the iphone entry" % export_folder}
    try:
        backup = chosen_backup(entry)
        con = call_history(backup, password)
        calls = read_calls(con, zone)
    except (BackupError, sqlite3.DatabaseError, KeyError) as exc:
        return {"usable": False, "error": str(exc)}
    if args.preview:
        return dict(preview(con, calls), usable=True, device_name=backup["device_name"])

    fetched_at = now_utc()
    source_file = os.path.basename(backup["folder"])
    made_on = backup["made"].astimezone(zone).date()
    identified = with_ids(calls)
    rows = {native_id: file_row(native_id, call, source_file, fetched_at, zone) for native_id, call in identified}
    covered = covered_dates(calls, made_on)
    per_day = collections.Counter(row["local_date"] for row in rows.values())
    lines = [source_line(TABLE, rows[native_id]) for native_id in sorted(rows)]
    for day in (d.isoformat() for d in covered):
        lines.append(fetch_log_line(COVERAGE_SOURCE, day, "fetched" if per_day[day] else "empty", per_day[day]))
    write_lines(BULK_FILE, lines)
    exported = {}
    if export_folder:
        month_lines = [month_line(native_id, call, rows[native_id]) for native_id, call in identified]
        exported = {"export_folder": export_folder, "files_written": write_months(export_folder, month_lines)}
    return dict(exported, **{
        "usable": True,
        "table": TABLE,
        "provider": PROVIDER,
        "out": BULK_FILE,
        "device_name": backup["device_name"],
        "source_file": source_file,
        "backup_made": made_on.isoformat(),
        "earliest_call": min(c["day"] for c in calls).isoformat() if calls else None,
        "rows_kept": len(rows),
        "dates_covered": len(covered),
        "first_covered": covered[0].isoformat() if covered else None,
        "last_covered": covered[-1].isoformat() if covered else None,
    })


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--list", action="store_true")
    mode.add_argument("--preview", action="store_true")
    parser.add_argument("--timezone", default=DEFAULT_TIMEZONE)
    print(json.dumps(run(parser.parse_args(argv)), **COMPACT, default=str))


if __name__ == "__main__":
    main()
