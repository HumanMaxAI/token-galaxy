#!/usr/bin/env python3
"""Offline Antigravity CLI (agy) usage collector wrapper. Uses token_galaxy.agy."""
import sys
from pathlib import Path

try:
    from token_galaxy.agy import main
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from token_galaxy.agy import main


if __name__ == "__main__":
    raise SystemExit(main())
