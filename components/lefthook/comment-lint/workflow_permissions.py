from __future__ import annotations

import re
from collections.abc import Iterator
from typing import NamedTuple

WORKFLOW_PATH = re.compile(r"^\.github/workflows/[^/]+\.ya?ml$")
PERMISSIONS_KEY = re.compile(r"^(\s*)permissions:\s*(?:#.*)?$")
PERMISSION = re.compile(r"^(\s*)([a-z][a-z-]*):\s*(read|write|none)\s*(?:#.*)?$")


class _Key(NamedTuple):
    depth: int
    is_scope: bool
    opens_permissions: bool


def _content_lines(source: list[str]) -> Iterator[tuple[int, str, int]]:
    for n, line in enumerate(source, 1):
        text = line.lstrip()
        if text and not text.startswith("#"):
            yield n, line, len(line) - len(text)


def scopes(path: str, source: list[str]) -> set[int]:
    """The lines that are a scope entry of a workflow permissions block, other than contents: read (zizmor undocumented-permissions)."""
    found: set[int] = set()
    if not WORKFLOW_PATH.match(path):
        return found
    above: list[_Key] = []
    for n, line, depth in _content_lines(source):
        while above and above[-1].depth > depth:
            above.pop()
        inside = bool(above) and above[-1].opens_permissions
        if above and above[-1].depth == depth:
            inside = above.pop().is_scope
        entry = PERMISSION.match(line) if inside else None
        if entry and entry.group(2, 3) != ("contents", "read"):
            found.add(n)
        above.append(_Key(depth, bool(entry), bool(PERMISSIONS_KEY.match(line))))
    return found
