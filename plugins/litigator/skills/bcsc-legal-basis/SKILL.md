---
name: bcsc-legal-basis
description: >-
  Use when drafting Part 3 (Legal Basis) for a BCSC form (NOA/Petition/NOCC/RTC)
  after Part 1 exists; do not use for /solver, /narrator, /polish-substance, or /publish.
metadata:
  author: Probanda Legal
  tags: [litigation, bcsc, legal-basis, drafting]
---

<!-- litigator v0.32.2 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.

**Internals stay confidential** (`shared/internals-confidentiality.md`): nothing the practitioner sees names a Probanda tool, table, field, internal type or code, or explains how Probanda works inside. It hides mechanism, never an outcome or an error.

# bcsc-legal-basis -- Legal Basis (Part 3)

## Purpose

Interactively draft Part 3 (Legal Basis) for any BC Supreme Court form that uses an Orders/Facts/Law structure (Notice of Application Form 32, Petition Form 66, Notice of Civil Claim Form 1, or Response to Counterclaim Form 4). Reads the orders sought from Part 1, states the legal test and analogous authorities for each order from gathered sources, iterates with the practitioner until approved, and saves plain text to the substance folder. Form type does not change how the legal basis is drafted.

## Prerequisites

- A matter workspace with an initialized matter-data folder named by `{workspace}\probanda.json`'s `case_data_dir`.
- `part-1-orders-sought.md` in `<matter-data folder>\bcsc-form-substance\` (drafted via `/solver`).
- Legal research available via `/matter-data` or in the matter's `6. LAW/` folder.

## Instructions

### 1. Locate the substance folder

Ask the practitioner for the matter workspace path if not already known from context. The substance folder is a fixed path under the matter's matter-data folder, the one `{workspace}\probanda.json`'s `case_data_dir` names:

`<matter-data folder>\bcsc-form-substance\`

In Cowork, where the project mounts only the matter folder, first request access to the matter-data folder itself (never a parent or the firm root) and use the path the session sees.

If the matter-data folder does not exist, halt: "matter-data folder not found for `{workspace}`. Initialize the matter with `/matter-data` initialize." Do not substitute another folder, and never create the matter-data folder.

Create `bcsc-form-substance\` beneath it if it does not exist.

### 2. Read Part 1

Read `part-1-orders-sought.md` from the substance folder. This is required input -- if the file does not exist, halt: "Part 1 (Orders Sought) is missing. Run `/solver` first to draft the orders sought."

### 3. Gather legal authorities

**Primary source:** Invoke `/matter-data` to check whether legal authorities have been ingested for this matter. Request authority records organized by legal concept and criterion: authorities, concepts, concept-authority links, and legal criteria.

**Fallback:** If `/matter-data` has no legal authorities, read the matter's `6. LAW/` folder directly. Read all files in that folder -- these are the practitioner's collected legal research documents.

If both sources are empty, write a placeholder to `part-3-legal-basis.md`:
```
(Part 3 placeholder -- no legal authorities available. Add legal research
to the 6. LAW/ folder or ingest authorities via /matter-data, then re-run
/bcsc-legal-basis.)
```
Inform the practitioner and halt. Do not draft legal argument from training knowledge.

### 4. Check for existing draft

If `part-3-legal-basis.md` exists in the substance folder (and is not a placeholder), read it and present as the starting point: "This is the current draft of the legal basis. Would you like to revise it or start fresh?"

### 5. Draft legal basis

Structure: one section per order from Part 1 (see `## Examples` for the target format).

For each order:

**A. Sources of authority** -- Identify the primary statutory or rule authority (e.g., Supreme Court Civil Rules, Rule 10-4). Cite alternative sources if relevant.

**B. Legal test** -- State the applicable legal test. Use direct quotes from the authorities where available. Cite with pinpoint references.

**C. Analogous cases** -- Discuss cases from the gathered authorities that applied the test in factually similar circumstances. Draw explicit analogies to the facts of this matter.

**Rules:**
- Every legal proposition must have a pinpoint citation to an authority from Step 3.
- Cite only authorities from the gathered sources, never training knowledge.
- If the gathered sources do not support a particular order, flag it: "No authority found for Order N in the available sources. The practitioner may need to add research to 6. LAW/."

### 6. Interactive loop

Present the draft. Accept feedback, revise, repeat. Continue until the practitioner approves.

### 7. Write output

On approval, write to `{substance_folder}\part-3-legal-basis.md`.

- Plain text, UTF-8 encoding
- No markdown formatting
- No JSON
- Preserve the section-per-order structure from Step 5

### 8. Handoff

After writing: "Legal basis saved to `part-3-legal-basis.md`. Start a new session and run `/narrator` to draft the relevant facts."

## Examples

### Draft order section (`part-3-legal-basis.md`)

```text
ORDER 1: Injunction restraining the Defendant from entering the premises

The Court's jurisdiction to grant an interlocutory injunction is found in
Supreme Court Civil Rules, Rule 10-4 and the Law and Equity Act, RSBC
1996, c 253, s 39.

The test for granting an interlocutory injunction was stated in RJR-MacDonald
Inc v Canada (Attorney General), [1994] 1 SCR 311 at 334: the applicant must
establish (a) a serious question to be tried, (b) irreparable harm if the
injunction is not granted, and (c) the balance of convenience favours
granting the injunction.

In Smith v Jones, 2023 BCSC 456 at paras 23-27, the Court granted an
injunction in factually analogous circumstances where the defendant...
```

## Limitations

- **Source-bound citations:** Does not draft legal argument or supply case citations from model training knowledge.
- **Single output artifact:** Writes only `{substance_folder}\part-3-legal-basis.md` as plain UTF-8 text; never touches `.docx` templates or Word files.
- **Out of scope:** Use `/solver` for Part 1 (Orders Sought), `/narrator` for Part 2 (Relevant Facts), `/polish-substance` for holistic review, and `/publish` with `publish-bcsc-form` for blank form generation or final assembly.

## Troubleshooting

| Symptom / Error | Cause | Solution |
| --- | --- | --- |
| Matter-data folder missing | Matter has not been initialized | Halt with the step 1 message and direct the practitioner to run `/matter-data` initialize; never create or substitute a folder. |
| Cowork cannot see the matter-data folder | Only the matter folder is mounted | Request access to the matter-data folder itself (never a parent or firm root) and use the session-visible path. |
| `part-1-orders-sought.md` missing | Part 1 has not been drafted yet | Halt with the step 2 message and direct the practitioner to run `/solver` first. |
| No authorities in `/matter-data` or `6. LAW/` | Legal research has not been added or ingested | Write the step 3 placeholder to `part-3-legal-basis.md`, inform the practitioner, and halt. |
| No authority supports a specific order | Gathered research lacks coverage for that relief | Flag the gap using the step 5 wording so the practitioner can add research to `6. LAW/`. |
