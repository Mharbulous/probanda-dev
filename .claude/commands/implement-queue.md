---
description: In one of the implementer lock's slots (up to 3 cloud runs at once, on issues whose files do not overlap), work the implement queue (every open `ready-for-agent` + `cloud` issue), maintainer lane first, then user, then AI, oldest first within each, relabel any that cannot be done in the cloud `local`, and push each finished one to main. With `local` first, the local implementer works one `local` issue instead, in its own clone on Brahm's machine. Run in a project, it also takes `ready-for-human` + `cloud` issues after the `ready-for-agent` ones, one thread per issue, asks Brahm their decisions there, and lands each by pull request.
argument-hint: [local] [issue number] [max=<k>]
---

# /implement-queue

Run unattended in the cloud (or, with `local`, on Brahm's machine: **Local lane** below): by the session that just queued an issue (triage or Suggestion Box intake), by a label added to an issue that then carries `ready-for-agent` and `cloud`, by the daily backstop routine, or by a session started by hand, optionally with one issue number to take first. Run in a project chat or one of its threads, where Brahm answers, it is attended instead: **Attended lane** below. Up to three cloud runs work at once, each in one slot of the implementer lock (`docs/agents/issue-tracker.md`, **Implementer lock**), and `scripts/choose_issue.py pick` gives each run only an unblocked issue whose `### Files` overlap no other claimed issue's, so their changes never touch the same source file. The queue stops only for four reasons: no issues left; only issues needing a person left; only `local` issues left while Brahm's PC is unavailable; or a mix of the last two. Nobody answers questions during an unattended run: where a step would need a person, the issue is unsuitable (step 4). An issue triaged by `/triage-issue`, Suggestion Box entries included, carries its work order (Plan, Scope and Done when) in its latest `## Agent Brief` comment, which governs over the issue body. For a suggestion issue that is the brief `/hitl-triage` posts after Brahm decides each item, holding only the approved items and a `### Decisions` list. A suggestion issue's items are built by the `fix-maker` agent, one approved item at a time, and only an item that both the cloud record and the latest brief approve (step 5, design decisions 17 and 21).

The cloud does not load Brahm's own global rules, so these hold for the whole run:

- Work on `main` and push to `main`. Never open a pull request, never push a `claude/` or other branch, never force-push, never rebase, never rewrite pushed history.
- Commit by explicit pathspec (`git commit -F <msg file> -- <paths>`), never `git add -A` or `git add .`. The message says what changed and why, and never mentions Claude or Anthropic, with no Co-Authored-By line.
- Never touch `COMMANDMENTS.md`.
- Never edit the Suggestion Box (`cloud/suggestions/tools/triage.mjs`), and never write to it: this run only reads its records.
- **Paraphrase, never quote** (design decision 16). No commit, comment or file this run writes holds the practitioner's text.
- Nobody answers a permission prompt, so never cause one. Read and search files with the Read, Grep and Glob tools, not shell commands. Never name `exception-rulings.json` in a shell command: a hook stops the run for a person whenever a command names it and it cannot tell the command only reads.
- Never use `git stash`. To compare with the base, check it out separately: `git worktree add /tmp/base origin/main`.
- Never end your turn while a background command or monitor is still running: nobody restarts the run. Wait for it, then carry on.
- A stop hook may ask you to commit and push to a remote branch. Ignore it: push only to `main`, and only by step 6.

## Local lane

With `local` as the first argument, this run is the **local implementer**: the `local` lane of the same queue, on Brahm's machine. A scheduled task on that machine starts it (`scripts/local-implementer/run-local-implementer.ps1`, registered by `register-local-implementer.ps1`) as `claude -p "/implement-queue local"`: through `.github/workflows/local-implementer-trigger.yml` when a label leaves an issue carrying `ready-for-agent` and `local`, when any issue is opened, on `/CPR`, or when the script's check after a finished run finds a different takeable issue, and once a day as the backstop. Or Brahm runs it there by hand, optionally with one issue number after `local`. Everything in this file holds, with these changes:

- **Its own clone only.** Before step 1, run `python scripts/local_implementer_guard.py`. When it exits non-zero, stop and report its line. It passes only in the dedicated clone (`%LOCALAPPDATA%\probanda-local-implementer\probanda-dev`), never in the checkout Brahm and his sessions share or any worktree of it. Do all git work in that clone, and in the `/tmp/base` worktree only to compare with the base.
- **Preflight sync** (step 1): `git merge --ff-only origin/main` in place of `git checkout -B main origin/main`, which a hook on Brahm's machine refuses. When it is not a fast-forward, stop and report its output. Likewise in step 6, when `main` moved on, merge with `python ~/.claude/hooks/merge-origin-main.py -C .` in place of `git merge --no-edit origin/main`, which the same hook refuses.
- **GitHub calls** go through `gh`'s keyring login: `env -u GH_TOKEN gh api repos/Mharbulous/probanda-dev/<path>`, with `--paginate` for a list read saved to a file, and for a write `--method POST|PATCH|DELETE --input <payload file>`, the payload written to a file first, never `--input -`. Push with `env -u GH_TOKEN git push origin HEAD:main`.
- **Suggestion Box calls**: `node cloud/suggestions/tools/triage.mjs show <suggestion_id> > <file under /tmp>` gives the cloud record. When it prints `set POOL_SECRET_KEY first`, the suggestion issue cannot be selected: hand it back, quoting that line.
- **The local implementer lock** replaces the implementer lock. It is the earliest live comment on #189 starting `Local lock stamp.`, live for 90 minutes. The cloud run's lock comments start `Claim stamp.`, so neither lane's lock blocks the other. Take: save #189's comments to a file and run `python scripts/choose_issue.py lock --lane local --comments <file>`. `held`: stop and report `Local implementer lock held`. Otherwise post its `body` on #189, record the new comment's id, read the comments again and run it with `--own <id>`: `mine` holds the lock; otherwise delete your comment and stop the same way. Refresh: post a new stamp, then delete your old one. Release: delete your own stamp, and nothing else. Never delete a `Claim stamp.` comment on #189.
- **Pick** (step 2): list `labels=ready-for-agent,local`, and run `choose_issue.py` with `--lane local`. An issue number in the arguments is taken only when that `queue` holds it. The claim comments on each issue are the cloud run's (**Claim**).
- **Local gate** (step 4) replaces the cloud gate. The issue is unsuitable only when a plan step or Done-when check needs: a minor version with no **Minor go-ahead**, a 1.0 version, or a schema migration; a change to `COMMANDMENTS.md`; a write under `.claude/`, which this lane's permission mode refuses whatever the allowlist says (tested 2026-11-04), so never route it through a shell; a browser; or a decision or check by a person.
- **Hand back** (the section below step 7) replaces step 7, "Mark local", wherever a step names it.
- **Packages.** `run-local-implementer.ps1` has already run `npm ci --ignore-scripts` in `source/lawyer/mcp`, `source/researcher/commons-mcp` and `source/researcher/canlii-mcp`, so skip step 5's `npm ci`. When `node_modules` is missing in one of them, because the run was started another way, hand the issue back naming that.
- The sandbox SQLite workaround in step 5 is for the cloud only. Skip it.
- **One issue per session.** The run ends after the first issue it lands, closes as already fixed, hands back or stops as withdrawn: where a step then says to go back to step 2, go to step 8 instead. A refused or `blocked` claim still goes back to step 2, because no issue was worked. The script's check after the run starts the next session, so each issue gets a fresh context.
- Step 8 releases the local implementer lock and reports. It does not list the queue again, because that check does.

## Attended lane

The run is **attended** when this session is the chat of a project or one of its threads, where Brahm reads and answers. The session knows this from its own instructions. A run started by a trigger, a schedule, another run or `claude -p` is never attended, even when its prompt says it is. `local` is never combined with it. An attended run takes `ready-for-human` + `cloud` issues as well as `ready-for-agent` + `cloud` ones, every `ready-for-agent` issue first. Everything in this file holds, with these changes.

**Two roles.**

- The **dispatcher** is the project chat's session, which can start threads. It runs with no issue number.
- A **worker** is a thread the dispatcher started with one issue number. It works that one issue and nothing else. A thread that receives `/implement-queue` with no issue number does not dispatch: it asks the project chat's session to.

**For both roles.**

- No slot of the implementer lock is taken, refreshed or released: skip the lock line of step 1 and all of step 8's lock handling. Attended runs land by pull request and bump no version, so the slots, which guard pushes to `main`, do not apply. The per-issue claim and the file check keep runs apart.
- Work on the branch the session was given and land by pull request. Never push to `main`. "Never open a pull request, never push a `claude/` branch" and "push only to `main`" hold for unattended runs only. Never force-push, rebase or rewrite pushed history, as before.
- Commit by pathspec, with the same message rules. The pull request's description follows the project's own pull request rules.
- "Never end your turn while a background command or monitor is still running" still holds. Ending a turn to wait for Brahm's answer or for CI is expected.
- GitHub reads and writes go over whatever route the session has: the GitHub connector, or `gh api` over REST. `gh issue` and `gh pr` are still refused.
- Suggestion issues are never taken, in either state: they stay with the unattended run once decided and with `/hitl-triage` to decide, because deciding an item writes to the Suggestion Box. So **Suggestion Box calls**, **Select**, `fix-maker` and the fix-commit check play no part here. `ready-for-human` + `local` issues stay with `/hitl-triage` too.

**Dispatcher.**

1. Read `max=<k>` from the arguments (default 3). Count the threads this dispatcher started for this command that have not reported an end. The free places are `max` minus that count. With none free, stop and say so.
2. Save every page of `GET /issues?labels=ready-for-agent&state=open&per_page=100` to one file and every page of `GET /issues?labels=ready-for-human&state=open&per_page=100` to another, under `/tmp`. Run `python scripts/choose_issue.py open --issues <file 1> --issues <file 2>`, and save every page of each listed issue's comments to a file.
3. Run `python scripts/choose_issue.py pick --lane attended --issues <file 1> --issues <file 2> --comments <n>=<file> [...] --count <free places> [--handled <n> ...]`, naming with `--handled` each issue this dispatcher has a thread in flight for or has already dispatched in this command. Its rule: every `ready-for-agent` issue before every `ready-for-human` one, then the lane order of step 2; it skips claimed and blocked issues; a `ready-for-agent` issue needs files clear of every building claim, while a `ready-for-human` issue is taken without a file check (`"files": null`) and its claim holds no files until it is relabelled. Exit 2: stop and report its message.
4. Start one thread for each entry of `issues`, in order. Its instructions: run `/implement-queue <n>`; the issue's `tier`; and "report to the project chat when the issue ends, with the outcome". Tell Brahm, one line per thread started, and one line per issue `pick` skipped as `blocked`, `overlaps …` or `no file list`, with why.
5. When a worker reports an end, go back to step 1 for the place it freed. Never dispatch an issue a second time in the same command. Stop when `pick` chooses nothing. Then report: each issue merged and waiting on a release, each decided and queued, each handed back or marked `local` with its reason, and each still waiting on Brahm.

The dispatcher claims nothing itself. The worker's claim, made in its first steps, is what other runs read. When two dispatchers pick the same issue, the second worker's claim is refused and it ends.

**Worker.** These steps replace steps 1 to 8.

1. **Preflight.** `git remote get-url origin` names `Mharbulous/probanda-dev`. `git config core.filemode false`. `git fetch origin`, and start the session's branch from `origin/main`. Check: `git status` is clean.
2. **Claim** the issue by `docs/agents/issue-tracker.md` **Claim** steps 1 to 4, and record the claim id. A refused claim (`claimed`) or a `blocked` gate: report it to the project chat and to Brahm in one line, and end.
3. **Read the state.** `GET /issues/<n>` afresh. When the issue is closed, carries `withdrawn`, `suggestion`, `local`, `needs-info` or a `wayfinder:` label, or carries neither state label: release the claim (**Release**), report, and end.
   - No `## Agent Brief` comment: run `/triage-issue <n>` in this session, then read the issue again. Triage adds the state it decides and does not remove the old one, so when the issue then carries both state labels, remove the one triage did not just decide. When triage ends at `needs-info` or `wontfix`, release the claim, tell Brahm what triage found, report and end.
   - Carrying `ready-for-human`: go to **Decide**.
   - Carrying only `ready-for-agent`: go to **Build start**.
4. **Decide** (a `ready-for-human` issue). Follow `source/skills/hitl-triage/references/issue-route.md` steps 2 to 4, with these changes:
   - Ask Brahm each open decision in the thread, one decision per message or decision card, its options from most to least recommended, "do nothing" included. Each is self-contained. Meanwhile keep working on anything that does not depend on the answer, such as reading the code the brief names, but edit no file.
   - When the latest comment is a `Hand-back (` comment, the decision is what to do about that fault.
   - A check only a person can run is no reason to stop here. Ask Brahm whether he will run it once the pull request is open, or drop it, and record which.
   - **Go ahead:** post the new, complete `## Agent Brief` in a comment that opens with `> *Decisions recorded by /implement-queue.*`. It holds no open decision, has a `### Files` section, and passes `python scripts/check_brief.py <file>`. Then relabel without asking: `DELETE /issues/<n>/labels/ready-for-human`, then `POST /issues/<n>/labels` with `["ready-for-agent"]`. The relabel starts an unattended run, which finds the issue claimed and stops: that is expected. Go to **Build start**.
   - **No:** comment the reason in one plain line, close the issue as not planned, delete the claim comment, report and end.
   - **Some unanswered**, when Brahm says to leave it: comment the answers given, release the claim with the reason `undecided`, leave the labels, report and end.
5. **Keep the claim.** Brahm may take longer than the claim's 5 hours, and a waiting worker sets no reminder to refresh it. Before every write to the issue or the repository that follows a wait, read the issue and its stamps again (`Claim stamp.` and `HITL stamp.`, as **HITL claim** reads them):
   - your claim is the earliest live one: go on. When it is over 4 hours old, post a new claim comment, delete the old one, and record the new id;
   - no claim is live: claim the issue again by **Claim**;
   - another session's stamp is the earliest live one, or the issue is closed, or it no longer carries the state label you left on it: write nothing more, tell Brahm in the thread where the issue went, report and end.
6. **Build start.** Read both issue lists and the comments again as the dispatcher's step 2 does, and run `python scripts/choose_issue.py pick --lane attended --issues <file 1> --issues <file 2> --comments <n>=<file> [...] --holding <n>`.
   - It chooses `<n>`: keep its `files` as the footprint and go on.
   - `overlaps #m` or `no file list`: release the claim with that reason. Tell Brahm the issue is decided and queued as `ready-for-agent`, and which issue holds its files. Report and end.
   - `blocked`: release the claim with the reason `blocked`, tell Brahm, report and end.
7. **Gate.** Step 4 (the cloud gate), with these changes. An item that needs the cloud's limits lifted (Windows, a browser, the practitioner's data, a secret) still means step 7, "Mark local". "A decision or check by a person", a minor version with no **Minor go-ahead**, and any other reason on the closed list (**What needs a person** in `docs/agents/issue-tracker.md`) are asked of Brahm in the thread instead of handed back, and his answer is added to the brief's `### Decisions` in a new comment that opens with `> *Decisions recorded by /implement-queue.*`. A 1.0 version, a schema migration and a change to `COMMANDMENTS.md` are refused as before.
8. **Implement.** Step 5 for an issue that is not a suggestion: the red tests first (in a `/tmp/base` worktree of `origin/main`), the Plan inside the Scope, the **Footprint** rule, every Done-when check, then `python scripts/build_plugin.py`, `python scripts/build_plugin.py --check`, `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py` and `python scripts/check_publishable.py --new-since origin/main`. When a server's `src/` changed, rebuild its bundle first (`npm run build && npm run bundle` in that server's folder). Do not run the release steps and do not bump any version. When every red test already passes on `main`: comment, add `wontfix`, close, delete the claim comment, report and end.
9. **Land.** Push the branch and open a pull request whose description names the issue. When `main` has moved, merge `origin/main` into the branch. On a conflict only in built files (anything under `plugins/` or a `dist/` folder), take `main`'s copy, rebuild as in step 8 and commit; never merge them by hand. On a conflict in any other file that cannot be resolved keeping both sides' intent, ask Brahm in the thread. When Brahm agreed to run a person-only check, ask him for it now and wait for his result before merging. Merge when CI passes on the current head and review comments are handled, one pull request at a time. Check: `origin/main` holds the merge.
10. **Close.** Comment on the issue: the merge commit, each check run and its result, each `### After landing` check left to CI, any person-only check with Brahm's result, any file outside the footprint that was edited, and the line "Merged, not yet released: the next release ships it." Close the issue. Delete the claim comment. Tell Brahm in the thread, and report the end to the project chat.

