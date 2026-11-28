# /implement-queue takes `ready-for-human` issues, after `ready-for-agent` ones

## Context

Outcome: `/implement-queue`, run in a project, also works `ready-for-human` issues, several at once, each in its own thread where Brahm answers its open decisions. `ready-for-agent` issues still go first.

Brahm asked for this on 2026-11-28. His reason: in a project he can see and chat with each thread, so work that needs him in the loop is now practical to run as threads, in parallel.

This plan is written against `main` at `dbcce9e` (PR #329 merged). That PR already gave the queue three cloud slots, a skip of blocked issues before claiming, and a file-overlap check from each brief's `### Files`. This plan builds on it and changes none of it.

The plan is for a session that has not seen the discussion. It can be followed from this file alone. Read these first, in full:

- `.claude/commands/implement-queue.md`
- `scripts/choose_issue.py` and `scripts/tests/test_choose_issue.py`
- `docs/agents/issue-tracker.md`: **What needs a person**, **Implementer lock**, **HITL claim**, **Claim**, **Release**
- `source/skills/hitl-triage/references/issue-route.md` (the decision steps this plan reuses)

## The problem in one paragraph

Every run of `/implement-queue` is unattended today: nobody answers, so `choose_issue.py` queues only `ready-for-agent` issues and step 4 treats a `ready-for-human` issue as unsuitable. A project thread is different. Brahm sees it and can answer in it. But three things in the current design stop a thread from working a `ready-for-human` issue well:

1. The queue never lists it (`in_lane` requires `ready-for-agent`).
2. A claimed issue whose brief has no `### Files` holds every file (`files_overlap(None, …)` is true). Most `ready-for-human` issues have an old brief or none, and a thread waiting on Brahm can hold its claim for hours. So one waiting thread would stop every other run, in both lanes, attended or not.
3. The command lands by pushing to `main` and releasing inline. A project thread works on its own branch and lands by pull request, under the project's standing rule (merge once CI passes, one at a time, rebuild built files from `main`, `/release` only from `main`).

## Decisions made in this plan

Each is recorded with its reason and the option rejected, so Brahm can override it.

1. **Only an attended run takes `ready-for-human` issues.** An attended run is `/implement-queue` run in a project: in the project chat or in one of its threads. Every other run stays as it is: the label-triggered routine, the daily backstop, a run fired by another run, and the local implementer. Reason: those have nobody to answer, so a `ready-for-human` issue would sit claimed for 5 hours and then be handed back. Rejected: letting unattended runs take them and hand back at the first question.
2. **Order: state first, then the existing order.** `ready-for-agent` issues, then `ready-for-human` ones. Within each, the maintainer lane, then `lane:user`, then `lane:ai`, lowest number first. Reason: Brahm's words, "merely prioritize `ready-for-agent` issues so that they get done first". Rejected: lane first, state second.
3. **A `ready-for-human` issue has two phases under one claim.** In the *decision phase* the thread asks Brahm the open decisions and edits no file. In the *build phase* it builds. The phase is read from the state label: the thread relabels the issue `ready-for-agent` when every decision is recorded in a new brief. Reason: the label is a signal every run already reads, and it leaves the issue in the right queue if the thread dies. Rejected: a new stamp kind for the decision phase (every claim reader would need to learn it), and reusing the HITL stamp (its 1-hour window is too short for a thread).
4. **A claim in the decision phase holds no files.** `pick` skips the issue itself as `claimed`, but never counts its files against another issue. Reason: problem 2 above. This needs no change for unattended runs, which never load `ready-for-human` issues.
5. **The file check for a `ready-for-human` issue runs when its build starts, not when it is picked.** Its files are not known until Brahm's answers are in the new brief. When the files are then held by another claim, the thread releases the issue, which is now `ready-for-agent` with a complete brief, and the queue builds it later. Rejected: waiting in the thread for the files to free up.
6. **Attended runs take no slot of the implementer lock.** The slots exist because unattended runs push to `main` and bump versions. A thread does neither: it lands by pull request and never bumps a version. The per-issue claim and the file check keep threads apart, and the standing rule handles built files at merge. Rejected: sharing the three slots, which would let waiting threads starve the unattended runs.
7. **A thread never releases.** Its pull request holds the source change and the rebuilt `plugins/` (so `build_plugin.py --check` passes) with no version bump. The merged work ships with the next release: the next unattended landing or the next `/release` on `main`, because `release_set.py` finds every plugin changed since its last bump. Reason: the standing rule, and two threads bumping the same `plugin.json` would always conflict.
8. **Attended runs skip `suggestion` issues, in both states.** They stay with the unattended run (once decided) and `/hitl-triage` (to decide). Reason: deciding an item writes to the Suggestion Box, which a cloud run may not do (`implement-queue.md`, "Never edit the Suggestion Box"), needs `POOL_SECRET_KEY`, and shows Brahm the submitted text; and an item is marked Implemented only by a `Suggestion <id> item <n>` commit that reaches `main` with a version bump. No open `ready-for-human` issue is a suggestion today. Listed under **Optional, later**.
9. **Attended runs take only `cloud` issues.** A `ready-for-human` + `local` issue stays with `/hitl-triage` on Brahm's machine. Reason: a thread runs in a cloud container.
10. **At most 3 threads in flight per dispatcher**, changed with `max=<k>`. Reason: each `ready-for-human` thread needs Brahm's attention, and 3 matches the cloud slot count. Unattended runs are not counted.
11. **A lapsed claim is recovered, not kept alive.** A thread waiting on Brahm sets no reminders to refresh its 5-hour claim. When it next acts, it reads the claim again and claims again if the issue is free. Reason: no unattended run takes a `ready-for-human` issue, the dispatcher never starts a second thread for an issue it has in flight, and `/hitl-triage` taking it over is Brahm's own choice. Rejected: a reminder every 4 hours for each waiting thread.

## Behaviour before and after

| | Before | After |
|---|---|---|
| Unattended cloud run | `ready-for-agent` + `cloud` | Unchanged |
| Local implementer | `ready-for-agent` + `local` | Unchanged |
| `/implement-queue` in the project chat | Not defined. The command says push to `main`, which a project session may not | Dispatcher: picks up to `max` issues, `ready-for-agent` first, and starts one thread for each |
| `/implement-queue <n>` in a thread | Not defined | Worker: one issue, decisions asked in the thread, landed by pull request |
| A `ready-for-human` + `cloud` issue, not a suggestion | Waits for `/hitl-triage` | Also taken by an attended run, after every takeable `ready-for-agent` issue |
| A claimed `ready-for-human` issue | Never claimed by an implementer | Holds no files until relabelled |

## Part 1: `scripts/choose_issue.py`

Write the tests in Part 2 first and see them fail.

### 1.1 A third lane value, `attended`

`--lane attended` is the cloud lane as a project works it. It is valid for `queue` and `pick` only. `lock --lane attended` exits 2 with `the attended lane has no lock`. Keep `LANES` as the two lanes that have a lock, and add the name to what `--lane` accepts for `queue` and `pick`.

### 1.2 `in_lane` and the tier

Add a `tier(issue)` function: `"human"` when the issue carries `ready-for-human`, else `"agent"` when it carries `ready-for-agent`, else `None`. An issue carrying both is `human`: a person may still be needed.

`in_lane(issue, "attended")` is true when the issue:

- is open and not a pull request;
- has a tier;
- carries `cloud` and not `local`;
- carries none of `withdrawn`, `suggestion`, `needs-info`, `needs-triage` or a `wayfinder:` label.

`in_lane` for `cloud` and `local` does not change. In particular an issue carrying both state labels stays in the unattended queue as today, where step 4 already refuses it.

### 1.3 `queue`

Sort key for the attended lane: `(0 for agent, 1 for human, rank, number)`. Other lanes are unchanged. For the attended lane the reply also holds `"tiers": {"<n>": "agent" | "human", …}` for the issues in `queue`.

### 1.4 `pick`

All of this applies only with `--lane attended`, except where it says otherwise.

- **Inputs.** `--issues` now also carries the `ready-for-human` list (a second `--issues` file). `pick` still needs the comments of every issue in the queue, and still reads claims from every comment list given.
- **Deciding claims hold no files.** When building the `claimed` map, an issue with a live claim whose tier is `human` (read from `--issues`) is *deciding*. It is skipped as `claimed` like any other, but it is left out of the map that `files_overlap` reads. An issue with a live claim that is not in `--issues`, or whose tier is `agent`, holds its brief's files as today. This rule is safe in every lane, so apply it in every lane: unattended runs never pass a `human` issue, so nothing changes for them.
- **A `human` candidate skips the file check.** It is skipped when claimed or blocked, and otherwise taken, whatever its brief's `### Files` says or lacks. Its reply entry has `"files": null`.
- **An `agent` candidate** is checked exactly as today, against the building claims only.
- **`--count <k>`** (default 1, any lane): take up to `k` issues in one call. After each choice, count it as claimed for the rest of the call: an `agent` choice holds its files, a `human` choice holds none. The reply gains `"issues": [{"issue": n, "tier": "agent" | "human", "files": […] | null}, …]`. Keep `"issue"` (the first choice, or `null`) and `"files"` as they are, so `run-local-implementer.ps1` and the unattended steps read the reply unchanged. `"tier"` is `"agent"` for the cloud and local lanes.
- **`--holding <n>`** (attended lane only): the build-start check for an issue this session has claimed. `pick` considers only issue `n`, does not count `n`'s own live claim, treats `n` as tier `agent` whatever its labels (the caller is about to build), and replies with `n` chosen or `n` in `skipped` with its `why` (`blocked`, `overlaps #m`, `no file list`). When `n` is not in the attended queue, exit 2 naming why (for example `#n is not in the attended lane`). `--holding` with `--count` above 1 exits 2.

Update the module docstring: the usage lines, the lane paragraph and the rule list. Keep its plain style.

### 1.5 Not changed

`lock`, `open`, `untriaged`, `handback`, `LANE_SLOTS`, the claim window, `brief_files`, `paths_overlap`, `blocked`. `scripts/local-implementer/*` and `.github/workflows/local-implementer-trigger.yml` are not touched.

## Part 2: tests, `scripts/tests/test_choose_issue.py`

The helper `issue(n, *names)` always adds `ready-for-agent`. Add a helper `human(n, *names)` that builds the same shape with `ready-for-human` instead. Add one class, `Attended`, with these tests. Names may differ, the cases may not.

1. **Order.** Agent issues come before human ones, whatever their numbers and lane labels; within each tier the lane order then the number order holds. For example `human(5, "cloud")`, `issue(40, "cloud", "lane:ai")`, `issue(41, "cloud")`, `human(6, "cloud", "lane:user")` queue as `[41, 40, 5, 6]`, and `tiers` names each.
2. **What the attended lane leaves out.** A `local` issue of either tier, a `suggestion` issue of either tier, `withdrawn`, a `wayfinder:` label, `needs-info`, `needs-triage`, a pull request, a closed issue.
3. **Both state labels is human.** An issue with `ready-for-agent` and `ready-for-human` has tier `human` in the attended lane, and is still in the cloud lane's queue (unchanged behaviour).
4. **The unattended lanes never take a human issue.** `queue` and `pick` for `cloud` and `local` over a list holding `human(…, "cloud")` and `human(…, "local")` choose neither.
5. **A human candidate needs no file list.** With another issue claimed and building, a `human` issue whose brief has no `### Files`, or has no brief, is still picked, with `"files": null`.
6. **A deciding claim holds no files.** `human(7, "cloud")` has a live claim and a brief with no `### Files`. An `agent` issue is still picked in the attended lane, and the same comments given to the cloud lane still pick it. Issue 7 is in `skipped` as `claimed` in the attended lane.
7. **A relabelled issue holds its files.** The same issue 7, now `issue(7, "cloud")` with a live claim and a brief listing `a.py`, makes an `agent` issue listing `a.py` skip with `overlaps #7`.
8. **Blocked human issues are skipped**, by GitHub's count and by a `Blocked by:` line naming an open issue in `--issues`.
9. **`--count`.** Three takeable issues, `--count 2`: two chosen, in queue order. Two `agent` issues listing the same file: the second is skipped with `overlaps #<first>` and the third is chosen instead. Two `human` issues with no file lists are both chosen. `issue` equals the first entry of `issues`.
10. **`--count` in the cloud lane** returns the same first issue as today and an `issues` list, so the old reply shape still holds.
11. **`--holding`.** Issue 9 is `issue(9, "cloud")` with this session's live claim and a brief listing `a.py`. With no other claim it is chosen. With issue 3 claimed, building and listing `a.py`, it is skipped with `overlaps #3`. With an open blocker it is skipped with `blocked`. A number outside the attended lane exits 2.
12. **CLI.** `lock --lane attended` exits 2. `pick --lane attended` over two `--issues` files and comment files prints `tier` and `issues`. `--holding` with `--count 2` exits 2.

Run: `python -m pytest -q scripts/tests/test_choose_issue.py`. Every existing test in the file must still pass unchanged. If one needs a change, that is a sign the unattended behaviour moved: stop and fix the code instead.

## Part 3: `.claude/commands/implement-queue.md`

Keep every unattended rule as it is. Add one section, **Attended lane**, after **Local lane**, in the same form: "Everything in this file holds, with these changes". The text below gives what the section must say. Word it in the file's own style.

### 3.1 Frontmatter and opening paragraph

- `description`: add that, run in a project, it also takes `ready-for-human` + `cloud` issues after the `ready-for-agent` ones, one thread per issue, and lands by pull request.
- `argument-hint`: `[local] [issue number] [max=<k>]`.
- Opening paragraph: after "Run unattended in the cloud (or, with `local`, …)", add one sentence pointing to **Attended lane** for a run in a project. Leave "Nobody answers questions during the run" in place and scope it to unattended runs.

### 3.2 The **Attended lane** section

**When it applies.** The run is attended when the session is the chat of a project or one of its threads, where Brahm reads and answers. A session knows this from its own instructions. A run started by a trigger, a schedule, another run or `claude -p` is never attended, even when its prompt says otherwise. The `local` argument is never combined with it.

**Two roles.**

- The **dispatcher** is the project chat's session, which can start threads. It runs with no issue number.
- A **worker** is a thread, started by the dispatcher with one issue number. It works that one issue and nothing else. A thread that receives `/implement-queue` with no issue number does not dispatch: it asks the project chat's session to.

**Rules that change for both roles.**

- No slot of the implementer lock is taken, refreshed or released. Skip the lock line of step 1 and all of step 8's lock handling.
- Work on the branch the session was given and land by pull request. Never push to `main`. The rule "never open a pull request, never push a `claude/` branch" is for unattended runs. Never force-push, rebase or rewrite pushed history, as before.
- Commit by pathspec with the same message rules. The pull request's description follows the project's own pull request rules.
- "Never end your turn while…" still holds for a running command. Ending a turn to wait for Brahm's answer or for CI is expected.
- GitHub reads and writes use whatever route the session has (the GitHub connector, or `gh api` over REST). `gh issue` and `gh pr` are still refused.
- Suggestion issues are never taken (decision 8), so **Suggestion Box calls**, **Select**, `fix-maker` and the fix-commit check play no part.

**Dispatcher steps.**

1. Read `max=<k>` from the arguments (default 3). Count the threads this dispatcher started for this command that have not reported an end. The free places are `max` minus that count. With none free, stop and say so.
2. Save every page of `GET /issues?labels=ready-for-agent&state=open&per_page=100` to one file and of `GET /issues?labels=ready-for-human&state=open&per_page=100` to another. Run `python scripts/choose_issue.py open --issues <file 1> --issues <file 2>` and save every page of each listed issue's comments.
3. Run `python scripts/choose_issue.py pick --lane attended --issues <file 1> --issues <file 2> --comments <n>=<file> […] --count <free places> [--handled <n> …]`, naming with `--handled` each issue this dispatcher has a thread in flight for or has already dispatched in this command. Exit 2: stop and report its message.
4. Start one thread for each entry of `issues`, in order. Its instructions are: run `/implement-queue <n>`, the issue's tier, and "report to the project chat when the issue ends, with the outcome". Give the dispatcher's reply to Brahm one line per thread started, and one line per issue `pick` skipped as `blocked`, `overlaps …` or `no file list`, with why.
5. When a worker reports an end, go back to step 1 for the place it freed. Never dispatch an issue a second time in the same command. Stop when `pick` chooses nothing. Then report: each issue merged and waiting on a release, each decided and queued, each handed back or marked `local` with its reason, and each still waiting on Brahm.

The dispatcher claims nothing itself. A worker's claim, made in its first step, is what other runs read.

**Worker steps.** They replace steps 1 to 8 as follows.

1. **Preflight.** `git remote get-url origin` names `Mharbulous/probanda-dev`. `git config core.filemode false`. `git fetch origin`, and start the session's branch from `origin/main`. `git status` is clean.
2. **Claim** the issue by `docs/agents/issue-tracker.md` **Claim** steps 1 to 4, and record the claim id. A refused claim (`claimed`) or a `blocked` gate: report it to the project chat and to Brahm in one line, and end.
3. **Read the state.** `GET /issues/<n>` afresh. Stop, release the claim and report when the issue is closed, carries `withdrawn`, `suggestion`, `local`, `needs-info` or a `wayfinder:` label, or has neither state label.
   - No `## Agent Brief` comment (**Brief read**): run `/triage-issue <n>` in this session, then read the issue again. Triage adds the state it decides and does not remove the old one, so when the issue then carries both state labels, remove the one triage did not just decide. When triage ends at `needs-info` or `wontfix`, release the claim, tell Brahm what triage found, report and end.
   - Carrying `ready-for-human`: go to **Decide**.
   - Carrying only `ready-for-agent`: go to **Build start**.
4. **Decide** (a `ready-for-human` issue). Follow `source/skills/hitl-triage/references/issue-route.md` steps 2 to 4, with these changes:
   - Each open decision goes to Brahm in the thread, one decision per message or decision card, options from most to least recommended, "do nothing" included. Each is self-contained. Keep working on anything that does not depend on the answer, such as reading the code the brief names, but edit no file.
   - When the latest comment is a `Hand-back (` comment, the decision is what to do about that fault.
   - A check only a person can run is not a reason to stop here. Ask Brahm whether he will run it once the pull request is open, or drop it, and record which.
   - **Go ahead:** post the new, complete `## Agent Brief` in a comment that opens with `> *Decisions recorded by /implement-queue.*`. It holds no open decision, has a `### Files` section, and passes `python scripts/check_brief.py <file>`. Then relabel without asking: `DELETE /issues/<n>/labels/ready-for-human`, then `POST /issues/<n>/labels` with `["ready-for-agent"]`. The relabel starts an unattended run, which finds the issue claimed and stops: that is expected. Go to **Build start**.
   - **No:** comment the reason in one plain line, close the issue as not planned, delete the claim comment, report and end.
   - **Some unanswered** when Brahm says to leave it: comment the answers given, release the claim with the reason `undecided`, leave the labels, report and end.
5. **Keep the claim.** Brahm may take longer than the claim's 5 hours. Before every write to the issue or the repository that follows a wait, read the issue and its claim comments again (`Claim stamp.` and `HITL stamp.`, as **HITL claim** reads them):
   - your claim is the earliest live one: go on. When it is over 4 hours old, post a new claim comment, delete the old one and record the new id;
   - no claim is live: claim the issue again by **Claim**;
   - another session's stamp is the earliest live one, or the issue is closed, or it no longer carries the state label you left on it: write nothing more, tell Brahm in the thread where the issue went, report and end.
6. **Build start.** Read both issue lists and the comments again as the dispatcher's step 2 does, and run `python scripts/choose_issue.py pick --lane attended --issues … --comments … --holding <n>`.
   - It chooses `<n>`: keep its `files` as the footprint and go on.
   - `overlaps #m` or `no file list`: release the claim with that reason. Tell Brahm the issue is decided and queued as `ready-for-agent`, and which issue holds its files. Report and end.
   - `blocked`: release with the reason `blocked`, tell Brahm, report and end.
7. **Gate.** Step 4 of the command (the cloud gate), with these changes. An item that needs the cloud's limits lifted (Windows, a browser, the practitioner's data, a secret) still means **Mark local**. "A decision or check by a person", a minor version with no go-ahead, and any other reason on the closed list (**What needs a person**) are asked of Brahm in the thread instead of handed back, and his answer is added to the brief's `### Decisions` in a new comment. A 1.0 version, a schema migration and a change to `COMMANDMENTS.md` are refused as before.
8. **Implement.** Step 5 of the command for an issue that is not a suggestion: red tests first (in a `/tmp/base` worktree of `origin/main`), the Plan inside the Scope, the **Footprint** rule, every Done-when check, then `python scripts/build_plugin.py`, `python scripts/build_plugin.py --check`, `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py` and `python scripts/check_publishable.py --new-since origin/main`. When a server's `src/` changed, rebuild its bundle first (`npm run build && npm run bundle` in that server's folder). Do not run the release steps and do not bump any version (decision 7). When every red test already passes on `main`: comment, add `wontfix`, close, delete the claim, report and end.
9. **Land.** Push the branch and open a pull request whose description names the issue. When `main` has moved, merge `origin/main` into the branch. On a conflict only in built files (anything under `plugins/` or a `dist/` folder), take `main`'s copy, rebuild as in step 8 and commit; never merge them by hand. On a conflict in any other file that cannot be resolved keeping both sides' intent, ask Brahm in the thread. When Brahm agreed to run a person-only check, ask him now and wait for his result before merging. Merge when CI passes on the current head and review comments are handled, one pull request at a time. Check `origin/main` holds the merge.
10. **Close.** Comment on the issue: the merge commit, each check run and its result, each `### After landing` check left to CI, any person-only check with Brahm's result, any file outside the footprint that was edited, and the line "Merged, not yet released: the next release ships it." Close the issue. Delete the claim comment. Tell Brahm in the thread, and report the end to the project chat.

