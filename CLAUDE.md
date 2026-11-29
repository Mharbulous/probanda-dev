Obey @COMMANDMENTS.md

# Probanda plugin repository

`Mharbulous/probanda-dev` is the only repo. All development happens here. It stays private: its history holds schema files. Source moved here from CoClerk: never edit it there. Plugins install only on the maintainer's machines, so experimental skills may ship, even maintainer-only ones. Never rebuild the abandoned public model (`public/` folder, `Probanda-app/Legal`).

## Plugins

| Plugin | Role | Requires | MCP server keys |
|---|---|---|---|
| `lawyer` | Base: firm records, time, billing, case data, everything shared, skills for any lawyer (`dyu`, `TLDR`). Displayed as "Lawyer" | - | `data`, `contacts-calendars-email` |
| `researcher` | What the law is | `lawyer` | `canlii`, `commons` |
| `litigator` | Court work on a matter | `lawyer`, `researcher` | |
| `solicitor` | Reserved, no skills | `lawyer` | |
| `file-manager` | Optional. Everything that renames, moves, changes or deletes a file Probanda did not create. Without it, Probanda only reads or copies such files | `lawyer` | `files` |
| `billing` | Optional. Time tracking and billing. `timekeeping` serves `time_pipeline__*` and `review_date__*`. Its other store tools stay in `lawyer`'s `data` for now | `lawyer` | `timecamp`, `timekeeping` |
| `developer` | Maintainer-only: Suggestion Box viewing and triage | `lawyer` | |

- **Layering:** a skill, agent or hook names nothing in a plugin its own plugin does not require. Exception: a ruling in `source/layering.json`. Check: `python scripts/check_layering.py`.
- **Commandment 7:** a step that moves, renames or trashes a file may call `file-manager` conditionally. Without it the step stops and tells the practitioner, with no shell fallback. A new rename, move or delete outside `file-manager` needs a ruling in `source/file-ops.json` for a stated number of occurrences, each one read, only of files Probanda created. Check: `python scripts/check_file_ops.py`.
- A hook ships in the plugin whose work it guards. Its matcher changes in the same commit as the name it matches.
- Skill and agent names are unique across plugins.
- `researcher` carries legal-commons' read side only: its gatekeeper skill, the `tech-support` agent, the pool read tools `research-agent` holds, and the server key `commons`. `source/researcher/hooks/commons-read-only.py` refuses the commons write tools. The push skills `consolidation-push` and `rule-sharing` are not part of Probanda, and no shipped file hands off to either.
- Design history: plugin split `docs/Plans/2026-10-13_four-plugin-split.md`, `file-manager` `docs/Plans/2026-10-14_file-admin-plugin.md`, `billing`'s timekeeping half (first built as `timekeeper`) `docs/Specs/2026-10-15_timekeeper-plugin-spec.md`, move to `billing` `docs/Plans/2026-11-10_plugin-reorganization-phase-1.md`.

## Build

- `source/skills/`: skill trees. `shared/` is copied whole into every plugin.
- `source/<plugin>/`: `plugin.json`, `roster.json`, agents, hooks, MCP servers.
- `source/assignment.json`: which plugin ships each skill, agent, hook and server.
- `plugins/<plugin>/`: built, replaced wholesale, never hand-edited.

Change source, run `python scripts/build_plugin.py`, commit the result. It copies each MCP server's committed `dist/` bundle as is, so after changing server code first rebuild the bundle (`tsc`, then `source/lawyer/mcp/scripts/bundle.mjs`), as `/git-workflow:release` does. Its `--check` reports drift but misses a stale bundle. `python scripts/check_plugin.py` checks the built plugins.

## Release

A push to `main` is the release. Use `/git-workflow:release`: it bumps each plugin whose built folder changed. A change under `source/skills/shared/` changes them all.

| Bump | When |
|---|---|
| Patch | Everything that worked keeps working with no user action, and old and new copies can safely share data. New features are patches |
| Minor | Anything else, e.g. migration or schema change, tool removed or its inputs changed, new required setup step (a credential, a settings allowlist), dependency range moved to a new minor, a server that refuses data an old copy wrote or writes data an old copy would damage |
| 1.0.0 | Only on entering the Claude Directory |

