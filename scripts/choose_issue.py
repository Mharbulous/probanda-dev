#!/usr/bin/env python3
"""
choose_issue: which issue an implementer lane takes next, and whether its lock is free.

  python scripts/choose_issue.py queue --lane cloud|local|attended --issues <file> [--issues <file> ...]
      [--handled <n> ...]
  python scripts/choose_issue.py pick --lane cloud|local|attended --issues <file> [--issues <file> ...]
      [--comments <n>=<file> ...] [--handled <n> ...] [--count <k>] [--holding <n>] [--now <ISO time>]
  python scripts/choose_issue.py lock --lane cloud|local --comments <file> [--comments <file> ...]
      [--own <comment id>] [--slots <n>] [--now <ISO time>]
  python scripts/choose_issue.py open --issues <file> [--issues <file> ...]
  python scripts/choose_issue.py untriaged --issues <file> [--issues <file> ...]
  python scripts/choose_issue.py handback --reason <reason> --comments <file> [--comments <file> ...]
      [--issue <file>]

handback prints the labels for an issue an implementer cannot finish. A reason on
the closed list (docs/agents/issue-tracker.md, What needs a person) or a suggestion
issue goes to `ready-for-human`. Any other reason goes to `needs-triage`, so triage
rewrites the brief, once: an issue that already holds a `Hand-back (` comment goes to
`ready-for-human`. `--issue` is the REST reply of `GET /issues/<n>`.

open lists every open issue (not a pull request) in the files: the issues whose comments
pick needs. Give pick the `ready-for-agent` issues of both lanes and the comments of each,
so a claim in either lane holds its files against the other.

untriaged is for the nightly sweep of /triage-issue, not the implementers: the open
issues with no state label, newest first, so an issue that stops a sweep holds back
only older ones. It leaves out pull requests and `withdrawn` and `wayfinder:*` issues.

Both implementers of .claude/commands/implement-queue.md work one implement
queue, each in its own lane: the cloud run takes only `cloud` issues, and the
local implementer (Brahm's daily scheduled task, in its own clone) takes only
`local` ones. They use the same per-issue claim comments, and each lane has its
own lock, so a run in one lane never blocks the other.

The attended lane is the cloud lane as a project works it: /implement-queue run in a
project chat or thread, where Brahm answers. It takes `ready-for-human` issues too,
after every `ready-for-agent` one, and has no lock (`lock --lane attended` exits 2):
its runs land by pull request and never bump a version. Give it the `ready-for-agent`
list and the `ready-for-human` list as two `--issues` files.

Files: `--issues` is GitHub's REST issue list (`GET /issues?labels=ready-for-agent&...`),
`--comments` a REST comment list (`GET /issues/<n>/comments`). Each file holds one
JSON array, or several back to back as `gh api --paginate` prints them.

The rule:
- An issue is in a lane's queue when it is open, is not a pull request, carries
  `ready-for-agent` and not `withdrawn` (its sender withdrew the suggestion, so
  intake closes it) or any `wayfinder:` label (its map's own session works it),
  and has not been handled by this run. The cloud lane takes
  an issue labelled `cloud` and not `local`; the local lane takes an issue
  labelled `local`, with or without `cloud`.
- The attended lane takes an issue that is open, is not a pull request, carries
  `ready-for-agent` or `ready-for-human` (its tier: `human` when it carries
  `ready-for-human`, else `agent`), carries `cloud` and not `local`, and carries none of
  `withdrawn`, `suggestion`, `needs-info`, `needs-triage` or a `wayfinder:` label.
  Its queue puts every `agent` issue before every `human` one, then the order below.
- Queue order: the maintainer lane (no `lane:user` or `lane:ai` label) first,
  then `lane:user`, then `lane:ai`; lowest issue number (oldest) first within each.
- pick walks the queue in order and takes the first issue that is
  - not claimed: no comment starting `Claim stamp.` under 5 hours old;
  - not blocked: GitHub reports no open blocker (`issue_dependencies_summary.blocked_by`),
    and no `Blocked by:` line in its body names an issue that is in `--issues` and open;
  - clear of every claimed issue's files: the paths in the `### Files` section of its
    latest `## Agent Brief` comment overlap none of the paths of an issue with a live
    claim. A path ending in `/` is a folder and overlaps everything under it; `*` and
    `?` are globs. Built files (anything under `plugins/` or a `dist/` folder, and
    `source/<plugin>/plugin.json`) are never compared, because every run rebuilds them.
    An issue whose brief has no `### Files` section overlaps everything, so it is taken
    only while no other issue is claimed, and while it is claimed nothing else is.
  It needs the comments of every issue in the queue, because a claim on a later issue
  can hold files an earlier one needs; when any were not given, it stops (exit 2), so a
  claim is never assumed absent. Claims are read from every comment list given, so
  passing the other lane's issues too (`open`) holds their files as well. Each issue passed over is listed in `skipped` with why.
- A live claim on an issue whose tier in `--issues` is `human` is deciding: that issue is
  skipped as claimed, but its files are held against no other issue, in any lane. A
  `human` candidate is taken without the file check, with `"files": null`.
- `--count <k>` takes up to k issues, each counted as claimed for the rest of the call,
  and lists them in `issues`; `issue` and `files` are the first choice's, as before.
- `--holding <n>` (attended lane only) is the build-start check of an issue this session
  has claimed: only n is considered, as tier `agent`, its own claim left out.
- The lock of each lane is a set of slots: the earliest live comments, by id, on lock
  issue #189 that start with that lane's stamp, `Claim stamp.` for the cloud lane,
  `Local lock stamp.` for the local lane, live for 90 minutes. The cloud lane has 3
  slots (CLOUD_SLOTS), so up to 3 cloud runs work at once on issues whose files do not
  overlap; the local lane has 1. A comment of one lane is never read as the other
  lane's lock. lock prints `free` (a slot is open), `mine` (`--own` is among the
  earliest slots) or `held` (every slot is taken by others), and the body to post.

Exit 0: decided (pick may choose none). Exit 2: the inputs could not be read or
are missing; nothing is chosen.
"""

