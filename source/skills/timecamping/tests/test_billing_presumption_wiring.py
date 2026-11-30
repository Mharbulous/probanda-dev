"""Billing work goes to BILLING, never to the client billed (P11)."""
import unittest
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[2]
TIMECAMPING = SKILLS / "timecamping" / "SKILL.md"
INFERENCE = SKILLS / "timecamping" / "reference" / "inference.md"
DAY_REVIEWER = SKILLS.parent / "billing" / "agents" / "day-reviewer.md"


def read(path):
    return path.read_text(encoding="utf-8")


class BillingPresumption(unittest.TestCase):
    def test_p11_routes_billing_work_to_billing(self):
        text = read(INFERENCE)
        p11 = text[text.index("- **P11"):text.index("**Within a block")]
        for needle in ("`BILLING`", "65587674", "never the matter worked", "the word `BILLING`"):
            self.assertIn(needle, p11)

    def test_skill_names_p1_to_p11(self):
        self.assertIn("P1–P11", read(TIMECAMPING))

    def test_day_reviewer_step_3_names_billing(self):
        text = read(DAY_REVIEWER)
        step3 = text[text.index("3. Group"):text.index("4. Use the readings")]
        self.assertIn("`BILLING`", step3)


if __name__ == "__main__":
    unittest.main()
