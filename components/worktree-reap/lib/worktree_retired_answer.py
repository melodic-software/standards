from __future__ import annotations

import json
import re
import sys
from typing import Any

SLUG = re.compile(r"[A-Za-z0-9-]+/[A-Za-z0-9._-]+")


def answer_lines(answer: dict[str, Any], count: int) -> list[str]:
    data = answer["data"]
    missing: set[str] = set()
    for error in answer.get("errors") or []:
        if error["type"] != "NOT_FOUND" or len(error["path"]) != 1:
            raise ValueError("GitHub reported an error")
        missing.add(error["path"][0])
    lines: list[str] = []
    for alias in (f"r{index}" for index in range(count)):
        repository = data[alias]
        if repository is None and alias in missing:
            lines.append("not-found\t-\tfalse")
            continue
        slug = repository["nameWithOwner"]
        archived = repository["isArchived"]
        administered = repository["viewerCanAdminister"]
        if (
            alias in missing
            or not SLUG.fullmatch(slug)
            or not isinstance(archived, bool)
            or not isinstance(administered, bool)
        ):
            raise ValueError("a repository is only partly answered")
        status = "archived" if archived else "active"
        lines.append(f"{status}\t{slug}\t{str(administered).lower()}")
    return lines


def main() -> int:
    try:
        lines = answer_lines(json.load(sys.stdin), int(sys.argv[1]))
    except (AttributeError, KeyError, TypeError, ValueError):
        return 1
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
