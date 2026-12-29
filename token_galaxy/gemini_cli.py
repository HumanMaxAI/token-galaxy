#!/usr/bin/env python3
"""Offline Gemini CLI usage collector. Python 3.9+, standard library only.

Reads local chat session metadata under ~/.gemini/tmp/*/chats/ (.json main and
subagent chats plus append-only .jsonl chats), never exports message content,
thoughts text, tool calls, project names, or paths. No network, subprocesses,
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
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
)
IDENT = re.compile(r"^[A-Za-z0-9_.:-]{1,150}$")


def label(v):
    return v if isinstance(v, str) and IDENT.fullmatch(v) else "unknown"


def provider_for(model):
    lower = model.lower() if isinstance(model, str) else ""
    if lower.startswith("gemini"):
        return "google"
    return "unknown"


def digest(v):
    return hashlib.sha256(("gemini-cli:" + str(v)).encode()).hexdigest()[:16]


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def usage(tok):
    if not isinstance(tok, dict):
        return None
    inp = count(tok.get("input"))
    cached = count(tok.get("cached"))
    out = count(tok.get("output"))
    thoughts = count(tok.get("thoughts"))
    tool = count(tok.get("tool"))
    total_raw = count(tok.get("total"))
    if all(v is None for v in (inp, cached, out, thoughts, tool, total_raw)):
        return None
    missing = any(v is None for v in (inp, cached, out, total_raw))
    inp_v = inp or 0
    cached_v = cached or 0
    out_v = out or 0
    thoughts_v = thoughts or 0
    tool_v = tool or 0
    # Gemini CLI input already includes cached tokens.
    # Published total is input + output + thoughts + tool.
    # Tool tokens are request-side, so they join input. Thoughts stay in output.
    # The grand total does not change.
    norm_input = inp_v + tool_v
    norm_output = out_v + thoughts_v
    computed_total = norm_input + norm_output
    norm_total = total_raw if (total_raw is not None and total_raw >= computed_total) else computed_total
    return (
        {
            "input_tokens": norm_input,
            "cached_input_tokens": cached_v,
            "output_tokens": norm_output,
            "reasoning_output_tokens": thoughts_v,
            "total_tokens": norm_total,
        },
        missing,
    )


def files_in(roots):
    seen = set()
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        try:
            projects = sorted(root.iterdir())
        except OSError:
            continue
        for project_dir in projects:
            if project_dir.is_symlink() or not project_dir.is_dir():
                continue
            chats_dir = project_dir / "chats"
            if chats_dir.is_symlink() or not chats_dir.is_dir():
                continue
            for directory, dirs, files in os.walk(chats_dir, followlinks=False):
                dirs[:] = sorted(d for d in dirs if not (Path(directory) / d).is_symlink())
                for name in sorted(files):
                    if name == "logs.json" or not name.endswith((".json", ".jsonl")):
                        continue
                    path = Path(directory) / name
                    if path.is_symlink() or not path.is_file():
                        continue
                    try:
                        st = path.stat()
                        identity = (st.st_dev, st.st_ino)
                    except OSError:
                        continue
                    if identity not in seen:
                        seen.add(identity)
                        yield path


def _record_message(best, stats, path, idx, session_id, msg, tz, include_sessions):
    if not isinstance(msg, dict):
        return
    parsed = usage(msg.get("tokens"))
    if parsed is None:
        return
    u, incomplete = parsed
    stats["usage_records"] += 1
    if not u["total_tokens"]:
        stats["zero_usage_records"] += 1
        return
    ts = msg.get("timestamp")
    try:
        when = dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if when.tzinfo is None:
            raise ValueError("missing timezone")
        local = when.astimezone(tz)
        date = local.date().isoformat()
        hour = local.strftime("%Y-%m-%dT%H")
    except (ValueError, AttributeError, OverflowError):
        stats["undated_records"] += 1
        return
    mid = msg.get("id")
    if isinstance(mid, str) and mid:
        key = ("message", mid)
    else:
        key = ("line", str(path), idx)
    model = label(msg.get("model"))
    row = dict(
        date=date,
        model=model,
        provider=provider_for(model),
        agent="gemini-cli",
        incomplete_events=int(incomplete),
        _hour=hour,
        **u,
    )
    if include_sessions:
        row["session"] = digest(session_id)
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
            return
    best[key] = row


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
    for path in files_in(roots):
        stats["files_found"] += 1
        try:
            if path.suffix == ".jsonl":
                session_id = path.stem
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
                        if isinstance(obj.get("sessionId"), str) and obj["sessionId"]:
                            session_id = obj["sessionId"]
                        if isinstance(obj.get("tokens"), dict):
                            _record_message(
                                best, stats, path, idx, session_id, obj, tz, include_sessions
                            )
            else:
                raw = path.read_text(encoding="utf-8", errors="replace")
                try:
                    obj = json.loads(raw)
                except ValueError:
                    stats["invalid_lines"] += 1
                    stats["files_read"] += 1
                    continue
                if isinstance(obj, dict):
                    session_id = (
                        obj["sessionId"]
                        if isinstance(obj.get("sessionId"), str) and obj["sessionId"]
                        else path.stem
                    )
                    messages = obj.get("messages")
                    if isinstance(messages, list):
                        for idx, msg in enumerate(messages):
                            _record_message(
                                best, stats, path, idx, session_id, msg, tz, include_sessions
                            )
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
            incomplete_events=sum(r["incomplete_events"] for r in rs),
        )
        for group, rs in sorted(groups.items())
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--gemini-home",
        type=Path,
        help="Custom Gemini CLI home (contains tmp/*/chats/)",
    )
    parser.add_argument("--out", type=Path, default=Path("gemini_cli_usage.json"))
    parser.add_argument("--timezone", default="Asia/Singapore")
    args = parser.parse_args()
    home = (
        args.gemini_home.expanduser()
        if args.gemini_home
        else Path(os.environ.get("GEMINI_CLI_HOME", "~/.gemini")).expanduser()
    )
    roots = [home / "tmp"]
    rows, stats = collect(roots, ZoneInfo(args.timezone))
    warning = unreadable_lines_warning(
        "Gemini CLI", int(stats.get("invalid_lines", 0)), "invalid JSON"
    )
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    warning = unreadable_files_warning(
        "Gemini CLI", int(stats.get("unreadable_files", 0))
    )
    if warning:
        print(f"Warning: {warning}", file=sys.stderr)
    if not rows:
        print(json.dumps({"status": "no_usage_records", "diagnostics": stats}, indent=2))
        return 1
    report = {
        "schema_version": 1,
        "agent": "gemini-cli",
        "timezone": args.timezone,
        "coverage": {
            "from": min(r["date"] for r in rows),
            "to": max(r["date"] for r in rows),
        },
        "summary": aggregate(rows)[0],
        "diagnostics": stats,
        "notes": [
            "input_tokens includes cached tokens and tool tokens",
            "output_tokens includes reasoning_output_tokens (thoughts)",
            "duplicate message IDs in append-only .jsonl logs are deduplicated keeping the largest snapshot",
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
    fd, tmp = tempfile.mkstemp(prefix=".gemini-cli-usage-", suffix=".json", dir=dest.parent)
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
