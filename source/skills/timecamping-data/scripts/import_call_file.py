#!/usr/bin/env python3
"""Read any provider's call-log exports through a saved format, for
`timecamping_data__bulk_upsert`.

This script holds no provider's name, column or value: a format says where each
call field is (docs/Plans/2026-11-28_call-log-any-provider-design.md, decision 3).
It NEVER opens a database and never changes a file it reads. Every provider's
calls go in the `telus_calls` table, whose name is historical; each call's
payload names its `provider` and `source_file`.

Three modes:
    --sample FILE                      the first rows as read, to draft a format
    --preview FILE --format-file F     about 10 calls as read, beside their rows
    --source ID --out O                every export in the entry's folder

`--source` reads the entry with that `id` from `time_tracking.sources` in the
machine's probanda.json (COCLERK_CONFIG_PATH names another file): its `folder`,
`format` and optional `service` list of {"from", "to"} dates.

A file covers the dates from its first call to its last, inside the provider's
service dates. A file that fails stops alone: nothing from it is kept, its
dates stay uncovered, and the summary's `files_failed` says what to try next.

Standard library only. Usage:
    python import_call_file.py --sample FILE
    python import_call_file.py --preview FILE --format-file F [--provider ID] [--timezone TZ]
    python import_call_file.py --source ID --out O [--timezone TZ]
        [--timeline-out DATE --timeline-file P]
"""

import argparse
import collections
import csv
import datetime
import io
import json
import os
import re
import zipfile

from build_ingest import (
    COMPACT,
    DEFAULT_TIMEZONE,
    UTC,
    fail,
    fetch_log_line,
    load_zone,
    now_utc,
    parse_date,
    payload_json,
    source_line,
)
from import_calls import MAX_DURATION_SECONDS, FileError, call_row, normalize_phone, timeline_line, write_lines

TABLE = "telus_calls"
HEADER_SEARCH_ROWS = 20
SAMPLE_ROWS = 12
PREVIEW_CALLS = 10
DATE_ORDERS = ("ymd", "mdy", "dmy")
DURATION_FORMS = ("hms", "seconds")
NOT_ROWS = {
    ".pdf": "a PDF holds no rows Probanda can read",
    ".xls": "an Excel file cannot be read here",
    ".xlsx": "an Excel file cannot be read here",
}
TRY_NEXT = "Export the call history from the provider as CSV (or open it in Excel and save it as CSV), then try again."


# --- reading one file ----------------------------------------------------------


def decode(raw):
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise FileError("is neither UTF-8 nor Windows-1252 text. " + TRY_NEXT)


def read_table(path):
    """The file's rows as lists of stripped cells, with their line numbers."""
    suffix = os.path.splitext(path)[1].lower()
    if suffix in NOT_ROWS:
        raise FileError("is not a CSV file: %s. %s" % (NOT_ROWS[suffix], TRY_NEXT))
    if suffix == ".zip":
        try:
            with zipfile.ZipFile(path) as archive:
                members = [n for n in archive.namelist() if n.lower().endswith(".csv")]
                if len(members) != 1:
                    raise FileError("holds %d CSV files, not 1. Unzip it and give one CSV at a time." % len(members))
                raw = archive.read(members[0])
        except zipfile.BadZipFile:
            raise FileError("is not a zip file. " + TRY_NEXT)
    elif suffix == ".csv":
        with open(path, "rb") as fh:
            raw = fh.read()
    else:
        raise FileError("is not a CSV or zip file. " + TRY_NEXT)
    reader = csv.reader(io.StringIO(decode(raw)))
    rows = []
    for cells in reader:
        rows.append((reader.line_num, [cell.strip() for cell in cells]))
    if not rows:
        raise FileError("is empty. " + TRY_NEXT)
    return rows


def lower(cells):
    return [cell.lower() for cell in cells]


