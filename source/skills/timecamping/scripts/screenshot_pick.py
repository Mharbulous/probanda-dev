#!/usr/bin/env python3
"""Pick which screen captures of a day to decrypt and read: the first, middle and last of each block.

    screenshot_pick.py pick --captures F [--entries E] [--per-dispatch N]

--captures is the day's SyncoPaid captures in time order: the `evidence query` response, or its
`captures` array. Each capture needs `id` and `capturedAtUtc`. It may carry `screenshot.id` (or the
older flat `screenshotId`), `markReason` and `matterSignal` {`state`, `resolvedMatterDisplay`}.
--entries is a JSON array of the day's TimeCamp entry spans, each {"start", "end"} as UTC timestamps
(an `id` is kept if given): the `tte` rows of the saved day.

A block is one entry span, or one run of captures whose matterSignal is SingleMatter for the same
matter, the run joining captures of that matter less than 5 minutes apart. Blocks that overlap merge.
For each block it picks the first, middle and last capture inside it, skipping one whose screenshot is
the previous kept capture's (same screenshot id, or `markReason` same-screenshot right after it).
A capture in no block is not picked. It prints one JSON line:
{"blocks": [{"start", "end", "from": [..], "picked": [{"id", "why"}]}], "picked": [..], "dispatches": [[ids]]}
with blocks and picks in time order and the ids grouped N to a screenshot-reader dispatch (default 5).
A bad input stops with a message on stderr and exit 2.
"""
import argparse
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

PER_DISPATCH = 5
RUN_GAP = timedelta(minutes=5)


def stop(message):
    sys.stderr.write(f"screenshot_pick: {message}\n")
    sys.exit(2)


def instant(value, where):
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        stop(f"{where}: {value!r} is not a timestamp")


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as err:
        stop(f"{path}: {err}")


def load_captures(path):
    data = read_json(path)
    captures = data.get("captures") if isinstance(data, dict) else data
    if not isinstance(captures, list) or any(not isinstance(c, dict) or not c.get("id") for c in captures):
        stop(f"{path}: expected a JSON array of captures, each with an id")
    return captures


def load_entries(path):
    entries = read_json(path)
    if not isinstance(entries, list) or any(not isinstance(e, dict) for e in entries):
        stop(f"{path}: expected a JSON array of entries, each with start and end")
    return [(instant(e.get("start"), f"entry {i} start"), instant(e.get("end"), f"entry {i} end"),
             "entry" + (f":{e['id']}" if e.get("id") is not None else "")) for i, e in enumerate(entries)]


def screenshot_id(capture):
    shot = capture.get("screenshot")
    if isinstance(shot, dict) and shot.get("id"):
        return shot["id"]
    return capture.get("screenshotId") or None


def single_matter(capture):
    signal = capture.get("matterSignal")
    if isinstance(signal, dict) and signal.get("state") == "SingleMatter" and signal.get("resolvedMatterDisplay"):
        return signal["resolvedMatterDisplay"]
    return None


def matter_runs(captures):
    """(start, end, label) for each run of one matter's single-matter captures."""
    runs = {}
    for c in captures:
        matter = single_matter(c)
        if matter is None:
            continue
        spans = runs.setdefault(matter, [])
        if spans and c["_at"] - spans[-1][1] < RUN_GAP:
            spans[-1][1] = c["_at"]
        else:
            spans.append([c["_at"], c["_at"]])
    return [(start, end, f"matter:{matter}") for matter, spans in runs.items() for start, end in spans]


def merge(spans):
    blocks = []
    for start, end, label in sorted(spans, key=lambda s: (s[0], s[1])):
        if blocks and start <= blocks[-1]["end"]:
            blocks[-1]["end"] = max(blocks[-1]["end"], end)
            blocks[-1]["from"].append(label)
        else:
            blocks.append({"start": start, "end": end, "from": [label]})
    return blocks


def same_screen(kept, candidate, captures):
    shot = screenshot_id(candidate)
    if shot is not None and shot == screenshot_id(kept):
        return True
    return candidate.get("markReason") == "same-screenshot" and captures.index(candidate) == captures.index(kept) + 1


def pick_block(inside, captures):
    if not inside:
        return []
    order = [(0, "first"), (len(inside) // 2, "middle"), (len(inside) - 1, "last")]
    reasons = {}
    for index, why in order:
        reasons.setdefault(index, []).append(why)
    kept = []
    for index in sorted(reasons):
        capture = inside[index]
        if kept and same_screen(kept[-1][0], capture, captures):
            continue
        kept.append((capture, reasons[index]))
    return [{"id": c["id"], "why": why} for c, why in kept]


def pick(captures, entries=(), per_dispatch=PER_DISPATCH):
    for c in captures:
        c.setdefault("_at", instant(c.get("capturedAtUtc"), f"capture {c['id']} capturedAtUtc"))
    captures = sorted(captures, key=lambda c: c["_at"])
    blocks = merge(list(entries) + matter_runs(captures))
    out = []
    for block in blocks:
        inside = [c for c in captures if block["start"] <= c["_at"] <= block["end"]]
        out.append({
            "start": block["start"].isoformat().replace("+00:00", "Z"),
            "end": block["end"].isoformat().replace("+00:00", "Z"),
            "from": block["from"],
            "picked": pick_block(inside, captures),
        })
    picked = [p for block in out for p in block["picked"]]
    ids = [p["id"] for p in picked]
    return {"blocks": out, "picked": picked,
            "dispatches": [ids[n:n + per_dispatch] for n in range(0, len(ids), per_dispatch)]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="stage", required=True)
    one = sub.add_parser("pick")
    one.add_argument("--captures", required=True)
    one.add_argument("--entries")
    one.add_argument("--per-dispatch", type=int, default=PER_DISPATCH)
    args = parser.parse_args(argv)
    if args.per_dispatch < 1:
        stop("--per-dispatch must be at least 1")
    entries = load_entries(args.entries) if args.entries else []
    print(json.dumps(pick(load_captures(args.captures), entries, args.per_dispatch)))


if __name__ == "__main__":
    main()