**Mark local** and **Hand back** work as written, over the session's route, and each ends with a report to the project chat. A hand-back whose reason is on the closed list never happens in an attended run: step 7 asks Brahm instead.

### 3.3 Small edits elsewhere in the command

- **Step 4, Minor go-ahead:** a comment opening with `> *Decisions recorded by /implement-queue.*` counts the same as one opening with `> *Decisions recorded by /hitl-triage.*`.
- **Step 4, first paragraph:** "or one labelled `ready-for-human`, `needs-info` or `needs-triage`, is unsuitable" gains "in an unattended run".

## Part 4: other files

- `docs/agents/issue-tracker.md`
  - **Location labels** bullet: after the sentence on `/hitl-triage` claiming a `ready-for-human` issue, add that an attended `/implement-queue` run in a project also takes a `ready-for-human` + `cloud` issue that is not a suggestion, asks Brahm its open decisions in a thread, relabels it and builds it.
  - **Implementer lock**: add a paragraph, **Attended lane**. It says what the queue is for an attended run (both states, `ready-for-agent` first, `cloud` only, no suggestion issues), that it takes no slot and lands by pull request without a version bump, that a claim on a `ready-for-human` issue holds no files until the issue is relabelled, and that `choose_issue.py pick --lane attended` applies the rule, with `--count` and `--holding`.
  - **HITL claim**: one sentence. An attended worker holds a `ready-for-human` issue with an ordinary `Claim stamp.`, which the read there already counts, so `/hitl-triage` stays off it.