def data_rows(table, header):
    """The rows after the format's header, as {column: value}. The header may sit
    below a few lines of preamble."""
    wanted = lower(header)
    for index, (_, cells) in enumerate(table[:HEADER_SEARCH_ROWS]):
        if lower(cells) == wanted:
            names = [cell for cell in cells]
            out = []
            for line, row in table[index + 1:]:
                if not any(row):
                    continue
                out.append((line, dict(zip(names, row))))
            return out
    raise FileError(
        "has a header that matches no approved format for this provider. If the provider changed its "
        "export, Probanda must check a sample of the new layout with you before loading it."
    )


# --- one row as a call ---------------------------------------------------------


def numbers_in(value):
    return re.findall(r"\d+", value)


def date_from(groups, order, line, value):
    if len(groups) < 3:
        raise FileError("line %d: %r holds no date" % (line, value))
    parts = dict(zip(order, groups[:3]))
    if len(parts["y"]) != 4:
        raise FileError("line %d: %r has no four-digit year where the format puts it" % (line, value))
    try:
        return datetime.date(int(parts["y"]), int(parts["m"]), int(parts["d"]))
    except ValueError:
        raise FileError("line %d: %r is not a real date read as %s" % (line, value, order))


def time_from(groups, value, line):
    if len(groups) < 2:
        raise FileError("line %d: %r holds no time" % (line, value))
    hour, minute = int(groups[0]), int(groups[1])
    second = int(groups[2]) if len(groups) > 2 else 0
    meridiem = re.search(r"\b([ap])\.?m\.?(?![a-z])", value, re.IGNORECASE)
    if meridiem:
        if not 1 <= hour <= 12:
            raise FileError("line %d: %r has hour %d with AM/PM" % (line, value, hour))
        hour = hour % 12 + (12 if meridiem.group(1).lower() == "p" else 0)
    try:
        return datetime.time(hour, minute, second)
    except ValueError:
        raise FileError("line %d: %r is not a real time" % (line, value))


def duration_from(value, form, line):
    if form == "seconds":
        match = re.fullmatch(r"(\d+)(?:\.\d+)?", value)
        if not match:
            raise FileError("line %d: Duration %r is not a number of seconds" % (line, value))
        seconds = int(match.group(1))
    else:
        match = re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d{2})", value)
        if not match:
            raise FileError("line %d: Duration %r is not H:MM:SS or M:SS" % (line, value))
        seconds = int(match.group(1) or 0) * 3600 + int(match.group(2)) * 60 + int(match.group(3))
    if seconds > MAX_DURATION_SECONDS:
        raise FileError("line %d: Duration %r is over 8 hours" % (line, value))
    return seconds


def cell(row, column, line):
    if column not in row:
        raise FileError("line %d: has no %r column" % (line, column))
    return row[column]


def check_format(fmt):
    """The format's own mistakes, before any row is read."""
    if not isinstance(fmt, dict) or not isinstance(fmt.get("header"), list):
        fail("the format must be a JSON object with a `header` list")
    columns = fmt.get("columns")
    if not isinstance(columns, dict):
        fail("the format must have a `columns` object")
    if not (columns.get("datetime") or (columns.get("date") and columns.get("time"))):
        fail("the format's columns must name `datetime`, or both `date` and `time`")
    for key in ("duration", "number"):
        if not columns.get(key):
            fail("the format's columns must name `%s`" % key)
    if fmt.get("date_order") not in DATE_ORDERS:
        fail("the format's `date_order` must be one of %s" % ", ".join(DATE_ORDERS))
    if fmt.get("duration_form", "hms") not in DURATION_FORMS:
        fail("the format's `duration_form` must be one of %s" % ", ".join(DURATION_FORMS))
    if fmt.get("times_in", "local") not in ("local", "utc"):
        load_zone(fmt["times_in"])
    by_direction = isinstance(columns["number"], dict)
    if (by_direction or columns.get("direction")) and not (
        columns.get("direction") and isinstance(fmt.get("direction_values"), dict)
    ):
        fail("a format with a direction needs columns.direction and `direction_values` {incoming, outgoing}")
    header = lower(fmt["header"])
    named = [columns[k] for k in ("datetime", "date", "time", "duration", "direction", "outcome", "name") if columns.get(k)]
    named += list(columns["number"].values()) if by_direction else [columns["number"]]
    named += [keep.get("column") for keep in fmt.get("keep", [])]
    for column in named:
        if not isinstance(column, str) or column.lower() not in header:
            fail("the format names column %r, which is not in its header" % (column,))


