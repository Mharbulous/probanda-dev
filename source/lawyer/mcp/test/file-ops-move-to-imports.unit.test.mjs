// file_ops__move_to_imports (plan of 2026-11-29): a practice document is filed into the case
// data root's _imports folder, created when missing, never overwriting, never from a protected
// place. All files are synthetic.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { fileOpsMoveToImports } = await import("../build/file_ops/move-to-imports.js");
const { buildFileManagerToolDefinitions } = await import("../build/schema-gen.js");

function layout(t) {
  const library = mkdtempSync(join(tmpdir(), "move-to-imports-"));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const root = join(library, "0. CASE DATA");
  mkdirSync(join(root, "_practice", "firm"), { recursive: true });
  const matter = join(library, "L100 Sample v Example");
  mkdirSync(join(matter, "3. CORRESPONDENCE"), { recursive: true });
  const env = { ...process.env, COCLERK_CASE_DATA_ROOT: root };
  return { library, root, matter, env };
}

const refused = (fn, code) => assert.throws(fn, (err) => err.code === code);

test("a file is moved into _imports under its dated name, the folder created once, and nothing is overwritten", (t) => {
  const { root, matter, env } = layout(t);
  const source = join(matter, "3. CORRESPONDENCE", "export.xlsx");
  writeFileSync(source, "synthetic");
  const moved = fileOpsMoveToImports(source, "Client Details 2026-11-29.xlsx", env);
  assert.equal(moved.moved_to, join(root, "_imports", "Client Details 2026-11-29.xlsx"));
  assert.equal(moved.created_folder, true);
  assert.equal(existsSync(source), false, "a move, not a copy");
  assert.equal(readFileSync(moved.moved_to, "utf-8"), "synthetic");

  const second = join(matter, "export.xlsx");
  writeFileSync(second, "later");
  refused(() => fileOpsMoveToImports(second, "Client Details 2026-11-29.xlsx", env), "dest_exists");
  assert.equal(existsSync(second), true);
  const kept = fileOpsMoveToImports(second, undefined, env);
  assert.equal(kept.created_folder, false);
  assert.equal(kept.moved_to, join(root, "_imports", "export.xlsx"));
});

test("protected sources and bad names are refused before anything changes", (t) => {
  const { root, matter, env } = layout(t);
  const inPractice = join(root, "_practice", "firm", "x.csv");
  writeFileSync(inPractice, "x");
  refused(() => fileOpsMoveToImports(inPractice, undefined, env), "protected");
  mkdirSync(join(matter, "privileged"));
  writeFileSync(join(matter, "privileged", "p.csv"), "x");
  refused(() => fileOpsMoveToImports(join(matter, "privileged", "p.csv"), undefined, env), "protected");
  mkdirSync(join(matter, "0. CASE DATA"));
  writeFileSync(join(matter, "0. CASE DATA", "c.csv"), "x");
  refused(() => fileOpsMoveToImports(join(matter, "0. CASE DATA", "c.csv"), undefined, env), "protected");
  writeFileSync(join(matter, "ok.csv"), "x");
  refused(() => fileOpsMoveToImports(join(matter, "ok.csv"), "sub/name.csv", env), "invalid_filename");
  refused(() => fileOpsMoveToImports(join(matter, "missing.csv"), undefined, env), "not_found");
  refused(() => fileOpsMoveToImports("relative.csv", undefined, env), "invalid_path");
  assert.equal(existsSync(join(root, "_imports")), false, "no folder was created by a refusal");
});

test("the tool is served by the file-manager server", () => {
  assert.ok(buildFileManagerToolDefinitions().some((tool) => tool.name === "file_ops__move_to_imports"));
});
