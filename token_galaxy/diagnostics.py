"""Human-readable warning text for skipped local lines and unreadable files."""


def _plural(count: int, singular: str, plural: str | None = None) -> str:
    return singular if count == 1 else (plural or singular + "s")


def unreadable_lines_warning(source: str, count: int, detail: str) -> str | None:
    if count <= 0:
        return None
    line = _plural(count, "line")
    pronoun = "it" if count == 1 else "them"
    return f"{source}: skipped {count} unreadable {line} ({detail}); totals exclude {pronoun}."


def unreadable_files_warning(source: str, count: int) -> str | None:
    if count <= 0:
        return None
    file_word = _plural(count, "file")
    pronoun = "it" if count == 1 else "them"
    return f"{source}: skipped {count} unreadable {file_word}; totals exclude {pronoun}."
