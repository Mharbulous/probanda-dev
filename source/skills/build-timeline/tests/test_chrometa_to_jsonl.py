"""Tests for scripts/chrometa_to_jsonl.py -- synthetic in-memory xlsx fixtures only.

Run from the repo root:
    python -m pytest source/skills/build-timeline/tests -q
"""

import contextlib
import datetime
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts" / "chrometa_to_jsonl.py"

SPEC = importlib.util.spec_from_file_location("chrometa_to_jsonl", SCRIPT)
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_RELS = "http://schemas.openxmlformats.org/package/2006/relationships"


def excel_serial(year, month, day, hour=0, minute=0):
    dt = datetime.datetime(year, month, day, hour, minute)
    delta = dt - MOD.EXCEL_EPOCH
    return delta.days + delta.seconds / 86400.0


def build_xlsx(path, rows, sheet_name="Sheet2", header=None, use_inline_for_col=None):
    """Build a minimal OOXML .xlsx zip containing one worksheet and shared strings."""
    header = MOD.EXPECTED_HEADER if header is None else header
    shared = []
    shared_index = {}

    def intern(text):
        if text not in shared_index:
            shared_index[text] = len(shared)
            shared.append(text)
        return shared_index[text]

    def row_xml(row_no, values):
        cells = []
        for col, val in zip(MOD.COLUMNS, values):
            if val is None:
                continue
            ref = f"{col}{row_no}"
            if isinstance(val, (int, float)):
                cells.append(f'<c r="{ref}"><v>{val}</v></c>')
            elif use_inline_for_col == col:
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(val))}</t></is></c>')
            else:
                idx = intern(str(val))
                cells.append(f'<c r="{ref}" t="s"><v>{idx}</v></c>')
        return f'<row r="{row_no}">{"".join(cells)}</row>'

    sheet_rows = [row_xml(1, header)]
    for idx, row in enumerate(rows, start=2):
        sheet_rows.append(row_xml(idx, row))

    workbook_xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<workbook xmlns="{NS}" xmlns:r="{RNS}">'
        f'<sheets><sheet name="{escape(sheet_name)}" sheetId="1" r:id="rId1"/></sheets>'
        f'</workbook>'
    )
    rels_xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<Relationships xmlns="{PKG_RELS}">'
        f'<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
        f'</Relationships>'
    )
    shared_xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<sst xmlns="{NS}">'
        + "".join(f"<si><t>{escape(s)}</t></si>" for s in shared)
        + "</sst>"
    )
    sheet_xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f'<worksheet xmlns="{NS}"><sheetData>{"".join(sheet_rows)}</sheetData></worksheet>'
    )

    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", rels_xml)
        zf.writestr("xl/sharedStrings.xml", shared_xml)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)


def sample_row(
    start=(2019, 7, 2, 16, 17),
    end=(2019, 7, 2, 16, 19),
    *,
    day=None,
    duration="2m",
    duration_minutes=2,
    annotation=None,
    task=None,
    activity="Drafting Letter - Word",
    url="null",
    client="Example Client",
    project="Working",
    exported="No",
    source_file="2019-07-01-to-2019-07-31-summary.xlsx",
):
    day_val = excel_serial(*start[:3]) if day is None else day
    return [
        source_file,
        day_val,
        excel_serial(*start),
        excel_serial(*end),
        duration,
        duration_minutes,
        annotation,
        task,
        activity,
        url,
        client,
        project,
        exported,
    ]


class ChrometaToJsonlTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.xlsx = self.dir / "export.xlsx"
        self.out = self.dir / "chrometa.jsonl"

    def run_cli(self, *extra_args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            MOD.main(["--xlsx", str(self.xlsx), "--out", str(self.out), *extra_args])
        summary = json.loads(buf.getvalue())
        ops = [json.loads(line) for line in self.out.read_text(encoding="utf-8").splitlines()]
        return summary, ops

    def test_conversion_dedup_collapse_cross_midnight_and_footer_skip(self):
        rows = [
            # Row 1 + duplicate without/with annotation -> annotated row wins
            sample_row(
                start=(2019, 7, 2, 16, 17),
                end=(2019, 7, 2, 16, 19),
                annotation=None,
                activity="306: Example v. Sample - Memo",
            ),
            sample_row(
                start=(2019, 7, 2, 16, 17),
                end=(2019, 7, 2, 16, 19),
                annotation="kept note",
                activity="306: Example v. Sample - Memo",
            ),
            # Two distinct non-empty annotations -> first wins, second in _collapsed_annotations
            sample_row(
                start=(2019, 10, 11, 8, 53),
                end=(2019, 10, 11, 9, 0),
                duration="7m",
                duration_minutes=7,
                annotation="first note",
                activity="Away Time",
            ),
            sample_row(
                start=(2019, 10, 11, 8, 53),
                end=(2019, 10, 11, 9, 0),
                duration="7m",
                duration_minutes=7,
                annotation="second note",
                activity="Away Time",
            ),
            # Cross-midnight activity: touches both 2019-07-03 and 2019-07-04
            sample_row(
                start=(2019, 7, 3, 23, 50),
                end=(2019, 7, 4, 0, 15),
                duration="25m",
                duration_minutes=25,
                activity="Late Review",
            ),
            # Ends at exact 00:00 -> half-open [start, end) touches 2019-07-05 only, not 2019-07-06
            sample_row(
                start=(2019, 7, 5, 23, 30),
                end=(2019, 7, 6, 0, 0),
                duration="30m",
                duration_minutes=30,
                activity="Midnight Boundary",
            ),
            # Trailing footer row with blank Start -> skipped
            [None, None, None, None, None, 64, None, None, None, None, None, None, None],
        ]
        build_xlsx(self.xlsx, rows, use_inline_for_col="I")

        summary, ops = self.run_cli("--timezone", "America/Vancouver")

        self.assertEqual(summary["rows_read"], 7)
        self.assertEqual(summary["footer_rows_skipped"], 1)
        self.assertEqual(summary["duplicates_collapsed"], 2)
        self.assertEqual(summary["activities"], 4)
        self.assertEqual(summary["cross_midnight_activities"], 1)
        self.assertEqual(summary["dates_with_rows"], 5)

        # First op deletes existing chrometa rows
        self.assertEqual(ops[0], {"op": "delete_prefix", "prefix": "activity:chrometa:"})

        # Verify deterministic SHA-1 native_id and annotation collapse
        expected_composite = "2019-07-02T23:17:00Z|2019-07-02T23:19:00Z|306: Example v. Sample - Memo|Example Client"
        expected_nid = hashlib.sha1(expected_composite.encode("utf-8"), usedforsecurity=False).hexdigest()[:16]
        set_ops_raw = {op["key"]: op["value"] for op in ops if op["op"] == "set"}
        set_ops = {
            k: json.loads(v)
            for k, v in set_ops_raw.items()
            if k != "source:chrometa:fetched_at"
        }
        self.assertTrue(set_ops_raw["source:chrometa:fetched_at"].endswith("Z"))

        first_row = set_ops[f"activity:chrometa:{expected_nid}"]
        self.assertEqual(first_row["raw_type"], "screen_work")
        self.assertEqual(first_row["raw_payload"]["annotation"], "kept note")
        self.assertEqual(first_row["raw_payload"]["url"], "null")
        self.assertNotIn("_collapsed_annotations", first_row["raw_payload"])

        away_composite = "2019-10-11T15:53:00Z|2019-10-11T16:00:00Z|Away Time|Example Client"
        away_nid = hashlib.sha1(away_composite.encode("utf-8"), usedforsecurity=False).hexdigest()[:16]
        away_row = set_ops[f"activity:chrometa:{away_nid}"]
        self.assertEqual(away_row["raw_payload"]["annotation"], "first note")
        self.assertEqual(away_row["raw_payload"]["_collapsed_annotations"], ["second note"])

        # Verify by-date merges: 456 days in [2019-01-01, 2020-04-01)
        merge_ops = {op["key"]: op for op in ops if op["op"] == "merge"}
        self.assertEqual(len(merge_ops), 456)
        self.assertEqual(len(merge_ops["index:activity:by-date:2019-07-03"]["add"]), 1)
        self.assertEqual(len(merge_ops["index:activity:by-date:2019-07-04"]["add"]), 1)
        self.assertEqual(len(merge_ops["index:activity:by-date:2019-07-05"]["add"]), 1)
        self.assertEqual(merge_ops["index:activity:by-date:2019-07-06"]["add"], [])
        self.assertEqual(merge_ops["index:activity:by-date:2019-07-06"]["drop_prefix"], "chrometa:")

        # Verify source metadata
        self.assertEqual(
            set_ops["source:chrometa:ranges"],
            [["2019-01-01T08:00:00Z", "2020-04-01T07:00:00Z"]],
        )

    def test_missing_file_raises(self):
        with self.assertRaises(MOD.ImportError_):
            MOD.main(["--xlsx", str(self.dir / "missing.xlsx"), "--out", str(self.out)])

    def test_missing_sheet_raises(self):
        build_xlsx(self.xlsx, [sample_row()], sheet_name="OtherSheet")
        with self.assertRaises(MOD.ImportError_):
            self.run_cli()

    def test_unexpected_header_raises(self):
        bad_header = list(MOD.EXPECTED_HEADER)
        bad_header[0] = "WrongColumn"
        build_xlsx(self.xlsx, [sample_row()], header=bad_header)
        with self.assertRaises(MOD.ImportError_):
            self.run_cli()

    def test_unparseable_start_raises(self):
        row = sample_row()
        row[2] = "not-a-serial"
        build_xlsx(self.xlsx, [row])
        with self.assertRaises(MOD.ImportError_):
            self.run_cli()

    def test_out_of_window_row_raises(self):
        build_xlsx(self.xlsx, [sample_row(start=(2020, 4, 2, 10, 0), end=(2020, 4, 2, 10, 15))])
        with self.assertRaises(MOD.ImportError_):
            self.run_cli()


if __name__ == "__main__":
    unittest.main()
