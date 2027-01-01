from __future__ import annotations

import contextlib
import importlib
import importlib.util
import os
import sys
from pathlib import Path
from types import ModuleType


def load_judge() -> ModuleType:
    path = Path(__file__).resolve().with_name("comment-lint.py")
    spec = importlib.util.spec_from_file_location("comment_lint", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    judge = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = judge
    spec.loader.exec_module(judge)
    return judge


def load_lexer_names() -> None:
    with contextlib.suppress(ImportError):
        importlib.import_module("pygments.lexers").get_lexer_for_filename("warm.py")


def main(folder: str) -> int:
    judge = load_judge()
    judge.hand_over_to_pinned_python()
    load_lexer_names()
    given = sys.stdin.buffer.read().decode("utf-8", "surrogateescape")
    os.chdir(folder)
    with Path("paths").open(encoding="utf-8") as sys.stdin:
        return judge.main(given.split("\0")[:-1])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
