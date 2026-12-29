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
import secrets
import shutil
import signal
import sqlite3
import stat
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
COPY_PREFIX = "opencode-db-"
COPY_STAGE_PREFIX = ".token-galaxy-opencode-stage-"
COPY_MARKER = ".token-galaxy-opencode-copy"
COPY_MARKER_PREFIX = "token-galaxy-opencode-copy-v1"
_ACTIVE_COPY_DIRS = set()
_SIGNAL_PREVIOUS = {}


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


def _current_uid():
    getter = getattr(os, "getuid", None)
    if not callable(getter):
        return -1
    try:
        return int(getter())
    except OSError:
        return -1


def _write_copy_marker(directory: Path) -> None:
    marker = directory / COPY_MARKER
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(marker, flags, 0o600)
    try:
        payload = (
            f"{COPY_MARKER_PREFIX}\n"
            f"pid={os.getpid()}\n"
            f"uid={_current_uid()}\n"
        ).encode("utf-8")
        os.write(fd, payload)
    finally:
        os.close(fd)


def _read_copy_marker(directory: Path):
    """Return (pid, uid) only for a marked private copy owned by this user."""
    uid = _current_uid()
    try:
        directory_stat = directory.lstat()
        if stat.S_ISLNK(directory_stat.st_mode) or not stat.S_ISDIR(directory_stat.st_mode):
            return None
        if uid >= 0 and directory_stat.st_uid != uid:
            return None
        if not (
            directory.name.startswith(COPY_PREFIX)
            or directory.name.startswith(COPY_STAGE_PREFIX)
        ):
            return None
        marker = directory / COPY_MARKER
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(marker, flags)
        try:
            raw = os.read(fd, 257)
        finally:
            os.close(fd)
    except OSError:
        return None
    if len(raw) > 256:
        return None
    try:
        lines = raw.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        return None
    if len(lines) < 3 or lines[0] != COPY_MARKER_PREFIX:
        return None
    values = {}
    for line in lines[1:]:
        if "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
    try:
        pid = int(values["pid"])
        marker_uid = int(values["uid"])
    except (KeyError, ValueError):
        return None
    if pid <= 0:
        return None
    if uid >= 0 and marker_uid != uid:
        return None
    return pid, marker_uid


def _remove_owned_copy_dir(directory: Path, *, require_marker: bool) -> bool:
    try:
        info = directory.lstat()
    except OSError:
        return False
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        return False
    uid = _current_uid()
    if uid >= 0 and info.st_uid != uid:
        return False
    if not (
        directory.name.startswith(COPY_PREFIX)
        or directory.name.startswith(COPY_STAGE_PREFIX)
    ):
        return False
    if require_marker and _read_copy_marker(directory) is None:
        return False
    try:
        shutil.rmtree(directory)
        return True
    except OSError:
        return False


def _pid_is_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if pid == os.getpid():
        return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True


def _cleanup_active_copy_dirs() -> None:
    for directory in list(_ACTIVE_COPY_DIRS):
        if _remove_owned_copy_dir(directory, require_marker=False):
            _ACTIVE_COPY_DIRS.discard(directory)
        else:
            try:
                if not directory.exists():
                    _ACTIVE_COPY_DIRS.discard(directory)
            except OSError:
                _ACTIVE_COPY_DIRS.discard(directory)


def _cleanup_stale_copy_dirs() -> None:
    """Remove dead marked copies left by an earlier killed process.

    Active copies belonging to another live process (or this process) are
    left alone; directories without our exact marker are never touched.
    """
    try:
        entries = list(os.scandir(tempfile.gettempdir()))
    except OSError:
        return
    for entry in entries:
        if not (
            entry.name.startswith(COPY_PREFIX)
            or entry.name.startswith(COPY_STAGE_PREFIX)
        ):
            continue
        try:
            if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                continue
        except OSError:
            continue
        directory = Path(entry.path)
        marker = _read_copy_marker(directory)
        if marker is None:
            continue
        pid, _marker_uid = marker
        if _pid_is_alive(pid):
            continue
        _remove_owned_copy_dir(directory, require_marker=True)


