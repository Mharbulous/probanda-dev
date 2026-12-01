#!/usr/bin/env python3
"""Write one date's Step 4 replace-by-source file for `time_pipeline__bulk_apply`.

This script NEVER opens the time-pipeline database. It reads files the caller
already produced, writes the date's write-operations file, and prints a summary.
The fetched rows and the stored rows never pass through the caller's context.

Inputs, for one local date:
  --timecamp F   the TimeCamp connector's `activities` out_file for the date (a
                 JSON array of rows), normalized here per reference/TimeCamp.md.
  --rows F       a file of ready-built `set` lines for `activity:{source}:...` or
                 `event:{source}:...` keys: the calls read's timeline_file, or the
                 lines the caller built for any other source. Each line's source
                 counts as fetched.
  --sources S    a source fetched for the date that may have no row in the files
                 above, so its stored rows on the date are still replaced.
  --store F      `time_pipeline__export` files of namespace `timeline`: for each
                 source fetched, its by-source index, its stored rows and its
                 `source:{source}:` metadata.

Output, per source in the order first named: `delete` lines for its stored rows
on the date, `set` lines for its fetched rows, a `set` line for each of its
by-source indexes, and a `merge` line for each by-date index it touches
(SKILL.md Step 4). A by-date merge drops every `{source}:` id and adds the
source's ids for that date after the replace: its stored rows kept there and its
fetched rows. That covers a neighbouring date a row reaches across midnight
without stripping that date's other rows of the source. Last come Step 5's
`set` lines for `source:{source}:ranges` (the stored ranges joined with the
date's local day, its bounds converted to UTC from the time zone) and
`source:{source}:fetched_at`.

Standard library only. Usage:
    python replace_by_source.py --date 2026-04-15 --timecamp tc.json \\
        --rows calls.jsonl mail.jsonl --sources gcal \\
        --store idx-tc.jsonl rows-tc.jsonl ... --out day.jsonl
"""

import argparse
import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chrometa_to_jsonl import COMPACT, DEFAULT_TIMEZONE, ImportError_, load_zone, local_dates, to_utc_iso  # noqa: E402

KINDS = ("activity", "event")


def fail(message):
    raise ImportError_("replace_by_source: " + message)


def read_json(path):
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            return json.load(fh)
    except FileNotFoundError:
        fail("file not found: %s" % path)
    except ValueError as exc:
        fail("%s is not valid JSON: %s" % (path, exc))


def read_set_lines(path):
    """Yield (line_no, key, value text) for each set line of a JSONL file."""
    try:
        fh = open(path, "r", encoding="utf-8-sig")
    except FileNotFoundError:
        fail("file not found: %s" % path)
    with fh:
        for line_no, raw in enumerate(fh, 1):
            raw = raw.strip()
            if not raw:
                continue
            try:
                line = json.loads(raw)
            except ValueError as exc:
                fail("%s line %d is not valid JSON: %s" % (path, line_no, exc))
            if not isinstance(line, dict) or line.get("op") != "set" or not isinstance(line.get("value"), str):
                fail("%s line %d is not a set line with a string value" % (path, line_no))
            yield line_no, line["key"], line["value"]


def parse_utc(text, where):
    try:
        return datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00")).astimezone(datetime.timezone.utc)
    except ValueError:
        fail("%s: %r is not an ISO 8601 UTC instant" % (where, text))


def row_dates(kind, row, zone, where):
    """The local dates a stored or fetched row sits on, as by-date index keys use them."""
    if kind == "event":
        return [parse_utc(row.get("ts"), where + " ts").astimezone(zone).date()]
    start = parse_utc(row.get("start_ts"), where + " start_ts").astimezone(zone).replace(tzinfo=None)
    end = parse_utc(row.get("end_ts"), where + " end_ts").astimezone(zone).replace(tzinfo=None)
    return local_dates({"start_local": start, "end_local": end})


