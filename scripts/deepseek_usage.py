#!/usr/bin/env python3
"""Offline DeepSeek Harness exporter wrapper. Uses token_galaxy.deepseek_harness."""
import sys
from pathlib import Path

try:
    from token_galaxy.deepseek_harness import main
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from token_galaxy.deepseek_harness import main


if __name__ == "__main__":
    raise SystemExit(main())
