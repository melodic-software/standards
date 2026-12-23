import tempfile
import unittest
from pathlib import Path

from test_comment_lint import GitDiff, lint

PUBLIC = lint._DOCS.DocRule("public", 5)


def rows(path, text, rule=PUBLIC, tree=None, posture="necessary"):
    options = lint.LintOptions(docs=rule, tree=tree)
    got = lint.findings(path, text, [(1, text.count("\n") + 1)], posture, options)
    return [row.split(": ", 1) for row in got]


def flagged(path, text, rule=PUBLIC, tree=None):
    return [int(where.rsplit(":", 1)[1]) for where, _ in rows(path, text, rule, tree)]


class DocCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tree = Path(folder.name)

    def write(self, **files):
        for name, text in files.items():
            path = self.tree / name.replace("__", "/").replace("_dot_", ".")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")

    def check(self, path, cases):
        for text, expected in cases:
            with self.subTest(path=path, text=text):
                self.assertEqual(flagged(path, text, tree=self.tree), expected)


class CSharpDocs(DocCase):
    def test_docs_on_reachable_members_pass(self):
        member = "public class A {{\n  /// <summary>Adds.</summary>\n  {}\n}}\n"
        self.check(
            "A.cs",
            [
                (member.format("public int Add() => 1;"), []),
                (member.format("protected internal int Add() => 1;"), []),
                (member.format('[Obsolete("x[")]\n  public int Add() => 1;'), []),
                (
                    "namespace N;\n/// <summary>A.</summary>\npublic record A(int X);\n",
                    [],
                ),
                ("namespace N {\n/** A. */\npublic enum A { B }\n}\n", []),
                ("public enum A {\n  /// <summary>B.</summary>\n  B,\n}\n", []),
                (
                    "public interface I {\n  /// <summary>F.</summary>\n  void F();\n}\n",
                    [],
                ),
            ],
        )

    def test_docs_on_hidden_members_fail(self):
        member = "public class A {{\n  /// <summary>Adds.</summary>\n  {}\n}}\n"
        self.check(
            "A.cs",
            [
                (member.format("int Add() => 1;"), [2]),
                (member.format("private protected int Add() => 1;"), [2]),
                (member.format("internal int Add() => 1;"), [2]),
                ("/// <summary>A.</summary>\nclass A { }\n", [1]),
                ("/// <summary>A.</summary>\n\n", [1]),
                ("/// <inheritdoc/>\nclass A { }\n", [1]),
                (
                    "/// <summary>Old.</summary>\n\n/** New. */\npublic class A { }\n",
                    [1],
                ),
                ("enum A {\n  /// <summary>B.</summary>\n  B,\n}\n", [2]),
            ],
        )

    def test_public_member_of_a_hidden_type_fails(self):
        nested = "{} class A {{\n  {} class B {{\n    /// <summary>C.</summary>\n    public int C;\n  }}\n}}\n"
        self.check(
            "A.cs",
            [
                (nested.format("internal", "public"), [3]),
                (nested.format("public", "private"), [3]),
                (nested.format("public", "public"), []),
            ],
        )

    def test_only_lines_of_text_count(self):
        summary = "/// <summary>\n{}/// </summary>\n{}\n"
        five, six = "/// a\n" * 5, "/// a\n" * 6
        self.check(
            "A.cs",
            [
                (summary.format(five, "public class A { }"), []),
                (summary.format(six, "public class A { }"), [1]),
            ],
        )

    def test_public_test_class_fails(self):
        text = "/// <summary>A.</summary>\npublic class ATests { }\n"
        self.assertEqual(flagged("ATests.cs", text), [1])
        self.assertEqual(flagged("tests/A.cs", text), [1])


