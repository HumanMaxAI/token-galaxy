#!/usr/bin/env python3
"""Merge DeepSeek platform usage exports with the local harness export.

DeepSeek models use the platform numbers up to the last exported day and local
records after it. On that last day, which may be half exported, the larger of
the two is used. Other models run through the harness always come from local
records. DeepSeek usage already present in the Claude Code export is subtracted
so it is not counted twice. Offline; standard library only.
"""
import argparse
import collections
import csv
import datetime as dt
from decimal import Decimal, InvalidOperation
import io
import json
import math
from pathlib import Path
import zipfile

AMOUNT_COLUMNS = (
    "start_time_iso",
    "model",
    "api_key",
    "project_id",
    "type",
    "price",
    "amount",
)
COST_COLUMNS = ("currency", "cost")
COST_DATE_COLUMNS = ("start_time_iso", "start_time", "date", "month")


class ExportError(Exception):
    """A DeepSeek platform export cannot be used (for example missing columns)."""


def _amount_texts(paths):
    for p in paths:
        if p.suffix == ".zip":
            with zipfile.ZipFile(p) as z:
                for n in z.namelist():
                    name = Path(n).name
                    if name.startswith("amount") and name.endswith(".csv"):
                        yield name, z.read(n).decode("utf-8-sig")
        elif p.is_dir():
            for f in sorted(p.glob("amount*.csv")):
                yield f.name, f.read_text(encoding="utf-8-sig")


def texts(paths):
    for _, text in _amount_texts(paths):
        yield text


def _cost_texts(paths):
    for p in paths:
        if p.suffix == ".zip":
            with zipfile.ZipFile(p) as z:
                for n in z.namelist():
                    name = Path(n).name
                    if name.startswith("cost") and name.endswith(".csv"):
                        yield name, z.read(n).decode("utf-8-sig")
        elif p.is_dir():
            for f in sorted(p.glob("cost*.csv")):
                yield f.name, f.read_text(encoding="utf-8-sig")


def cost_texts(paths):
    for _, text in _cost_texts(paths):
        yield text


def _check_header(fields, required, label, name):
    missing = [column for column in required if column not in fields]
    if missing:
        raise ExportError(
            f"DeepSeek platform {label} export ({name}) cannot be used: "
            f"missing required columns: {', '.join(missing)}"
        )


def _parse_amount(raw):
    text = str(raw).strip()
    if not text:
        return None
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return int(value)


def platform_rows_with_stats(paths):
    """Return valid platform token rows and the number of skipped bad rows."""
    best = collections.Counter()
    skipped_lines = 0
    for name, text in _amount_texts(paths):
        if not text.strip():
            continue
        reader = csv.DictReader(io.StringIO(text))
        fields = reader.fieldnames or []
        _check_header(fields, AMOUNT_COLUMNS, "amount", name)
        here = collections.Counter()
        for r in reader:
            if None in r or any(r.get(column) is None for column in AMOUNT_COLUMNS):
                skipped_lines += 1
                continue
            kind = r.get("type")
            if not isinstance(kind, str) or not kind.strip():
                skipped_lines += 1
                continue
            if not kind.endswith("_tokens"):
                continue
            start = r.get("start_time_iso")
            if not isinstance(start, str) or len(start) < 10:
                skipped_lines += 1
                continue
            try:
                dt.date.fromisoformat(start[:10])
            except ValueError:
                skipped_lines += 1
                continue
            model = r.get("model")
            if not isinstance(model, str) or not model.strip():
                skipped_lines += 1
                continue
            if _parse_amount(r.get("amount")) is None:
                skipped_lines += 1
                continue
            key = (
                r["start_time_iso"],
                r["model"],
                r["api_key"],
                r["project_id"],
                r["type"],
                r["price"],
                r["amount"],
            )
            here[key] += 1
        # The same row in two exports counts once.
        for k, n in here.items():
            best[k] = max(best[k], n)
    return best, skipped_lines


def platform_rows(paths):
    return platform_rows_with_stats(paths)[0]


def platform_days(best):
    days = collections.Counter()
    for (start, model, _, _, _, _, amount), n in best.items():
        days[(start[:10], model)] += int(float(amount)) * n
    return days


def platform(paths):
    return platform_days(platform_rows(paths))


