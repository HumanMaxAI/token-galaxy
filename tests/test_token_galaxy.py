from __future__ import annotations

import json
import os
from pathlib import Path
import re
import html as html_std
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from token_galaxy import html as html_module  # noqa: E402

CLAUDE_LINES = [
    {
        "type": "assistant",
        "timestamp": "2026-04-05T10:00:00Z",
        "sessionId": "sess-secret-1",
        "requestId": "req-1",
        "message": {
            "id": "msg-1",
            "content": "SECRET_CONVERSATION_TEXT",
            "model": "claude-sonnet-4-6",
            "usage": {
                "input_tokens": 100,
                "cache_read_input_tokens": 50,
                "cache_creation_input_tokens": 20,
                "output_tokens": 30,
            },
        },
    },
    {
        "type": "assistant",
        "timestamp": "2026-04-06T10:00:00Z",
        "sessionId": "sess-secret-1",
        "requestId": "req-2",
        "message": {
            "id": "msg-2",
            "model": "claude-opus-4-7",
            "usage": {
                "input_tokens": 100,
                "cache_read_input_tokens": 50,
                "cache_creation_input_tokens": 20,
                "output_tokens": 30,
            },
        },
    },
]

CODEX_LINES = [
    {
        "type": "session_meta",
        "timestamp": "2026-04-05T10:00:00Z",
        "payload": {
            "id": "codex-sess-1",
            "model": "gpt-6.1-sol",
            "model_provider": "openai",
        },
    },
    {
        "type": "event_msg",
        "timestamp": "2026-04-05T10:00:00Z",
        "payload": {
            "type": "token_count",
            "info": {
                "total_token_usage": {
                    "input_tokens": 100,
                    "cached_input_tokens": 10,
                    "output_tokens": 20,
                    "reasoning_output_tokens": 5,
                    "total_tokens": 120,
                },
                "last_token_usage": {
                    "input_tokens": 100,
                    "cached_input_tokens": 10,
                    "output_tokens": 20,
                    "reasoning_output_tokens": 5,
                    "total_tokens": 120,
                },
            },
        },
    },
    {
        "type": "event_msg",
        "timestamp": "2026-04-06T10:00:00Z",
        "payload": {
            "type": "token_count",
            "info": {
                "total_token_usage": {
                    "input_tokens": 200,
                    "cached_input_tokens": 20,
                    "output_tokens": 40,
                    "reasoning_output_tokens": 10,
                    "total_tokens": 240,
                },
                "last_token_usage": {
                    "input_tokens": 100,
                    "cached_input_tokens": 10,
                    "output_tokens": 20,
                    "reasoning_output_tokens": 5,
                    "total_tokens": 120,
                },
            },
        },
    },
]

DSH_LINES = [
    {
        "time": 1775383200000,
        "data": {
            "usage": {
                "inputTokens": 100,
                "cacheReadTokens": 20,
                "cacheWriteTokens": 10,
                "outputTokens": 30,
                "totalTokens": 160,
            },
            "message": {"source": {"model": "deepseek/deepseek-flash"}},
        },
    },
    {
        "time": 1775469600000,
        "data": {
            "usage": {
                "inputTokens": 50,
                "cacheReadTokens": 5,
                "cacheWriteTokens": 0,
                "outputTokens": 15,
                "totalTokens": 70,
            },
            "message": {"source": {"model": "deepseek/deepseek-v4-pro"}},
        },
    },
]

CURSOR_CSV = (
    "Date,Model,Total Tokens,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens\n"
    "2026-04-05,claude-4.6-opus,1000,100,200,300,400\n"
    "2026-04-05,claude-4.6-opus,1000,100,200,300,400\n"
    "2026-04-06,grok-4.7-high-fast,500,50,100,150,200\n"
)

AMOUNT_CSV = (
    "start_time_iso,model,api_key,project_id,type,price,amount,currency\n"
    "2026-04-05,deepseek-v4-flash,k1,p1,input_tokens,0.5,200,USD\n"
    "2026-04-05,deepseek-v4-flash,k1,p1,output_tokens,1.0,100,USD\n"
    "2026-04-06,deepseek-v4-pro,k1,p1,input_tokens,1.0,100,USD\n"
)

COST_CSV = (
    "start_time_iso,model,api_key,project_id,currency,cost\n"
    "2026-04-05,deepseek-v4-flash,k1,p1,USD,1.25\n"
    "2026-04-06,deepseek-v4-pro,k1,p1,USD,2.50\n"
)


def write_lines(path: Path, lines: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "".join(json.dumps(line) + "\n" for line in lines), encoding="utf-8"
    )


def add_claude(home: Path) -> None:
    write_lines(home / ".claude" / "projects" / "project-x-secret" / "s.jsonl", CLAUDE_LINES)


def add_codex(home: Path) -> None:
    write_lines(home / ".codex" / "sessions" / "a.jsonl", CODEX_LINES)


def add_dsh(home: Path) -> None:
    write_lines(home / ".dsh" / "sessions" / "sub" / "a.jsonl", DSH_LINES)


def clean_env(home: Path, path: str | None = None, extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {
        "HOME": str(home),
        "PATH": path if path is not None else os.environ.get("PATH", ""),
        "PYTHONPATH": str(ROOT),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }
    if extra:
        env.update(extra)
    return env


def run_cli(
    home: Path,
    args: list[str],
    *,
    cwd: Path | None = None,
    path: str | None = None,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "token_galaxy", *args],
        cwd=cwd or ROOT,
        env=clean_env(home, path, extra_env),
        text=True,
        capture_output=True,
        timeout=60,
    )


def run_script(script: str, args: list[str], home: Path, *, cwd: Path, path: str | None = None):
    return subprocess.run(
        [sys.executable, str(ROOT / "scripts" / script), *args],
        cwd=cwd,
        env=clean_env(home, path),
        text=True,
        capture_output=True,
        timeout=60,
    )