class JavaScriptDocs(DocCase):
    def test_docs_on_exports_pass(self):
        for path in ("a.js", "a.ts"):
            self.check(
                path,
                [
                    ("/** A. */\nexport function a() {}\n", []),
                    ("/** A. */\nexport default class {}\n", []),
                    ("/** A. */\nfunction a() {}\nexport { b, a as c };\n", []),
                    ("/** A. */\nfunction a() {}\nmodule.exports = { a };\n", []),
                    ("/** A. */\nconst a = 1;\nmodule.exports = a;\n", []),
                    ("/** A. */\nexports.a = () => {};\n", []),
                    ("export class A {\n  /** B. */\n  b() {}\n}\n", []),
                    (
                        "export const a = {\n  b: {\n    /** C. */\n    c: 1,\n  },\n};\n",
                        [],
                    ),
                    ("class A {\n  /** B. */\n  b() {}\n}\nexport default A;\n", []),
                ],
            )
        self.check(
            "a.ts",
            [
                ("export interface A {\n  /** B. */\n  b?: string;\n}\n", []),
                ("export type A = {\n  /** B. */\n  b: string;\n};\n", []),
                ("/** A. */\n@Tag({ b: 1 })\nexport class A {}\n", []),
            ],
        )
        self.check("a.d.ts", [("/** A. */\ndeclare function a(): void;\n", [])])

    def test_docs_on_unexported_code_fail(self):
        self.check(
            "a.ts",
            [
                ("/** A. */\nfunction a() {}\n", [1]),
                ("/** File. */\nimport a from 'a';\n", [1]),
                ("/** File. */\n\n/** A. */\nexport const a = 1;\n", [1]),
                ("interface A {\n  /** B. */\n  b: string;\n}\n", [2]),
                ("export class A {\n  /** B. */\n  private b = 1;\n}\n", [2]),
                ("export class A {\n  /** B. */\n  #b = 1;\n}\n", [2]),
                ("export function a() {\n  /** B. */\n  const b = 1;\n}\n", [2]),
                ("export class A {\n  a() {\n    /** B. */\n    let b;\n  }\n}\n", [3]),
                ("export const a = () => {\n  /** B. */\n  const b = 1;\n};\n", [2]),
                ("export const a = /** b */ 1;\n", [1]),
                ("/// a note\nexport const a = 1;\n", [1]),
            ],
        )

    def test_braces_in_a_template_literal_do_not_hide_an_export(self):
        for literal in ("`${f({ a, ...b })}`", "`${f({ a: `${c({})}` })}`", "`}`"):
            text = f"const b = {literal};\n/** A. */\nexport const a = 1;\n"
            with self.subTest(literal=literal):
                self.assertEqual(flagged("a.ts", text), [])

    def test_long_export_doc_fails_once_with_its_count(self):
        text = "/**\n" + " * a\n" * 6 + " */\nexport const a = 1;\n"
        got = rows("a.js", text)
        self.assertEqual([where for where, _ in got], ["a.js:1"])
        self.assertIn("6 lines of text, over doc_max_lines 5: shorten it", got[0][1])
        self.assertEqual(flagged("a.js", text.replace(" * a\n", "", 1)), [])

    TYPED = (
        "/**\n * Adds.\n * @param {{\n *   a: number }} b\n */\nfunction add(b) {}\n"
    )

    def test_type_tags_pass_where_a_type_checker_reads_them(self):
        types = "/** @type {number} */\nlet a;\nf(/** @type {string} */ (a));\n"
        self.assertEqual(flagged("a.js", types), [1, 3])
        self.assertEqual(flagged("a.js", "// @ts-check\n" + types), [])
        self.assertEqual(flagged("a.js", "// @ts-check\n" + self.TYPED), [3])

    def test_the_finding_beside_type_tags_says_to_keep_them(self):
        text = rows("a.js", "// @ts-check\n" + self.TYPED)[0][1]
        self.assertTrue(
            text.endswith("keep its type tags, which the type checker reads")
        )
        kept = self.TYPED.replace(" * Adds.\n", "")
        self.assertEqual(flagged("a.js", "// @ts-check\n" + kept), [])

    def test_type_tags_do_not_count_toward_the_limit(self):
        tags = "/**\n * Adds.\n" + " * @param {number} a\n" * 8 + " */\n"
        text = tags + "export function add(a) {}\n"
        self.assertEqual(flagged("a.js", text), [1])
        self.assertEqual(flagged("a.js", "// @ts-check\n" + text), [])

    def test_a_config_with_check_js_decides_too(self):
        text = "/** @type {number} */\nlet a;\n"
        self.write(
            tsconfig_dot_json='{\n  // JavaScript\n  "extends": "./base/tsconfig.base.json",\n'
            '  "exclude": ["**/*.gen.js", "old"],\n}\n',
            base__tsconfig_dot_base_dot_json='{"compilerOptions": {"checkJs": true}}',
        )
        for path, expected in (
            ("src/a.js", []),
            ("src/a.gen.js", [1]),
            ("old/a.js", [1]),
            ("src/a.ts", [1]),
        ):
            with self.subTest(path=path):
                self.assertEqual(flagged(path, text, tree=self.tree), expected)
        unchecked = "// @ts-nocheck\n" + text
        self.assertEqual(flagged("src/a.js", unchecked, tree=self.tree), [2])

    def test_a_config_without_check_js_does_not(self):
        self.write(tsconfig_dot_json='{"compilerOptions": {"allowJs": true}}')
        text = "/** @type {number} */\nlet a;\n"
        self.assertEqual(flagged("a.js", text, tree=self.tree), [1])


