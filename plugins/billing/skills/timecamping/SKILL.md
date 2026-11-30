---
name: timecamping
description: Use for "correct my TimeCamp entries", "categorize today's amber entries", "fix my time tracking for {date}", "what unbilled time is on {date}", reviewing or correcting TimeCamp assignments, or working a matter's candidate dates for /bill. Does not classify raw activity into a first cut (/time-sorting), bill (/bill) or create a time entry.
dependencies:
  - timecamping-data        # timecamping.db: source tables, the assembly gate, proposals, determinations, presumptions
  - build-timeline           # delegated ingestion for TimeCamp computer-activity, Telus, Google Calendar, iCloud calendar and sent-mail rows
  - show-me           # every ceremony in Step 6 and the presumption lifecycle
  - practice-data            # matter_lookup for identifier -> matter resolution
  - time-sorting             # first-run handoff; reuses its TimeCamp task-tree sync rather than refetching
---

<!-- billing v0.12.13 -->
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

## Contents

| Section | Read when |
|---|---|
| Critical constraints | Always |
| Scope | Deciding whether a request falls inside this skill |
| Workflow | Every run: Steps 0 to 7. Step 2 reads `reference/sources.md`, Steps 4 and 5 and Step 6's no-data row `reference/inference.md`, Step 6's presumptions `reference/presumptions.md` |
| Queries | The practitioner asks one of the listed questions. A Backfill reads `reference/backfill.md` |
| A candidate list | `/bill` opened this skill, or the practitioner gave a matter's candidate-dates file |

This skill deliberately carries no `disable-model-invocation` line: `/bill` opens it through the Skill tool, which refuses a skill carrying that line. It is a stated exception. Do not add the line back. It never starts a correction unasked: the bill starts only when the practitioner asks for it, and nothing is written to TimeCamp until the practitioner says to commit (Step 7).

# Timecamping

Correct a lawyer's own pre-categorized TimeCamp time entries by assembling
every available evidence source into one time-ordered picture *before*
inferring which client matter a block of time belongs to, then writing
approved corrections back to TimeCamp as the system of record. The same
evidence also flags uncovered time: client work that no TimeCamp entry
covers, reported for the practitioner to enter by hand.

**The governing principle — read `source/skills/timecamping/VISION.md`
before touching this skill's logic:** inference is forbidden until evidence
assembly is complete, enforced by pipeline structure, not by asking the
model to wait. An LLM shown one source at a time infers confidently and
wrongly from whatever it's handed; the fix is controlling what it sees and
when, not hoping it holds back.

## Critical constraints

- **No write-back until the practitioner explicitly says to commit, ever** —
  Step 7 is dry-run by default regardless of how confident a proposal is;
  a silent *commit* (Step 6) is never a silent *write* (Step 7).
- **The TimeCamp write-back is confirmed for matter + note only** (live,
  2026-09-22, `reference/TimeCampEntries.md`). Any other field
  (duration, times, billable) is unverified: do not send it.
