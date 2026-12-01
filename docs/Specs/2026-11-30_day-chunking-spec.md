# Day chunking for parallel review: specification

**Date:** 2026-11-30
**Status:** Confirmed. The design in section 2 is confirmed by the maintainer. On 2026-11-30 the maintainer took the recommendation on each of section 12's four decisions: Z = 250,000, forced split, a 5-minute floor, and interactive mode hands a day over Y to Parallel mode.
**Replaces:** the whole-day rule of `/timecamping` Step 4 (`source/skills/timecamping/SKILL.md` lines 151-160) for a day over 400,000 characters.
**Plugin:** `billing` (skill `timecamping`, agent `day-reviewer`, server `timekeeping`).

Paths are relative to the repo root. `src/` means `source/lawyer/mcp/src/`.

---

## 1. The problem

Parallel mode gives each date to one `billing:day-reviewer`, which reads the whole day or stops at 400,000 characters (`source/billing/agents/day-reviewer.md` line 31). The dispatcher does the same check first: a day whose saved `chars` is over 400,000 is released and reported, never dispatched (`SKILL.md` line 314).

On 2026-11-30 a `/bill` run stopped on 2026-07-31. That day's saved evidence is 1,111,575 characters in 38,806 lines, as `time_review__read_day` reports it with `format: "lines"`. No reviewer can read it, so the date cannot be judged and the bill cannot be finished.

## 2. The confirmed design

- **Y** = 400,000 characters. The most one reviewer ever reads.
- **Z** = the preferred size of a chunk. Proposed in section 4.
- A **chunk** is a run of activity with no gap longer than **X** minutes.
- A day at or under the limit stays one chunk with one reviewer, as now.
- A day over the limit uses the largest X for which every chunk is at or under Z. The day is therefore cut at its longest quiet gaps, as few times as possible.
- One chunk per day may exceed Z, up to Y, when it is continuous.
- A reviewer never judges from part of a chunk. Read-all-or-stop moves from the day to the chunk.

Why time gaps and not a size cut: the day is the unit because a day explains its own blocks and no stretch of time can be billed to two matters (`source/skills/timecamping/VISION.md` lines 29-38). A long quiet gap is where the least context crosses. Chunks never overlap in time, so the one-matter-per-stretch reason still holds. What is lost is a reviewer's sight of the other chunks. Section 5 limits that loss.

## 3. Which limit decides that a day is chunked: Y

A day is chunked only when its saved `chars` is over **Y**. Z plays no part in that test.

