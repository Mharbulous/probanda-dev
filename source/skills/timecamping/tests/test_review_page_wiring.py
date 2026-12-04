"""The review page's skill text (build plan slices 7 and 8): the tools, the Cowork route, and the wait loop's TimeCamp write."""
import re
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[3]
TIMECAMPING = (SOURCE / "skills" / "timecamping" / "SKILL.md").read_text(encoding="utf-8")
BILL = (SOURCE / "skills" / "bill" / "SKILL.md").read_text(encoding="utf-8")
DATA = (SOURCE / "skills" / "time-pipeline-data" / "SKILL.md").read_text(encoding="utf-8")
SCHEMA = (SOURCE / "lawyer" / "mcp" / "src" / "schema" / "time-review.ts").read_text(encoding="utf-8")


def section(text, heading):
    start = text.index(f"### {heading}")
    end = text.find("\n## ", start)
    nxt = text.find("\n### ", start + 1)
    stops = [i for i in (end, nxt) if i != -1]
    return text[start:min(stops)] if stops else text[start:]


class ReviewPage(unittest.TestCase):
    def test_timecamping_names_both_tools(self):
        page = section(TIMECAMPING, "The review page")
        self.assertIn("time_review__serve_page", page)
        self.assertIn("time_review__wait_click", page)

    def test_cowork_serves_the_page_without_screenshots_for_syncopaid(self):
        page = section(TIMECAMPING, "The review page")
        self.assertNotIn("PC only", page)
        self.assertNotIn("In Cowork, stop", page)
        self.assertIn("In Cowork, which cannot unlock screenshots, skip this and leave `screens_dir` out", page)
        self.assertIn("paste into SyncoPaid's Time review", page)

    def test_the_page_is_never_read_by_the_session(self):
        page = section(TIMECAMPING, "The review page")
        self.assertRegex(page, r"Never open, read or describe the page")

    def test_bill_in_cowork_stops_only_on_an_unjudged_date(self):
        step = next(line for line in BILL.splitlines() if "Judge the days" in line)
        self.assertNotIn("In Cowork, stop here", step)
        self.assertIn("In Cowork, judge nothing", step)
        self.assertRegex(step, r"candidate date unjudged, stop, name those dates.*otherwise go to item 3")

    def test_the_data_skill_lists_both_tools(self):
        for tool in ("time_review__serve_page", "time_review__wait_click"):
            self.assertIn(tool, DATA)
            self.assertIn(f'name: "{tool}"', SCHEMA)

    def test_the_wait_loop_writes_a_click_to_timecamp_and_reports_it(self):
        page = section(TIMECAMPING, "The review page")
        for text in ("Approve, Correct and Write off", "update_entry", "time_review__record_timecamp",
                     "staff_left_alone", "`verify: true`", "`matches` true", "saved to its block by the page itself"):
            self.assertIn(text, page)
        self.assertRegex(page, r"A staff entry's TimeCamp note is the staff member's: do not write it")

    def test_the_wait_loop_reads_no_day_and_still_checks_the_entrys_user(self):
        page = section(TIMECAMPING, "The review page")
        for text in ("`entry_ids`", "`staff_inferred`", "read no day", "`user_id` other than the practitioner's"):
            self.assertIn(text, page)
        self.assertNotIn("re-fetch the date", page)

    def test_a_write_needs_exactly_one_entry(self):
        page = section(TIMECAMPING, "The review page")
        for text in ("A write needs exactly one entry", "If `entry_ids` is empty, send no `update_entry`",
                     "more than one id, send no `update_entry`", "If it returns no row, send no `update_entry`"):
            self.assertIn(text, page)

    def test_each_resume_writes_a_new_entries_file(self):
        self.assertIn("resume-entries-<YYYYMMDD-HHMMSS>.json", TIMECAMPING)

    def test_resume_passes_the_entries_file_not_the_entries(self):
        self.assertIn("`entries_file`", TIMECAMPING)
        self.assertIn("never `entries` as well", TIMECAMPING)

    def test_a_split_is_redrafted_from_stored_readings_with_no_image(self):
        page = section(TIMECAMPING, "The review page")
        for text in ("time_review__redraft", "saved `readings`", "Never open, view or describe an image",
                     "never dispatch `billing:screenshot-reader` for a split", "None of split, merge or undo writes to TimeCamp",
                     "time_review__mark_issued"):
            self.assertIn(text, page)

    def test_the_split_tools_are_listed_and_defined(self):
        for tool in ("time_review__redraft", "time_review__mark_issued"):
            self.assertIn(tool, DATA)
            self.assertIn(f'name: "{tool}"', SCHEMA)

    def test_a_clear_day_is_judged_with_no_flagged_block(self):
        page = section(TIMECAMPING, "The review page")
        self.assertRegex(page, r"judged and no block on it is flagged")

    def test_a_remember_click_is_saved_as_a_presumption(self):
        page = section(TIMECAMPING, "The review page")
        self.assertIn("`remember`", page)
        self.assertIn("reference/presumptions.md", page)
        self.assertIn("`remember`", DATA)
        self.assertIn("`remember`", SCHEMA)

    def test_presumptions_store_a_phone_number_as_ten_digits_from_the_practitioners_act(self):
        rules = (SOURCE / "skills" / "timecamping" / "reference" / "presumptions.md").read_text(encoding="utf-8")
        self.assertIn("10-digit national number", rules)
        self.assertIn("only by the practitioner's own act", rules)
        self.assertIn("`personal`", rules)

    def test_parallel_mode_no_longer_says_presumptions_are_not_built(self):
        step = next(line for line in TIMECAMPING.splitlines() if line.startswith("8. **Presumptions.**"))
        self.assertNotIn("not built yet", step)
        self.assertIn("Phone numbers", step)

    def test_the_record_tool_is_listed_and_defined(self):
        self.assertIn("time_review__record_timecamp", DATA)
        self.assertIn('name: "time_review__record_timecamp"', SCHEMA)


if __name__ == "__main__":
    unittest.main()
