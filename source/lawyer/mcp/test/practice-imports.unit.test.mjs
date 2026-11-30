// practice_data__imports_scan and imports_record (plan of 2026-11-29): the files in _imports,
// or named, are told apart by their headers (a saved layout first), and a file once loaded is
// reported as loaded while a later export is not. All files are synthetic.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { xlsxBytes } from "./helpers/xlsx-fixture.mjs";

const { imports_scan, imports_record, classifyHeaders } = await import("../build/tools/practice/imports.js");

function layout(t, accounting = {}) {
  const library = mkdtempSync(join(tmpdir(), "practice-imports-"));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const root = join(library, "0. CASE DATA");
  mkdirSync(join(root, "_imports"), { recursive: true });
  const config = join(library, "probanda.json");
  writeFileSync(config, JSON.stringify({ version: 1, case_data_root: root, accounting }));
  return { library, root, env: { ...process.env, COCLERK_CASE_DATA_ROOT: root, COCLERK_CONFIG_PATH: config } };
}

test("each file in _imports is matched to its import by its headers, a saved layout first", async (t) => {
  const { library, root, env } = layout(t, {
    csv_mapping: { column_map: { clientID: "Client", matterID: "Matter", TrustBalance: "Trust Bal" } },
  });
  writeFileSync(join(root, "_imports", "Client Details 2026-11-29.xlsx"),
    xlsxBytes({ S: [["Client No", "Matter No", "Client Name", "Email"], ["C-1", "L1", "Ann Sample", "a@example.com"]] }));
  writeFileSync(join(root, "_imports", "Trust 2026-11-29.csv"), "Client,Matter,Trust Bal\r\nC-1,L1,10\r\n");
  writeFileSync(join(root, "_imports", "Phone 2026-11-29.csv"), "First Name,Last Name,E-mail Address,Mobile Phone\r\nAnn,Sample,a@example.com,604-555-0101\r\n");
  writeFileSync(join(root, "_imports", "notes.txt"), "x");
  const matterFile = join(library, "letter.pdf");
  writeFileSync(matterFile, "%PDF");

  const scan = await imports_scan({}, env);
  const kinds = Object.fromEntries(scan.files.map((file) => [file.file_name, file.kind]));
  assert.deepEqual(kinds, {
    "Client Details 2026-11-29.xlsx": "client_details",
    "Trust 2026-11-29.csv": "trust_listing",
    "Phone 2026-11-29.csv": "phone_contacts",
    "notes.txt": "unclear",
  });
  assert.ok(scan.files.every((file) => file.in_imports && file.loaded === null));
  const named = await imports_scan({ paths: [matterFile] }, env);
  assert.deepEqual([named.files[0].kind, named.files[0].in_imports], ["matter_document", false]);
});

test("a recorded file is reported as loaded; a later export with other bytes is not", async (t) => {
  const { root, env } = layout(t);
  const first = join(root, "_imports", "Client Details 2026-11-29.csv");
  writeFileSync(first, "Client No,Client Name,Email\r\nC-1,Ann Sample,a@example.com\r\n");
  await imports_record({ path: first, kind: "client_details" }, env);
  const later = join(root, "_imports", "Client Details 2026-12-15.csv");
  writeFileSync(later, "Client No,Client Name,Email\r\nC-2,Bo Tester,b@example.com\r\n");
  const scan = await imports_scan({}, env);
  const loaded = Object.fromEntries(scan.files.map((file) => [file.file_name, file.loaded?.kind ?? null]));
  assert.deepEqual(loaded, { "Client Details 2026-11-29.csv": "client_details", "Client Details 2026-12-15.csv": null });
  await assert.rejects(imports_record({ path: first, kind: "pleading" }, env), /kind must be one of/);
});

test("headers that fit no import are unclear", () => {
  assert.equal(classifyHeaders(["Date", "Description", "Amount"], {}).kind, "unclear");
});
