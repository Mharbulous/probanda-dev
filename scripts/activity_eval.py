#!/usr/bin/env python3
"""Accuracy test for billing:activity-classifier on past SyncoPaid screenshots.

Maintainer-only, run on the PC that records SyncoPaid. Everything it writes is client
information and stays under ACTIVITY_EVAL_ROOT, outside the repo:
  captures/<date>.json          SyncoPaid's capture list for that local date
  runs/<run>/stretches.json     the sampled stretches and their briefs
  runs/<run>/syncopaid-screens  decrypted screenshots, the only images the agent may open
  runs/<run>/label.html         the page the practitioner labels on
  runs/<run>/labels.json        the practitioner's labels, one per stretch
  runs/<run>/replies/<n>.txt    the agent's reply for stretch n

Environment: ACTIVITY_EVAL_ROOT (folder above), SYNCOPAID_DIAGNOSTICS (path of SyncoPaid.Diagnostics.exe).

Commands:
  fetch DATE [DATE ...]            cache each date's captures
  survey DATE [DATE ...]           print capture counts by program
  sample RUN --dates D.. --n 10 --seed S   pick stretches on dates no other run used, decrypt, write page
  briefs RUN                       print each stretch's brief, separated by lines of ====
  labels RUN CODE                  save the code the label page produced
  score RUN [RUN ...]              compare replies with labels, per class
"""
from __future__ import annotations

import argparse
import html
import json
import os
import random
import re
import subprocess
import sys
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

CLASSES = ("client", "coding", "billing", "other")
SCORED = ("client", "coding", "billing")
PER_STRETCH = 3
GAP = timedelta(minutes=5)
WINDOW = timedelta(minutes=10)
# Programs in which the three kinds of work look alike. Other programs are not sampled.
AMBIGUOUS = {"claude", "windowsterminal", "code", "powershell", "pwsh", "cmd", "wezterm-gui", "cursor"}


def root() -> Path:
    value = os.environ.get("ACTIVITY_EVAL_ROOT")
    if not value:
        sys.exit("Set ACTIVITY_EVAL_ROOT to a folder outside the repo.")
    return Path(value)


def diagnostics(*args: str) -> str:
    exe = os.environ.get("SYNCOPAID_DIAGNOSTICS")
    if not exe:
        sys.exit("Set SYNCOPAID_DIAGNOSTICS to the path of SyncoPaid.Diagnostics.exe.")
    done = subprocess.run([exe, *args], capture_output=True, text=True, encoding="utf-8")
    if done.returncode != 0:
        raise RuntimeError(f"SyncoPaid.Diagnostics {' '.join(args[:2])} failed: {done.stderr.strip()[:300]}")
    return done.stdout


def fetch(day: str) -> list[dict]:
    path = root() / "captures" / f"{day}.json"
    if not path.exists():
        start = date.fromisoformat(day)
        out = diagnostics("evidence", "query", "--from", f"{start}T00:00:00", "--to", f"{start + timedelta(days=1)}T00:00:00")
        body = json.loads(out)
        if body.get("truncated"):
            raise RuntimeError(f"{day}: SyncoPaid truncated the capture list")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(body["captures"]), encoding="utf-8")
    return json.loads(path.read_text(encoding="utf-8"))


def program(capture: dict) -> str:
    return (capture.get("processName") or "").lower()


def instant(capture: dict) -> datetime:
    return datetime.fromisoformat(capture["capturedAtUtc"][:19])  # UTC, to the second


def stretches(captures: list[dict]) -> list[list[int]]:
    """Runs of captures in one ambiguous program, under GAP apart, with PER_STRETCH distinct screenshots."""
    runs, current = [], []
    for i, cap in enumerate(captures):
        if current:
            prev = captures[current[-1]]
            if program(cap) != program(prev) or instant(cap) - instant(prev) > GAP:
                runs.append(current)
                current = []
        if program(cap) in AMBIGUOUS:
            current.append(i)
    runs.append(current)
    windows = []
    for r in runs:  # a run can last hours and hold several kinds of work, so one label covers WINDOW at most
        while r:
            cut = [i for i in r if instant(captures[i]) - instant(captures[r[0]]) < WINDOW]
            windows.append(cut)
            r = r[len(cut):]
    return [w for w in windows if len(recorded(captures, w)) >= PER_STRETCH]