- `.claude/commands/triage-issue.md`: one edit. In step 6, the sentence "which Brahm answers through `/hitl-triage`" gains "or in an attended `/implement-queue` thread". Nothing else in that file changes.
- `.claude/skills/release/SKILL.md` step 4: no change. It points to the command's **Minor go-ahead**, which Part 3.3 widens.
- `CLAUDE.md`, `COMMANDMENTS.md`, `source/`, `plugins/`: no change. In particular do not edit `source/skills/hitl-triage/`: the command refers to its issue route by path, and a change there would need a build and a `developer` release for no gain.

## Edge cases the text must cover

Each is handled above. Check the finished text against this list.

- **Two dispatchers at once** (two project chats, or the command typed twice). Both may pick the same issue. The workers' claims settle it: the second is refused at Claim and ends.
- **Dispatch-to-claim gap.** Another run may claim an overlapping issue between the dispatcher's pick and the worker's claim. The worker's Build start check catches it.
- **An unattended run and a worker want the same `ready-for-agent` issue.** The claim settles it. The dispatcher lists a refused worker's issue as skipped.
- **A waiting worker's claim lapses.** Worker step 5. No unattended run takes the issue meanwhile, because it is still `ready-for-human`.
- **Brahm answers the same issue through `/hitl-triage` on his machine.** Its HITL stamp or relabel is seen by worker step 5, and the worker ends.
- **The worker dies after relabelling.** The issue is `ready-for-agent` with a complete brief. Its claim lapses in 5 hours and either queue takes it.
- **The worker dies before relabelling.** The issue is still `ready-for-human`. Any answers recorded so far are in comments. The next attended run takes it again.
- **A `ready-for-human` issue with no brief** (today: #322, #323, #324). Worker step 3 runs triage first.
- **A blocked `ready-for-human` issue** (today: #326 and #327). Skipped at pick, before any claim.
- **An old brief with no `### Files`** on a `ready-for-agent` issue. Unchanged from #329: it is taken only while nothing is building. Deciding claims do not count against it.
- **Withdrawn while held.** Cannot happen to an attended issue, since suggestion issues are never taken. The step 3 state read still refuses `withdrawn`.
- **`max=<k>` above 3.** Allowed. The file check still keeps builds apart.

## Checks before the pull request

- `python -m pytest -q scripts/tests/test_choose_issue.py`: all pass, the new class included.
- `python -m pytest -q scripts/tests`: no test fails that passes on `main`.
- `python scripts/build_plugin.py --check`, `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py`, `python scripts/check_publishable.py --new-since origin/main`: all pass. Nothing under `source/` or `plugins/` changes, so no release follows.
- Read `.claude/commands/implement-queue.md` once more as an unattended run would: no step it follows has changed meaning.
- A dry read as a dispatcher against the live tracker, writing nothing: save the two issue lists and comments and run the step 3 command with `--count 3`. On 2026-11-28 the open `ready-for-human` + `cloud` issues were #322, #323, #324 (takeable), #326 and #327 (blocked). Expect the three takeable ones chosen, lowest number first, unless a `ready-for-agent` + `cloud` issue has been queued since, which then comes first.

## Order of work

1. Tests in Part 2, failing.
2. Part 1, until they pass.
3. Parts 3 and 4.
4. The checks above, one commit, one pull request. Merge under the project's standing rule.

## Optional, later

Not part of this change. Each is independent.

- **Suggestion issues in attended runs.** Needs a way for a cloud session to record an item decision in the Suggestion Box, and a check that `Suggestion <id> item <n>` commits survive a pull request merge so `mark-implemented` still finds them.
- **`ready-for-human` + `local` issues in a thread** that is linked to Brahm's computer.
- **A durable in-flight marker**, such as a label a worker adds while it waits on Brahm, so that a fresh dispatcher never starts a second thread for an issue whose claim lapsed.
- **Release at the end of a dispatch round**, by the dispatcher on `main`, so merged work does not wait for the next unattended landing.
- **Re-triage the old briefs** that lack `### Files`, so those issues stop running alone.
- **Update `docs/diagrams/Built/Issue lifecycle.html`** to show the attended lane.
