#!/usr/bin/env python3
"""Offline Codex CLI token usage exporter. Python 3.9+, standard library only."""
import argparse
import contextlib
import csv
import hashlib
import json
import os
import shutil
import subprocess
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .diagnostics import unreadable_files_warning, unreadable_lines_warning

FIELDS = ("input_tokens", "cached_input_tokens", "output_tokens",
          "reasoning_output_tokens", "total_tokens")


def usage(obj):
    if not isinstance(obj, dict):
        return None
    result = {}
    for k in FIELDS:
        val = obj.get(k)
        if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
            result[k] = val
    if not result:
        return None
    if "total_tokens" not in result and all(k in result for k in ("input_tokens", "output_tokens")):
        result["total_tokens"] = result["input_tokens"] + result["output_tokens"]
    return result


def parse_time(value, tz):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            return dt.astimezone(tz)
    except (AttributeError, ValueError, OverflowError):
        pass
    return None


def pseudonym(value):
    return hashlib.sha256(str(value).encode()).hexdigest()[:16]


def safe_label(value):
    # Only identifiers, never arbitrary metadata or paths.
    if isinstance(value, str) and 0 < len(value) <= 100 and all(
        c.isascii() and (c.isalnum() or c in "-_.:") for c in value
    ):
        return value
    return "unknown"


@contextlib.contextmanager
def open_log(path):
    """Open a session log. Codex compresses older logs to .jsonl.zst."""
    if path.suffix != ".zst":
        with path.open(encoding="utf-8", errors="replace") as fp:
            yield fp
        return
    # Reads through the local zstd program; nothing is written to disk.
    with subprocess.Popen([shutil.which("zstd"), "-dcq", "--", str(path)],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          encoding="utf-8", errors="replace") as proc:
        yield proc.stdout
        proc.stdout.read()
        if proc.wait():
            raise OSError("zstd could not read " + path.name)


def collect(root, tz, *, allow_missing_zstd=False):
    files = sorted({p for sub in ("sessions", "archived_sessions")
                    for pattern in ("*.jsonl", "*.jsonl.zst")
                    for p in (root / sub).rglob(pattern) if p.is_file()})
    compressed_missing = any(p.suffix == ".zst" for p in files) and not shutil.which("zstd")
    if compressed_missing and not allow_missing_zstd:
        raise SystemExit("Older Codex logs are compressed. Install zstd (brew install zstd) and run again.")
    candidates = defaultdict(list)
    forked = set()
    file_candidates = []
    stats = dict(files_found=len(files), files_read=0, invalid_lines=0,
                 unreadable_files=0, undated_events=0, duplicate_events=0,
                 reset_events=0, replayed_events=0, incomplete_fields=0, missing_model_events=0,
                 files_with_usage=0, skipped_no_usage=0)
    for file in files:
        if compressed_missing and file.suffix == ".zst":
            stats["compressed_files_skipped"] = stats.get("compressed_files_skipped", 0) + 1
            continue
        sid = pseudonym(file.name.removesuffix(".zst").removesuffix(".jsonl"))
        model = "unknown"
        provider = "unknown"
        forked_from_id = None
        session_meta_seen = False
        events = []
        try:
            with open_log(file) as fp:
                for line in fp:
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        stats["invalid_lines"] += 1
                        continue
                    if not isinstance(obj, dict):
                        continue
                    p = obj.get("payload")
                    if not isinstance(p, dict):
                        continue
                    kind = obj.get("type")
                    if kind == "session_meta":
                        # Only the first session_meta line owns this file's
                        # session identity/fork metadata; a later replayed
                        # parent session_meta must not reassign the file.
                        if not session_meta_seen:
                            session_meta_seen = True
                            if isinstance(p.get("id"), str):
                                sid = pseudonym(p["id"])
                            model = safe_label(p.get("model", model))
                            provider = safe_label(p.get("model_provider", provider))
                            raw_forked = p.get("forked_from_id")
                            if raw_forked:
                                forked_from_id = (
                                    pseudonym(raw_forked)
                                    if isinstance(raw_forked, str) and raw_forked
                                    else ""
                                )
                    elif kind == "turn_context":
                        model = safe_label(p.get("model", model))
                        provider = safe_label(p.get("model_provider", provider))
                    if kind != "event_msg" or p.get("type") != "token_count":
                        continue
                    info = p.get("info")
                    if not isinstance(info, dict):
                        continue
                    total = usage(info.get("total_token_usage"))
                    last = usage(info.get("last_token_usage"))
                    if not total and not last:
                        stats["skipped_no_usage"] += 1
                        continue
                    ts = parse_time(obj.get("timestamp"), tz)
                    if ts is None:
                        stats["undated_events"] += 1
                        continue
                    events.append((ts, model, provider, total, last))
            stats["files_read"] += 1
        except OSError:
            stats["unreadable_files"] += 1
            continue
        if events:
            stats["files_with_usage"] += 1
            file_candidates.append((sid, forked_from_id, events))

    # A malformed or orphan forked file only disqualifies itself; another file
    # with the same session id (for example a continuation split file) still
    # contributes its events. Forked sessions whose parent session is not
    # present in the same scan are skipped.
    session_ids_with_events = {sid for sid, _parent, _events in file_candidates}
    for sid, parent, events in file_candidates:
        if parent is not None and (
            parent == "" or parent == sid or parent not in session_ids_with_events
        ):
            continue
        candidates[sid].extend(events)
        if parent is not None:
            forked.add(sid)

    rows = []
    # Merge duplicate active/archive copies by session identity. Delta cumulative
    # counters rather than adding repeated cumulative snapshots.
    # A forked session replays its parent's events and starts from the parent's
    # counter, so parents go first and usage already counted there is skipped.
    counted = {}
    for sid, events in sorted(candidates.items(),
                              key=lambda kv: (kv[0] in forked, min(e[0] for e in kv[1]))):
        previous = None
        seen = set()
        for ts, model, provider, total, last in sorted(events, key=lambda v: v[0]):
            identity = (ts, tuple(sorted((total or {}).items())),
                        tuple(sorted((last or {}).items())))
            if identity in seen:
                stats["duplicate_events"] += 1
                continue
            seen.add(identity)
            if total and last:
                snapshot = identity[1:]
                if counted.setdefault(snapshot, sid) != sid and sid in forked:
                    stats["replayed_events"] += 1
                    previous = total.copy()
                    continue
            if total is not None:
                reset = previous is not None and any(
                    total[k] < previous[k] for k in ("total_tokens", "input_tokens", "output_tokens")
                    if k in total and k in previous)
                if reset:
                    stats["reset_events"] += 1
                if last and (reset or (previous is None and sid in forked)):
                    delta = last.copy()
                elif previous is None or reset:
                    delta = total.copy()
                else:
                    delta = {k: total[k] - previous[k] for k in total
                             if k in previous and total[k] >= previous[k]}
                    # For a newly exposed field, only the last usage is safe.
                    for k in total:
                        if k not in previous and last and k in last:
                            delta[k] = last[k]
                previous = total.copy()
            else:
                delta = last.copy()
                if previous is not None:
                    previous = {k: v + delta[k] for k, v in previous.items()
                                if k in delta}
            if not any(delta.values()):
                continue
            if model == "unknown":
                stats["missing_model_events"] += 1
            if len(delta) < len(FIELDS):
                stats["incomplete_fields"] += 1
            rows.append(dict(date=ts.date().isoformat(), model=model,
                             provider=provider, session=sid,
                             _hour=ts.strftime("%Y-%m-%dT%H"), **delta))
    return rows, stats


