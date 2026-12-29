#!/usr/bin/env python3
"""Offline Google Antigravity CLI (agy) usage collector. Python 3.9+, standard library only.

Reads local transcript usage metadata under ~/.gemini/antigravity-cli/brain,
never exports messages, thinking, tool calls, or paths. No network, subprocesses,
third-party modules, or credentials are required.
"""
import argparse
import collections
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from zoneinfo import ZoneInfo

from .diagnostics import unreadable_files_warning, unreadable_lines_warning

FIELDS = (
    "input_tokens",
    "uncached_input_tokens",
    "cached_input_tokens",
    "cache_creation_input_tokens",
    "output_tokens",
    "total_tokens",
)
IDENT = re.compile(r"^[A-Za-z0-9_.:-]{1,150}$")


def label(v):
    return v if isinstance(v, str) and IDENT.fullmatch(v) else "unknown"


def provider_for(model):
    lower = model.lower() if isinstance(model, str) else ""
    if lower.startswith("gemini"):
        return "google"
    if lower.startswith("claude"):
        return "anthropic"
    if lower.startswith(("gpt", "codex")):
        return "openai"
    return "unknown"


def digest(v):
    return hashlib.sha256(("agy:" + str(v)).encode()).hexdigest()[:16]


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def usage(obj):
    if not isinstance(obj, dict):
        return None
    raw = count(obj.get("input_tokens"))
    read = count(obj.get("cache_read_tokens"))
    write = count(obj.get("cache_creation_tokens"))
    output = count(obj.get("output_tokens"))
    if raw is None and read is None and write is None and output is None:
        return None
    missing = any(v is None for v in (raw, read, output))
    raw, read, write, output = (v or 0 for v in (raw, read, write, output))
    # agy input_tokens excludes cache_read_tokens.
    # Normalize to Codex semantics: total input includes cache reads and writes.
    return (
        {
            "input_tokens": raw + read + write,
            "uncached_input_tokens": raw,
            "cached_input_tokens": read,
            "cache_creation_input_tokens": write,
            "output_tokens": output,
            "total_tokens": raw + read + write + output,
        },
        missing,
    )


def files_in(roots):
    seen = set()
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        try:
            children = sorted(root.iterdir())
        except OSError:
            continue
        for conv_dir in children:
            if conv_dir.is_symlink() or not conv_dir.is_dir():
                continue
            sys_gen = conv_dir / ".system_generated"
            if sys_gen.is_symlink() or not sys_gen.is_dir():
                continue
            logs_dir = sys_gen / "logs"
            if logs_dir.is_symlink() or not logs_dir.is_dir():
                continue
            compact = logs_dir / "transcript.jsonl"
            full = logs_dir / "transcript_full.jsonl"
            chosen = None
            if not compact.is_symlink() and compact.is_file():
                chosen = compact
            elif not full.is_symlink() and full.is_file():
                chosen = full
            if chosen is None:
                continue
            try:
                st = chosen.stat()
                identity = (st.st_dev, st.st_ino)
            except OSError:
                continue
            if identity not in seen:
                seen.add(identity)
                yield conv_dir.name, chosen


