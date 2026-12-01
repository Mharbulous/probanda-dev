"""Tests for scripts/replace_by_source.py -- invented rows only.

Run from the repo root:
    python -m pytest source/skills/build-timeline/tests -q
"""

import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "replace_by_source.py"
SPEC = importlib.util.spec_from_file_location("replace_by_source", SCRIPT)
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)

COMPACT = {"ensure_ascii": False, "separators": (",", ":")}
DAY = "2030-01-10"
ZONE = "Etc/GMT+8"  # UTC-8 all year, so the local day is [08:00Z, next 08:00Z) whatever the tz database says of 2030


def stored(row_id, start, end, source="timecamp"):
    return {"id": row_id, "source": source, "native_id": row_id.split(":", 1)[1], "start_ts": start, "end_ts": end,
            "raw_type": "screen_work", "raw_payload": {}, "fetched_at": "2030-01-01T00:00:00Z"}


def set_line(key, value):
    return {"op": "set", "key": key, "value": json.dumps(value, **COMPACT)}


class Case(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def jsonl(self, name, lines):
        path = self.dir / name
        path.write_text("".join(json.dumps(l, **COMPACT) + "\n" for l in lines), encoding="utf-8")
        return str(path)

    def json(self, name, value):
        path = self.dir / name
        path.write_text(json.dumps(value), encoding="utf-8")
        return str(path)

    def run_script(self, *argv):
        out = self.dir / "out.jsonl"
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            self.assertEqual(MOD.main(["--date", DAY, "--timezone", ZONE, "--out", str(out), *argv]), 0)
        self.summary = json.loads(printed.getvalue())
        lines = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
        self.meta = {l["key"]: l["value"] for l in lines if l["key"].startswith("source:")}
        return [l for l in lines if not l["key"].startswith("source:")]


class TimeCamp(Case):
    def store(self):
        rows = [
            stored("timecamp:1", "2030-01-09T20:00:00Z", "2030-01-09T20:05:00Z"),   # the day before
            stored("timecamp:2", "2030-01-10T07:58:00Z", "2030-01-10T08:02:00Z"),   # crosses into the day
            stored("timecamp:3", "2030-01-10T17:00:00Z", "2030-01-10T17:05:00Z"),   # on the day, not refetched
        ]
        index = set_line("index:activity:by-source:timecamp", [r["id"] for r in rows])
        return [self.jsonl("idx.jsonl", [index, set_line("source:timecamp:ranges", [])]),
                self.jsonl("rows.jsonl", [set_line("activity:" + r["id"], r) for r in rows])]

    def test_the_hand_procedure_lines_in_order(self):
        fetched = [
            {"activity_id": 5, "end_time": "2030-01-10 10:00:00", "time_span": 60, "application": "Editor",
             "window_title": "Draft", "task_id": "0", "entry_id": "0"},
            {"activity_id": 2, "end_time": "2030-01-10 00:02:00", "time_span": 240, "application": "Mail",
             "window_title": "Inbox", "task_id": "0", "entry_id": "0"},
        ]
        lines = self.run_script("--timecamp", self.json("tc.json", fetched), "--store", *self.store())
        fetched_at = json.loads(lines[2]["value"])["fetched_at"]
        row2 = {"id": "timecamp:2", "source": "timecamp", "native_id": "2", "start_ts": "2030-01-10T07:58:00Z",
                "end_ts": "2030-01-10T08:02:00Z", "raw_type": "screen_work", "raw_payload": fetched[1], "fetched_at": fetched_at}
        row5 = {"id": "timecamp:5", "source": "timecamp", "native_id": "5", "start_ts": "2030-01-10T17:59:00Z",
                "end_ts": "2030-01-10T18:00:00Z", "raw_type": "screen_work", "raw_payload": fetched[0], "fetched_at": fetched_at}
        self.assertEqual(lines, [
            {"op": "delete", "key": "activity:timecamp:2"},
            {"op": "delete", "key": "activity:timecamp:3"},
            set_line("activity:timecamp:2", row2),
            set_line("activity:timecamp:5", row5),
            set_line("index:activity:by-source:timecamp", ["timecamp:1", "timecamp:2", "timecamp:5"]),
            # The day before keeps its own TimeCamp row beside the one reaching across midnight.
            {"op": "merge", "key": "index:activity:by-date:2030-01-09", "add": ["timecamp:1", "timecamp:2"], "drop_prefix": "timecamp:"},
            {"op": "merge", "key": "index:activity:by-date:2030-01-10", "add": ["timecamp:2", "timecamp:5"], "drop_prefix": "timecamp:"},
        ])
        self.assertEqual(self.summary["sources"], [{"source": "timecamp", "fetched": 2, "new": 1, "replaced": 1, "removed": 1}])

    def test_a_row_with_no_activity_id_takes_the_documented_fallback(self):
        fetched = [{"end_time": "2030-01-10 10:00:00", "time_span": 225}]
        lines = self.run_script("--timecamp", self.json("tc.json", fetched))
        self.assertEqual(lines[0]["key"], "activity:timecamp:2030-01-10 10:00:00_225")

    def test_a_stored_row_missing_from_the_export_stops(self):
        index = self.jsonl("idx.jsonl", [set_line("index:activity:by-source:timecamp", ["timecamp:9"])])
        with self.assertRaises(MOD.ImportError_):
            self.run_script("--timecamp", self.json("tc.json", []), "--store", index)


class ReadyRows(Case):
    def test_set_lines_pass_through_byte_for_byte_and_an_empty_source_still_clears(self):
        call = stored("telus:c2030-01-10T09:00+16045550100", "2030-01-10T17:00:00Z", "2030-01-10T17:03:00Z", source="telus")
        value = json.dumps(call, separators=(",", ":"))
        calls = self.jsonl("calls.jsonl", [{"op": "set", "key": "activity:" + call["id"], "value": value}])
        old = stored("gcal:abc", "2030-01-10T18:00:00Z", "2030-01-10T19:00:00Z", source="gcal")
        store = self.jsonl("gcal.jsonl", [set_line("index:activity:by-source:gcal", [old["id"]]), set_line("activity:gcal:abc", old),
                                          set_line("source:gcal:ranges", [])])
        lines = self.run_script("--rows", calls, "--sources", "gcal", "--store", store)
        self.assertEqual(lines, [
            {"op": "delete", "key": "activity:gcal:abc"},
            set_line("index:activity:by-source:gcal", []),
            {"op": "merge", "key": "index:activity:by-date:2030-01-10", "add": [], "drop_prefix": "gcal:"},
            {"op": "set", "key": "activity:" + call["id"], "value": value},
            set_line("index:activity:by-source:telus", [call["id"]]),
            {"op": "merge", "key": "index:activity:by-date:2030-01-10", "add": [call["id"]], "drop_prefix": "telus:"},
        ])

    def test_an_event_lands_on_its_local_date(self):
        mail = {"id": "sent_mail:m1@example.test", "source": "sent_mail", "native_id": "m1@example.test",
                "ts": "2030-01-11T07:30:00Z", "raw_type": "email_sent", "raw_payload": {}, "fetched_at": "2030-01-12T00:00:00Z"}
        lines = self.run_script("--rows", self.jsonl("mail.jsonl", [set_line("event:" + mail["id"], mail)]))
        self.assertEqual(lines[-1], {"op": "merge", "key": "index:event:by-date:2030-01-10", "add": [mail["id"]], "drop_prefix": "sent_mail:"})
        self.assertEqual(lines[-2], set_line("index:event:by-source:sent_mail", [mail["id"]]))


class SourceMetadata(Case):
    """Step 5: each fetched source's ranges gain the date's local-day bounds, from the time zone."""

    def mail(self):
        mail = {"id": "sent_mail:m1@example.test", "source": "sent_mail", "native_id": "m1@example.test",
                "ts": "2030-01-10T18:00:00Z", "raw_type": "email_sent", "raw_payload": {}, "fetched_at": "2030-01-12T00:00:00Z"}
        return self.jsonl("mail.jsonl", [set_line("event:" + mail["id"], mail)])

    def test_a_first_fetch_records_the_local_day_in_utc(self):
        self.run_script("--rows", self.mail())
        self.assertEqual(json.loads(self.meta["source:sent_mail:ranges"]), [["2030-01-10T08:00:00Z", "2030-01-11T08:00:00Z"]])
        self.assertRegex(self.meta["source:sent_mail:fetched_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_the_day_joins_touching_ranges_and_keeps_the_rest(self):
        ranges = [["2030-01-01T08:00:00Z", "2030-01-02T08:00:00Z"], ["2030-01-09T08:00:00Z", "2030-01-10T08:00:00Z"],
                  ["2030-01-11T08:00:00Z", "2030-01-12T08:00:00Z"]]
        store = self.jsonl("meta.jsonl", [set_line("source:sent_mail:ranges", ranges)])
        self.run_script("--rows", self.mail(), "--store", store)
        self.assertEqual(json.loads(self.meta["source:sent_mail:ranges"]),
                         [["2030-01-01T08:00:00Z", "2030-01-02T08:00:00Z"], ["2030-01-09T08:00:00Z", "2030-01-12T08:00:00Z"]])

    def test_a_day_across_a_clock_change_takes_each_midnight_offset(self):
        # Vancouver's last fall-back, 2025-11-02: its midnight is still -07:00, the next one -08:00.
        out = self.dir / "out.jsonl"
        with contextlib.redirect_stdout(io.StringIO()):
            MOD.main(["--date", "2025-11-02", "--timezone", "America/Vancouver", "--sources", "gcal", "--out", str(out)])
        lines = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
        ranges = [l["value"] for l in lines if l["key"] == "source:gcal:ranges"]
        self.assertEqual(ranges, [json.dumps([["2025-11-02T07:00:00Z", "2025-11-03T08:00:00Z"]], **COMPACT)])

    def test_a_source_fetched_before_with_no_ranges_export_stops(self):
        index = self.jsonl("idx.jsonl", [set_line("index:event:by-source:sent_mail", [])])
        with self.assertRaises(MOD.ImportError_):
            self.run_script("--rows", self.mail(), "--store", index)


if __name__ == "__main__":
    unittest.main()
