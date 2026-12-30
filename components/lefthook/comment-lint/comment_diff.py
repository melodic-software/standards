from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path

Span = tuple[int, int, int, int]
Hunk = tuple[int, list[str], int, int]


HUNK_HEAD = re.compile(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def _new_path(row: str) -> str | None:
    name = row.removeprefix("+++ ").removesuffix("\t")
    return name[2:] if name.startswith("b/") else None


def _read_hunk(head: re.Match[str], rows: Iterator[str]) -> Hunk:
    old_start, left, new_start, right = (int(n) for n in head.groups(default="1"))
    added = right
    removed: list[str] = []
    while left > 0 or right > 0:
        row = next(rows, None)
        if row is None:
            break
        left -= row.startswith((" ", "-"))
        right -= row.startswith((" ", "+"))
        if row.startswith("-"):
            removed.append(row[1:])
    return old_start, removed, new_start, added


def hunks(diff: Path | None) -> dict[str, list[Hunk] | None]:
    """Each path's -U0 hunks as (old start, removed lines, new start, added count); None for a path in more than one diff."""
    out: dict[str, list[Hunk] | None] = {}
    if diff is None:
        return out
    entries: list[Hunk] | None = None
    rows = iter(diff.read_text(encoding="utf-8", errors="replace").split("\n"))
    for row in rows:
        if row.startswith("+++ "):
            path = _new_path(row)
            entries = None if path is None or path in out else []
            if path is not None:
                out[path] = entries
        elif head := HUNK_HEAD.match(row):
            hunk = _read_hunk(head, rows)
            if entries is not None:
                entries.append(hunk)
    return out


def base(
    source: list[str], hunks: list[Hunk]
) -> tuple[list[str], dict[int, Span], dict[int, int]] | None:
    """The base text the hunks were taken from, each added line's hunk as (new start, added, old start, removed), and each other line's base line; None when the hunks do not fit."""
    old: list[str] = []
    span_of: dict[int, Span] = {}
    origin: dict[int, int] = {}
    at = 1
    for a, removed, c, d in hunks:
        stop = c if d == 0 else c - 1
        if stop < at - 1 or stop > len(source):
            return None
        origin.update((n, n - at + len(old) + 1) for n in range(at, stop + 1))
        old.extend(source[at - 1 : stop])
        if removed and len(old) + 1 != a:
            return None
        span = (c, d, len(old) + 1, len(removed))
        span_of.update((c + i, span) for i in range(d))
        old.extend(removed)
        at = stop + 1 + d
    origin.update((n, n - at + len(old) + 1) for n in range(at, len(source) + 1))
    old.extend(source[at - 1 :])
    return old, span_of, origin
