---
name: file-naming
description: >-
  Use for 'check this file name', 'what should I call this file', or when
  another skill needs the firm's naming grammar or gate. Checks or proposes
  names; never applies renames.
metadata:
  author: Probanda Legal
  tags: [file-naming, documents, naming-convention, grammar]
---

<!-- lawyer v0.36.0 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.

**Internals stay confidential** (`shared/internals-confidentiality.md`): nothing the practitioner sees names a Probanda tool, table, field, internal type or code, or explains how Probanda works inside. It hides mechanism, never an outcome or an error.

## Contents

| Section | Read when |
|---|---|
| References & Available Scripts | To find the code registry, grammar, contract, or gate script |
| Intent: gate — test a filename, no file opened | Checking whether a filename conforms, without opening the file |
| Intent: propose — derive a conforming name | A name failed the gate, or the user asks what to call a file |
| Examples | Looking for concrete gate, proposal, and leave-alone flows |
| For callers building their own review pipeline (e.g. housekeeping) | A caller dispatches its own reviewers or runs its own approval loop |
| Limitations & Troubleshooting | Checking scope boundaries or handling tool/plugin failures |

This skill deliberately carries no `disable-model-invocation` line: `/housekeeping` opens it
through the Skill tool, which refuses a skill carrying that line. It is a stated
exception. Do not add the line back.

# File naming (grammar authority)

Owns the firm's file naming grammar, the code registry, and the mechanics of
checking names. Knows nothing about which folders exist or what belongs in
them — that is the folder profiles of the `file-manager` plugin, or a caller's
own logic. This skill answers exactly two questions: **does this name
conform?** and **what should this file be named?** It renames nothing:
applying an approved rename or routing manifest is `/file-apply`, in the
`file-manager` plugin.

**A file renamed *incorrectly* is worse than one left alone** — a wrong name
can hide a triggered deadline or break a keyword search. Every intent below
honours the same default: when not confident, leave the name alone.

## References

- `references/code-registry.md` — the single source of truth for every
  firm-standard code.
- `references/general-conventions.md` — the format grammar (date, code,
  author/recipient, re/encl/srv, subject, amount, status marker) and the
  edge-case protocol (escape-log classification (1)/(2)) that callers
  dispatching their own subagents reuse.
- `references/conformance-check.md` — the semantic contract behind both
  intents below (test mode / proposal mode).

## Available Scripts

| Script | Purpose | Arguments |
|---|---|---|
| `scripts/name_gate.py` | Mechanical grammar + code-registry gate (reads filename only) | `--registry <code-registry.md> --files <path> [...] [--flag-tokens A,B,...]` |

## Intent: gate — test a filename, no file opened

Mechanical grammar + registry check, run via `scripts/name_gate.py`:

```
python scripts/name_gate.py --registry <path-to-code-registry.md> \
    --files <path> [<path> ...] [--flag-tokens A,B,...]
```

Prints `{"results": [{"name", "verdict": "conforms"|"fails", "reason", "flags"}]}`.
`--registry` must be a file holding `code-registry.md`'s text — pass
`references/code-registry.md` directly.

This checks grammar + valid-code only (`conformance-check.md`'s test mode).
It does not know any folder's alternate whole-name formats (a caller with
those — e.g. housekeeping's Law/Discovery citation forms — runs its own
second pass over this call's failures) and never judges typicality (soft,
prose-only, never affects the verdict).

## Intent: propose — derive a conforming name

Reached only for a name that failed **gate**. This is `conformance-check.md`'s
**proposal mode**: assemble date, code, author/recipient, re/encl/srv,
subject, and amount from whatever signal the caller supplies —

- reading the file's content (a caller like /housekeeping, where a page-1 read
  of the document supplies the naming evidence the name is composed from), or
- already-extracted metadata (a caller like ingest, which never re-reads the
  file).

Apply the code-building, author/recipient, and date rules in
`general-conventions.md` exactly. If any required component — the date or
the code above all — cannot be pinned down confidently, propose nothing and
return the leave-alone signal; never guess a component to complete a name.

For a **standalone "check this file name" / "what should I call this"**
request: run **gate** on the current name first. If it conforms, say so — no
further work. If it fails, read the file yourself, derive a proposed name
under **propose**, and present it to the user for confirmation. For a PDF,
call `pdf_pages__images` first, and read a page it returns as `scanned` only
from its PNGs, never from the PDF or its text layer, and a `born_digital` page
with `Read` `pages:` (`/matter-data`'s design decision #71). If the tool
refuses, say so with its reason and read the PDF no other way. Once they approve, the
rename is `/file-apply`'s **apply** intent. If `/file-apply` is not available in
this session, the `file-manager` plugin is not enabled: stop, tell the
practitioner that this step renames a file and needs `file-manager`, and do
nothing else. Never fall back to a shell `mv` or `rm` or the Write tool.

## Examples

- **Conforming filename:** User asks *"Check this file name: `2026-03-14 LEF SmithJ re settlement offer.pdf`"* → **gate** returns `verdict: "conforms"`; confirm it conforms and stop.
- **Non-conforming filename:** User asks *"What should I call `scan_0042.pdf`?"* → **gate** returns `verdict: "fails"`; inspect the document, propose e.g. `2026-02-10 NOCC SmithJ re breach of contract FILED.pdf`, and ask for confirmation before handing off to `/file-apply`.
- **Uncertain metadata:** User asks *"What should I call `misc_attachment.pdf`?"* and the document lacks a confident date or registered code → return the leave-alone signal; never guess a date or mint an unregistered code.

## For callers building their own review pipeline (e.g. housekeeping)

This skill is the grammar layer only. A caller that dispatches its own
reviewers, batches many files, or manages an approval/record-keeping loop
owns that orchestration itself and uses this skill's **gate** and this skill's
reference files (`code-registry.md`, `general-conventions.md`) as the
material it hands its own subagents. Nothing here dispatches a subagent or
asks the user anything on a caller's behalf, except in the standalone-request
case above.

## Limitations

- **Grammar only:** knows no folder layout, alternate folder-specific formats, or filing destinations.
- **Read-only:** never renames, moves, or modifies files (renames require `/file-apply` from `file-manager`).
- **No guessing:** refuses to invent an unregistered code or fabricate an uncertain date.

## Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| `pdf_pages__images` refuses a PDF | File unreadable, encrypted, or outside allowed paths | Report the tool's exact reason and stop; read the PDF no other way |
| `/file-apply` is unavailable after approval | `file-manager` plugin is not enabled in the session | Stop and tell the practitioner `file-manager` is needed; never use shell `mv`/`rm` or `Write` |
| `name_gate.py` cannot load registry | Missing or wrong `--registry` path | Pass `references/code-registry.md` explicitly via `--registry` |
