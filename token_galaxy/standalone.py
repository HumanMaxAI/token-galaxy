"""Collect local and exported usage into one in-memory dataset."""

from __future__ import annotations

from dataclasses import dataclass, field
import os
from pathlib import Path
import zipfile
from zoneinfo import ZoneInfo

from . import agy, claude, codex, cursor, deepseek_harness, deepseek_platform, gemini_cli, opencode
from .dataset import build_dataset, build_insights, build_source, source_total
from .diagnostics import unreadable_files_warning, unreadable_lines_warning


class SourceInputError(Exception):
    """An explicit --cursor or --deepseek-export input could not be read."""


@dataclass
class SourceStatus:
    name: str
    found: bool
    date_from: str | None = None
    date_to: str | None = None
    total: int | None = None
    note: str | None = None

    def line(self) -> str:
        if self.found:
            return (
                f"{self.name}: {self.date_from}..{self.date_to}, "
                f"total {self.total} tokens"
            )
        suffix = self.note or "not found, skipped"
        return f"{self.name}: {suffix}"


@dataclass
class Collection:
    payload: dict[str, object]
    statuses: list[SourceStatus] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    searched: list[str] = field(default_factory=list)

    @property
    def sources(self) -> list[dict[str, object]]:
        dataset = self.payload.get("dataset")
        if isinstance(dataset, dict):
            value = dataset.get("sources")
            if isinstance(value, list):
                return value
        return []

    @property
    def has_data(self) -> bool:
        return bool(self.sources)


