from __future__ import annotations

import json
import os
from pathlib import Path
import re
import html as html_std
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import tomllib
import unittest
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from token_galaxy import html as html_module  # noqa: E402
import token_galaxy  # noqa: E402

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

AGY_LINES = [
    {
        "step_index": 0,
        "source": "USER",
        "type": "USER_INPUT",
        "status": "DONE",
        "created_at": "2026-04-05T10:00:00Z",
        "content": "SECRET_AGY_CONTENT",
    },
    {
        "step_index": 1,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": "2026-04-05T10:00:05Z",
        "model": "gemini-4-neon-high",
        "input_tokens": 100,
        "cache_read_tokens": 50,
        "output_tokens": 30,
        "thinking": "SECRET_AGY_THINKING",
        "tool_calls": [{"name": "read_file"}],
    },
    {
        "step_index": 2,
        "source": "SYSTEM",
        "type": "CHECKPOINT",
        "status": "DONE",
        "created_at": "2026-04-06T11:00:00Z",
        "input_tokens": 80,
        "cache_read_tokens": 40,
        "output_tokens": 20,
        "content": "SECRET_AGY_CHECKPOINT",
    },
    {
        "step_index": 3,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": "2026-04-06T12:00:00Z",
        "model": "claude-opus-5-5-high",
        "input_tokens": 60,
        "cache_read_tokens": 20,
        "output_tokens": 10,
    },
]

GEMINI_SESSION_JSON = {
    "sessionId": "gemini-sess-secret-1",
    "startTime": "2026-04-05T10:00:00Z",
    "messages": [
        {
            "id": "g-user-1",
            "timestamp": "2026-04-05T10:00:00Z",
            "type": "user",
            "content": "SECRET_GEMINI_USER",
        },
        {
            "id": "g-msg-1",
            "timestamp": "2026-04-05T10:00:05Z",
            "type": "gemini",
            "content": "SECRET_GEMINI_CONTENT",
            "thoughts": [{"subject": "SECRET_GEMINI_THOUGHT"}],
            "model": "gemini-3-flash-preview",
            "tokens": {
                "input": 200,
                "cached": 100,
                "output": 30,
                "thoughts": 20,
                "tool": 10,
                "total": 260,
            },
        },
        {
            "id": "g-msg-2",
            "timestamp": "2026-04-06T11:00:00Z",
            "type": "gemini",
            "content": "SECRET_GEMINI_CONTENT_2",
            "model": "gemini-3.1-pro-preview",
            "tokens": {
                "input": 100,
                "cached": 40,
                "output": 15,
                "thoughts": 5,
                "tool": 0,
                "total": 120,
            },
        },
    ],
}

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


def opencode_tokens(
    raw: int, output: int, reasoning: int = 0, read: int = 0, write: int = 0, total: int | None = None
) -> dict:
    tokens = {
        "input": raw,
        "output": output,
        "reasoning": reasoning,
        "cache": {"read": read, "write": write},
    }
    if total is not None:
        tokens["total"] = total
    return tokens


def opencode_v1(created: int, model: str, tokens: dict, provider: str = "openai") -> dict:
    return {
        "role": "assistant",
        "path": {"cwd": "/SECRET_OPENCODE_PATH"},
        "modelID": model,
        "providerID": provider,
        "time": {"created": created, "completed": created + 5000},
        "tokens": tokens,
    }


def opencode_v2(created: int, model: str, tokens: dict, provider: str = "openai") -> dict:
    return {
        "content": [{"type": "text", "text": "SECRET_OPENCODE_CONTENT"}],
        "model": {"id": model, "providerID": provider, "variant": "default"},
        "time": {"created": created, "completed": created + 5000},
        "tokens": tokens,
    }


