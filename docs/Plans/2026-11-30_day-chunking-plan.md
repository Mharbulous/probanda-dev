# Day chunking for parallel review: implementation plan

**Date:** 2026-11-30
**Spec:** `docs/Specs/2026-11-30_day-chunking-spec.md` (confirmed: Z = 250,000, forced split, 5-minute floor, interactive mode hands a large day to Parallel mode). This plan does not reopen the design.
**Plugin:** `billing` only, patch bump.

Paths are relative to the repo root. `mcp/` means `source/lawyer/mcp/`, and `src/` means `source/lawyer/mcp/src/`.

---

## 1. Outcome

A day whose saved `chars` is over 400,000 is cut into chunks by code. Each chunk is judged by its own `day-reviewer`, the date is judged once every chunk is staged, and the bill that stopped on 2026-07-31 can finish. Every day at or under 400,000 behaves exactly as it does today, and every existing test passes unedited, except the two wording tests that section 10.4 of the spec names.

Done means three things. Every package's named tests pass. The orchestrator's checks in section 8 pass. The 2026-07-31 count check in section 9 meets its pass condition.

## 2. Who runs what

| Package | Runs as | Wave | Depends on |
|---|---|---|---|
| WP1 Chunk core | Sonnet subagent | 1 | nothing |
| WP4 Wording | Sonnet subagent | 1 | the interfaces in section 4 only |
| WP5 Scheduler | Sonnet subagent | 1 | the interfaces in section 4 only |
| WP2 Day tools | Sonnet subagent | 2 | WP1 committed |
| WP3 Judge and status | Sonnet subagent | 2 | WP1 committed |
| Build, checks, 2026-07-31, release | the orchestrating session | 3 | all five committed |

WP2 and WP3 start only when WP1's commit is on local `main`, because they import `src/time-review/chunks.ts`. WP2 and WP3 never import each other's code. They agree only through the record shape fixed in section 4.6.

### Rules for every package

- Work on `main` in the shared checkout. Touch only the files your package lists in section 5. If you need a change to a file another package owns, stop and report it. Do not edit that file.
- Commit only your own files, by pathspec. Add new files first: `git -C "<repo>" add -- <your new paths>`, then `git -C "<repo>" commit -F <msg file> -- <your paths>`. Never use `git add -A`.
- **Do not push. Do not run `python scripts/build_plugin.py`. Do not run `npm run bundle` or `node scripts/bundle.mjs`.** Bundling writes the tracked bundles under `source/billing/timekeeping-mcp/dist/` and the lawyer `dist/`. Those are rebuilt once, by the orchestrating session, after every package has landed. Never edit anything under `plugins/`.
- Commit no SQL file, no DDL and no client data. Test fixtures are synthetic, as in `mcp/test/helpers/volume-day.mjs`.
- Each skill, agent and hook names nothing outside `billing` and `lawyer` (layering).

### How the server tests run

Tests import the tsc output under `mcp/build/`, which is gitignored. The tier comes from the filename: `.unit` (no Python or SQLite), `.db` (host Python and SQLite, 30 s budget per test) and `.e2e`. A session runs only the test files it changed, after a build. In Git Bash, with no `cd`:

```
npm --prefix "$HOME/Git/probanda-dev/source/lawyer/mcp" run build
node --test "$HOME/Git/probanda-dev/source/lawyer/mcp/test/<file>"
```

If `node --test` resolves paths against the working directory, run it from `mcp/` with the relative path `test/<file>`.

`npm run build` runs tsc over the whole project. In wave 2, another package's half-written file can therefore break your build. Keep every file you touch compiling at each save. If the build fails in a file you do not own, wait a minute and build again. Never edit that file. After the build, run `git -C "<repo>" status --porcelain`. If it lists a tracked file outside your package, the build regenerated it: leave it uncommitted.

Python tests run from the repo root as `python source/skills/timecamping/tests/<file>.py -v`. Both test files end in `unittest.main()`.

## 3. Where the code and the spec disagree

Each conflict below is a place where the spec states current behaviour or an interface that the code contradicts or leaves open. Each is handled by the step named.

