#!/usr/bin/env python3
"""Offline OpenCode token usage collector. Python 3.9+, standard library only.

Reads usage counters, model names and times from OpenCode's local SQLite
databases (opened read-only) and older JSON message files. Never exports
messages, titles or paths. No network, subprocesses or credentials are used.
"""
import argparse
import collections
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
from zoneinfo import ZoneInfo

from .diagnostics import unreadable_files_warning, unreadable_lines_warning

FIELDS = ("input_tokens", "uncached_input_tokens", "cached_input_tokens",
          "cache_creation_input_tokens", "output_tokens",
          "reasoning_output_tokens", "total_tokens")
IDENT = re.compile(r"^[A-Za-z0-9_.:-]{1,150}$")
# Providers can be user-defined, so only well-known names are kept.
PROVIDERS = frozenset((
    "amazon-bedrock", "anthropic", "azure", "deepseek", "github-copilot",
    "google", "google-vertex", "groq", "mistral", "moonshotai", "openai",
    "opencode", "openrouter", "xai", "zai"))


def data_home():
    base = os.environ.get("XDG_DATA_HOME") or "~/.local/share"
    return Path(base).expanduser() / "opencode"


def digest(v):
    return hashlib.sha256(("opencode:" + str(v)).encode()).hexdigest()[:16]


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0


def model_label(v):
    # Router models look like "vendor/model"; keep the model part.
    name = v.rsplit("/", 1)[-1] if isinstance(v, str) else ""
    return name if IDENT.fullmatch(name) else "unknown"


def usage(tokens, *, v1):
    """Normalize one tokens object; input excludes cache reads and writes."""
    if not isinstance(tokens, dict):
        return None
    cache = tokens.get("cache") if isinstance(tokens.get("cache"), dict) else {}
    raw, read, write = count(tokens.get("input")), count(cache.get("read")), count(cache.get("write"))
    output, reasoning = count(tokens.get("output")), count(tokens.get("reasoning"))
    # Later v1 releases and v2 store reasoning beside output. Earlier v1
    # releases stored output with reasoning already inside it: there the total
    # matches without adding reasoning, or no total was recorded at all.
    prompt = raw + read + write
    total = count(tokens.get("total"))
    included = v1 and reasoning <= output and (not total or total == prompt + output)
    if not included:
        output += reasoning
    return {"input_tokens": prompt,
            "uncached_input_tokens": raw,
            "cached_input_tokens": read,
            "cache_creation_input_tokens": write,
            "output_tokens": output,
            "reasoning_output_tokens": reasoning,
            "total_tokens": prompt + output}


def db_files(home):
    """The default database, per-channel databases and $OPENCODE_DB."""
    found = []
    if home.is_dir() and not home.is_symlink():
        found = [p for pattern in ("opencode.db", "opencode-*.db") for p in sorted(home.glob(pattern))
                 if p.is_file() and not p.is_symlink()]
    custom = os.environ.get("OPENCODE_DB")
    if custom and custom != ":memory:":
        path = home / Path(custom).expanduser()
        if path.is_file():
            found.append(path)
    seen = set()
    for path in found:
        real = path.resolve()
        if real not in seen:
            seen.add(real)
            yield real


def json_files(home):
    """Message files written before OpenCode moved to SQLite."""
    root = home / "storage" / "message"
    if home.is_symlink() or not root.is_dir():
        return
    for directory, dirs, files in os.walk(root, followlinks=False):
        dirs.sort()
        for name in sorted(files):
            path = Path(directory) / name
            if name.endswith(".json") and not path.is_symlink():
                yield path


def read_db(path):
    """Return (v1, v2) lists of (session, created ms, data text)."""
    # Without a WAL file OpenCode is closed and the database is complete.
    # immutable then stops SQLite from leaving new -wal and -shm files behind.
    closed = not path.with_name(path.name + "-wal").exists()
    con = sqlite3.connect(path.as_uri() + ("?immutable=1" if closed else "?mode=ro"), uri=True)
    try:
        # One read transaction, so both tables come from the same snapshot.
        con.execute("BEGIN")
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        v1 = v2 = []
        if "message" in tables:
            v1 = con.execute("SELECT session_id, time_created, data FROM message").fetchall()
        if "session_message" in tables:
            v2 = con.execute("SELECT session_id, time_created, data FROM session_message"
                             " WHERE type IN ('assistant', 'compaction')").fetchall()
        return v1, v2
    finally:
        con.close()