Reason: the whole day is the better unit, and every day that passes today must keep passing the same way. An ordinary day is already near Z (the data skill's example day is 243,330 characters, `source/skills/timecamping-data/SKILL.md` lines 35-51). Testing against Z would chunk ordinary days and give up their whole-day context for nothing.

## 4. Z: 250,000 characters (proposed)

| Consideration | Effect |
|---|---|
| Judgment quality | 250,000 is the size of an ordinary day, which reviewers already judge well. A chunk is then no harder than a normal day. |
| Reviewer context | Lines are tab-separated ids and timestamps, which cost more tokens per character than prose. 250,000 leaves room for the two reference files, the readings file and the staged blocks. At Y there is little room left. |
| Cost | A smaller Z means more reviewers, and every chunk repeats the shared lines (section 5.3). 2026-07-31 needs at least 5 chunks at 250,000, 6 at 200,000 and 8 at 150,000. |
| Headroom | Z well under Y leaves the continuous-chunk exception a real range (250,001 to 400,000). |

Z and Y are constants in one server module (section 5.6), named, each with a one-line reason.

## 5. How chunks are found

Code decides the chunks. No model picks a cut.

### 5.1 What a gap is measured between

Each evidence line carries a source alias, a start and an end (`source/skills/timecamping-data/references/splice.sql` lines 12-27). Lines fall into three kinds:

| Kind | Lines | Role |
|---|---|---|
| **Anchor** | `tca`, `sc`, `tc`, `ip`, `sm` | Recorded as the activity happened. Only these make or close a gap. |
| **Spanning** | `tte`, `gc`, `ic` | A TimeCamp entry or a calendar event. It can run for hours or be entered later, so it would bridge every gap. It never makes or closes one. |
| **Shared** | `FACT` lines, any evidence line with no start, any `[all-day]` event | No place in the day. Served to every chunk. |

A merged run (splice.sql lines 61-78) counts from its start to its end. An `sc` line counts only at its start: a screen capture is an instant, and its saved end is the next capture's start, set at import (`source/skills/timecamping-data/scripts/build_ingest.py` line 461), so a span would join every capture of the day into one stretch with no gap. Decided 2026-11-30 after measuring 18 saved days: counted to their ends, 13 of the 15 days with captures showed no gap of 5 minutes or more. Sort the anchors by start. Keep a running latest end. A **gap** is the time from that latest end to the next anchor's start, when that is more than zero. Gaps are whole seconds.

### 5.2 The search for X

A gap shorter than the **floor** of 5 minutes is never a cut. The floor is Step 5's own definition of one block of screen work, a run of captures under 5 minutes apart (`SKILL.md` lines 169-184). A stretch with no gap of 5 minutes or more is **continuous**.

1. List the distinct gap lengths of 5 minutes or more, longest first: g1 > g2 > ...
2. For k = 1, 2, ...: cut at every gap of length gk or more. Measure each chunk (5.4). Stop at the first k where every chunk is at or under Z, or where the only chunk over Z is continuous and at or under Y.
3. That k is the plan. X is the next shorter gap length, or the floor. The plan records `cut_gap_seconds` = gk.
4. If every gap of 5 minutes or more is cut and the test still fails, section 12 decision 2 applies.

Ties need no rule: gaps of equal length are all cut or none, because the test is a threshold. The result depends only on the saved rows.

### 5.3 What each chunk owns and is served

Chunk *i* **owns** the half-open interval from its first anchor's start to the next chunk's first anchor's start. The first chunk owns from the start of the day and the last to its end. The quiet gap after a chunk therefore belongs to that chunk. Every instant of the day has exactly one owner.

A line is served to every chunk whose owned interval it overlaps:

- An anchor line overlaps exactly one chunk, by construction.
- A spanning line is served whole to each chunk it overlaps. No line is ever cut. A TimeCamp entry or calendar event that lies inside a quiet gap goes to the chunk before the gap. That covers time away from the computer, such as a hearing.
- Shared lines go to every chunk.
- A `SHOT` line follows the `sc` line that holds its member id (`src/time-review/day-read.ts` lines 159-187).

### 5.4 How a chunk is measured

A chunk's size is the `chars` of its own DAY header, counted over the lines served to it by the same code that counts a day (`day-read.ts` lines 162-187). Shared and spanning lines count in every chunk they are served to. The size tested against Z and Y is thus the size the reviewer reads.

### 5.5 The plan is computed, never stored

The plan is a pure function of the day's saved evidence record (`src/time-review/records.ts` lines 54-63). Every tool that needs it computes it again. Nothing can go stale, and no table, column or file is added (Commandment 5). The plan has a `plan_sha`, a hash of its cut instants, used in section 7.

### 5.6 Where the code lives: the server

A new module `src/time-review/chunks.ts` exports `chunkPlan(record, legend)`. It ships in the `timekeeping` bundle (`source/lawyer/mcp/scripts/bundle.mjs` lines 18-21 and 135).

Reason: the read, the stage check, the judge check and the re-check must all agree on the same cuts, and all four already run in the server on the saved rows. A skill script would see only served text, and a model would have to carry the cut points from one tool call to the next.

## 6. What a reviewer reads

`time_review__save_evidence` (`src/time-review/tools.ts` lines 83-116) also returns `chunks`: one entry per chunk with `index`, `lines`, `chars`, `from` and `to`, and `chunk_plan`: `whole`, `gaps` or `forced`. A day at or under Y returns one chunk and `whole`.

`time_review__read_day` (`src/schema/time-review.ts` lines 83-97, `tools.ts` lines 282-337) gains one optional input, `chunk`, a 1-based integer:

- Without `chunk`, every format replies exactly as now, for every day.
- With `chunk` and `format: "lines"`, the lines are that chunk's:
  1. `DAY <date> | lines N | chars M`, with the chunk's own counts. The format is unchanged because two parsers match it exactly (`day-read.ts` line 80, `tools.ts` line 114).
  2. `CHUNK <k> of <n> | owns <start>..<end>`, a new line.
  3. The SOURCES and FORMAT lines, as now.
  4. The chunk's FACT, evidence and SHOT lines, in today's order.
- The JSON first line (`src/timekeeping-dispatch.ts` lines 97-112) adds `chunk: {index, count, owns_from, owns_to, plan_sha}`.
- A `chunk` outside the plan is refused as `no_such_chunk`.

The day-reviewer's brief adds the chunk number. Step 2 of the agent (`day-reviewer.md` line 31) becomes: read the chunk named in the brief, apply the rule to the chunk's header, and return `too_large` if it is over 400,000. The readings file stays one per date, keyed by capture id, and goes to every chunk's reviewer unchanged.

## 7. What a reviewer stages, and when the date is judged

### 7.1 Blocks do not cross a boundary

A block staged for chunk *k* starts and ends inside the interval chunk *k* owns. `stage_day` refuses a block that does not, naming the block, so the reviewer corrects it and calls again, as it does for any rejected field (`day-reviewer.md` line 35). The comparison uses the block-time reading in `src/time-review/restructure.ts` lines 115-134.

When activity on both sides belongs together, such as one meeting that a spanning line carries across a cut, each reviewer stages its own part. The two blocks are adjacent. If both reviewers name the same matter, the practitioner joins them with Merge with next, which needs only the same day, the same matter and adjacency (`restructure.ts` lines 294-340). Nothing is billed twice, because each instant has one owner. Day totals round, not blocks, so two parts cost nothing.

### 7.2 One claim and one token for the date

The date keeps one review-date record, one claim and one token (`src/time-pipeline/review-date.ts` lines 39-53 and 111-131). The dispatcher claims, renews every 20 minutes (`SKILL.md` line 317) and gives the same token to every chunk's reviewer. A token per chunk would need a second kind of claim and gives nothing: the date is judged or not as a whole.

### 7.3 `time_review__stage_day` accepts one chunk at a time

Today the tool replaces all of a day's blocks on every call (`tools.ts` lines 198-251, deleting at lines 235-246). It gains one optional input, `chunk`:

- **Day of one chunk, no `chunk` input:** exactly as now.
- **Day of several chunks, no `chunk` input:** refused as `chunk_required`. A part can then never replace the whole.
- **With `chunk`:** in one transaction, the tool checks the token, the evidence and that the plan's `plan_sha` matches the one recorded, validates the blocks (7.1), deletes the blocks this chunk staged before, writes the new ones at the next free ids (as `restructure.ts` line 323 does, since ids need not follow time), and records the chunk on the review-date record.

The record gains one field, held under its open extra fields (`review-date.ts` lines 39-53):

```
chunks_staged: { token, plan_sha, chunks: { "<k>": { blocks: [ids], staged_at } } }
```

- A stage under a token other than the one recorded first deletes every block the record lists and starts the field again. A new claim therefore starts the day over, as a re-stage does today.
- A `plan_sha` that differs is refused as `plan_changed`. The evidence changed while the day was under review.
- Chunks stage at the same moment and touch the same record, so `contended` is likelier. The reviewer retries it up to 3 times, in place of once.

### 7.4 `review_date__judge` waits for every chunk

Today the tool checks nothing about blocks (`review-date.ts` lines 193-211). For a day of several chunks it refuses as `chunks_missing`, listing the missing numbers, until `chunks_staged` holds every chunk of the current plan under the caller's token. For a day of one chunk it is unchanged. The fingerprint is taken from the whole day's evidence as now (`src/time-review/fingerprint.ts` lines 93-109 and 176-179).

A half-staged day cannot look judged. Only the judge sets `judged_at`, and the page calls a day clear only when it is judged and no block is flagged (`src/time-review/act.ts` lines 120-125).

`review_date__renew`, `release` and `claim` are unchanged. `review_date__status` adds the numbers of the chunks staged.

### 7.5 Dispatch and failure

Changes to Parallel mode (`SKILL.md` lines 309-325):

- **Gather (line 314):** a day over Y is no longer released. Its chunks come back from `save_evidence`.
- **Dispatch (line 316):** the unit is the chunk. At most 10 reviewers run at once, as now. A date's chunks are queued together, in order. `scripts/day_plan.py` orders and hands out (date, chunk) pairs in place of dates, and its tests (`tests/test_day_plan.py`) follow.
- **Judge (line 318):** a date is judged when every one of its chunks returned `staged`.
- **One chunk fails:** the dispatcher starts one fresh reviewer for that chunk. If that also fails, the date is released and reported with the failed chunk's status and doubt, as a failed day is today. The staged chunks stay in the store unjudged and are cleared by the next claim's first stage (7.3).

## 8. The review page

No change. The practitioner sees a day's blocks as now (`SKILL.md` lines 331-346), sorted by time (`src/time-review/page.ts` lines 49 and 107). Chunk boundaries are not shown: they are where the reviewers' reading stopped, not a fact about the day. Merge with next already works across a boundary (7.1). Split here, Unsplit and Unmerge are untouched.

## 9. Compare mode and resume

**Re-check** (`SKILL.md` line 329, `src/time-review/recheck.ts` lines 63-77 and 82-142). Today one reviewer sends the whole day's fresh blocks, and a stored block with no fresh block of the same times is flagged. For a day of several chunks:

- The dispatcher starts one compare reviewer per chunk, each briefed with `mode: compare` and the chunk number.
- `time_review__recheck_day` gains the optional input `chunk`. With it, the tool compares the fresh blocks with only the stored live blocks that start inside that chunk's owned interval, and writes one `day_recheck` record that names the chunk. Without it on such a day, the tool refuses as `chunk_required`.
- The date `differs` if any chunk differs.
- A stored block the practitioner merged across a boundary is compared in the chunk that owns its start and is flagged `recheck:times_differ`. That is correct: no single fresh reviewer saw both halves.

**Resume** (`SKILL.md` line 327). `time_review__compare_day` and the fingerprint work on the whole day and do not change. A run that died with chunks half staged lost its token. The next run claims the date again and its first stage clears the old chunks (7.3).

**Interactive mode.** A single session cannot read a day over Y either. Step 4 changes from "halt" to: hand a day over Y to Parallel mode for that one date (section 12 decision 4).

## 10. Tests

### 10.1 2026-07-31

This document was written without reading that day: it is client data on the maintainer's machine. The build's check runs `chunkPlan` on the saved day there and reports counts only, with no line text:

1. **Size by kind:** lines and characters for FACT, each anchor alias, each spanning alias, other shared lines and SHOT. This comes first. The day averages 28.6 characters a line, less than an evidence line can be, so short lines such as SHOT are likely a large share.
2. **Shared size S:** the characters served to every chunk. If S is near Z, time gaps cannot bring the chunks under Z. Stop and report that to the maintainer.
3. **The gaps** of 5 minutes or more, longest first, and the `cut_gap_seconds` chosen.
4. **Each chunk:** owned interval, lines and characters, and whether the continuous exception or a forced split was used.

Pass: `chunk_plan` is `gaps`, there are at least ceil((1,111,575 − S) / (250,000 − S)) chunks (5 when S is small), every chunk is at or under 250,000 or is the one continuous chunk at or under 400,000, and the anchor lines of all chunks together are the day's anchor lines, each once.

### 10.2 Fixtures

In `source/lawyer/mcp/test/`, beside `timecamping.db.test.mjs` lines 1067-1097 (a seeded day at real volume):

- A seeded day over 1,100,000 characters with planted gaps: the plan cuts at the longest gaps only, equal gaps are cut together, and the same rows give the same plan twice.
- A spanning line across a cut is served whole to both chunks. One inside a gap goes to the chunk before it. A FACT line is in every chunk. A SHOT line follows its `sc` line.
- The continuous exception: one stretch between Z and Y with no gap of 5 minutes is one chunk.
- Staging: `chunk_required`, a block across a boundary refused, a re-stage of one chunk leaving the others, a new token clearing the day, `plan_changed`, and `chunks_missing` until the last chunk is in.
- Re-check by chunk.

### 10.3 A small day keeps today's path

2026-08-28 is at or under Y. For such a day `save_evidence` returns one chunk and `whole`, `read_day` without `chunk` returns the same lines byte for byte, `stage_day` and `recheck_day` take no `chunk`, and `judge` checks nothing new. The existing tests pass unedited: `time-review-save-day.db.test.mjs` lines 213-257, `time-review-narrow.db.test.mjs`, `time-review-page.db.test.mjs`.

### 10.4 Wording tests to update

`source/skills/timecamping/tests/test_parallel_wiring.py`: lines 60-66 (the whole-day rule in the agent), lines 87-88 (a day over the limit is not dispatched) and line 3's description of the agent ("one instance per date") where a test reads it. The tool tables in `source/skills/time-pipeline-data/SKILL.md` lines 56-78 gain the new inputs and refusals.

## 11. Release class: patch

`billing` takes a patch bump, by the Release table in `CLAUDE.md`:

- Every tool input added is optional, and no tool is removed. A call made the old way on a day at or under Y behaves as before.
- A day over Y was refused before. Judging it is a new feature, and new features are patches.
- No migration and no new setup step.
- Old and new copies share data safely. An old copy never stages a day over Y, because it releases it first. It reads a judged chunked day as ordinary blocks, and it ignores the `chunks_staged` field, which sits under the record's open extra fields.

The planner confirms with `python scripts/build_plugin.py --check` that only `billing`'s built folder changes.

## 12. Open decisions for the maintainer

1. **The value of Z.** Recommended: 250,000 (section 4). Alternatives: 200,000 (one more chunk for 2026-07-31, more room in each reviewer) or 300,000 (fewer reviewers, less room). Do nothing: not possible, the build needs a number.

2. **A continuous stretch over Y, or a second continuous stretch over Z.** The confirmed design allows one continuous chunk over Z, up to Y, and leaves these cases open. Recommended: a **forced split**. The exception goes to the largest continuous stretch that is at or under Y. Any other stretch over Z is cut below the floor the fewest times that bring its parts to Z or under, at its longest gaps. The candidates are its gaps at or above the longest gap length at which cutting them all would do it. From them, code keeps the fewest cuts that do it. Among those, it keeps the choice whose shortest cut gap is longest, then whose next shortest is longest, and so on. Remaining ties go to the earlier cut. A stretch that no choice brings under Z is cut at every gap inside it. The plan reports `forced`, and the dispatcher's report names the date so the practitioner knows a block of work may have been cut. Alternative, and the do-nothing option: release and report the date as `too_large`, as now. That leaves such a day impossible to bill through `/bill`.

3. **The 5-minute floor.** Recommended: 5 minutes, because it is Step 5's own definition of one block of screen work. Alternatives: 2 minutes (fewer forced splits, but cuts inside what Step 5 treats as one block) or 10 minutes (more continuous stretches, so more forced splits). Do nothing: not possible, "continuous" needs a definition.

4. **Interactive mode on a day over Y.** Recommended: Step 4 hands that date to Parallel mode, so one code path judges every large day. Alternative: the session reads and stages the chunks itself, one after another, which fills its context several times over. Do nothing: interactive mode keeps halting on such a day and only `/bill` and Parallel mode can judge it.

## 13. Out of scope

- Making a day's evidence smaller, for example fewer SHOT lines or tighter merging. Check 10.1 may show that this is needed as well. It would be a separate change.
- Any change to the review page, to the fingerprint or to `time_review__compare_day`.
- Days at or under Y.
