import unittest

from test_comment_lint import GitDiff, flagged

LINKED = "# The gateway closes idle sockets at 60s,\n# https://example.com/docs/idle\n"


class CommentBesidePowerShellHelp(unittest.TestCase):
    def test_comment_after_a_help_block_fails(self):
        text = "<#\n.SYNOPSIS\nSets the day.\n#>\n# NOT High: the default is High\nparam()\n"
        self.assertEqual(flagged("a.ps1", text), [5])

    def test_comment_before_a_help_block_fails(self):
        text = "# a note\n<#\n.SYNOPSIS\nSets the day.\n#>\nparam()\n"
        self.assertEqual(flagged("a.ps1", text), [1])

    def test_comment_on_the_line_that_ends_a_help_block_fails(self):
        self.assertEqual(
            flagged("a.ps1", "<#\n.SYNOPSIS\nx\n#> # a note\nparam()\n"), [4]
        )

    def test_comment_after_a_help_block_opened_beside_code_fails(self):
        text = "function A { <#\n.SYNOPSIS\nx\n#>\n# a note\nparam()\n}\n"
        self.assertEqual(flagged("a.ps1", text), [1, 5])

    def test_two_help_blocks_in_one_run_pass(self):
        block = "<#\n.SYNOPSIS\nx\n#>\n"
        self.assertEqual(flagged("a.ps1", block + block + "param()\n"), [])

    def test_line_comment_help_passes_whole(self):
        text = "# .SYNOPSIS\n# Sets the day.\n# .NOTES\n# Runs once.\nparam()\n"
        self.assertEqual(flagged("a.ps1", text), [])

    def test_link_after_a_help_block_passes(self):
        text = "<#\n.SYNOPSIS\nx\n#>\n" + LINKED + "param()\n"
        self.assertEqual(flagged("a.ps1", text), [])


class CommentInsideCSharpBrackets(unittest.TestCase):
    def test_comment_in_a_collection_expression_fails(self):
        text = "int[] A =\n[\n    // a note\n    1, /* b */\n];\n"
        self.assertEqual(flagged("a.cs", text), [3, 4])

    def test_comment_in_a_multi_line_attribute_fails(self):
        text = '[Theory(\n    // a note\n    DisplayName = "x")]\nvoid F() {}\n'
        self.assertEqual(flagged("a.cs", text), [2])

    def test_slashes_in_an_attribute_string_are_no_comment(self):
        for attribute in (
            '[Route("https://example.com/a")]',
            '[Pattern("[a-z]//")]',
            '[InlineData("""\n    // raw text\n    """)]',
            '[Path(@"\n    // verbatim text\n    ")]',
        ):
            with self.subTest(attribute=attribute):
                self.assertEqual(flagged("a.cs", attribute + "\nvoid F() {}\n"), [])


