#!/usr/bin/env python3
"""Offline DeepSeek Harness token usage exporter. Python 3.9+, standard library
plus the local zstd program.

Reads only usage counters, model names and times from ~/.dsh/sessions. Never
exports messages, titles or paths. No network or credentials are used.
"""
import argparse
import collections
import datetime as dt
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
from zoneinfo import ZoneInfo

from .diagnostics import unreadable_files_warning, unreadable_lines_warning

FIELDS = ("input_tokens", "cached_input_tokens", "output_tokens", "total_tokens")
IDENT = re.compile(r"^[A-Za-z0-9_.:-]{1,150}$")


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0


def lines(path):
    if path.suffix != ".zstd":
        with path.open(encoding="utf-8", errors="replace") as fp:
            yield from fp
        return
    with subprocess.Popen([shutil.which("zstd"), "-dcq"], stdin=path.open("rb"),
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          encoding="utf-8", errors="replace") as proc:
        yield from proc.stdout


def collect(root, tz, *, allow_missing_zstd=False):
    stats = collections.Counter(files_found=0, invalid_lines=0, usage_events=0,
                                duplicate_events=0)
    rows, seen = [], set()
    files = [p for pat in ("*.jsonl", "*.jsonl.zstd") for p in root.rglob(pat) if p.is_file()]
    compressed_missing = any(p.suffix == ".zstd" for p in files) and not shutil.which("zstd")
    if compressed_missing and not allow_missing_zstd:
        raise SystemExit("Install zstd first: brew install zstd")
    for path in sorted(files):
        stats["files_found"] += 1
        if compressed_missing and path.suffix == ".zstd":
            stats["compressed_files_skipped"] += 1
            continue
        try:
            for line in lines(path):
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    stats["invalid_lines"] += 1
                    continue
                data = obj.get("data") if isinstance(obj, dict) else None
                if not isinstance(data, dict) or not isinstance(data.get("usage"), dict):
                    continue
                u, when = data["usage"], obj.get("time")
                source = (data.get("message") or {}).get("source") or {}
                model = source.get("model") or data.get("model")
                read, write = count(u.get("cacheReadTokens")), count(u.get("cacheWriteTokens"))
                fresh, out = count(u.get("inputTokens")), count(u.get("outputTokens"))
                total = count(u.get("totalTokens")) or fresh + read + write + out
                if not total or not isinstance(when, (int, float)):
                    continue
                # Older copies of a session and forked sessions repeat the same step.
                key = (when, model, fresh, read, write, out)
                if key in seen:
                    stats["duplicate_events"] += 1
                    continue
                seen.add(key)
                stats["usage_events"] += 1
                model = model.rsplit("/", 1)[-1] if isinstance(model, str) else "unknown"
                local = dt.datetime.fromtimestamp(when / 1000, tz)
                rows.append({"date": local.date().isoformat(),
                             "_hour": local.strftime("%Y-%m-%dT%H"),
                             "model": model if IDENT.fullmatch(model) else "unknown",
                             "input_tokens": fresh + read + write, "cached_input_tokens": read,
                             "output_tokens": out, "total_tokens": total})
        except OSError:
            stats["unreadable_files"] = stats.get("unreadable_files", 0) + 1
            continue
    return rows, dict(stats)


def aggregate(rows, keys):
    groups = collections.defaultdict(collections.Counter)
    for r in rows:
        g = groups[tuple(r[k] for k in keys)]
        g["usage_events"] += 1
        for f in FIELDS:
            g[f] += r[f]
    return [dict(zip(keys, k), **v) for k, v in sorted(groups.items())]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dsh-home", type=Path, default=Path("~/.dsh"))
    ap.add_argument("--out", type=Path, default=Path("deepseek_usage.json"))
    ap.add_argument("--timezone", default="Asia/Singapore")
    args = ap.parse_args()
    if not shutil.which("zstd"):
        raise SystemExit("Install zstd first: brew install zstd")
    rows, stats = collect(args.dsh_home.expanduser() / "sessions", ZoneInfo(args.timezone))
    warning = unreadable_lines_warning("DeepSeek Harness", int(stats.get("invalid_lines", 0)), "invalid JSON")
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    warning = unreadable_files_warning("DeepSeek Harness", int(stats.get("unreadable_files", 0)))
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print("No usage records were found.")
        return 1
    report = {"schema_version": 1, "agent": "deepseek", "timezone": args.timezone,
              "coverage": {"from": min(r["date"] for r in rows), "to": max(r["date"] for r in rows)},
              "summary": aggregate(rows, ())[0], "diagnostics": stats,
              "active_hours": sorted({r["_hour"] for r in rows}),
              "daily_by_model": [dict(r, provider="deepseek") for r in aggregate(rows, ("date", "model"))]}
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    args.out.chmod(0o600)
    print(json.dumps({k: report[k] for k in ("coverage", "summary", "diagnostics")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