- claude.ai installs this repo as marketplace `Probanda_Legal_experimental` (listed as `probanda-dev`) and fetches commits itself, then each machine syncs from claude.ai. No session can trigger either sync.
- Never build a `.plugin` archive or ask for a manual upload.
- A machine's copy under `~/.claude/plugins/synced/` can be hours behind claude.ai: before reporting an installed version, check the time on its `.last-complete-round` file.
- A `Suggestion <id> item <n>` commit marks that item Implemented when a version bump ships it.

## Permanent names

Never rename a plugin, the marketplace or an MCP server key: tool names (`mcp__plugin_<plugin>_<server>__*`), agent names, install keys and `${CLAUDE_PLUGIN_DATA}` are built from them, so a rename strands installed copies and saved data. `displayName` and descriptions change freely. A marketplace name allows no space, so "Probanda Legal (experimental)" goes in `owner.name` and each plugin's `author.name`.

Retired, never reuse:
- Plugins: `probanda` (claude.ai still records it against every machine that installed it), `file-admin`, `practice`, `research`, `legal`, `timekeeper`, `tokeneconomizer`
- Marketplaces: `probanda`, `Probanda_Legal`
- Server key: `state`
- Repository: `Probanda-app/Legal`

## Supabase

Project `Probanda` (ref `nbzkuhgiqscjkypedqff`) in the `Mharbulous` organization: reach it only through the `supabase` server in `.mcp.json`, locked to it. Never touch `Probanda Web` (ref `grdjzhzmkmqjybkqmrul`), in probanda-web's separate Supabase account: `.claude/settings.json` denies the account-wide connector `mcp__c2e0eec9-3d82-4a9f-a49f-d44e1f7a126c__*`, which signs in there.

## Skills and agents

An autonomous process is a custom agent whose body holds only procedure: steps, order, stops, returns. Know-how (how to do a step) and know-what (facts, rules and conventions a step relies on) live in skills it preloads through frontmatter `skills:`, shared with the human-in-the-loop version. Existing skills and agents convert gradually. `tech-support` is the first agent to preload a skill.

## Cowork (sandboxed Linux VM)

- Paths in `.mcp.json`, hooks and scripts use `${CLAUDE_PLUGIN_ROOT}` or `${CLAUDE_PLUGIN_DATA}`, never absolute.
- MCP servers are self-contained bundles with no runtime install.
- Scripts are LF and executable.
- No top-level `bin/` in a plugin: Cowork will not install it.

## Mail terms

Never write a bare "delete" about mail in code, skills or documents.

- **Soft-delete** (allowed): move to the mailbox's Trash (`Deleted Messages` or `Deleted Items`), recoverable until the mail server empties it.
- **Permanently delete** (never): leave a message in no folder. No Probanda tool offers a delete, expunge or empty-Trash.
- **Move** (allowed): put in another folder. Removing the original is part of the move. Without server MOVE, `mail__move_messages` copies, confirms the copy, then removes only that original.

## Never commit

SQL files, schema DDL, databases, `.plugin` archives, handovers, E2E reports, client or matter data, secrets, maintainer-machine paths.

- Legacy exception: `.sql` files and DDL already in the data skills and data server bundle stay until each legacy store converts and leaves the list in COMMANDMENTS.md's Exception, so the full scan `python scripts/check_publishable.py` fails by design. No exception covers a maintainer-machine path.
- No change may add a problem. CI runs `--new-since <base>` on every PR and push to `main` (locally `--new-since origin/main`). Moved lines and renamed files add nothing.
- A problem ruled in `source/exception-rulings.json` is not new. Only a person adds a ruling. `--propose-ruling` prints the entry to rule on.
- The data server bundle holds problem lines, so it ships in `plugins/lawyer/` only. `file-manager`'s `files` bundle, built from the same source by a second entry point in `source/lawyer/mcp/scripts/bundle.mjs`, must carry none.
