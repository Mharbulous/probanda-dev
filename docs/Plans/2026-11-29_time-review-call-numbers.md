# Plan: show the other party's number on Time Review call blocks

Date: 2026-11-29. Repo: `Mharbulous/probanda-dev`. Plugin affected: `billing` (and `lawyer`, which ships the data server bundle built from the same source).
For the implementer: this plan is self-contained. Read the repo's `CLAUDE.md` and the commandments file it points to first. Suggested repo path for this file: `docs/Plans/2026-11-29_time-review-call-numbers.md`.

## 1. The problem

On the Time Review page a call block reads "Telephone call (answered, 3 minutes), other party not recorded", and its evidence table shows only `kind`, `ids`, `count`, `start`, `end`, `abuts` and a `summary` with no number. The practitioner cannot review phone time without at least the other party's number. He also wants the direction, and a name where one is known.

## 2. Findings (verified)

The number is captured and stored correctly. It is lost in one line of the consolidated day read, and everything after that line never sees it.

| Stage | File | Verdict |
|---|---|---|
| Import | `source/skills/timecamping-data/scripts/import_calls.py`, `import_call_file.py`, `import_iphone_calls.py` | Correct. Number, direction, outcome and duration are all written. |
| Storage | `telus_calls` in the timecamping database (`schema.sql` lines 148 to 164) | Correct. The row in the screenshot (id 4462, 2026-07-30) holds `phone_number` in E.164, `action_result` `answered`, `duration_seconds` 167, and `raw_payload.direction` `Incoming`, `raw_payload.provider` `iphone`. Its `contact_name` is the **empty string**, not NULL. |
| **Evidence assembly** | `source/skills/timecamping-data/references/splice.sql`, the `telus_calls` branch of the `evidence` CTE (about line 295) | **The bug.** The summary is `COALESCE(c.contact_name, c.phone_number) \|\| ' (' \|\| action_result \|\| ', ' \|\| duration \|\| 's)'`. Importers store an absent name as `''`, so `COALESCE` returns `''` and the number is dropped. The line becomes ` (answered, 167s) [iPhone]`. |
| Saved evidence | `time-review/day-read.ts` `rowsFromLines`, `tools.ts` `timeReviewSaveEvidence` | Faithfully saves the damaged summary as the row's `summary`. No other call field is saved. |
| Judging | `source/billing/agents/day-reviewer.md` | Sees no number, so it truthfully writes "other party not recorded" and flags `matter:no evidence`. |
| Page | `time-review/page.ts` `fieldRows` | Prints the saved row's fields as raw key/value pairs. Nothing is hidden here, but nothing useful is there to show. |

Two further gaps in the same line of SQL:

- When a carrier name **is** present, the name replaces the number, so the number is still not shown.
- Direction is never in the summary, although it is stored for every iPhone and Rogers call and for about 70% of Telus calls (older Telus files do not record it).

Scale on the practitioner's database (2026-11-29): all 2,996 iPhone calls have an empty name, so every call only the iPhone logged shows no number. 95 of 252 Rogers calls and roughly 370 of 2,084 Telus calls are affected the same way. 15 calls in total are genuinely withheld (`phone_number` `''` or `anonymous`).

The standing `FACT` lines (the carrier contact directory) are unaffected: that branch already filters `contact_name <> ''`.

## 3. Design

Three slices, in order. Slices 1 and 2 are the fix. Slice 3 is the wording the reviewer agent uses. One PR is fine.

### Slice 1: fix the summary (the root cause)

File: `source/skills/timecamping-data/references/splice.sql`, `telus_calls` branch of `evidence`. The `calls` CTE already exposes `direction`, `withheld`, `phone_number`, `contact_name`.

New summary, in this order:

```
[<Direction> ]<who> (<action_result>, <N>s)<marks>
```

- `<Direction>` is `Incoming ` or `Outgoing ` when `direction` is not NULL, otherwise nothing.
- `<who>` is:
  - `withheld number` when `c.withheld` is true;
  - `<name> <number>` when `NULLIF(TRIM(c.contact_name), '')` is not NULL;
  - `<number>` otherwise.
- `<marks>` unchanged (`[also on iPhone…]`, `[iPhone]`).

Examples: `Incoming +16045550101 (answered, 167s) [iPhone]`, `Outgoing Jesse Marlowe +16045550172 (answered, 540s)`, `+16045550103 (missed, 0s)`, `Incoming withheld number (answered, 60s) [also on iPhone, withheld caller]`.