1. **SHOT placement.** Spec 5.3 says a `SHOT` line "follows the `sc` line that holds its member id". In fact `linesFromRows` (`src/time-review/day-read.ts` lines 162-187) puts every SHOT line after all other lines, and `time-review-save-day.db.test.mjs` asserts that SHOT lines come last. Handling (WP1 step 1.3): read 5.3 as membership. A SHOT line is served in the chunk of its `sc` line, at the end of that chunk's lines, in today's order. That way a chunk's lines come from `linesFromRows` over the chunk's rows, unchanged.
2. **Block times against chunk bounds.** Spec 7.1 says the boundary test "uses the block-time reading in `restructure.ts` lines 115-134". Those lines only turn a time into clock minutes (`HH:MM`) or a UTC instant (`Date.parse`). A staged block's `start` and `end` can be local `HH:MM` clock text, while chunk bounds are UTC instants from the rows. Handling (WP1 step 1.5): one helper, `blockFitsChunk` and `startsInChunk`, compares an ISO block exactly. For a clock block it converts the chunk's bounds to local clock minutes the way `splitBlock` does, rounded outward to the whole minute. Both stage and recheck use that helper.
3. **`chunkPlan(record, legend)` cannot measure a chunk.** Spec 5.4 counts SHOT lines in a chunk's size, and those depend on which captures have a saved `capture_reading`. Handling (WP1 step 1.1): the signature is `chunkPlan(record, legend, read)`, where `read` is the same `Set` of capture ids `dayLines` builds today. `loadChunkPlan(date, seams)` builds it from the store.
4. **The plan can move after `save_evidence`.** Spec 7.5 takes the chunks from Gather's `save_evidence` (Parallel mode step 2). But step 3 saves screenshot readings afterwards, which adds SHOT lines and can move a cut. Step 7 also saves readings "once a day is staged", which would change `plan_sha` while other chunks are still staging, so they would be refused with `plan_changed`. Handling (WP4 step 4.2): the dispatcher calls `time_review__save_evidence` with the date alone a second time at the end of step 3 and dispatches from that reply's `chunks`. Step 7 runs only once the date is judged.
5. **Re-check cannot learn a judged day's chunks.** Spec 9 has the dispatcher start one compare reviewer per chunk. But `save_evidence` answers `judged` on a judged date and writes nothing. Handling (WP2 step 2.2 and WP4 step 4.2): `time_review__read_day` with `format: "summary"` and `chunk: 1` adds the `chunk` object (with `count`) to the summary reply. The dispatcher uses that.
6. **Leftover blocks from an unchunked stage.** Spec 7.3 has a stage under a new token delete "every block the record lists". A date can also hold blocks that no `chunks_staged` lists, from an earlier stage without `chunk`. Handling (WP2 step 2.3): a chunk stage that starts `chunks_staged` afresh deletes every block of the date, as a whole-day stage does today, and numbers from `001`.
7. **No legend, no lines.** `save_evidence` returns `lines` and `chars` only when the record has a `legend` (`tools.ts` line 113). Handling (WP1 step 1.1 and WP2 step 2.1): a record with no legend has a `whole` plan of one chunk for stage, judge and recheck, and `save_evidence` returns no `chunks` for it. `read_day` with `chunk` builds that record's lines from `legendFromStore`, as its lines form does today.
8. **The reviewer's `end:` line names only a date.** The dispatcher cannot tell which chunk returned. Handling (WP4 step 4.1 and WP5): `end: <YYYY-MM-DD>` becomes `end: <unit>`, where a unit is `YYYY-MM-DD` for a whole day or `YYYY-MM-DD#<k>` for chunk k. This matches `day_plan.py`'s units.
9. **Open ends and the CHUNK line's own count.** Spec 6 does not say how an open end prints, or whether the DAY header counts the CHUNK line. Handling (WP1): an open end prints as nothing (`owns ..2026-07-31T18:42:10Z`) and is `null` in JSON. The header counts every line after it, the CHUNK line included, so a reviewer's line count still matches.
10. **`contended` retries.** The agent retries once today (`day-reviewer.md` line 35). The spec wants up to 3 (WP4 step 4.1). The server keeps `STAGE_ATTEMPTS = 5`.

## 4. Fixed interfaces

Every package builds to these exactly. A package that finds one cannot be built as written stops and reports. It does not improvise.

### 4.1 `src/time-review/chunks.ts` (WP1)

