import unittest
from typing import Unpack

from test_comment_lint import Options, flagged, line_numbers, lint

LANGUAGES = {
    "# {}": "py pyi sh bash ps1 psm1 psd1 rb yaml yml toml awk editorconfig globalconfig jq "
    "service timer winget fragments user-data zsh zshrc zshenv zprofile",
    "// {}": "cs ts tsx mts cts js jsx mjs cjs go rs java c h cpp hpp cc kt hujson jsonc scss",
    "-- {}": "lua sql",
    "/* {} */": "css",
    "<!-- {} -->": "html htm xml csproj props targets",
    "# {} {{{{ .x }}}}": "tmpl",
}
TODOS = (
    "TODO: drop",
    "TODO(#12): drop",
    "TODO(owner/repo.x#12): drop",
    "TODO drop #12",
)


class Todo(unittest.TestCase):
    MESSAGE = (
        "TODO in a comment: do the work now, or put it in an issue, and delete the comment; an "
        "issue number does not clear it; when the comment only mentions the word, write to-do"
    )

    def check(
        self, path: str, text: str, expected: list[int], **options: Unpack[Options]
    ) -> None:
        with self.subTest(path=path, text=text):
            lines = text.count("\n") + 1
            for posture in ("necessary", "none"):
                got = lint.findings(
                    path, text, [(1, lines)], posture, lint.LintOptions(**options)
                )
                todo = [row for row in got if row.endswith(self.MESSAGE)]
                self.assertEqual(line_numbers(todo), expected)

    def test_it_fails_in_every_language_the_check_reads(self) -> None:
        listed = {f".{name}" for names in LANGUAGES.values() for name in names.split()}
        self.assertEqual(listed, lint._CENSUS.code_extensions())
        for comment, names in LANGUAGES.items():
            for name in names.split():
                for todo in TODOS:
                    path = "a.sh.tmpl" if name == "tmpl" else f"a/.{name}"
                    self.check(path, f"\n{comment.format(todo)}\n", [2])

    def test_a_link_an_rfc_a_directive_or_an_issue_does_not_excuse_it(self) -> None:
        for note in (
            "TODO(kyle): drop, https://example.com/limits",
            "https://example.com/limits TODO: drop",
            "TODO(kyle): RFC 9110 allows a retry",
            "noqa: E501 TODO(kyle): shorten",
            "shellcheck disable=SC2086 TODO quote it",
            "TODO(123): https://example.com/limits",
            "TODO(#12) and TODO(kyle)",
            "TODO(#12): https://example.com/limits",
            "noqa: E501 TODO(#12): shorten",
            "SPDX-License-Identifier: MIT TODO(kyle): confirm",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])

    def test_a_shape_on_a_line_beside_it_does_not_excuse_it(self) -> None:
        self.check("a.sh", "# TODO(kyle): drop\n# https://example.com/a\nx=1\n", [1])
        self.check("a.sh", "# TODO(kyle)\n# shellcheck disable=SC2086\nls $x\n", [1])
        self.check("a.sh", "# TODO(#12): drop\n# TODO(kyle): and this\nx=1\n", [1, 2])
        self.check("a.py", 'def a():\n    """TODO(kyle): add."""\n', [2])

    def test_an_issue_does_not_excuse_it_in_any_form_of_comment(self) -> None:
        for path, comment in (
            ("a.py", "# {}\n"),
            ("a.py", 'def _a():\n    """{}"""\n'),
            ("a.ps1", "$a = 1\n<# {} #>\n"),
            ("a.ps1", "$a = 1\n<#\n{}\n#>\n"),
            ("a.cs", "/// {}\nclass A;\n"),
            ("a.rs", "/* {} */\n"),
            ("a.sql", "/* {} */\n"),
            ("a.yml", "a: 1 # {}\n"),
        ):
            for issue in ("#12", "owner/repo.x#12"):
                text = comment.format(f"TODO({issue}): drop https://example.com/a")
                line = text[: text.index("TODO")].count("\n") + 1
                self.check(path, text, [line])

    def test_the_name_of_a_todo_file_is_no_todo(self) -> None:
        self.check("a.py", "# TODO.md format: https://example.com/todo\n", [])
        self.assertEqual(flagged("a.py", "# TODO.md: https://example.com/todo\n"), [])

    def test_a_comment_that_mentions_the_word_is_no_todo(self) -> None:
        for note in (
            "https://example.com/a/TODO/list",
            "https://example.com/a?state=TODO",
            "nolint:contextcheck // context.TODO() is the only choice",
            "docs/TODO/list.md, https://example.com/a",
            "Return the line of each TODO in text.",
            "false-positive: TD002 flags a TODO that names none, https://example.com/a",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [])

    def test_a_marker_after_an_article_or_a_link_is_a_todo(self) -> None:
        for note in (
            "a TODO: drop https://example.com/a",
            "the TODO(kyle) https://example.com/a",
            "https://example.com/TODO TODO drop",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])

    def test_a_mention_the_lint_cannot_tell_apart_passes_as_the_message_says(
        self,
    ) -> None:
        for path, text in (
            ("a.go", "package a\n\n// A does TODO things.\nfunc A() {}\n"),
            ("a.py", "x = 1  # noqa: TD002  # false-positive: TODO is a list state\n"),
        ):
            line = text[: text.index("TODO")].count("\n") + 1
            self.check(path, text, [line])
            self.assertEqual(flagged(path, text.replace("TODO", "to-do")), [])

    def test_another_spelling_of_the_marker_is_a_todo(self) -> None:
        for note in (
            "todo(kyle): drop https://example.com/a",
            "Todo: drop https://example.com/a",
            "TODOs: drop https://example.com/a",
            "todo(#12): drop https://example.com/a",
            "noqa: E501  # todo: shorten",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])
        for note in (
            "calls todo(id), https://example.com/a",
            "Todo items sort by date, https://example.com/a",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [])
        argument = 'def add(todo):\n    """Adds one.\n\n    todo: The item.\n    """\n'
        self.check("a.py", argument, [])

    def test_a_comment_after_printed_text_is_no_printed_text(self) -> None:
        for text in (
            '"""Lists."""  # TODO(kyle): drop this\nprint(__doc__)\n',
            'foo("""data""",  # TODO(kyle): drop this\n)\n',
            'foo(\n    """TODO: data""",  # todo: drop this\n)\n',
        ):
            line = text[: text.index("  #")].count("\n") + 1
            self.check("a.py", text, [line])

    def test_text_a_program_prints_may_hold_the_word(self) -> None:
        printed = '"""Lists TODO comments."""\nprint(__doc__)\n'
        self.assertEqual(flagged("a.py", printed), [])
        self.assertEqual(flagged("a.py", printed.replace("print(__doc__)", "")), [1])
        self.check("a.py", 'x = """\nTODO: write\n"""\n', [])
        script = "<#\n.SYNOPSIS\nLists each TODO.\n#>\nparam($A)\n"
        self.check("a.ps1", script, [], doc_scope="public")
        typed = "// @ts-check\n/** @type {number} TODO(kyle): name it */\nlet a;\n"
        self.check("a.js", typed, [2], doc_scope="public")


if __name__ == "__main__":
    unittest.main()
