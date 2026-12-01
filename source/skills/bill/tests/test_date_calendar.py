"""date_calendar.py lays a matter's candidate dates out as Monday-to-Sunday month calendars."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import date_calendar  # noqa: E402

SCRIPT = SCRIPTS / "date_calendar.py"
HEADER = "| Mon | Tue | Wed | Thu | Fri | Sat | Sun |"


def record(day, date_to=None):
    value = {"kind": "candidate_date", "matter": "M", "date": day, "strength": "Strong"}
    if date_to:
        value["date_to"] = date_to
    return value


class Layout(unittest.TestCase):
    def test_a_month_starting_on_a_sunday(self):
        text = date_calendar.render([record("2026-11-01"), record("2026-11-02")],
                                    {"2026-11-01": "not_started", "2026-11-02": "in_progress"})
        lines = text.splitlines()
        self.assertIn("November 2026", lines)
        self.assertIn(HEADER, lines)
        self.assertIn("|  |  |  |  |  |  | **1** |", lines)
        self.assertTrue(any(line.startswith("| *2* |") for line in lines))

    def test_a_range_is_expanded_to_each_day(self):
        records = [record("2026-11-10", "2026-11-12")]
        self.assertEqual(date_calendar.candidate_days(records), ["2026-11-10", "2026-11-11", "2026-11-12"])
        text = date_calendar.render(records, {d: "not_started" for d in
                                              ["2026-11-10", "2026-11-11", "2026-11-12"]})
        self.assertIn("|  | **10** | **11** | **12** |  |  |  |", text.splitlines())

    def test_judged_and_non_candidate_days_are_blank(self):
        text = date_calendar.render([record("2026-11-16"), record("2026-11-18")],
                                    {"2026-11-16": "judged", "2026-11-18": "not_started"})
        self.assertIn("|  |  | **18** |  |  |  |  |", text.splitlines())

    def test_a_fully_judged_week_is_dropped(self):
        text = date_calendar.render([record("2026-11-02"), record("2026-11-10")],
                                    {"2026-11-02": "judged", "2026-11-10": "not_started"})
        rows = [line for line in text.splitlines() if line.startswith("|") and line != HEADER
                and not line.startswith("|---")]
        self.assertEqual(rows, ["|  | **10** |  |  |  |  |  |"])

    def test_a_month_with_nothing_left_prints_no_table(self):
        text = date_calendar.render([record("2026-10-05"), record("2026-11-10")],
                                    {"2026-10-05": "judged", "2026-11-10": "not_started"})
        self.assertNotIn("October 2026", text)
        self.assertIn("November 2026", text)

    def test_counts_line(self):
        text = date_calendar.render([record("2026-11-01", "2026-11-04")],
                                    {"2026-11-01": "not_started", "2026-11-02": "in_progress",
                                     "2026-11-03": "judged", "2026-11-04": "judged"})
        self.assertEqual(text.splitlines()[-1], "Not started: 1. In progress: 1. Judged: 2.")


class Cli(unittest.TestCase):
    def run_script(self, records, status=None):
        with tempfile.TemporaryDirectory() as tmp:
            export = Path(tmp) / "records.jsonl"
            export.write_text("\n".join(json.dumps({"op": "set", "key": f"candidate_date:M:{r['date']}",
                                                    "value": json.dumps(r)}) for r in records) + "\n",
                              encoding="utf-8")
            args = [sys.executable, str(SCRIPT), "--records", str(export)]
            if status is not None:
                reply = Path(tmp) / "status.json"
                reply.write_text(json.dumps({"dates": status}), encoding="utf-8")
                args += ["--status", str(reply)]
            return subprocess.run(args, capture_output=True, text=True)

    def test_without_status_it_lists_the_days_to_ask_about(self):
        result = self.run_script([record("2026-11-10", "2026-11-11"), record("2026-11-01")])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), ["2026-11-01", "2026-11-10", "2026-11-11"])

    def test_reads_an_export_and_a_status_reply(self):
        result = self.run_script([record("2026-11-01")], [{"date": "2026-11-01", "status": "not_started"}])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("|  |  |  |  |  |  | **1** |", result.stdout.splitlines())

    def test_a_date_with_no_status_is_refused(self):
        result = self.run_script([record("2026-11-01"), record("2026-11-05")],
                                 [{"date": "2026-11-01", "status": "not_started"}])
        self.assertEqual(result.returncode, 2)
        self.assertIn("2026-11-05", result.stderr)

    def test_an_unknown_status_is_refused(self):
        result = self.run_script([record("2026-11-01")], [{"date": "2026-11-01", "status": "maybe"}])
        self.assertEqual(result.returncode, 2)
        self.assertIn("maybe", result.stderr)


if __name__ == "__main__":
    unittest.main()
