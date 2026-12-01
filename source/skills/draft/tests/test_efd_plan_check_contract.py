import re
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parents[1]
REPO = SKILL_ROOT.parents[2]
PROCEDURE = SKILL_ROOT / "references" / "procedure.md"
TYPE_FILE = SKILL_ROOT / "references" / "CAN" / "BC" / "_NoVenue" / "Documents" / "efd-plan.md"
AGENT = REPO / "source" / "litigator" / "agents" / "efd-plan-checker.md"

REPORT_LINES = ("EXHIBITS:", "WITNESS:", "TIME:", "LOCATION:", "UNDEFINED NAMES:")


class EfdPlanCheckContractTests(unittest.TestCase):
    def test_procedure_routes_the_mockup_to_the_check(self):
        procedure = PROCEDURE.read_text(encoding="utf-8")
        self.assertIn("<!-- atom id=draft.ref.efd-plan-check ops=render,present_file -->", procedure)
        self.assertIn("`references/CAN/BC/_NoVenue/Documents/efd-plan.md`, Check before presenting", procedure)
        self.assertIn("An EFD plan mockup is presented only after the check in its type file", procedure)

    def test_type_file_dispatches_the_checker_and_reads_its_report(self):
        type_file = TYPE_FILE.read_text(encoding="utf-8")
        self.assertIn("## Check before presenting", type_file)
        check = type_file.split("## Check before presenting")[1]
        self.assertIn("`litigator:efd-plan-checker`", check)
        agent = AGENT.read_text(encoding="utf-8")
        for line in REPORT_LINES:
            with self.subTest(line=line):
                self.assertIn(line, agent)

    def test_checker_reads_only(self):
        front = AGENT.read_text(encoding="utf-8").split("---")[1]
        self.assertEqual(re.findall(r"^\s+- (\S+)", front, re.M), ["Read"])
        self.assertIn("model: haiku", front)


if __name__ == "__main__":
    unittest.main()
