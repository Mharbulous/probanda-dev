#!/usr/bin/env python3
"""Show a matter's candidate dates still to review as Monday-to-Sunday month calendars.

    date_calendar.py --records F [--status F]

--records is the matter's `candidate_date` records (a `time_pipeline__export` of the `item` rows whose key
starts `candidate_date:<matter>:`, or a JSON array of the record values). A range (`date_to`) counts each of
its days. Without --status it prints those days as one JSON list, ready for `review_date__status`.
--status is that tool's reply for every one of those days ({"dates": [{"date", "status", ...}]}).

It prints one Markdown table per month that still has a day to review, holding only the weeks with such a
day: **d** not started, *d* in progress, blank for a judged day or a day that is not a candidate. The last
line counts the candidate days by status.

A bad input, a candidate day with no status, or an unknown status stops with a message on stderr and exit 2.
"""
import argparse
import calendar
import json
import sys
from datetime import date, timedelta
from pathlib import Path

MARK = {"not_started": "**{}**", "in_progress": "*{}*", "judged": ""}
HEADER = "| Mon | Tue | Wed | Thu | Fri | Sat | Sun |"
RULE = "|---|---|---|---|---|---|---|"


def stop(message):
    sys.stderr.write(f"date_calendar: {message}\n")
    sys.exit(2)


def read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError as err:
        stop(f"cannot read {path}: {err}")


def load_records(path):
    """The `candidate_date` record values from a store export or a JSON array."""
    text = read_text(path)
    try:
        if text.lstrip().startswith("["):
            rows = json.loads(text)
        else:
            rows = [json.loads(line) for line in text.splitlines() if line.strip()]
        values = []
        for row in rows:
            value = row.get("value", row) if row.get("op") == "set" else row
            values.append(json.loads(value) if isinstance(value, str) else value)
    except (ValueError, AttributeError) as err:
        stop(f"{path}: {err}")
    return [v for v in values if isinstance(v, dict) and v.get("kind") == "candidate_date"]


def load_status(path):
    try:
        reply = json.loads(read_text(path))
        return {entry["date"]: entry["status"] for entry in reply["dates"]}
    except (ValueError, KeyError, TypeError) as err:
        stop(f"{path}: {err}")


def days_of(record):
    try:
        first = date.fromisoformat(record["date"])
        last = date.fromisoformat(record["date_to"]) if record.get("date_to") else first
    except (ValueError, KeyError) as err:
        stop(f"candidate record {record.get('date')!r}: {err}")
    if last < first:
        stop(f"candidate record {record['date']}: date_to is before date")
    return [(first + timedelta(days=n)).isoformat() for n in range((last - first).days + 1)]


def candidate_days(records):
    return sorted({day for record in records for day in days_of(record)})


def render(records, status):
    days = candidate_days(records)
    marks = {}
    for day in days:
        if day not in status:
            stop(f"{day} has no review status")
        if status[day] not in MARK:
            stop(f"{day} has an unknown review status {status[day]!r}")
        marks[date.fromisoformat(day)] = MARK[status[day]]
    left = sorted(d for d, mark in marks.items() if mark)
    out = []
    for year, month in sorted({(d.year, d.month) for d in left}):
        out += [f"{calendar.month_name[month]} {year}", "", HEADER, RULE]
        for week in calendar.Calendar(firstweekday=0).monthdatescalendar(year, month):
            cells = [marks.get(d, "").format(d.day) if d.month == month else "" for d in week]
            if any(cells):
                out.append("| " + " | ".join(cells) + " |")
        out.append("")
    counts = {s: sum(1 for d in days if status[d] == s) for s in MARK}
    out.append(f"Not started: {counts['not_started']}. In progress: {counts['in_progress']}. "
               f"Judged: {counts['judged']}.")
    return "\n".join(out)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--records", required=True)
    parser.add_argument("--status")
    args = parser.parse_args(argv)
    records = load_records(args.records)
    if args.status:
        print(render(records, load_status(args.status)))
    else:
        print(json.dumps(candidate_days(records)))


if __name__ == "__main__":
    main()
