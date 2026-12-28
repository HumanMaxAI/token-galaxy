#!/usr/bin/env python3
"""Cursor dashboard CSV converter wrapper. Uses token_galaxy.cursor."""
import sys
from pathlib import Path

try:
    from token_galaxy.cursor import main
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from token_galaxy.cursor import main


if __name__ == "__main__":
    main()