def recorded(captures: list[dict], run: list[int]) -> list[int]:
    seen, keep = set(), []
    for i in run:
        shot = (captures[i].get("screenshot") or {}).get("id")
        if captures[i].get("screenshotState") == "Recorded" and shot and shot not in seen:
            seen.add(shot)
            keep.append(i)
    return keep


def spread(items: list[int], k: int) -> list[int]:
    return [items[round(j * (len(items) - 1) / (k - 1))] for j in range(k)]


def line(cap: dict, png: str | None = None) -> str:
    local = cap.get("capturedAtLocal", "")[11:19]
    parts = [cap["id"]] + ([png] if png else []) + [local, cap.get("processName") or "", cap.get("windowTitle") or ""]
    return " | ".join(parts)


def used_dates() -> set[str]:
    used = set()
    for path in (root() / "runs").glob("*/stretches.json"):
        used |= {s["date"] for s in json.loads(path.read_text(encoding="utf-8"))}
    return used


def sample(run: str, dates: list[str], n: int, seed: int) -> None:
    run_dir = root() / "runs" / run
    if run_dir.exists():
        sys.exit(f"{run_dir} exists already.")
    taken = used_dates()
    pool = []
    for day in dates:
        if day in taken:
            continue
        caps = fetch(day)
        pool += [(day, caps, r) for r in stretches(caps)]
    if len(pool) < n:
        sys.exit(f"Only {len(pool)} stretches on unused dates.")
    picked = random.Random(seed).sample(pool, n)
    picked.sort(key=lambda p: p[1][p[2][0]]["capturedAtUtc"])
    screens = run_dir / "syncopaid-screens"
    screens.mkdir(parents=True)
    out = []
    for number, (day, caps, run_idx) in enumerate(picked, 1):
        chosen = spread(recorded(caps, run_idx), PER_STRETCH)
        rows = []
        for i in chosen:
            png = screens / f"{caps[i]['id']}.png"
            diagnostics("evidence", "show", "--screenshot", caps[i]["screenshot"]["id"], "--out", str(png))
            rows.append(line(caps[i], str(png)))
        before = [line(caps[i]) for i in range(max(0, run_idx[0] - 2), run_idx[0])]
        after = [line(caps[i]) for i in range(run_idx[-1] + 1, min(len(caps), run_idx[-1] + 3))]
        brief = "\n".join(rows + ["", "NEIGHBOURS", *before, *after])
        out.append({"n": number, "date": day, "captures": [caps[i]["id"] for i in chosen],
                    "pngs": [f"{caps[i]['id']}.png" for i in chosen],
                    "times": [caps[i].get("capturedAtLocal", "")[11:16] for i in chosen], "brief": brief})
    (run_dir / "stretches.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
    (run_dir / "label.html").write_text(page(run, out), encoding="utf-8")
    print(f"{run}: {n} stretches from {len({s['date'] for s in out})} dates; page {run_dir / 'label.html'}")


def page(run: str, items: list[dict]) -> str:
    cards = []
    for s in items:
        shots = "".join(f'<figure><a href="syncopaid-screens/{p}" target="_blank"><img src="syncopaid-screens/{p}"></a>'
                        f"<figcaption>{t}</figcaption></figure>" for p, t in zip(s["pngs"], s["times"]))
        choices = "".join(f'<label><input type="radio" name="s{s["n"]}" value="{c[0] if c != "coding" else "k"}"> {c}</label>'
                          for c in CLASSES)
        cards.append(f'<section><h2>{s["n"]}. {s["date"]}</h2><div class="shots">{shots}</div><div>{choices}</div></section>')
    return f"""<!doctype html><meta charset="utf-8"><title>Label {html.escape(run)}</title>
<style>body{{font:15px system-ui;margin:16px;background:#fff;color:#111}}section{{border-top:1px solid #ccc;padding:8px 0}}
.shots{{display:flex;gap:8px;flex-wrap:wrap}}img{{width:440px;border:1px solid #999}}label{{margin-right:18px}}
#code{{font:18px monospace}}</style>
<p>For each stretch, pick what was being worked on. Click an image to open it full size.
client = a client's matter. coding = building or fixing software, any software. billing = time review, invoices, accounts. other = none of these.</p>
{''.join(cards)}
<p><button onclick="make()">Make code</button> <span id="code"></span></p>
<script>function make(){{let c=[];for(let i=1;i<={len(items)};i++){{let r=document.querySelector('input[name=s'+i+']:checked');c.push(i+(r?r.value:'?'))}}
let t='{run} '+c.join(' ');document.getElementById('code').textContent=t;navigator.clipboard&&navigator.clipboard.writeText(t)}}</script>"""


LETTER = {"c": "client", "k": "coding", "b": "billing", "o": "other"}


def save_labels(run: str, code: str) -> None:
    items = json.loads((root() / "runs" / run / "stretches.json").read_text(encoding="utf-8"))
    found = dict(re.findall(r"(\d+)([ckbo])", code))
    missing = [s["n"] for s in items if str(s["n"]) not in found]
    if missing:
        sys.exit(f"No label for stretch {missing}.")
    labels = {str(s["n"]): LETTER[found[str(s["n"])]] for s in items}
    (root() / "runs" / run / "labels.json").write_text(json.dumps(labels, indent=1), encoding="utf-8")
    print(f"{run}: {Counter(labels.values())}")


def parse_reply(text: str) -> dict[str, tuple[str, bool]]:
    out = {}
    for block in re.split(r"(?m)^CAPTURE ", text)[1:]:
        cap = block.split()[0]
        cls = re.search(r"(?m)^CLASS:\s*(\w+)", block)
        sure = re.search(r"(?m)^SURE:\s*(\w+)", block)
        out[cap] = (cls.group(1).lower() if cls else "missing", bool(sure and sure.group(1).lower() == "yes"))
    return out


def score(runs: list[str]) -> None:
    pairs, misses = [], []
    for run in runs:
        run_dir = root() / "runs" / run
        items = json.loads((run_dir / "stretches.json").read_text(encoding="utf-8"))
        labels = json.loads((run_dir / "labels.json").read_text(encoding="utf-8"))
        for s in items:
            truth = labels[str(s["n"])]
            reply = parse_reply((run_dir / "replies" / f"{s['n']}.txt").read_text(encoding="utf-8"))
            for cap in s["captures"]:
                guess, sure = reply.get(cap, ("missing", False))
                pairs.append((truth, guess, sure))
                if guess != truth:
                    misses.append(f"{run} #{s['n']} {cap[:8]}: truth {truth}, agent {guess}{'' if sure else ' (unsure)'}")
    print(f"{len(pairs)} captures in {len(runs)} run(s)")
    for cls in SCORED:
        true_n = sum(t == cls for t, _, _ in pairs)
        said = sum(g == cls for _, g, _ in pairs)
        hit = sum(t == g == cls for t, g, _ in pairs)
        fp = (said - hit) / said if said else 0.0
        fn = (true_n - hit) / true_n if true_n else 0.0
        print(f"{cls:8} truth {true_n:3}  said {said:3}  wrong-label {fp:6.1%}  missed {fn:6.1%}")
    unsure = sum(not s for _, _, s in pairs)
    print(f"unsure {unsure}; unsure and wrong {sum((not s) and t != g for t, g, s in pairs)}")
    print("\n".join(misses) or "no misses")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("fetch", "survey"):
        sub.add_parser(name).add_argument("dates", nargs="+")
    s = sub.add_parser("sample")
    s.add_argument("run")
    s.add_argument("--dates", nargs="+", required=True)
    s.add_argument("--n", type=int, default=10)
    s.add_argument("--seed", type=int, required=True)
    sub.add_parser("briefs").add_argument("run")
    lab = sub.add_parser("labels")
    lab.add_argument("run")
    lab.add_argument("code")
    sub.add_parser("score").add_argument("runs", nargs="+")
    a = p.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # window titles hold characters the Windows console code page lacks
    if a.cmd == "fetch":
        for day in a.dates:
            print(day, len(fetch(day)))
    elif a.cmd == "survey":
        counts = Counter(program(c) for day in a.dates for c in fetch(day))
        for name, count in counts.most_common(25):
            print(f"{count:6} {name}{'  *' if name in AMBIGUOUS else ''}")
    elif a.cmd == "sample":
        sample(a.run, a.dates, a.n, a.seed)
    elif a.cmd == "briefs":
        items = json.loads((root() / "runs" / a.run / "stretches.json").read_text(encoding="utf-8"))
        print("\n====\n".join(f"STRETCH {s['n']}\n{s['brief']}" for s in items))
    elif a.cmd == "labels":
        save_labels(a.run, a.code)
    else:
        score(a.runs)


if __name__ == "__main__":
    main()