```ts
export const Y_CHARS = 400_000;   // The most one reviewer reads (day-reviewer.md step 2).
export const Z_CHARS = 250_000;   // Preferred chunk size: an ordinary day, which reviewers already judge well.
export const FLOOR_SECONDS = 300; // /timecamping Step 5's block of screen work: captures under 5 minutes apart.

export interface Chunk {
  index: number;              // 1-based
  owns_from: string | null;   // the `start` string of the chunk's first anchor row, verbatim; null for chunk 1
  owns_to: string | null;     // the next chunk's owns_from; null for the last chunk
  lines: string[];            // DAY header, CHUNK line, legend, the chunk's FACT/evidence lines, its SHOT lines
  line_count: number;         // the header's N: lines.length - 1
  chars: number;              // the header's M
  continuous: boolean;        // no anchor gap >= FLOOR_SECONDS inside the owned interval
  forced: boolean;            // owns an end made by a forced cut (a gap under FLOOR_SECONDS)
}
export interface ChunkPlan {
  plan: "whole" | "gaps" | "forced";
  plan_sha: string;               // sha256 hex of JSON.stringify(chunks.slice(1).map(c => c.owns_from)); "[]" for whole
  cut_gap_seconds: number | null; // gk; null for whole, and for forced when no gap >= floor was cut
  gaps: { seconds: number; count: number }[]; // distinct anchor gaps >= FLOOR_SECONDS, longest first
  chunks: Chunk[];
}

export function chunkPlan(record: DayEvidenceRecord, legend: string[], read: Set<string>): ChunkPlan;
/** null when no day_evidence is saved. A record with no legend gives a whole plan of one chunk whose lines are []. */
export function loadChunkPlan(date: string, seams: ReviewDateSeams): ChunkPlan | null;
export function chunkLinesFor(plan: ChunkPlan, k: number): Chunk | undefined;
/** ISO block times compare exactly. Clock times (HH:MM) compare in local minutes, the bounds rounded outward. */
export function blockFitsChunk(start: string, end: string, chunk: Chunk): boolean | "unreadable";
export function startsInChunk(start: string, chunk: Chunk): boolean | "unreadable";
export function chunkReport(record: DayEvidenceRecord, legend: string[], read: Set<string>): ChunkReport; // section 9
```

- **Row kinds**, by `row.source` and not by alias:
  - Anchor: `timecamp_computer_activities`, `syncopaid_captures`, `telus_calls`, `telus_calls:iphone`, `sent_mail`.
  - Spanning: `timecamp_time_entries`, `gcal_events`, `icloud_events`, and any other source.
  - Shared: `kind: "fact"`, a row with no `start`, and a row whose `summary` contains `[all-day]`. Shared overrides the other two kinds.
- **Gaps.** Sort the anchors by `Date.parse(start)`. Take `end ?? start` as each anchor's end and keep a running latest end. A gap is `floor((nextStart - latestEnd) / 1000)` seconds when that is more than 0. The cut instant is the next anchor's `start` string.
- **Search.**
  1. For k = 1, 2, …, cut at every gap of at least gk. Stop at the first k where every chunk is at or under Z, or the only chunk over Z is `continuous` and at or under Y. That gives `plan: "gaps"`.
  2. A day at or under Y is never searched. It gives `plan: "whole"` with one chunk.
  3. If cutting every gap of at least the floor still fails, the plan is `forced`. The largest continuous chunk with Z < chars ≤ Y keeps its size. Each other chunk over Z is cut inside its own interval at its own gaps (0 < gap < floor), longest first by the same threshold rule, until each part is at or under Z or no positive gap is left. A part still over Y stays as it is, and its reviewer returns `too_large`.
- **Serving.**
  - An anchor goes to the chunk that owns its start.
  - A spanning row `[s, e)` goes to every chunk with `s < to && e > from`. A row with `s == e` goes where `from <= s < to`. An open end counts as ±∞.
  - Shared rows go to every chunk. Rows keep their saved order.
- **Lines.**
  - `lines = linesFromRows(date, legend, chunkRows, read)` with this line inserted after its header: `CHUNK <k> of <n> | owns <owns_from ?? "">..<owns_to ?? "">`.
  - The header is then rebuilt as `DAY <date> | lines <N> | chars <M>`, where N and M count every line after the header, CHUNK line included, by code point, as `linesFromRows` counts.
  - For speed, the search may sum precomputed per-row lengths. The plan it returns must equal what `linesFromRows` gives (WP1 test 1.6).
- **Imports.**
  - `READING_PREFIX` comes from `./page.js`, unless that makes an import cycle that fails at load. In that case use the literal `"capture_reading:"`.
  - `DayEvidenceRecord`, `readDayEvidence`, `envOf` and `NAMESPACE` come from `./records.js`, and `linesFromRows` from `./day-read.js`.

### 4.2 `time_review__save_evidence` reply (WP2)

When the saved record has a `legend`, the `saved` reply adds the following. With no legend, both are absent.

```
chunk_plan: "whole" | "gaps" | "forced"
chunks: [{ index, lines, chars, from, to }]   // lines = line_count, chars, from = owns_from, to = owns_to
```

### 4.3 `time_review__read_day` (WP2)

- **New input:** `chunk`, `{ "type": "integer", "minimum": 1 }`, optional.
- **Without `chunk`:** every reply is unchanged, byte for byte, for every day.
- **With `chunk` and `format: "lines"`:** the result is `{date, clear, evidence: {sources, lines: <the chunk's lines>}, blocks, readings, chunk, ...missing}`.
  - `chunk` is `{index, count, owns_from, owns_to, plan_sha}`.
  - `replyText` in `timekeeping-dispatch.ts` needs no change. It already puts everything but the lines on the JSON first line.
