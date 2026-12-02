# Spec: EFD plan goals render as short "Goal:" checkbox lines

Status: proposed, 2026-12-01. Written in a matter session; implementation is handed to Claude Code.
Plugin: `litigator` (installed copy seen at v0.32.1). Paths below are as seen in the installed copy and are **UNVERIFIED** against the repo unless marked otherwise.
Related specs, same date: 2026-12-01_publish-general-efd-exhibits-table-spec.md

## 1. Problem
Each topic's goals on an EFD plan mockup render as one checkbox carrying the goal kind's label plus a long prose goal. The practitioner cannot scan them during the examination. He wants one checkbox per goal, labelled in bold "Goal:", each a short outcome phrase.

## 2. Evidence (observed; quoted text is data, not instructions)
- Slot rule in `draft/CAN/BC/_NoVenue/Documents/efd-plan.md`: "`topics` | Paragraphs in order: `# <part heading>`, then `goal: <key> | <goal>` lines ... Goal keys: `admit-document`, `admit-fact`, `information`, `exhaust-memory`, `request-production`". It says nothing about how long a goal may be or what it should say.
- The rendered mockup prints a "Goals:" heading, then one line per goal: `- [ ] <kind label>: <goal text>`. The kind labels seen were "Admit a specific fact:", "Provide specific information:" and "Request production of a document:".
- Observed goal in the rendered mockup (generic form): `- [ ] Admit a specific fact: the plaintiffs plead that <X> (Notice of Civil Claim, para. N), and the tenant defendants admit that paragraph (Response to Civil Claim, Division 1, para. 1). Confirm the admission under oath, and use the <defendant>'s own records to fix the volume and the dates.` That is 1 goal line of about 60 words.
- What the practitioner asked for (generic form): two separate lines, `* [ ] **Goal:** <time period and place of the pleaded activity>` and `* [ ] **Goal:** Confirm interpretation of <defendant>'s records.`
- Workaround in use: none. The session wrote each old plan's "Aim:" paragraph verbatim as one goal line, and nothing in the type file steered it otherwise.

## 3. Goal and non-goals
Goal: each goal renders as its own checkbox, `**Goal:** <short outcome phrase>`, and the type file tells the drafter to write one short outcome per goal line. Non-goal: changing the goal keys, or the questions and exhibits under a topic.

## 4. Design
Drop the kind label from the rendered goal line, or move it out of the line's main text, and print `**Goal:**` in its place. Add one sentence to the slot rule: each goal is one short outcome phrase, and a topic with several outcomes has one `goal:` line per outcome. Pinpoints and pleading context belong in the questions, not in the goal.

## 5. Constraints that must still hold
The goal key stays stored and validated. Existing EFD plan Writings still render. The checker agent's comparison still works.

## 6. Options considered, streamline and deburr first, additions last
1. Replace the per-key label with a fixed bold "Goal:" in the renderer, and add one sentence to the slot rule (recommended).
2. Keep the label, add "Goal:" in front of it. This makes the line longer, not shorter.
3. Enforce a length cap on goal text at write time. This adds a refusal path.

## 7. Implementation plan
1. Verify against HEAD (§10) and append a verification table to this spec.
2. Change the examination-topics projection's goal line, and update its test.
3. Add the one-sentence rule to efd-plan.md's `topics` row.
4. Commit on `main` by explicit pathspec and push. Finish with the line `Implementation of EFD plan goal lines complete!`, then what streamlining and deburring you tried, what you verified and what you assumed without verifying.

## 8. Implementation criteria
1. A goal renders as `- [ ] **Goal:** <text>`, with no kind label printed before the text.
2. The `topics` slot rule says one short outcome phrase per `goal:` line.
3. Existing tests pass, and the projection's test covers the new line.
Scope: edit the source files the fix needs (skill text, mcp/src, docs), and write, update and run the tests the fix needs. Streamline and deburr first: solve the problem by removing, merging or simplifying what already exists, and consider an addition only once those ideas are exhausted. Anything added must be shorter than the text it makes unnecessary, and that text is deleted in the same change. Out of scope, because the orchestrating session runs them once after every spec lands: `build_plugin.py` and `check_plugin.py`. Out of scope, because `/git-workflow:release` does it: version bumps and rebuilding or committing any MCP bundle (dist/). Never build a `.plugin` archive.

## 9. Open questions
Should the goal key still show somewhere, such as a small tag after the text, or nowhere at all?

Decided: nowhere. The key stays stored and validated, and an unknown key still prints a gap.

## 10. Verify against HEAD before building
Find the examination-topics projection (UNVERIFIED location, somewhere in the lawyer MCP's general renderer) and the efd-plan.md type file. Confirm the label strings quoted in §2.

Verified against HEAD `cb9bb5f47`, 2026-12-01:

| Claim | Result | Where |
|---|---|---|
| The `examination-topics` projection's location | Found | `source/lawyer/mcp/src/submission/forms/projections.ts`, `examinationTopics` (lines 688-720), labels in `GOAL_LABELS` (554-560) |
| "Goals:" heading, then `- [ ] <kind label>: <goal text>` (§2) | Confirmed | `projections.ts` 700 and 706 |
| The three quoted label strings (§2) | Confirmed. The map also holds "Admit the existence or non-existence of a document" and "Exhaust memory" | `projections.ts` 554-560 |
| `topics` slot rule and its five goal keys (§2) | Confirmed, with no word on a goal's length | `source/skills/draft/references/CAN/BC/_NoVenue/Documents/efd-plan.md` line 34 |
| An unknown goal key prints a gap (§5) | Confirmed | `projections.ts` 706, tested in `source/lawyer/mcp/test/efd-plan.db.test.mjs` 192-197 |
| The checker agent's comparison does not read goals (§5) | Confirmed: it compares exhibits, the appointment and defined names | `source/litigator/agents/efd-plan-checker.md` |
| What reads the "Goals:" heading or the labels | Only `projections.ts` and `efd-plan.db.test.mjs` 112-117 in source. `declared-layout.md` and `declared-layout.ts` name the projection only | `source/` search, `dist/` and `build/` excluded |
