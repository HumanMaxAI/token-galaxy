"""Command line entry point for the offline standalone Token Galaxy page."""

from __future__ import annotations

import argparse
from pathlib import Path
import sys
import webbrowser

from .html import TemplateError, render_html, write_html_atomic
from .standalone import SourceInputError, collect_all
from .timeutil import system_timezone_name, valid_timezone

PRIVACY_NOTICE = "The file contains your real usage and costs. Check before sharing."


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="token-galaxy",
        description=(
            "Generate one offline HTML page (Galaxy and Insights) from local Claude Code, "
            "Codex, DeepSeek Harness, OpenCode, Antigravity (agy) and Gemini CLI usage records "
            "plus optional Cursor CSV or DeepSeek platform exports. No network requests are made."
        ),
    )
    parser.add_argument(
        "--cursor",
        action="append",
        nargs="+",
        type=Path,
        metavar="FILE",
        help="Cursor dashboard usage CSV file(s). Can be repeated.",
    )
    parser.add_argument(
        "--deepseek-export",
        action="append",
        nargs="+",
        type=Path,
        dest="deepseek_exports",
        metavar="PATH",
        help="DeepSeek platform usage_data_*.zip file(s) or folders. Can be repeated.",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        metavar="FILE",
        help="Output HTML path (default: ./token-galaxy.html).",
    )
    parser.add_argument(
        "--timezone",
        default=None,
        metavar="ZONE",
        help="IANA timezone for local times (default: system timezone).",
    )
    parser.add_argument(
        "--no-open",
        action="store_true",
        help="Write the HTML file but do not open it in the default browser.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.timezone is None:
        timezone_name = system_timezone_name()
    else:
        timezone_name = valid_timezone(args.timezone)
        if timezone_name is None:
            print(f"token-galaxy: invalid timezone: {args.timezone!r}", file=sys.stderr)
            return 2

    cursor_files = [path for group in (args.cursor or []) for path in group]
    deepseek_exports = [
        path for group in (args.deepseek_exports or []) for path in group
    ]

    try:
        collection = collect_all(
            timezone_name,
            cursor_files=cursor_files,
            deepseek_exports=deepseek_exports,
        )
    except SourceInputError as error:
        print(f"token-galaxy: {error}", file=sys.stderr)
        return 1

    for status in collection.statuses:
        print(status.line())
    for warning in collection.warnings:
        print(f"Warning: {warning}", file=sys.stderr)

    if not collection.has_data:
        print(
            "No usage records were found; searched: "
            + "; ".join(collection.searched)
            + ". Cursor CSV needs --cursor FILE... and DeepSeek platform exports need "
            "--deepseek-export PATH.... No file was written.",
            file=sys.stderr,
        )
        return 1

    try:
        document = render_html(collection.payload)
    except TemplateError as error:
        print(f"token-galaxy: {error}", file=sys.stderr)
        return 1

    out = args.out.expanduser() if args.out is not None else Path.cwd() / "token-galaxy.html"
    try:
        destination = write_html_atomic(document, out)
    except OSError as error:
        print(
            f"token-galaxy: could not write {out.name}: {error}. "
            "Existing file was left unchanged.",
            file=sys.stderr,
        )
        return 1

    print(f"Generated: {destination}")
    print(PRIVACY_NOTICE)
    if not args.no_open:
        try:
            webbrowser.open(destination.resolve().as_uri())
        except Exception:
            # A headless machine may have no browser; the file is already written.
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