def embedded_payload(html_text: str) -> tuple[str, dict]:
    match = re.search(
        r'<script id="tg-data" type="application/json">(.*?)</script>',
        html_text,
        re.S,
    )
    assert match is not None
    raw = match.group(1)
    return raw, json.loads(raw)


class StandaloneCliTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.home = self.root / "home"
        self.home.mkdir()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_only_claude_home_generates_page_and_skips_other_sources(self) -> None:
        add_claude(self.home)
        out = self.root / "page.html"
        result = run_cli(
            self.home, ["--out", str(out), "--no-open", "--timezone", "UTC"]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Claude Code: 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("Codex: not found, skipped", result.stdout)
        self.assertIn("DeepSeek Harness: not found, skipped", result.stdout)
        self.assertIn(
            "The file contains your real usage and costs. Check before sharing.",
            result.stdout,
        )
        self.assertTrue(result.stdout.isascii())
        self.assertTrue(out.exists())
        self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o600)

        text = out.read_text(encoding="utf-8")
        self.assertIn("default-src 'none'", text)
        self.assertIn("connect-src 'none'", text)
        self.assertNotIn("http://", text)
        self.assertNotIn("https://", text)
        self.assertNotIn("<link", text)
        self.assertNotIn("Import JSON", text)
        self.assertNotIn("Clear data", text)
        self.assertNotIn("__TOKEN_GALAXY_EMBEDDED_DATA__", text)
        self.assertNotIn("sess-secret-1", text)
        self.assertNotIn("msg-1", text)
        self.assertNotIn("SECRET_CONVERSATION_TEXT", text)
        self.assertNotIn("project-x-secret", text)
        self.assertNotIn("sess-secret-1", result.stdout)

        raw, payload = embedded_payload(text)
        self.assertNotIn("<", raw)
        dataset = payload["dataset"]
        self.assertEqual(len(dataset["sources"]), 1)
        source = dataset["sources"][0]
        self.assertEqual(source["agent"], "claude-code")
        self.assertEqual(source["timezone"], "UTC")
        self.assertEqual(sum(row["totalTokens"] for row in source["rows"]), 400)
        self.assertEqual([row["model"] for row in source["rows"]], [
            "claude-sonnet-4-6",
            "claude-opus-4-7",
        ])
        # 2026-04-05 and 2026-04-06 are Sunday and Monday at 10:00 UTC.
        hours = payload["insights"]["hours"]
        self.assertEqual(hours[6][10], 1)
        self.assertEqual(hours[0][10], 1)

    def test_no_records_is_nonzero_explains_sources_and_keeps_old_file(self) -> None:
        existing = self.root / "existing.html"
        existing.write_text("OLD", encoding="utf-8")
        result = run_cli(
            self.home,
            ["--out", str(existing), "--no-open", "--timezone", "UTC"],
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(existing.read_text(encoding="utf-8"), "OLD")
        for name in ("Claude Code", "Codex", "DeepSeek Harness"):
            self.assertIn(name, result.stdout)
        self.assertIn("searched", result.stderr)
        self.assertIn("Claude Code", result.stderr)
        self.assertIn("Codex", result.stderr)
        self.assertIn("DeepSeek Harness", result.stderr)
        self.assertIn("No file was written", result.stderr)

        empty_cwd = self.root / "empty-cwd"
        empty_cwd.mkdir()
        default_result = run_cli(
            self.home, ["--no-open", "--timezone", "UTC"], cwd=empty_cwd
        )
        self.assertNotEqual(default_result.returncode, 0)
        self.assertFalse((empty_cwd / "token-galaxy.html").exists())

    def test_missing_zstd_warns_and_still_generates_from_other_records(self) -> None:
        add_codex(self.home)
        add_dsh(self.home)
        (self.home / ".codex" / "sessions" / "old.jsonl.zst").write_bytes(b"x")
        (self.home / ".dsh" / "sessions" / "old.jsonl.zstd").write_bytes(b"x")
        empty_bin = self.root / "empty-bin"
        empty_bin.mkdir()
        out = self.root / "page.html"
        result = run_cli(
            self.home,
            ["--out", str(out), "--no-open", "--timezone", "UTC"],
            path=str(empty_bin),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("skipped 1 compressed .jsonl.zst", result.stderr)
        self.assertIn("skipped 1 compressed .jsonl.zstd", result.stderr)
        self.assertIn("brew install zstd", result.stderr)
        self.assertNotIn("Warning:", result.stdout)
        self.assertTrue(out.exists())
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        totals = {
            source["agent"]: sum(row["totalTokens"] for row in source["rows"])
            for source in payload["dataset"]["sources"]
        }
        self.assertEqual(totals, {"codex": 240, "deepseek": 230})

    def test_malicious_model_name_is_escaped_in_embedded_json(self) -> None:
        export_dir = self.root / "export"
        export_dir.mkdir()
        evil = "</script><img src=x onerror=window.__pwned=1>&"
        (export_dir / "amount.csv").write_text(
            "start_time_iso,model,api_key,project_id,type,price,amount,currency\n"
            f"2026-04-05,{evil},k1,p1,input_tokens,0.5,100,USD\n",
            encoding="utf-8",
        )
        out = self.root / "page.html"
        result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(export_dir),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        text = out.read_text(encoding="utf-8")
        raw, payload = embedded_payload(text)
        self.assertNotIn("<", raw)
        self.assertNotIn(">", raw)
        self.assertEqual(payload["dataset"]["sources"][0]["rows"][0]["model"], evil)
        # Only the two static closing script tags from the template exist.
        self.assertEqual(text.count("</script>"), 2)

    def test_all_sources_merge_and_insights_match_expected_numbers(self) -> None:
        add_claude(self.home)
        add_codex(self.home)
        add_dsh(self.home)
        cursor_csv = self.root / "cursor.csv"
        cursor_csv.write_text(CURSOR_CSV, encoding="utf-8")
        export_dir = self.root / "export"
        export_dir.mkdir()
        (export_dir / "amount-2026-04-04_2026-05-04.csv").write_text(
            AMOUNT_CSV, encoding="utf-8"
        )
        (export_dir / "cost-2026-04-04_2026-05-04.csv").write_text(
            COST_CSV, encoding="utf-8"
        )
        out = self.root / "page.html"
        result = run_cli(
            self.home,
            [
                "--cursor",
                str(cursor_csv),
                "--deepseek-export",
                str(export_dir),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Claude Code: 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("Codex: 2026-04-05..2026-04-06, total 240 tokens", result.stdout)
        self.assertIn("DeepSeek platform: 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("DeepSeek (combined): 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("Cursor: 2026-04-04..2026-04-05, total 2500 tokens", result.stdout)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        totals = {
            source["agent"]: sum(row["totalTokens"] for row in source["rows"])
            for source in payload["dataset"]["sources"]
        }
        self.assertEqual(
            totals, {"claude-code": 400, "codex": 240, "deepseek": 400, "cursor": 2500}
        )
        insights = payload["insights"]
        self.assertEqual(insights["spend"], [{"month": "2026-04", "usd": 3.75, "tokens": 400}])
        self.assertEqual(
            [tool["agent"] for tool in insights["tools"]],
            ["Claude Code", "Codex", "DeepSeek Harness"],
        )
        self.assertEqual(
            insights["tools"][0],
            {"agent": "Claude Code", "input": 340, "cached": 100, "output": 60, "calls": 2},
        )
        self.assertGreater(sum(sum(row) for row in insights["hours"]), 0)

    def test_zip_deepseek_export_and_invalid_timezone(self) -> None:
        export_zip = self.root / "usage_data.zip"
        with zipfile.ZipFile(export_zip, "w") as archive:
            archive.writestr("usage/amount.csv", AMOUNT_CSV)
            archive.writestr("usage/cost.csv", COST_CSV)
        out = self.root / "page.html"
        result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(export_zip),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        self.assertEqual(
            sum(row["totalTokens"] for row in payload["dataset"]["sources"][0]["rows"]),
            400,
        )
        bad = run_cli(
            self.home, ["--out", str(out), "--no-open", "--timezone", "Not/AZone"]
        )
        self.assertEqual(bad.returncode, 2)
        self.assertIn("invalid timezone", bad.stderr)

    def test_default_timezone_uses_system_timezone(self) -> None:
        add_claude(self.home)
        out = self.root / "page.html"
        result = run_cli(
            self.home,
            ["--out", str(out), "--no-open"],
            extra_env={"TZ": "Asia/Tokyo"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        self.assertEqual(payload["dataset"]["sources"][0]["timezone"], "Asia/Tokyo")

    def test_local_bad_json_lines_warn_but_keep_good_rows(self) -> None:
        valid_claude = {
            "type": "assistant",
            "timestamp": "2026-01-01T00:00:00Z",
            "sessionId": "synthetic-session",
            "requestId": "synthetic-request",
            "message": {
                "id": "synthetic-message",
                "model": "claude-opus-4-7",
                "usage": {"input_tokens": 1000, "output_tokens": 0},
            },
        }
        valid_codex = [
            {
                "type": "session_meta",
                "timestamp": "2026-01-01T00:00:00Z",
                "payload": {
                    "id": "synthetic-codex",
                    "model": "gpt-6.1-sol",
                    "model_provider": "openai",
                },
            },
            {
                "type": "event_msg",
                "timestamp": "2026-01-01T00:00:00Z",
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": {
                            "input_tokens": 1000,
                            "cached_input_tokens": 0,
                            "output_tokens": 0,
                            "reasoning_output_tokens": 0,
                            "total_tokens": 1000,
                        },
                        "last_token_usage": {
                            "input_tokens": 1000,
                            "cached_input_tokens": 0,
                            "output_tokens": 0,
                            "reasoning_output_tokens": 0,
                            "total_tokens": 1000,
                        },
                    },
                },
            },
        ]
        valid_dsh = {
            "time": 1767225600000,
            "data": {
                "usage": {
                    "inputTokens": 1000,
                    "cacheReadTokens": 0,
                    "cacheWriteTokens": 0,
                    "outputTokens": 0,
                    "totalTokens": 1000,
                },
                "message": {"source": {"model": "deepseek-flash"}},
            },
        }
        truncated = '{"type":"assistant","timestamp":"2026-01-01T00:00:00Z","message":{"usage":{"input_tokens":'
        garbage = "not json at all"
        cases = [
            (
                "Claude Code",
                lambda home: write_lines(
                    home / ".claude" / "projects" / "p" / "s.jsonl", [valid_claude]
                ),
                lambda home: home / ".claude" / "projects" / "p" / "s.jsonl",
            ),
            (
                "Codex",
                lambda home: write_lines(
                    home / ".codex" / "sessions" / "s.jsonl", valid_codex
                ),
                lambda home: home / ".codex" / "sessions" / "s.jsonl",
            ),
            (
                "DeepSeek Harness",
                lambda home: write_lines(
                    home / ".dsh" / "sessions" / "s.jsonl", [valid_dsh]
                ),
                lambda home: home / ".dsh" / "sessions" / "s.jsonl",
            ),
        ]
        for index, (source, setup, path_getter) in enumerate(cases):
            home = self.root / f"bad-lines-{index}"
            setup(home)
            path = path_getter(home)
            path.write_text(
                path.read_text(encoding="utf-8") + truncated + "\n" + garbage + "\n",
                encoding="utf-8",
            )
            out = self.root / f"bad-lines-{index}.html"
            result = run_cli(
                home, ["--out", str(out), "--no-open", "--timezone", "UTC"]
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(f"{source}: 2026-01-01..2026-01-01, total 1000 tokens", result.stdout)
            self.assertNotIn("Warning:", result.stdout)
            self.assertIn(
                f"Warning: {source}: skipped 2 unreadable lines (invalid JSON); totals exclude them.",
                result.stderr,
            )
            self.assertNotIn("Traceback", result.stderr)
            self.assertNotIn("not json at all", result.stderr)
            self.assertNotIn(str(home), result.stderr)
            _, payload = embedded_payload(out.read_text(encoding="utf-8"))
            total = sum(
                row["totalTokens"]
                for source_data in payload["dataset"]["sources"]
                for row in source_data["rows"]
            )
            self.assertEqual(total, 1000, source)

        # A growing log whose final line is still being written is counted,
        # still succeeds (exit 0), and keeps the complete earlier rows.
        home = self.root / "in-progress-log"
        claude = home / ".claude" / "projects" / "p" / "s.jsonl"
        write_lines(claude, [valid_claude])
        with claude.open("a", encoding="utf-8") as handle:
            handle.write(truncated)
        out = self.root / "in-progress.html"
        result = run_cli(home, ["--out", str(out), "--no-open", "--timezone", "UTC"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("skipped 1 unreadable line (invalid JSON)", result.stderr)
        self.assertIn("total 1000 tokens", result.stdout)

    def test_all_bad_local_lines_are_treated_as_no_records(self) -> None:
        home = self.root / "all-bad-home"
        claude = home / ".claude" / "projects" / "p" / "s.jsonl"
        claude.parent.mkdir(parents=True)
        claude.write_text("not json\n{\"type\":\"assistant\"", encoding="utf-8")
        existing = self.root / "existing-all-bad.html"
        existing.write_text("OLD", encoding="utf-8")
        result = run_cli(
            home, ["--out", str(existing), "--no-open", "--timezone", "UTC"]
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(existing.read_text(encoding="utf-8"), "OLD")
        self.assertIn("Claude Code: skipped 2 unreadable lines", result.stderr)
        self.assertIn("No usage records were found", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_cursor_truncated_and_malformed_rows_are_skipped_whole(self) -> None:
        csv_path = self.root / "mixed.csv"
        csv_path.write_text(
            "Date,Model,Total Tokens,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens\n"
            "2026-01-01T00:00:00Z,claude-4.6-opus,1000,0,500,250,250\n"
            "2026-01-02T00:00:00Z,claude-4.6-opus,700,0,300\n"
            "this is not a csv row\n",
            encoding="utf-8",
        )
        out = self.root / "cursor-mixed.html"
        result = run_cli(
            self.home,
            [
                "--cursor",
                str(csv_path),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Cursor: 2026-01-01..2026-01-01, total 1000 tokens", result.stdout)
        self.assertNotIn("Warning:", result.stdout)
        self.assertIn(
            "Warning: Cursor: skipped 2 unreadable lines (malformed CSV); totals exclude them.",
            result.stderr,
        )
        self.assertNotIn("this is not a csv row", result.stderr)
        self.assertNotIn(str(csv_path), result.stderr)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        total = sum(
            row["totalTokens"]
            for source in payload["dataset"]["sources"]
            for row in source["rows"]
        )
        self.assertEqual(total, 1000)

        all_bad = self.root / "all-bad.csv"
        all_bad.write_text(
            "Date,Model,Total Tokens,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens\n"
            "2026-01-02T00:00:00Z,claude-4.6-opus,700,0,300\n"
            "not a row\n",
            encoding="utf-8",
        )
        out_bad = self.root / "cursor-all-bad.html"
        bad_result = run_cli(
            self.home,
            [
                "--cursor",
                str(all_bad),
                "--out",
                str(out_bad),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertNotEqual(bad_result.returncode, 0)
        self.assertFalse(out_bad.exists())
        self.assertIn("Cursor: skipped 2 unreadable lines", bad_result.stderr)
        self.assertIn("No usage records were found", bad_result.stderr)
        self.assertNotIn("Traceback", bad_result.stderr)

    def test_cursor_invalid_utf8_fails_with_one_line_and_keeps_old_output(self) -> None:
        header, first_row = CURSOR_CSV.encode("utf-8").split(b"\n")[:2]
        cases = {
            "header.csv": b"\xff" + header + b"\n" + first_row + b"\n",
            "row.csv": header + b"\n2026-04-05,bad\xff\xfemodel,1,0,1,0,0\n",
            # The bad byte is far enough in that valid rows are read first.
            "late.csv": header + b"\n" + (first_row + b"\n") * 2000 + b"\xff\n",
        }
        out_dir = self.root / "out"
        out_dir.mkdir()
        out = out_dir / "page.html"
        out.write_text("OLD COMPLETE PAGE", encoding="utf-8")
        out.chmod(0o640)
        work = self.root / "work"
        work.mkdir()
        for name, data in cases.items():
            with self.subTest(name):
                csv_path = self.root / name
                csv_path.write_bytes(data)
                expected = f"{name}: not valid UTF-8 text; export the CSV from Cursor again."
                result = run_cli(
                    self.home,
                    ["--cursor", str(csv_path), "--out", str(out), "--no-open", "--timezone", "UTC"],
                )
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stderr, f"token-galaxy: {expected}\n")
                self.assertEqual(result.stdout, "")
                self.assertEqual(out.read_text(encoding="utf-8"), "OLD COMPLETE PAGE")
                self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o640)
                self.assertEqual([p.name for p in out_dir.iterdir()], ["page.html"])

                script = run_script("cursor_usage.py", [str(csv_path)], self.home, cwd=work)
                self.assertEqual(script.returncode, 1)
                self.assertEqual(script.stderr, f"{expected}\n")
                self.assertEqual(list(work.iterdir()), [])

    def test_deepseek_export_bad_rows_warn_and_missing_columns_fail_cleanly(self) -> None:
        export_dir = self.root / "ds-bad-rows"
        export_dir.mkdir()
        (export_dir / "amount.csv").write_text(
            "start_time_iso,model,api_key,project_id,type,price,amount\n"
            "2026-01-01,deepseek-v4-flash,k,p,input_tokens,0.5,1000\n"
            "2026-01-02T00:00:00Z,deepseek-v4-flash,k,p\n"
            "2026-01-03,deepseek-v4-flash,k,p,input_tokens,0.5,not-a-number\n",
            encoding="utf-8",
        )
        out = self.root / "ds-bad-rows.html"
        result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(export_dir),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("DeepSeek platform: 2026-01-01..2026-01-01, total 1000 tokens", result.stdout)
        self.assertIn(
            "Warning: DeepSeek platform: skipped 2 unreadable lines (amount CSV); totals exclude them.",
            result.stderr,
        )
        self.assertNotIn("Traceback", result.stderr)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        total = sum(
            row["totalTokens"]
            for source in payload["dataset"]["sources"]
            for row in source["rows"]
        )
        self.assertEqual(total, 1000)

        zip_path = self.root / "ds-truncated.zip"
        with zipfile.ZipFile(zip_path, "w") as archive:
            archive.writestr(
                "usage/amount.csv",
                "start_time_iso,model,api_key,project_id,type,price,amount\n"
                "2026-01-01,deepseek-v4-flash,k,p,input_tokens,0.5,1000\n"
                "2026-01-02T00:00:00Z,deepseek-v4-flash,k,p\n",
            )
        out_zip = self.root / "ds-zip-bad.html"
        zip_result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(zip_path),
                "--out",
                str(out_zip),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(zip_result.returncode, 0, zip_result.stderr)
        self.assertIn("skipped 1 unreadable line (amount CSV)", zip_result.stderr)

        missing_amount = self.root / "ds-missing-amount-column"
        missing_amount.mkdir()
        (missing_amount / "amount.csv").write_text(
            "start_time_iso,model,api_key,project_id,type,amount\n"
            "2026-01-01,deepseek-v4-flash,k,p,input_tokens,1000\n",
            encoding="utf-8",
        )
        existing = self.root / "ds-existing.html"
        existing.write_text("OLD", encoding="utf-8")
        missing_result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(missing_amount),
                "--out",
                str(existing),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertNotEqual(missing_result.returncode, 0)
        self.assertEqual(existing.read_text(encoding="utf-8"), "OLD")
        self.assertIn("DeepSeek platform amount export", missing_result.stderr)
        self.assertIn("cannot be used", missing_result.stderr)
        self.assertIn("missing required columns", missing_result.stderr)
        self.assertIn("price", missing_result.stderr)
        self.assertNotIn("Traceback", missing_result.stderr)

        missing_cost = self.root / "ds-missing-cost-column"
        missing_cost.mkdir()
        (missing_cost / "amount.csv").write_text(AMOUNT_CSV, encoding="utf-8")
        (missing_cost / "cost.csv").write_text(
            "start_time_iso,currency\n2026-04-05,USD\n", encoding="utf-8"
        )
        cost_result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(missing_cost),
                "--out",
                str(existing),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertNotEqual(cost_result.returncode, 0)
        self.assertEqual(existing.read_text(encoding="utf-8"), "OLD")
        self.assertIn("DeepSeek platform cost export", cost_result.stderr)
        self.assertIn("missing required columns", cost_result.stderr)
        self.assertIn("cost", cost_result.stderr)
        self.assertNotIn("Traceback", cost_result.stderr)

    def test_unreadable_local_files_are_skipped_with_warnings(self) -> None:
        for index, source in enumerate(("Claude Code", "Codex", "DeepSeek Harness")):
            home = self.root / f"unreadable-{index}"
            good = home / f"good-{index}"
            bad = home / f"bad-{index}"
            if source == "Claude Code":
                good = home / ".claude" / "projects" / "p" / "good.jsonl"
                bad = home / ".claude" / "projects" / "p" / "bad.jsonl"
                lines = [CLAUDE_LINES[0]]
            elif source == "Codex":
                good = home / ".codex" / "sessions" / "good.jsonl"
                bad = home / ".codex" / "sessions" / "bad.jsonl"
                lines = CODEX_LINES
            else:
                good = home / ".dsh" / "sessions" / "good.jsonl"
                bad = home / ".dsh" / "sessions" / "bad.jsonl"
                lines = [DSH_LINES[0]]
            write_lines(good, lines)
            write_lines(bad, lines)
            bad.chmod(0)
            try:
                out = self.root / f"unreadable-{index}.html"
                result = run_cli(
                    home, ["--out", str(out), "--no-open", "--timezone", "UTC"]
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(
                    f"Warning: {source}: skipped 1 unreadable file; totals exclude it.",
                    result.stderr,
                )
                self.assertNotIn("Traceback", result.stderr)
                self.assertNotIn(str(home), result.stderr)
            finally:
                bad.chmod(0o600)

        # Only an unreadable DeepSeek Harness log: no records, no stack, no file.
        home = self.root / "unreadable-dsh-only"
        bad = home / ".dsh" / "sessions" / "v.jsonl"
        write_lines(bad, [DSH_LINES[0]])
        bad.chmod(0)
        try:
            out_only = self.root / "unreadable-dsh-only.html"
            result = run_cli(
                home, ["--out", str(out_only), "--no-open", "--timezone", "UTC"]
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(out_only.exists())
            self.assertIn("DeepSeek Harness: skipped 1 unreadable file", result.stderr)
            self.assertIn("No usage records were found", result.stderr)
            self.assertNotIn("Traceback", result.stderr)
            self.assertNotIn("PermissionError", result.stderr)
        finally:
            bad.chmod(0o600)

    def test_amount_only_export_omits_open_weight_cost(self) -> None:
        add_claude(self.home)
        export_dir = self.root / "amount-only"
        export_dir.mkdir()
        (export_dir / "amount.csv").write_text(AMOUNT_CSV, encoding="utf-8")
        out = self.root / "amount-only.html"
        result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(export_dir),
                "--out",
                str(out),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        self.assertNotIn("spend", payload["insights"])
        self.assertIn("tools", payload["insights"])


PARTIAL_AMOUNT_CSV = (
    "start_time_iso,model,api_key,project_id,type,price,amount\n"
    "2026-01-05,deepseek-v4-flash,k,p,input_tokens,0.5,1000\n"
    "2026-02-05,deepseek-v4-flash,k,p,input_tokens,0.5,2000\n"
    "2026-03-05,deepseek-v4-flash,k,p,input_tokens,0.5,500\n"
)
PARTIAL_COST_CSV = (
    "start_time_iso,model,currency,cost\n"
    "2026-01-05,deepseek-v4-flash,USD,1.25\n"
    "2026-02-05,deepseek-v4-flash,USD,2.50\n"
)

BILL_DOM_SCRIPT = """
<script>
window.addEventListener('load', () => {
  const doc = document.getElementById('frame').contentDocument;
  [...doc.querySelectorAll('button')].find((node) => node.textContent === 'Insights').click();
  const bill = doc.querySelector('[data-testid="insights-bill"]');
  const totals = doc.querySelector('[data-testid="insights-totals"]');
  const output = document.createElement('pre');
  output.id = 'tg-bill-test-result';
  output.textContent = JSON.stringify({
    totals: totals.textContent,
    axis: bill && [...bill.querySelectorAll('.ins-x span')].map((node) => node.textContent),
    columns: bill && [...bill.querySelectorAll('.ins-col')].map((node) => ({
      label: node.querySelector('.ins-v').textContent,
      bars: node.querySelectorAll('i').length,
      tip: node.dataset.t
    }))
  });
  document.body.append(output);
});
</script>
"""


class PartialCostTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.export_dir = self.root / "export"
        self.export_dir.mkdir()
        (self.export_dir / "amount.csv").write_text(PARTIAL_AMOUNT_CSV, encoding="utf-8")
        self.page = self.root / "page.html"

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _spend(self, march_rows: str) -> list[dict]:
        (self.export_dir / "cost.csv").write_text(
            PARTIAL_COST_CSV + march_rows, encoding="utf-8"
        )
        result = run_cli(
            self.home,
            [
                "--deepseek-export",
                str(self.export_dir),
                "--out",
                str(self.page),
                "--no-open",
                "--timezone",
                "UTC",
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        _, payload = embedded_payload(self.page.read_text(encoding="utf-8"))
        return payload["insights"]["spend"]

    def _bill_dom(self) -> dict:
        chrome = find_chrome()
        if not chrome:
            self.skipTest("Chrome/Chromium is not available for the DOM regression test")
        wrapper = self.root / "wrapper.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            f'<iframe id="frame" src="{self.page.name}" width="900" height="900"></iframe>'
            + BILL_DOM_SCRIPT,
            encoding="utf-8",
        )
        dump = subprocess.run(
            [
                chrome,
                "--headless=new",
                "--disable-gpu",
                "--no-sandbox",
                "--no-first-run",
                "--disable-background-networking",
                "--disable-web-security",
                "--allow-file-access-from-files",
                f"--user-data-dir={self.root / 'profile'}",
                "--window-size=900,900",
                "--virtual-time-budget=3000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            text=True,
            capture_output=True,
            timeout=120,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        match = re.search(r'<pre id="tg-bill-test-result">(.*?)</pre>', dump.stdout, re.S)
        self.assertIsNotNone(match, dump.stdout[-1000:])
        return json.loads(html_std.unescape(match.group(1)))

    def test_month_without_valid_usd_cost_is_unknown(self) -> None:
        for name, march_rows in {
            "no row": "",
            "other currency": "2026-03-05,deepseek-v4-flash,EUR,9\n",
            "empty cost": "2026-03-05,deepseek-v4-flash,USD,\n",
            "not finite": "2026-03-05,deepseek-v4-flash,USD,NaN\n",
        }.items():
            with self.subTest(name):
                self.assertEqual(
                    self._spend(march_rows),
                    [
                        {"month": "2026-01", "usd": 1.25, "tokens": 1000},
                        {"month": "2026-02", "usd": 2.5, "tokens": 2000},
                        {"month": "2026-03", "usd": None, "tokens": 500},
                    ],
                )

    def test_page_shows_dash_without_bar_for_month_without_cost(self) -> None:
        self._spend("")
        dom = self._bill_dom()
        self.assertIn("$3.75", dom["totals"])
        self.assertEqual(dom["axis"], ["Jan", "Feb", "Mar"])
        self.assertEqual([c["label"] for c in dom["columns"]], ["$1.3", "$2.5", "\u2014"])
        self.assertEqual([c["bars"] for c in dom["columns"]], [1, 1, 0])
        self.assertEqual(dom["columns"][2]["tip"], "Mar\nNo cost data")

    def test_real_zero_cost_stays_zero(self) -> None:
        spend = self._spend("2026-03-05,deepseek-v4-flash,USD,0\n")
        self.assertEqual(spend[2], {"month": "2026-03", "usd": 0.0, "tokens": 500})
        dom = self._bill_dom()
        self.assertIn("$3.75", dom["totals"])
        self.assertEqual(dom["columns"][2]["label"], "$0.0")
        self.assertEqual(dom["columns"][2]["bars"], 1)
        self.assertIn("$0.00", dom["columns"][2]["tip"])


class AtomicWriteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.dest = self.root / "token-galaxy.html"
        self.dest.write_text("OLD COMPLETE PAGE", encoding="utf-8")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_failure_before_replace_keeps_old_file_and_cleans_temp(self) -> None:
        with mock.patch.object(html_module.os, "replace", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                html_module.write_html_atomic("NEW PAGE", self.dest)
        self.assertEqual(self.dest.read_text(encoding="utf-8"), "OLD COMPLETE PAGE")
        leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".token-galaxy-")]
        self.assertEqual(leftovers, [])

    def test_failure_during_write_keeps_old_file_and_mode_0600(self) -> None:
        with mock.patch.object(html_module.os, "fsync", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                html_module.write_html_atomic("NEW PAGE", self.dest)
        self.assertEqual(self.dest.read_text(encoding="utf-8"), "OLD COMPLETE PAGE")
        leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".token-galaxy-")]
        self.assertEqual(leftovers, [])
        html_module.write_html_atomic("NEW PAGE", self.dest)
        self.assertEqual(self.dest.read_text(encoding="utf-8"), "NEW PAGE")
        self.assertEqual(stat.S_IMODE(self.dest.stat().st_mode), 0o600)


class EmbedTests(unittest.TestCase):
    def test_embed_json_escapes_script_breakers_and_line_separators(self) -> None:
        value = {
            "model": "</script><img src=x onerror=1>&",
            "line": "a\u2028b\u2029c",
        }
        encoded = html_module.embed_json(value)
        self.assertNotIn("<", encoded)
        self.assertNotIn(">", encoded)
        self.assertNotIn("&", encoded)
        self.assertNotIn("\u2028", encoded)
        self.assertNotIn("\u2029", encoded)
        self.assertEqual(json.loads(encoded), value)


def find_chrome() -> str | None:
    override = os.environ.get("CHROME")
    if override and Path(override).exists():
        return override
    mac = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    if mac.exists():
        return str(mac)
    for name in ("google-chrome", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    return None


AXIS_DOM_SCRIPT = """
<script>
window.addEventListener('load', () => {
  const frame = document.getElementById('frame');
  const frameWindow = frame.contentWindow;
  const frameDocument = frame.contentDocument;
  const click = (segId, text) => {
    const button = [...frameDocument.querySelectorAll('#' + segId + ' button')]
      .find((node) => node.textContent === text);
    if (!button) throw new Error('missing segment button ' + segId + ' ' + text);
    button.click();
  };
  const stage = frameDocument.querySelector('#stage');
  const labels = frameDocument.querySelector('#labels');
  const results = [];
  for (const per of ['Week', 'Month']) {
    for (const sty of ['Galaxy', 'Classic']) {
      click('per', per);
      click('sty', sty);
      const stageRect = stage.getBoundingClientRect();
      const reference = frameDocument.createElement('span');
      reference.className = 'ax';
      reference.style.visibility = 'hidden';
      reference.style.left = '0px';
      reference.textContent = 'Jan 2026';
      labels.append(reference);
      const singleLineHeight = reference.getBoundingClientRect().height;
      reference.remove();
      const axes = [...frameDocument.querySelectorAll('#labels .ax')].map((node) => {
        const range = frameDocument.createRange();
        range.selectNodeContents(node);
        const lineRects = [...range.getClientRects()];
        const rect = node.getBoundingClientRect();
        const style = frameWindow.getComputedStyle(node);
        return {
          text: node.textContent,
          left: rect.left - stageRect.left,
          right: rect.right - stageRect.left,
          top: rect.top - stageRect.top,
          bottom: rect.bottom - stageRect.top,
          height: rect.height,
          lineCount: lineRects.length,
          whiteSpace: style.whiteSpace
        };
      });
      results.push({
        per,
        sty,
        stage: { width: stageRect.width, height: stageRect.height },
        innerWidth: frameWindow.innerWidth,
        singleLineHeight,
        axes
      });
    }
  }
  const output = document.createElement('pre');
  output.id = 'tg-axis-test-result';
  output.textContent = JSON.stringify(results);
  document.body.append(output);
});
</script>
"""


class AxisLabelDomTests(unittest.TestCase):
    def setUp(self) -> None:
        self.chrome = find_chrome()
        if not self.chrome:
            self.skipTest("Chrome/Chromium is not available for the DOM regression test")
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.home = self.root / "home"
        self.home.mkdir()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _render_axis_report(self, start: str, end: str, width: int) -> list[dict]:
        home = self.root / f"home-{start}-{end}"
        claude = home / ".claude" / "projects" / "p" / "s.jsonl"
        write_lines(
            claude,
            [
                {
                    "type": "assistant",
                    "timestamp": f"{start}T10:00:00Z",
                    "sessionId": "synthetic-axis-session",
                    "requestId": f"synthetic-axis-request-{start}",
                    "message": {
                        "id": f"synthetic-axis-message-{start}",
                        "model": "claude-sonnet-4-6",
                        "usage": {"input_tokens": 1000, "output_tokens": 1000},
                    },
                },
                {
                    "type": "assistant",
                    "timestamp": f"{end}T10:00:00Z",
                    "sessionId": "synthetic-axis-session",
                    "requestId": f"synthetic-axis-request-{end}",
                    "message": {
                        "id": f"synthetic-axis-message-{end}",
                        "model": "claude-sonnet-4-6",
                        "usage": {"input_tokens": 1000, "output_tokens": 1000},
                    },
                },
            ],
        )
        page = self.root / f"page-{start}-{end}-{width}.html"
        result = run_cli(
            home,
            ["--out", str(page), "--no-open", "--timezone", "UTC"],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        wrapper = page.with_name(page.name + ".wrapper.html")
        wrapper.write_text(
            "<!doctype html><meta charset=\"utf-8\">"
            "<style>html,body{margin:0}iframe{display:block;"
            f"width:{width}px;height:900px;border:0}}</style>"
            f'<iframe id="frame" src="{page.name}"></iframe>'
            + AXIS_DOM_SCRIPT,
            encoding="utf-8",
        )
        profile = self.root / f"profile-{start}-{end}-{width}"
        dump = subprocess.run(
            [
                self.chrome,
                "--headless=new",
                "--disable-gpu",
                "--no-sandbox",
                "--no-first-run",
                "--disable-background-networking",
                "--hide-scrollbars",
                "--disable-web-security",
                "--allow-file-access-from-files",
                f"--user-data-dir={profile}",
                "--window-size=900,900",
                "--virtual-time-budget=3000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            text=True,
            capture_output=True,
            timeout=120,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        match = re.search(
            r'<pre id="tg-axis-test-result">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(match, dump.stdout[-1000:])
        return json.loads(html_std.unescape(match.group(1)))

    def test_cross_year_axis_ticks_are_single_line_inside_and_prioritize_years(self) -> None:
        datasets = [
            ("2026-01-05", "2027-02-20", ("2026", "2027")),
            ("2025-11-15", "2027-02-10", ("2025", "2026", "2027")),
        ]
        for start, end, expected_years in datasets:
            for width in (300, 320):
                report = self._render_axis_report(start, end, width)
                self.assertEqual(len(report), 4)
                for case in report:
                    context = f"{start}..{end} {width}px {case['per']} {case['sty']}"
                    self.assertEqual(case["innerWidth"], width, context)
                    self.assertEqual(case["stage"]["width"], width, context)
                    axes = case["axes"]
                    self.assertGreater(len(axes), 0, context)
                    single = case["singleLineHeight"]
                    for axis in axes:
                        self.assertEqual(axis["whiteSpace"], "nowrap", context)
                        self.assertEqual(axis["lineCount"], 1, f"{context} {axis['text']}")
                        self.assertLessEqual(
                            abs(axis["height"] - single), 0.75, f"{context} {axis['text']}"
                        )
                        self.assertGreaterEqual(axis["left"], -0.5, f"{context} {axis['text']}")
                        self.assertLessEqual(
                            axis["right"], case["stage"]["width"] + 0.5, f"{context} {axis['text']}"
                        )
                        self.assertGreaterEqual(axis["top"], case["stage"]["height"] - 34 - 1, context)
                        self.assertLessEqual(axis["bottom"], case["stage"]["height"] + 0.5, context)
                    ordered = sorted(axes, key=lambda axis: axis["left"])
                    for previous, current in zip(ordered, ordered[1:]):
                        self.assertLessEqual(
                            previous["right"] + 0.5,
                            current["left"],
                            f"{context} overlap {previous['text']} / {current['text']}",
                        )
                    joined = " ".join(axis["text"] for axis in axes)
                    for year in expected_years:
                        self.assertIn(year, joined, context)


class ScriptWrapperTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        zstd = self.bin / "zstd"
        zstd.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        zstd.chmod(0o755)
        self.path = f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}"

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_all_five_scripts_run_through_the_package_with_unchanged_shape(self) -> None:
        claude_home = self.root / "claude-home"
        codex_home = self.root / "codex-home"
        dsh_home = self.root / "dsh-home"
        write_lines(claude_home / "projects" / "p" / "s.jsonl", CLAUDE_LINES)
        write_lines(codex_home / "sessions" / "a.jsonl", CODEX_LINES)
        write_lines(dsh_home / "sessions" / "a.jsonl", DSH_LINES)
        cursor_csv = self.root / "cursor.csv"
        cursor_csv.write_text(CURSOR_CSV, encoding="utf-8")
        export_dir = self.root / "export"
        export_dir.mkdir()
        (export_dir / "amount-2026-04-04_2026-05-04.csv").write_text(
            AMOUNT_CSV, encoding="utf-8"
        )
        (export_dir / "cost-2026-04-04_2026-05-04.csv").write_text(
            COST_CSV, encoding="utf-8"
        )

        work = self.root / "work"
        work.mkdir()
        r = run_script(
            "claude_usage.py",
            ["--claude-home", str(claude_home), "--out", "claude_usage.json", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        claude_report = json.loads((work / "claude_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(claude_report["agent"], "claude-code")
        self.assertEqual(claude_report["summary"]["total_tokens"], 400)
        self.assertEqual(len(claude_report["active_hours"]), 2)

        r = run_script(
            "codex_usage.py",
            ["--codex-home", str(codex_home), "--out", "codex_out", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        codex_report = json.loads((work / "codex_out" / "codex_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(codex_report["agent"], "codex")
        self.assertEqual(codex_report["summary"]["total_tokens"], 240)
        self.assertTrue((work / "codex_out" / "daily_by_model.csv").exists())

        r = run_script(
            "deepseek_usage.py",
            ["--dsh-home", str(dsh_home), "--out", "deepseek_usage.json", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        dsh_report = json.loads((work / "deepseek_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(dsh_report["agent"], "deepseek")
        self.assertEqual(dsh_report["summary"]["total_tokens"], 230)

        r = run_script(
            "cursor_usage.py",
            [str(cursor_csv), "--out", "cursor_usage.json", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        cursor_report = json.loads((work / "cursor_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(cursor_report["agent"], "cursor")
        self.assertEqual(cursor_report["summary"]["total_tokens"], 2500)
        self.assertEqual(stat.S_IMODE((work / "cursor_usage.json").stat().st_mode), 0o600)

        r = run_script(
            "deepseek_platform.py",
            [
                str(export_dir),
                "--local",
                "deepseek_usage.json",
                "--claude",
                "claude_usage.json",
                "--out",
                "deepseek_all_usage.json",
            ],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        all_report = json.loads((work / "deepseek_all_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(all_report["agent"], "deepseek")
        self.assertEqual(all_report["summary"]["total_tokens"], 400)
        self.assertEqual(
            all_report["spend"], [{"month": "2026-04", "usd": 3.75, "tokens": 400}]
        )


if __name__ == "__main__":
    unittest.main()