def read_call(line, row, fmt, zone):
    """One kept row as a call, or None when the format's `keep` leaves it out."""
    for keep in fmt.get("keep", []):
        if cell(row, keep["column"], line) not in keep["values"]:
            return None
    columns = fmt["columns"]
    order = fmt["date_order"]
    if columns.get("datetime"):
        value = cell(row, columns["datetime"], line)
        groups = numbers_in(value)
        day = date_from(groups, order, line, value)
        at = time_from(groups[3:], value, line)
    else:
        value = cell(row, columns["date"], line)
        day = date_from(numbers_in(value), order, line, value)
        tvalue = cell(row, columns["time"], line)
        at = time_from(numbers_in(tvalue), tvalue, line)
    times_in = fmt.get("times_in", "local")
    if times_in != "local":
        written_in = UTC if times_in == "utc" else load_zone(times_in)
        local = datetime.datetime.combine(day, at, tzinfo=written_in).astimezone(zone)
        day, at = local.date(), local.time().replace(tzinfo=None)
    direction = None
    if columns.get("direction"):
        raw = cell(row, columns["direction"], line)
        values = fmt["direction_values"]
        direction = next((d.capitalize() for d in ("incoming", "outgoing") if raw in values.get(d, [])), None)
        if direction is None:
            raise FileError("line %d: direction %r is neither of the format's direction values" % (line, raw))
    number_column = columns["number"]
    if isinstance(number_column, dict):
        number_column = number_column[direction.lower()]
    phone, flags = normalize_phone(cell(row, number_column, line))
    outcome = cell(row, columns["outcome"], line) if columns.get("outcome") else ""
    return {
        "kind": "file",
        "extension": None,
        "direction": direction,
        "phone": phone,
        "flags": flags,
        "day": day,
        "at": at,
        "seconds": duration_from(cell(row, columns["duration"], line), fmt.get("duration_form", "hms"), line),
        "name": cell(row, columns["name"], line) if columns.get("name") else "",
        "action": "",
        "result": outcome,
        "description": "",
        "line": line,
        "row": row,
    }


def merge_rows(calls, window, counts):
    """Rows with the same number and direction starting within `window` seconds of
    the first are one call, the longest kept: one forwarded call can take two rows."""
    if not window:
        return [dict(call, merged=[]) for call in calls]
    kept = []
    for call in sorted(calls, key=lambda c: (c["day"], c["at"])):
        start = datetime.datetime.combine(call["day"], call["at"])
        twin = next((k for k in kept if k["phone"] == call["phone"] and k["direction"] == call["direction"]
                     and abs((start - k["start"]).total_seconds()) <= window), None)
        if twin is None:
            kept.append(dict(call, start=start, merged=[]))
            continue
        counts["rows_merged"] += 1
        if call["seconds"] > twin["seconds"]:
            twin["merged"].append(twin["line"])
            twin.update({k: v for k, v in call.items() if k != "merged"})
        else:
            twin["merged"].append(call["line"])
    return kept


def calls_in(path, fmt, zone, counts):
    rows = data_rows(read_table(path), fmt["header"])
    calls = []
    for line, row in rows:
        call = read_call(line, row, fmt, zone)
        if call is None:
            counts["rows_left_out"] += 1
        else:
            calls.append(call)
    return merge_rows(calls, fmt.get("merge_window_seconds", 0), counts)