class PythonDocs(DocCase):
    def test_docs_on_public_names_pass(self):
        self.check(
            "a.py",
            [
                ('"""A."""\n', []),
                ('def a():\n    """A."""\n', []),
                (
                    'class A:\n    """A."""\n\n    async def b(self):\n        """B."""\n',
                    [],
                ),
                ('class A:\n    def __init__(self):\n        """B."""\n', []),
                ('if True:\n    def a():\n        """A."""\n', []),
                ('__all__ = ["_a"]\ndef _a():\n    """A."""\n', []),
            ],
        )

    def test_docs_on_private_names_fail(self):
        self.check(
            "a.py",
            [
                ('def _a():\n    """A."""\n', [2]),
                ('class _A:\n    def b(self):\n        """B."""\n', [3]),
                ('def a():\n    def b():\n        """B."""\n', [3]),
                ('__all__ = ["a"]\ndef b():\n    """B."""\n', [3]),
                ('a = 1\n"""A."""\n', [2]),
            ],
        )
        self.assertEqual(flagged("_a.py", '"""A."""\n'), [1])
        self.assertEqual(flagged("test_a.py", 'def a():\n    """A."""\n'), [2])

    def test_long_public_docstring_fails(self):
        text = 'def a():\n    """A.\n\n' + "    b\n" * 5 + '    """\n'
        got = rows("a.py", text)
        self.assertEqual([where for where, _ in got], ["a.py:2"])
        self.assertIn("doc comment on a, 6 lines of text", got[0][1])
        self.assertEqual(flagged("a.py", text.replace("    b\n", "", 1)), [])

    def test_printed_docstrings_pass_at_any_length(self):
        doc = '"""A.\n' + "b\n" * 9 + '"""\n'
        shown = f"import click\n@cli.command()\ndef _a():\n    {doc}"
        self.check(
            "_a.py",
            [
                (doc + "p = argparse.ArgumentParser(description=__doc__)\n", []),
                (doc + "print(__doc__)\n", []),
                (doc, [1]),
                (f"def _a():\n    {doc}\nadd(help=_a.__doc__)\n", []),
                (shown, []),
                (shown.replace("click", "discord"), [4]),
                (shown.replace("import click", "from typer import Typer"), []),
            ],
        )

    def test_a_string_that_is_data_is_no_docstring(self):
        text = (
            'def _a():\n    return f(\n        """\n        data\n        """\n    )\n'
        )
        self.assertEqual(flagged("a.py", text), [])

    def test_a_file_that_does_not_parse_keeps_its_docstrings(self):
        self.assertEqual(flagged("a.py", 'def _a(:\n    """A."""\n'), [])


HELP = "<#\n.SYNOPSIS\nSets it.\n#>\n"