- **With `chunk` and `format: "summary"`:** the summary reply plus the same `chunk` object.
- **Refusals:**
  - `chunk` with `format: "rows"` or omitted: `ValidationError`, `time_review__read_day: chunk needs format "lines" or "summary"`.
  - `chunk` with `block`: `ValidationError`.
  - `chunk` > count: `DataServerError` code `no_such_chunk`, its message naming the count.
- **Signature:** `timeReviewReadDay(dateIn, seams, formatIn, screensDirIn, blockArg, chunkIn?)`.

### 4.4 `time_review__stage_day` (WP2)

- **New input:** `chunk`, an integer of at least 1, optional.
- **Signature:** `timeReviewStageDay(dateIn, token, blocksIn, seams, chunkIn?)`.
- **New results**, returned like the existing refusals and writing nothing:
  - `{status: "chunk_required", date, chunks: n}`: no `chunk` on a day of n > 1 chunks.
  - `{status: "no_such_chunk", date, chunks: n}`.
  - `{status: "plan_changed", date}`: `chunks_staged.plan_sha` under this token differs from the current plan.
- **Block outside the chunk:** `ValidationError` with the message `time_review__stage_day: blocks[<i>] (<start> to <end>) is outside chunk <k>, which owns <from>..<to>`. A block whose times are `"unreadable"` to the helper is refused the same way, with `cannot be placed in chunk <k>`.
- **`chunk: 1` on a one-chunk day:** exactly the path without `chunk`. Nothing is written to `chunks_staged`.
- **The `staged` reply in chunk mode** adds `chunk: k`.
- **The chunk-mode write** goes in one `timePipelineApplyIf`:
  - Checks: the review-date record's sha, the evidence sha, and the sha of each block it deletes.
  - Writes: the new blocks, the deletions, and the review-date record with the updated `chunks_staged`.
- **Ids:**
  - A stage that starts `chunks_staged` afresh (absent, or under another token) deletes every block of the date and numbers from `001`.
  - Otherwise it deletes the blocks listed for chunk k, and numbers from one above the highest block number among the date's blocks read at the start of the attempt, the deleted ones included. Use `nextIndex` from `restructure.ts`.

### 4.5 `time_review__recheck_day` (WP2)

- **New input:** `chunk`, optional.
- **Signature:** `timeReviewRecheckDay(dateIn, blocksIn, seams, chunkIn?)`.
- **Refusals**, returned as results that write nothing: `{status: "chunk_required", date, chunks: n}` and `{status: "no_such_chunk", date, chunks: n}`.
- **Block outside the chunk:** a fresh block outside the chunk is refused as in 4.4, with the tool name `time_review__recheck_day`.
- **With `chunk`:** the stored blocks compared are the live blocks that would be compared today, filtered to `startsInChunk(b.start, chunk) === true`.
- **The `day_recheck` record** gains `chunk: k`. Its key format is unchanged. The `agreed` or `differs` result adds `chunk: k`.

### 4.6 The review-date record field (WP2 writes, WP3 reads)

```
chunks_staged: { token: string, plan_sha: string, chunks: { "<k>": { blocks: string[] /* block ids */, staged_at: string /* ISO */ } } }
```

It sits under the record's open extra fields. Claim, renew, rejudge and judge already spread `...current` and keep it.

### 4.7 `review_date__judge` and `review_date__status` (WP3)

- **Judge**, after the existing `ownClaim` check, on a day whose `loadChunkPlan` has more than one chunk:
  - `chunks_staged` absent, or its token differs from the caller's: `{status: "chunks_missing", date, missing: [1..n]}`.
  - Its `plan_sha` differs from the current plan: `{status: "plan_changed", date}`.
  - Any of `1..n` absent from `chunks_staged.chunks`: `{status: "chunks_missing", date, missing: [ascending numbers]}`.
  - Otherwise it judges as today. Nothing is written on a refusal.
  - A day of one chunk, or with no evidence, is unchanged.
- **Status:** an `in_progress` entry adds `chunks_staged: number[]` (ascending) when the record's `chunks_staged.token` equals its live claim's token. Otherwise the field is absent.

### 4.8 Reviewer brief and return (WP4, WP5)

- The brief names the chunk only for a day of more than one chunk, as `chunk: <k> of <n>`.
- The reviewer's last line is `end: <unit>`. A unit is `YYYY-MM-DD` for a whole day, or `YYYY-MM-DD#<k>` for a chunk.
- New statuses: `chunk_required`, `no_such_chunk` and `plan_changed`.

### 4.9 `scripts/day_plan.py next` (WP5)

```
day_plan.py next --order <plan> [--chunks <file>] --in-flight <units> --done <units> --limit 10
```