import json
import re
import sys
from fnmatch import fnmatchcase as fnmatch
from datetime import datetime, timedelta, timezone
from pathlib import Path

CLAIM_PREFIX = "Claim stamp."
CLAIM_BODY = "Claim stamp. A session holds this ticket for 5 hours (docs/agents/issue-tracker.md, Claim)."
CLAIM_WINDOW = timedelta(hours=5)
LOCK_ISSUE = 189
LOCK_WINDOW = timedelta(minutes=90)
LANES = {
    "cloud": {"prefix": CLAIM_PREFIX, "body": CLAIM_BODY},
    "local": {"prefix": "Local lock stamp.",
              "body": "Local lock stamp. The local implementer holds the local lane of the implement queue "
                      "for 90 minutes (docs/agents/issue-tracker.md, Implementer lock)."},
}
LANE_SLOTS = {"cloud": 3, "local": 1}
CLOUD_SLOTS = LANE_SLOTS["cloud"]
LANE_RANK = {"lane:user": 1, "lane:ai": 2}
BRIEF_HEADING = "## Agent Brief"
BLOCKED_BY = re.compile(r"(?im)^blocked by:[ ]*(?P<refs>.*)$")
BUILT = re.compile(r"(^|/)dist/|^plugins/|^source/[^/]+/plugin\.json$")
ATTENDED = "attended"
ATTENDED_EXCLUDED = {"withdrawn", "suggestion", "needs-info", "needs-triage"}
STATE_LABELS = {"ready-for-agent", "ready-for-human", "needs-info", "wontfix"}
NEEDS_PERSON = {"suggestion", "authorization", "wrong-rule", "behaviour-unknown", "new-dependency",
                "costly-evidence", "person-only-check"}
HANDBACK_PREFIX = "Hand-back ("


class Unsettled(Exception):
    """The inputs are missing or unreadable."""


