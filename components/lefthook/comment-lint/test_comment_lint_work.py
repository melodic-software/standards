from __future__ import annotations

import sys
import unittest
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from test_comment_lint import lint

if TYPE_CHECKING:
    from types import FrameType

    from _typeshed import TraceFunction

ENGINE = str(Path(__file__).resolve().parent)
FEW, MANY = 40, 160
PROPORTIONAL = 1.2 * MANY / FEW


class Change(NamedTuple):
    path: str
    added: str
    removed: str = ""
    before: str = ""
    wrap: tuple[str, str] = ("", "")
    judges_added: bool = True


def bytecodes_run(call: Callable[[], object]) -> int:
    count = 0

    def trace(frame: FrameType, event: str, _: object) -> TraceFunction | None:
        nonlocal count
        if event == "call":
            if not frame.f_code.co_filename.startswith(ENGINE):
                return None
            frame.f_trace_opcodes = True
            frame.f_trace_lines = False
        elif event == "opcode":
            count += 1
        return trace

    before = sys.gettrace()
    sys.settrace(trace)
    try:
        call()
    finally:
        sys.settrace(before)
    return count


def repeated(template: str, count: int) -> list[str]:
    return [
        line.replace("@", str(i))
        for i in range(count)
        for line in template.splitlines()
    ]


def lint_change(change: Change, count: int) -> None:
    top, bottom = (part.splitlines() for part in change.wrap)
    old = repeated(change.removed, count)
    new = [
        *repeated(change.before, count),
        *top,
        *repeated(change.added, count),
        *bottom,
    ]
    options = lint.LintOptions(
        doc_scope="public", hunks=[(1 if old else 0, old, 1, len(new))], orphans=True
    )
    text = "\n".join(new) + "\n"
    ranges = [(1, len(new))] if change.judges_added else []
    lint.findings(change.path, text, ranges, "necessary", options)


class WorkGrowsWithTheChange(unittest.TestCase):
    def check(self, change: Change) -> None:
        _first_trace_undercounts, few, many = (
            bytecodes_run(lambda n=n: lint_change(change, n)) for n in (FEW, FEW, MANY)
        )
        self.assertLess(
            many / few,
            PROPORTIONAL,
            f"{change.path}: {MANY // FEW} times the lines cost {many / few:.1f} times the work. "
            "Fix: find the loop over the file, run or hunk that runs once per line, and "
            "build its result once. Not a fix: a higher PROPORTIONAL, a smaller MANY, or "
            "dropping the case",
        )

    def test_a_new_file_without_comments(self) -> None:
        for path, line in {
            "a.sh": 'echo "value @"',
            "a.py": 'print("line @")',
            "a.js": 'export const value@ = "item-@";',
            "a.ts": "export const total@: number = @;",
            "a.go": 'var value@ = "item-@"',
            "a.ps1": "Write-Output 'line @'",
            ".github/workflows/a.yml": '- run: echo "value @"',
        }.items():
            with self.subTest(path=path):
                self.check(Change(path, line))

    def test_a_new_file_with_many_comments(self) -> None:
        for path, lines in {
            "one-block.sh": "# note @",
            "paragraphs.sh": "# note @\n#",
            "blocks.sh": "# note @\nx=@",
            "links.sh": "# see https://example.com/@\n#",
            "trailing.sh": "x=@ # note @",
            "regions.sh": "# region a@\nx=@\n# endregion",
            "shebangs.sh.tmpl": "{{ if .a }}\n#!/bin/sh\n{{ end }}\n# note @",
            ".github/workflows/a.yml": "k@: 1 # note @",
        }.items():
            with self.subTest(path=path):
                self.check(Change(path, lines))

    def test_a_changed_file_with_many_comments(self) -> None:
        for path, removed, added in (
            ("trailing.sh", "x=1@ # note @", "x=@ # note @\ny=2"),
            ("blocks.sh", "# old @\nx=@", "# note @\nx=@\ny=2"),
            ("same-count.sh", "# old @\nx=@", "# note @\nx=@"),
        ):
            with self.subTest(path=path):
                self.check(Change(path, added, removed))

    def test_a_file_with_only_reindented_comments(self) -> None:
        self.check(Change("a.sh", "  # note @", "# note @", judges_added=False))

    def test_a_workflow_with_many_permission_reasons(self) -> None:
        self.check(
            Change(
                ".github/workflows/a.yml",
                "  s: write # why @",
                wrap=("permissions:", ""),
            )
        )

    def test_a_script_without_semicolons_before_a_documented_class(self) -> None:
        self.check(
            Change(
                "a.ts",
                "  /** Adds @. */\n  m@() { return 1 }",
                before="export const v@ = 1\n" * 10,
                wrap=("export class A {", "}"),
            )
        )

    def test_a_new_file_with_many_doc_comments(self) -> None:
        for path, lines, wrap in (
            ("a.py", 'def f@():\n    """Adds @."""', ("", "")),
            ("a.ts", "/** Adds @. */\nexport const v@ = 1;", ("", "")),
            (
                "A.cs",
                "/// <summary>Adds @.</summary>\npublic int M@() { return 1; }",
                ("public class A {", "}"),
            ),
            (
                "objects.ts",
                "  {\n    /** Adds @. */\n    v: @,\n  },",
                ("export const a: A[] = [", "];"),
            ),
            ("a.go", "\t// V@ adds.\n\tV@ = 1", ("package a\nvar (", ")")),
            (
                "a.ps1",
                "<#\n.SYNOPSIS\nAdds @.\n#>\nfunction Add-V@ {\n1\n}",
                ("", "Add-V1"),
            ),
            ("a.psm1", "<#\n.SYNOPSIS\nAdds @.\n#>\nfunction Add-V@ {\n1\n}", ("", "")),
        ):
            with self.subTest(path=path):
                self.check(Change(path, lines, wrap=wrap))

    def test_the_scopes_of_an_array_of_objects(self) -> None:
        joined = lint._DOCS.doc_javascript.JOINED

        def stored(count: int) -> int:
            objects = "\n".join(repeated("  { v: @, w: w(0) },", count))
            code = f"export const a: A[] = [\n{objects}\n];\n"
            scopes = lint._CENSUS._sibling("doc_blocks").scopes_of(code, joined)
            return sum(len(text) for _, stack in scopes for text in stack)

        self.assertLess(
            stored(MANY) / stored(FEW),
            PROPORTIONAL,
            "Each scope keeps the text of the objects before it. Fix: keep only the opening "
            "of their statement. Not a fix: a higher PROPORTIONAL or a smaller MANY",
        )


if __name__ == "__main__":
    unittest.main()