def timecamp_rows(path, zone, fetched_at):
    """The connector's activity rows as timeline activity rows (reference/TimeCamp.md)."""
    body = read_json(path)
    if not isinstance(body, list):
        fail("%s is not a JSON array of activity rows" % path)
    out = []
    for i, raw in enumerate(body):
        where = "%s row %d" % (path, i)
        try:
            end_local = datetime.datetime.strptime(raw["end_time"], "%Y-%m-%d %H:%M:%S")
            span = int(raw["time_span"])
        except (KeyError, TypeError, ValueError) as exc:
            fail("%s has no usable end_time or time_span: %r" % (where, exc))
        if raw.get("activity_id") is not None:
            native_id = str(raw["activity_id"])
        else:
            native_id = "%s_%s" % (raw["end_time"], raw["time_span"])
        row_id = "timecamp:" + native_id
        out.append(("activity", {
            "id": row_id,
            "source": "timecamp",
            "native_id": native_id,
            "start_ts": to_utc_iso(end_local - datetime.timedelta(seconds=span), zone),
            "end_ts": to_utc_iso(end_local, zone),
            "raw_type": "screen_work",
            "raw_payload": raw,
            "fetched_at": fetched_at,
        }))
    return out


def ready_rows(path):
    """Set lines already built for an activity or event row, kept byte for byte."""
    out = []
    for line_no, key, value in read_set_lines(path):
        kind = key.split(":", 1)[0]
        try:
            row = json.loads(value)
        except ValueError as exc:
            fail("%s line %d value is not a JSON row: %s" % (path, line_no, exc))
        if kind not in KINDS or not isinstance(row, dict) or key != "%s:%s" % (kind, row.get("id")):
            fail("%s line %d: key %r is not activity:{id} or event:{id} for its row" % (path, line_no, key))
        out.append((kind, row, value))
    return out


def source_metadata(source, store, day, zone, fetched_at):
    """Step 5's two set lines: the source's ranges joined with the date's local day, and fetched_at.

    The day's bounds come from the time zone, so each midnight takes its own offset."""
    ranges_key = "source:%s:ranges" % source
    if ranges_key in store:
        ranges = json.loads(store[ranges_key])
    elif any("index:%s:by-source:%s" % (kind, source) in store for kind in KINDS):
        fail("the store holds %s's rows but no --store file holds %s; export the prefix source:%s:"
             % (source, ranges_key, source))
    else:
        ranges = []
    midnight = datetime.datetime.combine(day, datetime.time())
    ranges.append([to_utc_iso(midnight, zone), to_utc_iso(midnight + datetime.timedelta(days=1), zone)])
    ranges.sort(key=lambda r: parse_utc(r[0], ranges_key))
    joined = []
    for start, end in ranges:
        if joined and parse_utc(start, ranges_key) <= parse_utc(joined[-1][1], ranges_key):
            if parse_utc(end, ranges_key) > parse_utc(joined[-1][1], ranges_key):
                joined[-1][1] = end
        else:
            joined.append([start, end])
    return [{"op": "set", "key": ranges_key, "value": json.dumps(joined, **COMPACT)},
            {"op": "set", "key": "source:%s:fetched_at" % source, "value": fetched_at}]


