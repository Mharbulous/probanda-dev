// readSheet and imports_scan on a workbook written with a namespace prefix on every element, a
// UTF-8 byte order mark, absolute relationship targets, non-rId relationship ids and the r
// namespace declared on the sheet element itself, as some accounting exporters write it. Also,
// imports_scan lists a file in _imports that is reached through a link. All data is synthetic.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { zipBytes } from "./helpers/synthetic-docs.mjs";

const { readSheet } = await import("../build/practice/spreadsheet.js");
const { imports_scan } = await import("../build/tools/practice/imports.js");

const BOM = "﻿";
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function prefixedWorkbook() {
  const cell = (ref, text) => `<x:c r="${ref}" t="inlineStr"><x:is><x:t>${text}</x:t></x:is></x:c>`;
  return zipBytes({
    "[Content_Types].xml": `${BOM}<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "xl/workbook.xml": `${BOM}<?xml version="1.0" encoding="utf-8"?><x:workbook xmlns:x="${MAIN}"><x:sheets><x:sheet name="Report" sheetId="1" r:id="R0a1b2c3d" xmlns:r="${REL}"/></x:sheets></x:workbook>`,
    "xl/_rels/workbook.xml.rels": `${BOM}<?xml version="1.0" encoding="utf-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="${REL}/worksheet" Target="/xl/worksheets/sheet1.xml" Id="R0a1b2c3d"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `${BOM}<?xml version="1.0" encoding="utf-8"?><x:worksheet xmlns:x="${MAIN}"><x:sheetData>` +
      `<x:row r="1">${cell("A1", "Client No")}${cell("B1", "Matter No")}${cell("C1", "Client Name")}${cell("D1", "Email")}</x:row>` +
      `<x:row r="2">${cell("A2", "C-1")}${cell("B2", "L1")}${cell("C2", "Ann Sample")}${cell("D2", "a@example.com")}</x:row>` +
      `</x:sheetData></x:worksheet>`,
    "[trash]/0000.dat": "junk",
  });
}

test("a workbook whose elements carry a namespace prefix reads like any other", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prefixed-xlsx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "export.xlsx");
  writeFileSync(path, prefixedWorkbook());
  let sheet;
  assert.doesNotThrow(() => { sheet = readSheet(path); }, "the workbook is read, not refused as having no sheet");
  assert.deepEqual([sheet.sheets, sheet.headers, sheet.rows.map((row) => row.cells)], [
    ["Report"],
    ["Client No", "Matter No", "Client Name", "Email"],
    [["C-1", "L1", "Ann Sample", "a@example.com"]],
  ]);
});

test("imports_scan lists a file in _imports reached through a link", async (t) => {
  const library = mkdtempSync(join(tmpdir(), "imports-link-"));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const root = join(library, "0. CASE DATA");
  mkdirSync(join(root, "_imports"), { recursive: true });
  const config = join(library, "probanda.json");
  writeFileSync(config, JSON.stringify({ version: 1, case_data_root: root }));
  const real = join(library, "elsewhere.csv");
  writeFileSync(real, "Client No,Client Name,Email\r\nC-1,Ann Sample,a@example.com\r\n");
  symlinkSync(real, join(root, "_imports", "Client Details 2026-12-01.csv"));
  const scan = await imports_scan({}, { ...process.env, COCLERK_CASE_DATA_ROOT: root, COCLERK_CONFIG_PATH: config });
  assert.deepEqual(scan.files.map((file) => file.file_name), ["Client Details 2026-12-01.csv"]);
});