- **The relationship to `/time-sorting` is genuinely open.** Both skills
  apply an evidence-reliability hierarchy to reach a matter conclusion, over
  related but distinct objects (raw, uncategorized activity vs. TimeCamp's
  own existing entries). This is not something to resolve unilaterally in
  this file — flag it to the practitioner if it becomes confusing in
  practice, rather than silently picking a resolution. Two parts are settled:
  the practitioner placed the uncovered-time check here, not in
  `/time-sorting` (#939, 2026-09-24), and for billing this skill is the only
  judge of a block's matter, with `/time-sorting` kept for its task list
  (Brahm, 2026-11-02).

## Scope

This skill corrects **TimeCamp's pre-categorized time entries** — the
amber/green colored timesheet blocks, not raw computer-activity tracking.
It checks every entry against every registered evidence source, not just
phone-labeled entries against the phone log.

It also flags **uncovered time**: a stretch where direct evidence shows work
on a client matter but no TimeCamp entry covers it — possible unbilled time
(Step 5). Uncovered time is reported for the practitioner to enter by hand,
never created in TimeCamp (decided on #939, 2026-09-24).

This skill does NOT:

- Fetch raw computer activity or call logs itself — it **delegates** that to
  `/build-timeline` (`reference/sources.md`), reusing the existing
  ingester rather than duplicating its fetch logic.
- Classify raw, never-before-categorized activity into a first cut — that
  remains `/time-sorting`'s job. This skill's object is TimeCamp's *own*
  existing entries, which already carry a task assignment (even if it's an
  amber placeholder), plus the uncovered time above; the relationship
  between the two skills' jobs is not fully settled and is flagged in
  Critical constraints.
- Draft UTBMS billing codes or produce invoice-ready descriptions in the
  full `/time-entry-drafting` sense — it writes a corrected TimeCamp note in
  the note grammar of `reference/inference.md` (evidence doctrine item 8), nothing more.

## Workflow

### Step 0: First-run setup

Read the time-tracking registry: `time_tracking` in the machine-level
`probanda.json` (location and No-registry rule:
`time-sorting/protocols/FirstSetup.md`). If `time_tracking.sources` is absent
or empty, stop and run that protocol first; never proceed without a
registry. If the timecamping database doesn't
exist yet, invoke `/timecamping-data` and let it run its migration before
anything else proceeds — every step below assumes a migrated database.

### Step 1: Resolve target date

Same date-resolution convention as `build-timeline` Step 1: default today,
accept a single date, a relative date ("yesterday"), or a range — interpret
in the practitioner's local timezone (`probanda.json → time_tracking.timezone`,
default `"America/Vancouver"` if unset),
then work one **local day** at a time throughout (every source below is
fetched and gated per-day, never as a wider range).

### Step 2: Populate per-source tables

A day's evidence reaches the database as **one ingest file and one bulk
ingest**, and no source row passes through this session's context: each
source's material goes to a file, the gatekeeper's `build_ingest.py` converts
it, and only the script's one-line summary comes back. Follow
`reference/sources.md` for the seven sources, the procedure and every
source's exit statuses.

**The end-of-run summary carries each date's coverage report** (Step 6),
never this step's output, so a whole-day skip is visible without showing any
per-source view early.

**Produce no narrative output beyond fetch bookkeeping in this step** — no
table of fetched rows, no per-source summary of what was found. This
absence is deliberate (see Step 3): the model must never see a per-source
view before assembly completes, and rendering one here — even just to
report progress — would be exactly the partial view the whole design exists
to prevent.

### Step 3: Hard gate — structural, not promptual

This is the design's central claim, and it is enforced by where the gate
actually lives: **the only sanctioned way to read a day's consolidated
evidence is through the gatekeeper's canonical consolidated-day query**,
which itself refuses to return any evidence rows at all when any
registry-enabled source lacks a terminal (`fetched`/`empty`/`skipped`)
outcome for that day — it returns a violation marker naming the missing
sources instead. Invoke `/timecamping-data` for this read; never construct
a per-source read yourself to "just see what's there so far."

On a violation: halt, report which sources are still missing, and stop —
do not proceed to Step 4 on partial data, and do not silently retry with
whatever's available. There is no code path between Step 2's writes and
Step 4's read that shows the model a single source's table; that absence is
what makes the hard gate structural rather than a prompt instruction the
model could forget or rationalize past.

### Step 4: Splice into a consolidated view

Read the gatekeeper's canonical consolidated query for the target date;
`/timecamping-data` documents the line format it returns. How to read the
lines, including standing facts: `reference/inference.md`.

**Read the whole day, or stop.** The first line is a header stating how many
lines follow and how many characters they hold. If its character count is
over 400,000, do not read it here and do not proceed on a partial read. Hand
that one date to Parallel mode (claim, gather, dispatch by chunk, judge) and
report its outcome. Otherwise read every line before Step 5; if the result spills to a file, page
through it to the end, and check that you read as many lines as the header
states. A spilled `timecamping_data__query` result is pretty-printed JSON,
where each `line` value takes several lines of the file, so count `line`
values. `time_review__read_day` in lines form replies with one line of JSON
and then the day's lines, one to a line of the file, so count those lines.

### Step 5: Inference pass

Group Step 4's lines into blocks and, for each block, propose a matter and
draft a note. This is model judgment guided by named presumptions, never a
SQL grouping rule — recognizing that one row is "that email's PDF
attachment" takes reading the content, not applying a duration threshold.

**Look at the screen before proposing** (Brahm, 2026-10-01, #942). OCR text
and window titles are never enough to propose a block. The unit is a block:
one TimeCamp entry span, or one run of captures that SyncoPaid matched to
the same single matter (captures of that matter under 5 minutes apart join
one run), with overlapping blocks merged into one. For each block pick the
first, middle and last capture (ruled 2026-11-28), skipping a capture that
shows the same screenshot as the previous one kept.
`scripts/screenshot_pick.py pick --captures <the day's SyncoPaid response>
--entries <the day's entry spans>` makes the pick, grouped 5 to a dispatch.
`--entries` is a JSON array of `{"start", "end"}` UTC timestamps, one per
`timecamp_time_entries` row of the saved day. Decrypt them as
`reference/SyncoPaidCaptures.md` says. The reader looks first:
`billing:screenshot-reader` views them, up to 5 per dispatch, passing no
model or effort. `billing:day-reviewer` opens an image itself only after the
reader's answers leave a doubt about a block. A failed decrypt is disclosed in
the ceremony.

**Look up before you dispatch, save after.** A capture is read once. Before
decrypting or dispatching, call `time_pipeline__get` with namespace `item` and
key `capture_reading:<capture id>` for each chosen capture, and use the saved
reading of every capture that has one: skip it, send the reader only the
captures with no record. The report's UNCHANGED line compares an image with the
one before it in that dispatch's brief, and is saved as reported. After a reader reports, save each
capture's block, as the reader reported it, with `time_pipeline__set`:
namespace `item`, key `capture_reading:<capture id>`, `expect_absent: true`,
value a JSON object `{"kind": "capture_reading", "capture_id", "read_at",
"reading": {"on_screen", "identifiers", "unchanged", "unreadable"},
"answers": []}`. A `stale_write` means another run saved that capture first:
read it with `time_pipeline__get` and use that one. A later answer about a
capture (the practitioner's, or a question the reading raised) is appended to
that record's `answers` list: read it, add the answer, and save with
`expect_sha256` from the read. The `reading` is never changed.

Record the viewed capture ids in the proposal's evidence record. A proposal
resting on a covered stretch without them is not ready to commit.

Before grouping, read `reference/inference.md`: the presumptions P1–P11,
the evidence doctrine, uncovered time and the re-run rules.

Output is a proposal per block — matter, note, evidence chain, and which
family of the ceremony grid it falls into (below) — never a commit.

### Step 6: Confidence-gated ceremony

For each proposed block, evaluate its evidence and any matching presumption
against this grid:

| Situation | Action |
|---|---|
| Direct evidence carries the conclusion outright (its content names the matter) | **Silent commit.** No presumption needed, none can override it. |
| A direct-evidence identifier→matter leap, first or second occurrence | **Ceremony.** One or two instances is not yet a pattern. |
| Same leap, third occurrence at ≥99% observed correlation | **Ceremony**, plus a **separate** ceremony offering a standing presumption — never bundled into the categorization question itself. |
| Same leap, an approved standing presumption already covers it | **Silent commit** under the presumption — but only when no other approved presumption also matches this block (void-on-overlap, `reference/presumptions.md`). |
| Same leap, a real pattern below 99% | **Ceremony, every time.** Never offer a presumption unprompted; if the practitioner asks, run a stats-first ceremony scoped to the dominant branch only — the minority branch keeps its ceremony forever. |
| Evidence is indirect only (a calendar entry, TimeCamp's own categorization) | **Ceremony, always, forever** — no run of past confirmations turns a prediction into a record of what happened. |
| Any conflict with no covering presumption | **Ceremony.** Disbelieving a source is always a hypothesis needing ratification. |
| A conflict an approved presumption already covers (e.g. the same keyword-guess mistake happens every week) | **Silent commit** under the presumption. |
| A conflict resolvable only by indirect evidence | **Ceremony, always** — same rule as the indirect-only row. |
| No data from any source for the block | First the verified, narrowed search in `reference/inference.md`, Step 6: a no-data stretch. Anything it finds becomes a block on that evidence, ceremonied as its evidence requires. If it finds nothing: **Ceremony.** The block is **t.b.d.** (P6) until the practitioner answers, and is never written off without that answer. The question asks only for a decision on the data shown (show-me rule 4). |

Silent commits are never hidden — they're still listed in the run summary,
just without a blocking question. Each ceremony, a presumption offer
included, is one decision that `Skill (show-me)` presents, opening with the
date's coverage report and showing the block's screenshots and the blocks
around it. Print the report once per date, after this run's Step 3 gate
passes, with `/timecamping-data`'s `coverage_report.py`. A block with no
screen captures shows Step 4's lines for it and the blocks around it,
verbatim in a code block.

### Step 7: Write-back — dry-run by default

Produce a report of every proposal now ready to write back — silent commits
included — and of every uncovered proposal, and **stop there** until the practitioner explicitly says to
commit.

When the practitioner says to commit, write the entries **one at a time**. No
pasted approval is asked: the original evidence stays on file, and a note is
not primary evidence, so a wrong write can be rebuilt. The request is
`reference/TimeCampEntries.md`'s confirmed write, the `timecamp` connector's
`update_entry` (entry id, the matter's TimeCamp `task_id`, the Step 5 note),
sent with `verify: true` and `date` the entry's own date. It checks what the
connector's `status` checks before sending: if it refuses because the API is
unusable, stop, send nothing more, and tell the practitioner its reason. Never
open the TimeCamp web app to make the change instead.

1. Skip an entry and say so if it is `locked` = `"1"` (invoiced), or if its matter
   does not resolve to exactly one TimeCamp `task_id` in the synced task
   tree. Also skip any proposal, from any rule, whose target task has
   `level` 1 in the synced task tree, with the reason: "Skipped: target task
   `<name>` (`<task_id>`) is a top-level project (level 1); TimeCamp's API
   refuses time on that level (403). Move it by hand in TimeCamp, or choose
   a child task." This rests on one refused write, to `PERSONAL` (#1097);
   every successful write so far went to a level-2 task. The entries left
   are the list.
2. For each entry on the list, in order: call `update_entry` with its
   request. The call re-reads the entry itself, and its reply's `matches`
   true is the check. An error, or `matches` false, stops the whole
   write-back: report it and send nothing further.
3. Report each entry written: its id, date and time, old task → new task
   (name and `task_id`) and the whole note.

Any entry skipped or not sent stays in the dry-run report, which the
practitioner can still apply by hand.

An uncovered proposal has no entry to write to, so it is never sent. The
report lists every one under **Possible unbilled time** — matter, date,
start and end in local time, duration, note and evidence — for the
practitioner to create the entry by hand in TimeCamp.

When the practitioner confirms they have entered one by hand, record it
through `/timecamping-data`'s manual-completion record, for the one proposal
they name and only on that explicit confirmation. Never infer it from
silence, from a later fetch, or from approval of a different entry. The
proposal leaves both lists at once. It is not a write-back, and no report
presents it as sent. A proposal not yet past Step 6 cannot be marked, and an
unconfirmed one stays listed.

## A candidate list

Given a matter's candidate-dates file, run Steps 0 to 7 once per date, in this order: Strong, then Medium, each oldest first. Then offer the Weak dates once as a group, and work them only on a yes. A date marked `Staff` alone is not worked, because this skill judges only the practitioner's own time.

- **Recheck the matter's own entries.** This run reviews the entries already on the matter's task as well as the default queue. Being opened with a candidate list is the practitioner-directed recheck `reference/TimeCampEntries.md` describes.
- **Holder.** `/bill` passes its bill id as the holder. A candidate-list run with no bill uses `timecamping:<UTC stamp>`, made once at the start. The `review_date__*` tools are on this plugin's `timekeeping` server, under whichever of `mcp__plugin_billing_timekeeping__<name>` and `mcp__remote-devices__plugin_billing_timekeeping__<name>` this host grants.
- **For each date, in the list's existing order:**
  1. Call `review_date__claim` with the date and the holder.
     - `judged`: do not review the date. Add it to the "already judged" list with `judged_by`. Go to the next date.
     - `held`: do not review the date and do not wait. Add it to the "held" list with `holder` and `expires_at`. Go to the next date.
     - `claimed`: keep the `token` for this date and go on.
  2. Run Steps 0 to 7 for the date. Call `review_date__renew` at three fixed points: when the Step 3 gate passes, when Step 5's screenshot reading returns, and after each answer the practitioner gives at Step 7.
     - `claim_lost` from any renew: stop work on this date, write nothing more for it, and report it as taken by another run.
  3. When the date meets the judged condition (no proposal is `pending`, and Step 7 is answered for each entry), call `review_date__judge`.
     - `claim_lost`: report the date as left without a mark, taken by another run. Do not retry.
  4. When the date stops at the Step 3 gate or on a failed source, call `review_date__release` and report it, then go on to the next date.
  5. After the last date, call `review_date__claim` once more for each date on the "held" list and work those now claimed. A date still `held` is reported as left without a mark, with its holder and expiry.
- **The run never appends to `judged-dates.jsonl`.** A session that loses its token (a crash) cannot renew, so its claim lapses within 60 minutes and the date becomes claimable again.
- **No duplicate proposals.** Before writing a date's proposals on a re-run, read its live proposals. Keep one that has the same span and matter, whatever has been answered about it.
- **Calls in window titles.** For each match in `<matter-data folder>\triage-billing-dates\phone-matches.json` on this date, save a `call_window` row to `/timecamping-data`'s evidence store and cite it in the block's evidence chain. A match off the matter's task or with no entry is direct evidence of a call on the matter: propose it as a block on the matter, for a ceremony. A title that is only a number names no matter by itself, so the service list is what ties it.
- **What the practitioner rules.** Save a ruling that a window pattern is never billable as a `marker` row: the pattern, the ruling verbatim and when. A pattern holds no client content.
- **At the end,** return the Possible unbilled time list across all the dates, the "already judged" list, and each date left without a mark and why.

### Parallel mode

`/bill` calls this mode for a bill's candidate list. It judges the list's dates with day reviewers and puts no question to the practitioner. A date's blocks are staged by its reviewer through `time_review__stage_day`, and a question about one waits for the page that shows the staged day.

1. **Order.** Export the matter's `candidate_date` records (`time_pipeline__export`, namespace `item`, prefix `candidate_date:<matter>:`) and call `review_date__status` for the dates. Run `scripts/day_plan.py order --records <export> --status <status reply>`. Its `order` is the days to review, strongest candidate first, then earliest. A day it lists under `judged` is read from the stored blocks. A judged day with no stored block was judged in chat before the page existed: call `time_review__read_day` with `format: "summary"` to tell (its `blocks` is empty), and for each such day call `review_date__rejudge` with the date and the holder, which opens it for one more judgment and answers like `review_date__claim`. Keep its token and put the day in `order` with the others. `has_blocks` means it is staged after all. Name these days in the run's report. Never build blocks from the old chat answers. A day under `held` is skipped now and asked for again, with `review_date__claim`, once the holder has judged it.
2. **Gather, one date at a time.** For each day in `order`, in order, call `review_date__claim` (holder as above) and keep the token. Run `/build-timeline` for that one date, through the seven-source gate. Then call `time_review__save_evidence` with the date alone: the server reads the day's evidence and each source's outcome itself. A day it answers `gate_violation`, or whose gate does not pass, is released with `review_date__release` and reported.
3. **Pick and read screenshots.** Run Step 5's pick once for the day, with the day's SyncoPaid response and its entry spans, and have `billing:screenshot-reader` read each dispatch, saving each reading as Step 5 says. Then write the readings file for the reviewer: JSON lines, one per capture id the pick chose, each line the `capture_reading` record of that capture as `time-pipeline-data` defines it (`kind`, `capture_id`, `read_at`, `reading` with `on_screen`, `identifiers`, `unchanged` and `unreadable`, and `answers`). End by calling `time_review__save_evidence` with the date alone a second time: the readings saved here can move a cut, so the `chunk_plan` and `chunks` in that reply are what step 4 dispatches. Name a `forced` date in the run's report.
4. **Dispatch.** Start at most 10 reviewers at once. The unit is a chunk, so a day of one chunk is one reviewer and a day of n chunks is n. Where the host can start a session the practitioner can open (`start_session` in the desktop app's Code tab), start each as a fresh session on `claude-opus-5-5` at medium effort, told to read the file agents/day-reviewer.md at this plugin's root (two folders above this skill), load the skills its frontmatter lists, and follow it. Elsewhere, dispatch a `billing:day-reviewer` agent in the background. Either way the brief names the date, the token, the paths of `reference/inference.md` and `reference/presumptions.md`, the readings file, and the standing presumptions approved when the run began. For a day of more than one chunk the brief adds `chunk: <k> of <n>`. Write `{"<date>": <chunks>}` for the run's dates to a chunks file, and run `scripts/day_plan.py next --order <plan> --chunks <file> --in-flight <units running> --done <units returned> --limit 10` each time a reviewer returns, and start the units it names. A unit is `YYYY-MM-DD` for a whole day or `YYYY-MM-DD#<k>` for chunk k.
5. **Renew** each running day's claim with `review_date__renew` when its reviewer is dispatched and every 20 minutes after.
6. **Judge.** A reviewer's first line is `status: staged ...` when its blocks are staged, and its last line is `end: <unit>`. A date is judged when every one of its units has returned `staged`: then call `review_date__judge` with the date and its token. A unit that returns another status gets one fresh reviewer. If that one fails too, release the date and report that unit's status and doubt. `chunks_missing` or `plan_changed` from `review_date__judge` releases the date and reports it. Any other status is reported for that date with no judge call: `held`, `judged` or `claim_lost` mean another run has the day, and `evidence_missing`, `evidence_short`, `too_large`, `chunk_required`, `no_such_chunk`, `plan_changed` or `failed` release the claim. Report a `too_large` unit with the counts its reviewer gave.
7. **Fill the page's screenshots.** The page shows the screenshots the staged blocks cite, not the ones step 3 picked. Once a day is judged, call `time_review__read_day` for it with `format: "summary"` and `screens_dir`, the absolute path of the `syncopaid-screens` folder: its `readings` lists every capture id the page shows for that day, and `missing_screenshots` lists the ones whose PNG is not in the folder. A capture in step 3's readings file has a saved reading. For each other one, call `time_pipeline__get` (namespace `item`, key `capture_reading:<capture id>`): a null `value` means no saved reading. For each capture id:
   - If SyncoPaid kept no screenshot of it (its `screenshotState` in the day's SyncoPaid response is anything but `Recorded` or `DuplicateSuppressed`, such as `SelfSuppressed`, `CredentialSuppressed` or `Unavailable`) and it has no saved reading, save `{"kind": "capture_reading", "capture_id", "read_at", "screenshot_state": "<its screenshotState>", "answers": []}` as Step 5 saves a reading. Its card then says that no screenshot was kept. Do not unlock it or send it to the reader.
   - Otherwise, if it is in `missing_screenshots`, unlock it as Step 5 says.
   - If it has no saved reading, send it to `billing:screenshot-reader`, up to 5 a dispatch, and save each reading as Step 5 says (`time_pipeline__set` with `expect_absent: true`, the `time_pipeline__get` above being the lookup).
8. **Presumptions.** A new one comes only from the practitioner, on the review page or by a stated rule (`reference/presumptions.md`, Phone numbers).

Two bills that share dates judge each date once: the second finds it `judged` or `held` at the claim, and the staged blocks it reads are the first bill's.

**On resume,** call the connector's `status` and keep its `user.user_id`, the practitioner's TimeCamp user id. Then call `entries` once, from the first judged date to the last, with `user_ids` that id and `out_file` the absolute path of `<matter-data folder>\timecamping\resume-entries-<YYYYMMDD-HHMMSS>.json`, stamped now in UTC (the connector refuses a file that already exists), so no entry passes through this conversation. For each judged date, call `time_review__compare_day` with the date and `entries_file` that path (never `entries` as well): it leaves out rows dated another day. Judging saved the fingerprint of the entries it judged. `changed` means an entry was changed, added or removed since: the block citing a changed or removed entry is back to flagged, an added entry has a new flagged block, and the day is no longer clear. Every other block keeps its approval. Say which dates changed, then serve the page so the practitioner judges the flagged blocks. `unchanged` needs nothing. `no_fingerprint` means the date was judged before fingerprints were saved: compare nothing and say so.

**Re-check on request.** When the practitioner asks for a second opinion on one date or on a whole bill, take the dates from the request (a bill's dates are its candidate list), keep those that are judged, and start one fresh reviewer per date as step 4 does, with `mode: compare`, no claim token, and the same reference paths, readings file and approved presumptions as a first judgment. For a judged date, call `time_review__read_day` with `format: "summary"` and `chunk: 1`: its `chunk.count` is the number of compare reviewers for that date, each briefed with its `chunk: <k> of <n>`. The date differs if any chunk differs. The reviewer judges from the evidence alone and calls `time_review__recheck_day`. Its result is saved as a `day_recheck` record. A stored block it disagrees with (other times, or another matter) goes back to flagged with the flag `recheck:times_differ` or `recheck:matter_differs`, its approval kept on the block as `superseded_review`. Nothing stored is overwritten, nothing is written to TimeCamp, and a block it agrees with is untouched. A date that is not judged is not re-checked: report it. Say which dates now have flagged blocks, then serve the page so the practitioner decides each one. Do not re-check on your own: a re-check costs a full judgment per date.

### The review page

`/bill` serves this page for a bill's days, and it is also how a day is checked outside a bill. The `timecamp` connector's tools are under whichever of `mcp__plugin_billing_timecamp__<name>` and `mcp__remote-devices__plugin_billing_timecamp__<name>` this host grants. A fixed page shows every staged block from the store, with no model drawing it: each card holds the matter, the description, the times, the state and flags, the evidence rows, the screenshot slideshow and each saved reading. It has a date picker, a matter filter, Previous, Next and Next flagged (which honours the matter filter), and on every card the Approve, Correct and Write off buttons. A click on one is saved to its block by the page itself before you hear of it: the act, who, when and, for a write-off, the reason. A block records an approval from nothing else, so never record or imply one yourself. A day reads as clear (`clear` in `time_review__read_day`) when it is judged and no block on it is flagged. Each card also has Split here (at the screenshot on show), Merge with next and Unsplit or Unmerge. They make new flagged blocks and keep the originals, linked, so they can be undone until the time is on an issued invoice. A card whose evidence is only calls with one number also has a Remember box, which asks to remember that number for the matter the click saves.

- **PC only.** The page is served from the PC and shows screenshots from the `syncopaid-screens` folder. In Cowork, stop where the run stops today and say that the page is served on the PC only; do not try to serve it.
- **Serve.** First, for each day the page will show, call `time_review__read_day` with `format: "summary"` and `screens_dir` and handle every capture id in its `missing_screenshots` as Parallel mode step 7 does: one SyncoPaid kept no screenshot of gets its no-screenshot reading, and every other one is unlocked as Step 5 says. This covers a resume and a re-check, which serve the page without passing through Parallel mode step 7. Then call `time_review__serve_page` with `screens_dir`, the absolute path of the `syncopaid-screens` folder the screenshot reader reads from (leave it out and the cards show no images). When the registry's `timecamp` source is off (`enabled: false` in `time_tracking.sources`), also pass `write_back: false`, so an approved card waits for no TimeCamp write and shows no TimeCamp line. Give the practitioner the `url` to open in Chrome. Serving drops every earlier page. Never open, read or describe the page or an image on it: the page is for the practitioner's eyes (`shared/html-pages.md`).
- **Wait.** `time_review__wait_click` returns the oldest click on the page, or `pending` after about 45 seconds, when you call it again. Keep calling it while the practitioner reviews. Before the first call, with the registry's `timecamp` source on, call the connector's `status` once and keep its `user.user_id`, the practitioner's TimeCamp user id. For a click whose `act` is `approve` or `correct`, in order (with the registry's `timecamp` source off, steps 2 to 4 do not run: make no TimeCamp call and record nothing):
  1. Use the click's own `matter`, `description`, `entry_ids` and `staff_inferred`: they are the block as saved, so read no day. If the click instead carries `block_facts_error`, send no `update_entry`: record `error` with that text and tell the practitioner. The block's date is the first ten characters of its id.
  2. A staff entry's TimeCamp note is the staff member's: do not write it. Call `time_review__record_timecamp` with the block and `staff_left_alone`, and go on. A block counts as staff when `staff_inferred` is true, or when the TimeCamp entry it cites has a `user_id` other than the practitioner's, which step 3's read shows: then record `staff_left_alone` there.
  3. A write needs exactly one entry. If `entry_ids` is empty, send no `update_entry`: record `error` (the block cites no TimeCamp entry) and tell the practitioner. If it holds more than one id, send no `update_entry` either: record `error` naming how many entries the block cites, and tell the practitioner to change them by hand in TimeCamp. Otherwise read the one entry with the connector's `entries`: `from` and `to` the block's date, `entry_ids` the click's, and `fields` `id`, `user_id`, `task_id`, `description`, `locked`, `start_time` and `end_time`. If it returns no row, send no `update_entry`: record `error` (TimeCamp has no such entry on that date) and tell the practitioner. If its `task_id` and `description` already equal the block's matter's `task_id` and description, record `unchanged`, passing `entry` (`id`, `start` the `start_time`, `end` the `end_time`, `task` the `task_id`, `note` the `description`), so the day's fingerprint takes it. If the entry is `locked` = `"1"`, or the matter does not resolve to exactly one `task_id`, record `error` with that reason.
  4. Otherwise run Step 7's write for that one entry: one `update_entry` with `verify: true` and `date` the block's date. It checks what `status` checks before sending. When its reply has `matches` true, record `saved`, passing `entry` (the reply's `id`, `start`, `end`, `task` and `note`), so the day's fingerprint takes your write and the next resume does not report it. A refusal, an error, or `matches` false is recorded as `error` with what came back, and never retried on its own.
  5. For `write_off` there is no TimeCamp write: go on.
  6. For `split`, the page has already made two new flagged halves, kept the original and linked them, and `blocks` names the halves. Call `time_review__read_day` with `block` once for each half and draft it from what that returns: the saved evidence `rows` the half cites and the saved `readings` of the screenshots it cites. Write each description in bill style, as `billing:day-reviewer` does. Never open, view or describe an image, and never dispatch `billing:screenshot-reader` for a split: if the saved evidence and readings do not settle the matter or the description, say what is missing in the description's place and leave the half flagged. Save each half with `time_review__redraft` (its `block`, `matter` and `description`). A half stays flagged until a click approves it.
  7. A `merge` or `undo` click needs nothing from you: the page joined the descriptions with "; " by script, or returned the originals, flagged. `blocks` lists the blocks it made or restored. None of split, merge or undo writes to TimeCamp, and none can be undone once the time is on an issued invoice (`/issue-invoice` marks the blocks with `time_review__mark_issued`).
  A click that carries `remember` is saved as `reference/presumptions.md` (Phone numbers) says, whatever the TimeCamp steps did and with the `timecamp` source off.
  A click that names no block, or an act you do not know, is ignored.

## Queries

| Question | How to answer |
|---|---|
| Categorize today's amber entries | Full workflow, target=today. |
| Categorize {date}'s entries | Full workflow, target={date}. |
| Show me today's pending write-backs | Step 7's report only — do not re-run Steps 1-6 if today's proposals already exist and no source has been re-fetched since. |
| What unbilled time is on {date}? | Full workflow, target={date}, Steps 1-6 unmodified, gate included; answer with Step 7's **Possible unbilled time** list alone. If {date}'s proposals already exist and no source has been re-fetched since, report that list without re-running Steps 1-6. |
| I entered {uncovered block} in TimeCamp by hand | Step 7's manual-completion record for that one proposal, then Step 7's report. Ask which proposal if the practitioner's words match more than one. |
| Backfill {sources} on closed {dates} | `reference/backfill.md`, one date at a time. |
| Why did entry {id} get proposed for {matter}? | Read that proposal's evidence chain and rationale back verbatim — never re-derive or paraphrase from memory. |
| What presumptions are active? | List approved presumptions with their identifier, matter, and running correlation; flag any suspended ones and why (`reference/presumptions.md`). |
| Verify against fixture {E2E test file} | `reference/inference.md`, Verifying against a fixture. |
