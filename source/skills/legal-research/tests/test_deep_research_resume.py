"""Regression locks for resuming a Westlaw Deep Research run on another computer (#326).

The report's Westlaw identity is written to the destination's manifest as soon as the
query is submitted, so a later law-getter run, on whichever computer is connected, can
reopen the report from Westlaw's History and continue without submitting it again.
"""
import re
import unittest
from pathlib import Path


SKILLS_ROOT = Path(__file__).resolve().parents[2]
SOURCE_ROOT = SKILLS_ROOT.parent
PLAYBOOK = SKILLS_ROOT / "shared" / "law-getter" / "westlaw-deep-research.md"
PRIORITY = SKILLS_ROOT / "shared" / "research-priority.md"
AGENT = SOURCE_ROOT / "researcher" / "agents" / "law-getter.md"
RECORD = '"event": "deep-research-submitted"'


def flat(path):
    return re.sub(r"\s+", " ", path.read_text(encoding="utf-8"))


def section(text, start, end):
    return text[text.index(start):text.index(end)]


class DeepResearchResumeTests(unittest.TestCase):
    def test_submission_writes_the_report_identity(self):
        stage_4 = section(flat(PLAYBOOK), "### Stage 4", "### Stage 5")
        self.assertIn("append_manifest", stage_4)
        self.assertIn(RECORD, stage_4)
        self.assertIn('"report_url"', stage_4)
        self.assertIn('"submitted_at"', stage_4)

    def test_agent_manifest_lists_the_submission_record(self):
        manifest = section(flat(AGENT), "## Download manifest", "`source` (`westlaw` | `canlii`)")
        self.assertIn(RECORD, manifest)

    def test_resume_reopens_from_history_without_resubmitting(self):
        truncated = section(flat(PRIORITY), "## Truncated retrieval returns", "## Per-tier coverage reporting")
        self.assertIn("deep-research-submitted", truncated)
        self.assertIn("Westlaw's History", truncated)
        self.assertIn("never submits the query again", truncated)
        self.assertIn("blocked (device-unreachable)", truncated)
        playbook = flat(PLAYBOOK)
        self.assertIn("## Resume from the manifest", playbook)
        self.assertIn("never submits the query again", section(playbook, "## Resume from the manifest", "## Output contract"))

    def test_memo_gets_its_own_manifest_line(self):
        stage_7 = section(flat(PLAYBOOK), "### Stage 7", "### Stage 8")
        self.assertIn("its own manifest line", stage_7)


if __name__ == "__main__":
    unittest.main()
