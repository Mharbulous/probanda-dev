"""Tests for scripts/import_iphone_calls.py -- a synthetic encrypted backup built
in each test, never a real one (Commandment 3), and no database.

Run from the repo root:
    python -m unittest source/skills/timecamping-data/tests/test_import_iphone_calls.py
"""

import csv
import datetime
import hashlib
import json
import os
import plistlib
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zoneinfo import ZoneInfo

SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts" / "import_iphone_calls.py"

PASSWORD = "synthetic-pass"
IPHONE_ID = "00008110-000A1B2C3D4E5F60"
IPAD_ID = "00008027-000F1E2D3C4B5A69"
APPLE_EPOCH = datetime.datetime(2001, 1, 1, tzinfo=datetime.timezone.utc)
UTC = datetime.timezone.utc
CALLS_PATH = "Library/CallHistoryDB/CallHistory.storedata"

NODE_ENCRYPT = r"""
const c = require('crypto'); const parts = [];
process.stdin.on('data', d => parts.push(d)).on('end', () => {
  const all = Buffer.concat(parts), op = String.fromCharCode(all[0]), key = all.subarray(1, 33), data = all.subarray(33);
  const e = op === 'w'
    ? c.createCipheriv('id-aes256-wrap', key, Buffer.from('A6A6A6A6A6A6A6A6', 'hex'))
    : c.createCipheriv('aes-256-cbc', key, Buffer.alloc(16));
  process.stdout.write(Buffer.concat([e.update(data), e.final()]));
});
"""


def encrypt(op, key, data):
    return subprocess.run(["node", "-e", NODE_ENCRYPT], input=op + key + data, capture_output=True, check=True).stdout


def tlv(tag, value):
    if isinstance(value, int):
        value = struct.pack(">I", value)
    return tag.encode("ascii") + struct.pack(">I", len(value)) + value


def apple_seconds(when):
    return (when - APPLE_EPOCH).total_seconds()


