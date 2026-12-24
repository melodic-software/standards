import unittest

from test_comment_lint import lint
from test_comment_lint_docs import DocCase, flagged, rows

FIVE_PARAGRAPHS = ("one", "two", "three", "four", "five")


class ReferencePartsDoNotCount(DocCase):
    def check_parts(self, path, comment, parts):
        for text in (parts, "\n".join(3 * [parts])):
            for prose, passes in (
                (FIVE_PARAGRAPHS, True),
                ((*FIVE_PARAGRAPHS, "six"), False),
            ):
                source = comment(prose, text.split("\n"))
                with self.subTest(source=source):
                    self.assertEqual(flagged(path, source) == [], passes)

    def test_a_complete_csharp_comment_for_four_parameters_passes(self):
        text = (
            "public class A {\n"
            "  /// <summary>Copies a file.</summary>\n"
            '  /// <param name="source">The file to copy.</param>\n'
            '  /// <param name="target">Where the copy goes.</param>\n'
            '  /// <param name="overwrite">Whether to replace a file.</param>\n'
            '  /// <param name="token">Stops the copy.</param>\n'
            "  /// <returns>The size of the copy.</returns>\n"
            '  /// <exception cref="IOException">The disk is full.</exception>\n'
            "  public long Copy(string source, string target, bool overwrite, Token token) => 1;\n"
            "}\n"
        )
        self.assertEqual(rows("A.cs", text), [])

    def test_csharp_elements(self):
        def comment(prose, parts):
            lines = ["<remarks>", *prose, "</remarks>", *parts]
            return "".join(f"/// {n}\n" for n in lines) + "public class A { }\n"

        for parts in (
            '<param name="a">\nThe first.\n</param>',
            '<typeparam name="T">The type.</typeparam>',
            "<returns>\nThe sum,\nor 0.\n</returns>",
            "<value>The sum.</value>",
            '<exception cref="E">When a is 0.</exception>',
            "<example>\nAdds:\n<code>\nA.B();\n</code>\n</example>",
        ):
            self.check_parts("A.cs", comment, parts)

    def test_csharp_text_outside_an_element_counts(self):
        for line in (
            "/// <remarks>a</remarks>",
            '/// <param name="a">b</param> c',
            '/// <param name="a"/> b',
            "/// <returns>a",
        ):
            text = f"{line}\n" * 6 + "public class A { }\n"
            with self.subTest(line=line):
                self.assertEqual(flagged("A.cs", text), [1])

    def test_csharp_text_between_two_openings_of_an_element_counts(self):
        for line in ("/// prose", "/// <remarks>prose</remarks>"):
            text = (
                f'/// <param name="a">b\n{6 * (line + chr(10))}'
                '/// <param name="c">d</param>\npublic class A { }\n'
            )
            with self.subTest(line=line):
                self.assertEqual(flagged("A.cs", text), [1])

    def test_jsdoc_tags(self):
        def comment(prose, parts):
            lines = "".join(f" * {n}\n" for n in (*prose, *parts))
            return f"/**\n{lines} */\nexport function a() {{}}\n"

        for parts in (
            "@param b The first,\nor {@link c}.",
            "@returns The sum.",
            "@throws {E} When b is 0.",
            "@yields The next.",
            "@template T The type.",
            "@example\na(1);\n\na(2);",
            "@example\n@Component({})\nclass A {\n  @Input() a;\n}",
            "@example\n```ts\n@property()\na = 1;\n```",
        ):
            self.check_parts("a.ts", comment, parts)
        self.check_parts("a.java", comment, "@param b The first.\n@return The sum.")

    def test_another_jsdoc_tag_ends_the_part(self):
        text = "/**\n * @param b c\n * @remarks\n" + " * d\n" * 6 + " */\n"
        self.assertEqual(flagged("a.ts", text + "export function a() {}\n"), [1])

    def test_python_sections(self):
        def comment(prose, parts):
            lines = "".join(f"    {n}\n" for n in (*prose, "", *parts))
            return f'def a():\n    """\n{lines}    """\n'

        for parts in (
            "Args:\n    b: The first,\n        or 0.\n\n    c: The second.",
            "Keyword arguments:\n    b -- the first",
            "Returns:\n    The sum.",
            "Yields:\n    The next.",
            "Raises:\n    ValueError: When b is 0.",
            "Example:\n    a(1)",
            "Parameters\n----------\nb : int\n    The first.\n\nc : int",
            "Returns\n-------\nint\n    The sum.",
            ":param int b: The first,\n    or 0.\n:type c: int\n:returns: The sum.\n:raises E: When.",
            ">>> a(1)\n2",
        ):
            self.check_parts("a.py", comment, parts)

    def test_python_text_after_a_section_counts(self):
        prose = "    b\n" * 6
        for parts in (
            "    Args:\n        b: c\n",
            "    Returns\n    -------\n    int\n\n    Notes\n    -----\n",
            "    :param b: c\n",
            "    >>> a(1)\n    2\n\n",
        ):
            text = f'def a():\n    """A.\n\n{parts}{prose}    """\n'
            with self.subTest(parts=parts):
                self.assertEqual(flagged("a.py", text), [2])

    def test_help_of_an_exported_function_passes_at_any_length(self):
        text = (
            "function {} {{\n<#\n.DESCRIPTION\n" + "b\n" * 9 + "#>\nparam($A)\n}}\n"
            "Export-ModuleMember -Function Set-It\n"
        )
        self.assertEqual(flagged("a.psm1", text.format("Set-It")), [])
        self.assertEqual(flagged("a.psm1", text.format("Set-Other")), [2])

    def test_help_sections_do_not_count_where_every_function_is_judged(self):
        one = lint._DOCS.DocRule("all", 1)
        text = (
            "function Set-It {\n<#\n.SYNOPSIS\nSets it.\n.PARAMETER A\nThe first.\n.INPUTS\nNone\n"
            ".OUTPUTS\nNone\n.EXAMPLE\nSet-It 1\n#>\nparam($A)\n}\n"
        )
        self.assertEqual(flagged("a.ps1", text, one), [])
        longer = text.replace(".EXAMPLE", ".NOTES")
        self.assertEqual(flagged("a.ps1", longer, one), [2])

    def test_a_go_doc_has_no_such_parts(self):
        text = "package a\n\n" + "// @param b c\n" * 6 + "func A() {}\n"
        self.assertEqual(flagged("a.go", text), [3])

    def test_the_message_counts_both(self):
        text = "/// a\n" * 6 + '/// <param name="b">c</param>\npublic class A { }\n'
        self.assertIn(
            "6 lines of text besides 1 on parameters, results, errors or examples, over "
            "doc_max_lines 5: shorten it",
            rows("A.cs", text)[0][1],
        )


if __name__ == "__main__":
    unittest.main()