class PowerShellDocs(DocCase):
    def test_help_on_an_entry_script_passes_at_any_length(self):
        long = "<#\n.SYNOPSIS\n" + "a\n" * 9 + "#>\n"
        self.check(
            "tests/run.ps1",
            [
                (long + "param($A)\n", []),
                ("#Requires -Version 7\n" + long + "Set-It\n", []),
                ("param($A)\n" + long, []),
                (HELP + "\n\nfunction Set-It {\n}\nSet-It\n", []),
            ],
        )

    def test_help_no_reader_can_open_fails(self):
        function = "function Set-It {\n" + HELP + "param()\n}\n"
        self.check(
            "a.ps1",
            [
                (function, [2]),
                (HELP + "function Set-It {\n}\nSet-It\n", [1]),
                (HELP + "\n\nfunction Set-It {\n}\n", [1]),
                ("Set-It\n" + HELP + "Set-It\n", [2]),
            ],
        )
        self.assertEqual(flagged("a.psm1", HELP + "\n\nSet-It\n"), [1])
        self.assertEqual(flagged("a.Tests.ps1", HELP + "\n\nSet-It\n"), [1])

    def test_help_on_an_exported_function_passes(self):
        inside = "function Set-It {\n" + HELP + "param()\n}\n"
        before = HELP + "function Set-It {\n}\n"
        ending = "function Set-It {\nGet-It\n" + HELP + "}\n"
        for export in (
            "Export-ModuleMember -Function Set-It",
            "Export-ModuleMember -Function @(\n  'Get-It'\n  'Set-It'\n)",
            "Export-ModuleMember Set-*",
            "",
        ):
            self.check(
                "a.psm1", [(f + export + "\n", []) for f in (inside, before, ending)]
            )
        hidden = inside + "Export-ModuleMember -Function Get-It -Alias Set-It\n"
        self.assertEqual(flagged("a.psm1", hidden), [2])

    def test_help_that_hides_the_help_in_the_function_fails(self):
        text = HELP + "\nfunction Set-It {\n" + HELP + "param()\n}\n"
        got = rows("a.psm1", text)
        self.assertEqual([where for where, _ in got], ["a.psm1:1"])
        self.assertIn("it hides the help inside Set-It from Get-Help", got[0][1])
        self.assertEqual(flagged("a.psm1", text.removeprefix(HELP)), [])

    def test_a_manifest_exports_for_the_files_beside_it(self):
        text = "function Set-It {\n" + HELP + "param()\n}\n"
        manifest = "@{{\n    NestedModules = @('b.ps1')\n    FunctionsToExport = @(\n        '{}'\n    )\n}}\n"
        self.write(m__a_dot_psd1=manifest.format("Set-It"))
        self.assertEqual(flagged("m/b.ps1", text, tree=self.tree), [])
        self.assertEqual(flagged("n/b.ps1", text, tree=self.tree), [2])
        self.write(o__a_dot_psd1=manifest.format("Get-It"))
        self.assertEqual(flagged("o/b.ps1", text, tree=self.tree), [2])

    def test_long_function_help_fails_with_its_count(self):
        body = ".SYNOPSIS\nA.\n.PARAMETER B\n" + "b\n" * 5
        text = f"function Set-It {{\n<#\n{body}#>\n}}\n"
        self.assertIn("on Set-It, 6 lines of text", rows("a.psm1", text)[0][1])
        self.assertEqual(flagged("a.psm1", text.replace("b\n", "", 1)), [])


class GoDocs(DocCase):
    def test_docs_on_exported_names_pass(self):
        self.check(
            "a.go",
            [
                ("package a\n\n// A is.\nfunc A() {}\n", []),
                ("package a\n\n// B is.\nfunc (a *A) B() {}\n", []),
                ("package a\n\n// B is.\nfunc (a A[T]) B() {}\n", []),
                ("package a\n\ntype A struct {\n\t// B is.\n\tB int\n}\n", []),
            ],
        )

    def test_docs_go_doc_does_not_show_fail(self):
        self.check(
            "a.go",
            [
                ("package a\n\n// B is.\nfunc (a *a) B() {}\n", [3]),
                ("package a\n\ntype a struct {\n\t// B is.\n\tB int\n}\n", [4]),
                ("package a\n\n// a is.\nfunc a() {}\n", [3]),
            ],
        )

    def test_test_functions_are_no_exported_docs(self):
        for name in ("TestA", "BenchmarkA", "FuzzA", "ExampleA"):
            text = f"package a\n\n// {name} is.\nfunc {name}() {{}}\n"
            with self.subTest(name=name):
                self.assertEqual(flagged("a_test.go", text), [3])

    def test_one_package_doc_passes(self):
        text = "// Package a is.\npackage a\n"
        self.assertEqual(flagged("p/a.go", text, tree=self.tree), [])
        self.write(p__b_dot_go="// b is.\npackage a\n", p__a_test_dot_go=text)
        self.assertEqual(flagged("p/a.go", text, tree=self.tree), [])
        self.write(p__doc_dot_go=text)
        got = rows("p/a.go", text, tree=self.tree)
        self.assertEqual([where for where, _ in got], ["p/a.go:1"])
        self.assertIn("doc.go already holds the package doc", got[0][1])
        self.assertEqual(flagged("p/doc.go", text, tree=self.tree), [])

    def test_long_doc_fails(self):
        text = "package a\n\n" + "// A is.\n" * 6 + "func A() {}\n"
        self.assertEqual(flagged("a.go", text), [3])
        self.assertEqual(flagged("a.go", text.replace("// A is.\n", "", 1)), [])


