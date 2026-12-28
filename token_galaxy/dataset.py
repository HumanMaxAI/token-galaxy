"""Build the sanitized Token Galaxy dataset and optional Insights payload.

Only dates, model names, token counts, coverage and timezone are kept. The
result matches the plugin's normalized dataset shape (camelCase token fields),
so the shared Galaxy and Insights code can render it directly in memory.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Iterable, Mapping, Sequence

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def fnv1a64(text: str) -> str:
    value = 0xCBF29CE484222325
    for byte in text.encode("utf-8"):
        value ^= byte
        value = (value * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return f"{value:016x}"


def fingerprint_source(
    agent: str,
    timezone: str,
    coverage: Mapping[str, str],
    rows: Sequence[Mapping[str, object]],
) -> str:
    row_text = ";".join(
        f"{row['date']}|{row['model']}|{row['totalTokens']}" for row in rows
    )
    canonical = "\n".join(
        [
            "v1",
            agent,
            timezone,
            str(coverage["from"]),
            str(coverage["to"]),
            row_text,
        ]
    )
    return "src_" + fnv1a64(canonical)


def valid_date(value: object) -> str | None:
    if not isinstance(value, str) or not DATE_RE.fullmatch(value):
        return None
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        return None
    return value


def _model_name(value: object) -> str:
    if not isinstance(value, str):
        return "Unknown"
    name = value.strip()
    return name if name else "Unknown"


def normalize_rows(rows: Iterable[Mapping[str, object]]) -> list[dict[str, object]]:
    """Merge duplicate (date, model) rows and sort like the plugin importer."""
    combined: dict[tuple[str, str], int] = {}
    for row in rows:
        date = valid_date(row.get("date"))
        if date is None:
            continue
        model = _model_name(row.get("model"))
        raw_tokens = row.get("total_tokens", row.get("totalTokens", 0))
        if isinstance(raw_tokens, bool) or not isinstance(raw_tokens, int) or raw_tokens < 0:
            continue
        key = (date, model)
        combined[key] = combined.get(key, 0) + raw_tokens
    return [
        {"date": date, "model": model, "totalTokens": tokens}
        for (date, model), tokens in sorted(combined.items())
    ]


def build_source(
    agent: str, timezone: str, rows: Iterable[Mapping[str, object]]
) -> dict[str, object] | None:
    normalized = normalize_rows(rows)
    if not normalized:
        return None
    coverage = {
        "from": str(normalized[0]["date"]),
        "to": str(normalized[-1]["date"]),
    }
    source_id = fingerprint_source(agent, timezone, coverage, normalized)
    return {
        "sourceId": source_id,
        "agent": agent,
        "timezone": timezone,
        "coverage": coverage,
        "rows": normalized,
    }


def build_dataset(sources: Iterable[dict[str, object] | None]) -> dict[str, object]:
    return {"formatVersion": 1, "sources": [source for source in sources if source]}


def source_total(source: Mapping[str, object]) -> int:
    rows = source.get("rows") or []
    return sum(int(row["totalTokens"]) for row in rows)


def build_hours(active_hours: Iterable[str]) -> list[list[int]] | None:
    hours = [[0] * 24 for _ in range(7)]
    seen = set()
    for stamp in active_hours:
        if not isinstance(stamp, str) or stamp in seen:
            continue
        seen.add(stamp)
        try:
            date_text, hour_text = stamp.split("T", 1)
            day = dt.date.fromisoformat(date_text)
            hour = int(hour_text[:2])
        except (ValueError, IndexError):
            continue
        if 0 <= hour <= 23:
            hours[day.weekday()][hour] += 1
    return hours if any(any(row) for row in hours) else None


def build_tools(entries: Iterable[Mapping[str, object]]) -> list[dict[str, object]] | None:
    tools: list[dict[str, object]] = []
    for entry in entries:
        agent = entry.get("agent")
        values = [entry.get(key) for key in ("input", "cached", "output", "calls")]
        if not isinstance(agent, str) or not agent:
            continue
        if any(
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or value < 0
            for value in values
        ):
            continue
        input_tokens, cached, output, calls = values
        if input_tokens <= 0 or calls <= 0:
            continue
        tools.append(
            {
                "agent": agent,
                "input": int(input_tokens),
                "cached": int(cached),
                "output": int(output),
                "calls": int(calls),
            }
        )
    return tools or None


def build_spend(spend: Iterable[Mapping[str, object]]) -> list[dict[str, object]] | None:
    rows: list[dict[str, object]] = []
    for entry in spend:
        month = entry.get("month")
        usd = entry.get("usd")
        tokens = entry.get("tokens")
        if not isinstance(month, str) or not MONTH_RE.fullmatch(month):
            continue
        # None means the export has no cost data for this month.
        if (
            isinstance(usd, bool)
            or not isinstance(usd, (int, float, type(None)))
            or (usd is not None and usd < 0)
            or isinstance(tokens, bool)
            or not isinstance(tokens, (int, float))
            or tokens < 0
        ):
            continue
        rows.append(
            {"month": month, "usd": None if usd is None else float(usd), "tokens": int(tokens)}
        )
    return rows if any(row["usd"] is not None for row in rows) else None


def build_insights(
    *,
    active_hours: Iterable[str] = (),
    tools: Iterable[Mapping[str, object]] = (),
    spend: Iterable[Mapping[str, object]] = (),
) -> dict[str, object] | None:
    payload: dict[str, object] = {}
    hours = build_hours(active_hours)
    if hours is not None:
        payload["hours"] = hours
    tool_rows = build_tools(tools)
    if tool_rows is not None:
        payload["tools"] = tool_rows
    spend_rows = build_spend(spend)
    if spend_rows is not None:
        payload["spend"] = spend_rows
    return payload or None
