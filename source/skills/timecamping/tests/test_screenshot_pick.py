"""screenshot_pick.py picks the first, middle and last capture of each block of the day."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import screenshot_pick  # noqa: E402


def at(minute):
    return f"2030-01-02T16:{minute:02d}:00Z" if minute < 60 else f"2030-01-02T17:{minute - 60:02d}:00Z"


def cap(n, minute, matter=None, shot=None, nested=True, mark="window-changed"):
    c = {"id": f"c{n}", "capturedAtUtc": at(minute), "windowTitle": "Draft", "markReason": mark,
         "matterSignal": {"state": "SingleMatter" if matter else "NoMatterSignal", "resolvedMatterDisplay": matter}}
    shot = shot or f"s{n}"
    if nested:
        c["screenshot"] = {"id": shot}
    else:
        c["screenshotId"] = shot
    return c


def ids(result):
    return [p["id"] for p in result["picked"]]


class Pick(unittest.TestCase):
    def test_an_entry_span_picks_its_first_middle_and_last_capture(self):
        captures = [cap(n, n) for n in range(10)]
        result = screenshot_pick.pick(captures, [(screenshot_pick.instant(at(2), "s"), screenshot_pick.instant(at(8), "e"), "entry:1")])
        self.assertEqual(ids(result), ["c2", "c5", "c8"])
        self.assertEqual([p["why"] for p in result["picked"]], [["first"], ["middle"], ["last"]])
        self.assertEqual(result["blocks"][0]["from"], ["entry:1"])

    def test_at_most_three_picks_per_block(self):
        captures = [cap(n, n, matter="1234.005" if n % 30 < 20 else None) for n in range(90)]
        entries = [(screenshot_pick.instant(at(m), "s"), screenshot_pick.instant(at(m + 7), "e"), f"entry:{m}") for m in (22, 40, 70)]
        result = screenshot_pick.pick(captures, entries)
        self.assertGreater(len(result["blocks"]), 1)
        for block in result["blocks"]:
            self.assertLessEqual(len(block["picked"]), 3)
        self.assertEqual(ids(result), [p["id"] for b in result["blocks"] for p in b["picked"]])

    def test_a_single_matter_run_joins_captures_under_5_minutes_apart(self):
        captures = [cap(0, 0, "A"), cap(1, 4, "A"), cap(2, 8, "A"), cap(3, 20, "A"), cap(4, 30)]
        result = screenshot_pick.pick(captures)
        self.assertEqual([(b["start"], b["end"]) for b in result["blocks"]], [(at(0), at(8)), (at(20), at(20))])
        self.assertEqual(ids(result), ["c0", "c1", "c2", "c3"])

    def test_two_matters_make_two_runs_and_overlapping_blocks_merge(self):
        captures = [cap(0, 0, "A"), cap(1, 2, "B"), cap(2, 3, "A"), cap(3, 10, "B"), cap(4, 30, "C")]
        result = screenshot_pick.pick(captures, [(screenshot_pick.instant(at(9), "s"), screenshot_pick.instant(at(12), "e"), "entry:9")])
        # A runs 0-3, B runs 2-2 then 10-10 (8 minutes apart), the entry 9-12 overlaps B's second run.
        self.assertEqual([b["from"] for b in result["blocks"]], [["matter:A", "matter:B"], ["entry:9", "matter:B"], ["matter:C"]])

    def test_a_capture_showing_the_previous_kept_screenshot_is_skipped(self):
        captures = [cap(0, 0, "A", shot="x"), cap(1, 1, "A", shot="x"), cap(2, 2, "A", shot="x")]
        self.assertEqual(ids(screenshot_pick.pick(captures)), ["c0"])
        marked = [cap(0, 0, "A"), cap(1, 1, "A", mark="same-screenshot"), cap(2, 2, "A")]
        self.assertEqual(ids(screenshot_pick.pick(marked)), ["c0", "c2"])

    def test_the_flat_screenshot_id_is_read_too(self):
        captures = [cap(0, 0, "A", shot="x", nested=False), cap(1, 1, "A", shot="x", nested=False), cap(2, 2, "A", nested=False)]
        self.assertEqual(ids(screenshot_pick.pick(captures)), ["c0", "c2"])

    def test_captures_in_no_block_are_not_picked(self):
        self.assertEqual(screenshot_pick.pick([cap(n, n) for n in range(5)]), {"blocks": [], "picked": [], "dispatches": []})
        self.assertEqual(screenshot_pick.pick([]), {"blocks": [], "picked": [], "dispatches": []})

    def test_picks_are_grouped_five_to_a_dispatch(self):
        captures = [cap(n, n * 6, matter=f"M{n}") for n in range(12)]
        result = screenshot_pick.pick(captures)
        self.assertEqual([len(d) for d in result["dispatches"]], [5, 5, 2])
        self.assertEqual([i for d in result["dispatches"] for i in d], ids(result))

    def test_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            caps_path = Path(tmp) / "caps.json"
            caps_path.write_text(json.dumps({"captures": [cap(n, n) for n in range(5)]}), encoding="utf-8")
            entries_path = Path(tmp) / "entries.json"
            entries_path.write_text(json.dumps([{"id": "7", "start": at(1), "end": at(3)}]), encoding="utf-8")
            run = [sys.executable, str(SCRIPTS / "screenshot_pick.py"), "pick", "--captures", str(caps_path)]
            done = subprocess.run(run + ["--entries", str(entries_path)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(ids(json.loads(done.stdout)), ["c1", "c2", "c3"])
            caps_path.write_text("{}", encoding="utf-8")
            bad = subprocess.run(run, capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)


if __name__ == "__main__":
    unittest.main()