def load_arrays(path):
    """Every element of the JSON arrays in a file, which may hold several back to back."""
    text = Path(path).read_text(encoding="utf-8").strip()
    decoder, pos, out = json.JSONDecoder(), 0, []
    while pos < len(text):
        value, end = decoder.raw_decode(text, pos)
        if not isinstance(value, list):
            raise Unsettled(f"{path} does not hold a JSON array")
        out.extend(value)
        pos = end
        while pos < len(text) and text[pos].isspace():
            pos += 1
    return out


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def labels(issue):
    return {(lab.get("name") if isinstance(lab, dict) else str(lab)) for lab in issue.get("labels") or []}


def tier(issue):
    """`human` when a person may still be needed, `agent` when only an agent is, else None."""
    names = labels(issue)
    if "ready-for-human" in names:
        return "human"
    if "ready-for-agent" in names:
        return "agent"
    return None


def in_lane(issue, lane):
    names = labels(issue)
    if issue.get("pull_request") is not None or issue.get("state", "open") != "open":
        return False
    if lane == ATTENDED:
        return (tier(issue) is not None and "cloud" in names and "local" not in names
                and not names & ATTENDED_EXCLUDED and not any(n.startswith("wayfinder:") for n in names))
    if "ready-for-agent" not in names or "withdrawn" in names:
        return False
    if any(n.startswith("wayfinder:") for n in names):
        return False
    if lane == "cloud":
        return "cloud" in names and "local" not in names
    return "local" in names


def rank(issue):
    names = labels(issue)
    return min([LANE_RANK[n] for n in names if n in LANE_RANK] or [0])


def queue(issues, lane, handled=()):
    """The lane's queue, in the order it is worked."""
    seen, out = set(), []
    for issue in issues:
        n = int(issue["number"])
        if n in seen or n in handled or not in_lane(issue, lane):
            continue
        seen.add(n)
        out.append(issue)
    if lane == ATTENDED:
        key = lambda i: (0 if tier(i) == "agent" else 1, rank(i), int(i["number"]))
    else:
        key = lambda i: (rank(i), int(i["number"]))
    return [int(i["number"]) for i in sorted(out, key=key)]


def tiers(issues, numbers):
    """The tier of each queued issue, keyed by its number as text."""
    by_number = {int(i["number"]): i for i in issues}
    return {str(n): tier(by_number[n]) for n in numbers}


def untriaged(issues):
    """The open issues /triage-issue's sweep may take, newest first."""
    numbers = set()
    for issue in issues:
        names = labels(issue)
        if issue.get("pull_request") is not None or issue.get("state", "open") != "open":
            continue
        if names & STATE_LABELS or "withdrawn" in names or any(n.startswith("wayfinder:") for n in names):
            continue
        numbers.add(int(issue["number"]))
    return sorted(numbers, reverse=True)


def live(comments, prefix, window, now):
    """The live stamps starting with prefix, earliest id first."""
    out = [c for c in comments
           if (c.get("body") or "").startswith(prefix) and now - parse_time(c["created_at"]) < window]
    return sorted(out, key=lambda c: int(c["id"]))


def brief_files(comments):
    """The paths in the `### Files` section of the latest `## Agent Brief` comment, with
    built files left out; None when there is no brief or it has no such section."""
    briefs = [c for c in comments if BRIEF_HEADING in (c.get("body") or "")]
    if not briefs:
        return None
    body = max(briefs, key=lambda c: int(c["id"]))["body"]
    out, inside, fenced = [], False, False
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
            continue
        if fenced:
            continue
        if line.startswith("### ") or line.startswith("## "):
            if inside:
                break
            inside = line[4:].strip() == "Files"
            continue
        if inside:
            m = re.match(r"\s*[-*]\s+`?([^`\s]+)`?", line)
            if m:
                path = m.group(1).lstrip("./").replace("\\", "/")
                if not BUILT.search(path):
                    out.append(path)
    return out if inside or out else None


def paths_overlap(a, b):
    """Whether two repo paths can name the same file: equal, one a folder (`/` at the
    end) holding the other, or a glob matching the other."""
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/") and y.startswith(x):
            return True
        if any(ch in x for ch in "*?[") and (fnmatch(y, x) or (y.endswith("/") and fnmatch(y, x.rstrip("/") + "/*"))):
            return True
        if any(ch in x for ch in "*?[") and y.endswith("/") and x.startswith(y):
            return True
    return False


