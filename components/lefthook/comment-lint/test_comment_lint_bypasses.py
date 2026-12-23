import unittest

from test_comment_lint import GitDiff, flagged, lint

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

    def test_slashes_in_a_raw_string_are_no_comment(self):
        for literal in (
            '"""\n    // raw text\n    """',
            '$$"""\n    // {{x}} text\n    """',
            '""""\n    // a """ quote\n    """"',
        ):
            with self.subTest(literal=literal):
                text = f"var a = {literal};\nvar b = 1; // a note\n"
                self.assertEqual(flagged("a.cs", text), [4])


class CommentAboveADirective(unittest.TestCase):
    def test_reason_above_a_directive_that_suppresses_a_finding_passes(self):
        cases = {
            "a.sh": [
                "# portability-ok: Linux only",
                "# shellcheck disable=SC2086",
                "# shellcheck shell=sh disable=SC2154",
                "# shellcheck extended-analysis=false",
            ],
            "a.py": [
                "# fmt: off",
                "# fmt: skip",
                "# isort: skip_file",
                "# mypy: disable-error-code=misc",
                "# mypy: disallow-untyped-defs=False",
                "# mypy: strict=True, warn-return-any=False",
                "# noqa: E501",
                "# pragma: no cover",
                "# pylint: disable=invalid-name",
                "# pyright: ignore[reportAny]",
                "# pyright: basic, reportAny=false",
                "# pyright: reportAny=information",
                "# type: ignore",
            ],
            "a.ts": [
                "// @ts-expect-error",
                "// biome-ignore lint/a/b: c",
                "// eslint-disable-next-line no-console",
                "/* eslint no-console: 0 */",
                '/* eslint eqeqeq: "error", no-console: "off" */',
                '/* eslint "@a/no-b": ["off"] */',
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
                "-- luacheck: globals vim",
                "-- luacheck: new read globals vim",
                "-- luacheck: std lua51+busted",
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
                "# shellcheck extended-analysis=true",
                "# shellcheck shell=bash",
                "# shellcheck source=/dev/null",
                "# vim: set ts=4:",
            ],
            "a.py": [
                "# fmt: on",
                "# isort: split",
                "# mypy: strict-equality",
                "# mypy: disallow-untyped-defs=True",
                "# pylint: enable=invalid-name",
                "# pyright: strict",
                "# region helpers\n# endregion",
            ],
            "a.ts": [
                "// @ts-check",
                "// eslint-enable no-console",
                '/* eslint no-console: "error", max-len: ["error", 80] */',
                "// Stryker restore all",
            ],
            "a.yml": [
                "# yaml-language-server: $schema=./a.json",
                "# yamllint enable",
            ],
            "a.cs": ["#pragma warning restore CA1031"],
            "a.go": ["//go:build linux"],
            "a.lua": [
                "-- luacheck: push",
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


class RegionWithoutItsPair(GitDiff, unittest.TestCase):
    PAIR = "# region helpers\nx=1\n# endregion\n"
    PROSE = "# region satisfies the caller\n"

    def test_paired_markers_pass(self):
        nested = f"# region outer\n{self.PAIR}# endregion outer\n"
        for text in (self.PAIR, nested, self.PAIR + self.PAIR):
            with self.subTest(text=text):
                self.assertEqual(flagged("a.sh", text), [])

    def test_prose_that_starts_with_region_fails(self):
        self.assertEqual(flagged("a.sh", self.PROSE + "x=1\n"), [1])
        self.assertEqual(flagged("a.sh", self.PROSE + self.PAIR), [1])
        self.assertEqual(flagged("a.sh", self.PAIR + self.PROSE + "x=1\n"), [4])

    def test_an_end_marker_that_closes_nothing_fails(self):
        self.assertEqual(flagged("a.sh", "# endregion\n" + self.PAIR), [1])

    def test_a_marker_in_code_or_a_string_pairs_with_no_comment(self):
        self.assertEqual(flagged("a.sh", self.PROSE + "echo '# endregion'\n"), [1])

    def test_a_link_beside_an_unpaired_marker_covers_it_like_any_comment(self):
        text = self.PROSE + "# https://example.com/x\nx=1\n"
        self.assertEqual(flagged("a.sh", text), [])

    def test_deleting_an_end_marker_fails_the_start_that_stays(self):
        new = self.PAIR.replace("# endregion\n", "")
        self.assertEqual(self.rewritten("a.sh", self.PAIR, new), [1])


class ProseAfterAToolName(unittest.TestCase):
    def test_prose_after_a_tool_name_is_no_directive(self):
        cases = {
            "a.lua": [
                "-- selene: we keep this odd value",
                "-- selene: allow",
                "-- luacheck: this value is odd",
            ],
            "a.py": [
                "# selene: allow(unused_variable)",
                "# cspell: this value is odd",
                "# isort: this order is odd",
                "# mypy: this type is odd",
                "# pyright: this type is odd",
            ],
            "a.ts": ["// eslint is happy with this", "// eslint: this rule is odd"],
        }
        passed = [
            text
            for path, texts in cases.items()
            for text in texts
            if flagged(path, f"x = 1\n{text}\n") != [2]
        ]
        self.assertEqual(passed, [])

    def test_directives_of_those_tools_pass(self):
        cases = {
            "a.lua": [
                "-- luacheck: max line length 200",
                "-- luacheck: not globals vim",
                "-- luacheck: pop",
                "--# selene: deny(unused_variable)",
                "-- selene: warn(unused_variable)",
            ],
            "a.py": [
                "# cspell:ignoreRegExp /x/",
                "# cspell: words alpha beta",
                "# cSpell:enableCompoundWords",
                "# isort: dont-add-import: from a import b",
                "# isort: unique-list",
                "# mypy: strict",
                "# mypy: python-version = 3.12",
                "# pyright: standard",
                "# pyright: strictListInference=true",
            ],
            "a.ts": ["/* eslint semi: 2 */", "/* eslint-env node */"],
        }
        failed = [
            text
            for path, texts in cases.items()
            for text in texts
            if flagged(path, f"x = 1\n{text}\n")
        ]
        self.assertEqual(failed, [])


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


class CommentLeftWithoutWhatItPassedBy(GitDiff, unittest.TestCase):
    def test_deleting_the_link_fails_the_line_that_stays(self):
        base = "x=1\n" + LINKED + "y=1\n"
        new = base.replace("# https://example.com/docs/idle\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new), [2])

    def test_changing_the_link_to_code_fails_the_line_that_stays(self):
        base = "x=1\n" + LINKED + "y=1\n"
        new = base.replace("# https://example.com/docs/idle", "z=1")
        self.assertEqual(self.rewritten("a.sh", base, new), [2])

    def test_deleting_the_directive_under_a_reason_fails_the_reason(self):
        base = "x=1\n# split on purpose\n# shellcheck disable=SC2086\nls $x\n"
        new = base.replace("# shellcheck disable=SC2086\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new), [2])

    def test_code_put_between_a_reason_and_its_directive_fails_the_reason(self):
        base = "x=1\n# split on purpose\n# shellcheck disable=SC2086\nls $x\n"
        new = base.replace("# shellcheck", "y=1\n# shellcheck")
        self.assertEqual(self.rewritten("a.sh", base, new), [2])

    def test_deleting_the_waiver_under_a_reason_fails_the_reason(self):
        base = "x = 1;\n// a reason\n#pragma warning disable CA1031\ny = 1;\n"
        new = base.replace("#pragma warning disable CA1031\n", "")
        self.assertEqual(self.rewritten("a.cs", base, new), [2])

    def test_deleting_the_link_while_indenting_the_rest_fails(self):
        base = "x=1\n" + LINKED + "y=1\n"
        new = "x=1\n  # The gateway closes idle sockets at 60s,\n  y=1\n"
        hunks = self.hunks(self.staged({"a.sh": base}, {"a.sh": new}))["a.sh"]
        got = lint.findings(
            "a.sh", new, [], "necessary", lint.LintOptions(hunks=hunks, orphans=True)
        )
        self.assertEqual([int(f.split(":")[1]) for f in got], [2])

    def test_a_line_that_failed_before_the_change_is_not_reported(self):
        base = "x=1\n# a note\n# another note\ny=1\n"
        new = base.replace("# another note\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new), [])

    def test_a_line_that_still_passes_is_not_reported(self):
        base = "x=1\n# why at length\n" + LINKED.replace("\n", " ", 1) + "y=1\n"
        new = base.replace("# why at length\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new), [])

    def test_text_that_becomes_a_comment_is_not_reported(self):
        base = "cat <<'E'\n# not a comment\nE\ny=1\n"
        new = base.replace("cat <<'E'\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new), [])

    def test_without_the_option_only_added_lines_are_judged(self):
        base = "x=1\n" + LINKED + "y=1\n"
        new = base.replace("# https://example.com/docs/idle\n", "")
        self.assertEqual(self.rewritten("a.sh", base, new, orphans=False), [])


if __name__ == "__main__":
    unittest.main()
