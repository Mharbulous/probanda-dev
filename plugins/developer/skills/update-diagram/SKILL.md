---
name: update-diagram
description: Use when the developer invokes /update-diagram on a diagram file or folder under docs/diagrams in the probanda-dev repo, or asks to bring one of those diagrams up to date with the code.
---

<!-- developer v0.18.2 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.
> **HTML pages.** Every HTML file this plugin writes is a human interface generated from its databases;
> never view, read, grep, parse, script over, author, or request a screenshot of one (you may present it to a human user, staging first where needed, and view screenshots the user provides).
> Rule and data to use instead: `shared/html-pages.md`.

# Update diagram

Maintainer-only. It ships in the `developer` plugin and runs in a Claude Code session opened in the probanda-dev checkout. Every path below is relative to that checkout's root.

A diagram under `docs/diagrams/` is a working document. It describes the repo as it is now, never a past design. Its tag (`data-based-on-commit` on the `<figure>`) names the commit the chart was last made true for, so that an update reads only `git diff <tag> HEAD` and not the whole codebase. An update is finished when both hold:

- every chart in the file is true for `HEAD`, and
- the tag names the `HEAD` whose sources were read.

Rules for every edit:

- The chart shows the present only. No "new", "changed", "formerly", dates or version numbers in a node or an edge.
- Show the repo's real structure. Invent no grouping node. Refer to people by role ("the developer", "the practitioner"), never by name.
- Keep the chart's level of detail. A change below it changes nothing in the chart.
- Never leave the tag behind after reading the sources, and never move it without reading them.

## Steps

1. **Target.** The argument is one `.html` file, or a folder, which means each `.html` in it, one file at a time through every step. Read the file whole. Its header comment gives the tag format.
2. **Base and head.** Run `git pull --ff-only`, then `git rev-parse HEAD`: that hash is the head. The base is the file's `data-based-on-commit`. If the file has no tag, or `git cat-file -e <base>` fails, there is no base: check every node and edge against the sources at the head, and say so in the report.
3. **What moved.** Run `git diff --stat <base> HEAD` for the whole repo. If it lists nothing but this diagram and its companion prose, the diagram is current: report that and stop, with no edit and no commit.
4. **The diagram's sources.** List every skill, agent, hook, script, tool and file the charts name, and find each one's path (`source/assignment.json` says which plugin ships a skill, agent or hook). Add the paths a companion prose file names as its sources. From step 3's list, mark the changed files among them, and each new file beside them (a new agent, script, reference or skill in the same folder or plugin) that the chart may now need to show. Skip `plugins/`, which is built from `source/`, and test files.
5. **Read the changes.** Run `git diff <base> HEAD -- <marked paths>` and read it in full. Run `git log <base>..HEAD -- <the diagram>` too: an edit to the diagram since the base did not move the tag, so the base still stands and the chart may already show part of the diff.
6. **Correct the charts.** For each change, read the source as it stands at the head, since a later commit may have undone an earlier one. Then make the node or edge say what the source says now. Add a node only for a part that exists, and remove one whose part is gone.
7. **Companion prose.** A `.md` file in the same folder that describes the same diagram carries its own commit line, which can be older than the diagram's tag. Diff from its own commit, by steps 3 to 6, correct it, and set its line to the head: one commit and one date, no list of earlier checks.
8. **Move the tag.** Set `data-based-on-commit` to the head's full 40-character hash and `data-updated` to now, with the UTC offset. In the visible stamp, set the link to the full hash, the `<code>` text to its first 8 characters and the time to match. Keep the stamp's other words. Do this even when no chart needed a change.
9. **Check.** Confirm the `<figure` tag and every `<pre class="mermaid">` block are intact. Have every chart rendered in a browser, by the session's own rules for browser work, and confirm each draws with no error text. If none can be rendered, report the render as not verified.
10. **Commit and push** the diagram and its prose, by the repo's CLAUDE.md. The commit that holds the new tag comes after the commit the tag names. That is expected: the next run's step 3 finds only these files changed and stops.
11. **Report.** One line per source change that changed a chart, saying what the chart now shows. Then the number of changes read that needed no edit, the old and new tag, and anything not verified.
