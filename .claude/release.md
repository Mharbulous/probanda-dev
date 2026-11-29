# Release profile

Probanda's release profile for `/git-workflow:release`. A push to `main` is the release. Run commands from the repo root and call git as `git -C <repo root>`. If a check fails, stop and report its output, and never bump or push past it.

## Layout

- Version file: `source/<P>/plugin.json` for each plugin `P`. The built `plugins/<P>/.claude-plugin/plugin.json` is a build output, never edited by hand.
- Clean-tree paths: `source/`. Check: `git status --porcelain -- source/` prints nothing, so every source change being released is committed on `main`.
- Also commit: each rebuilt `dist/` bundle and `plugins/`.

## What changed

Run: `python scripts/release_set.py`

It runs `scripts/build_plugin.py --check` and `scripts/release_changes.py`, merges them, and prints the release set: one `released: P (last bump <hash>; from <sources>)` block per plugin with its change set (`git diff --name-status` over P's inputs since its last bump), and one `rebuild: <folder>` block per bundle to rebuild, with its `run:` commands.

- Exit 0 prints `nothing to release`: stop.
- Exit 1: continue with the plugins it lists. A plugin whose block says `(no change to its inputs since the bump)` is listed by `--check` alone, for example for a file mode.
- Exit 2: stop and report its output.

## Prepare

A server's bundle in `dist/` is committed, and the build copies it as it is. For each `rebuild:` block that `python scripts/release_set.py` printed, run its `run:` lines in order from the repo root. Call `tsc` and `bundle.mjs` with `node` directly: the package-install guard hook blocks `npm run`. Check: `tsc` exits 0, and `git status` shows the `dist/` file changed. Then run `python scripts/build_plugin.py --check`, and trust it only after that.

## Version rule

For each released plugin, read its change set (from `python scripts/release_set.py`) and apply the patch-or-minor table in the "Release" section of `CLAUDE.md`. Never reach 1.0.0. A break usually hides in one of these places:

- schema, migration or `migrate_*` files, or anything that changes how stored data is laid out;
- a tool's registration or input schema in a server's `src/`;
- `.mcp.json`, a hook's matcher, or `requires` in `plugin.json`;
- server code that opens, checks or refuses the user's data.

Write one line per plugin: `P: patch` or `P: minor`, then the reason. For a minor release, also write what each user must do and in what order.

A patch needs no go-ahead. A minor release needs a freeze, so show the lines to Brahm and wait for his go-ahead before bumping. In `/implement-queue`, nobody can answer: a **Minor go-ahead** on the issue (that command's step 4) is his go-ahead for the plugins it covers, and without one the run hands the issue back.

## Build

After the version bumps in `source/<P>/plugin.json`:

1. Run `python scripts/stamp_dependencies.py <each released plugin>`, which writes each one's version ranges. Exit 1 names each plugin `left behind`, whose range no longer accepts a dependency's new version: it is released too, as a minor. Without Brahm's go-ahead for that plugin, stop here. With it, bump it and run the script again with it added, until it exits 0.
2. Run `python scripts/build_plugin.py`. Check: `python scripts/build_plugin.py --check` exits 0.

## Checks

- `python scripts/check_plugin.py` prints `ALL CHECKS PASSED`. It includes layering and bundle purity.
- `python scripts/check_publishable.py --new-since origin/main` reports no new problems.

## Commit

For a minor release, add a body line `Users must: <the action>`.

## After push

Run no install or update command on this machine: claude.ai fetches the commit itself and each machine syncs from claude.ai. Give the versions and the commit, then:

- Patch: each machine picks it up on its own, possibly hours later.
- Minor: give Brahm the rollout, in this order:
  1. Freeze: no use of the affected plugin on any machine.
  2. On each machine, "Check for updates" in claude.ai. The machine's copy under `~/.claude/plugins/synced/` must show the new version, with a `.last-complete-round` later than the push.
  3. The user's action, such as a migration.
  4. Unfreeze.
