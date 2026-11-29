// The client details import's reading side (plan of 2026-11-29): an .xlsx read directly and a
// CSV, the proposed mapping and the columns that are never imported, and the splitting of
// joint clients, bracketed contact people and estates. All names and numbers are made up.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { xlsxBytes } from "./helpers/xlsx-fixture.mjs";

const { readSheet } = await import("../build/practice/spreadsheet.js");
const details = await import("../build/tools/practice/client-details.js");

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "client-details-unit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("an .xlsx is read directly: shared and inline strings, numbers, gaps and a date cell as an ISO date", (t) => {
  const path = join(folder(t), "Client Details 2026-11-29.xlsx");
  writeFileSync(path, xlsxBytes({
    Clients: [
      ["Client No", "Matter No", "Client Name", "Opened"],
      [],
      ["C-1", { inline: "L100" }, "Jane Sample & Co", { date: 43539 }],
      [7, null, "Tom Example"],
    ],
    Other: [["x"]],
  }));
  const sheet = readSheet(path);
  assert.deepEqual(sheet.sheets, ["Clients", "Other"]);
  assert.equal(sheet.sheet, "Clients");
  assert.deepEqual(sheet.headers, ["Client No", "Matter No", "Client Name", "Opened"]);
  assert.deepEqual(sheet.rows, [
    { row: 3, cells: ["C-1", "L100", "Jane Sample & Co", "2019-03-15"] },
    { row: 4, cells: ["7", "", "Tom Example"] },
  ]);
  assert.deepEqual(readSheet(path, "Other").headers, ["x"]);
  assert.throws(() => readSheet(path, "Missing"), /no sheet named "Missing"/);
});

test("a CSV is read with its rows numbered as the spreadsheet shows them, and other files are refused", (t) => {
  const dir = folder(t);
  const path = join(dir, "clients.csv");
  writeFileSync(path, 'Name,Notes\r\n\r\n"Ann Sample","two\nlines"\r\nBo Example,x\r\n');
  const sheet = readSheet(path);
  assert.deepEqual(sheet.rows, [{ row: 3, cells: ["Ann Sample", "two\nlines"] }, { row: 5, cells: ["Bo Example", "x"] }]);
  writeFileSync(join(dir, "old.xls"), "x");
  assert.throws(() => readSheet(join(dir, "old.xls")), /older Excel file/);
});

test("the proposed mapping comes from the headers, and identification and accounting columns are never mapped", () => {
  const headers = ["Client ID", "File No.", "Client Name", "AKA", "Email", "Cell Phone", "Work Phone", "Address", "City", "Province", "Postal Code",
    "Date of Birth", "ID Verified", "Occupation", "Source of Funds", "Trust Balance", "Hourly Rate", "Date Opened"];
  const mapping = details.proposeMapping(headers);
  assert.deepEqual(mapping, {
    client_number: "Client ID", matter_number: "File No.", name: "Client Name", other_names: ["AKA"], emails: ["Email"],
    phones: ["Cell Phone", "Work Phone"], opened: "Date Opened",
    addresses: [{ street: "Address", city: "City", region: "Province", postal_code: "Postal Code" }],
  });
  for (const header of ["Date of Birth", "ID Verified", "Occupation", "Source of Funds", "Trust Balance", "Hourly Rate"]) {
    assert.ok(details.heldBack(header), header);
  }
  assert.equal(details.heldBack("Client ID"), null);
  assert.throws(() => details.checkMapping({ name: "Client Name", other_names: ["Occupation"] }, headers), /not imported/);
  assert.throws(() => details.checkMapping({ name: "Nope" }, headers), /names no column/);
  assert.throws(() => details.checkMapping({ emails: ["Email"] }, headers), /needs the client's name/);
});

test("joint clients split into one person each; an organization keeps its ampersand and its bracketed contact person", () => {
  assert.deepEqual(details.splitJoint("John and Jane Sample"), ["John Sample", "Jane Sample"]);
  assert.deepEqual(details.splitJoint("Sample, John & Jane"), ["John Sample", "Jane Sample"]);
  assert.deepEqual(details.splitJoint("Ann Example; Bo Sample"), ["Ann Example", "Bo Sample"]);
  const org = details.readName("Sample & Sons Ltd. (Attn: Bo Example)", "", false);
  assert.deepEqual(org.parties.map((p) => [p.name, p.entity]), [["Sample & Sons Ltd.", "organization"]]);
  assert.deepEqual(org.contact_people, ["Bo Example"]);
  const aka = details.readName("Ann Example (aka Annie Example)", "", false);
  assert.deepEqual(aka.parties.map((p) => [p.name, p.other_names, p.doubts]), [["Ann Example", ["Annie Example"], []]]);
  const estate = details.readName("Estate of Carl Sample (Dana Sample, executor)", "", false);
  assert.deepEqual(estate.parties.map((p) => [p.name, p.entity, p.note]), [["Dana Sample", "person", "Executor of the estate of Carl Sample"]]);
  assert.equal(estate.parties[0].doubts.length, 1);
  assert.deepEqual(details.readName("Prince", "", false).parties[0].doubts, ["person or organization is not clear"]);
  assert.deepEqual(details.readName("Prince", "Individual", false).parties[0].doubts, []);
});