def files_overlap(mine, theirs):
    """None (no file list) overlaps everything."""
    if mine is None or theirs is None:
        return True
    return any(paths_overlap(a, b) for a in mine for b in theirs)


def blocked(issue, open_numbers):
    """The open blockers of an issue that the inputs show: GitHub's count, and each open
    issue its `Blocked by:` line names. True when GitHub counts any."""
    summary = issue.get("issue_dependencies_summary") or {}
    if int(summary.get("blocked_by") or 0) > 0:
        return True
    for m in BLOCKED_BY.finditer(issue.get("body") or ""):
        if any(int(n) in open_numbers for n in re.findall(r"#(\d+)", m.group("refs"))):
            return True
    return False


def pick(issues, lane, comments, handled=(), now=None, count=1, holding=None):
    now = now or datetime.now(timezone.utc)
    count = int(count)
    if count < 1:
        raise Unsettled("--count is 1 or more")
    if holding is not None and lane != ATTENDED:
        raise Unsettled("--holding is for the attended lane only")
    if holding is not None and count > 1:
        raise Unsettled("--holding takes one issue; give no --count above 1")
    order, skipped = queue(issues, lane, handled), []
    if holding is not None:
        if holding not in queue(issues, lane):
            raise Unsettled(f"#{holding} is not in the attended lane")
        candidates = [holding]
    else:
        candidates = order
    by_number = {int(i["number"]): i for i in issues}
    open_numbers = {n for n, i in by_number.items()
                    if i.get("state", "open") == "open" and i.get("pull_request") is None}
    missing = [n for n in order + candidates if n not in comments]
    if missing:
        raise Unsettled(f"the claim comments of #{missing[0]} were not given (--comments {missing[0]}=<file>); "
                        "pick needs every queued issue's comments")

    def tier_of(n):
        if n == holding or lane != ATTENDED:
            return "agent"
        return tier(by_number[n])

    claimed = {n for n in comments if n != holding and live(comments[n], CLAIM_PREFIX, CLAIM_WINDOW, now)}
    # A claim on an issue still deciding (tier human) holds no files.
    holds = {n: brief_files(comments[n]) for n in claimed
             if not (n in by_number and tier(by_number[n]) == "human")}
    chosen = []
    for n in candidates:
        if len(chosen) >= count:
            break
        if n in claimed:
            skipped.append({"issue": n, "why": "claimed"})
            continue
        if blocked(by_number[n], open_numbers):
            skipped.append({"issue": n, "why": "blocked"})
            continue
        kind = tier_of(n)
        if kind == "human":
            chosen.append({"issue": n, "tier": kind, "files": None})
            claimed.add(n)
            continue
        mine = brief_files(comments[n])
        clash = sorted(m for m, theirs in holds.items() if files_overlap(mine, theirs))
        if clash:
            why = "no file list" if mine is None else "overlaps " + ", ".join(f"#{m}" for m in clash)
            skipped.append({"issue": n, "why": why})
            continue
        chosen.append({"issue": n, "tier": kind, "files": mine})
        claimed.add(n)
        holds[n] = mine
    result = {"lane": lane, "issue": None, "queue": order, "skipped": skipped, "issues": chosen}
    if chosen:
        result.update(issue=chosen[0]["issue"], files=chosen[0]["files"], tier=chosen[0]["tier"])
    return result


