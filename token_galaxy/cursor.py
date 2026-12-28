#!/usr/bin/env python3
"""Convert Cursor dashboard usage CSV files to the Token Galaxy format.

Python 3.9+, standard library only, offline. Keeps only date, model and token
counts. Overlapping CSV files are safe: a usage event is counted once.
"""
import argparse
import collections
import csv
import datetime as dt
import json
from pathlib import Path
import re
import sys
from zoneinfo import ZoneInfo

from .diagnostics import unreadable_lines_warning

COUNTS = ("Input (w/ Cache Write)", "Input (w/o Cache Write)", "Cache Read", "Output Tokens")
EFFORT = re.compile(r"-(?:thinking|minimal|low|medium|high|xhigh|max|fast)$")


class SourceError(Exception):
    """A readable input problem for a Cursor CSV source."""

    def __init__(self, message, *, skipped_lines=0):
        super().__init__(message)
        self.skipped_lines = skipped_lines


def model_name(raw):
    """Group effort and speed variants: grok-4.7-high-fast -> grok-4.7."""
    name = re.sub(r"[^A-Za-z0-9_.:-]", "-", (raw or "").strip()).lower()[:100]
    while EFFORT.search(name):
        name = EFFORT.sub("", name)
    name = re.sub(r"^cursor-(?=grok)", "", name)
    # claude-4.6-opus and claude-opus-4-6 are the same model.
    name = re.sub(r"^claude-(\d+)(?:\.(\d+))?-(opus|sonnet|haiku)$",
                  lambda m: "claude-" + "-".join(x for x in (m[3], m[1], m[2]) if x), name)
    return {"auto": "cursor-auto", "": "unknown"}.get(name, name)


def number(v):
    v = (v or "0").replace(",", "").strip() or "0"
    return int(v) if v.isdigit() else 0


def _parse_count(value):
    text = (value or "").replace(",", "").strip()
    if text == "":
        return 0
    if text.isdigit():
        return int(text)
    return None


def _local_time(when, tz):
    return dt.datetime.fromisoformat(when.replace("Z", "+00:00")).astimezone(tz)


def convert(files, tz):
    """Read Cursor CSVs and return {(day, model): tokens}, active hours, skipped rows."""
    best = collections.Counter()
    skipped_lines = 0
    for path in files:
        try:
            with path.open(encoding="utf-8-sig", newline="") as fp:
                reader = csv.DictReader(fp)
                required = ("Date", "Model", "Total Tokens", *COUNTS)
                missing = set(required) - set(reader.fieldnames or ())
                if missing:
                    raise SourceError(f"{path.name}: missing columns {sorted(missing)}")
                here = collections.Counter()
                for r in reader:
                    if None in r or any(r.get(column) is None for column in required):
                        skipped_lines += 1
                        continue
                    when, model = r["Date"], r["Model"]
                    if not when.strip() or not model.strip():
                        skipped_lines += 1
                        continue
                    counts = []
                    valid = True
                    for column in COUNTS:
                        value = _parse_count(r[column])
                        if value is None:
                            valid = False
                            break
                        counts.append(value)
                    if not valid:
                        skipped_lines += 1
                        continue
                    total_value = _parse_count(r["Total Tokens"])
                    if total_value is None:
                        skipped_lines += 1
                        continue
                    total = total_value or sum(counts)
                    try:
                        _local_time(when, tz)
                    except (ValueError, AttributeError, OverflowError):
                        skipped_lines += 1
                        continue
                    here[(when, model, total)] += 1
        except OSError as error:
            raise SourceError(f"{path.name}: {error.strerror or error}") from error
        except UnicodeDecodeError as error:
            raise SourceError(
                f"{path.name}: not valid UTF-8 text; export the CSV from Cursor again."
            ) from error
        # The same event in two exports counts once; repeats inside one file are kept.
        for k, n in here.items():
            best[k] = max(best[k], n)
    days = collections.Counter()
    active_hours = set()
    for (when, model, total), n in best.items():
        if total:
            try:
                local = _local_time(when, tz)
            except (ValueError, AttributeError, OverflowError) as error:
                raise SourceError(f"Invalid date in Cursor CSV: {when!r}") from error
            day = local.date()
            days[(day.isoformat(), model_name(model))] += total * n
            active_hours.add(local.strftime("%Y-%m-%dT%H"))
    if not days:
        raise SourceError("No token usage found in these files.", skipped_lines=skipped_lines)
    return days, active_hours, skipped_lines


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("files", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, default=Path("cursor_usage.json"))
    ap.add_argument("--timezone", default="Asia/Singapore")
    args = ap.parse_args()
    try:
        days, active_hours, skipped_lines = convert(args.files, ZoneInfo(args.timezone))
    except SourceError as error:
        warning = unreadable_lines_warning("Cursor", error.skipped_lines, "malformed CSV")
        if warning:
            print(f"Warning: {warning}", file=sys.stderr)
        raise SystemExit(str(error)) from error
    warning = unreadable_lines_warning("Cursor", skipped_lines, "malformed CSV")
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    rows = [{"date": d, "provider": "cursor", "model": m, "total_tokens": t}
            for (d, m), t in sorted(days.items())]
    report = {"schema_version": 1, "agent": "cursor", "timezone": args.timezone,
              "coverage": {"from": rows[0]["date"], "to": rows[-1]["date"]},
              "summary": {"total_tokens": sum(days.values())},
              "active_hours": sorted(active_hours), "daily_by_model": rows}
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    args.out.chmod(0o600)
    print(json.dumps({k: report[k] for k in ("coverage", "summary")}))


if __name__ == "__main__":
    main()
