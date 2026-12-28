#!/usr/bin/env python3
"""Offline Claude Code usage collector. Python 3.9+, standard library only.

Reads local assistant usage metadata, never exports messages or project paths.
No network, subprocesses, third-party modules, or credentials are required.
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

FIELDS = ("input_tokens", "uncached_input_tokens", "cached_input_tokens",
          "cache_creation_input_tokens", "output_tokens", "total_tokens")
IDENT = re.compile(r"^[A-Za-z0-9_.:-]{1,150}$")


def label(v):
    return v if isinstance(v, str) and IDENT.fullmatch(v) else "unknown"


def digest(v):
    return hashlib.sha256(("claude-code:" + str(v)).encode()).hexdigest()[:16]


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def usage(u):
    if not isinstance(u, dict):
        return None
    raw = count(u.get("input_tokens"))
    read = count(u.get("cache_read_input_tokens"))
    write = count(u.get("cache_creation_input_tokens"))
    output = count(u.get("output_tokens"))
    if raw is None and read is None and write is None and output is None:
        return None
    nested = u.get("cache_creation")
    split = [count(nested.get(k)) for k in ("ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens")] if isinstance(nested, dict) else []
    nested_total = sum(v for v in split if v is not None)
    recovered = nested_total > (write or 0)
    if recovered:
        write = nested_total
    missing = any(v is None for v in (raw, read, write, output))
    raw, read, write, output = (v or 0 for v in (raw, read, write, output))
    # Claude input_tokens excludes its cache read/write counters.
    # Normalize to Codex semantics: total input includes cache reads and writes.
    return {"input_tokens": raw + read + write,
            "uncached_input_tokens": raw,
            "cached_input_tokens": read,
            "cache_creation_input_tokens": write,
            "output_tokens": output,
            "total_tokens": raw + read + write + output}, missing, recovered


def files_in(roots):
    seen = set()
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        for directory, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = sorted(d for d in dirs if not (Path(directory)/d).is_symlink())
            for name in sorted(files):
                p = Path(directory)/name
                if not name.endswith(".jsonl") or p.is_symlink() or not p.is_file():
                    continue
                try:
                    st = p.stat()
                    identity = st.st_dev, st.st_ino
                except OSError:
                    continue
                if identity not in seen:
                    seen.add(identity)
                    yield p


def collect(roots, tz, *, include_sessions=True):
    stats = collections.Counter({k: 0 for k in (
        "files_found", "files_read", "unreadable_files", "invalid_lines",
        "assistant_usage_records", "duplicate_records", "conflicting_duplicates",
        "undated_records", "missing_identity_records", "zero_usage_records",
        "recovered_cache_write_records", "incomplete_events", "missing_model_events")})
    best = {}
    for path in files_in(roots):
        stats["files_found"] += 1
        try:
            with path.open("r", encoding="utf-8", errors="replace") as fp:
                for idx, line in enumerate(fp):
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        stats["invalid_lines"] += 1
                        continue
                    if not isinstance(obj, dict) or obj.get("type") != "assistant":
                        continue
                    message = obj.get("message")
                    if not isinstance(message, dict):
                        continue
                    parsed = usage(message.get("usage"))
                    if parsed is None:
                        continue
                    u, incomplete, recovered = parsed
                    stats["assistant_usage_records"] += 1
                    if recovered:
                        stats["recovered_cache_write_records"] += 1
                    if not u["total_tokens"]:
                        stats["zero_usage_records"] += 1
                        continue
                    ts = obj.get("timestamp") or message.get("timestamp")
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
                    mid = message.get("id")
                    rid = obj.get("requestId") or message.get("request_id")
                    if isinstance(mid, str) and mid:
                        # Message ID identifies assistant response; duplicated tool/text
                        # rows and copied subagent messages normally share this ID.
                        key = ("message", mid)
                    elif isinstance(rid, str) and rid:
                        key = ("request", rid)
                    else:
                        stats["missing_identity_records"] += 1
                        # Without IDs, cannot reliably deduplicate separate identical calls.
                        key = ("line", str(path), idx)
                    row = dict(date=date, model=label(message.get("model")),
                               provider="anthropic", agent="claude-code",
                               incomplete_events=int(incomplete), _hour=hour, **u)
                    if include_sessions:
                        sid = obj.get("sessionId") or path.stem
                        row["session"] = digest(sid)
                    old = best.get(key)
                    if old:
                        stats["duplicate_records"] += 1
                        if any(old[k] != row[k] for k in FIELDS):
                            stats["conflicting_duplicates"] += 1
                        # Prefer largest coherent snapshot; streaming snapshots can grow,
                        # and some duplicate rows incorrectly zero usage.
                        if (row["total_tokens"], row["output_tokens"], -row["incomplete_events"]) <= (old["total_tokens"], old["output_tokens"], -old["incomplete_events"]):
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
    return [dict(zip(keys, group), usage_events=len(rs),
                 sessions=len({r["session"] for r in rs}),
                 **{k: sum(r[k] for r in rs) for k in FIELDS},
                 reasoning_output_tokens=None,
                 incomplete_events=sum(r["incomplete_events"] for r in rs))
            for group, rs in sorted(groups.items())]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--claude-home", type=Path, help="Custom Claude config home (contains projects/)")
    parser.add_argument("--out", type=Path, default=Path.home()/"Desktop"/"claude_usage.json")
    parser.add_argument("--timezone", default="Asia/Singapore")
    args = parser.parse_args()
    homes = [args.claude_home.expanduser()] if args.claude_home else [
        Path(os.environ.get("CLAUDE_CONFIG_DIR", "~/.claude")).expanduser(),
        Path("~/.claude").expanduser(),
        Path(os.environ.get("XDG_CONFIG_HOME", "~/.config")).expanduser()/"claude"]
    roots = sorted({h/"projects" for h in homes})
    rows, stats = collect(roots, ZoneInfo(args.timezone))
    warning = unreadable_lines_warning("Claude Code", int(stats.get("invalid_lines", 0)), "invalid JSON")
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    warning = unreadable_files_warning("Claude Code", int(stats.get("unreadable_files", 0)))
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print(json.dumps({"status":"no_usage_records","diagnostics":stats},indent=2))
        return 1
    report = {"schema_version": 1, "agent":"claude-code", "timezone":args.timezone,
        "coverage":{"from":min(r["date"] for r in rows),"to":max(r["date"] for r in rows)},
        "summary":aggregate(rows)[0],
        "diagnostics":stats,
        "notes":["input_tokens includes cache read and cache creation tokens",
                 "cached_input_tokens counts cache reads only",
                 "reasoning_output_tokens not separately available; null means unknown",
                 "provider is nominal Claude Code source; custom gateway or model routing is not verified",
                 "usage is based on surviving local logs, not verified billing"],
        "daily":aggregate(rows,("date",)),
        "by_model":aggregate(rows,("provider","model")),
        "daily_by_model":aggregate(rows,("date","provider","model")),
        "by_session":aggregate(rows,("session",)),
        "daily_by_session_model":aggregate(rows,("date","provider","model","session")),
        "active_hours":sorted({r["_hour"] for r in rows})}
    dest=args.out.expanduser()
    dest.parent.mkdir(parents=True, exist_ok=True)
    # Atomic private file, cannot overwrite an existing symlink target.
    fd, tmp = tempfile.mkstemp(prefix=".claude-usage-",suffix=".json",dir=dest.parent)
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as f:
            json.dump(report,f,indent=2)
        os.replace(tmp,dest)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    print(json.dumps({"coverage":report["coverage"],"summary":report["summary"],
                      "diagnostics":stats},indent=2))
    print("Report saved:",dest)
    return 0


if __name__=="__main__":
    raise SystemExit(main())