def _script_daily(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    """Aggregate collector rows by date and model with the script's total field."""
    totals: dict[tuple[str, str], int] = {}
    for row in rows:
        date = row.get("date")
        model = row.get("model")
        tokens = row.get("total_tokens")
        if not isinstance(date, str) or not isinstance(model, str):
            continue
        if isinstance(tokens, bool) or not isinstance(tokens, int) or tokens < 0:
            continue
        name = model.strip() or "Unknown"
        totals[(date, name)] = totals.get((date, name), 0) + tokens
    return [
        {"date": date, "model": model, "total_tokens": tokens}
        for (date, model), tokens in sorted(totals.items())
    ]


def _range_and_total(rows: list[dict[str, object]]) -> tuple[str, str, int] | None:
    dates = [row["date"] for row in rows if isinstance(row.get("date"), str)]
    if not dates:
        return None
    total = sum(
        int(row["total_tokens"])
        for row in rows
        if isinstance(row.get("total_tokens"), int)
        and not isinstance(row.get("total_tokens"), bool)
    )
    return min(dates), max(dates), total


def _tool_entry(
    agent: str, rows: list[dict[str, object]], input_key: str, cached_key: str, output_key: str
) -> dict[str, object] | None:
    if not rows:
        return None
    def total(key: str) -> int:
        return sum(
            row[key]
            for row in rows
            if isinstance(row.get(key), int) and not isinstance(row.get(key), bool) and row[key] >= 0
        )
    return {
        "agent": agent,
        "input": total(input_key),
        "cached": total(cached_key),
        "output": total(output_key),
        "calls": len(rows),
    }


def _claude_roots() -> list[Path]:
    homes = [
        Path(os.environ.get("CLAUDE_CONFIG_DIR", "~/.claude")).expanduser(),
        Path("~/.claude").expanduser(),
        Path(os.environ.get("XDG_CONFIG_HOME", "~/.config")).expanduser() / "claude",
    ]
    return sorted({home / "projects" for home in homes})


def _agy_roots() -> list[Path]:
    home = Path(os.environ.get("AGY_HOME", "~/.gemini/antigravity-cli")).expanduser()
    return [home / "brain"]


def _gemini_cli_roots() -> list[Path]:
    home = Path(os.environ.get("GEMINI_CLI_HOME", "~/.gemini")).expanduser()
    return [home / "tmp"]


def _validated_export_paths(paths: list[Path]) -> list[Path]:
    checked: list[Path] = []
    for path in paths:
        expanded = path.expanduser()
        if not expanded.exists():
            raise SourceInputError(f"DeepSeek export path not found: {expanded.name}")
        if expanded.is_dir() or (expanded.is_file() and expanded.suffix == ".zip"):
            checked.append(expanded)
        else:
            raise SourceInputError(
                f"DeepSeek export must be a usage_data_*.zip file or folder: {expanded.name}"
            )
    return checked


def collect_all(
    timezone_name: str,
    *,
    cursor_files: list[Path],
    deepseek_exports: list[Path],
) -> Collection:
    tz = ZoneInfo(timezone_name)
    statuses: list[SourceStatus] = []
    warnings: list[str] = []
    sources: list[dict[str, object] | None] = []
    active_hours: set[str] = set()
    tools: list[dict[str, object]] = []
    spend: list[dict[str, object]] = []

    searched = [
        "Claude Code ($CLAUDE_CONFIG_DIR or ~/.claude projects)",
        "Codex ($CODEX_HOME or ~/.codex sessions and archived_sessions)",
        "DeepSeek Harness (~/.dsh sessions)",
        "OpenCode ($XDG_DATA_HOME or ~/.local/share opencode databases)",
        "Antigravity ($AGY_HOME or ~/.gemini/antigravity-cli brain and conversations)",
        "Gemini CLI ($GEMINI_CLI_HOME or ~/.gemini tmp/*/chats)",
    ]

    # Claude Code
    claude_rows, claude_stats = claude.collect(_claude_roots(), tz, include_sessions=False)
    for warning in (
        unreadable_lines_warning("Claude Code", int(claude_stats.get("invalid_lines", 0)), "invalid JSON"),
        unreadable_files_warning("Claude Code", int(claude_stats.get("unreadable_files", 0))),
    ):
        if warning:
            warnings.append(warning)
    claude_daily = _script_daily(claude_rows)
    claude_info = _range_and_total(claude_daily)
    claude_source = None
    if claude_info:
        start, end, total = claude_info
        statuses.append(SourceStatus("Claude Code", True, start, end, total))
        claude_source = build_source("claude-code", timezone_name, claude_daily)
        sources.append(claude_source)
        active_hours.update(
            row["_hour"] for row in claude_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "Claude Code", claude_rows, "input_tokens", "cached_input_tokens", "output_tokens"
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("Claude Code", False))

    # Codex
    codex_home = Path(os.environ.get("CODEX_HOME", "~/.codex")).expanduser()
    codex_rows, codex_stats = codex.collect(codex_home, tz, allow_missing_zstd=True)
    for warning in (
        unreadable_lines_warning("Codex", int(codex_stats.get("invalid_lines", 0)), "invalid JSON"),
        unreadable_files_warning("Codex", int(codex_stats.get("unreadable_files", 0))),
    ):
        if warning:
            warnings.append(warning)
    skipped = int(codex_stats.get("compressed_files_skipped", 0))
    if skipped:
        warnings.append(
            f"Codex: skipped {skipped} compressed .jsonl.zst file(s) because zstd is not "
            "installed; install zstd (for example: brew install zstd) and run again to "
            "include them. The totals exclude these compressed files."
        )
    codex_daily = _script_daily(codex_rows)
    codex_info = _range_and_total(codex_daily)
    if codex_info:
        start, end, total = codex_info
        statuses.append(SourceStatus("Codex", True, start, end, total))
        sources.append(build_source("codex", timezone_name, codex_daily))
        active_hours.update(
            row["_hour"] for row in codex_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "Codex", codex_rows, "input_tokens", "cached_input_tokens", "output_tokens"
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("Codex", False))

    # DeepSeek Harness (local records)
    dsh_root = Path.home() / ".dsh" / "sessions"
    dsh_rows, dsh_stats = deepseek_harness.collect(
        dsh_root, tz, allow_missing_zstd=True
    )
    for warning in (
        unreadable_lines_warning(
            "DeepSeek Harness", int(dsh_stats.get("invalid_lines", 0)), "invalid JSON"
        ),
        unreadable_files_warning(
            "DeepSeek Harness", int(dsh_stats.get("unreadable_files", 0))
        ),
    ):
        if warning:
            warnings.append(warning)
    dsh_skipped = int(dsh_stats.get("compressed_files_skipped", 0))
    if dsh_skipped:
        warnings.append(
            f"DeepSeek Harness: skipped {dsh_skipped} compressed .jsonl.zstd file(s) "
            "because zstd is not installed; install zstd (for example: brew install zstd) "
            "and run again to include them. The totals exclude these compressed files."
        )
    dsh_daily = _script_daily(dsh_rows)
    dsh_info = _range_and_total(dsh_daily)
    if dsh_info:
        start, end, total = dsh_info
        statuses.append(SourceStatus("DeepSeek Harness", True, start, end, total))
        active_hours.update(
            row["_hour"] for row in dsh_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "DeepSeek Harness",
            dsh_rows,
            "input_tokens",
            "cached_input_tokens",
            "output_tokens",
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("DeepSeek Harness", False))

    # OpenCode (local records)
    opencode_rows, opencode_stats = opencode.collect(
        opencode.data_home(), tz, include_sessions=False
    )
    for warning in (
        unreadable_lines_warning(
            "OpenCode", int(opencode_stats.get("invalid_lines", 0)), "invalid JSON"
        ),
        unreadable_files_warning(
            "OpenCode", int(opencode_stats.get("unreadable_files", 0))
        ),
    ):
        if warning:
            warnings.append(warning)
    opencode_daily = _script_daily(opencode_rows)
    opencode_info = _range_and_total(opencode_daily)
    if opencode_info:
        start, end, total = opencode_info
        statuses.append(SourceStatus("OpenCode", True, start, end, total))
        sources.append(build_source("opencode", timezone_name, opencode_daily))
        active_hours.update(
            row["_hour"] for row in opencode_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "OpenCode", opencode_rows, "input_tokens", "cached_input_tokens", "output_tokens"
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("OpenCode", False))
    # Calls OpenCode made directly to DeepSeek are also in the platform export.
    opencode_deepseek = _script_daily(
        [row for row in opencode_rows if row["provider"] == "deepseek"]
    )

    # DeepSeek platform exports merge with the local harness records.
    if deepseek_exports:
        exports = _validated_export_paths(deepseek_exports)
        try:
            paid_rows, amount_skipped = deepseek_platform.platform_rows_with_stats(exports)
            paid = deepseek_platform.platform_days(paid_rows)
        except deepseek_platform.ExportError as error:
            raise SourceInputError(str(error)) from error
        except (
            OSError,
            zipfile.BadZipFile,
            KeyError,
            UnicodeDecodeError,
            ValueError,
            AttributeError,
            TypeError,
            OverflowError,
        ) as error:
            raise SourceInputError(f"Could not read DeepSeek platform export: {error}") from error
        warning = unreadable_lines_warning(
            "DeepSeek platform", amount_skipped, "amount CSV"
        )
        if warning:
            warnings.append(warning)
        try:
            spend_rows, cost_skipped, has_cost_data = deepseek_platform.spend_summary_details(
                exports, paid_rows
            )
        except deepseek_platform.ExportError as error:
            raise SourceInputError(str(error)) from error
        except (
            OSError,
            zipfile.BadZipFile,
            KeyError,
            UnicodeDecodeError,
            ValueError,
            AttributeError,
            TypeError,
            OverflowError,
        ) as error:
            raise SourceInputError(f"Could not read DeepSeek platform cost export: {error}") from error
        warning = unreadable_lines_warning(
            "DeepSeek platform", cost_skipped, "cost CSV"
        )
        if warning:
            warnings.append(warning)
        if paid:
            platform_dates = sorted({day for day, _ in paid})
            platform_total = sum(paid.values())
            statuses.append(
                SourceStatus(
                    "DeepSeek platform",
                    True,
                    platform_dates[0],
                    platform_dates[-1],
                    platform_total,
                )
            )
            try:
                merged, _, _, _, _ = deepseek_platform.merge(
                    paid_rows,
                    [{k: row[k] for k in ("date", "model", "total_tokens")} for row in dsh_daily],
                    [
                        {k: row[k] for k in ("date", "model", "total_tokens")}
                        for row in claude_daily + opencode_deepseek
                    ],
                )
            except ValueError as error:
                raise SourceInputError(str(error)) from error
            spend = spend_rows if has_cost_data else []
            merged_source = build_source("deepseek", timezone_name, merged)
            if merged_source:
                total = source_total(merged_source)
                statuses.append(
                    SourceStatus(
                        "DeepSeek (combined)",
                        True,
                        str(merged_source["coverage"]["from"]),
                        str(merged_source["coverage"]["to"]),
                        total,
                    )
                )
                sources.append(merged_source)
        else:
            statuses.append(
                SourceStatus(
                    "DeepSeek platform",
                    False,
                    note="no usage found, skipped",
                )
            )
            if dsh_info:
                sources.append(build_source("deepseek", timezone_name, dsh_daily))

    elif dsh_info:
        sources.append(build_source("deepseek", timezone_name, dsh_daily))

    # Antigravity CLI (local records)
    agy_rows, agy_stats = agy.collect(_agy_roots(), tz, include_sessions=False)
    for warning in (
        unreadable_lines_warning(
            "Antigravity", int(agy_stats.get("invalid_lines", 0)), "invalid JSON"
        ),
        unreadable_files_warning(
            "Antigravity", int(agy_stats.get("unreadable_files", 0))
        ),
    ):
        if warning:
            warnings.append(warning)
    agy_daily = _script_daily(agy_rows)
    agy_info = _range_and_total(agy_daily)
    if agy_info:
        start, end, total = agy_info
        statuses.append(SourceStatus("Antigravity", True, start, end, total))
        sources.append(build_source("agy", timezone_name, agy_daily))
        active_hours.update(
            row["_hour"] for row in agy_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "Antigravity", agy_rows, "input_tokens", "cached_input_tokens", "output_tokens"
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("Antigravity", False))

    # Gemini CLI (local records)
    gemini_rows, gemini_stats = gemini_cli.collect(
        _gemini_cli_roots(), tz, include_sessions=False
    )
    for warning in (
        unreadable_lines_warning(
            "Gemini CLI", int(gemini_stats.get("invalid_lines", 0)), "invalid JSON"
        ),
        unreadable_files_warning(
            "Gemini CLI", int(gemini_stats.get("unreadable_files", 0))
        ),
    ):
        if warning:
            warnings.append(warning)
    gemini_daily = _script_daily(gemini_rows)
    gemini_info = _range_and_total(gemini_daily)
    if gemini_info:
        start, end, total = gemini_info
        statuses.append(SourceStatus("Gemini CLI", True, start, end, total))
        sources.append(build_source("gemini-cli", timezone_name, gemini_daily))
        active_hours.update(
            row["_hour"] for row in gemini_rows if isinstance(row.get("_hour"), str)
        )
        tool = _tool_entry(
            "Gemini CLI",
            gemini_rows,
            "input_tokens",
            "cached_input_tokens",
            "output_tokens",
        )
        if tool:
            tools.append(tool)
    else:
        statuses.append(SourceStatus("Gemini CLI", False))

    # Cursor CSV exports (explicit flag only).
    if cursor_files:
        try:
            days, cursor_hours, cursor_skipped = cursor.convert(cursor_files, tz)
        except cursor.SourceError as error:
            warning = unreadable_lines_warning(
                "Cursor", int(getattr(error, "skipped_lines", 0)), "malformed CSV"
            )
            if warning:
                warnings.append(warning)
            if str(error) == "No token usage found in these files.":
                statuses.append(
                    SourceStatus(
                        "Cursor",
                        False,
                        note="no token usage found in these files, skipped",
                    )
                )
            else:
                raise SourceInputError(str(error)) from error
        else:
            warning = unreadable_lines_warning("Cursor", cursor_skipped, "malformed CSV")
            if warning:
                warnings.append(warning)
            cursor_rows = [
                {"date": date, "model": model, "total_tokens": total}
                for (date, model), total in sorted(days.items())
            ]
            start = cursor_rows[0]["date"]
            end = cursor_rows[-1]["date"]
            total = sum(int(row["total_tokens"]) for row in cursor_rows)
            statuses.append(SourceStatus("Cursor", True, start, end, total))
            sources.append(build_source("cursor", timezone_name, cursor_rows))
            active_hours.update(cursor_hours)

    dataset = build_dataset(sources)
    insights = build_insights(active_hours=active_hours, tools=tools, spend=spend)
    payload: dict[str, object] = {"dataset": dataset}
    if insights is not None:
        payload["insights"] = insights
    return Collection(
        payload=payload,
        statuses=statuses,
        warnings=warnings,
        searched=searched,
    )