class OtherLanguages(DocCase):
    def test_only_the_length_counts(self):
        self.check(
            "a.java",
            [
                ("/** A. */\nclass A {}\n", []),
                ("/**\n" + " * a\n" * 6 + " */\nclass A {}\n", [1]),
            ],
        )


class Scopes(DocCase):
    SAMPLES = (
        ("a.cs", "/// <summary>A.</summary>\npublic class A { }\n"),
        ("a.js", "/** A. */\nexport const a = 1;\n"),
        ("a.py", 'def a():\n    """A."""\n'),
        ("a.psm1", "function Set-It {\n" + HELP + "}\n"),
        ("a.go", "package a\n\n// A is.\nfunc A() {}\n"),
        ("a.java", "/** A. */\nclass A {}\n"),
    )

    def test_none_fails_every_doc_comment_no_program_reads(self):
        none = lint._DOCS.DocRule("none")
        for path, text in self.SAMPLES:
            with self.subTest(path=path):
                self.assertEqual(len(flagged(path, text, none)), 1)
        for path, text in (
            ("a.ps1", HELP + "param()\n"),
            ("a.py", '"""A."""\nprint(__doc__)\n'),
            ("a.js", "// @ts-check\n/** @type {number} */\nlet a;\n"),
        ):
            with self.subTest(path=path):
                self.assertEqual(flagged(path, text, none), [])

    def test_all_judges_length_alone(self):
        short = lint._DOCS.DocRule("all", 1)
        text = "/**\n * a\n{} */\nfunction a() {{}}\n"
        self.assertEqual(flagged("a.js", text.format(""), short), [])
        self.assertEqual(flagged("a.js", text.format(" * b\n"), short), [1])

    def test_licenses_directives_and_linked_constraints_still_pass(self):
        for text in (
            "/** @license MIT */\nlet a;\n",
            "/** biome-ignore lint/a: b */\nlet a;\n",
            "/** Limit: https://example.com/limits */\nlet a;\n",
        ):
            with self.subTest(text=text):
                self.assertEqual(flagged("a.js", text), [])

    def test_the_posture_does_not_change_the_doc_rule(self):
        for path, text in self.SAMPLES:
            with self.subTest(path=path):
                self.assertEqual(rows(path, text, posture="none"), [])


class Messages(unittest.TestCase):
    def test_a_finding_names_the_comment_the_rule_and_the_fix(self):
        got = rows("A.cs", "/// <summary>A.</summary>\ninternal class A { }\n")
        self.assertEqual(
            got,
            [
                [
                    "A.cs:1",
                    'doc comment on "internal class A", outside doc_scope public (only a public or '
                    "protected member of a public type has readers outside the repository): delete "
                    "it, or move the fact to the document that owns it; "
                    "/code-tidying:remove-comments fixes it",
                ]
            ],
        )


class ChangedDocs(GitDiff, unittest.TestCase):
    def judged(self, base, new):
        hunks = self.hunks(self.staged({"a.cs": base}, {"a.cs": new}))["a.cs"]
        added = [(c, c + d - 1) for _, _, c, d in hunks if d]
        options = lint.LintOptions(hunks=hunks, orphans=True, docs=PUBLIC)
        got = lint.findings("a.cs", new, added, "necessary", options)
        return [int(row.split(":")[1]) for row in got]

    HIDDEN = "/// <summary>A.</summary>\nclass A { }\n"

    def test_an_old_doc_comment_is_not_reported(self):
        self.assertEqual(self.judged(self.HIDDEN, self.HIDDEN + "class B { }\n"), [])

    def test_rewording_an_old_doc_comment_is_not_reported(self):
        self.assertEqual(self.judged(self.HIDDEN, self.HIDDEN.replace("A.", "B.")), [])

    def test_hiding_the_member_reports_its_doc_comment(self):
        shown = self.HIDDEN.replace("class", "public class")
        self.assertEqual(self.judged(shown, self.HIDDEN), [1])

    def test_growing_a_doc_comment_over_the_limit_reports_it_once(self):
        def doc(lines):
            return "/// a\n" * lines + "public class A { }\n"

        self.assertEqual(self.judged(doc(5), doc(7)), [1])


if __name__ == "__main__":
    unittest.main()