def collect(roots, tz, *, include_sessions=True):
    stats = collections.Counter(
        {
            k: 0
            for k in (
                "files_found",
                "files_read",
                "unreadable_files",
                "invalid_lines",
                "usage_records",
                "duplicate_records",
                "conflicting_duplicates",
                "undated_records",
                "zero_usage_records",
                "incomplete_events",
                "missing_model_events",
            )
        }
    )
    best = {}
    for conv_id, path in files_in(roots):
        stats["files_found"] += 1
        try:
            with path.open("r", encoding="utf-8", errors="replace") as fp:
                for idx, line in enumerate(fp):
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        stats["invalid_lines"] += 1
                        continue
                    if not isinstance(obj, dict):
                        continue
                    parsed = usage(obj)
                    if parsed is None:
                        continue
                    u, incomplete = parsed
                    stats["usage_records"] += 1
                    if not u["total_tokens"]:
                        stats["zero_usage_records"] += 1
                        continue
                    ts = obj.get("created_at")
                    try:
                        when = dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
                        if when.tzinfo is None:
                            raise ValueError("missing timezone")
                        local = when.astimezone(tz)
                        date = local.date().isoformat()
                        hour = local.strftime("%Y-%m-%dT%H")
                    except (ValueError, AttributeError, OverflowError):
                        stats["undated_records"] += 1
                        continue
                    rid = obj.get("response_id")
                    step_index = obj.get("step_index")
                    if isinstance(rid, str) and rid:
                        key = ("response", rid)
                    elif isinstance(step_index, int) and not isinstance(step_index, bool):
                        key = ("step", conv_id, step_index)
                    else:
                        key = ("line", str(path), idx)
                    model = label(obj.get("model"))
                    row = dict(
                        date=date,
                        model=model,
                        provider=provider_for(model),
                        agent="agy",
                        incomplete_events=int(incomplete),
                        _hour=hour,
                        **u,
                    )
                    if include_sessions:
                        row["session"] = digest(conv_id)
                    old = best.get(key)
                    if old:
                        stats["duplicate_records"] += 1
                        if any(old[k] != row[k] for k in FIELDS):
                            stats["conflicting_duplicates"] += 1
                        if (
                            row["total_tokens"],
                            row["output_tokens"],
                            -row["incomplete_events"],
                        ) <= (
                            old["total_tokens"],
                            old["output_tokens"],
                            -old["incomplete_events"],
                        ):
                            continue
                    best[key] = row
            stats["files_read"] += 1
        except OSError:
            stats["unreadable_files"] += 1
    rows = list(best.values())
    stats["incomplete_events"] = sum(r["incomplete_events"] for r in rows)
    stats["missing_model_events"] = sum(r["model"] == "unknown" for r in rows)
    return rows, dict(stats)


def aggregate(rows, keys=()):
    groups = collections.defaultdict(list)
    for r in rows:
        groups[tuple(r[k] for k in keys)].append(r)
    return [
        dict(
            zip(keys, group),
            usage_events=len(rs),
            sessions=len({r["session"] for r in rs}),
            **{k: sum(r[k] for r in rs) for k in FIELDS},
            reasoning_output_tokens=None,
            incomplete_events=sum(r["incomplete_events"] for r in rs),
        )
        for group, rs in sorted(groups.items())
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--agy-home",
        type=Path,
        help="Custom Antigravity CLI home (contains brain/)",
    )
    parser.add_argument("--out", type=Path, default=Path("agy_usage.json"))
    parser.add_argument("--timezone", default="Asia/Singapore")
    args = parser.parse_args()
    home = (
        args.agy_home.expanduser()
        if args.agy_home
        else Path(os.environ.get("AGY_HOME", "~/.gemini/antigravity-cli")).expanduser()
    )
    roots = [home / "brain"]
    rows, stats = collect(roots, ZoneInfo(args.timezone))
    warning = unreadable_lines_warning(
        "Antigravity", int(stats.get("invalid_lines", 0)), "invalid JSON"
    )
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    warning = unreadable_files_warning(
        "Antigravity", int(stats.get("unreadable_files", 0))
    )
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print(json.dumps({"status": "no_usage_records", "diagnostics": stats}, indent=2))
        return 1
    report = {
        "schema_version": 1,
        "agent": "agy",
        "timezone": args.timezone,
        "coverage": {
            "from": min(r["date"] for r in rows),
            "to": max(r["date"] for r in rows),
        },
        "summary": aggregate(rows)[0],
        "diagnostics": stats,
        "notes": [
            "input_tokens includes cache read and cache creation tokens",
            "cached_input_tokens counts cache reads only",
            "reasoning_output_tokens not separately available; null means unknown",
            "model is unknown for older transcripts and checkpoint steps without a model field",
            "usage is based on surviving local logs, not verified billing",
        ],
        "daily": aggregate(rows, ("date",)),
        "by_model": aggregate(rows, ("provider", "model")),
        "daily_by_model": aggregate(rows, ("date", "provider", "model")),
        "by_session": aggregate(rows, ("session",)),
        "daily_by_session_model": aggregate(rows, ("date", "provider", "model", "session")),
        "active_hours": sorted({r["_hour"] for r in rows}),
    }
    dest = args.out.expanduser()
    dest.parent.mkdir(parents=True, exist_ok=True)
    # Atomic private file, cannot overwrite an existing symlink target.
    fd, tmp = tempfile.mkstemp(prefix=".agy-usage-", suffix=".json", dir=dest.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
        os.replace(tmp, dest)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    print(
        json.dumps(
            {
                "coverage": report["coverage"],
                "summary": report["summary"],
                "diagnostics": stats,
            },
            indent=2,
        )
    )
    print("Report saved:", dest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