Notes:

- Merging depends on a byte-identical summary. Two back-to-back calls with the same party and outcome still merge exactly as before, and nothing else changes in the merge rule.
- Update the header comment of `splice.sql` and the `tc` description in `source/skills/timecamping-data/SKILL.md` (the "Reading a day's consolidated evidence" list) to state the new format.
- `backfill.sql` has no call branch that prints a summary, so it needs no change. Confirm by reading it.
- `splice.sql` is an existing legacy `.sql` file under the commandments' exception. Editing it adds no new publishable problem. Do not add any new `.sql` file.

### Slice 2: carry the call's facts to the page as fields, and show them readably

Follow the pattern `day_save.sql` already uses for TimeCamp entries (`entry` rows become `entries` on a `timecamp_time_entries` line).

1. `source/skills/timecamping-data/references/day_save.sql`: add a fourth row kind, `call`: `k` = `telus_calls.id` as text, `v` = a JSON object

   ```
   { "number": <phone_number, or null when '' or 'anonymous'>,
     "direction": <raw_payload.direction or null>,
     "name": <NULLIF(TRIM(contact_name), '')>,
     "known_as": <JSON array of every distinct non-empty contact_name any telus_calls row, on any date, gives a number with the same last 10 digits; [] when none or when withheld>,
     "provider": <COALESCE(raw_payload.provider, 'telus')>,
     "result": <action_result>,
     "seconds": <duration_seconds> }
   ```

   for the target date's rows. `known_as` is how an iPhone call (which never has a name) gets the name a carrier's log gave the same number on another day. Keep every spelling, as the `FACT` branch does. Update the file's header comment.

2. `source/lawyer/mcp/src/time-review/day-read.ts`: collect `kind === "call"` into a `Map<string, CallDetail>`, pass it to `rowsFromLines`, and for `source === "telus_calls"` set `row.calls = ids.map(id => calls.get(id) ?? null)`. Unlike entries, a missing call detail is not an error (use null). Export the `CallDetail` type from `records.ts` and add `calls?: (CallDetail | null)[]` to the documented row shape there.

3. `source/lawyer/mcp/src/schema/time-review.ts`: in the `time_review__save_evidence` description, add that a `telus_calls` line also has `calls`, each member's `{ number, direction, name, known_as, provider, result, seconds }` in order. Regenerate whatever `schema-gen.ts` produces from it.

4. `source/lawyer/mcp/src/time-review/page.ts`: in `cardHtml`, render a `telus_calls` evidence row with a dedicated function instead of `fieldRows`. One small table per member call, labelled in plain words:

   | Label | Value |
   |---|---|
   | Call | `Incoming call` / `Outgoing call` / `Call (direction not recorded)` |
   | Number | the number formatted for reading (`+1 604-555-0101` for an 11-digit NANP number, otherwise as stored), as a `tel:` link; `Withheld` when null |
   | Name | `name`, else `known_as` joined with " / ", else omit the row |
   | Result | `result`, and the duration as minutes and seconds |
   | When | start to end in the practice's local time, as the card's own times are shown |
   | Logged by | `provider`, plus "also on iPhone" when the summary carries that mark |

   Escape every value with `escapeHtml`. Keep the raw `summary` below it in the existing small style, so nothing the reviewer saw is hidden.

