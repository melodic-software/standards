import unittest

from test_comment_lint import flagged, lint


class Shape4Todo(unittest.TestCase):
    def test_todo_with_issue_passes(self):
        self.assertEqual(flagged("a.py", "x = 1  # TODO(#123): drop once fixed\n"), [])

    def test_todo_without_issue_fails(self):
        self.assertEqual(
            flagged("a.py", "x = 1  # TODO: drop this\ny = 2  # TODO(123): x\n"), [1, 2]
        )


class TodoWithoutAnIssue(unittest.TestCase):
    MESSAGE = (
        "TODO without an issue: do the work now, or name the open issue that holds it, as in "
        "TODO(#12) or TODO(owner/repo#12); when the comment only mentions the word, write to-do"
    )

    def check(self, path, text, expected, **options):
        with self.subTest(path=path, text=text):
            lines = text.count("\n") + 1
            for posture in ("necessary", "none"):
                got = lint.findings(
                    path, text, [(1, lines)], posture, lint.LintOptions(**options)
                )
                todo = [row for row in got if row.endswith(self.MESSAGE)]
                self.assertEqual([int(row.split(":")[1]) for row in todo], expected)

    def test_a_link_an_rfc_or_a_directive_does_not_excuse_it(self):
        for note in (
            "TODO(kyle): drop, https://example.com/limits",
            "https://example.com/limits TODO: drop",
            "TODO(kyle): RFC 9110 allows a retry",
            "noqa: E501 TODO(kyle): shorten",
            "shellcheck disable=SC2086 TODO quote it",
            "TODO(123): https://example.com/limits",
            "TODO(#12) and TODO(kyle)",
            "remove-comments-ignore TODO(kyle): drop",
            "SPDX-License-Identifier: MIT TODO(kyle): confirm",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])

    def test_a_shape_on_a_line_beside_it_does_not_excuse_it(self):
        self.check("a.sh", "# TODO(kyle): drop\n# https://example.com/a\nx=1\n", [1])
        self.check("a.sh", "# TODO(kyle)\n# shellcheck disable=SC2086\nls $x\n", [1])
        self.check("a.sh", "# TODO(#12): drop\n# TODO(kyle): and this\nx=1\n", [2])
        self.check("a.py", 'def a():\n    """TODO(kyle): add."""\n', [2])

    def test_the_form_the_message_asks_for_clears_it(self):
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
                self.check(path, text, [])
                self.assertNotIn(line, flagged(path, text), text)

    def test_the_name_of_a_todo_file_is_no_todo(self):
        self.check("a.py", "# TODO.md format: https://example.com/todo\n", [])
        self.assertEqual(flagged("a.py", "# TODO.md: https://example.com/todo\n"), [])

    def test_a_comment_that_mentions_the_word_is_no_todo(self):
        for note in (
            "https://example.com/a/TODO/list",
            "https://example.com/a?state=TODO",
            "nolint:contextcheck // context.TODO() is the only choice",
            "docs/TODO/list.md, https://example.com/a",
            "Return the line of each TODO in text.",
            "false-positive: TD002 flags a TODO that names none, https://example.com/a",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [])

    def test_a_marker_after_an_article_or_a_link_is_a_todo(self):
        for note in (
            "a TODO: drop https://example.com/a",
            "the TODO(kyle) https://example.com/a",
            "https://example.com/TODO TODO drop",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])

    def test_a_mention_the_lint_cannot_tell_apart_passes_as_the_message_says(self):
        for path, text in (
            ("a.go", "package a\n\n// A does TODO things.\nfunc A() {}\n"),
            ("a.py", "x = 1  # noqa: TD002  # false-positive: TODO is a list state\n"),
        ):
            line = text[: text.index("TODO")].count("\n") + 1
            self.check(path, text, [line])
            self.assertEqual(flagged(path, text.replace("TODO", "to-do")), [])

    def test_another_spelling_of_the_marker_is_a_todo(self):
        for note in (
            "todo(kyle): drop https://example.com/a",
            "Todo: drop https://example.com/a",
            "TODOs: drop https://example.com/a",
            "noqa: E501  # todo: shorten",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [1])
        for note in (
            "todo(#12): drop https://example.com/a",
            "calls todo(id), https://example.com/a",
            "Todo items sort by date, https://example.com/a",
        ):
            self.check("a.py", f"x = 1  # {note}\n", [])
        argument = 'def add(todo):\n    """Adds one.\n\n    todo: The item.\n    """\n'
        self.check("a.py", argument, [])

    def test_a_comment_after_printed_text_is_no_printed_text(self):
        for text in (
            '"""Lists."""  # TODO(kyle): drop this\nprint(__doc__)\n',
            'foo("""data""",  # TODO(kyle): drop this\n)\n',
            'foo(\n    """TODO: data""",  # todo: drop this\n)\n',
        ):
            line = text[: text.index("  #")].count("\n") + 1
            self.check("a.py", text, [line])

    def test_text_a_program_prints_may_hold_the_word(self):
        printed = '"""Lists TODO comments."""\nprint(__doc__)\n'
        self.assertEqual(flagged("a.py", printed), [])
        self.assertEqual(flagged("a.py", printed.replace("print(__doc__)", "")), [1])
        self.check("a.py", 'x = """\nTODO: write\n"""\n', [])
        script = "<#\n.SYNOPSIS\nLists each TODO.\n#>\nparam($A)\n"
        public = lint._DOCS.DocRule("public", 5)
        self.check("a.ps1", script, [], docs=public)
        typed = "// @ts-check\n/** @type {number} TODO(kyle): name it */\nlet a;\n"
        self.check("a.js", typed, [2], docs=public)


if __name__ == "__main__":
    unittest.main()