def write_opencode_db(
    path: Path,
    v1: list[tuple[str, int, dict | str]] = (),
    v2: list[tuple[str, str, int, dict]] | None = None,
) -> Path:
    """v1 rows are (session, created, data); v2 rows are (session, type, created, data)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode = WAL")
    con.execute(
        "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER,"
        " time_updated INTEGER, data TEXT)"
    )
    for index, (session, created, data) in enumerate(v1):
        text = data if isinstance(data, str) else json.dumps(data)
        con.execute(
            "INSERT INTO message VALUES (?, ?, ?, ?, ?)",
            (f"msg-secret-{index}", session, created, created, text),
        )
    if v2 is not None:
        con.execute(
            "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT,"
            " seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)"
        )
        for index, (session, kind, created, data) in enumerate(v2):
            con.execute(
                "INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)",
                (f"msg-v2-secret-{index}", session, kind, index, created, created, json.dumps(data)),
            )
    con.commit()
    con.close()
    return path


OPENCODE_DAY_1 = 1775383200000  # 2026-04-05T10:00:00Z
OPENCODE_DAY_2 = OPENCODE_DAY_1 + 86_400_000


def add_opencode(home: Path) -> Path:
    # 100+60+20+30+10 = 220 on day 1 and 50+0+0+20 = 70 on day 2; total 290.
    return write_opencode_db(
        home / ".local" / "share" / "opencode" / "opencode.db",
        [
            ("ses-secret-1", OPENCODE_DAY_1 - 1, {"role": "user", "text": "SECRET_OPENCODE_PROMPT"}),
            (
                "ses-secret-1",
                OPENCODE_DAY_1,
                opencode_v1(
                    OPENCODE_DAY_1, "gpt-6.1-sol", opencode_tokens(100, 30, 10, 60, 20, total=220)
                ),
            ),
            (
                "ses-secret-1",
                OPENCODE_DAY_2,
                opencode_v1(OPENCODE_DAY_2, "glm-5", opencode_tokens(50, 20, total=70)),
            ),
        ],
    )


def add_agy(home: Path, conv_id: str = "conv-secret-1", name: str = "transcript.jsonl") -> Path:
    path = (
        home
        / ".gemini"
        / "antigravity-cli"
        / "brain"
        / conv_id
        / ".system_generated"
        / "logs"
        / name
    )
    write_lines(path, AGY_LINES)
    return path


def add_gemini_cli(home: Path) -> Path:
    path = (
        home
        / ".gemini"
        / "tmp"
        / "proj-secret"
        / "chats"
        / "session-2026-04-05.json"
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(GEMINI_SESSION_JSON), encoding="utf-8")
    return path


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
        self.assertIn("Antigravity: not found, skipped", result.stdout)
        self.assertIn("Gemini CLI: not found, skipped", result.stdout)
        self.assertIn("OpenCode: not found, skipped", result.stdout)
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
        for name in (
            "Claude Code",
            "Codex",
            "DeepSeek Harness",
            "OpenCode",
            "Antigravity",
            "Gemini CLI",
        ):
            self.assertIn(name, result.stdout)
        self.assertIn("searched", result.stderr)
        self.assertIn("Claude Code", result.stderr)
        self.assertIn("Codex", result.stderr)
        self.assertIn("DeepSeek Harness", result.stderr)
        self.assertIn("Antigravity", result.stderr)
        self.assertIn("Gemini CLI", result.stderr)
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
        add_opencode(self.home)
        add_agy(self.home)
        add_gemini_cli(self.home)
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
        self.assertIn("OpenCode: 2026-04-05..2026-04-06, total 290 tokens", result.stdout)
        self.assertIn("Antigravity: 2026-04-05..2026-04-06, total 410 tokens", result.stdout)
        self.assertIn("Gemini CLI: 2026-04-05..2026-04-06, total 380 tokens", result.stdout)
        self.assertIn("DeepSeek platform: 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("DeepSeek (combined): 2026-04-05..2026-04-06, total 400 tokens", result.stdout)
        self.assertIn("Cursor: 2026-04-04..2026-04-05, total 2500 tokens", result.stdout)
        _, payload = embedded_payload(out.read_text(encoding="utf-8"))
        totals = {
            source["agent"]: sum(row["totalTokens"] for row in source["rows"])
            for source in payload["dataset"]["sources"]
        }
        self.assertEqual(
            totals,
            {
                "claude-code": 400,
                "codex": 240,
                "deepseek": 400,
                "opencode": 290,
                "agy": 410,
                "gemini-cli": 380,
                "cursor": 2500,
            },
        )
        insights = payload["insights"]
        self.assertEqual(insights["spend"], [{"month": "2026-04", "usd": 3.75, "tokens": 400}])
        self.assertEqual(
            [tool["agent"] for tool in insights["tools"]],
            ["Claude Code", "Codex", "DeepSeek Harness", "OpenCode", "Antigravity", "Gemini CLI"],
        )
        self.assertEqual(
            insights["tools"][0],
            {"agent": "Claude Code", "input": 340, "cached": 100, "output": 60, "calls": 2},
        )
        self.assertEqual(
            insights["tools"][3],
            {"agent": "OpenCode", "input": 230, "cached": 60, "output": 60, "calls": 2},
        )
        self.assertEqual(
            insights["tools"][4],
            {"agent": "Antigravity", "input": 350, "cached": 110, "output": 60, "calls": 3},
        )
        self.assertEqual(
            insights["tools"][5],
            {"agent": "Gemini CLI", "input": 310, "cached": 140, "output": 70, "calls": 2},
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

    def test_agy_privacy_env_override_fallback_dedup_and_symlinks(self) -> None:
        from token_galaxy import agy as agy_mod
        from zoneinfo import ZoneInfo

        # Privacy and AGY_HOME override.
        custom_home = self.root / "custom-agy"
        logs_dir = custom_home / "brain" / "conv-secret-1" / ".system_generated" / "logs"
        write_lines(logs_dir / "transcript.jsonl", AGY_LINES)
        # transcript_full.jsonl alongside transcript.jsonl must NOT be double-counted.
        write_lines(logs_dir / "transcript_full.jsonl", AGY_LINES)

        # Fallback conversation with ONLY transcript_full.jsonl and duplicate response_id.
        fallback_logs = (
            custom_home / "brain" / "conv-secret-2" / ".system_generated" / "logs"
        )
        write_lines(
            fallback_logs / "transcript_full.jsonl",
            [
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-04-07T08:00:00Z",
                    "model": "gemini-4-hydrogen-high",
                    "input_tokens": 100,
                    "cache_read_tokens": 50,
                    "output_tokens": 10,
                    "response_id": "resp-shared-1",
                },
                {
                    "step_index": 2,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-04-07T08:00:05Z",
                    "model": "gemini-4-hydrogen-high",
                    "input_tokens": 200,
                    "cache_read_tokens": 50,
                    "output_tokens": 20,
                    "response_id": "resp-unique-2",
                },
            ],
        )

        # Third conversation with the same response_id (larger snapshot wins) and
        # same step_index duplicate inside the same conversation.
        dup_logs = (
            custom_home / "brain" / "conv-secret-3" / ".system_generated" / "logs"
        )
        write_lines(
            dup_logs / "transcript_full.jsonl",
            [
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-04-07T08:00:00Z",
                    "model": "gemini-4-hydrogen-high",
                    "input_tokens": 120,
                    "cache_read_tokens": 60,
                    "output_tokens": 20,
                    "response_id": "resp-shared-1",
                },
                {
                    "step_index": 5,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-04-08T09:00:00Z",
                    "model": "gemini-4-neon-high",
                    "input_tokens": 50,
                    "cache_read_tokens": 0,
                    "output_tokens": 10,
                },
                {
                    "step_index": 5,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-04-08T09:00:00Z",
                    "model": "gemini-4-neon-high",
                    "input_tokens": 80,
                    "cache_read_tokens": 20,
                    "output_tokens": 15,
                },
            ],
        )

        # Symlinked transcript and symlinked conversation dir must be ignored.
        outside = self.root / "outside-agy.jsonl"
        write_lines(outside, [AGY_LINES[1]])
        sym_logs = custom_home / "brain" / "conv-sym-file" / ".system_generated" / "logs"
        sym_logs.mkdir(parents=True)
        (sym_logs / "transcript.jsonl").symlink_to(outside)
        outside_conv = self.root / "outside-conv"
        write_lines(
            outside_conv / ".system_generated" / "logs" / "transcript.jsonl",
            [AGY_LINES[1]],
        )
        (custom_home / "brain" / "conv-sym-dir").symlink_to(outside_conv)

        # Expected total:
        # conv-secret-1: (100+50+30) + (80+40+20) + (60+20+10) = 180 + 140 + 90 = 410
        # resp-shared-1 (larger wins): 120+60+20 = 200
        # resp-unique-2: 200+50+20 = 270
        # step 5 (larger wins): 80+20+15 = 115
        # Total = 995
        out = self.root / "agy.html"
        result = run_cli(
            self.home,
            ["--out", str(out), "--no-open", "--timezone", "UTC"],
            extra_env={"AGY_HOME": str(custom_home)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Antigravity: 2026-04-05..2026-04-08, total 995 tokens", result.stdout)
        text = out.read_text(encoding="utf-8")
        for secret in (
            "SECRET_AGY_CONTENT",
            "SECRET_AGY_THINKING",
            "SECRET_AGY_CHECKPOINT",
            "conv-secret-1",
            "conv-secret-2",
            "resp-shared-1",
        ):
            self.assertNotIn(secret, text)
            self.assertNotIn(secret, result.stdout)

        _, payload = embedded_payload(text)
        source = payload["dataset"]["sources"][0]
        self.assertEqual(source["agent"], "agy")
        self.assertEqual(sum(r["totalTokens"] for r in source["rows"]), 995)

        # Symlinked brain root itself is also ignored.
        sym_brain = self.root / "sym-brain"
        sym_brain.symlink_to(custom_home / "brain")
        rows, stats = agy_mod.collect([sym_brain], ZoneInfo("UTC"))
        self.assertEqual(rows, [])
        self.assertEqual(stats["files_found"], 0)

    def test_agy_recovers_missing_model_from_conversation_db(self) -> None:
        import sqlite3
        from zoneinfo import ZoneInfo
        from token_galaxy import agy as agy_mod

        def enc_varint(val: int) -> bytes:
            out = bytearray()
            while True:
                b = val & 0x7F
                val >>= 7
                if val:
                    out.append(b | 0x80)
                else:
                    out.append(b)
                    break
            return bytes(out)

        def pb_varint(field: int, val: int) -> bytes:
            return enc_varint((field << 3) | 0) + enc_varint(val)

        def pb_bytes(field: int, payload: bytes) -> bytes:
            return enc_varint((field << 3) | 2) + enc_varint(len(payload)) + payload

        def pb_str(field: int, text: str) -> bytes:
            return pb_bytes(field, text.encode("utf-8"))

        def make_gen_meta(
            exec_id: str,
            enum_id: int,
            f19: str | None = None,
            f21: str | None = None,
        ) -> bytes:
            inner = pb_varint(3, enum_id)
            if f19 is not None:
                inner += pb_str(19, f19)
            if f21 is not None:
                inner += pb_str(21, f21)
            return pb_str(4, exec_id) + pb_bytes(1, inner)

        def make_step_meta(exec_id: str | None, enum_id: int | None) -> bytes:
            data = b""
            if enum_id is not None:
                data += pb_varint(11, enum_id)
            if exec_id is not None:
                data += pb_str(12, exec_id)
            return data

        agy_home = self.root / "agy-db-test"
        convs_dir = agy_home / "conversations"
        convs_dir.mkdir(parents=True)

        # Main conversation testing all resolution paths.
        conv_id = "conv-recover-1"
        logs_dir = agy_home / "brain" / conv_id / ".system_generated" / "logs"
        write_lines(
            logs_dir / "transcript.jsonl",
            [
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:00:00Z",
                    "input_tokens": 100,
                    "cache_read_tokens": 0,
                    "output_tokens": 10,
                },
                {
                    "step_index": 2,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:01:00Z",
                    "input_tokens": 200,
                    "cache_read_tokens": 0,
                    "output_tokens": 20,
                },
                {
                    "step_index": 3,
                    "source": "SYSTEM",
                    "type": "CHECKPOINT",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:02:00Z",
                    "input_tokens": 300,
                    "cache_read_tokens": 0,
                    "output_tokens": 30,
                },
                {
                    "step_index": 4,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:03:00Z",
                    "input_tokens": 400,
                    "cache_read_tokens": 0,
                    "output_tokens": 40,
                },
                {
                    "step_index": 5,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:04:00Z",
                    "input_tokens": 500,
                    "cache_read_tokens": 0,
                    "output_tokens": 50,
                },
                {
                    "step_index": 6,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-10T10:05:00Z",
                    "model": "gemini-4-neon-high",
                    "input_tokens": 600,
                    "cache_read_tokens": 0,
                    "output_tokens": 60,
                },
            ],
        )
        db_path = convs_dir / f"{conv_id}.db"
        con = sqlite3.connect(db_path)
        con.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
        con.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
        con.executemany(
            "INSERT INTO gen_metadata (idx, data) VALUES (?, ?)",
            [
                (0, make_gen_meta("exec-1", 1417, "gemini-4-argon", "Gemini 4 Argon (High)")),
                (1, make_gen_meta("exec-2", 1318, "gemini-3.8-flash", None)),
                (2, make_gen_meta("exec-3", 1417, None, "Gemini 4 Argon (High)")),
                (3, make_gen_meta("exec-4", 1667, "gemini-pro-orchestrator", "Orchestrator (Carbon)")),
                (4, make_gen_meta("exec-6", 1532, "gemini-4-other", "Gemini 4 Other (Low)")),
            ],
        )
        con.executemany(
            "INSERT INTO steps (idx, metadata) VALUES (?, ?)",
            [
                (1, make_step_meta("exec-1", 1417)),
                (2, make_step_meta("exec-2", 1318)),
                (3, make_step_meta("exec-3", 1417)),
                (4, make_step_meta("exec-4", 1667)),
                # Step 5 has unmatched exec_id -> falls back to enum_id 1318.
                (5, make_step_meta("exec-missing", 1318)),
                # Step 6 already has explicit model in transcript.jsonl -> must NOT overwrite.
                (6, make_step_meta("exec-6", 1532)),
            ],
        )
        con.commit()
        con.close()

        # Symlinked DB must be ignored.
        sym_conv = "conv-sym-db"
        write_lines(
            agy_home / "brain" / sym_conv / ".system_generated" / "logs" / "transcript.jsonl",
            [
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-11T10:00:00Z",
                    "input_tokens": 10,
                    "cache_read_tokens": 0,
                    "output_tokens": 1,
                }
            ],
        )
        (convs_dir / f"{sym_conv}.db").symlink_to(db_path)

        # Corrupt DB must fail gracefully without dropping usage rows.
        bad_conv = "conv-bad-db"
        write_lines(
            agy_home / "brain" / bad_conv / ".system_generated" / "logs" / "transcript.jsonl",
            [
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-10-12T10:00:00Z",
                    "input_tokens": 20,
                    "cache_read_tokens": 0,
                    "output_tokens": 2,
                }
            ],
        )
        (convs_dir / f"{bad_conv}.db").write_bytes(b"not a sqlite database")

        rows, stats = agy_mod.collect([agy_home / "brain"], ZoneInfo("UTC"))
        by_date_tokens = {(r["date"], r["total_tokens"]): (r["model"], r["provider"]) for r in rows}
        self.assertEqual(by_date_tokens[("2026-10-10", 110)], ("gemini-4-argon-high", "google"))
        self.assertEqual(by_date_tokens[("2026-10-10", 220)], ("gemini-3.8-flash", "google"))
        self.assertEqual(by_date_tokens[("2026-10-10", 330)], ("gemini-4-argon-high", "google"))
        self.assertEqual(by_date_tokens[("2026-10-10", 440)], ("gemini-pro-orchestrator", "google"))
        self.assertEqual(by_date_tokens[("2026-10-10", 550)], ("gemini-3.8-flash", "google"))
        self.assertEqual(by_date_tokens[("2026-10-10", 660)], ("gemini-4-neon-high", "google"))
        self.assertEqual(by_date_tokens[("2026-10-11", 11)], ("unknown", "unknown"))
        self.assertEqual(by_date_tokens[("2026-10-12", 22)], ("unknown", "unknown"))
        self.assertEqual(stats["missing_model_events"], 2)

    def test_gemini_cli_json_jsonl_subagent_dedup_privacy_and_symlinks(self) -> None:
        from zoneinfo import ZoneInfo
        from token_galaxy import gemini_cli as gemini_mod

        custom_home = self.root / "custom-gemini"
        chats = custom_home / "tmp" / "proj-secret" / "chats"
        chats.mkdir(parents=True)
        # Main .json session (total = 260 + 120 = 380).
        (chats / "session-2026-04-05.json").write_text(
            json.dumps(GEMINI_SESSION_JSON), encoding="utf-8"
        )
        # logs.json must be ignored.
        (chats / "logs.json").write_text("not a session", encoding="utf-8")
        # Subagent chat JSON inside <session-uuid>/ (total = 110).
        sub_dir = chats / "gemini-sess-secret-1"
        sub_dir.mkdir()
        (sub_dir / "abc123.json").write_text(
            json.dumps(
                {
                    "sessionId": "sub-sess-secret",
                    "messages": [
                        {
                            "id": "g-sub-1",
                            "timestamp": "2026-04-07T08:00:00Z",
                            "model": "gemini-3-flash-preview",
                            "tokens": {
                                "input": 80,
                                "cached": 20,
                                "output": 20,
                                "thoughts": 10,
                                "tool": 0,
                                "total": 110,
                            },
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        # Append-only .jsonl with duplicate message ID (larger snapshot wins) and $set lines.
        write_lines(
            chats / "session-2026-05-10.jsonl",
            [
                {"sessionId": "jsonl-sess-secret", "kind": "meta"},
                {
                    "id": "g-jsonl-1",
                    "timestamp": "2026-05-10T03:00:00Z",
                    "model": "gemini-3-flash-preview",
                    "tokens": {
                        "input": 100,
                        "cached": 0,
                        "output": 10,
                        "thoughts": 5,
                        "tool": 0,
                        "total": 115,
                    },
                },
                {"$set": {"lastUpdated": "2026-05-10T03:00:01Z"}},
                {
                    "id": "g-jsonl-1",
                    "timestamp": "2026-05-10T03:00:00Z",
                    "model": "gemini-3-flash-preview",
                    "tokens": {
                        "input": 100,
                        "cached": 0,
                        "output": 20,
                        "thoughts": 5,
                        "tool": 0,
                        "total": 125,
                    },
                },
            ],
        )
        # Symlinked file and symlinked project dir must be ignored.
        outside = self.root / "outside-gemini.json"
        outside.write_text(
            json.dumps(
                {
                    "sessionId": "outside-sess",
                    "messages": [
                        {
                            "id": "g-outside-1",
                            "timestamp": "2026-05-11T00:00:00Z",
                            "model": "gemini-3-flash-preview",
                            "tokens": {
                                "input": 999,
                                "cached": 0,
                                "output": 1,
                                "thoughts": 0,
                                "tool": 0,
                                "total": 1000,
                            },
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        (chats / "sym.json").symlink_to(outside)
        outside_proj = self.root / "outside-proj"
        (outside_proj / "chats").mkdir(parents=True)
        (outside_proj / "chats" / "session-x.json").write_text(
            outside.read_text(encoding="utf-8"), encoding="utf-8"
        )
        (custom_home / "tmp" / "proj-sym").symlink_to(outside_proj)

        # Total = 380 + 110 + 125 = 615
        out = self.root / "gemini.html"
        result = run_cli(
            self.home,
            ["--out", str(out), "--no-open", "--timezone", "UTC"],
            extra_env={"GEMINI_CLI_HOME": str(custom_home)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Gemini CLI: 2026-04-05..2026-05-10, total 615 tokens", result.stdout)
        text = out.read_text(encoding="utf-8")
        for secret in (
            "SECRET_GEMINI_USER",
            "SECRET_GEMINI_CONTENT",
            "SECRET_GEMINI_THOUGHT",
            "gemini-sess-secret-1",
            "sub-sess-secret",
            "jsonl-sess-secret",
            "proj-secret",
        ):
            self.assertNotIn(secret, text)
            self.assertNotIn(secret, result.stdout)
        _, payload = embedded_payload(text)
        source = payload["dataset"]["sources"][0]
        self.assertEqual(source["agent"], "gemini-cli")
        self.assertEqual(sum(r["totalTokens"] for r in source["rows"]), 615)

        # Symlinked tmp root itself is also ignored.
        sym_root = self.root / "sym-gemini-tmp"
        sym_root.symlink_to(custom_home / "tmp")
        rows, stats = gemini_mod.collect([sym_root], ZoneInfo("UTC"))
        self.assertEqual(rows, [])
        self.assertEqual(stats["files_found"], 0)

    def test_agy_reads_usage_directly_from_conversation_db_and_dedups_forks(self) -> None:
        import sqlite3
        from zoneinfo import ZoneInfo
        from token_galaxy import agy as agy_mod

        def enc_varint(val: int) -> bytes:
            out = bytearray()
            while True:
                b = val & 0x7F
                val >>= 7
                if val:
                    out.append(b | 0x80)
                else:
                    out.append(b)
                    break
            return bytes(out)

        def pb_varint(field: int, val: int) -> bytes:
            return enc_varint((field << 3) | 0) + enc_varint(val)

        def pb_bytes(field: int, payload: bytes) -> bytes:
            return enc_varint((field << 3) | 2) + enc_varint(len(payload)) + payload

        def pb_str(field: int, text: str) -> bytes:
            return pb_bytes(field, text.encode("utf-8"))

        def make_gen_meta(exec_id: str, enum_id: int, f19: str | None, f21: str | None) -> bytes:
            inner = pb_varint(3, enum_id)
            if f19 is not None:
                inner += pb_str(19, f19)
            if f21 is not None:
                inner += pb_str(21, f21)
            return pb_str(4, exec_id) + pb_bytes(1, inner)

        def make_step_usage_meta(
            ts_sec: int,
            exec_id: str,
            enum_id: int,
            raw_in: int,
            out_tok: int,
            cache_read: int,
            rid: str | None,
            *,
            cache_write: int = 0,
        ) -> bytes:
            ts_msg = pb_varint(1, ts_sec)
            u_msg = pb_varint(1, enum_id) + pb_varint(2, raw_in) + pb_varint(3, out_tok)
            if cache_write:
                u_msg += pb_varint(4, cache_write)
            u_msg += pb_varint(5, cache_read)
            if rid:
                u_msg += pb_str(7, rid)
            return (
                pb_bytes(1, ts_msg)
                + pb_bytes(9, u_msg)
                + pb_varint(11, enum_id)
                + pb_str(12, exec_id)
            )

        def write_db(path: Path, gens: list[tuple[int, bytes]], steps: list[tuple[int, bytes]]) -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            con = sqlite3.connect(path)
            con.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
            con.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
            con.executemany("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)", gens)
            con.executemany("INSERT INTO steps (idx, metadata) VALUES (?, ?)", steps)
            con.commit()
            con.close()

        agy_home = self.root / "agy-db-usage"
        convs_dir = agy_home / "conversations"
        convs_dir.mkdir(parents=True)

        # 1) Pure DB-only conversation (no transcript.jsonl), including gemini-default -> f21.
        # 2026-08-18T00:00:00Z = 1787011200
        write_db(
            convs_dir / "conv-db-only.db",
            [
                (0, make_gen_meta("e-1", 1298, "gemini-default", "Gemini 3.5 Flash (High)")),
                (1, make_gen_meta("e-2", 1318, "gemini-3.8-flash", None)),
            ],
            [
                (1, make_step_usage_meta(1787011200, "e-1", 1298, 1000, 50, 200, "rid-db-only-1")),
                (2, make_step_usage_meta(1787011260, "e-2", 1318, 500, 25, 100, "rid-shared-fork")),
            ],
        )

        # 2) Pre-Oct conversation with a token-less transcript.jsonl + overlapping step and DB-only step.
        overlap_logs = agy_home / "brain" / "conv-overlap" / ".system_generated" / "logs"
        write_lines(
            overlap_logs / "transcript.jsonl",
            [
                {
                    "step_index": 0,
                    "source": "USER",
                    "type": "USER_INPUT",
                    "status": "DONE",
                    "created_at": "2026-09-10T00:00:00Z",
                    "content": "no tokens here",
                },
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-09-10T00:01:00Z",
                    "model": "gemini-4-neon-high",
                    "input_tokens": 300,
                    "cache_read_tokens": 100,
                    "output_tokens": 20,
                },
            ],
        )
        # 2026-09-10T00:01:00Z = 1788998460, 2026-09-10T00:02:00Z = 1788998520
        write_db(
            convs_dir / "conv-overlap.db",
            [(0, make_gen_meta("eo-1", 1532, "gemini-4-neon", "Gemini 4 Neon (High)"))],
            [
                # Same step_index=1 as transcript.jsonl -> must NOT double-count, must attach rid.
                (1, make_step_usage_meta(1788998460, "eo-1", 1532, 300, 20, 100, "rid-overlap-1")),
                # Extra DB-only step_index=2 (e.g. unflushed transcript) -> MUST be included.
                (2, make_step_usage_meta(1788998520, "eo-1", 1532, 400, 30, 50, "rid-db-extra-2")),
            ],
        )

        # 3) Forked conversation replaying rid-shared-fork and rid-overlap-1 -> MUST dedup both!
        # 2026-09-11T00:00:00Z = 1789084800
        write_db(
            convs_dir / "conv-fork.db",
            [
                (0, make_gen_meta("ef-1", 1318, "gemini-3.8-flash", None)),
                (1, make_gen_meta("ef-2", 1532, "gemini-4-neon", "Gemini 4 Neon (High)")),
            ],
            [
                (1, make_step_usage_meta(1787011260, "ef-1", 1318, 500, 25, 100, "rid-shared-fork")),
                (2, make_step_usage_meta(1788998460, "ef-2", 1532, 300, 20, 100, "rid-overlap-1")),
                (3, make_step_usage_meta(1789084800, "ef-1", 1318, 200, 10, 0, "rid-fork-unique")),
            ],
        )

        # 4) Symlinked .db file must be ignored.
        outside_db = self.root / "outside.db"
        write_db(
            outside_db,
            [(0, make_gen_meta("ex-1", 1318, "gemini-3.8-flash", None))],
            [(1, make_step_usage_meta(1789084860, "ex-1", 1318, 9999, 1, 0, "rid-outside"))],
        )
        (convs_dir / "conv-sym.db").symlink_to(outside_db)

        rows, stats = agy_mod.collect([agy_home / "brain"], ZoneInfo("UTC"))
        # Expected unique rows:
        # rid-db-only-1:  1000+200+50 = 1250  (gemini-3.5-flash-high)
        # rid-shared-fork: 500+100+25 =  625  (gemini-3.8-flash)
        # rid-overlap-1:   300+100+20 =  420  (gemini-4-neon-high)
        # rid-db-extra-2:  400+50+30  =  480  (gemini-4-neon-high)
        # rid-fork-unique: 200+0+10   =  210  (gemini-3.8-flash)
        # Total = 2985
        self.assertEqual(len(rows), 5)
        self.assertEqual(sum(r["total_tokens"] for r in rows), 2985)
        by_model = {}
        for r in rows:
            by_model[r["model"]] = by_model.get(r["model"], 0) + r["total_tokens"]
        self.assertEqual(
            by_model,
            {
                "gemini-3.5-flash-high": 1250,
                "gemini-3.8-flash": 835,
                "gemini-4-neon-high": 900,
            },
        )
        self.assertEqual(stats["missing_model_events"], 0)

    def test_agy_reads_wal_only_rows_without_changing_user_directory(self) -> None:
        import signal
        import sqlite3
        from zoneinfo import ZoneInfo
        from token_galaxy import agy as agy_mod

        def enc_varint(val: int) -> bytes:
            out = bytearray()
            while True:
                b = val & 0x7F
                val >>= 7
                if val:
                    out.append(b | 0x80)
                else:
                    out.append(b)
                    break
            return bytes(out)

        def pb_varint(field: int, val: int) -> bytes:
            return enc_varint((field << 3) | 0) + enc_varint(val)

        def pb_bytes(field: int, payload: bytes) -> bytes:
            return enc_varint((field << 3) | 2) + enc_varint(len(payload)) + payload

        def pb_str(field: int, text: str) -> bytes:
            return pb_bytes(field, text.encode("utf-8"))

        def make_gen_meta(exec_id: str, enum_id: int, model: str) -> bytes:
            inner = pb_varint(3, enum_id) + pb_str(19, model)
            return pb_str(4, exec_id) + pb_bytes(1, inner)

        def make_step(ts_sec: int, exec_id: str, enum_id: int, raw_in: int, out_tok: int, cache_read: int, rid: str) -> bytes:
            ts_msg = pb_varint(1, ts_sec)
            u_msg = pb_varint(1, enum_id) + pb_varint(2, raw_in) + pb_varint(3, out_tok) + pb_varint(5, cache_read) + pb_str(7, rid)
            return pb_bytes(1, ts_msg) + pb_bytes(9, u_msg) + pb_varint(11, enum_id) + pb_str(12, exec_id)

        agy_home = self.root / "agy-wal"
        db_path = agy_home / "conversations" / "conv-wal.db"
        db_path.parent.mkdir(parents=True)
        # 2026-08-18T00:00:00Z and one minute later.
        old_ts = 1787011200
        new_ts = 1787011260
        # Closing a SQLite connection checkpoints and deletes the WAL. Kill the
        # writer so the newest row stays only in the WAL, the way a crash would.
        pid = os.fork()
        if pid == 0:
            con = sqlite3.connect(db_path)
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
            con.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
            con.execute(
                "INSERT INTO gen_metadata (idx, data) VALUES (?, ?)",
                (0, make_gen_meta("e-wal", 1298, "gemini-3.5-flash")),
            )
            con.execute(
                "INSERT INTO steps (idx, metadata) VALUES (?, ?)",
                (1, make_step(old_ts, "e-wal", 1298, 100, 10, 20, "rid-checkpointed")),
            )
            con.commit()
            con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            con.execute(
                "INSERT INTO steps (idx, metadata) VALUES (?, ?)",
                (2, make_step(new_ts, "e-wal", 1298, 400, 40, 60, "rid-wal-only")),
            )
            con.commit()
            os.kill(os.getpid(), signal.SIGKILL)
            os._exit(1)
        os.waitpid(pid, 0)

        wal_path = Path(str(db_path) + "-wal")
        self.assertTrue(wal_path.is_file())
        self.assertGreater(wal_path.stat().st_size, 0)

        # Main database alone does not contain the newest row.
        db_only = self.root / "db-only.db"
        shutil.copyfile(db_path, db_only)
        alone = sqlite3.connect(db_only)
        alone_rids = []
        for (blob,) in alone.execute("SELECT metadata FROM steps"):
            text = blob.decode("utf-8", errors="ignore")
            if "rid-wal-only" in text:
                alone_rids.append("rid-wal-only")
            if "rid-checkpointed" in text:
                alone_rids.append("rid-checkpointed")
        alone.close()
        self.assertIn("rid-checkpointed", alone_rids)
        self.assertNotIn("rid-wal-only", alone_rids)

        def snapshot(root: Path) -> dict:
            listed = {}
            for path in sorted(root.rglob("*")):
                rel = str(path.relative_to(root))
                if path.is_symlink():
                    listed[rel] = ("link", os.readlink(path))
                elif path.is_file():
                    listed[rel] = ("file", path.read_bytes(), path.stat().st_mode)
                else:
                    listed[rel] = ("dir",)
            return listed

        before = snapshot(agy_home)
        rows, _stats = agy_mod.collect([agy_home / "brain"], ZoneInfo("UTC"))
        after = snapshot(agy_home)
        self.assertEqual(before, after)
        self.assertEqual(sorted(row["total_tokens"] for row in rows), [130, 500])

    def test_agy_display_name_without_internal_model_uses_known_prefixes_only(self) -> None:
        from token_galaxy.agy import _resolve_db_model

        self.assertEqual(_resolve_db_model("", "my private note"), "unknown")
        self.assertEqual(_resolve_db_model("gemini-default", "my private note"), "unknown")
        self.assertEqual(
            _resolve_db_model("", "fix login for the account in the secret notes folder"),
            "unknown",
        )
        self.assertEqual(_resolve_db_model("", "Gemini 3.5 Flash"), "gemini-3.5-flash")
        self.assertEqual(
            _resolve_db_model("gemini-default", "Gemini 3.5 Flash (High)"),
            "gemini-3.5-flash-high",
        )
        self.assertEqual(
            _resolve_db_model("gemini-3.8-flash", "anything else (High)"),
            "gemini-3.8-flash-high",
        )

    def test_opencode_counts_each_call_once_across_formats_and_forks(self) -> None:
        from zoneinfo import ZoneInfo
        from token_galaxy import opencode

        home = self.root / "opencode"
        t = OPENCODE_DAY_1
        first = opencode_v1(t, "gpt-6.1-sol", opencode_tokens(100, 30, 10, total=140))
        # Earlier v1 releases stored output with reasoning already included.
        inclusive = opencode_v1(t + 1, "gpt-5.5", opencode_tokens(100, 30, 10, total=130))
        no_total = opencode_v1(t + 2, "vendor/kimi-k3", opencode_tokens(100, 30, 10), "my-secret-relay")
        write_opencode_db(
            home / "opencode.db",
            v1=[
                ("ses-1", t, first),
                ("ses-1", t + 1, inclusive),
                ("ses-fork", t, first),  # A fork copies the call under a new message ID.
                ("ses-1", t + 3, opencode_v1(t + 3, "gpt-5.5", opencode_tokens(0, 0))),
            ],
            v2=[
                # The v1 import drops the total; the original record must win.
                ("ses-1", "assistant", t, opencode_v2(t, "gpt-6.1-sol", opencode_tokens(100, 30, 10))),
                ("ses-1", "assistant", t + 1, opencode_v2(t + 1, "gpt-5.5", opencode_tokens(100, 30, 10))),
                ("ses-2", "assistant", t + 4, opencode_v2(t + 4, "glm-5", opencode_tokens(10, 5, 2, 7, 1))),
                ("ses-2", "compaction", t + 5, opencode_v2(t + 5, "glm-5", opencode_tokens(20, 5))),
                ("ses-2", "user", t + 6, {"text": "SECRET_OPENCODE_PROMPT"}),
            ],
        )
        write_opencode_db(
            home / "opencode-dev.db",
            v1=[("ses-1", t, first), ("ses-3", t + 7, opencode_v1(t + 7, "glm-5", opencode_tokens(3, 1)))],
        )
        for name, data in (("msg_1", inclusive), ("msg_2", no_total)):
            path = home / "storage" / "message" / "ses-1" / f"{name}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data), encoding="utf-8")

        before = sorted(p.name for p in home.iterdir())
        rows, stats = opencode.collect(home, ZoneInfo("UTC"))
        self.assertEqual(sorted(p.name for p in home.iterdir()), before)
        self.assertEqual(
            [(r["model"], r["output_tokens"], r["total_tokens"]) for r in rows],
            [
                ("gpt-6.1-sol", 40, 140),
                ("gpt-5.5", 30, 130),
                ("glm-5", 1, 4),
                ("kimi-k3", 30, 130),
                ("glm-5", 7, 25),
                ("glm-5", 5, 25),
            ],
        )
        self.assertEqual(rows[3]["provider"], "other")
        self.assertEqual(stats["files_found"], 4)
        self.assertEqual(stats["duplicate_events"], 5)
        self.assertEqual(stats["invalid_lines"], 0)

    def test_opencode_paths_privacy_warnings_and_script(self) -> None:
        data = self.root / "xdg" / "opencode"
        t = OPENCODE_DAY_1
        write_opencode_db(
            data / "opencode.db",
            [
                ("ses-secret-1", t, opencode_v1(t, "glm-5", opencode_tokens(100, 20), "secret-relay")),
                ("ses-secret-1", t + 1, "not json at all"),
            ],
        )
        (data / "opencode-broken.db").write_text("not a database", encoding="utf-8")
        write_opencode_db(
            data / "custom.sqlite",
            [("ses-secret-2", t + 2, opencode_v1(t + 2, "glm-5", opencode_tokens(7, 3)))],
        )
        env = {"XDG_DATA_HOME": str(self.root / "xdg"), "OPENCODE_DB": "custom.sqlite"}
        out = self.root / "opencode.html"
        result = run_cli(
            self.home, ["--out", str(out), "--no-open", "--timezone", "UTC"], extra_env=env
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("OpenCode: 2026-04-05..2026-04-05, total 130 tokens", result.stdout)
        self.assertIn(
            "Warning: OpenCode: skipped 1 unreadable line (invalid JSON); totals exclude it.",
            result.stderr,
        )
        self.assertIn(
            "Warning: OpenCode: skipped 1 unreadable file; totals exclude it.", result.stderr
        )
        report = self.root / "opencode_report.json"
        script = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "opencode_usage.py"),
                "--opencode-home",
                str(data),
                "--out",
                str(report),
                "--timezone",
                "UTC",
            ],
            capture_output=True,
            text=True,
            env=clean_env(self.home, None, {"OPENCODE_DB": "custom.sqlite"}),
            timeout=60,
        )
        self.assertEqual(script.returncode, 0, script.stderr)
        exported = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(exported["agent"], "opencode")
        self.assertEqual(exported["summary"]["total_tokens"], 130)
        self.assertEqual(stat.S_IMODE(report.stat().st_mode), 0o600)
        for text in (
            out.read_text(encoding="utf-8"),
            report.read_text(encoding="utf-8"),
            result.stdout + result.stderr,
            script.stderr,
        ):
            for secret in ("ses-secret", "msg-secret", "secret-relay", "SECRET_OPENCODE", "not json"):
                self.assertNotIn(secret, text)
        self.assertNotIn(str(self.root), result.stderr)

    def test_opencode_direct_deepseek_calls_are_not_added_to_platform_export(self) -> None:
        t = OPENCODE_DAY_1
        export_dir = self.root / "opencode-export"
        export_dir.mkdir()
        (export_dir / "amount-2026-04-04_2026-05-04.csv").write_text(AMOUNT_CSV, encoding="utf-8")

        def totals(provider: str) -> dict[str, int]:
            home = self.root / f"opencode-{provider}"
            write_opencode_db(
                home / ".local" / "share" / "opencode" / "opencode.db",
                [("s", t, opencode_v1(t, "deepseek-v4-flash", opencode_tokens(40, 10), provider))],
            )
            out = self.root / f"opencode-{provider}.html"
            result = run_cli(
                home,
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
            return {
                source["agent"]: sum(row["totalTokens"] for row in source["rows"])
                for source in payload["dataset"]["sources"]
            }

        self.assertEqual(totals("deepseek"), {"opencode": 50, "deepseek": 350})
        self.assertEqual(totals("openrouter"), {"opencode": 50, "deepseek": 400})

    def test_opencode_reads_wal_only_rows_without_changing_user_directory(self) -> None:
        import signal
        from zoneinfo import ZoneInfo
        from token_galaxy import opencode

        home = self.root / "opencode-wal"
        db_path = home / "opencode.db"
        db_path.parent.mkdir(parents=True)
        t = OPENCODE_DAY_1
        old = opencode_v1(t, "glm-5", opencode_tokens(10, 5, total=15))
        new = opencode_v1(t + 60_000, "glm-5", opencode_tokens(40, 10, total=50))
        # Closing a SQLite connection checkpoints and deletes the WAL. Kill the
        # writer so the newest row stays only in the WAL.
        pid = os.fork()
        if pid == 0:
            con = sqlite3.connect(db_path)
            con.execute("PRAGMA journal_mode=WAL")
            con.execute(
                "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER,"
                " time_updated INTEGER, data TEXT)"
            )
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?, ?)",
                ("msg-old", "ses-wal", t, t, json.dumps(old)),
            )
            con.commit()
            con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?, ?)",
                ("msg-new", "ses-wal", t + 60_000, t + 60_000, json.dumps(new)),
            )
            con.commit()
            os.kill(os.getpid(), signal.SIGKILL)
            os._exit(1)
        os.waitpid(pid, 0)

        wal_path = Path(str(db_path) + "-wal")
        self.assertTrue(wal_path.is_file())
        self.assertGreater(wal_path.stat().st_size, 0)
        db_only = self.root / "opencode-db-only.db"
        shutil.copyfile(db_path, db_only)
        alone = sqlite3.connect(db_only)
        alone_text = " ".join(row[0] for row in alone.execute("SELECT data FROM message"))
        alone.close()
        self.assertIn('"input": 10', alone_text)
        self.assertNotIn('"input": 40', alone_text)

        def snapshot(root: Path) -> dict:
            listed = {}
            for path in sorted(root.rglob("*")):
                rel = str(path.relative_to(root))
                if path.is_symlink():
                    listed[rel] = ("link", os.readlink(path))
                elif path.is_file():
                    listed[rel] = ("file", path.read_bytes(), path.stat().st_mode)
                else:
                    listed[rel] = ("dir",)
            return listed

        before = snapshot(home)
        rows, _stats = opencode.collect(home, ZoneInfo("UTC"))
        after = snapshot(home)
        self.assertEqual(before, after)
        self.assertEqual(sorted(row["total_tokens"] for row in rows), [15, 50])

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
        valid_agy = {
            "step_index": 1,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": "2026-01-01T00:00:00Z",
            "model": "gemini-4-neon-high",
            "input_tokens": 1000,
            "cache_read_tokens": 0,
            "output_tokens": 0,
        }
        valid_gemini_jsonl = {
            "id": "g-line-1",
            "timestamp": "2026-01-01T00:00:00Z",
            "model": "gemini-3-flash-preview",
            "tokens": {
                "input": 1000,
                "cached": 0,
                "output": 0,
                "thoughts": 0,
                "tool": 0,
                "total": 1000,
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
            (
                "Antigravity",
                lambda home: write_lines(
                    home
                    / ".gemini"
                    / "antigravity-cli"
                    / "brain"
                    / "c1"
                    / ".system_generated"
                    / "logs"
                    / "transcript.jsonl",
                    [valid_agy],
                ),
                lambda home: (
                    home
                    / ".gemini"
                    / "antigravity-cli"
                    / "brain"
                    / "c1"
                    / ".system_generated"
                    / "logs"
                    / "transcript.jsonl"
                ),
            ),
            (
                "Gemini CLI",
                lambda home: write_lines(
                    home / ".gemini" / "tmp" / "p" / "chats" / "session-1.jsonl",
                    [valid_gemini_jsonl],
                ),
                lambda home: (
                    home / ".gemini" / "tmp" / "p" / "chats" / "session-1.jsonl"
                ),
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
        for index, source in enumerate(("Claude Code", "Codex", "DeepSeek Harness", "Antigravity", "Gemini CLI")):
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
            elif source == "DeepSeek Harness":
                good = home / ".dsh" / "sessions" / "good.jsonl"
                bad = home / ".dsh" / "sessions" / "bad.jsonl"
                lines = [DSH_LINES[0]]
            elif source == "Antigravity":
                good = (
                    home
                    / ".gemini"
                    / "antigravity-cli"
                    / "brain"
                    / "good"
                    / ".system_generated"
                    / "logs"
                    / "transcript.jsonl"
                )
                bad = (
                    home
                    / ".gemini"
                    / "antigravity-cli"
                    / "brain"
                    / "bad"
                    / ".system_generated"
                    / "logs"
                    / "transcript.jsonl"
                )
                lines = [AGY_LINES[1]]
            else:
                good = home / ".gemini" / "tmp" / "p" / "chats" / "session-good.jsonl"
                bad = home / ".gemini" / "tmp" / "p" / "chats" / "session-bad.jsonl"
                lines = [GEMINI_SESSION_JSON["messages"][1]]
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
        browser = find_playwright_chromium()
        if not browser:
            self.skipTest(browser_unavailable_message())
        wrapper = self.root / "wrapper.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            f'<iframe id="frame" src="{self.page.name}" width="900" height="900"></iframe>'
            + BILL_DOM_SCRIPT,
            encoding="utf-8",
        )
        dump = run_browser(
            browser,
            [
                "--window-size=900,900",
                "--virtual-time-budget=3000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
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


PLAYWRIGHT_BROWSERS_PATH_ENV = "PLAYWRIGHT_BROWSERS_PATH"
BROWSER_ISOLATION_FLAGS = ("--use-mock-keychain", "--password-store=basic")
_PLAYWRIGHT_CHROMIUM_RELATIVE_CANDIDATES = (
    "chrome-headless-shell-mac-arm64/chrome-headless-shell",
    "chrome-headless-shell-mac-x64/chrome-headless-shell",
    "chrome-headless-shell-linux64/chrome-headless-shell",
    "chrome-linux/chrome-headless-shell",
    "chrome-mac/headless_shell",
    "chrome-headless-shell-win64/chrome-headless-shell.exe",
    "chrome-headless-shell-win32/chrome-headless-shell.exe",
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux/chrome",
    "chrome-linux64/chrome",
    "chrome-win/chrome.exe",
    "chrome-win64/chrome.exe",
)


def _playwright_cache_roots() -> list[Path]:
    override = os.environ.get(PLAYWRIGHT_BROWSERS_PATH_ENV, "").strip()
    if override:
        root = Path(override).expanduser()
        return [root] if root.is_dir() else []
    home = Path.home()
    roots = [
        home / "Library" / "Caches" / "ms-playwright",
        home / ".cache" / "ms-playwright",
    ]
    local = os.environ.get("LOCALAPPDATA")
    if local:
        roots.append(Path(local) / "ms-playwright")
    return roots


def _playwright_browser_dir_priority(directory: Path) -> int:
    if directory.name.startswith("chromium_headless_shell-"):
        return 1
    if directory.name.startswith("chromium-"):
        return 0
    return -1


def _playwright_browser_dir_version(directory: Path) -> int:
    digits = "".join(char for char in directory.name if char.isdigit())
    return int(digits) if digits else 0


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
    except ValueError:
        return False
    return True


def find_playwright_chromium() -> str | None:
    """Return a Playwright-bundled Chromium executable, or None.

    Only Playwright's own browser cache is searched. System or owner browsers
    are never considered, so a missing Playwright Chromium skips browser tests
    instead of launching another browser.
    """
    for cache_root in _playwright_cache_roots():
        try:
            resolved_root = cache_root.resolve()
        except OSError:
            continue
        if not resolved_root.is_dir():
            continue
        try:
            directories = [
                entry
                for entry in resolved_root.iterdir()
                if entry.is_dir() and _playwright_browser_dir_priority(entry) >= 0
            ]
        except OSError:
            continue
        directories.sort(
            key=lambda entry: (
                _playwright_browser_dir_priority(entry),
                _playwright_browser_dir_version(entry),
                entry.name,
            ),
            reverse=True,
        )
        for directory in directories:
            for relative in _PLAYWRIGHT_CHROMIUM_RELATIVE_CANDIDATES:
                candidate = directory / relative
                try:
                    resolved = candidate.resolve()
                except OSError:
                    continue
                if not resolved.is_file() or not os.access(resolved, os.X_OK):
                    continue
                if not _is_within(resolved, resolved_root):
                    continue
                return str(resolved)
    return None


def browser_unavailable_message() -> str:
    return (
        "Playwright bundled Chromium was not found in the Playwright browser cache; "
        "skipping this browser test without launching any system browser. "
        "Set PLAYWRIGHT_BROWSERS_PATH to the Playwright browser cache if it is installed elsewhere."
    )


def assert_required_browser_flags(command: list[str]) -> None:
    for flag in BROWSER_ISOLATION_FLAGS:
        if flag not in command:
            raise RuntimeError(f"Browser launch is missing required isolation flag {flag}.")
    user_data_dirs = [
        argument for argument in command if argument.startswith("--user-data-dir=")
    ]
    if len(user_data_dirs) != 1 or not user_data_dirs[0].split("=", 1)[1]:
        raise RuntimeError(
            "Browser launch must use exactly one non-empty --user-data-dir= temporary profile."
        )


def browser_base_command(
    browser: str, profile_dir: Path, extra_args: list[str]
) -> list[str]:
    command = [
        browser,
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--disable-background-networking",
        "--hide-scrollbars",
        "--disable-web-security",
        "--allow-file-access-from-files",
        *BROWSER_ISOLATION_FLAGS,
        f"--user-data-dir={profile_dir}",
        *extra_args,
    ]
    assert_required_browser_flags(command)
    return command


def run_browser(
    browser: str, extra_args: list[str], *, timeout: int = 120
) -> subprocess.CompletedProcess[str]:
    with tempfile.TemporaryDirectory(prefix="tg-playwright-profile-") as profile_dir:
        command = browser_base_command(browser, Path(profile_dir), extra_args)
        return subprocess.run(command, text=True, capture_output=True, timeout=timeout)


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
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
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
        dump = run_browser(
            self.browser,
            [
                "--window-size=900,900",
                "--virtual-time-budget=3000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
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


INSIGHTS_BROWSER_SCRIPT = """
<script>
window.addEventListener('load', () => {
  const frame = document.getElementById('frame');
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  (async () => {
    try {
      await wait(300);
      const insightsButton = doc.querySelector('[data-testid="page-insights"]');
      if (insightsButton && doc.getElementById('tg-insights').hidden) insightsButton.click();
      await wait(400);
      const result = {};
      result.innerWidth = win.innerWidth;
      result.clientWidth = doc.documentElement.clientWidth;
      result.bodyScrollWidth = doc.body.scrollWidth;
      result.oldChartPresent = doc.querySelector('[data-testid="insights-turnover"]') !== null;
      result.oldTextPresent = doc.body.textContent.includes('Model turnover');
      result.testids = [...doc.querySelectorAll('[data-testid^="insights-"]')].map((node) => node.dataset.testid);
      const weekly = doc.querySelector('[data-testid="insights-weekly-champions"]');
      const half = doc.querySelector('[data-testid="insights-model-half-lives"]');
      const tieBars = [...weekly.querySelectorAll('.ins-wc-hit[data-week="2025-12-29"]')];
      result.weekly = {
        title: weekly.querySelector('h2').textContent,
        subtitle: weekly.querySelector('.ins-sub').textContent,
        tie: tieBars.map((node) => ({
          model: node.dataset.model,
          share: Number(node.dataset.share),
          tip: node.dataset.t
        })),
        tieLabel: weekly.querySelector('.ins-wc-col .ins-wc-val')?.textContent,
        legend: [...weekly.querySelectorAll('.ins-wc-legend > span')].map((node) => node.textContent),
        oneSourceMarkers: weekly.querySelectorAll('.ins-one').length,
        zeroMarkers: weekly.querySelectorAll('.ins-wc-zero').length,
        emptyWeeks: weekly.querySelectorAll('.ins-wc-miss').length,
        zeroTip: weekly.querySelector('.ins-wc-hit[data-week="2026-01-05"]')?.dataset.t,
        emptyTip: weekly.querySelector('.ins-wc-hit[data-week="2026-01-12"]')?.dataset.t,
        axis: [...weekly.querySelectorAll('.ins-x-wk span')]
          .filter((node) => win.getComputedStyle(node).visibility !== 'hidden' && node.textContent)
          .map((node) => node.textContent)
      };
      result.half = {
        title: half.querySelector('h2').textContent,
        subtitle: half.querySelector('.ins-sub').textContent,
        models: [...half.querySelectorAll('.ins-hl-row')].map((node) => node.dataset.model),
        rowLabels: [...half.querySelectorAll('.ins-hl-row > span')].map((node) => node.textContent),
        shade: half.querySelectorAll('.ins-hl-shade i').length,
        zeros: half.querySelectorAll('.ins-hl-zero').length,
        specks: half.querySelectorAll('.ins-hl-speck').length,
        legend: [...half.querySelectorAll('.ins-hl-legend > span')].map((node) => node.textContent),
        axis: [...half.querySelectorAll('.ins-hl-axis span')]
          .filter((node) => win.getComputedStyle(node).visibility !== 'hidden')
          .map((node) => node.textContent)
      };
      // Weekly champion tooltip (hover/click) and empty/zero states.
      const weeklyTip = doc.getElementById('tg-insight-tip');
      const firstBar = tieBars.find((node) => node.dataset.model === 'gpt-synth-a') || tieBars[0];
      const barRect = firstBar.getBoundingClientRect();
      firstBar.dispatchEvent(new win.PointerEvent('pointerdown', {
        bubbles: true, clientX: barRect.left + barRect.width / 2, clientY: barRect.top + barRect.height / 2
      }));
      await wait(30);
      result.weeklyTooltip = { display: weeklyTip.style.display, text: weeklyTip.textContent };
      const emptyHit = weekly.querySelector('.ins-wc-hit[data-week="2026-01-12"]');
      const emptyRect = emptyHit.getBoundingClientRect();
      emptyHit.dispatchEvent(new win.PointerEvent('pointerdown', {
        bubbles: true, clientX: emptyRect.left + emptyRect.width / 2, clientY: emptyRect.top + 20
      }));
      await wait(30);
      result.emptyTooltip = weeklyTip.textContent;

      // Model half-lives hover, click pin/reset, keyboard and Escape.
      const rows = [...half.querySelectorAll('.ins-hl-row')];
      const row = rows[0];
      const plot = row.querySelector('.ins-hl-plot');
      const plotRect = plot.getBoundingClientRect();
      const count = 5;
      const xAt = (index) => plotRect.left + ((index + 0.5) / count) * plotRect.width;
      const yAt = plotRect.top + plotRect.height / 2;
      row.dispatchEvent(new win.PointerEvent('pointermove', {
        bubbles: true, pointerType: 'mouse', clientX: xAt(0), clientY: yAt
      }));
      await wait(30);
      const halfTip = doc.getElementById('tg-hl-tip');
      const halfRect = halfTip.getBoundingClientRect();
      result.halfHover = {
        hidden: halfTip.hidden,
        text: halfTip.textContent,
        active: row.classList.contains('active'),
        valueNow: row.getAttribute('aria-valuenow'),
        rect: [halfRect.left, halfRect.top, halfRect.right, halfRect.bottom]
      };
      row.dispatchEvent(new win.MouseEvent('click', { bubbles: true, detail: 1, clientX: xAt(0), clientY: yAt }));
      await wait(20);
      row.dispatchEvent(new win.MouseEvent('click', { bubbles: true, detail: 1, clientX: xAt(0), clientY: yAt }));
      await wait(20);
      result.halfClickReset = { hidden: halfTip.hidden };
      row.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, key: 'Home' }));
      await wait(10);
      row.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
      await wait(20);
      result.halfKey = {
        hidden: halfTip.hidden,
        text: halfTip.textContent,
        valueNow: row.getAttribute('aria-valuenow')
      };
      row.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
      await wait(20);
      result.halfDown = {
        focused: doc.activeElement?.dataset?.model ?? '',
        text: halfTip.textContent,
        hidden: halfTip.hidden
      };
      row.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
      await wait(20);
      result.escapeHidden = halfTip.hidden;

      // Full-page PNG export preview from the same page, with a fixed local date.
      const RealDate = win.Date;
      const fixedMs = new RealDate(2027, 0, 15, 12, 0, 0).getTime();
      const MockDate = function (...args) {
        if (!new.target) return new RealDate(fixedMs).toString();
        return args.length === 0 ? new RealDate(fixedMs) : new RealDate(...args);
      };
      MockDate.now = () => fixedMs;
      MockDate.parse = RealDate.parse;
      MockDate.UTC = RealDate.UTC;
      MockDate.prototype = RealDate.prototype;
      win.Date = MockDate;
      doc.getElementById('tg-save-image').click();
      const overlay = doc.getElementById('tg-export-overlay');
      let tries = 0;
      while ((overlay.dataset.state === 'busy' || !overlay.dataset.state) && tries < 100) {
        await wait(50);
        tries += 1;
      }
      const canvas = doc.getElementById('tg-export-insights-preview');
      result.export = {
        state: overlay.dataset.state,
        sections: overlay.dataset.sections,
        sectionsMeta: doc.getElementById('tg-export-meta-sections')?.textContent,
        width: Number(overlay.dataset.width),
        height: Number(overlay.dataset.height),
        filename: overlay.dataset.filename,
        canvas: canvas ? [canvas.width, canvas.height, canvas.toDataURL('image/png').length] : null,
        error: doc.getElementById('tg-export-notice-text')?.textContent ?? ''
      };
      const resultNode = document.createElement('pre');
      resultNode.id = 'tg-insights-browser-result';
      resultNode.textContent = JSON.stringify(result);
      document.body.append(resultNode);
      const output = document.createElement('pre');
      output.id = 'tg-insights-browser-output';
      output.textContent = JSON.stringify({ error: null });
      document.body.append(output);
    } catch (error) {
      const output = document.createElement('pre');
      output.id = 'tg-insights-browser-output';
      output.textContent = JSON.stringify({ error: String((error && error.stack) || error) });
      document.body.append(output);
    }
  })();
});
</script>
"""


def insights_browser_payload() -> dict:
    """Synthetic cross-year ties, zeros, empty weeks and source gaps only."""
    return {
        "dataset": {
            "formatVersion": 1,
            "sources": [
                {
                    "sourceId": "src-synth-codex",
                    "agent": "codex",
                    "timezone": "UTC",
                    "coverage": {"from": "2025-12-29", "to": "2026-02-01"},
                    "rows": [
                        {"date": "2025-12-30", "model": "gpt-synth-a", "totalTokens": 25},
                        {"date": "2026-01-02", "model": "gpt-synth-a", "totalTokens": 15},
                        {"date": "2026-01-03", "model": "claude-synth-c", "totalTokens": 20},
                        {"date": "2026-01-05", "model": "gpt-synth-a", "totalTokens": 0},
                        {"date": "2026-01-26", "model": "gpt-synth-a", "totalTokens": 90},
                    ],
                },
                {
                    "sourceId": "src-synth-deepseek",
                    "agent": "deepseek",
                    "timezone": "UTC",
                    "coverage": {"from": "2025-12-29", "to": "2026-02-01"},
                    "rows": [
                        {"date": "2025-12-31", "model": "deepseek-synth-b", "totalTokens": 40},
                        {"date": "2026-01-19", "model": "deepseek-synth-b", "totalTokens": 60},
                        {"date": "2026-01-26", "model": "deepseek-synth-b", "totalTokens": 10},
                    ],
                },
            ],
        },
        "insights": {
            "hours": [[3] + [0] * 23] + [[0] * 24 for _ in range(6)],
            "tools": [
                {"agent": "Codex", "input": 1000, "cached": 400, "output": 100, "calls": 10}
            ],
            "spend": [
                {"month": "2025-12", "usd": 1.5, "tokens": 100},
                {"month": "2026-01", "usd": None, "tokens": 100},
            ],
        },
    }


class InsightsBrowserTests(unittest.TestCase):
    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        page = self.root / "insights-browser.html"
        page.write_text(
            html_module.render_html(insights_browser_payload()), encoding="utf-8"
        )
        self.page = page

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _run(self, width: int, height: int) -> dict:
        wrapper = self.root / f"wrapper-{width}.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0;background:#05060a}iframe{display:block;"
            f"width:{width}px;height:{height}px;border:0}}</style>"
            '<iframe id="frame" src="insights-browser.html"></iframe>'
            + INSIGHTS_BROWSER_SCRIPT,
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                f"--window-size={width},{height}",
                "--virtual-time-budget=12000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=180,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        output = re.search(
            r'<pre id="tg-insights-browser-output">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(output, dump.stdout[-1200:])
        status = json.loads(html_std.unescape(output.group(1)))
        self.assertIsNone(status["error"], status["error"])
        result = re.search(
            r'<pre id="tg-insights-browser-result">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(result, dump.stdout[-1200:])
        return json.loads(html_std.unescape(result.group(1)))

    def test_desktop_dom_export_and_old_chart_removal(self) -> None:
        result = self._run(900, 3300)
        self.assertEqual(result["innerWidth"], 900)
        self.assertEqual(result["bodyScrollWidth"], 900)
        self.assertFalse(result["oldChartPresent"])
        self.assertFalse(result["oldTextPresent"])
        expected_ids = [
            "insights-totals",
            "insights-top-models",
            "insights-share-lab",
            "insights-weekly-champions",
            "insights-model-half-lives",
            "insights-open-weight",
            "insights-staying-power",
            "insights-bill",
            "insights-rhythm",
            "insights-tools",
        ]
        self.assertEqual(result["testids"], expected_ids)

        weekly = result["weekly"]
        self.assertEqual(weekly["title"], "Weekly champions")
        self.assertEqual(weekly["subtitle"], "Dec 29, 2025 – Feb 1, 2026 · 5 weeks")
        self.assertEqual(
            sorted((bar["model"], bar["share"]) for bar in weekly["tie"]),
            [("deepseek-synth-b", 0.4), ("gpt-synth-a", 0.4)],
        )
        gpt_tie = next(bar for bar in weekly["tie"] if bar["model"] == "gpt-synth-a")
        self.assertIn("Week of Dec 29, 2025", gpt_tie["tip"])
        self.assertIn("40%", gpt_tie["tip"])
        self.assertIn("GPT Synth A", gpt_tie["tip"])
        self.assertEqual(weekly["tieLabel"], "40%")
        self.assertEqual(
            weekly["legend"], ["GPT Synth A", "DeepSeek Synth B", "One source"]
        )
        self.assertEqual(weekly["oneSourceMarkers"], 2)
        self.assertEqual(weekly["zeroMarkers"], 1)
        self.assertEqual(weekly["emptyWeeks"], 1)
        self.assertIn("0% · recorded zero", weekly["zeroTip"])
        self.assertEqual(weekly["emptyTip"], "Week of Jan 12, 2026\nNo records")
        self.assertIn("Dec 29, 2025", weekly["axis"])
        self.assertIn("Jan 5, 2026", weekly["axis"])
        self.assertIn("Jan 26", weekly["axis"])
        self.assertEqual(result["weeklyTooltip"]["display"], "block")
        self.assertIn("GPT Synth A", result["weeklyTooltip"]["text"])
        self.assertIn("Week of Dec 29, 2025", result["weeklyTooltip"]["text"])
        self.assertIn("40%", result["weeklyTooltip"]["text"])
        self.assertIn("No records", result["emptyTooltip"])

        half = result["half"]
        self.assertEqual(half["title"], "Model half-lives")
        self.assertEqual(
            half["subtitle"], "Weekly token share · Dec 29, 2025 – Feb 1, 2026"
        )
        self.assertEqual(
            half["models"], ["gpt-synth-a", "deepseek-synth-b", "claude-synth-c"]
        )
        self.assertEqual(
            half["rowLabels"], ["GPT Synth A", "DeepSeek Synth B", "Synth C"]
        )
        self.assertEqual(half["shade"], 2)
        self.assertEqual(half["zeros"], 1)
        self.assertEqual(
            half["legend"], ["DeepSeek", "Anthropic", "OpenAI", "One source"]
        )
        self.assertIn("Jan 2026", half["axis"])
        self.assertIn("Feb 2026", half["axis"])
        self.assertFalse(result["halfHover"]["hidden"])
        self.assertTrue(result["halfHover"]["active"])
        self.assertEqual(result["halfHover"]["valueNow"], "1")
        self.assertIn("GPT Synth A", result["halfHover"]["text"])
        self.assertIn("Week of Dec 29, 2025", result["halfHover"]["text"])
        self.assertIn("40.00%", result["halfHover"]["text"])
        self.assertTrue(result["halfClickReset"]["hidden"])
        self.assertFalse(result["halfKey"]["hidden"])
        self.assertEqual(result["halfKey"]["valueNow"], "2")
        self.assertIn("Week of Jan 5, 2026", result["halfKey"]["text"])
        self.assertEqual(result["halfDown"]["focused"], "deepseek-synth-b")
        self.assertIn("DeepSeek Synth B", result["halfDown"]["text"])
        self.assertTrue(result["escapeHidden"])

        exported = result["export"]
        self.assertEqual(exported["state"], "ready")
        self.assertEqual(
            exported["sections"],
            "totals,top-models,share-lab,weekly-champions,model-half-lives,"
            "open-weight,staying-power,bill,rhythm,tools",
        )
        self.assertEqual(exported["sectionsMeta"], "10 / 10")
        self.assertEqual(exported["width"], 2400)
        self.assertGreater(exported["height"], 3000)
        self.assertEqual(exported["filename"], "token-insights-2027-01-15.png")
        self.assertIsNotNone(exported["canvas"])
        self.assertEqual(exported["canvas"][0], 2400)
        self.assertEqual(exported["canvas"][1], exported["height"])
        self.assertGreater(exported["canvas"][2], 50000)
        self.assertEqual(exported["error"], "")

    def test_320px_narrow_interaction_and_export(self) -> None:
        result = self._run(320, 4300)
        self.assertEqual(result["innerWidth"], 320)
        self.assertEqual(result["clientWidth"], 320)
        self.assertLessEqual(result["bodyScrollWidth"], 320)
        self.assertFalse(result["oldChartPresent"])
        self.assertFalse(result["oldTextPresent"])
        self.assertEqual(result["weekly"]["tieLabel"], "40%")
        self.assertEqual(result["weekly"]["legend"][-1], "One source")
        self.assertEqual(result["weekly"]["oneSourceMarkers"], 2)
        self.assertEqual(result["half"]["shade"], 2)
        self.assertIn("Jan 2026", result["half"]["axis"])
        # Narrow layout hides alternating/extra axis ticks instead of overflowing.
        self.assertLessEqual(len(result["half"]["axis"]), 2)
        self.assertEqual(result["weeklyTooltip"]["display"], "block")
        self.assertIn("GPT Synth A", result["weeklyTooltip"]["text"])
        self.assertIn("40%", result["weeklyTooltip"]["text"])
        self.assertFalse(result["halfHover"]["hidden"])
        left, top, right, bottom = result["halfHover"]["rect"]
        self.assertGreaterEqual(left, 0)
        self.assertLessEqual(right, 320)
        self.assertGreaterEqual(top, 0)
        self.assertLessEqual(bottom, 4300)
        self.assertIn("GPT Synth A", result["halfHover"]["text"])
        self.assertIn("40.00%", result["halfHover"]["text"])
        self.assertTrue(result["halfClickReset"]["hidden"])
        self.assertEqual(result["halfKey"]["valueNow"], "2")
        self.assertTrue(result["escapeHidden"])
        exported = result["export"]
        self.assertEqual(exported["state"], "ready")
        self.assertIn("weekly-champions", exported["sections"])
        self.assertIn("model-half-lives", exported["sections"])
        self.assertNotIn("turnover", exported["sections"])
        self.assertEqual(exported["sectionsMeta"], "10 / 10")
        self.assertEqual(exported["width"], 2400)
        self.assertGreater(exported["height"], 3000)
        self.assertGreater(exported["canvas"][2], 50000)


EXPORT_FILENAME_BROWSER_SCRIPT = """
<script>
window.addEventListener('load', () => {
  const frame = document.getElementById('frame');
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  (async () => {
    try {
      const RealDate = win.Date;
      let fixedMs = new RealDate(2027, 0, 15, 12, 0, 0).getTime();
      const MockDate = function (...args) {
        if (!new.target) return new RealDate(fixedMs).toString();
        return args.length === 0 ? new RealDate(fixedMs) : new RealDate(...args);
      };
      MockDate.now = () => fixedMs;
      MockDate.parse = RealDate.parse;
      MockDate.UTC = RealDate.UTC;
      MockDate.prototype = RealDate.prototype;
      win.Date = MockDate;

      const downloads = [];
      win.HTMLAnchorElement.prototype.click = function () {
        if (this.download) downloads.push(this.download);
      };
      // Keep the virtual clock deterministic: the save flow and anchor handler
      // still run for real, while PNG encoding is stubbed for this name test.
      win.HTMLCanvasElement.prototype.toBlob = function (callback) {
        callback(new win.Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
      };
      const waitReady = async () => {
        const overlay = doc.getElementById('tg-export-overlay');
        let tries = 0;
        while ((overlay.dataset.state === 'busy' || !overlay.dataset.state) && tries < 200) {
          await wait(25);
          tries += 1;
        }
        if (overlay.dataset.state !== 'ready') {
          throw new Error(
            'export not ready: ' + overlay.dataset.state +
            ' kind=' + (overlay.dataset.errorKind || '') +
            ' notice=' + (doc.getElementById('tg-export-notice-text')?.textContent || '')
          );
        }
        return overlay;
      };
      const saveCurrent = async () => {
        const before = downloads.length;
        doc.getElementById('tg-export-save').click();
        let tries = 0;
        while (downloads.length === before && tries < 200) {
          await wait(10);
          tries += 1;
        }
        if (downloads.length === before) throw new Error('download was not triggered');
        await wait(20);
        return downloads[downloads.length - 1];
      };
      const openGalaxy = async () => {
        const overlay = doc.getElementById('tg-export-overlay');
        if (!overlay.hidden) {
          doc.getElementById('tg-export-cancel').click();
          await wait(20);
        }
        doc.getElementById('tg-save-image').click();
        return await waitReady();
      };
      const openInsights = async () => {
        doc.getElementById('tg-save-image').click();
        return await waitReady();
      };

      await wait(250);
      const result = { names: {} };

      await openGalaxy();
      result.names.modelWide = await saveCurrent();

      await openGalaxy();
      doc.getElementById('tg-export-size-square').click();
      await waitReady();
      result.names.modelSquare = await saveCurrent();

      doc.querySelectorAll('#grp button')[1].click();
      await wait(80);
      await openGalaxy();
      result.names.toolWide = await saveCurrent();

      await openGalaxy();
      doc.getElementById('tg-export-size-square').click();
      await waitReady();
      result.names.toolSquare = await saveCurrent();

      doc.querySelector('[data-testid="page-insights"]').click();
      await wait(400);
      await openInsights();
      result.names.insights = await saveCurrent();

      doc.querySelector('[data-testid="page-galaxy"]').click();
      await wait(400);
      doc.querySelectorAll('#grp button')[0].click();
      await wait(80);

      fixedMs = new RealDate(2027, 0, 15, 23, 59, 0).getTime();
      doc.getElementById('tg-save-image').click();
      const midnightOverlay = await waitReady();
      const previewName = midnightOverlay.dataset.filename;
      fixedMs = new RealDate(2027, 0, 16, 0, 1, 0).getTime();
      const beforeMidnightSave = downloads.length;
      doc.getElementById('tg-export-save').click();
      const clickName = midnightOverlay.dataset.filename;
      let midnightTries = 0;
      while (downloads.length === beforeMidnightSave && midnightTries < 200) {
        await wait(10);
        midnightTries += 1;
      }
      const savedName = downloads[downloads.length - 1];
      await wait(20);
      result.midnight = {
        previewName,
        savedName,
        clickName
      };

      fixedMs = new RealDate(2027, 0, 16, 12, 0, 0).getTime();
      await openGalaxy();
      const first = await saveCurrent();
      await openGalaxy();
      const second = await saveCurrent();
      result.repeat = { first, second };

      const resultNode = document.createElement('pre');
      resultNode.id = 'tg-export-filename-result';
      resultNode.textContent = JSON.stringify(result);
      document.body.append(resultNode);
      const output = document.createElement('pre');
      output.id = 'tg-export-filename-output';
      output.textContent = JSON.stringify({ error: null });
      document.body.append(output);
    } catch (error) {
      const output = document.createElement('pre');
      output.id = 'tg-export-filename-output';
      output.textContent = JSON.stringify({ error: String((error && error.stack) || error) });
      document.body.append(output);
    }
  })();
});
</script>
"""


class ExportFilenameBrowserTests(unittest.TestCase):
    """Standalone page save names with synthetic data and a fixed local clock."""

    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "export-browser.html").write_text(
            html_module.render_html(insights_browser_payload()), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_standalone_default_names_use_click_time_local_date(self) -> None:
        wrapper = self.root / "export-wrapper.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0;background:#05060a}iframe{display:block;"
            "width:900px;height:2200px;border:0}</style>"
            '<iframe id="frame" src="export-browser.html"></iframe>'
            + EXPORT_FILENAME_BROWSER_SCRIPT,
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                "--window-size=900,2200",
                "--virtual-time-budget=20000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=180,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        output = re.search(
            r'<pre id="tg-export-filename-output">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(output, dump.stdout[-1500:])
        status = json.loads(html_std.unescape(output.group(1)))
        self.assertIsNone(status["error"], status["error"])
        result = re.search(
            r'<pre id="tg-export-filename-result">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(result, dump.stdout[-1500:])
        data = json.loads(html_std.unescape(result.group(1)))
        names = data["names"]
        self.assertEqual(names["modelWide"], "token-galaxy-by-model-2027-01-15.png")
        self.assertEqual(
            names["modelSquare"], "token-galaxy-by-model-square-2027-01-15.png"
        )
        self.assertEqual(names["toolWide"], "token-galaxy-by-tool-2027-01-15.png")
        self.assertEqual(
            names["toolSquare"], "token-galaxy-by-tool-square-2027-01-15.png"
        )
        self.assertEqual(names["insights"], "token-insights-2027-01-15.png")
        midnight = data["midnight"]
        self.assertEqual(
            midnight["previewName"], "token-galaxy-by-model-2027-01-15.png"
        )
        self.assertEqual(
            midnight["savedName"], "token-galaxy-by-model-2027-01-16.png"
        )
        self.assertEqual(
            midnight["clickName"], "token-galaxy-by-model-2027-01-16.png"
        )
        self.assertEqual(
            data["repeat"],
            {
                "first": "token-galaxy-by-model-2027-01-16.png",
                "second": "token-galaxy-by-model-2027-01-16.png",
            },
        )


PROTOTYPE_TIE_PROBE = """
<script>
window.addEventListener('load', function () {
  setTimeout(function () {
    try {
      var cols = [].slice.call(document.querySelectorAll('.wc .col'));
      var headings = [].slice.call(document.querySelectorAll('#q section.c h2')).map(function (h) {
        return h.textContent;
      });
      var result = {
        oldTurnover: headings.some(function (text) {
          return text.indexOf('Model turnover') !== -1;
        }),
        title: headings.filter(function (text) { return text === 'Weekly champions'; })[0] ?? '',
        cols: cols.map(function (col) {
          return {
            flexDirection: getComputedStyle(col).flexDirection,
            value: (col.querySelector('.val') || {}).textContent || '',
            hits: [].slice.call(col.querySelectorAll('.hit')).map(function (hit) {
              var r = hit.getBoundingClientRect();
              return {
                left: r.left, top: r.top, right: r.right, bottom: r.bottom,
                oneMarkers: hit.querySelectorAll('.one').length
              };
            })
          };
        }),
        legend: [].slice.call(document.querySelectorAll('.wc ~ .lg.new > span')).map(function (s) {
          return s.textContent;
        }),
        halfLegend: [].slice.call(document.querySelectorAll('#q section.c')).filter(function (c) {
          var h = c.querySelector('h2');
          return h && h.textContent === 'Model half-lives';
        }).flatMap(function (c) {
          return [].slice.call(c.querySelectorAll('.lg.new > span')).map(function (s) {
            return s.textContent;
          });
        }),
        halfRows: [].slice.call(document.querySelectorAll('#q section.c')).filter(function (c) {
          var h = c.querySelector('h2');
          return h && h.textContent === 'Model half-lives';
        }).flatMap(function (c) {
          return [].slice.call(c.querySelectorAll('.row')).map(function (row) {
            return {
              model: row.querySelector('span').getAttribute('title'),
              color: getComputedStyle(row.querySelector('.plot')).color
            };
          });
        })
      };
      var out = document.createElement('pre');
      out.id = 'proto-result';
      out.textContent = JSON.stringify(result);
      document.body.appendChild(out);
    } catch (error) {
      var err = document.createElement('pre');
      err.id = 'proto-error';
      err.textContent = String((error && error.stack) || error);
      document.body.appendChild(err);
    }
  }, 250);
});
</script>
"""


class PrototypeTieLayoutTests(unittest.TestCase):
    """Regression for the docs prototype side-by-side tied champion bars."""

    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        prototype = (ROOT / "docs" / "insights-prototype.html").read_text(encoding="utf-8")
        marker = "/*DATA*/{rows:[],hours:[],tools:[],spend:[]}"
        self.assertEqual(prototype.count(marker), 1)
        payload = {
            "rows": [
                ["2026-04-06", "codex", "gpt-tie-a", 50],
                ["2026-04-06", "codex", "gpt-tie-b", 50],
                ["2026-04-13", "deepseek", "deepseek-other", 100],
                ["2026-04-13", "deepseek", "glm-5.3", 20],
                ["2026-04-13", "deepseek", "kimi-k2", 10],
            ],
            "hours": [[3] + [0] * 23] + [[0] * 24 for _ in range(6)],
            "tools": [{"agent": "Codex", "input": 1000, "cached": 400, "output": 100, "calls": 10}],
            "spend": [{"month": "2026-04", "usd": 1.0, "tokens": 100}],
        }
        page = prototype.replace(marker, json.dumps(payload))
        (self.root / "prototype.html").write_text(page, encoding="utf-8")
        (self.root / "prototype-probe.html").write_text(
            page.replace("</html>", PROTOTYPE_TIE_PROBE + "</html>"), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _run(self, width: int) -> dict:
        wrapper = self.root / f"wrap-{width}.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0}iframe{display:block;"
            f"width:{width}px;height:2400px;border:0}}</style>"
            '<iframe id="frame" src="prototype-probe.html"></iframe>'
            '<script>window.addEventListener("load",function(){'
            'var frame=document.getElementById("frame");setTimeout(function(){'
            'var doc=frame.contentDocument;var ready=doc.getElementById("proto-result");'
            'var err=doc.getElementById("proto-error");var pre=document.createElement("pre");'
            'pre.id="proto-outer";pre.textContent=ready?ready.textContent:("ERR:"+(err?err.textContent:"missing"));'
            'document.body.appendChild(pre);},600);});</script>',
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                f"--window-size={max(width, 700)},2400",
                "--virtual-time-budget=4000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=120,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        match = re.search(r'<pre id="proto-outer">(.*?)</pre>', dump.stdout, re.S)
        self.assertIsNotNone(match, dump.stdout[-1000:])
        text = html_std.unescape(match.group(1))
        self.assertFalse(text.startswith("ERR:"), text)
        return json.loads(text)

    def test_tied_champion_bars_are_side_by_side_at_900_and_320(self) -> None:
        for width in (900, 320):
            with self.subTest(width=width):
                result = self._run(width)
                self.assertFalse(result["oldTurnover"])
                self.assertEqual(result["title"], "Weekly champions")
                first = result["cols"][0]
                self.assertEqual(first["flexDirection"], "row")
                self.assertEqual(first["value"], "50%")
                self.assertEqual(len(first["hits"]), 2)
                left, right = first["hits"]
                self.assertEqual(left["oneMarkers"], 1)
                self.assertEqual(right["oneMarkers"], 1)
                self.assertLessEqual(abs(left["top"] - right["top"]), 0.5)
                self.assertLessEqual(abs(left["bottom"] - right["bottom"]), 0.5)
                self.assertGreater(right["left"], left["left"])
                self.assertGreaterEqual(right["left"], left["right"] - 0.5)
                self.assertIn("One source", result["legend"])
                self.assertIn("Z.ai", result["halfLegend"])
                self.assertIn("Other", result["halfLegend"])
                half_colors = {row["model"]: row["color"] for row in result["halfRows"]}
                self.assertEqual(half_colors.get("glm-5.3"), "rgb(152, 135, 239)")
                self.assertEqual(half_colors.get("kimi-k2"), "rgb(125, 129, 144)")


TIE_SOURCE_PROBE = """
<script>
window.addEventListener('load', function () {
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  (async function () {
    try {
      await wait(300);
      var button = document.querySelector('[data-testid="page-insights"]');
      if (button && document.getElementById('tg-insights').hidden) button.click();
      await wait(400);
      var hits = [].slice.call(document.querySelectorAll('.ins-wc-hit[data-week="2026-04-06"]'));
      var result = {
        hits: hits.map(function (hit) {
          var rect = hit.getBoundingClientRect();
          var markers = hit.querySelectorAll('.ins-one');
          var marker = markers[0] ? markers[0].getBoundingClientRect() : null;
          return {
            model: hit.dataset.model,
            share: hit.dataset.share,
            oneMarkers: markers.length,
            hitCenter: (rect.left + rect.right) / 2,
            markerCenter: marker ? (marker.left + marker.right) / 2 : null,
            top: rect.top
          };
        }),
        firstColumnMarkers: document.querySelectorAll('.ins-wc-col:first-child .ins-one').length,
        legend: [].slice.call(document.querySelectorAll('.ins-wc-legend > span')).map(function (s) {
          return s.textContent;
        }),
        exportState: null,
        exportSections: null,
        exportHeight: null
      };
      document.getElementById('tg-save-image').click();
      var overlay = document.getElementById('tg-export-overlay');
      var tries = 0;
      while (overlay && (overlay.dataset.state === 'busy' || !overlay.dataset.state) && tries < 150) {
        await wait(50);
        tries++;
      }
      result.exportState = overlay ? overlay.dataset.state : '';
      result.exportSections = overlay ? overlay.dataset.sections : '';
      result.exportHeight = overlay ? Number(overlay.dataset.height) : null;
      var pre = document.createElement('pre');
      pre.id = 'tie-result';
      pre.textContent = JSON.stringify(result);
      document.body.appendChild(pre);
    } catch (error) {
      var err = document.createElement('pre');
      err.id = 'tie-error';
      err.textContent = String((error && error.stack) || error);
      document.body.appendChild(err);
    }
  })();
});
</script>
"""


class TieChampionSingleSourceTests(unittest.TestCase):
    """Regression: every tied bar carries its own One source marker."""

    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        payload = {
            "dataset": {
                "formatVersion": 1,
                "sources": [
                    {
                        "sourceId": "src-tie-codex",
                        "agent": "codex",
                        "timezone": "UTC",
                        "coverage": {"from": "2026-04-06", "to": "2026-04-06"},
                        "rows": [
                            {"date": "2026-04-06", "model": "gpt-tie-a", "totalTokens": 50},
                            {"date": "2026-04-06", "model": "gpt-tie-b", "totalTokens": 50},
                        ],
                    },
                    {
                        "sourceId": "src-tie-deepseek",
                        "agent": "deepseek",
                        "timezone": "UTC",
                        "coverage": {"from": "2026-04-13", "to": "2026-04-13"},
                        "rows": [
                            {"date": "2026-04-13", "model": "deepseek-other", "totalTokens": 10},
                        ],
                    },
                ],
            },
            "insights": None,
        }
        page = html_module.render_html(payload)
        (self.root / "tie.html").write_text(
            page.replace("</body>", TIE_SOURCE_PROBE + "</body>"), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_each_tied_bar_has_one_centered_marker_and_export_ready(self) -> None:
        wrapper = self.root / "wrap.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0}iframe{display:block;width:900px;height:2200px;border:0}</style>"
            '<iframe id="frame" src="tie.html"></iframe>'
            '<script>window.addEventListener("load",function(){var n=0;var t=setInterval(function(){'
            'n++;var f=document.getElementById("frame"),d=f.contentDocument;'
            'var r=d.getElementById("tie-result"),e=d.getElementById("tie-error");'
            'if(r||e||n>120){clearInterval(t);var p=document.createElement("pre");'
            'p.id="tie-outer";p.textContent=r?r.textContent:("ERR:"+(e?e.textContent:"missing"));'
            'document.body.appendChild(p);}},100);});</script>',
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                "--window-size=900,2200",
                "--virtual-time-budget=12000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=120,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        match = re.search(r'<pre id="tie-outer">(.*?)</pre>', dump.stdout, re.S)
        self.assertIsNotNone(match, dump.stdout[-1000:])
        text = html_std.unescape(match.group(1))
        self.assertFalse(text.startswith("ERR:"), text)
        result = json.loads(text)
        self.assertEqual(len(result["hits"]), 2)
        self.assertEqual(sorted(hit["model"] for hit in result["hits"]), ["gpt-tie-a", "gpt-tie-b"])
        for hit in result["hits"]:
            self.assertEqual(hit["share"], "0.5")
            self.assertEqual(hit["oneMarkers"], 1)
            self.assertIsNotNone(hit["markerCenter"])
            self.assertLessEqual(abs(hit["markerCenter"] - hit["hitCenter"]), 0.5)
        self.assertLessEqual(abs(result["hits"][0]["top"] - result["hits"][1]["top"]), 0.5)
        self.assertEqual(result["firstColumnMarkers"], 2)
        self.assertIn("One source", result["legend"])
        self.assertEqual(result["exportState"], "ready")
        self.assertIn("weekly-champions", result["exportSections"])
        self.assertGreater(result["exportHeight"], 2500)


class BrowserLaunchConfigTests(unittest.TestCase):
    """Guarantees browser tests only launch isolated Playwright Chromium."""

    REQUIRED_FLAGS = ("--use-mock-keychain", "--password-store=basic")
    FORBIDDEN_SYSTEM_FALLBACKS = (
        "/Applications/" + "Google Chrome.app",
        "google-" + "chrome",
        "chromium-" + "browser",
        "find_" + "chrome",
        "shutil." + "which",
    )

    def test_command_builder_requires_isolation_flags_and_single_profile(self) -> None:
        command = browser_base_command(
            "/fake/playwright-chromium",
            Path("/tmp/tg-profile"),
            ["--dump-dom", "file:///synthetic.html"],
        )
        for flag in self.REQUIRED_FLAGS:
            self.assertIn(flag, command)
        self.assertIn("--user-data-dir=/tmp/tg-profile", command)
        self.assertEqual(
            len([arg for arg in command if arg.startswith("--user-data-dir=")]), 1
        )
        for flag in self.REQUIRED_FLAGS:
            broken = [arg for arg in command if arg != flag]
            with self.assertRaises(RuntimeError):
                assert_required_browser_flags(broken)
        missing_profile = [
            arg for arg in command if not arg.startswith("--user-data-dir=")
        ]
        with self.assertRaises(RuntimeError):
            assert_required_browser_flags(missing_profile)
        duplicate_profile = command + ["--user-data-dir=/tmp/other"]
        with self.assertRaises(RuntimeError):
            assert_required_browser_flags(duplicate_profile)

    def test_run_browser_uses_unique_temp_profiles_and_cleans_them(self) -> None:
        seen_profiles = []
        seen_commands = []

        def fake_run(command, **kwargs):
            assert_required_browser_flags(command)
            self.assertEqual(kwargs.get("text"), True)
            self.assertEqual(kwargs.get("capture_output"), True)
            profile_arg = next(
                arg for arg in command if arg.startswith("--user-data-dir=")
            )
            profile = Path(profile_arg.split("=", 1)[1])
            self.assertTrue(profile.is_dir())
            seen_profiles.append(profile)
            seen_commands.append(command)
            return subprocess.CompletedProcess(command, 0, "", "")

        with mock.patch.object(subprocess, "run", side_effect=fake_run):
            first = run_browser("/fake/playwright-chromium", ["--dump-dom", "file:///a"])
            second = run_browser("/fake/playwright-chromium", ["--dump-dom", "file:///b"])
        self.assertEqual(first.returncode, 0)
        self.assertEqual(second.returncode, 0)
        self.assertEqual(len(seen_profiles), 2)
        self.assertNotEqual(seen_profiles[0], seen_profiles[1])
        for profile in seen_profiles:
            self.assertFalse(profile.exists())
        for command in seen_commands:
            for flag in self.REQUIRED_FLAGS:
                self.assertIn(flag, command)
            self.assertNotIn("/Applications/" + "Google Chrome.app", " ".join(command))

    def test_missing_playwright_chromium_is_reported_without_system_fallback(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tg-missing-playwright-") as temp_name:
            root = Path(temp_name)
            missing_root = root / "missing-cache"
            with mock.patch.dict(
                os.environ, {PLAYWRIGHT_BROWSERS_PATH_ENV: str(missing_root)}
            ):
                self.assertIsNone(find_playwright_chromium())
            cache_bin = (
                root
                / "chromium_headless_shell-9999"
                / "chrome-headless-shell-mac-arm64"
                / "chrome-headless-shell"
            )
            cache_bin.parent.mkdir(parents=True)
            cache_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            cache_bin.chmod(0o755)
            with mock.patch.dict(
                os.environ, {PLAYWRIGHT_BROWSERS_PATH_ENV: str(root)}
            ):
                self.assertEqual(
                    find_playwright_chromium(), str(cache_bin.resolve())
                )
        message = browser_unavailable_message()
        self.assertIn("Playwright bundled Chromium", message)
        self.assertIn("skipping", message.lower())
        self.assertIn("without launching", message.lower())
        self.assertIn("PLAYWRIGHT_BROWSERS_PATH", message)

    def test_both_browser_scripts_have_isolation_flags_and_no_system_fallback(self) -> None:
        for relative in ("tests/test_token_galaxy.py", "tools/make-screenshot.py"):
            source = (ROOT / relative).read_text(encoding="utf-8")
            for flag in ("--use-mock-keychain", "--password-store=basic", "--user-data-dir="):
                self.assertIn(flag, source, relative)
            for forbidden in self.FORBIDDEN_SYSTEM_FALLBACKS:
                self.assertNotIn(forbidden, source, relative)

    def test_make_screenshot_browser_command_and_missing_browser_message(self) -> None:
        import importlib.util

        module_path = ROOT / "tools" / "make-screenshot.py"
        spec = importlib.util.spec_from_file_location("tg_make_screenshot_test", module_path)
        self.assertIsNotNone(spec)
        if spec is None or spec.loader is None:
            self.fail("Could not load tools/make-screenshot.py")
            return
        module = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(module)
        except (ImportError, SystemExit):
            self.skipTest("Pillow is not available to import tools/make-screenshot.py")
        command = module.browser_command(
            "/fake/playwright-chromium",
            "file:///synthetic.html",
            Path("/tmp/tg-profile"),
            dump_dom=True,
        )
        for flag in self.REQUIRED_FLAGS:
            self.assertIn(flag, command)
        self.assertIn("--user-data-dir=/tmp/tg-profile", command)
        for flag in self.REQUIRED_FLAGS:
            broken = [arg for arg in command if arg != flag]
            with self.assertRaises(RuntimeError):
                module.assert_required_browser_flags(broken)
        with tempfile.TemporaryDirectory(prefix="tg-missing-playwright-") as temp_name:
            with mock.patch.dict(
                os.environ,
                {module.PLAYWRIGHT_BROWSERS_PATH_ENV: str(Path(temp_name) / "missing")},
            ):
                self.assertIsNone(module.find_playwright_chromium())
                with self.assertRaises(SystemExit) as raised:
                    module.playwright_chromium_path()
        message = str(raised.exception)
        self.assertIn("Playwright bundled Chromium", message)
        self.assertIn("no system browser", message.lower())


VENDOR_LABEL_PROBE = """
<script>
window.addEventListener('load', function () {
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  (async function () {
    try {
      await wait(300);
      var button = document.querySelector('[data-testid="page-insights"]');
      if (button && document.getElementById('tg-insights').hidden) button.click();
      await wait(400);
      var weekly = document.querySelector('[data-testid="insights-weekly-champions"]');
      var half = document.querySelector('[data-testid="insights-model-half-lives"]');
      var weeklyHit = weekly.querySelector('.ins-wc-hit[data-model]');
      var result = {
        weeklyLabel: weekly.querySelector('.ins-wc-val')?.textContent ?? '',
        weeklyShare: weeklyHit ? weeklyHit.dataset.share : null,
        weeklyTip: weeklyHit ? weeklyHit.dataset.t : '',
        halfLegend: half ? [].slice.call(half.querySelectorAll('.ins-hl-legend > span')).map(function (span) {
          var dot = span.querySelector('i');
          return {
            label: span.textContent,
            color: dot ? window.getComputedStyle(dot).backgroundColor : ''
          };
        }) : [],
        halfRows: half ? [].slice.call(half.querySelectorAll('.ins-hl-row')).map(function (row) {
          var plot = row.querySelector('.ins-hl-plot');
          return {
            model: row.dataset.model,
            lab: row.dataset.lab,
            ariaLabel: row.getAttribute('aria-label'),
            color: plot ? window.getComputedStyle(plot).color : ''
          };
        }) : [],
        exportState: null,
        exportSections: null,
        exportPurple: 0,
        exportGray: 0
      };
      document.getElementById('tg-save-image').click();
      var overlay = document.getElementById('tg-export-overlay');
      var tries = 0;
      while (overlay && (overlay.dataset.state === 'busy' || !overlay.dataset.state) && tries < 150) {
        await wait(50);
        tries++;
      }
      result.exportState = overlay ? overlay.dataset.state : '';
      result.exportSections = overlay ? overlay.dataset.sections : '';
      var canvas = document.getElementById('tg-export-insights-preview');
      if (canvas) {
        var data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        for (var i = 0; i < data.length; i += 4) {
          if (data[i] === 152 && data[i + 1] === 135 && data[i + 2] === 239) result.exportPurple++;
          if (data[i] === 125 && data[i + 1] === 129 && data[i + 2] === 144) result.exportGray++;
        }
      }
      var pre = document.createElement('pre');
      pre.id = 'vendor-result';
      pre.textContent = JSON.stringify(result);
      document.body.appendChild(pre);
    } catch (error) {
      var err = document.createElement('pre');
      err.id = 'vendor-error';
      err.textContent = String((error && error.stack) || error);
      document.body.appendChild(err);
    }
  })();
});
</script>
"""


class InsightsVendorAndLabelTests(unittest.TestCase):
    """GLM uses Z.ai purple in half-lives; Kimi stays Other; labels keep 1 decimal."""

    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        payload = {
            "dataset": {
                "formatVersion": 1,
                "sources": [
                    {
                        "sourceId": "src-vendor-codex",
                        "agent": "codex",
                        "timezone": "UTC",
                        "coverage": {"from": "2026-05-04", "to": "2026-05-04"},
                        "rows": [
                            {"date": "2026-05-04", "model": "glm-5.3", "totalTokens": 9886},
                            {"date": "2026-05-04", "model": "kimi-k2", "totalTokens": 114},
                        ],
                    }
                ],
            },
            "insights": None,
        }
        page = html_module.render_html(payload)
        (self.root / "vendor.html").write_text(
            page.replace("</body>", VENDOR_LABEL_PROBE + "</body>"), encoding="utf-8"
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_glm_is_zai_purple_kimi_is_other_and_9886_rounds_to_989(self) -> None:
        wrapper = self.root / "wrap.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0}iframe{display:block;width:900px;height:2200px;border:0}</style>"
            '<iframe id="frame" src="vendor.html"></iframe>'
            '<script>window.addEventListener("load",function(){var n=0;var t=setInterval(function(){'
            'n++;var f=document.getElementById("frame"),d=f.contentDocument;'
            'var r=d.getElementById("vendor-result"),e=d.getElementById("vendor-error");'
            'if(r||e||n>120){clearInterval(t);var p=document.createElement("pre");'
            'p.id="vendor-outer";p.textContent=r?r.textContent:("ERR:"+(e?e.textContent:"missing"));'
            'document.body.appendChild(p);}},100);});</script>',
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                "--window-size=900,2200",
                "--virtual-time-budget=12000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=180,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        match = re.search(r'<pre id="vendor-outer">(.*?)</pre>', dump.stdout, re.S)
        self.assertIsNotNone(match, dump.stdout[-1000:])
        text = html_std.unescape(match.group(1))
        self.assertFalse(text.startswith("ERR:"), text)
        result = json.loads(text)
        self.assertEqual(result["weeklyLabel"], "98.9%")
        self.assertEqual(result["weeklyShare"], "0.9886")
        self.assertIn("98.9%", result["weeklyTip"])
        legend = {entry["label"]: entry["color"] for entry in result["halfLegend"]}
        self.assertEqual(legend.get("Z.ai"), "rgb(152, 135, 239)")
        self.assertEqual(legend.get("Other"), "rgb(125, 129, 144)")
        rows = {row["model"]: row for row in result["halfRows"]}
        self.assertEqual(rows["glm-5.3"]["lab"], "Z.ai")
        self.assertEqual(rows["glm-5.3"]["color"], "rgb(152, 135, 239)")
        self.assertIn("glm-5.3, Z.ai", rows["glm-5.3"]["ariaLabel"])
        self.assertEqual(rows["kimi-k2"]["lab"], "Other")
        self.assertEqual(rows["kimi-k2"]["color"], "rgb(125, 129, 144)")
        self.assertIn("kimi-k2, Other", rows["kimi-k2"]["ariaLabel"])
        self.assertEqual(result["exportState"], "ready")
        self.assertIn("weekly-champions", result["exportSections"])
        self.assertIn("model-half-lives", result["exportSections"])
        self.assertGreater(result["exportPurple"], 100)
        self.assertGreater(result["exportGray"], 0)


def display_version() -> str:
    source = (ROOT / "orca-token-galaxy" / "src" / "brand.ts").read_text(encoding="utf-8")
    match = re.search(r"export const PRODUCT_VERSION = '([^']+)'", source)
    if not match:
        raise AssertionError("orca-token-galaxy/src/brand.ts must define PRODUCT_VERSION")
    return match.group(1)


class VersionAndReleaseDocsTests(unittest.TestCase):
    def test_display_version_matches_manifest_pyproject_and_package(self) -> None:
        version = display_version()
        manifest = json.loads(
            (ROOT / "orca-token-galaxy" / "orca-plugin.json").read_text(encoding="utf-8")
        )
        pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        self.assertEqual(manifest["version"], version, "orca-plugin.json version mismatch")
        self.assertEqual(
            pyproject["project"]["version"], version, "pyproject.toml version mismatch"
        )
        self.assertEqual(token_galaxy.__version__, version, "token_galaxy/__init__.py version mismatch")

        hits = []
        for path in sorted((ROOT / "orca-token-galaxy" / "src").rglob("*.ts")):
            if version in path.read_text(encoding="utf-8"):
                hits.append(path.relative_to(ROOT).as_posix())
        self.assertEqual(hits, ["orca-token-galaxy/src/brand.ts"])
        app_source = (ROOT / "orca-token-galaxy" / "src" / "panel" / "app.ts").read_text(
            encoding="utf-8"
        )
        self.assertIn("PRODUCT_VERSION", app_source)

        for relative in (
            "orca-token-galaxy/src/export/galaxy-image.ts",
            "orca-token-galaxy/src/export/insights-image.ts",
        ):
            export_source = (ROOT / relative).read_text(encoding="utf-8")
            self.assertNotIn("PRODUCT_VERSION", export_source, relative)
            self.assertNotIn(version, export_source, relative)

    def test_readmes_document_panel_install_and_current_charts(self) -> None:
        required = [
            "1.4.325",
            "https://github.com/HumanMaxAI/token-galaxy",
            'orca plugin install "$PWD/orca-token-galaxy"',
            "--approve",
            "git pull",
            "Import JSON",
            "python3 scripts/claude_usage.py --out claude_usage.json",
        ]
        for relative in ("README.md", "README.zh-CN.md", "orca-token-galaxy/README.md"):
            text = (ROOT / relative).read_text(encoding="utf-8")
            for phrase in required:
                self.assertIn(phrase, text, f"{relative} is missing {phrase!r}")
            self.assertNotIn("orca plugin install HumanMaxAI/token-galaxy", text, relative)
            self.assertNotIn("Model turnover", text, relative)


VERSION_PROBE = """
<script>
window.addEventListener('load', () => {
  const frame = document.getElementById('frame');
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const rect = (node) => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const parseColor = (value) => {
    const match = /rgba?\\(([^)]+)\\)/.exec(value || '');
    if (!match) return null;
    const parts = match[1].split(',').map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  (async () => {
    try {
      await wait(300);
      const header = doc.querySelector('#g .bar');
      const title = doc.querySelector('#g .tg-title');
      const h1 = doc.querySelector('#g h1');
      const version = doc.querySelector('[data-testid="version"]');
      const versionText = version ? version.textContent : '';
      if (header && !doc.getElementById('imp')) {
        const imp = doc.createElement('button');
        imp.id = 'imp';
        imp.type = 'button';
        imp.textContent = 'Import JSON';
        imp.dataset.testid = 'import-toggle';
        header.append(imp);
      }
      const style = version ? win.getComputedStyle(version) : null;
      const h1Style = h1 ? win.getComputedStyle(h1) : null;
      const collect = (page) => {
        const controls = [
          doc.querySelector('[data-testid="page-galaxy"]'),
          doc.querySelector('[data-testid="page-insights"]'),
          doc.getElementById('tg-save-image'),
          doc.getElementById('imp')
        ].filter((node) => node && !node.hidden && node.offsetParent !== null);
        return {
          page,
          versionText: version ? version.textContent : '',
          versionVisible:
            !!version &&
            version.offsetParent !== null &&
            rect(version).width > 0 &&
            rect(version).height > 0,
          versionRect: rect(version),
          h1Rect: rect(h1),
          titleRect: rect(title),
          headerRect: rect(header),
          controls: controls.map((node) => ({
            id: node.dataset.testid || node.id || '',
            rect: rect(node)
          })),
          fontSize: style ? parseFloat(style.fontSize) : null,
          h1FontSize: h1Style ? parseFloat(h1Style.fontSize) : null,
          color: style ? parseColor(style.color) : null,
          bodyScrollWidth: doc.body.scrollWidth,
          documentScrollWidth: doc.documentElement.scrollWidth,
          innerWidth: win.innerWidth
        };
      };
      const result = { width: win.innerWidth, galaxy: collect('galaxy') };
      doc.querySelector('[data-testid="page-insights"]').click();
      await wait(250);
      result.insights = collect('insights');
      const save = doc.getElementById('tg-save-image');
      if (save && !save.hidden) {
        const proto = win.CanvasRenderingContext2D && win.CanvasRenderingContext2D.prototype;
        const original = proto ? proto.fillText : null;
        const drawn = [];
        if (proto && original) {
          proto.fillText = function (text, ...rest) {
            if (typeof text === 'string') drawn.push(text);
            return original.call(this, text, ...rest);
          };
        }
        save.click();
        const overlay = doc.getElementById('tg-export-overlay');
        let tries = 0;
        while (
          overlay &&
          (overlay.dataset.state === 'busy' || !overlay.dataset.state) &&
          tries < 150
        ) {
          await wait(50);
          tries += 1;
        }
        result.exportState = overlay ? overlay.dataset.state : '';
        result.exportTitles = drawn.filter(
          (text) => text === 'Token Galaxy' || text === 'My State of AI'
        );
        result.exportHasVersion = drawn.some(
          (text) =>
            versionText &&
            (text.includes(versionText) || text.includes(versionText.replace(/^v/, '')))
        );
        result.exportDrawCount = drawn.length;
        if (proto && original) proto.fillText = original;
      } else {
        result.exportState = '';
        result.exportTitles = [];
        result.exportHasVersion = false;
        result.exportDrawCount = 0;
      }
      const resultNode = document.createElement('pre');
      resultNode.id = 'version-result';
      resultNode.textContent = JSON.stringify(result);
      document.body.append(resultNode);
      const output = document.createElement('pre');
      output.id = 'version-output';
      output.textContent = JSON.stringify({ error: null });
      document.body.append(output);
    } catch (error) {
      const output = document.createElement('pre');
      output.id = 'version-output';
      output.textContent = JSON.stringify({ error: String((error && error.stack) || error) });
      document.body.append(output);
    }
  })();
});
</script>
"""


class VersionDisplayBrowserTests(unittest.TestCase):
    def setUp(self) -> None:
        self.browser = find_playwright_chromium()
        if not self.browser:
            self.skipTest(browser_unavailable_message())
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.version = display_version()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _run(self, payload: dict, width: int, height: int) -> dict:
        page = self.root / f"page-{width}.html"
        page.write_text(html_module.render_html(payload), encoding="utf-8")
        wrapper = self.root / f"wrapper-{width}.html"
        wrapper.write_text(
            '<!doctype html><meta charset="utf-8">'
            "<style>html,body{margin:0;background:#05060a}iframe{display:block;"
            f"width:{width}px;height:{height}px;border:0}}</style>"
            f'<iframe id="frame" src="{page.name}"></iframe>'
            + VERSION_PROBE,
            encoding="utf-8",
        )
        dump = run_browser(
            self.browser,
            [
                f"--window-size={width},{height}",
                "--virtual-time-budget=12000",
                "--dump-dom",
                wrapper.resolve().as_uri(),
            ],
            timeout=180,
        )
        self.assertEqual(dump.returncode, 0, dump.stderr)
        output = re.search(
            r'<pre id="version-output">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(output, dump.stdout[-1200:])
        status = json.loads(html_std.unescape(output.group(1)))
        self.assertIsNone(status["error"], status["error"])
        result = re.search(
            r'<pre id="version-result">(.*?)</pre>', dump.stdout, re.S
        )
        self.assertIsNotNone(result, dump.stdout[-1200:])
        return json.loads(html_std.unescape(result.group(1)))

    def _assert_layout(self, case: dict, width: int, has_data: bool, label: str) -> None:
        self.assertEqual(case["innerWidth"], width, label)
        self.assertTrue(case["versionVisible"], label)
        self.assertEqual(case["versionText"], f"v{self.version}", label)
        self.assertLessEqual(case["documentScrollWidth"], width + 0.5, label)
        self.assertLessEqual(case["bodyScrollWidth"], width + 0.5, label)
        version = case["versionRect"]
        h1 = case["h1Rect"]
        title = case["titleRect"]
        self.assertIsNotNone(version, label)
        self.assertIsNotNone(h1, label)
        self.assertIsNotNone(title, label)
        self.assertGreaterEqual(version["left"], h1["right"] - 0.5, label)
        self.assertLessEqual(version["left"] - h1["right"], 12, label)
        vertical_overlap = min(version["bottom"], h1["bottom"]) - max(
            version["top"], h1["top"]
        )
        self.assertGreater(vertical_overlap, 0, label)
        self.assertGreaterEqual(version["left"], title["left"] - 0.5, label)
        self.assertLessEqual(version["right"], title["right"] + 0.5, label)
        self.assertLessEqual(version["right"], width + 0.5, label)
        self.assertLess(case["fontSize"], case["h1FontSize"], label)
        color = case["color"]
        self.assertIsNotNone(color, label)
        self.assertEqual(color["a"], 1, label)
        self.assertLessEqual(
            max(color["r"], color["g"], color["b"])
            - min(color["r"], color["g"], color["b"]),
            40,
            label,
        )

        controls = case["controls"]
        ids = {control["id"] for control in controls}
        self.assertIn("page-galaxy", ids, label)
        self.assertIn("page-insights", ids, label)
        self.assertIn("import-toggle", ids, label)
        if has_data:
            self.assertIn("save-image", ids, label)
        boxes = [("title", title)] + [
            (control["id"], control["rect"]) for control in controls
        ]
        for name, box in boxes:
            self.assertIsNotNone(box, f"{label} {name}")
            self.assertGreaterEqual(box["left"], -0.5, f"{label} {name} left")
            self.assertLessEqual(box["right"], width + 0.5, f"{label} {name} right")
        for index, (left_name, left_box) in enumerate(boxes):
            for right_name, right_box in boxes[index + 1 :]:
                overlap_x = min(left_box["right"], right_box["right"]) - max(
                    left_box["left"], right_box["left"]
                )
                overlap_y = min(left_box["bottom"], right_box["bottom"]) - max(
                    left_box["top"], right_box["top"]
                )
                self.assertFalse(
                    overlap_x > 0.5 and overlap_y > 0.5,
                    f"{label}: {left_name} overlaps {right_name}",
                )

    def test_version_is_visible_on_both_pages_at_320_and_900_without_data(self) -> None:
        empty = {"dataset": {"formatVersion": 1, "sources": []}, "insights": None}
        for width in (320, 900):
            with self.subTest(width=width):
                result = self._run(empty, width, 1200)
                for page in ("galaxy", "insights"):
                    self.assertEqual(result[page]["page"], page)
                    self._assert_layout(result[page], width, False, f"{width} empty {page}")
                self.assertEqual(result["exportState"], "")

    def test_version_is_visible_on_both_pages_at_320_and_900_with_data(self) -> None:
        payload = insights_browser_payload()
        for width in (320, 900):
            with self.subTest(width=width):
                result = self._run(payload, width, 2600)
                for page in ("galaxy", "insights"):
                    self._assert_layout(result[page], width, True, f"{width} data {page}")
                self.assertEqual(result["exportState"], "ready")
                self.assertGreater(result["exportDrawCount"], 0)
                self.assertIn("Token Galaxy", result["exportTitles"])
                self.assertIn("My State of AI", result["exportTitles"])
                self.assertFalse(result["exportHasVersion"])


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
        agy_home = self.root / "agy-home"
        gemini_home = self.root / "gemini-home"
        write_lines(claude_home / "projects" / "p" / "s.jsonl", CLAUDE_LINES)
        write_lines(codex_home / "sessions" / "a.jsonl", CODEX_LINES)
        write_lines(dsh_home / "sessions" / "a.jsonl", DSH_LINES)
        write_lines(
            agy_home / "brain" / "conv-secret-1" / ".system_generated" / "logs" / "transcript.jsonl",
            AGY_LINES,
        )
        g_chat = gemini_home / "tmp" / "p" / "chats" / "session-2026-04-05.json"
        g_chat.parent.mkdir(parents=True, exist_ok=True)
        g_chat.write_text(json.dumps(GEMINI_SESSION_JSON), encoding="utf-8")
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

        r = run_script(
            "agy_usage.py",
            ["--agy-home", str(agy_home), "--out", "agy_usage.json", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        agy_report = json.loads((work / "agy_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(agy_report["agent"], "agy")
        self.assertEqual(agy_report["summary"]["total_tokens"], 410)
        self.assertEqual(agy_report["summary"]["input_tokens"], 350)
        self.assertEqual(agy_report["summary"]["cached_input_tokens"], 110)
        self.assertEqual(agy_report["summary"]["output_tokens"], 60)
        self.assertEqual(len(agy_report["active_hours"]), 3)
        self.assertEqual(stat.S_IMODE((work / "agy_usage.json").stat().st_mode), 0o600)

        r = run_script(
            "gemini_usage.py",
            ["--gemini-home", str(gemini_home), "--out", "gemini_cli_usage.json", "--timezone", "UTC"],
            self.home,
            cwd=work,
            path=self.path,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        gemini_report = json.loads((work / "gemini_cli_usage.json").read_text(encoding="utf-8"))
        self.assertEqual(gemini_report["agent"], "gemini-cli")
        self.assertEqual(gemini_report["summary"]["total_tokens"], 380)
        self.assertEqual(gemini_report["summary"]["input_tokens"], 310)
        self.assertEqual(gemini_report["summary"]["cached_input_tokens"], 140)
        self.assertEqual(gemini_report["summary"]["output_tokens"], 70)
        self.assertEqual(gemini_report["summary"]["reasoning_output_tokens"], 25)
        self.assertEqual(len(gemini_report["active_hours"]), 2)
        self.assertEqual(stat.S_IMODE((work / "gemini_cli_usage.json").stat().st_mode), 0o600)


class CodexSessionIdentityTests(unittest.TestCase):
    def _meta(self, ts, id, model, forked_from=None):
        payload = {"id": id, "model": model, "model_provider": "openai"}
        if forked_from is not None:
            payload["forked_from_id"] = forked_from
        return {"type": "session_meta", "timestamp": ts, "payload": payload}

    def _event(self, ts, total, last):
        return {
            "type": "event_msg",
            "timestamp": ts,
            "payload": {
                "type": "token_count",
                "info": {
                    "total_token_usage": {
                        "input_tokens": total,
                        "output_tokens": 0,
                        "total_tokens": total,
                    },
                    "last_token_usage": {
                        "input_tokens": last,
                        "output_tokens": 0,
                        "total_tokens": last,
                    },
                },
            },
        }

    def _write(self, root, name, lines):
        directory = root / ".codex" / "sessions" / "2026" / "12" / "29"
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / name
        path.write_text(
            "\n".join(json.dumps(line) for line in lines) + "\n",
            encoding="utf-8",
        )
        return path

    def test_multi_session_meta_child_file_counts_parent_and_child(self):
        from zoneinfo import ZoneInfo
        from token_galaxy import codex
        from token_galaxy.codex import pseudonym

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write(
                root,
                "rollout-parent.jsonl",
                [
                    self._meta("2026-12-29T00:00:00Z", "parent-session", "gpt-parent"),
                    self._event("2026-12-29T01:00:00Z", 100, 100),
                    self._event("2026-12-29T01:10:00Z", 200, 100),
                    self._event("2026-12-29T01:20:00Z", 300, 100),
                ],
            )
            self._write(
                root,
                "rollout-child.jsonl",
                [
                    self._meta(
                        "2026-12-29T02:00:00Z",
                        "child-session",
                        "gpt-child",
                        forked_from="parent-session",
                    ),
                    self._meta("2026-12-29T02:00:00Z", "parent-session", "gpt-parent"),
                    self._event("2026-12-29T01:00:00Z", 100, 100),
                    self._event("2026-12-29T02:10:00Z", 400, 300),
                    self._event("2026-12-29T02:20:00Z", 500, 100),
                ],
            )
            rows, stats = codex.collect(root / ".codex", ZoneInfo("UTC"))
            self.assertEqual(len(rows), 5)
            self.assertEqual(sum(row["total_tokens"] for row in rows), 700)
            self.assertEqual(stats["replayed_events"], 1)
            by_session = {}
            for row in rows:
                by_session[row["session"]] = by_session.get(row["session"], 0) + row["total_tokens"]
            self.assertEqual(
                by_session,
                {pseudonym("parent-session"): 300, pseudonym("child-session"): 400},
            )
            by_model = {}
            for row in rows:
                by_model[row["model"]] = by_model.get(row["model"], 0) + row["total_tokens"]
            self.assertEqual(by_model, {"gpt-parent": 300, "gpt-child": 400})

    def test_orphan_forked_child_is_skipped(self):
        from zoneinfo import ZoneInfo
        from token_galaxy import codex

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write(
                root,
                "rollout-child.jsonl",
                [
                    self._meta(
                        "2026-12-29T02:00:00Z",
                        "child-session",
                        "gpt-child",
                        forked_from="missing-parent",
                    ),
                    self._meta("2026-12-29T02:00:00Z", "missing-parent", "gpt-parent"),
                    self._event("2026-12-29T02:10:00Z", 400, 300),
                    self._event("2026-12-29T02:20:00Z", 500, 100),
                ],
            )
            rows, _stats = codex.collect(root / ".codex", ZoneInfo("UTC"))
            self.assertEqual(rows, [])

    def test_same_session_split_across_two_files_counts_both(self):
        from zoneinfo import ZoneInfo
        from token_galaxy import codex

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write(
                root,
                "rollout-split-1.jsonl",
                [
                    self._meta("2026-12-29T00:00:00Z", "split-session", "gpt-split"),
                    self._event("2026-12-29T01:00:00Z", 100, 100),
                    self._event("2026-12-29T01:10:00Z", 200, 100),
                ],
            )
            self._write(
                root,
                "rollout-split-2.jsonl",
                [
                    self._meta("2026-12-29T02:00:00Z", "split-session", "gpt-split"),
                    self._event("2026-12-29T02:10:00Z", 300, 100),
                    self._event("2026-12-29T02:20:00Z", 400, 100),
                ],
            )
            rows, _stats = codex.collect(root / ".codex", ZoneInfo("UTC"))
            self.assertEqual(len(rows), 4)
            self.assertEqual(sum(row["total_tokens"] for row in rows), 400)

    def test_self_forked_file_does_not_drop_other_file_same_session(self):
        from zoneinfo import ZoneInfo
        from token_galaxy import codex

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write(
                root,
                "rollout-good.jsonl",
                [
                    self._meta("2026-12-29T00:00:00Z", "shared-session", "gpt-good"),
                    self._event("2026-12-29T01:00:00Z", 100, 100),
                ],
            )
            self._write(
                root,
                "rollout-bad.jsonl",
                [
                    self._meta(
                        "2026-12-29T02:00:00Z",
                        "shared-session",
                        "gpt-bad",
                        forked_from="shared-session",
                    ),
                    self._event("2026-12-29T02:10:00Z", 200, 100),
                ],
            )
            rows, _stats = codex.collect(root / ".codex", ZoneInfo("UTC"))
            self.assertEqual(len(rows), 1)
            self.assertEqual(sum(row["total_tokens"] for row in rows), 100)


class OpenCodeTempCleanupTests(unittest.TestCase):
    def _make_db(self, path: Path, rows: int = 8000, pad: int = 1500) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(path)
        con.execute(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT,"
            " time_created INTEGER, time_updated INTEGER, data TEXT)"
        )
        blob = "x" * pad
        con.executemany(
            "INSERT INTO message VALUES (?, ?, ?, ?, ?)",
            [
                (
                    f"m{i}",
                    f"s{i % 20}",
                    1775347200000 + i,
                    1775347200000 + i,
                    json.dumps(
                        {
                            "role": "assistant",
                            "modelID": "glm-5",
                            "providerID": "openai",
                            "time": {"created": 1775347200000 + i},
                            "tokens": {"input": 1, "output": 1},
                            "pad": blob,
                        }
                    ),
                )
                for i in range(rows)
            ],
        )
        con.commit()
        con.close()

    def _spawn(self, home: Path, tmpdir: Path, root: Path) -> subprocess.Popen[str]:
        env = {
            "PATH": os.environ["PATH"],
            "HOME": str(root / "fakehome"),
            "TMPDIR": str(tmpdir),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": str(ROOT),
            "LC_ALL": "C.UTF-8",
        }
        code = (
            "import sys\n"
            "from pathlib import Path\n"
            "from zoneinfo import ZoneInfo\n"
            "from token_galaxy import opencode\n"
            "rows, stats = opencode.collect(Path(sys.argv[1]), ZoneInfo('UTC'))\n"
            "print(len(rows), stats['files_found'])\n"
        )
        return subprocess.Popen(
            [sys.executable, "-c", code, str(home)],
            env=env,
            cwd=str(root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    def _wait_for_marker(self, proc: subprocess.Popen[str], tmpdir: Path) -> bool:
        deadline = time.time() + 10
        while time.time() < deadline:
            if proc.poll() is not None:
                return False
            for entry in tmpdir.iterdir():
                if entry.name.startswith("opencode-db-") and entry.is_dir():
                    marker = entry / ".token-galaxy-opencode-copy"
                    if marker.is_file():
                        return True
            time.sleep(0.001)
        return False

    def _copy_dirs(self, tmpdir: Path) -> list[Path]:
        return sorted(p for p in tmpdir.iterdir() if p.name.startswith("opencode-db-"))

    def test_sigterm_and_sighup_remove_temp_copy(self) -> None:
        for name, signum in (("SIGTERM", signal.SIGTERM), ("SIGHUP", signal.SIGHUP)):
            with self.subTest(signal=name):
                with tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    home = root / "home"
                    tmpdir = root / "tmp"
                    tmpdir.mkdir()
                    self._make_db(home / "opencode.db")
                    before = sorted(
                        (p.name, p.stat().st_size, p.read_bytes()[:64])
                        for p in (home / "opencode.db",)
                    )
                    proc = self._spawn(home, tmpdir, root)
                    try:
                        saw = self._wait_for_marker(proc, tmpdir)
                        self.assertTrue(saw, f"{name}: temporary copy was not observed")
                        if proc.poll() is None:
                            proc.send_signal(signum)
                        proc.communicate(timeout=20)
                    finally:
                        if proc.poll() is None:
                            proc.kill()
                            proc.communicate()
                    self.assertNotEqual(proc.returncode, 0)
                    self.assertEqual(self._copy_dirs(tmpdir), [], f"{name}: leftover copy")
                    after = sorted(
                        (p.name, p.stat().st_size, p.read_bytes()[:64])
                        for p in (home / "opencode.db",)
                    )
                    self.assertEqual(after, before)

    def test_sigkill_leftover_is_removed_by_next_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home = root / "home"
            tmpdir = root / "tmp"
            tmpdir.mkdir()
            self._make_db(home / "opencode.db")
            proc = self._spawn(home, tmpdir, root)
            try:
                saw = self._wait_for_marker(proc, tmpdir)
                self.assertTrue(saw)
                if proc.poll() is None:
                    proc.send_signal(signal.SIGKILL)
                proc.communicate(timeout=20)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()
            self.assertNotEqual(proc.returncode, 0)
            leftovers = self._copy_dirs(tmpdir)
            self.assertGreaterEqual(len(leftovers), 1)

            # The next run cleans the stale marked copy and then reads normally.
            second = self._spawn(home, tmpdir, root)
            try:
                out, err = second.communicate(timeout=60)
            finally:
                if second.poll() is None:
                    second.kill()
                    second.communicate()
            self.assertEqual(second.returncode, 0, err)
            self.assertEqual(out.strip(), "8000 1")
            self.assertEqual(self._copy_dirs(tmpdir), [])

    def test_stale_cleanup_only_removes_marked_dead_owned_dirs(self) -> None:
        from token_galaxy import opencode

        with tempfile.TemporaryDirectory() as tmp:
            tmpdir = Path(tmp)
            decoy = tmpdir / "opencode-db-decoy"
            decoy.mkdir()
            (decoy / "opencode.db").write_bytes(b"decoy")
            with tempfile.TemporaryDirectory() as other_tmp:
                unrelated = Path(other_tmp) / "opencode-db-unrelated"
                unrelated.mkdir()
                (unrelated / "opencode.db").write_bytes(b"other")
                alive = tmpdir / "opencode-db-alive"
                alive.mkdir()
                (alive / opencode.COPY_MARKER).write_text(
                    f"{opencode.COPY_MARKER_PREFIX}\npid={os.getpid()}\nuid={opencode._current_uid()}\n",
                    encoding="utf-8",
                )
                dead = tmpdir / "opencode-db-dead"
                dead.mkdir()
                dead_proc = subprocess.Popen([sys.executable, "-c", "pass"])
                dead_proc.wait()
                (dead / opencode.COPY_MARKER).write_text(
                    f"{opencode.COPY_MARKER_PREFIX}\npid={dead_proc.pid}\nuid={opencode._current_uid()}\n",
                    encoding="utf-8",
                )
                with mock.patch.object(opencode.tempfile, "gettempdir", return_value=str(tmpdir)):
                    opencode._cleanup_stale_copy_dirs()
                self.assertTrue(decoy.exists())
                self.assertTrue((decoy / "opencode.db").exists())
                self.assertTrue(alive.exists())
                self.assertFalse(dead.exists())
                self.assertTrue(unrelated.exists())


if __name__ == "__main__":
    unittest.main()