- `--chunks` is a JSON file `{"<date>": <chunk count>}`. A date that is absent or has 1 is one unit, the bare date. A date with n > 1 becomes `date#1 … date#n`, queued together, in order, where the date stands in `order`.
- The output is `{"start": [<units>]}`. `--in-flight` and `--done` take units, comma-separated.
- A bad `--chunks` (unreadable, not an object, or a count that is not an integer of at least 1) exits with code 2 and prints `day_plan:` on stderr.
- In Python, `next_days(plan, in_flight, limit, done=(), chunks=None)`. Existing positional calls keep working.

## 5. Work packages

### WP1 Chunk core (5 files)

| File | Change |
|---|---|
| `src/time-review/chunks.ts` | new: section 4.1 |
| `src/time-review/restructure.ts` | add `export` to `clockMinutes` and `nextIndex`, nothing else |
| `mcp/scripts/chunk-report.mjs` | new: section 9's script |
| `mcp/test/helpers/chunked-day.mjs` | new: synthetic `DayEvidenceRecord` builders |
| `mcp/test/day-chunks.unit.test.mjs` | new: the tests below |

`test/helpers/chunked-day.mjs` exports two builders:

- `chunkedDayRecord(date, spec)`: a record with `legend` (the SOURCES and FORMAT lines, copied from a real legend shape) and rows built from `spec`, a list of stretches `{start, seconds, every, title}` with planted gaps between them. Each capture `sc` row has its own title, so no lines merge.
- `bigDayRecord(date)`: a fixed preset over 1,100,000 characters, with planted gaps of 3 h, 2 h, 2 h (equal), 40 min, 10 min and 2 min. It has one `tte` entry crossing the 2 h cut, one `gc` event inside the 40 min gap, two FACT rows, one `[all-day]` `gc` row, and `capture_ids` on its `sc` rows.

WP2 and WP3 import this helper, read-only.

Steps and checks. Each check is `npm run build`, then `node --test test/day-chunks.unit.test.mjs`, and the named test passes.

- **1.1** `chunkPlan` on a day at or under Y returns `whole` with one chunk owning `..`. Test: `a day at or under 400,000 characters is one whole chunk owning the whole day`.
- **1.2** The gap search. Tests:
  - `a day over 1,100,000 characters is cut at its longest gaps only`: on `bigDayRecord`, the cuts are at the 3 h and both 2 h gaps, `cut_gap_seconds` is 7200, and every chunk is at or under 250,000.
  - `gaps of equal length are cut together`.
  - `the same rows give the same plan and plan_sha twice`.
- **1.3** Serving. Tests:
  - `a spanning line across a cut is served whole to both chunks`.
  - `a spanning line inside a gap goes to the chunk before the gap`.
  - `FACT lines, start-less lines and all-day events are in every chunk`.
  - `a SHOT line is served at the end of its sc line's chunk and in no other`.
- **1.4** The exceptions. Tests:
  - `a continuous stretch between Z and Y stays one chunk`.
  - `a second continuous stretch over Z is a forced split at its own longest gaps under 5 minutes`: the plan is `forced`, and that chunk has `forced: true`.
  - `a continuous stretch over Y is forced and the exception goes to the largest stretch at or under Y`.
- **1.5** Block placement. Test: `blocks inside the owned interval fit and blocks across a bound do not, as ISO instants and as local clock times`. Expected clock values come from `new Date(bound).getHours()` and `getMinutes()`, so the test passes in any time zone.
- **1.6** Counts. Tests:
  - `each chunk's DAY header counts its own lines and characters, CHUNK line included`: N and M are recomputed from `lines.slice(1)`.
  - `every anchor line is in exactly one chunk`.
- **1.7** Report. Tests:
  - `chunkReport gives counts and no line text`: `JSON.stringify(report)` contains no row `summary` and no window title from the fixture.
  - `chunkReport passes section 10.1's condition on the big fixture`.
- **1.8** The script runs against a store. Check: `node mcp/scripts/chunk-report.mjs --help` exits 0 and prints its usage line.

Commit message: `day chunking: chunkPlan cuts a day over 400,000 characters at its longest quiet gaps`.

### WP2 Day tools (7 files)

| File | Change |
|---|---|
| `src/time-review/tools.ts` | save_evidence 4.2, read_day 4.3, stage_day 4.4 |
| `src/time-review/recheck.ts` | 4.5 |
| `src/schema/time-review.ts` | `chunk` input and description wording for read_day, stage_day and recheck_day, plus the save_evidence description's `chunks` and `chunk_plan` |
| `src/timekeeping-dispatch.ts` | pass `args.chunk` to the three tools. Type each lambda's args with `chunk?: number` |
| `mcp/test/helpers/chunked-day-sql.mjs` | new: `chunkedDaySql(day)`, a synthetic store day after `volume-day.mjs` |
| `mcp/test/time-review-chunks.db.test.mjs` | new: tests 2.1 to 2.5 |
| `mcp/test/time-review-chunks-save.db.test.mjs` | new: test 2.1's store path |