def build(args):
    zone = load_zone(args.timezone)
    try:
        day = datetime.date.fromisoformat(args.date)
    except ValueError:
        fail("--date %r is not YYYY-MM-DD" % args.date)
    fetched_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Fetched rows, grouped by source in the order each source is first named.
    fresh = {}
    sources = []

    def name(source):
        if source not in fresh:
            fresh[source] = []
            sources.append(source)

    for source in args.sources:
        name(source)
    if args.timecamp:
        name("timecamp")
        for kind, row in timecamp_rows(args.timecamp, zone, fetched_at):
            fresh["timecamp"].append((kind, row, json.dumps(row, **COMPACT)))
    for path in args.rows:
        for kind, row, value in ready_rows(path):
            name(row.get("source"))
            fresh[row["source"]].append((kind, row, value))

    store = {}
    for path in args.store:
        for _, key, value in read_set_lines(path):
            store[key] = value

    ops = []
    summary = []
    for source in sources:
        seen = set()
        for kind, row, _ in fresh[source]:
            if row["source"] != source or not str(row["id"]).startswith(source + ":"):
                fail("row %r does not belong to source %r" % (row.get("id"), source))
            if (kind, row["id"]) in seen:
                fail("source %r fetched row %r twice" % (source, row["id"]))
            seen.add((kind, row["id"]))
        fresh[source].sort(key=lambda r: (r[1].get("start_ts") or r[1].get("ts"), r[1]["id"]))

        deletes, sets, index_sets, merges = [], [], [], []
        counts = {"source": source, "fetched": len(fresh[source]), "new": 0, "replaced": 0, "removed": 0}
        for kind in KINDS:
            index_key = "index:%s:by-source:%s" % (kind, source)
            stored_ids = json.loads(store[index_key]) if index_key in store else []
            fetched = [(row, value) for k, row, value in fresh[source] if k == kind]
            fetched_ids = [row["id"] for row, _ in fetched]
            if index_key not in store and not fetched:
                continue

            # Steps 4.1 and 4.2: the stored rows on the date, from the by-source index.
            stored_dates = {}
            for row_id in stored_ids:
                row_key = "%s:%s" % (kind, row_id)
                if row_key not in store:
                    fail("%s lists %r, but no --store file holds %s; export the prefix %s:%s:"
                         % (index_key, row_id, row_key, kind, source))
                stored_dates[row_id] = row_dates(kind, json.loads(store[row_key]), zone, row_key)
            in_range = [i for i in stored_ids if day in stored_dates[i]]
            gone = set(in_range)
            fetched_set = set(fetched_ids)
            counts["replaced"] += len(gone & fetched_set)
            counts["new"] += len(fetched_set - set(stored_ids))
            counts["removed"] += len(gone - fetched_set)

            deletes += [{"op": "delete", "key": "%s:%s" % (kind, i)} for i in in_range]
            sets += [{"op": "set", "key": "%s:%s" % (kind, row["id"]), "value": value} for row, value in fetched]

            kept = [i for i in stored_ids if i not in gone]
            index = kept + [i for i in fetched_ids if i not in stored_dates or i in gone]
            index_sets.append({"op": "set", "key": index_key, "value": json.dumps(index, **COMPACT)})

            fetched_dates = {row["id"]: row_dates(kind, row, zone, row["id"]) for row, _ in fetched}
            touched = sorted({d for i in in_range for d in stored_dates[i]} | {d for ds in fetched_dates.values() for d in ds})
            for date in touched:
                add = [i for i in kept if date in stored_dates[i] and i not in fetched_set]
                add += [i for i in fetched_ids if date in fetched_dates[i]]
                merges.append({
                    "op": "merge",
                    "key": "index:%s:by-date:%s" % (kind, date.isoformat()),
                    "add": add,
                    "drop_prefix": source + ":",
                })
        ops += deletes + sets + index_sets + merges + source_metadata(source, store, day, zone, fetched_at)
        summary.append(counts)

    with open(args.out, "w", encoding="utf-8", newline="\n") as fh:
        for op in ops:
            fh.write(json.dumps(op, **COMPACT) + "\n")
    return {"date": day.isoformat(), "out": os.path.abspath(args.out), "lines": len(ops), "sources": summary}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--date", required=True)
    ap.add_argument("--timecamp")
    ap.add_argument("--rows", nargs="+", default=[])
    ap.add_argument("--sources", nargs="+", default=[])
    ap.add_argument("--store", nargs="+", default=[])
    ap.add_argument("--timezone", default=DEFAULT_TIMEZONE)
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    print(json.dumps(build(args), **COMPACT))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ImportError_ as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)
