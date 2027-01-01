from __future__ import annotations

import re

TODO = re.compile(r"\bTODO\b")
TODO_OPENING = re.compile(r"(?:^|\s(?:\#|//))\W*todos?\s*[:(]", re.IGNORECASE)
MENTION = re.compile(
    r"""
    https?://\S+ | \w[./]TODO\b | \bTODO\.md\b
    | \b(?i:an?|the|each|every|any|no)\s+TODO\b(?!\s*[:(])
    """,
    re.VERBOSE,
)
MESSAGE = (
    "TODO in a comment: do the work now, or put it in an issue, and delete the comment; an "
    "issue number does not clear it; when the comment only mentions the word, write to-do"
)


def holds_todo(comment: str) -> bool:
    return bool(TODO.search(MENTION.sub("", comment)))


def opens_with_todo(comment: str) -> bool:
    return bool(TODO_OPENING.search(MENTION.sub("", comment)))