`chunkedDaySql(day)` uses `volume-day.mjs`'s pattern, with every capture given a distinct window title and three stretches separated by gaps of 2 h and 1 h. It is sized so the saved `chars` is over 400,000. Its test asserts that and logs the size with `t.diagnostic`.

The other tests put a record built by `chunkedDayRecord` or `bigDayRecord` into the store with `putRecord` from `build/time-review/records.js`, and claim with `reviewDateClaim`.

Steps and checks. Each check is `npm run build`, then `node --test test/<file>`, and the named test passes.

- **2.1** save_evidence. In `time-review-chunks-save.db.test.mjs`:
  - `save_evidence on a day over 400,000 characters returns chunk_plan gaps and each chunk's lines, chars, from and to`.
  - `save_evidence on the volume day returns one chunk and whole`.
- **2.2** read_day. In `time-review-chunks.db.test.mjs`:
  - `read_day with chunk and format lines serves the chunk's header, CHUNK line, legend and lines`. The lines equal `chunkPlan(...).chunks[k-1].lines`, and the head `chunk` has index, count, owns_from, owns_to and plan_sha.
  - `read_day with chunk 1 and format summary adds the chunk count`.
  - `read_day refuses a chunk outside the plan as no_such_chunk`.
  - `read_day without chunk on a chunked day replies as before`. The lines equal `linesFromRows` over all rows.
- **2.3** stage_day. Tests:
  - `stage_day without chunk on a chunked day is refused chunk_required and writes nothing`.
  - `a block across a chunk boundary is refused, naming the block`.
  - `staging chunk 2 again replaces only chunk 2's blocks and numbers above the highest id`.
  - `chunks_staged holds the token, plan_sha and each chunk's block ids and staged_at`, as the exact shape in 4.6.
  - `a stage under a new token deletes the day's blocks and starts chunks_staged again from 001`.
  - `a changed plan is refused as plan_changed`: put the record again with one gap moved, then stage.
  - `chunk 1 on a one-chunk day stages exactly as without chunk`.
- **2.4** recheck_day. Tests:
  - `recheck_day without chunk on a chunked day is refused chunk_required`.
  - `recheck_day with chunk compares only stored blocks that start in that chunk and names the chunk in day_recheck`.
- **2.5** Today's path is unchanged. Command: `node --test test/time-review-save-day.db.test.mjs test/time-review-narrow.db.test.mjs test/time-review-page.db.test.mjs test/time-review-recheck.db.test.mjs test/time-review.db.test.mjs`. All pass, with those files unedited.

Commit message: `day chunking: read, stage and re-check a large day one chunk at a time`.

### WP3 Judge and status (3 files)

| File | Change |
|---|---|
| `src/time-pipeline/review-date.ts` | 4.7. Compute `loadChunkPlan(date, seams)` once, before `change()`. Add the two result shapes to `JudgeResult`, and `chunks_staged?` to the `in_progress` member of `DateStatus` |
| `src/schema/review-date.ts` | judge description: refuses `chunks_missing` (names the missing chunks) and `plan_changed` on a chunked day. Status description: `chunks_staged` |
| `mcp/test/review-date-chunks.db.test.mjs` | new |

The test puts a `bigDayRecord` as `day_evidence`, claims, and writes `chunks_staged` straight into the review-date record (shape 4.6) through the store backend. It does not depend on WP2.

Each check is `npm run build`, then `node --test test/review-date-chunks.db.test.mjs`. Tests:

- `judge on a chunked day with no chunk staged is refused chunks_missing listing every chunk`.
- `judge lists only the chunks still missing`.
- `judge refuses chunks staged under another token as chunks_missing`.
- `judge refuses a changed plan as plan_changed`.
- `judge judges once every chunk is staged under the caller's token`.
- `judge on a one-chunk day checks nothing new`.
- `status lists the chunks staged under the live claim`.

Regression: `node --test test/review-date.db.test.mjs` passes unedited.

Commit message: `day chunking: a chunked date is judged only once every chunk is staged`.

### WP4 Wording (4 files)

| File | Change |
|---|---|
| `source/billing/agents/day-reviewer.md` | 4.1 below |
| `source/skills/timecamping/SKILL.md` | 4.2 below |
| `source/skills/time-pipeline-data/SKILL.md` | 4.3 below |
| `source/skills/timecamping/tests/test_parallel_wiring.py` | 4.4 below |