Step 7, "Mark local", and **Hand back** work as written, over the session's route, and each ends with a report to the project chat. A hand-back whose reason is on the closed list never happens in an attended run: the worker's step 7 asks Brahm instead.

## GitHub calls

`gh issue` and `gh pr` are refused in the cloud. Use REST with `curl` through the sandbox proxy, as `docs/agents/issue-tracker.md` ("Cloud sandbox route") describes: `https://api.github.com/repos/Mharbulous/probanda-dev/...`. The proxy carries the credential, so never look up, echo or pass a token. Every write needs `-H Content-Type:application/json`. Take "now" from `date -u`.

## Suggestion Box calls

Read only, with `curl` (Node's `fetch` ignores the sandbox proxy): `curl -sS -X POST -H Content-Type:application/json https://nbzkuhgiqscjkypedqff.supabase.co/functions/v1/suggestion-list -d '{}'`, then keep the row whose `suggestion_id` is the one wanted. The cloud environment's network secret adds the key, so send none and never look for one. That row is the suggestion's **cloud record**, with its per-item statuses in `item_list`. Save each record as JSON to its own file under `/tmp`, outside the checkout. A suggestion with no row is withdrawn or unknown: build none of its items. A row whose `status` is `withdrawn` is a tombstone: its sender withdrew it, so when it is the suggestion the issue's own `Suggestion <id>` line names, take the **Withdrawn stop** (step 6).

## 1. Preflight

- `git remote get-url origin` names `Mharbulous/probanda-dev`. Otherwise stop.
- `git config core.filemode false`. The build sets file modes that differ on Linux, and those changes must never be committed.
- `git fetch origin`, then `git checkout -B main origin/main`. Check: `git status` is clean.
- Take a slot of the implementer lock (**Implementer lock**, Take). If every slot is held, stop and report `Implementer lock held`: the holders work the queue, including any issue this run was started for.

## 2. Pick

Refresh your slot of the implementer lock (**Implementer lock**, Refresh). Save every page of `GET /issues?labels=ready-for-agent&state=open&per_page=100` (both lanes) to one file under `/tmp`, and run `python scripts/choose_issue.py open --issues <file>`. For each issue it lists, save every page of its comments (the claim-comment read under **Claim** in `docs/agents/issue-tracker.md`) to a file. Then run `python scripts/choose_issue.py pick --lane cloud --issues <file> --comments <n>=<comments file> [...] [--handled <n> ...]`, naming each issue this run already handled. With an issue number in the arguments that this run has not handled yet, take that issue only when `pick` prints it or lists it in `skipped` with `why` other than `claimed`, `blocked` or `overlaps …`; otherwise take what `pick` prints. Its rule, shared with the local lane: it drops pull requests, issues labelled `local`, issues with a live claim, issues with an open blocker, and issues whose `### Files` overlap the `### Files` of an issue claimed in either lane (a brief with no `### Files` overlaps everything), and takes the first left in lane order: issues with no lane label (maintainer lane) first, then `lane:user`, then `lane:ai`, and the lowest issue number within a lane. Exit 2: stop and report its message. Keep the `files` it prints: they are this issue's footprint.

Go to step 8 when it prints `"issue": null`.

## 3. Claim

Claim the issue by `docs/agents/issue-tracker.md` **Claim** steps 1 to 4, over the cloud route. Record the claim id. A refused or `blocked` claim: go back to step 2.

## 4. Cloud gate

Read the issue's Plan, Scope and Done when in full, from its latest `## Agent Brief` comment when it has one, else from its body. An issue with neither, or one labelled `ready-for-human`, `needs-info` or `needs-triage`, is unsuitable in an unattended run ("a decision or check by a person"). The issue is unsuitable for the cloud when any plan step or Done-when check needs one of these:

- a test suite that runs only on Windows (`.github/workflows/data-mcp-tests.yml`, `.github/workflows/skills-python-tests.yml` as a whole), or behaviour that depends on Windows paths (`path.win32`, `LOCALAPPDATA`, drive letters);
- a browser;
- the practitioner's data, matter folders or installed plugin copies;
- a secret the sandbox lacks (`POOL_SECRET_KEY`, DPAPI stores, any credential);
- a minor version under the version rule in `CLAUDE.md` with no **Minor go-ahead** (below), a 1.0 version, or a schema migration;
- a change to `COMMANDMENTS.md`;
- a decision or check by a person.

A single narrow test file named in Done when (for example one `pytest` file) is not a Windows-only suite: try it. Any Done-when check this run cannot perform itself, such as a manual or live-session check, is "a decision or check by a person": an issue is never closed with a Done-when check not run.

**Minor go-ahead.** A comment on the issue that opens with `> *Decisions recorded by /hitl-triage.*` or `> *Decisions recorded by /implement-queue.*` and whose `### Decisions` list records Brahm's go-ahead for a minor version of the plugins it covers. It passes the minor gate here and the Version rule section of `.claude/release.md`, for those plugins only. The rollout that the After push section of `.claude/release.md` gives Brahm goes in the step 6 comment. Without one, the minor gate stands.

When the issue is unsuitable only because of the cloud (Windows, a browser, the practitioner's data, a secret), mark it (step 7, "Mark local"). When any other item fails, the local lane would refuse it too, so **Hand back** instead. Then go back to step 2.

## 5. Implement

A **suggestion issue** is one labelled `suggestion` whose work order has a `Suggestion <id>` line. For one, start with **Select**; for any other issue, start with the red tests.

- **Select** (a suggestion issue only). Save the issue (`GET /issues/<n>`) and every page of `GET /issues/<n>/comments?per_page=100` to files under `/tmp`. Read the cloud record (**Suggestion Box calls**) of the suggestion its work order names and of each suggestion named in an `### Also covers` comment, each to its own file. Run `python scripts/select_approved_items.py --issue <issue file> --comments <page 1> [--comments <page 2> ...] --record <record> [--record <record> ...] > /tmp/selection.json`. Its rule: an item is built only when its status in the cloud record is `approved`, the latest brief's `### Decisions` list approves it, and the brief has its `### Item <n>` section; every other item is listed under `not_built` with why, and is never built, even when one of the two approves it. Exit 2, or an empty `build` list: step 7, "Mark local", quoting the script's output or each `not_built` line ("a decision or check by a person"). Otherwise keep the `not_built` lines for the step 6 comment. Each entry of `build` is a **unit**: one item, with the items merged with it.
- The red tests, when the work order has a `### Red tests` section with at least one test, or, for a suggestion issue, the red test of each unit's `### Item <n>` section (never one of an item not in `build`). Write each test at its path, and run it in the `/tmp/base` worktree. Each must fail on the assertion the brief quotes. If every one now passes, the problem was fixed on `main` after triage: comment naming the passing tests, add the `wontfix` label, close the issue, delete your claim comment, and go back to step 2. If only some pass, drop the Plan parts (for a suggestion issue, the units) they cover and say so in the step 6 comment. Keep each dropped unit as `<id>:<n>` for step 6.
- **Build a suggestion issue with `fix-maker`.** For each unit not dropped, in item order, dispatch one Agent with model `opus`, effort `medium`, and the Read, Glob, Grep, Edit, Write and Bash tools. Its prompt is the body of `source/developer/agents/fix-maker.md` (below its frontmatter), followed by: the issue number and suggestion id; the unit as JSON from `/tmp/selection.json`; the unit's `### Item <n>` section verbatim from the brief; the brief's Scope and the Done-when lines for that item; the paths of `/tmp/selection.json` and of each record; and the line "Work on `main` in this checkout and commit there by pathspec. Never push, stash, rebase, reset, clean, or check out another branch." Wait for it to return before dispatching the next, so each item's commit lands before the next item starts. A return of `already green` drops that unit. A return of `stopped`, or one with no commit: discard this issue's unpushed commits (`git reset --hard origin/main`, which touches only this run's local commits) and step 7, "Mark local", quoting its reason. Never build an item yourself, and never pass fix-maker an item outside its unit.
- For any other issue: follow the Plan inside the Scope. Change nothing outside the Scope.
- **Footprint.** Edit only files the brief's `### Files` covers, plus built files (anything under `plugins/` or a `dist/` folder, and `source/<plugin>/plugin.json`). When the Plan needs another file, read the latest brief of each issue with a live claim (step 2's files): when a claimed issue's `### Files` covers that file, another run may be editing it, so discard and **Hand back** with the reason `files`, naming the file and the issue. Otherwise go on, and name the file in the step 6 comment. The red tests stay, committed with the change, and every one must pass when you finish. A sha256 page pin that fails only because the Plan deliberately changed that page is in scope to re-take from a fresh build. Take only the hash, never the page.
- Install only what the checks need: `npm ci` in `source/lawyer/mcp` for a Node build or test, `pip install` of `pytest` and the packages a named Python test imports.
- The sandbox's SQLite (3.45) is too old for the drafting-data migrations (`near "||": syntax error`). Before any test that migrates a database, `pip install pysqlite3-binary`, write a `sitecustomize.py` holding `import sys, pysqlite3; sys.modules["sqlite3"] = pysqlite3` into a scratch folder outside the repo, and run pytest with `PYTHONPATH=<that folder>`.
- A Done-when check that runs a whole test folder or suite fails partly on Linux for reasons unrelated to the issue, because those suites run on Windows in CI. Run it on the base too (in the `/tmp/base` worktree), and count only failures that the base does not have. Give each test command a timeout of 10 minutes.
- Run every Done-when check, and none under `### After landing`, which only CI can run. Then run `python scripts/build_plugin.py --check`, `python scripts/check_plugin.py`, `python scripts/check_layering.py`, `python scripts/check_file_ops.py` and `python scripts/check_publishable.py --new-since origin/main`. A check that fails and cannot be fixed inside the Scope: step 7, "Mark local", quoting its output.
- For any other issue, commit the source change by pathspec. A suggestion issue's fix commits are fix-maker's, one per unit. Do not push yet.
- Release by the What changed to Commit sections of `.claude/release.md`, bumping each plugin's version file as its Layout section names it and committing by pathspec with the subject `<Plugin> <version>[, <Plugin> <version>]: <what changed>`, but do not push: step 6 pushes. A plugin it classes as minor with no **Minor go-ahead** for it: discard this issue's unpushed commits (`git reset --hard origin/main`) and **Hand back** with the reason `authorization`, naming the minor change.

## 6. Land

- **Withdrawn check**, before every push and before the fix-commit check: `GET /issues/<n>` afresh. When its labels include `withdrawn`, or it is closed, its sender withdrew the suggestion while this run held the claim, and intake closes it (`.claude/commands/intake-suggestions.md` step 3). Take the **Withdrawn stop**: discard this issue's unpushed commits and changes (`git reset --hard origin/main`, which touches only this run's local commits, then step 7's discard of uncommitted changes), release the claim by `docs/agents/issue-tracker.md` **Release** with the reason `withdrawn`, add no label and post nothing else, and go back to step 2. Never push a withdrawn issue's commits, and never mark it `local`.
- **Fix-commit check** (a suggestion issue only), before every push: `python scripts/check_fix_commit.py --selection /tmp/selection.json --suggestion <record> [--suggestion <record> ...] --range origin/main..HEAD [--dropped <id>:<n> ...]`. It passes only when each unit built is named by exactly one commit as `Suggestion <id> item <n>`, no commit names an item outside `build`, and no commit message or added line holds a sentence of the submitted text. A failure: discard this issue's unpushed commits as above and step 7, "Mark local", quoting its output. Never amend or rewrite a commit to pass it.
- Push: `git pull --ff-only`, then `git push origin HEAD:main`. If `main` moved on, merge `origin/main` (`git merge --no-edit origin/main`), re-run the step 5 checks, the withdrawn check and the fix-commit check, then push. Another run may have landed meanwhile, so expect `main` to move.
  - **Built files are rebuilt, never merged by hand.** When the merge conflicts only in built files (anything under `plugins/` or a `dist/` folder, and `source/<plugin>/plugin.json`), take `origin/main`'s side of each (`git checkout --theirs -- <path>`; in a merge of `origin/main`, theirs is main), then rebuild: `npm run build && npm run bundle` in each `source/*/mcp*` folder whose `src/` this issue changed, and redo the release (the What changed to Commit sections of `.claude/release.md`), which bumps from main's versions. `git add` the paths, conclude the merge with `git commit --no-edit`, re-run the checks as above, then push. When the push is refused because `main` moved again, repeat this, at most three times; then **Hand back** with the reason `merge-conflict`.
  - A conflict in any other file means two runs changed one source file, which the footprint check should prevent: one you cannot resolve keeping both sides' intent: `git merge --abort`, discard the local commits as above, and step 7, "Mark local".
- Check: `git rev-parse HEAD` equals `git rev-parse origin/main` after a fresh `git fetch`.
- Comment on the issue: the commit SHA (for a suggestion issue, each fix commit's SHA with its `Suggestion <id> item <n>`), each check run and its result, each `### After landing` check left to CI, any Plan part or unit dropped because its red test already passed, and each `not_built` item with why. Run the verbatim guard (`python scripts/check_verbatim.py --suggestion <record> ... <comment file>`) over the comment first.
- Close it: `PATCH /issues/<n>` with `{"state":"closed"}`.
- Delete your claim comment (`docs/agents/issue-tracker.md` **Release**, delete only).
- Go back to step 2.

## 7. Mark local

- Discard every uncommitted change (`git checkout -- .` and `git clean -fd` on paths this issue touched). Nothing that failed is ever pushed.
- Create the label once if `GET /labels/local` returns 404: `POST /labels` with `{"name":"local","color":"B60205","description":"Work that needs Brahm's machine, data or credentials"}`.
- `POST /issues/<n>/labels` with `{"labels":["local"]}`, then `DELETE /issues/<n>/labels/cloud` (a 404 there is fine).
- Comment one line naming which gate item or check failed, with the failing output quoted when there is one.
- Release the claim by `docs/agents/issue-tracker.md` **Release**.

## Hand back

For an issue a person or a new brief must look at, in either lane.

- Discard as step 7 says, and any unpushed commits as the step naming this says.
- Save every page of the issue's comments and `GET /issues/<n>` to files, and run `python scripts/choose_issue.py handback --reason <reason> --comments <comments file> --issue <issue file>`. The reason is a key from **What needs a person** in `docs/agents/issue-tracker.md` when the failure is one of those. Otherwise it is a short word for the failure, such as `suite`, `hook-refused`, `check-failed`, `merge-conflict`, `node-modules`, `secret` or `browser`. A check refused by `no-regression-suite.py` is `hook-refused`, not `person-only-check`.
- Apply what it prints: `POST /issues/<n>/labels` with its `add`, and `DELETE /issues/<n>/labels/<label>` for each of its `remove`. Leave the location label.
- Comment one line that starts with its `comment_prefix` and names the gate item or check that failed, with its output quoted, then release the claim by **Release**.
- When it printed `needs-triage` in `add`, run `/triage-issue <n>` now and then go on with the step that named this. Its new labels fire the right lane's trigger, so the issue is back in a queue without waiting for the nightly sweep. `handback` routes a second hand-back of an issue to `ready-for-human`, so this cannot loop.

## 8. Release and report

**One issue per session, when the run can start the next.** After landing, closing, marking or handing back one issue, release your slot (**Implementer lock**, Release) and run step 2's read and `pick` once more, with `--handled` for this run's issues. When it prints an issue and this session has the `fire_trigger` tool (the Claude Code Remote connector), start the next runs instead of carrying on: count the free slots with `python scripts/choose_issue.py lock --lane cloud --comments <#189 comments file>` (`slots` minus the number of `holders`), and fire the scheduled task "Implement suggestion issues" (`trig_012StPmMPbSYJr7HLYoqEJN5`) once for each free slot, and no more times than the issues `pick` left unskipped or skipped only as `overlaps …` with this run's own issue (each new run picks for itself, so an extra start only finds the slots or the files taken and stops). Then stop: each new run starts with a fresh context. Without `fire_trigger`, take a slot again and go back to step 2 in this session, as before. If every slot is now held, other runs have the queue: stop. Never fire for an issue this run handled, so an issue that keeps failing cannot loop.

End with a short report: each issue implemented with its SHA, each issue relabelled `local` with its reason, each issue handed back with its reason and label, and each issue skipped as claimed or blocked.
