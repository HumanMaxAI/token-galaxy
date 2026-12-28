"""Timezone helpers shared by the collectors and the standalone command."""

from __future__ import annotations

import datetime as dt
import os
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def valid_timezone(name: object) -> str | None:
    """Return a trimmed IANA timezone name when it is valid, else None."""
    if not isinstance(name, str):
        return None
    zone = name.strip()
    if not zone or len(zone) > 100:
        return None
    try:
        ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError):
        return None
    return zone


def system_timezone_name() -> str:
    """Best-effort IANA name for the current system timezone, falling back to UTC."""
    env_tz = os.environ.get("TZ", "").lstrip(":")
    valid = valid_timezone(env_tz)
    if valid:
        return valid

    try:
        resolved = Path("/etc/localtime").resolve()
        parts = resolved.parts
        if "zoneinfo" in parts:
            index = len(parts) - 1 - list(reversed(parts)).index("zoneinfo")
            valid = valid_timezone("/".join(parts[index + 1 :]))
            if valid:
                return valid
    except OSError:
        pass

    try:
        zone = Path("/etc/timezone").read_text(encoding="utf-8").strip()
        valid = valid_timezone(zone)
        if valid:
            return valid
    except OSError:
        pass

    local = dt.datetime.now().astimezone().tzinfo
    key = getattr(local, "key", None)
    valid = valid_timezone(key)
    if valid:
        return valid
    return "UTC"
