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
        "TODO(#12) or TODO(owner/repo#12)"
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

    def test_text_a_program_prints_may_hold_the_word(self):
        printed = '"""Lists each TODO."""\nprint(__doc__)\n'
        self.assertEqual(flagged("a.py", printed), [])
        self.assertEqual(flagged("a.py", printed.replace("print(__doc__)", "")), [1])
        script = "<#\n.SYNOPSIS\nLists each TODO.\n#>\nparam($A)\n"
        public = lint._DOCS.DocRule("public", 5)
        self.check("a.ps1", script, [], docs=public)
        typed = "// @ts-check\n/** @type {number} TODO(kyle): name it */\nlet a;\n"
        self.check("a.js", typed, [2], docs=public)


if __name__ == "__main__":
    unittest.main()
