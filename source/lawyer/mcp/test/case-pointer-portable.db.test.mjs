// The matter pointer on a library synced between two computers (#324). Each computer reaches the
// matter folder by its own absolute path, so the pointer's `matter_root` differs between them. A
// matter_data__query must not rewrite a pointer that differs from what it would write only in that
// field, or the two computers keep rewriting one synced file. A pointer that needs a real change is
// still rewritten.

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCaseData } from "./helpers/matter-data-fixture.mjs";

const { caseDataQuery } = await import("../build/case/backend.js");

const OTHER_ROOT = "D:\\Other Computer\\Litigation - Documents\\T9999 Scratch Matter";

/** A matter whose probanda.json and coclerk.json both hold `pointer(matterRoot)`, byte for byte. */
function matter(t, pointer) {
  const scratch = mkdtempSync(join(tmpdir(), "coclerk-case-pointer-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const matterRoot = join(scratch, "T9999 Scratch Matter");
  const caseDataDir = join(matterRoot, "0. CASE DATA");
  mkdirSync(caseDataDir, { recursive: true });
  writeCaseData(caseDataDir, "");
  const text = JSON.stringify(pointer(matterRoot), null, 2);
  for (const name of ["probanda.json", "coclerk.json"]) writeFileSync(join(matterRoot, name), text);
  const read = (name) => readFileSync(join(matterRoot, name));
  return { matterRoot, caseDataDir, text, read };
}

test("a query against a pointer holding another computer's matter_root leaves both pointer files' bytes unchanged", (t) => {
  const m = matter(t, () => ({
    schema_version: 5,
    matter_root: OTHER_ROOT,
    case_data_dir: "0. CASE DATA",
    evidence_sql_path: join("0. CASE DATA", "evidence.sql"),
  }));
  caseDataQuery(m.matterRoot, "SELECT 1 AS one");
  assert.equal(m.read("probanda.json").toString("utf-8"), m.text);
  assert.equal(m.read("coclerk.json").toString("utf-8"), m.text);
});

test("a pointer that needs a real change is still rewritten, with this computer's matter_root", (t) => {
  // An absolute case_data_dir inside the matter is healed to its relative form.
  const m = matter(t, (root) => ({
    schema_version: 5,
    matter_root: OTHER_ROOT,
    case_data_dir: join(root, "0. CASE DATA"),
    evidence_sql_path: join("0. CASE DATA", "evidence.sql"),
  }));
  caseDataQuery(m.matterRoot, "SELECT 1 AS one");
  for (const name of ["probanda.json", "coclerk.json"]) {
    const written = JSON.parse(m.read(name).toString("utf-8"));
    assert.equal(written.case_data_dir, "0. CASE DATA");
    assert.equal(written.matter_root, m.matterRoot);
  }
});

test("a missing coclerk.json is still written beside an unchanged probanda.json", (t) => {
  const m = matter(t, () => ({
    schema_version: 5,
    matter_root: OTHER_ROOT,
    case_data_dir: "0. CASE DATA",
    evidence_sql_path: join("0. CASE DATA", "evidence.sql"),
  }));
  rmSync(join(m.matterRoot, "coclerk.json"));
  caseDataQuery(m.matterRoot, "SELECT 1 AS one");
  assert.equal(m.read("probanda.json").toString("utf-8"), m.text);
  assert.equal(JSON.parse(m.read("coclerk.json").toString("utf-8")).case_data_dir, "0. CASE DATA");
});