def date_order_proven(calls):
    """True when some row's day is over 12, so day and month cannot be swapped."""
    return any(call["day"].day > 12 for call in calls)


# --- ids, coverage and rows ----------------------------------------------------


def with_ids(calls, provider):
    """(native_id, call). The id is the Telus id with `@provider` after it, so a
    second provider's call never takes a Telus call's id."""
    groups = collections.OrderedDict()
    for call in sorted(calls, key=lambda c: (c["day"], c["at"], -c["seconds"])):
        key = "c%sT%s%s" % (call["day"].isoformat(), call["at"].strftime("%H:%M"), call["phone"])
        groups.setdefault(key, []).append(call)
    out = []
    for key, group in groups.items():
        for ordinal, call in enumerate(group, 1):
            out.append(("%s%s@%s" % (key, "" if ordinal == 1 else "#%d" % ordinal, provider), call))
    return out


def in_service(day, service):
    if not service:
        return True
    text = day.isoformat()
    return any(s["from"] <= text and (s.get("to") is None or text <= s["to"]) for s in service)


def covered_by(calls, service):
    if not calls:
        return set()
    first, last = min(c["day"] for c in calls), max(c["day"] for c in calls)
    days = (first + datetime.timedelta(days=i) for i in range((last - first).days + 1))
    return {d for d in days if in_service(d, service)}


def file_row(native_id, call, provider, path, zone, fetched_at):
    row = call_row(native_id, call, zone, fetched_at)
    payload = json.loads(row["raw_payload"])
    payload.update({"provider": provider, "source_file": path})
    if call["merged"]:
        payload["merged_lines"] = call["merged"]
    row["raw_payload"] = payload_json(payload)
    return row


# --- config --------------------------------------------------------------------


def config_path():
    named = os.environ.get("COCLERK_CONFIG_PATH")
    if named:
        return named
    roaming = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    return os.path.join(roaming, "Probanda", "probanda.json")


def registry_entry(source_id):
    path = config_path()
    try:
        with open(path, encoding="utf-8") as fh:
            config = json.load(fh)
    except OSError:
        fail("cannot read %s" % path)
    sources = (config.get("time_tracking") or {}).get("sources") or []
    entry = next((s for s in sources if isinstance(s, dict) and s.get("id") == source_id), None)
    if entry is None:
        fail("time_tracking.sources has no entry with id %r" % source_id)
    for key in ("folder", "format"):
        if not entry.get(key):
            fail("the %r entry has no `%s`; run the first-use check for this provider" % (source_id, key))
    service = entry.get("service") or []
    for stretch in service:
        if not isinstance(stretch, dict) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(stretch.get("from"))):
            fail("the %r entry's `service` must be a list of {from, to} dates" % source_id)
    return entry


