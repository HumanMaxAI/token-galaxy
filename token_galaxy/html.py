"""Offline HTML assembly and atomic private file writing."""

from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
from typing import Any

TEMPLATE_PATH = Path(__file__).with_name("standalone_template.html")
DATA_MARKER = "__TOKEN_GALAXY_EMBEDDED_DATA__"


class TemplateError(RuntimeError):
    """Raised when the packaged build-time template is missing or invalid."""


def embed_json(payload: Any) -> str:
    """Serialize JSON safely for a script element.

    `<`, `>`, `&` and the JavaScript line separators are escaped as JSON
    Unicode escapes, so a model name such as `</script><img ...>` cannot end
    the script element and is parsed back as plain text only.
    """
    text = json.dumps(
        payload,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    return (
        text.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def render_html(payload: Any) -> str:
    try:
        template = TEMPLATE_PATH.read_text(encoding="utf-8")
    except OSError as error:
        raise TemplateError(
            "The packaged standalone template is missing; run the build step first."
        ) from error
    if template.count(DATA_MARKER) != 1:
        raise TemplateError("The packaged standalone template has an invalid data marker.")
    data = embed_json(payload)
    return template.replace(DATA_MARKER, data, 1)


def write_html_atomic(text: str, dest: Path) -> Path:
    """Write `text` to `dest` atomically with mode 0600.

    The temporary file lives in the destination directory. If writing or
    replacing fails, the temporary file is removed and any existing file at
    `dest` is left untouched.
    """
    dest = dest.expanduser()
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".token-galaxy-", suffix=".html", dir=dest.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, dest)
        return dest
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