def aggregate(rows, keys):
    buckets = defaultdict(list)
    for row in rows:
        buckets[tuple(row[k] for k in keys)].append(row)
    output = []
    for group, items in sorted(buckets.items()):
        entry = dict(zip(keys, group))
        entry["usage_events"] = len(items)
        entry["sessions"] = len({r["session"] for r in items})
        for k in FIELDS:
            vals = [r[k] for r in items if k in r]
            entry[k] = sum(vals) if vals else None
        entry["incomplete_events"] = sum(not all(k in r for k in FIELDS) for r in items)
        output.append(entry)
    return output


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--codex-home", type=Path, default=Path(os.environ.get("CODEX_HOME", "~/.codex")).expanduser())
    ap.add_argument("--out", type=Path, default=Path("codex_usage_export"))
    ap.add_argument("--timezone", default="Asia/Singapore")
    args = ap.parse_args()
    tz = ZoneInfo(args.timezone)
    rows, stats = collect(args.codex_home.expanduser(), tz)
    warning = unreadable_lines_warning("Codex", int(stats.get("invalid_lines", 0)), "invalid JSON")
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    warning = unreadable_files_warning("Codex", int(stats.get("unreadable_files", 0)))
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print("No token usage events were found. Check your Codex home directory.")
        print(json.dumps(stats, indent=2))
        return 1
    out = args.out.expanduser()
    out.mkdir(parents=True, exist_ok=True)
    keys = ("date", "provider", "model", "session")
    groups = {"daily": aggregate(rows, ("date",)),
              "by_model": aggregate(rows, ("provider", "model")),
              "daily_by_model": aggregate(rows, ("date", "provider", "model")),
              "by_session": aggregate(rows, ("session",)),
              "daily_by_session_model": aggregate(rows, keys)}
    summary = aggregate(rows, ())[0]
    report = {"agent": "codex", "timezone": args.timezone, "summary": summary, "diagnostics": stats,
              "coverage": {"from": min(r["date"] for r in rows),
                           "to": max(r["date"] for r in rows)},
              "active_hours": sorted({r["_hour"] for r in rows}),
              **groups}
    # Only allowlisted counters and anonymized session IDs are written.
    # Cached tokens are included in input; reasoning tokens are included in output.
    with (out / "codex_usage.json").open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    for name, data in groups.items():
        with (out / f"{name}.csv").open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(data[0]))
            writer.writeheader()
            writer.writerows(data)
    print(json.dumps({"coverage": report["coverage"], "summary": summary,
                      "diagnostics": stats}, indent=2))
    print("Report saved to:", out.resolve())
    print("Share only codex_usage.json (or the CSVs), not the raw session files.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