def call_db(path, calls, wal_calls=()):
    """A ZCALLRECORD database at `path`; `wal_calls` stay in its WAL, uncheckpointed.
    Returns (main bytes, WAL bytes or None)."""
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA wal_autocheckpoint=0")
    con.execute("CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZDATE TIMESTAMP, ZDURATION FLOAT, "
                "ZORIGINATED INTEGER, ZANSWERED INTEGER, ZADDRESS VARCHAR, ZSERVICE_PROVIDER VARCHAR, ZUNIQUE_ID VARCHAR)")
    con.commit()
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    def insert(rows):
        for when, duration, originated, answered, address, uid in rows:
            con.execute("INSERT INTO ZCALLRECORD (ZDATE, ZDURATION, ZORIGINATED, ZANSWERED, ZADDRESS, "
                        "ZSERVICE_PROVIDER, ZUNIQUE_ID) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (apple_seconds(when), duration, originated, answered, address, "com.apple.Telephony", uid))
        con.commit()

    insert(calls)
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    insert(wal_calls)
    main = Path(path).read_bytes()
    wal_path = Path(str(path) + "-wal")
    wal = wal_path.read_bytes() if wal_path.exists() and wal_path.stat().st_size else None
    con.close()
    return main, wal


def make_backup(root, scratch, device_id, device_name, made, calls, wal_calls=(), password=PASSWORD):
    """A synthetic encrypted backup of one device under `root`, shaped as Apple
    Devices writes one: Info.plist, Manifest.plist with a key bag, an encrypted
    Manifest.db, and the encrypted call history at its file id."""
    folder = Path(root) / device_id
    folder.mkdir(parents=True)
    dpsl, salt = b"d" * 20, b"s" * 20
    passcode_key = hashlib.pbkdf2_hmac("sha1", hashlib.pbkdf2_hmac("sha256", password.encode(), dpsl, 5, 32), salt, 5, 32)
    class_keys = {3: os.urandom(32), 4: os.urandom(32)}
    keybag = tlv("VERS", 4) + tlv("TYPE", 1) + tlv("UUID", os.urandom(16)) + tlv("HMCK", os.urandom(40))
    keybag += tlv("WRAP", 0) + tlv("SALT", salt) + tlv("ITER", 5) + tlv("DPWT", 1) + tlv("DPIC", 5) + tlv("DPSL", dpsl)
    for clas, key in class_keys.items():
        keybag += tlv("UUID", os.urandom(16)) + tlv("CLAS", clas) + tlv("WRAP", 2) + tlv("KTYP", 0)
        keybag += tlv("WPKY", encrypt(b"w", passcode_key, key))

    def file_record(clas, size):
        file_key = os.urandom(32)
        wrapped = struct.pack("<I", clas) + encrypt(b"w", class_keys[clas], file_key)
        archive = {"$version": 100000, "$archiver": "NSKeyedArchiver", "$top": {"root": plistlib.UID(1)},
                   "$objects": ["$null", {"ProtectionClass": clas, "Size": size, "EncryptionKey": plistlib.UID(2)},
                                {"NS.data": wrapped}]}
        return file_key, plistlib.dumps(archive, fmt=plistlib.FMT_BINARY)

    main, wal = call_db(Path(scratch) / (device_id + ".storedata"), calls, wal_calls)
    manifest_path = Path(scratch) / (device_id + "-manifest.db")
    manifest = sqlite3.connect(manifest_path)
    manifest.execute("CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB)")
    for path, data in ((CALLS_PATH, main), (CALLS_PATH + "-wal", wal)):
        if data is None:
            continue
        file_id = hashlib.sha1(("HomeDomain-" + path).encode()).hexdigest()
        file_key, record = file_record(4, len(data))
        manifest.execute("INSERT INTO Files VALUES (?, 'HomeDomain', ?, 1, ?)", (file_id, path, record))
        (folder / file_id[:2]).mkdir(exist_ok=True)
        (folder / file_id[:2] / file_id).write_bytes(encrypt(b"c", file_key, data))
    manifest.commit()
    manifest.close()

    manifest_key = os.urandom(32)
    (folder / "Manifest.db").write_bytes(encrypt(b"c", manifest_key, manifest_path.read_bytes()))
    with open(folder / "Manifest.plist", "wb") as fh:
        plistlib.dump({"BackupKeyBag": keybag, "IsEncrypted": True,
                       "ManifestKey": struct.pack("<I", 3) + encrypt(b"w", class_keys[3], manifest_key)},
                      fh, fmt=plistlib.FMT_BINARY)
    with open(folder / "Info.plist", "wb") as fh:
        plistlib.dump({"Device Name": device_name, "Unique Identifier": device_id.upper(),
                       "Product Type": "iPhone14,2", "Last Backup Date": made.replace(tzinfo=None)}, fh)
    return folder


def at(text):
    """A Vancouver wall-clock time as UTC, by the machine's own timezone database."""
    zone = ZoneInfo("America/Vancouver")
    return datetime.datetime.fromisoformat(text).replace(tzinfo=zone).astimezone(UTC)


CALLS = [
    # when, ZDURATION, ZORIGINATED, ZANSWERED, ZADDRESS, ZUNIQUE_ID
    (at("2026-11-20T16:00:00"), 30.0, 0, 1, "6045550199", "A-0"),        # earliest day: left uncovered
    (at("2026-11-23T09:15:10"), 125.4, 0, 1, "(604) 555-0101", "A-1"),   # incoming answered
    (at("2026-11-23T09:15:40"), 12.0, 0, 1, "604-555-0101", "A-2"),      # same minute, shorter: #2
    (at("2026-11-23T11:02:00"), 0.0, 0, 0, "16045550102", "A-3"),        # incoming missed
    (at("2026-11-24T14:30:00"), 300.0, 1, 0, "+1 604 555 0103", "A-4"),  # outgoing connected, ZANSWERED 0
    (at("2026-11-24T15:00:00"), 0.0, 1, 1, "6045550104", "A-5"),         # outgoing not connected
    (at("2026-11-26T08:00:00"), 0.0, 0, 0, "", "A-6"),                   # withheld caller
]
MADE = at("2026-11-27T20:00:00")


class ImportIphoneCallsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.profile = self.dir / "profile"
        self.roaming = self.dir / "roaming"
        self.temp = self.dir / "temp"
        self.scratch = self.dir / "scratch"
        for d in (self.profile, self.roaming, self.temp, self.scratch):
            d.mkdir()
        self.apple_devices = self.profile / "Apple" / "MobileSync" / "Backup"
        self.itunes = self.roaming / "Apple Computer" / "MobileSync" / "Backup"
        self.config = self.dir / "probanda.json"
        self.write_config(IPHONE_ID)
        self.bulk = self.temp / "probanda-iphone-calls.jsonl"

    def write_config(self, device_id, export_folder=None):
        entry = {"id": "iphone", "type": "telephony", "auth": "none"}
        if device_id:
            entry["device_id"] = device_id
        if export_folder:
            entry["export_folder"] = str(export_folder)
        self.config.write_text(json.dumps({"time_tracking": {"sources": [entry]}}), encoding="utf-8")

    def run_script(self, *args, password=PASSWORD):
        env = dict(os.environ, USERPROFILE=str(self.profile), APPDATA=str(self.roaming), TEMP=str(self.temp),
                   TMP=str(self.temp), TMPDIR=str(self.temp), COCLERK_CONFIG_PATH=str(self.config))
        env.pop("PROBANDA_IPHONE_BACKUP_PASSWORD", None)
        if password is not None:
            env["PROBANDA_IPHONE_BACKUP_PASSWORD"] = password
        done = subprocess.run([sys.executable, str(SCRIPT), "--timezone", "America/Vancouver", *args],
                              capture_output=True, text=True, env=env)
        return done

    def summary(self, *args, **kwargs):
        done = self.run_script(*args, **kwargs)
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def bulk_lines(self):
        return [json.loads(line) for line in self.bulk.read_text(encoding="utf-8").splitlines()]

    def iphone_and_ipad(self, **kwargs):
        make_backup(self.apple_devices, self.scratch, IPHONE_ID, "Work iPhone", MADE, CALLS, **kwargs)
        make_backup(self.itunes, self.scratch, IPAD_ID, "iPad", MADE,
                    [(at("2026-11-24T10:00:00"), 60.0, 1, 1, "6045550999", "PAD-1")])

    def test_list_names_every_backup_in_both_folders(self):
        self.iphone_and_ipad()
        found = self.summary("--list", password=None)["backups"]
        self.assertEqual({(b["device_name"], b["device_id"]) for b in found},
                         {("Work iPhone", IPHONE_ID.lower()), ("iPad", IPAD_ID.lower())})

    def test_import_writes_calls_and_coverage_for_the_chosen_device_only(self):
        self.iphone_and_ipad()
        result = self.summary()
        self.assertTrue(result["usable"], result)
        self.assertEqual(result["out"], str(self.bulk))
        self.assertEqual((result["earliest_call"], result["backup_made"]), ("2026-11-20", "2026-11-27"))
        self.assertEqual((result["first_covered"], result["last_covered"]), ("2026-11-21", "2026-11-26"))
        lines = self.bulk_lines()
        calls = {l["row"]["native_id"]: l["row"] for l in lines if l["table"] == "telus_calls"}
        self.assertEqual(len(calls), len(CALLS))
        self.assertNotIn("PAD-1", json.dumps(lines))

        first = calls["i2026-11-23T09:15+16045550101"]
        self.assertEqual(first["duration_seconds"], 125)
        self.assertEqual(first["start_ts"], at("2026-11-23T09:15:10").strftime("%Y-%m-%dT%H:%M:%SZ"))
        payload = json.loads(first["raw_payload"])
        self.assertEqual((payload["provider"], payload["source_file"], payload["apple_id"], payload["direction"]),
                         ("iphone", IPHONE_ID, "A-1", "Incoming"))
        self.assertEqual(payload["service"], "com.apple.Telephony")
        self.assertIn("i2026-11-23T09:15+16045550101#2", calls)

        def outcome(native_id):
            return calls[native_id]["action_result"]
        self.assertEqual(outcome("i2026-11-23T11:02+16045550102"), "missed")
        self.assertEqual(outcome("i2026-11-24T14:30+16045550103"), "answered")
        self.assertEqual(outcome("i2026-11-24T15:00+16045550104"), "missed")
        self.assertEqual(calls["i2026-11-26T08:00anonymous"]["phone_number"], "anonymous")

        coverage = {l["row"]["local_date"]: l["row"] for l in lines if l["table"] == "source_fetch_log"}
        self.assertEqual(sorted(coverage), ["2026-11-%d" % d for d in range(21, 27)])
        self.assertEqual({r["source_name"] for r in coverage.values()}, {"telus_calls:iphone"})
        self.assertEqual((coverage["2026-11-23"]["status"], coverage["2026-11-23"]["row_count"]), ("fetched", 3))
        self.assertEqual(coverage["2026-11-22"]["status"], "empty")

    def test_a_call_only_in_the_wal_is_read(self):
        make_backup(self.apple_devices, self.scratch, IPHONE_ID, "Work iPhone", MADE, CALLS,
                    wal_calls=[(at("2026-11-25T13:45:00"), 61.0, 1, 0, "6045550105", "W-1")])
        self.summary()
        ids = [l["row"]["native_id"] for l in self.bulk_lines() if l["table"] == "telus_calls"]
        self.assertIn("i2026-11-25T13:45+16045550105", ids)
        self.assertIn("i2026-11-23T11:02+16045550102", ids)

    def test_preview_shows_columns_and_both_outcome_cases_and_writes_nothing(self):
        self.iphone_and_ipad()
        result = self.summary("--preview")
        self.assertIn("ZORIGINATED", result["columns"])
        self.assertLessEqual(len(result["shown"]), 10)
        read = [s["read_as"] for s in result["shown"]]
        self.assertIn(("Outgoing", "answered"), [(r["direction"], r["outcome"]) for r in read])
        self.assertIn(("Incoming", "missed"), [(r["direction"], r["outcome"]) for r in read])
        self.assertFalse(self.bulk.exists())

    def test_a_wrong_password_loads_nothing(self):
        self.iphone_and_ipad()
        result = self.summary(password="not-it")
        self.assertFalse(result["usable"])
        self.assertIn("password is wrong", result["error"])
        self.assertNotIn("out", result)
        self.assertFalse(self.bulk.exists())

    def test_no_device_id_stops_and_points_to_list(self):
        self.iphone_and_ipad()
        self.write_config(None)
        done = self.run_script()
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("--list", done.stderr)

    def month_rows(self, path):
        with open(path, encoding="utf-8-sig", newline="") as fh:
            return list(csv.DictReader(fh))

    def test_no_export_folder_writes_no_month_file(self):
        self.iphone_and_ipad()
        result = self.summary()
        self.assertNotIn("files_written", result)
        self.assertEqual(sorted(p.name for p in self.dir.iterdir()),
                         sorted(["profile", "roaming", "temp", "scratch", "probanda.json"]))

    def test_month_files_are_written_in_year_folders(self):
        export = self.dir / "export"
        export.mkdir()
        foreign = export / "2026" / "2026-11-30 Rogers-Usage.xls"
        foreign.parent.mkdir()
        foreign.write_bytes(b"carrier bill")
        self.write_config(IPHONE_ID, export)
        self.iphone_and_ipad()
        result = self.summary()
        november = export / "2026" / "2026-11-30 CL iPhone re November 2026.csv"
        self.assertEqual(result["export_folder"], str(export))
        self.assertEqual(result["files_written"], [str(november)])
        rows = self.month_rows(november)
        self.assertEqual(len(rows), len(CALLS))
        first = next(r for r in rows if r["call_id"] == "i2026-11-23T09:15+16045550101")
        self.assertEqual((first["date"], first["time"], first["direction"], first["number"], first["seconds"],
                          first["outcome"], first["apple_id"]),
                         ("2026-11-23", "09:15:10", "Incoming", "+16045550101", "125", "answered", "A-1"))
        self.assertEqual(foreign.read_bytes(), b"carrier bill")
        self.assertEqual(sorted(p.name for p in export.rglob("*")),
                         sorted(["2026", foreign.name, november.name]))

    def test_a_later_shorter_backup_never_removes_a_call(self):
        export = self.dir / "export"
        export.mkdir()
        self.write_config(IPHONE_ID, export)
        self.iphone_and_ipad()
        self.summary()
        november = export / "2026" / "2026-11-30 CL iPhone re November 2026.csv"
        later = [(at("2026-10-31T23:30:00"), 45.0, 1, 0, "6045550106", "B-1"),
                 CALLS[-1], (at("2026-11-28T10:00:00"), 20.0, 0, 1, "6045550107", "B-2")]
        scratch = self.scratch / "later"
        scratch.mkdir()
        make_backup(self.itunes, scratch, IPHONE_ID, "Work iPhone", at("2026-11-29T20:00:00"), later)
        result = self.summary()
        october = export / "2026" / "2026-10-31 CL iPhone re October 2026.csv"
        self.assertEqual(sorted(result["files_written"]), sorted([str(october), str(november)]))
        self.assertEqual(len(self.month_rows(november)), len(CALLS) + 1)
        self.assertEqual([r["apple_id"] for r in self.month_rows(october)], ["B-1"])
        again = self.summary()
        self.assertEqual(again["files_written"], [])

    def test_a_missing_export_folder_stops_before_writing(self):
        self.write_config(IPHONE_ID, self.dir / "no-such-folder")
        self.iphone_and_ipad()
        result = self.summary()
        self.assertFalse(result["usable"])
        self.assertIn("no-such-folder", result["error"])
        self.assertFalse(self.bulk.exists())

    def test_no_backup_of_the_device(self):
        make_backup(self.itunes, self.scratch, IPAD_ID, "iPad", MADE, CALLS)
        result = self.summary()
        self.assertFalse(result["usable"])
        self.assertIn("no backup of device", result["error"])


if __name__ == "__main__":
    unittest.main()