5. **Days already saved.** `time_review__save_evidence` refuses a judged day, and a judged day must keep the evidence it was judged on, so stored records are not rewritten. Instead, when a `telus_calls` row in saved evidence has no `calls` field, the page reads the detail live:

   - Add to `day-read.ts` an exported `readCallDetails(date, env): Map<string, CallDetail>` that runs `day_save.sql` for the date through the same Python driver (reuse `PY_HELPER`'s connection code; a second small helper that runs only the `extra` statement is fine) and returns the `call` rows. If the database is absent or the read fails, return an empty map and let the card say "Call details could not be read on this computer" under the summary. Never fail the page.
   - In `server.ts`, where a day's cards are built (`evidenceOf` / `day`), call it once per day only when that day's evidence has a `telus_calls` line without `calls`, cache the result beside the cached evidence, and pass it into `renderDayCards` (extend `DayParts`).
   - This is a read of one source table after the gate has released for that day, which the `timecamping-data` skill permits. It writes nothing.

   Result: the card in the screenshot shows its number and "Incoming call" as soon as the fix ships, with no re-gathering.

6. **Stale descriptions.** Blocks already staged keep the text "other party not recorded". Do not rewrite stored descriptions in code. With the number on the card the practitioner can use Correct. A day not yet judged gets the right text when its evidence is saved and staged again. State this in the PR body.

### Slice 3: reviewer wording

- `source/skills/timecamping/reference/inference.md` (the reference the day reviewer reads): add one short rule where call evidence is discussed. A call block's description names the direction and the other party as the evidence gives them: the practice contact or carrier name when the evidence names one, otherwise the number, for example "Telephone call from +1 604-555-0101 (answered, 3 minutes)". "Other party not recorded" is only for a withheld number.
- `source/skills/vet-billable-time/SKILL.md` line 49 says a call's evidence names its direction, duration and outcome. Add "and the other party's number".
- Keep both additions to a sentence each. These skills have wiring tests that count or match text (`source/skills/timecamping/tests/`), so run them.

## 4. Out of scope, recommended as a follow-up

**Practice contact and matter name on the card.** The page is served by billing's `timekeeping` server, which has no access to the practice store. Matching a number to a practice contact and that contact's matters exists today only in `timecamping_data__calls` on the `lawyer` data server (`source/lawyer/mcp/src/timecamping/calls.ts`, match on the last 10 digits, minimum 7). Bringing that to the page needs a decision on where the match is stored (a new field on the saved evidence written by the session after `save_evidence`, or a read of the practice store from the timekeeping server), and it touches the layering rules. Plan it separately. Slice 2's `known_as` gives a carrier-directory name in the meantime, and Slice 3 lets the reviewer use any contact name already in the day's evidence.

## 5. Tests

Add or change, test first:

1. `source/lawyer/mcp/test/timecamping-calls.db.test.mjs` (it already runs `splice.sql` against seeded calls): assert the `tc` summaries for an iPhone call with `contact_name` `''` (number present, starts with `Incoming `), a named carrier call (name then number), a call with no direction (no direction word), and a withheld call (`withheld number`). The existing pairing assertions parse only the `[also on iPhone…]` mark and the `[iPhone]` suffix, so they should still pass.
2. `source/lawyer/mcp/test/time-review-save-day.db.test.mjs`: a saved `telus_calls` line has `calls` with the seeded number, direction and `known_as` drawn from a call on another date.
3. `source/lawyer/mcp/test/time-review-page.db.test.mjs`: (a) a card citing a `telus_calls` row with `calls` renders the number, direction and name, escaped; (b) a card whose saved row has no `calls` renders them from the live read; (c) with the timecamping database absent the page still renders and shows the fallback sentence.
4. `source/lawyer/mcp/test/timecamping.db.test.mjs` contains summary text of the form `…s)`: read it and update any expectation of the old call summary.
5. A unit test for the number formatter (11-digit NANP, other lengths, null).
6. Before finishing, search `source/` (outside `dist/` and `plugins/`) for other fixtures that hold an old-format call summary: any test, script, JSON or Markdown file naming `telus_calls` or a `tc` line.

Known unrelated failures in a cloud container, on `main` too: `test/research-preflight.unit.test.mjs` (3) and `research-preflight.db.test.mjs` (2).

## 6. Build, checks and release

1. In `source/lawyer/mcp`: `npm run build && npm run bundle`.
2. From the repo root: `python scripts/build_plugin.py`, then `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py`, and `python scripts/check_publishable.py --new-since origin/main`.
3. Commit source, the rebuilt `dist/` bundles and `plugins/` together. Never hand-merge the generated bundle: on a conflict take `main`'s and rebuild.
4. Version bump at release (`/git-workflow:release`, from `main` only): **patch** for `billing` and `lawyer`. Old and new copies can share data: `calls` is an added optional field, and a row without it is handled by the live read.
5. PR body: start with the two attribution lines the project requires, and follow the repo's PR template.

## 7. Acceptance

- On 2026-07-30 the 08:45 block's card shows "Incoming call", the caller's number as a link, the result and duration, and "Logged by iPhone", without the day being gathered again.
- A newly gathered day's call lines carry direction and number in `summary`, and its staged call blocks name the number or a name in their description.
- A withheld call says so plainly.
- No stored `day_evidence` or `block` record is rewritten by this change.