def read_format(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as exc:
        fail("cannot read the format file %s: %s" % (path, exc))


# --- modes ---------------------------------------------------------------------


def sample(path):
    try:
        table = read_table(path)
    except FileError as exc:
        return {"file": path, "usable": False, "error": "%s %s" % (os.path.basename(path), exc)}
    return {"file": path, "usable": True, "rows": [{"line": line, "cells": cells} for line, cells in table[:SAMPLE_ROWS]]}


def preview(path, fmt, provider, zone):
    check_format(fmt)
    counts = collections.Counter()
    try:
        calls = calls_in(path, fmt, zone, counts)
    except FileError as exc:
        return {"file": path, "usable": False, "error": "%s %s" % (os.path.basename(path), exc)}
    merged = [c for c in calls if c["merged"]]
    shown = (merged[:3] + [c for c in calls if not c["merged"]])[:PREVIEW_CALLS]
    return {
        "file": path,
        "usable": True,
        "calls": len(calls),
        "rows_left_out": counts["rows_left_out"],
        "rows_merged": counts["rows_merged"],
        "first_day": min(c["day"] for c in calls).isoformat() if calls else None,
        "last_day": max(c["day"] for c in calls).isoformat() if calls else None,
        "date_order_proven": date_order_proven(calls),
        "shown": [{
            "line": c["line"],
            "row": c["row"],
            "merged_lines": c["merged"],
            "read_as": {"date": c["day"].isoformat(), "time": c["at"].strftime("%H:%M"), "direction": c["direction"],
                        "number": c["phone"], "duration_seconds": c["seconds"], "outcome": c["result"], "name": c["name"]},
        } for c in shown],
    }


def import_folder(args, zone):
    entry = registry_entry(args.source)
    fmt, folder, service = entry["format"], entry["folder"], entry.get("service") or []
    check_format(fmt)
    if not os.path.isdir(folder):
        fail("folder not found: %s" % folder)
    fetched_at = now_utc()
    names = sorted(os.listdir(folder))
    totals = collections.Counter()
    failed, ignored = [], []
    rows, covered = {}, set()
    for name in names:
        path = os.path.join(folder, name)
        if not os.path.isfile(path):
            continue
        if os.path.splitext(name)[1].lower() not in (".csv", ".zip"):
            ignored.append(name)
            continue
        counts = collections.Counter()
        try:
            calls = calls_in(path, fmt, zone, counts)
        except FileError as exc:
            failed.append({"file": name, "error": str(exc)})
            continue
        totals.update(counts)
        totals["files_read"] += 1
        covered |= covered_by(calls, service)
        for native_id, call in with_ids(calls, args.source):
            if not in_service(call["day"], service):
                totals["outside_service_dropped"] += 1
                continue
            rows[native_id] = file_row(native_id, call, args.source, path, zone, fetched_at)

    per_day = collections.Counter(row["local_date"] for row in rows.values())
    lines = [source_line(TABLE, rows[native_id]) for native_id in sorted(rows)]
    for day in sorted(d.isoformat() for d in covered):
        lines.append(fetch_log_line(TABLE, day, "fetched" if per_day[day] else "empty", per_day[day]))
    write_lines(args.out, lines)

    summary = {
        "table": TABLE,
        "provider": args.source,
        "rows_kept": len(rows),
        "dates_covered": len(covered),
        "first_covered": min(covered).isoformat() if covered else None,
        "last_covered": max(covered).isoformat() if covered else None,
        "files_failed": failed,
        "files_ignored": ignored,
    }
    for key in ("files_read", "rows_left_out", "rows_merged", "outside_service_dropped"):
        summary[key] = totals[key]
    if args.timeline_out:
        day = parse_date(args.timeline_out)
        day_rows = [rows[n] for n in sorted(rows) if rows[n]["local_date"] == day.isoformat()]
        write_lines(args.timeline_file, [timeline_line(row, args.source) for row in day_rows])
        summary["timeline"] = {"date": day.isoformat(), "rows": len(day_rows), "covered": day in covered}
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--sample")
    mode.add_argument("--preview")
    mode.add_argument("--source")
    parser.add_argument("--format-file")
    parser.add_argument("--provider", default="new")
    parser.add_argument("--timezone", default=DEFAULT_TIMEZONE)
    parser.add_argument("--out")
    parser.add_argument("--timeline-out")
    parser.add_argument("--timeline-file")
    args = parser.parse_args(argv)
    if bool(args.timeline_out) != bool(args.timeline_file):
        fail("--timeline-out and --timeline-file go together")
    if args.sample:
        result = sample(args.sample)
    elif args.preview:
        if not args.format_file:
            fail("--preview needs --format-file")
        result = preview(args.preview, read_format(args.format_file), args.provider, load_zone(args.timezone))
    else:
        if not args.out:
            fail("--source needs --out")
        result = import_folder(args, load_zone(args.timezone))
    print(json.dumps(result, **COMPACT))


if __name__ == "__main__":
    main()
