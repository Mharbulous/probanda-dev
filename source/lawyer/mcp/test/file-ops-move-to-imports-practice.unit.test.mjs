// file_ops__move_to_imports: a practice export the practitioner left at the top of _practice is
// filed into _imports, while every file Probanda keeps in _practice stays protected. All files
// are synthetic.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { fileOpsMoveToImports } = await import("../build/file_ops/move-to-imports.js");

function layout(t) {
  const library = mkdtempSync(join(tmpdir(), "move-to-imports-practice-"));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const root = join(library, "0. CASE DATA");
  mkdirSync(join(root, "_practice", "firm"), { recursive: true });
  return { root, env: { ...process.env, COCLERK_CASE_DATA_ROOT: root } };
}

test("a stray export at the top of _practice is moved into _imports", (t) => {
  const { root, env } = layout(t);
  const stray = join(root, "_practice", "Client Details.xlsx");
  writeFileSync(stray, "synthetic");
  let moved;
  assert.doesNotThrow(() => { moved = fileOpsMoveToImports(stray, "Client Details 2026-12-01.xlsx", env); }, "a file Probanda did not create is not protected");
  assert.equal(moved.moved_to, join(root, "_imports", "Client Details 2026-12-01.xlsx"));
  assert.equal(existsSync(stray), false);
});

test("Probanda's own files in _practice stay protected", (t) => {
  const { root, env } = layout(t);
  const own = ["practice.db", "practice.db-wal", "time_pipeline.db", "practice.db.bak-20261201T000000Z", join("firm", "roster.csv")];
  for (const name of own) {
    const path = join(root, "_practice", name);
    writeFileSync(path, "synthetic");
    assert.throws(() => fileOpsMoveToImports(path, undefined, env), (err) => err.code === "protected", name);
    assert.equal(existsSync(path), true, name);
  }
});
