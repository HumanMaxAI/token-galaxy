#!/usr/bin/env python3
"""DeepSeek platform merge wrapper. Uses token_galaxy.deepseek_platform."""
import sys
from pathlib import Path

try:
    from token_galaxy.deepseek_platform import main
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from token_galaxy.deepseek_platform import main


if __name__ == "__main__":
    main()