def spend_summary_details(paths, paid):
    """Return spend rows, skipped bad cost rows, and whether cost data existed.

    A month with tokens but no valid USD cost row has ``usd`` None (unknown);
    0.0 always means the export recorded a real zero.
    """
    cost_rows = collections.Counter()
    skipped_lines = 0
    has_cost_data = False
    for name, text in _cost_texts(paths):
        if not text.strip():
            continue
        reader = csv.DictReader(io.StringIO(text))
        fields = reader.fieldnames or []
        missing = [column for column in COST_COLUMNS if column not in fields]
        if not any(column in fields for column in COST_DATE_COLUMNS):
            missing.append("/".join(COST_DATE_COLUMNS))
        if missing:
            raise ExportError(
                f"DeepSeek platform cost export ({name}) cannot be used: "
                f"missing required columns: {', '.join(missing)}"
            )
        here = collections.Counter()
        for r in reader:
            if None in r or any(r.get(column) is None for column in fields):
                skipped_lines += 1
                continue
            if (r.get("currency") or "").strip().upper() != "USD":
                continue
            raw_cost = r.get("cost")
            if raw_cost is None or not str(raw_cost).strip():
                skipped_lines += 1
                continue
            try:
                finite = Decimal(str(raw_cost).strip()).is_finite()
            except InvalidOperation:
                finite = False
            if not finite:
                skipped_lines += 1
                continue
            start = (
                r.get("start_time_iso")
                or r.get("start_time")
                or r.get("date")
                or r.get("month")
                or ""
            )
            month = str(start)[:7]
            if not (
                len(month) == 7
                and month[:4].isdigit()
                and month[4] == "-"
                and month[5:].isdigit()
            ):
                skipped_lines += 1
                continue
            here[tuple((k, r.get(k)) for k in fields)] += 1
            has_cost_data = True
        # The same cost row in a zip and an unpacked folder counts once.
        for k, n in here.items():
            cost_rows[k] = max(cost_rows[k], n)
    monthly_cost = collections.defaultdict(Decimal)
    for key, n in cost_rows.items():
        row = dict(key)
        start = (
            row.get("start_time_iso")
            or row.get("start_time")
            or row.get("date")
            or row.get("month")
            or ""
        )
        month = str(start)[:7]
        if not (
            len(month) == 7
            and month[:4].isdigit()
            and month[4] == "-"
            and month[5:].isdigit()
        ):
            continue
        try:
            monthly_cost[month] += Decimal(str(row.get("cost")).strip()) * n
        except InvalidOperation:
            continue
    monthly_tokens = collections.Counter()
    for (start, model, api_key, project_id, kind, price, amount), n in paid.items():
        if not str(kind).endswith("tokens"):
            continue
        month = str(start)[:7]
        try:
            value = int(float(amount))
        except (TypeError, ValueError, OverflowError):
            continue
        monthly_tokens[month] += value * n
    months = sorted(set(monthly_cost) | set(monthly_tokens))
    rows = [
        {
            "month": m,
            "usd": float(monthly_cost[m]) if m in monthly_cost else None,
            "tokens": int(monthly_tokens.get(m, 0)),
        }
        for m in months
    ]
    return rows, skipped_lines, has_cost_data


def spend_summary(paths, paid):
    return spend_summary_details(paths, paid)[0]


def is_deepseek(model):
    return model.startswith("deepseek")


def merge(paid_rows, local_rows, claude_rows):
    """Merge platform and local rows; return rows plus merge diagnostics."""
    paid = platform_days(paid_rows)
    if not paid:
        raise ValueError("No usage found in the platform exports.")
    last = max(d for d, _ in paid)
    mine = collections.Counter()
    for r in local_rows:
        mine[(r["date"], r["model"])] += r["total_tokens"]
    on_last = [sum(v for (d, m), v in c.items() if d == last and is_deepseek(m)) for c in (paid, mine)]
    use_local_last = on_last[1] > on_last[0]
    from_platform = lambda d: d < last or (d == last and not use_local_last)
    out = collections.Counter({k: v for k, v in paid.items() if from_platform(k[0])})
    for (d, m), v in mine.items():
        if not is_deepseek(m) or not from_platform(d):
            out[(d, m)] += v
    removed = 0
    for r in claude_rows:
        k = (r["date"], r["model"])
        if is_deepseek(k[1]) and from_platform(k[0]):
            cut = min(out[k], r["total_tokens"])
            out[k] -= cut
            removed += cut
    rows = [{"date": d, "provider": "deepseek", "model": m, "total_tokens": v}
            for (d, m), v in sorted(out.items()) if v > 0]
    return rows, paid, last, use_local_last, removed


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("exports", nargs="+", type=Path, help="usage_data_*.zip files or folders")
    ap.add_argument("--local", type=Path, default=Path("deepseek_usage.json"))
    ap.add_argument("--claude", type=Path, default=Path("claude_usage.json"))
    ap.add_argument("--out", type=Path, default=Path("deepseek_all_usage.json"))
    args = ap.parse_args()
    try:
        paid_rows = platform_rows(args.exports)
    except ExportError as error:
        raise SystemExit(str(error)) from error
    local = json.loads(args.local.read_text())
    try:
        rows, paid, last, use_local_last, removed = merge(
            paid_rows, local["daily_by_model"], json.loads(args.claude.read_text())["daily_by_model"]
        )
    except ValueError as error:
        raise SystemExit(str(error)) from error
    try:
        spend_rows = spend_summary(args.exports, paid_rows)
    except ExportError as error:
        raise SystemExit(str(error)) from error
    report = {"schema_version": 1, "agent": "deepseek", "timezone": local["timezone"],
              "coverage": {"from": rows[0]["date"], "to": rows[-1]["date"]},
              "summary": {"total_tokens": sum(r["total_tokens"] for r in rows)},
              "spend": spend_rows, "daily_by_model": rows}
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    args.out.chmod(0o600)
    print(json.dumps({"coverage": report["coverage"], **report["summary"], "platform_until": last,
                      "last_day_from": "local" if use_local_last else "platform",
                      "removed_as_claude_code": removed}))
    return 0


if __name__ == "__main__":
    main()
