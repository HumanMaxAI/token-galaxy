#!/usr/bin/env python3
"""Render docs/screenshot.png and docs/insights.png from synthetic demo data.

All usage numbers are fictional. Only public model names are used, and this
script never reads local agent records or real usage exports: it creates a
temporary HOME with 12 synthetic months across 13 models and 4 tools, runs
token_galaxy with --no-open, renders the generated page in a background
headless browser at 1400 CSS px and 2x pixel density, crops the bottom
whitespace, and checks the rendered totals against the synthetic data.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

try:
    from PIL import Image, ImageChops
except ImportError as error:  # pragma: no cover - dev-only helper
    raise SystemExit(
        "Pillow is required to crop and optimize the demo screenshots "
        "(python3 -m pip install Pillow)."
    ) from error

ROOT = Path(__file__).resolve().parents[1]
GALAXY_OUT = ROOT / "docs" / "screenshot.png"
INSIGHTS_OUT = ROOT / "docs" / "insights.png"
CSS_WIDTH = 1400
SCALE = 2
PIXEL_WIDTH = CSS_WIDTH * SCALE
MAX_BYTES = 1_500_000
BACKGROUND = (5, 6, 10)  # #05060a, the standalone page background

# (tool, source model name, first active month, peak month, last active month)
# Months are 0-based: 0 is January 2026 and 11 is December 2026.
MODELS = [
    ("claude", "claude-opus-4-7", 0, 3, 7),
    ("claude", "claude-sonnet-4-6", 0, 5, 9),
    ("claude", "claude-haiku-4-5-20251001", 2, 6, 10),
    ("claude", "claude-sonnet-5", 5, 8, 11),
    ("codex", "gpt-5.6-sol", 0, 2, 6),
    ("codex", "gpt-6.1-sol", 1, 4, 8),
    ("codex", "gpt-6.2-sol", 4, 7, 10),
    ("codex", "gpt-6.3-astra", 6, 9, 11),
    ("deepseek", "deepseek-flash", 0, 4, 8),
    ("deepseek", "deepseek-v4-flash", 3, 6, 10),
    ("deepseek", "deepseek-v4-pro", 5, 8, 11),
    ("cursor", "claude-opus-4-6", 2, 7, 11),
    ("cursor", "grok-4.7", 4, 9, 11),
]
CURSOR_CSV_NAMES = {
    "claude-opus-4-6": "claude-4.6-opus",
    "grok-4.7": "grok-4.7-high-fast",
}
# Target monthly totals in millions of tokens; the total rises and falls and
# peaks in September, never in the last month.
MONTHLY_WEIGHTS = [1.0, 1.55, 2.35, 2.9, 3.7, 4.8, 6.4, 8.1, 8.9, 6.9, 4.2, 2.1]
MONTHLY_UNIT = 4_500_000


def _model_shape(month: int, index: int, start: int, peak: int, end: int) -> float:
    scale = 0.82 + (index % 5) * 0.11
    if month <= peak:
        shape = 0.6 + 3.4 * ((month - start + 1) / (peak - start + 1))
    else:
        shape = 0.6 + 3.4 * ((end - month + 1) / (end - peak + 1))
    return scale * shape


def allocate_monthly_tokens() -> tuple[dict[tuple[int, int], int], list[int]]:
    allocations: dict[tuple[int, int], int] = {}
    monthly_totals: list[int] = []
    for month in range(12):
        active = [
            index
            for index, (_, _, start, peak, end) in enumerate(MODELS)
            if start <= month <= end
        ]
        raw = [
            _model_shape(month, index, *MODELS[index][2:]) for index in active
        ]
        budget = round(MONTHLY_WEIGHTS[month] * MONTHLY_UNIT)
        total_raw = sum(raw)
        parts = [int(budget * value / total_raw) for value in raw]
        remainder = budget - sum(parts)
        order = sorted(
            range(len(active)),
            key=lambda j: (-(budget * raw[j] / total_raw - parts[j]), j),
        )
        for j in order[:remainder]:
            parts[j] += 1
        for j, index in enumerate(active):
            allocations[(month, index)] = parts[j]
        monthly_totals.append(budget)
    return allocations, monthly_totals


def split_records(amount: int) -> list[int]:
    first = amount * 28 // 100
    second = amount * 44 // 100
    return [first, second, amount - first - second]


def make_synthetic_home(
    temp: Path,
) -> tuple[Path, Path, int, list[int]]:
    allocations, monthly_totals = allocate_monthly_tokens()
    home = temp / "home"
    claude_lines: list[dict[str, object]] = []
    codex_records: list[tuple[int, str, str, dict[str, int]]] = []
    deepseek_lines: list[dict[str, object]] = []
    cursor_rows: list[list[object]] = []
    record = 0

    for index, (tool, model, _start, _peak, _end) in enumerate(MODELS):
        for month in range(12):
            amount = allocations.get((month, index), 0)
            if not amount:
                continue
            for part_index, part in enumerate(split_records(amount)):
                day = 6 + part_index * 10
                hour = 8 + ((index * 3 + part_index * 5 + month) % 12)
                stamp_date = dt.date(2026, month + 1, day)
                stamp_iso = (
                    f"{stamp_date.isoformat()}T{hour:02d}:"
                    f"{(index * 7 + part_index * 13) % 60:02d}:00Z"
                )
                if tool == "claude":
                    uncached = part * 22 // 100
                    cache_read = part * 55 // 100
                    cache_write = part * 5 // 100
                    output = part - uncached - cache_read - cache_write
                    claude_lines.append(
                        {
                            "type": "assistant",
                            "timestamp": stamp_iso,
                            "sessionId": f"demo-claude-{index % 5}",
                            "requestId": f"demo-claude-request-{record}",
                            "message": {
                                "id": f"demo-claude-message-{record}",
                                "model": model,
                                "usage": {
                                    "input_tokens": uncached,
                                    "cache_read_input_tokens": cache_read,
                                    "cache_creation_input_tokens": cache_write,
                                    "output_tokens": output,
                                },
                            },
                        }
                    )
                elif tool == "codex":
                    input_tokens = part * 75 // 100
                    output = part - input_tokens
                    usage = {
                        "input_tokens": input_tokens,
                        "cached_input_tokens": input_tokens // 4,
                        "output_tokens": output,
                        "reasoning_output_tokens": output // 3,
                        "total_tokens": part,
                    }
                    codex_records.append((record, model, stamp_iso, usage))
                elif tool == "deepseek":
                    fresh = part * 40 // 100
                    cache_read = part * 35 // 100
                    cache_write = part * 5 // 100
                    output = part - fresh - cache_read - cache_write
                    stamp = dt.datetime.fromisoformat(stamp_iso.replace("Z", "+00:00"))
                    deepseek_lines.append(
                        {
                            "time": int(stamp.timestamp() * 1000),
                            "data": {
                                "usage": {
                                    "inputTokens": fresh,
                                    "cacheReadTokens": cache_read,
                                    "cacheWriteTokens": cache_write,
                                    "outputTokens": output,
                                    "totalTokens": part,
                                },
                                "message": {
                                    "source": {"model": f"deepseek/{model}"}
                                },
                            },
                        }
                    )
                elif tool == "cursor":
                    input_without_cache = part * 45 // 100
                    cache_read = part * 35 // 100
                    output = part - input_without_cache - cache_read
                    cursor_rows.append(
                        [
                            stamp_iso,
                            CURSOR_CSV_NAMES[model],
                            part,
                            0,
                            input_without_cache,
                            cache_read,
                            output,
                        ]
                    )
                record += 1

    claude_path = home / ".claude" / "projects" / "demo" / "session.jsonl"
    claude_path.parent.mkdir(parents=True)
    claude_path.write_text(
        "".join(json.dumps(row) + "\n" for row in claude_lines), encoding="utf-8"
    )

    codex_dir = home / ".codex" / "sessions"
    codex_dir.mkdir(parents=True)
    for record_id, model, stamp, usage in codex_records:
        lines = [
            {
                "type": "session_meta",
                "timestamp": stamp,
                "payload": {
                    "id": f"demo-codex-{record_id}",
                    "model": model,
                    "model_provider": "openai",
                },
            },
            {
                "type": "event_msg",
                "timestamp": stamp,
                "payload": {
                    "type": "token_count",
                    "info": {
                        "total_token_usage": usage,
                        "last_token_usage": usage,
                    },
                },
            },
        ]
        (codex_dir / f"demo-codex-{record_id}.jsonl").write_text(
            "".join(json.dumps(row) + "\n" for row in lines), encoding="utf-8"
        )

    deepseek_path = home / ".dsh" / "sessions" / "demo" / "demo.jsonl"
    deepseek_path.parent.mkdir(parents=True)
    deepseek_path.write_text(
        "".join(json.dumps(row) + "\n" for row in deepseek_lines),
        encoding="utf-8",
    )

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "Date",
            "Model",
            "Total Tokens",
            "Input (w/ Cache Write)",
            "Input (w/o Cache Write)",
            "Cache Read",
            "Output Tokens",
        ]
    )
    writer.writerows(cursor_rows)
    cursor_csv = temp / "cursor.csv"
    cursor_csv.write_text(buffer.getvalue(), encoding="utf-8")
    return home, cursor_csv, sum(monthly_totals), monthly_totals


def format_tokens(value: int) -> str:
    """Match src/render/format.ts formatTokens for the demo total."""
    if value <= 0:
        return "0M"
    if value < 1000:
        return "<0.001M"
    millions = value / 1e6
    if value >= 1e6:
        rounded = math.floor(millions * 10 + 0.5) / 10
        return f"{rounded:,.1f}M"
    rounded = math.floor(millions * 1000 + 0.5) / 1000
    if rounded >= 1:
        return f"{rounded:,.1f}M"
    text = f"{rounded:.3f}".rstrip("0").rstrip(".")
    return f"{text}M"


def chrome_path() -> str:
    override = os.environ.get("CHROME")
    if override:
        return override
    mac = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    if mac.exists():
        return str(mac)
    for name in ("google-chrome", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    raise SystemExit(
        "Chrome/Chromium was not found. Set CHROME to its executable path and run again."
    )


PAYLOAD_RE = re.compile(
    r'<script id="tg-data" type="application/json">(.*?)</script>', re.S
)
SUMMARY_RE = re.compile(r'<p id="sum">(.*?)</p>', re.S)


def run_chrome(
    chrome: str,
    url: str,
    *,
    window_size: tuple[int, int] | None = None,
    screenshot: Path | None = None,
    dump_dom: bool = False,
) -> subprocess.CompletedProcess[str]:
    command = [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--hide-scrollbars",
        f"--force-device-scale-factor={SCALE}",
        "--virtual-time-budget=4000",
    ]
    if window_size is not None:
        command.append(f"--window-size={window_size[0]},{window_size[1]}")
    if screenshot is not None:
        command.append(f"--screenshot={screenshot}")
    if dump_dom:
        command.append("--dump-dom")
    command.append(url)
    return subprocess.run(command, text=True, capture_output=True, timeout=180)


def save_cropped_screenshot(raw: Path, destination: Path, *, quantize_if_large: bool) -> tuple[int, int]:
    image = Image.open(raw).convert("RGB")
    difference = ImageChops.difference(
        image, Image.new("RGB", image.size, BACKGROUND)
    )
    bbox = difference.getbbox()
    if bbox is None:
        raise SystemExit(f"{raw.name} is blank.")
    height = min(image.height, bbox[3] + 24)
    cropped = image.crop((0, 0, image.width, height))
    if cropped.width != PIXEL_WIDTH:
        raise SystemExit(
            f"{raw.name} is {cropped.width}px wide, expected {PIXEL_WIDTH}px "
            f"({CSS_WIDTH} CSS px at {SCALE}x)."
        )
    destination.parent.mkdir(parents=True, exist_ok=True)
    cropped.save(destination, "PNG", optimize=True)
    if destination.stat().st_size > MAX_BYTES and quantize_if_large:
        for colors in (256, 192, 128, 64):
            quantized = cropped.quantize(
                colors=colors,
                method=Image.Quantize.MEDIANCUT,
                dither=Image.Dither.FLOYDSTEINBERG,
            )
            quantized.save(destination, "PNG", optimize=True)
            if destination.stat().st_size <= MAX_BYTES:
                break
    if destination.stat().st_size > MAX_BYTES:
        raise SystemExit(
            f"{destination.name} is {destination.stat().st_size} bytes, "
            f"over the {MAX_BYTES} byte limit."
        )
    return cropped.size


def main() -> int:
    chrome = chrome_path()
    with tempfile.TemporaryDirectory(prefix="token-galaxy-demo-") as temp_name:
        temp = Path(temp_name)
        home, cursor_csv, expected_total, monthly_totals = make_synthetic_home(temp)
        page = temp / "page.html"
        env = {
            "HOME": str(home),
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(ROOT),
            "LANG": "C.UTF-8",
            "LC_ALL": "C.UTF-8",
        }
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "token_galaxy",
                "--cursor",
                str(cursor_csv),
                "--out",
                str(page),
                "--no-open",
                "--timezone",
                "UTC",
            ],
            cwd=ROOT,
            env=env,
            text=True,
            capture_output=True,
            timeout=120,
        )
        if result.returncode != 0:
            raise SystemExit(result.stderr or result.stdout)

        html_text = page.read_text(encoding="utf-8")
        match = PAYLOAD_RE.search(html_text)
        if not match:
            raise SystemExit("Generated page has no embedded dataset.")
        payload = json.loads(match.group(1))
        rows_by_source = {
            source["agent"]: source["rows"] for source in payload["dataset"]["sources"]
        }
        all_rows = [row for rows in rows_by_source.values() for row in rows]
        embedded_total = sum(row["totalTokens"] for row in all_rows)
        if embedded_total != expected_total:
            raise SystemExit(
                f"Embedded total {embedded_total} does not match synthetic total "
                f"{expected_total}."
            )

        models = sorted({row["model"] for row in all_rows})
        tools = sorted(rows_by_source)
        monthly: dict[str, int] = {}
        model_months: dict[str, list[int]] = {}
        for row in all_rows:
            month = row["date"][:7]
            monthly[month] = monthly.get(month, 0) + row["totalTokens"]
            model_months.setdefault(row["model"], []).append(int(row["date"][5:7]))
        expected_months = [f"2026-{month:02d}" for month in range(1, 13)]
        actual_months = sorted(monthly)
        if actual_months != expected_months:
            raise SystemExit(f"Expected 12 months {expected_months}, got {actual_months}.")
        if not 12 <= len(models) <= 14:
            raise SystemExit(f"Expected 12-14 models, got {len(models)}: {models}")
        if len(tools) != 4:
            raise SystemExit(f"Expected 4 tools, got {len(tools)}: {tools}")
        totals = [monthly[month] for month in expected_months]
        ratio = max(totals) / min(totals)
        peak_index = max(range(12), key=lambda index: totals[index])
        if not 6 <= ratio <= 10:
            raise SystemExit(f"Peak-to-lowest monthly ratio {ratio:.2f} is outside 6-10.")
        if peak_index == 11:
            raise SystemExit("The monthly peak must not be the last month.")
        for model, months in sorted(model_months.items()):
            active = sorted(set(months))
            peak = max(active, key=lambda month: sum(
                row["totalTokens"]
                for row in all_rows
                if row["model"] == model and int(row["date"][5:7]) == month
            ))
            if len(active) < 3 or len(active) == 12:
                raise SystemExit(f"Model {model} does not appear and exit within the year.")
            if not (active[0] < peak < active[-1]):
                raise SystemExit(f"Model {model} does not rise and fall around a peak.")

        galaxy_summary = run_chrome(
            chrome, page.resolve().as_uri(), dump_dom=True
        ).stdout
        summary_match = SUMMARY_RE.search(galaxy_summary)
        if not summary_match:
            raise SystemExit("Headless Chrome did not render the Galaxy summary.")
        summary = summary_match.group(1)
        expected_label = format_tokens(expected_total)
        if f"{expected_label} tokens" not in summary:
            raise SystemExit(
                f"Rendered summary {summary!r} does not contain {expected_label} tokens."
            )

        insights_html = page.with_name("insights.html")
        insights_html.write_text(
            html_text.replace(
                "</body>",
                '<script>window.addEventListener("load",()=>'
                'document.querySelector(\'[data-testid="page-insights"]\').click())'
                "</script></body>",
            ),
            encoding="utf-8",
        )
        insights_dom = run_chrome(
            chrome, insights_html.resolve().as_uri(), dump_dom=True
        ).stdout
        if "Top models" not in insights_dom or "How each tool works" not in insights_dom:
            raise SystemExit("Headless Chrome did not render the Insights page.")
        if expected_label not in insights_dom:
            raise SystemExit("Rendered Insights page does not show the synthetic total.")

        galaxy_raw = temp / "galaxy-raw.png"
        insights_raw = temp / "insights-raw.png"
        galaxy_shot = run_chrome(
            chrome,
            page.resolve().as_uri(),
            window_size=(CSS_WIDTH, 1500),
            screenshot=galaxy_raw,
        )
        if galaxy_shot.returncode != 0 or not galaxy_raw.exists():
            raise SystemExit(galaxy_shot.stderr or "Galaxy screenshot failed.")
        insights_shot = run_chrome(
            chrome,
            insights_html.resolve().as_uri(),
            window_size=(CSS_WIDTH, 3000),
            screenshot=insights_raw,
        )
        if insights_shot.returncode != 0 or not insights_raw.exists():
            raise SystemExit(insights_shot.stderr or "Insights screenshot failed.")

        galaxy_size = save_cropped_screenshot(
            galaxy_raw, GALAXY_OUT, quantize_if_large=True
        )
        insights_size = save_cropped_screenshot(
            insights_raw, INSIGHTS_OUT, quantize_if_large=True
        )
        print(
            f"Wrote {GALAXY_OUT.relative_to(ROOT)} ({galaxy_size[0]}x{galaxy_size[1]}, "
            f"{GALAXY_OUT.stat().st_size} bytes) and "
            f"{INSIGHTS_OUT.relative_to(ROOT)} ({insights_size[0]}x{insights_size[1]}, "
            f"{INSIGHTS_OUT.stat().st_size} bytes) from synthetic demo data."
        )
        print(
            f"Synthetic data: {len(models)} models, {len(tools)} tools, "
            f"12 months (2026-01..2026-12), total {expected_total} tokens "
            f"({expected_label}), peak {expected_months[peak_index]} "
            f"(max/min {ratio:.2f}x), summary: {summary}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
