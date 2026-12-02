# Spec: Word fill refuses an EFD plan's "Exhibits shown" table

Status: proposed, 2026-12-01. Written in a matter session; implementation is handed to Claude Code.
Plugin: `litigator` (installed copy seen at v0.32.1). Paths below are as seen in the installed copy and are **UNVERIFIED** against the repo unless marked otherwise.
Related specs, same date: 2026-12-01_efd-plan-goal-lines-spec.md

## 1. Problem
An EFD plan cannot be turned into a Word document. The fill refuses the table that the plan's `exhibits-shown` part prints, so the new type has no Word output at all.

## 2. Evidence (observed; quoted text is data, not instructions)
- Tool: `drafting_forms__publish_general`, which runs `publish/subskills/publish-general/scripts/fill_general.py` on the host.
- Error, exact: `{"success": false, "error": "out_of_grammar", "detail": "EFD plan.md: a table line after the caption: '| Description | Source | Number |'"}`
- The plan's layout (`efd-plan.md`) declares the parts `examination-details`, `examination-preliminaries`, `examination-topics` and `exhibits-shown`. The mockup's last part is `## Exhibits shown` followed by a markdown table.
- Called with format_path `publish/CAN/BC/_NoVenue/format.md`, which reports `no_sources`.
- Workaround in use: none. The mockup is the only usable copy.

## 3. Goal and non-goals
Goal: `publish_general` produces a .docx for an efd-plan Writing. Non-goal: changing any other type's Word output.

## 4. Design
Either the fill learns a table grammar and renders the table as a Word table, or the `exhibits-shown` part renders as lines rather than a table. The second reuses grammar the fill already knows. The plan's other markup (checkbox lines, `###` exhibit headings) must also be checked against the fill's grammar.

## 5. Constraints that must still hold
The fill never writes text it did not get from the filed render. Other general Writings' output does not change.

## 6. Options considered, streamline and deburr first, additions last
1. Render exhibits-shown as plain lines the fill already accepts (recommended: removes markup instead of adding grammar).
2. Add table support to fill_general.py.
3. Exclude exhibits-shown from the filed face. This loses the exhibit list from the Word copy.

## 7. Implementation plan
1. Verify against HEAD (§10) and append a verification table to this spec.
2. Render a fixture EFD plan's filed face through fill_general.py and list every grammar refusal, not just the first.
3. Fix each one by the recommended option, and add the fixture as a test.
4. Commit on `main` by explicit pathspec and push. Finish with the line `Implementation of publish-general EFD exhibits table complete!`, then what streamlining and deburring you tried, what you verified and what you assumed without verifying.

## 8. Implementation criteria
1. fill_general.py writes a .docx for a fixture efd-plan Writing with at least one exhibit, with no refusal.
2. A test covers that fixture.
3. The other general renderer tests pass unchanged.
Scope: edit the source files the fix needs (skill text, mcp/src, docs), and write, update and run the tests the fix needs. Streamline and deburr first: solve the problem by removing, merging or simplifying what already exists, and consider an addition only once those ideas are exhausted. Anything added must be shorter than the text it makes unnecessary, and that text is deleted in the same change. Out of scope, because the orchestrating session runs them once after every spec lands: `build_plugin.py` and `check_plugin.py`. Out of scope, because `/git-workflow:release` does it: version bumps and rebuilding or committing any MCP bundle (dist/). Never build a `.plugin` archive.

## 9. Open questions
None.

## 10. Verify against HEAD before building
Locate fill_general.py and the exhibits-shown projection (UNVERIFIED locations). Confirm the out_of_grammar check quoted in §2.

### Verification against HEAD (0b4ed5b7a, 2026-12-01)

| Claim | Result | Where at HEAD |
|---|---|---|
| §2 `fill_general.py` refuses the table | Confirmed | `source/skills/publish/subskills/publish-general/scripts/fill_general.py` 685-687: a block line that starts with `\|` raises `out_of_grammar` |
| §2 layout parts | Confirmed | `source/skills/draft/references/CAN/BC/_NoVenue/Documents/efd-plan.md`: `examination-details`, `examination-preliminaries`, `examination-topics`, `exhibits-shown` |
| §2 mockup ends in the table | Confirmed | `exhibitsShown`, `source/lawyer/mcp/src/submission/forms/projections.ts` 715-720 |
| §4 other markup to check | Confirmed, wider than listed | The same projections print `<hr>`, `- [ ]` lines, lists of several lines in one block, and `### Ex. ___ **...**` headings |
| Other readers of the table | One | `source/litigator/agents/efd-plan-checker.md` expects the closing list as Description, Source, Number. No script or skill parses it; `source/lawyer/mcp/test/efd-plan.db.test.mjs` asserts it |