def lock(comments, lane, own=None, now=None, slots=None):
    now = now or datetime.now(timezone.utc)
    spec = LANES[lane]
    slots = LANE_SLOTS[lane] if slots is None else max(1, int(slots))
    stamps = live(comments, spec["prefix"], LOCK_WINDOW, now)
    holders = [{"id": int(c["id"]), "created_at": c["created_at"]} for c in stamps[:slots]]
    if own is not None and any(h["id"] == int(own) for h in holders):
        state = "mine"
    elif len(holders) < slots:
        state = "free"
    else:
        state = "held"
    return {"lane": lane, "lock_issue": LOCK_ISSUE, "prefix": spec["prefix"],
            "window_minutes": int(LOCK_WINDOW.total_seconds() // 60), "body": spec["body"],
            "slots": slots, "state": state, "holder": holders[0] if holders else None, "holders": holders}


def handback(reason, comments, issue_labels=()):
    """The labels for an issue handed back, and how its comment must start."""
    earlier = sum((c.get("body") or "").startswith(HANDBACK_PREFIX) for c in comments)
    person = reason in NEEDS_PERSON or "suggestion" in issue_labels or earlier > 0
    return {"reason": reason, "earlier": earlier, "add": ["ready-for-human" if person else "needs-triage"],
            "remove": ["ready-for-agent"], "comment_prefix": f"{HANDBACK_PREFIX}{reason}):"}


def main(argv):
    try:
        if not argv or argv[0] not in ("queue", "pick", "lock", "open", "untriaged", "handback"):
            raise Unsettled("give queue, pick, lock, open, untriaged or handback first")
        command, lane, issues, comments, lock_comments, handled, own, now = argv[0], None, [], {}, [], set(), None, None
        slots, count, holding = None, 1, None
        reason, comments_given, issue_labels = None, False, set()
        i = 1
        while i < len(argv):
            flag = argv[i]
            if i + 1 >= len(argv):
                raise Unsettled(f"option {flag} needs a value")
            value = argv[i + 1]
            if flag == "--lane":
                if value == ATTENDED and command == "lock":
                    raise Unsettled("the attended lane has no lock")
                if value not in LANES and not (value == ATTENDED and command in ("queue", "pick")):
                    raise Unsettled("--lane is cloud or local, or attended for queue and pick")
                lane = value
            elif flag == "--issues" and command not in ("lock", "handback"):
                issues.extend(load_arrays(value))
            elif flag == "--comments" and command == "pick":
                m = re.fullmatch(r"#?(\d+)=(.+)", value)
                if not m:
                    raise Unsettled("pick takes --comments <issue number>=<file>")
                comments.setdefault(int(m.group(1)), []).extend(load_arrays(m.group(2)))
            elif flag == "--comments" and command in ("lock", "handback"):
                lock_comments.extend(load_arrays(value))
                comments_given = True
            elif flag == "--reason" and command == "handback":
                reason = value
            elif flag == "--issue" and command == "handback":
                issue_labels = labels(json.loads(Path(value).read_text(encoding="utf-8")))
            elif flag == "--handled" and command in ("queue", "pick"):
                handled.add(int(value.lstrip("#")))
            elif flag == "--count" and command == "pick":
                count = int(value)
            elif flag == "--holding" and command == "pick":
                holding = int(value.lstrip("#"))
            elif flag == "--own" and command == "lock":
                own = int(value)
            elif flag == "--slots" and command == "lock":
                slots = int(value)
            elif flag == "--now" and command in ("pick", "lock"):
                now = parse_time(value)
            else:
                raise Unsettled(f"unknown option {flag} for {command}")
            i += 2
        if lane is None and command not in ("open", "untriaged", "handback"):
            raise Unsettled("give --lane cloud or --lane local")
        if command == "handback" and (not reason or not comments_given):
            raise Unsettled("handback takes --reason and the issue's --comments")
        if command == "open":
            result = {"issues": sorted({int(i["number"]) for i in issues
                                        if i.get("pull_request") is None and i.get("state", "open") == "open"})}
        elif command == "untriaged":
            result = {"queue": untriaged(issues)}
        elif command == "handback":
            result = handback(reason, lock_comments, issue_labels)
        elif command == "queue":
            result = {"lane": lane, "queue": queue(issues, lane, handled)}
            if lane == ATTENDED:
                result["tiers"] = tiers(issues, result["queue"])
        elif command == "pick":
            result = pick(issues, lane, comments, handled, now, count, holding)
        else:
            result = lock(lock_comments, lane, own, now, slots)
    except (OSError, ValueError, KeyError, TypeError, Unsettled) as err:
        print(f"choose_issue: {err}; nothing is chosen", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