- **4.1 `day-reviewer.md`:**
  - The description becomes "one instance per date, or per chunk of a large date". It still says when to use the agent and nothing more.
  - Brief: add `chunk: <k> of <n>` for a large day.
  - Step 2: read with `format: "lines"` and, when the brief names one, `chunk`. Apply the rule to that chunk's header. Over 400,000, return `too_large`. The header counts the CHUNK line.
  - Step 3: give blocks only inside the interval the CHUNK line owns. Work that runs on past the cut is left to the next chunk's reviewer.
  - Step 6: pass `chunk`. A block refused as outside the chunk is corrected and sent again. Retry `contended` up to 3 times.
  - Compare mode: pass `chunk` to `time_review__recheck_day`.
  - Return: add `chunk_required`, `no_such_chunk` and `plan_changed` to the status list, and the `end:` line becomes `end: <YYYY-MM-DD, or YYYY-MM-DD#<chunk> for a chunk>`.
- **4.2 `timecamping/SKILL.md`:**
  - Step 4's "Read the whole day, or stop": over 400,000, do not halt. Hand that one date to Parallel mode (claim, gather, dispatch by chunk, judge) and report its outcome.
  - Parallel step 2: remove the over-400,000 release.
  - Step 3: end with a second `time_review__save_evidence` call with the date alone. Its `chunks` and `chunk_plan` are what is dispatched. Name a `forced` date in the run's report.
  - Step 4: the unit is the chunk. Write `{"<date>": <chunks>}` to a chunks file and run `day_plan.py next --order <plan> --chunks <file> --in-flight <units> --done <units> --limit 10`. The brief adds `chunk: <k> of <n>`.
  - Step 6: a date is judged when every one of its units returned `staged`. A failed unit gets one fresh reviewer. A second failure releases the date and reports that unit's status and doubt. `chunks_missing` or `plan_changed` from `review_date__judge` releases the date and reports it.
  - Step 7: "Once a day is staged" becomes "once a day is judged".
  - Re-check: for a judged date, read `time_review__read_day` with `format: "summary"` and `chunk: 1`. Its `chunk.count` is the number of compare reviewers, each briefed with its chunk. The date differs if any chunk differs.
- **4.3 `time-pipeline-data/SKILL.md`:**
  - The judge row adds `chunks_missing` (`missing`) and `plan_changed`.
  - The status row adds `chunks_staged`.
  - The save evidence row adds `chunks` and `chunk_plan`.
  - The stage day row adds `chunk`, `chunk_required`, `no_such_chunk`, `plan_changed`, the boundary refusal and `chunks_staged`.
  - The read day row adds `chunk`, the CHUNK line format of 4.1 and `no_such_chunk`.
  - The recheck day row adds `chunk` and `chunk_required`.
- **4.4 `test_parallel_wiring.py`:**
  - `test_reads_the_day_as_lines_whole_or_stops` becomes `test_reads_its_chunk_as_lines_whole_or_stops`. Its needles: '`format: "lines"`', '`chunk`', "`SHOT <member id> <capture id>`", "up to 3 times", and `too_large` and `plan_changed` in Return. It keeps the `evidence.lines` negative.
  - `test_a_day_over_the_limit_is_reported_and_not_dispatched` becomes `test_a_day_over_the_limit_is_dispatched_by_chunk`. It asserts the section contains `chunk_plan`, `--chunks`, `forced` and `chunks_missing`, and does not match `saved \`chars\` is over 400,000.*do not dispatch it`.
  - Add `test_step4_hands_a_large_day_to_parallel_mode`. The text from "**Read the whole day, or stop.**" to "### Step 5" contains "Parallel mode" and not "halt".
  - Add `test_data_skill_documents_the_chunk_refusals`. The data skill contains `chunk_required`, `no_such_chunk`, `plan_changed`, `chunks_missing` and `chunks_staged`.

Check: `python source/skills/timecamping/tests/test_parallel_wiring.py -v` passes every test, and `python scripts/check_layering.py` exits 0.

Commit message: `day chunking: reviewers and Parallel mode work a large day by chunk`.

### WP5 Scheduler (2 files)

| File | Change |
|---|---|
| `source/skills/timecamping/scripts/day_plan.py` | 4.9 |
| `source/skills/timecamping/tests/test_day_plan.py` | new tests. The existing tests stay unedited |

Check: `python source/skills/timecamping/tests/test_day_plan.py -v` passes. New tests:

- `test_a_chunked_date_is_handed_out_as_its_chunks_in_order_and_together`.
- `test_a_date_of_one_chunk_stays_a_bare_date`.
- `test_in_flight_and_done_take_chunk_units`.
- `test_a_bad_chunks_file_stops_with_exit_2`.
- `test_recorded_run_with_a_chunked_date_keeps_ten_running`: in the `RecordedRun` pattern, one date has 5 chunks and the reply's last line is `end: <unit>`.

Commit message: `day chunking: day_plan.py hands out a large date's chunks`.

## 6. File ownership check

