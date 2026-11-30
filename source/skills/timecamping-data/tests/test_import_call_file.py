"""Tests for scripts/import_call_file.py -- synthetic files only, no database and
no real export.

Run from the repo root:
    python -m unittest source/skills/timecamping-data/tests/test_import_call_file.py
"""

import csv
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts" / "import_call_file.py"

HEADER = ["Start Time", "Direction", "Calling Number", "Called Number", "Duration", "Result", "Call Type"]
FORMAT = {
    "header": HEADER,
    "columns": {
        "datetime": "Start Time",
        "duration": "Duration",
        "number": {"incoming": "Calling Number", "outgoing": "Called Number"},
        "direction": "Direction",
        "outcome": "Result",
    },
    "direction_values": {"incoming": ["ORIGINATING_IN"], "outgoing": ["TERMINATING_OUT"]},
    "date_order": "mdy",
    "duration_form": "seconds",
    "keep": [{"column": "Call Type", "values": ["Voice"]}],
    "merge_window_seconds": 60,
}


def row(when="11/03/2026 09:20:15 AM", direction="ORIGINATING_IN", calling="6045550101", called="6045550100",
        duration="75", result="Answered", kind="Voice"):
    return [when, direction, calling, called, duration, result, kind]


class ImportCallFileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.folder = self.dir / "exports"
        self.folder.mkdir()
        self.out = self.dir / "calls.jsonl"
        self.config = self.dir / "probanda.json"
        self.write_config()

    def write_config(self, fmt=FORMAT, service=None):
        entry = {"id": "acme", "type": "telephony", "enabled": True, "folder": str(self.folder), "format": fmt}
        if service is not None:
            entry["service"] = service
        self.config.write_text(json.dumps({"time_tracking": {"sources": [entry]}}), encoding="utf-8")

    def write_csv(self, name, rows, header=HEADER, preamble=()):
        text = io.StringIO()
        writer = csv.writer(text)
        for line in preamble:
            writer.writerow(line)
        writer.writerow(header)
        writer.writerows(rows)
        path = self.folder / name
        path.write_text(text.getvalue(), encoding="utf-8")
        return path

    def run_script(self, *args, ok=True):
        env = dict(os.environ, COCLERK_CONFIG_PATH=str(self.config))
        proc = subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True,
                              encoding="utf-8", env=env)
        if ok:
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return json.loads(proc.stdout)
        self.assertNotEqual(proc.returncode, 0)
        return proc

    def import_all(self):
        return self.run_script("--source", "acme", "--out", self.out)

    def lines(self):
        return [json.loads(l) for l in self.out.read_text(encoding="utf-8").splitlines()]

    def calls(self):
        return [l["row"] for l in self.lines() if l["table"] == "telus_calls"]

    def log(self):
        return {l["row"]["local_date"]: l["row"]["status"] for l in self.lines() if l["table"] == "source_fetch_log"}

    # --- reading ----------------------------------------------------------------

    def test_month_first_date_time_and_direction_are_read(self):
        path = self.write_csv("a.csv", [row()])
        summary = self.import_all()
        [call] = self.calls()
        self.assertEqual(call["local_date"], "2026-11-03")
        self.assertEqual(call["native_id"], "c2026-11-03T09:20+16045550101@acme")
        self.assertEqual(call["duration_seconds"], 75)
        payload = json.loads(call["raw_payload"])
        self.assertEqual(payload["direction"], "Incoming")
        self.assertEqual(payload["provider"], "acme")
        self.assertEqual(payload["source_file"], str(path))
        self.assertEqual(summary["rows_kept"], 1)

    def test_outgoing_counterparty_is_the_called_number(self):
        self.write_csv("a.csv", [row(direction="TERMINATING_OUT")])
        self.import_all()
        self.assertEqual(self.calls()[0]["phone_number"], "+16045550100")

    def test_day_first_order_reads_the_same_text_differently(self):
        fmt = dict(FORMAT, date_order="dmy")
        self.write_config(fmt)
        self.write_csv("a.csv", [row()])
        self.import_all()
        self.assertEqual(self.calls()[0]["local_date"], "2026-03-11")

    def test_utc_times_become_local(self):
        self.write_config(dict(FORMAT, times_in="utc"))
        self.write_csv("a.csv", [row(when="07/15/2026 05:20:00 PM")])
        self.import_all()
        self.assertEqual(self.calls()[0]["native_id"][:17], "c2026-07-15T10:20")

    def test_times_in_a_named_zone_become_local(self):
        # Phoenix never changes its clocks, so the hour Los Angeles is behind it in
        # winter does not depend on this machine's timezone data.
        self.write_config(dict(FORMAT, times_in="America/Los_Angeles"))
        self.write_csv("a.csv", [row(when="11/26/2026 01:05:00 PM"), row(when="07/15/2026 01:05:00 PM")])
        self.run_script("--source", "acme", "--timezone", "America/Phoenix", "--out", self.out)
        self.assertEqual(sorted(c["native_id"][:17] for c in self.calls()), ["c2026-07-15T13:05", "c2026-11-26T14:05"])

    def test_an_unknown_times_in_zone_is_refused(self):
        self.write_config(dict(FORMAT, times_in="Pacific/Nowhere"))
        proc = self.run_script("--source", "acme", "--out", self.out, ok=False)
        self.assertIn("Pacific/Nowhere", proc.stderr)

    def test_hms_duration_and_separate_date_and_time_columns(self):
        header = ["Date", "Time", "Number", "Length"]
        fmt = {"header": header, "date_order": "ymd", "duration_form": "hms",
               "columns": {"date": "Date", "time": "Time", "number": "Number", "duration": "Length"}}
        self.write_config(fmt)
        self.write_csv("a.csv", [["2026-11-03", "14:05", "(604) 555-0101", "1:02:03"]], header=header)
        self.import_all()
        [call] = self.calls()
        self.assertEqual(call["duration_seconds"], 3723)
        self.assertIsNone(json.loads(call["raw_payload"])["direction"])

    def test_header_below_a_preamble_is_found(self):
        self.write_csv("a.csv", [row()], preamble=[["Call details report"], ["Generated 2026-11-03"]])
        self.assertEqual(self.import_all()["rows_kept"], 1)

    def test_a_zipped_csv_is_read(self):
        path = self.write_csv("a.csv", [row()])
        with zipfile.ZipFile(self.folder / "b.zip", "w") as archive:
            archive.write(path, "inside.csv")
        path.unlink()
        self.assertEqual(self.import_all()["files_read"], 1)

    def test_rows_the_format_leaves_out_are_counted(self):
        self.write_csv("a.csv", [row(), row(when="11/03/2026 10:00:00 AM", kind="Fax")])
        summary = self.import_all()
        self.assertEqual(summary["rows_kept"], 1)
        self.assertEqual(summary["rows_left_out"], 1)

    # --- one call, two rows -----------------------------------------------------

    def test_two_rows_for_one_forwarded_call_count_once_keeping_the_longer(self):
        self.write_csv("a.csv", [row(duration="5"), row(when="11/03/2026 09:20:40 AM", duration="240")])
        summary = self.import_all()
        [call] = self.calls()
        self.assertEqual(call["duration_seconds"], 240)
        self.assertEqual(summary["rows_merged"], 1)
        self.assertEqual(json.loads(call["raw_payload"])["merged_lines"], [2])

    def test_rows_outside_the_window_stay_two_calls(self):
        self.write_csv("a.csv", [row(), row(when="11/03/2026 09:40:00 AM")])
        self.assertEqual(self.import_all()["rows_kept"], 2)

    def test_same_minute_calls_from_different_numbers_both_stay(self):
        self.write_csv("a.csv", [row(), row(calling="6045550199")])
        self.assertEqual(self.import_all()["rows_kept"], 2)

    # --- coverage and service dates ---------------------------------------------

    def test_a_file_covers_its_first_to_last_call_day(self):
        self.write_csv("a.csv", [row(when="11/01/2026 09:00:00 AM"), row(when="11/03/2026 09:00:00 AM")])
        self.import_all()
        self.assertEqual(self.log(), {"2026-11-01": "fetched", "2026-11-02": "empty", "2026-11-03": "fetched"})

    def test_service_dates_bound_coverage_and_calls(self):
        self.write_config(service=[{"from": "2026-11-02", "to": None}])
        self.write_csv("a.csv", [row(when="11/01/2026 09:00:00 AM"), row(when="11/03/2026 09:00:00 AM")])
        summary = self.import_all()
        self.assertEqual(self.log(), {"2026-11-02": "empty", "2026-11-03": "fetched"})
        self.assertEqual(summary["outside_service_dropped"], 1)
        self.assertEqual((summary["first_covered"], summary["last_covered"]), ("2026-11-02", "2026-11-03"))

    def test_importing_twice_gives_the_same_rows(self):
        self.write_csv("a.csv", [row(), row(when="11/04/2026 01:00:00 PM")])
        self.import_all()
        first = [(c["native_id"], c["duration_seconds"]) for c in self.calls()]
        self.import_all()
        self.assertEqual([(c["native_id"], c["duration_seconds"]) for c in self.calls()], first)

    # --- refusals ---------------------------------------------------------------

    def test_a_bad_row_stops_that_file_only(self):
        self.write_csv("a.csv", [row(), row(duration="soon")])
        self.write_csv("b.csv", [row(when="11/05/2026 09:00:00 AM")])
        summary = self.import_all()
        self.assertEqual(summary["rows_kept"], 1)
        [failed] = summary["files_failed"]
        self.assertEqual(failed["file"], "a.csv")
        self.assertIn("line 3", failed["error"])
        self.assertNotIn("2026-11-03", self.log())

    def test_an_unknown_header_is_refused_with_what_to_do(self):
        self.write_csv("a.csv", [["x", "y"]], header=["Other", "Layout"])
        [failed] = self.import_all()["files_failed"]
        self.assertIn("matches no approved format", failed["error"])

    def test_a_pdf_is_a_plain_no_with_what_to_try(self):
        pdf = self.dir / "statement.pdf"
        pdf.write_bytes(b"%PDF-1.4")
        result = self.run_script("--sample", pdf)
        self.assertFalse(result["usable"])
        self.assertIn("save it as CSV", result["error"])

    def test_a_pdf_in_the_folder_is_ignored_and_named(self):
        (self.folder / "statement.pdf").write_bytes(b"%PDF-1.4")
        summary = self.import_all()
        self.assertEqual(summary["files_ignored"], ["statement.pdf"])
        self.assertEqual(summary["rows_kept"], 0)

    def test_a_format_naming_a_column_its_header_lacks_is_refused(self):
        self.write_config(dict(FORMAT, columns=dict(FORMAT["columns"], outcome="Missing")))
        proc = self.run_script("--source", "acme", "--out", self.out, ok=False)
        self.assertIn("Missing", proc.stderr)

    # --- first use --------------------------------------------------------------

    def test_sample_shows_the_first_rows(self):
        path = self.write_csv("a.csv", [row()])
        result = self.run_script("--sample", path)
        self.assertEqual(result["rows"][0]["cells"], HEADER)
        self.assertEqual(len(result["rows"]), 2)

    def test_preview_shows_calls_beside_rows_and_whether_the_order_is_proven(self):
        path = self.write_csv("a.csv", [row(), row(when="11/20/2026 09:00:00 AM")])
        fmt = self.dir / "draft.json"
        fmt.write_text(json.dumps(FORMAT), encoding="utf-8")
        result = self.run_script("--preview", path, "--format-file", fmt)
        self.assertTrue(result["date_order_proven"])
        self.assertEqual(result["calls"], 2)
        self.assertEqual(result["shown"][0]["read_as"]["date"], "2026-11-03")
        self.assertEqual(result["shown"][0]["row"]["Start Time"], "11/03/2026 09:20:15 AM")

    def test_preview_says_an_order_no_row_proves(self):
        path = self.write_csv("a.csv", [row()])
        fmt = self.dir / "draft.json"
        fmt.write_text(json.dumps(FORMAT), encoding="utf-8")
        self.assertFalse(self.run_script("--preview", path, "--format-file", fmt)["date_order_proven"])


if __name__ == "__main__":
    unittest.main()