def _copy_signal_handler(signum, _frame) -> None:
    _cleanup_active_copy_dirs()
    try:
        signal.signal(signum, signal.SIG_DFL)
    except (OSError, ValueError):
        pass
    try:
        os.kill(os.getpid(), signum)
    except OSError:
        os._exit(128 + signum)


def _install_copy_signal_handlers():
    saved = {}
    for name in ("SIGTERM", "SIGHUP"):
        signum = getattr(signal, name, None)
        if signum is None:
            continue
        try:
            previous = signal.getsignal(signum)
            if previous == signal.SIG_IGN:
                continue
            signal.signal(signum, _copy_signal_handler)
        except (OSError, ValueError):
            continue
        saved[signum] = previous
        _SIGNAL_PREVIOUS[signum] = previous
    return saved


def _restore_copy_signal_handlers(saved) -> None:
    for signum, previous in saved.items():
        try:
            if signal.getsignal(signum) == _copy_signal_handler:
                signal.signal(signum, previous)
        except (OSError, ValueError):
            pass
        _SIGNAL_PREVIOUS.pop(signum, None)


def _create_marked_copy_dir() -> Path:
    """Create the private copy dir with its marker before it becomes visible
    under the opencode-db-* name, so even SIGKILL leaves a marked directory."""
    tmp_root = Path(tempfile.gettempdir())
    staging = Path(tempfile.mkdtemp(prefix=COPY_STAGE_PREFIX, dir=tmp_root))
    _ACTIVE_COPY_DIRS.add(staging)
    try:
        os.chmod(staging, 0o700)
        _write_copy_marker(staging)
        final = None
        for _ in range(100):
            candidate = tmp_root / f"{COPY_PREFIX}{secrets.token_hex(8)}"
            if not candidate.exists():
                final = candidate
                break
        if final is None:
            raise OSError("could not allocate temporary copy directory")
        _ACTIVE_COPY_DIRS.add(final)
        os.rename(staging, final)
        _ACTIVE_COPY_DIRS.discard(staging)
        return final
    except BaseException:
        _ACTIVE_COPY_DIRS.discard(staging)
        _remove_owned_copy_dir(staging, require_marker=False)
        _ACTIVE_COPY_DIRS.discard(staging)
        raise


def read_db(path):
    """Return (v1, v2) lists of (session, created ms, data text).

    The database and any non-symlink ``-wal`` / ``-shm`` siblings are copied into a
    private temporary directory and opened there. Opening the original in place can
    create new ``-shm`` / ``-wal`` files next to the user's database, and a read-only
    open that cannot use the WAL can miss rows that exist only in the WAL.
    """
    if path.is_symlink() or not path.is_file():
        raise OSError("not a regular database file")
    _cleanup_stale_copy_dirs()
    saved_signals = _install_copy_signal_handlers()
    tmp_path = None
    con = None
    try:
        tmp_path = _create_marked_copy_dir()
        copy_path = tmp_path / "opencode.db"
        shutil.copyfile(path, copy_path, follow_symlinks=False)
        for suffix in ("-wal", "-shm"):
            sibling = Path(str(path) + suffix)
            if sibling.is_symlink() or not sibling.is_file():
                continue
            shutil.copyfile(sibling, Path(str(copy_path) + suffix), follow_symlinks=False)
        con = sqlite3.connect(copy_path.resolve().as_uri() + "?mode=ro", uri=True)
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
        if con is not None:
            try:
                con.close()
            except sqlite3.Error:
                pass
        if tmp_path is not None:
            _ACTIVE_COPY_DIRS.discard(tmp_path)
            _remove_owned_copy_dir(tmp_path, require_marker=False)
        _restore_copy_signal_handlers(saved_signals)


def collect(home, tz, *, include_sessions=True):
    _cleanup_stale_copy_dirs()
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