class CommentAboveADirective(unittest.TestCase):
    def test_reason_above_a_directive_that_suppresses_a_finding_passes(self):
        cases = {
            "a.sh": [
                "# portability-ok: Linux only",
                "# shellcheck disable=SC2086",
                "# shellcheck shell=sh disable=SC2154",
            ],
            "a.py": [
                "# fmt: off",
                "# fmt: skip",
                "# isort: skip_file",
                "# mypy: disable-error-code=misc",
                "# noqa: E501",
                "# pragma: no cover",
                "# pylint: disable=invalid-name",
                "# pyright: ignore[reportAny]",
                "# pyright: basic, reportAny=false",
                "# type: ignore",
            ],
            "a.ts": [
                "// @ts-expect-error",
                "// biome-ignore lint/a/b: c",
                "// eslint-disable-next-line no-console",
                "// NOSONAR",
                "// prettier-ignore",
                "// Stryker disable all",
            ],
            "a.yml": [
                "# actionlint:ignore-next-line expression",
                "# yamllint disable-line rule:truthy",
                "# zizmor: ignore[unpinned-uses]",
            ],
            "a.cs": ["#pragma warning disable CA1031"],
            "a.go": ["//nolint:errcheck"],
            "a.lua": [
                "-- luacheck: ignore 212",
                "-- selene: allow(unused_variable)",
                "---@diagnostic disable-next-line: a",
            ],
        }
        self.assertEqual(self.above(cases), {})

    def test_comment_above_any_other_directive_fails(self):
        cases = {
            "a.sh": [
                "# portability-scope: fixtures",
                "# shellcheck enable=all",
                "# shellcheck shell=bash",
                "# shellcheck source=/dev/null",
                "# vim: set ts=4:",
            ],
            "a.py": [
                "# fmt: on",
                "# isort: split",
                "# mypy: strict-equality",
                "# pylint: enable=invalid-name",
                "# pyright: strict",
                "# region helpers",
            ],
            "a.ts": [
                "// @ts-check",
                "// eslint-enable no-console",
                "// Stryker restore all",
            ],
            "a.yml": [
                "# yaml-language-server: $schema=./a.json",
                "# yamllint enable",
            ],
            "a.cs": ["#pragma warning restore CA1031"],
            "a.go": ["//go:build linux"],
            "a.lua": [
                "-- luacheck: globals vim",
                "-- selene: deny(unused_variable)",
                "---@diagnostic enable: a",
            ],
        }
        want = {directive: [1] for block in cases.values() for directive in block}
        self.assertEqual(self.above(cases), want)

    def above(self, cases):
        judged = {}
        marks = {"a.cs": "//", "a.go": "//", "a.lua": "--", "a.ts": "//"}
        for path, directives in cases.items():
            for directive in directives:
                note = f"{marks.get(path, '#')} a note"
                lines = flagged(path, f"{note}\n{directive}\nx = 1\n")
                if lines:
                    judged[directive] = lines
        return judged


class RewordedPassingComment(GitDiff, unittest.TestCase):
    def test_reword_that_drops_the_link_fails(self):
        self.assertEqual(
            self.rewritten("a.sh", LINKED + "x=1\n", "# closes early\n# at 60s\nx=1\n"),
            [1, 2],
        )

    def test_shorter_reword_that_drops_the_link_fails(self):
        self.assertEqual(
            self.rewritten("a.sh", LINKED + "x=1\n", "# closes early\nx=1\n"), [1]
        )

    def test_reword_that_keeps_the_link_passes(self):
        new = LINKED.replace("closes", "drops")
        self.assertEqual(self.rewritten("a.sh", LINKED + "x=1\n", new + "x=1\n"), [])

    def test_reword_out_of_an_allowed_marker_fails(self):
        base, new = "# test-scope: a b\nx=1\n", "# covers a and b\nx=1\n"
        self.assertEqual(
            self.rewritten("a.sh", base, new, allow=["^# test-scope:"]), [1]
        )
        self.assertEqual(self.rewritten("b.sh", base, new), [])

    def test_directive_reworded_to_prose_fails(self):
        base = "x=1\n# shellcheck shell=bash\n# a note\ny=1\n"
        new = "x=1\n# runs under bash\n# a note\ny=1\n"
        self.assertEqual(self.rewritten("a.sh", base, new), [2])

    def test_reword_with_more_failing_lines_than_it_removes_fails(self):
        base = "x=1\n# shellcheck shell=bash\n# a note\n# shellcheck enable=all\ny=1\n"
        new = "x=2\n# runs under bash\n# a new note\ny=1\n"
        self.assertEqual(self.rewritten("a.sh", base, new), [2, 3])

    def test_reword_of_a_failing_comment_beside_a_directive_passes(self):
        base = "x=1\n# a note\n# in two lines\n# shellcheck shell=bash\ny=1\n"
        new = "x=1\n# a new note\n# shellcheck shell=sh\ny=1\n"
        self.assertEqual(self.rewritten("a.sh", base, new), [])


if __name__ == "__main__":
    unittest.main()