def collect(home, tz, *, include_sessions=True):
    stats = collections.Counter({k: 0 for k in (
        "files_found", "files_read", "unreadable_files", "invalid_lines", "usage_events",
        "duplicate_events", "undated_events", "missing_model_events")})
    v1_rows, v2_rows = [], []
    for path in db_files(home):
        stats["files_found"] += 1
        try:
            old, new = read_db(path)
        except (sqlite3.Error, OSError):
            stats["unreadable_files"] += 1
            continue
        stats["files_read"] += 1
        v1_rows += old
        v2_rows += new
    for path in json_files(home):
        stats["files_found"] += 1
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            stats["unreadable_files"] += 1
            continue
        stats["files_read"] += 1
        v1_rows.append((path.parent.name, None, text))

    rows, seen = [], set()
    # OpenCode v2 imports v1 messages without their total and keeps the
    # originals, so v1 records go first and win.
    for v1, records in ((True, v1_rows), (False, v2_rows)):
        for session, created, text in records:
            try:
                data = json.loads(text)
            except (TypeError, ValueError):
                stats["invalid_lines"] += 1
                continue
            if not isinstance(data, dict) or (v1 and data.get("role") != "assistant"):
                continue
            u = usage(data.get("tokens"), v1=v1)
            if u is None or not u["total_tokens"]:
                continue
            if v1:
                raw_model, provider = data.get("modelID"), data.get("providerID")
            else:
                ref = data.get("model") if isinstance(data.get("model"), dict) else {}
                raw_model, provider = ref.get("id"), ref.get("providerID")
            if created is None:
                time = data.get("time")
                created = time.get("created") if isinstance(time, dict) else None
            try:
                local = dt.datetime.fromtimestamp(created / 1000, tz)
            except (TypeError, ValueError, OverflowError, OSError):
                stats["undated_events"] += 1
                continue
            # Forked sessions, the v2 import and copied databases repeat a call
            # under a new message ID or in another table, but keep its creation
            # time and counters.
            tokens = data["tokens"]
            cache = tokens.get("cache") if isinstance(tokens.get("cache"), dict) else {}
            key = (int(created), str(raw_model), count(tokens.get("input")),
                   count(tokens.get("output")), count(tokens.get("reasoning")),
                   count(cache.get("read")), count(cache.get("write")))
            if key in seen:
                stats["duplicate_events"] += 1
                continue
            seen.add(key)
            row = dict(date=local.date().isoformat(), model=model_label(raw_model),
                       provider=provider if provider in PROVIDERS else "other",
                       agent="opencode", _hour=local.strftime("%Y-%m-%dT%H"), **u)
            if include_sessions:
                row["session"] = digest(session)
            rows.append(row)
    stats["usage_events"] = len(rows)
    stats["missing_model_events"] = sum(r["model"] == "unknown" for r in rows)
    return rows, dict(stats)


def aggregate(rows, keys=()):
    groups = collections.defaultdict(list)
    for r in rows:
        groups[tuple(r[k] for k in keys)].append(r)
    return [dict(zip(keys, group), usage_events=len(rs),
                 sessions=len({r["session"] for r in rs}),
                 **{k: sum(r[k] for r in rs) for k in FIELDS})
            for group, rs in sorted(groups.items())]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--opencode-home", type=Path,
                        help="Custom OpenCode data folder (contains opencode.db)")
    parser.add_argument("--out", type=Path, default=Path("opencode_usage.json"))
    parser.add_argument("--timezone", default="Asia/Singapore")
    args = parser.parse_args()
    home = args.opencode_home.expanduser() if args.opencode_home else data_home()
    rows, stats = collect(home, ZoneInfo(args.timezone))
    for warning in (
        unreadable_lines_warning("OpenCode", stats["invalid_lines"], "invalid JSON"),
        unreadable_files_warning("OpenCode", stats["unreadable_files"]),
    ):
        if warning:
            print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print(json.dumps({"status": "no_usage_records", "diagnostics": stats}, indent=2))
        return 1
    report = {"schema_version": 1, "agent": "opencode", "timezone": args.timezone,
              "coverage": {"from": min(r["date"] for r in rows), "to": max(r["date"] for r in rows)},
              "summary": aggregate(rows)[0],
              "diagnostics": stats,
              "notes": ["input_tokens includes cache read and cache creation tokens",
                        "cached_input_tokens counts cache reads only",
                        "output_tokens includes reasoning tokens",
                        "provider is other unless it is a well-known provider name",
                        "usage is based on surviving local records, not verified billing"],
              "daily": aggregate(rows, ("date",)),
              "by_model": aggregate(rows, ("provider", "model")),
              "daily_by_model": aggregate(rows, ("date", "provider", "model")),
              "by_session": aggregate(rows, ("session",)),
              "daily_by_session_model": aggregate(rows, ("date", "provider", "model", "session")),
              "active_hours": sorted({r["_hour"] for r in rows})}
    dest = args.out.expanduser()
    dest.parent.mkdir(parents=True, exist_ok=True)
    # Atomic private file, cannot overwrite an existing symlink target.
    fd, tmp = tempfile.mkstemp(prefix=".opencode-usage-", suffix=".json", dir=dest.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
        os.replace(tmp, dest)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    print(json.dumps({k: report[k] for k in ("coverage", "summary", "diagnostics")}, indent=2))
    print("Report saved:", dest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