The five packages touch 21 files, and no file appears twice: WP1 has 5, WP2 7, WP3 3, WP4 4 and WP5 2. The orchestrator touches only build outputs: `source/billing/timekeeping-mcp/dist/` and `plugins/billing/`.

## 7. Out of bounds for every package

- Making a day's evidence smaller.
- The review page, the fingerprint, `time_review__compare_day`, `act.ts`, `page.ts` and `day-read.ts`.
- Days at or under 400,000.
- Any new store table, column or file (Commandment 5).

## 8. Orchestrating session, after all five commits are on local `main`

1. `git -C "<repo>" log --oneline -8` shows the five package commits.
2. Build and bundle:
   - `npm --prefix "<repo>/source/lawyer/mcp" run build`, then `npm --prefix "<repo>/source/lawyer/mcp" run bundle`.
   - Pass: `git -C "<repo>" status --porcelain` lists, as modified, only `source/billing/timekeeping-mcp/dist/timekeeping-mcp.js` among the bundles, plus untracked nothing. Any other bundle changed means stop and find out why.
3. Run the tests. From `mcp/`:
   ```
   node --test test/day-chunks.unit.test.mjs test/time-review-chunks.db.test.mjs test/time-review-chunks-save.db.test.mjs test/review-date-chunks.db.test.mjs test/time-review-save-day.db.test.mjs test/time-review-narrow.db.test.mjs test/time-review-page.db.test.mjs test/time-review-recheck.db.test.mjs test/review-date.db.test.mjs test/time-review.db.test.mjs test/bundle-modules.unit.test.mjs test/timekeeping-timecamp-names.unit.test.mjs test/bundle-contract.e2e.test.mjs
   ```
   Then from the repo root, `python source/skills/timecamping/tests/test_parallel_wiring.py` and `python source/skills/timecamping/tests/test_day_plan.py`. Pass: all exit 0.
4. Build the plugins:
   - `python scripts/build_plugin.py`, then `python scripts/build_plugin.py --check`. Pass: `--check` is clean, and `git status --porcelain plugins/` lists paths under `plugins/billing/` only, as spec 11 requires.
   - If the rename is locked (WinError 5), re-run until `--check` is clean.
5. Run the repo checks: `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py` and `python scripts/check_publishable.py --new-since origin/main`. Pass: all exit 0.
6. Run the 2026-07-31 check (section 9). If it fails, commit nothing further, do not release, and report the counts to the maintainer.
7. Commit the bundle and `plugins/billing/` by pathspec. Then run `/git-workflow:release`, which bumps `billing` by a patch and pushes.

## 9. The 2026-07-31 check

The script is `mcp/scripts/chunk-report.mjs` (WP1): `node scripts/chunk-report.mjs <YYYY-MM-DD>`, run from `mcp/` after step 8.2's build. It imports `build/time-review/chunks.js` and `records.js`, and reads the store through the server's own path resolution from `process.env`, so no path is written in it.

1. It reads `day_evidence:<date>` and the legend (`record.legend`, or else the store read's legend, as `read_day` does) and the readings set.
2. It prints one JSON object from `chunkReport`. The object holds counts and instants only, never a summary, title, detail or other line text:
   - `day`: the day's lines and chars.
   - `by_kind`: lines and chars for `legend`, `FACT`, `tca`, `sc`, `tc`, `ip`, `sm`, `tte`, `gc`, `ic`, `shared_other` and `SHOT`.
   - `shared_chars` (S): the chars of the legend and the shared rows. A shared row's SHOT lines are counted with its `sc` row.
   - `gaps`: the distinct gaps of at least 300 s, longest first, with counts.
   - `cut_gap_seconds` and `chunk_plan`.
   - `chunks`: for each chunk, `index`, `owns_from`, `owns_to`, `lines`, `chars`, `continuous` and `forced`.
   - `anchors`: `day`, the anchor lines in the day, and `served`, the anchor lines summed over the chunks, plus `each_once`.
   - `min_chunks`: ceil((day.chars − S) / (250,000 − S)).
   - `stop`: `"shared_near_z"` when S ≥ 125,000, else null.
   - `pass`.
3. It exits 0 when `pass` is true and 1 otherwise.

**Pass** holds when all of these do:

- `chunk_plan` is `"gaps"`.
- `stop` is null.
- `chunks.length` is at least `min_chunks`.
- Every chunk has `chars` of at most 250,000, except at most one, which has `continuous: true` and `chars` of at most 400,000.
- `anchors.served` equals `anchors.day`, and `each_once` is true.

The orchestrator relays the JSON's counts and `pass` to the maintainer. A `forced` plan, `stop: "shared_near_z"` or a failed pass ends the release at step 8.6 (spec 10.1 and 13).

The fixture check that needs no client data is WP1 test 1.7: `chunkReport passes section 10.1's condition on the big fixture`. It applies the same pass rule to `bigDayRecord`.
