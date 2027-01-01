import unittest

from test_comment_lint import flagged, lint

ZSH_TEMPLATE = "{{ if .wsl }}\nautoload -Uz compinit # a note\n{{ end }}\n"
LONG = "{{- /* Renders the map as JSON.\n   One entry per host. */ -}}\n"


def comment_text(path: str, text: str) -> list[str]:
    census = lint._CENSUS
    return [
        value
        for tok, value in census.tokens(text, census.lexer_for(path, text))
        if census.is_comment_token(tok)
    ]


class ConfigurationTypes(unittest.TestCase):
    def test_a_comment_in_each_type_fails(self) -> None:
        cases = {
            "a.globalconfig": ("is_global = true\n# a note\n; b note\n", [2, 3]),
            "a.jq": ("def f: .;\n# a note\nf # b note\n", [2, 3]),
            "a.service": ("[Unit]\n# a note\nDescription=x # not\n", [2]),
            "a.timer": ("[Timer]\n; a note\nOnCalendar=daily\n", [2]),
            "a.winget": ("properties:\n  # a note\n  a: 'x # not'\n", [2]),
            "a.winget.fragments": ("# a note\n    - resource: x\n", [1]),
            "a.hujson": ('{\n  // a note\n  "a": "// not", /* b */\n}\n', [2, 3]),
            "a.user-data": ("#cloud-config\n# a note\nusers: []\n", [2]),
            "a.zsh": ("autoload -Uz compinit # a note\n", [1]),
            "a.zsh.tmpl": (ZSH_TEMPLATE, [2]),
            "dot_zshrc.tmpl": (ZSH_TEMPLATE, [2]),
            "dot_zshenv.tmpl": (ZSH_TEMPLATE, [2]),
            "dot_zprofile.tmpl": (ZSH_TEMPLATE, [2]),
        }
        for path, (text, want) in cases.items():
            with self.subTest(path=path):
                self.assertEqual(flagged(path, text), want)

    def test_a_file_without_a_failing_comment_passes(self) -> None:
        linked = "# https://example.com/limits\n"
        cases = {
            "a.globalconfig": linked + "is_global = true\n",
            "a.jq": linked + 'def f: "# \\("# \\(.a)") #";\n',
            "a.service": linked + "[Service]\nExecStart=/bin/echo # not\n",
            "a.timer": linked + "[Timer]\nOnCalendar=daily\n",
            "a.winget": "# yaml-language-server: $schema=https://aka.ms/x\na: '# not'\n",
            "a.winget.fragments": linked + "    - resource: x\n",
            "a.hujson": '// https://example.com/acl\n{ "a": "/* not */" }\n',
            "a.user-data": "#cloud-config\n" + linked + "users: []\n",
            "a.zsh": linked + "x=${#path} y=${name#*/}\n",
            "a.zsh.tmpl": linked + "x={{ .x }}#suffix\n",
        }
        for path, text in cases.items():
            with self.subTest(path=path):
                self.assertEqual(flagged(path, text), [])

    def test_a_zsh_glob_flag_is_no_comment(self) -> None:
        cases = {
            "[[ $x == (#i)linux* ]] && y=1\n": [],
            "print *(#qN) **/*(#q.om[1,3])\n": [],
            "[[ $x == ((#s)|/)a(#c2,3)b(#a1)((#e)|/) ]]\n": [],
            "case $x in\n  (#i)linux) y=1 ;; # a note\nesac\n": [2],
            "x=(# a note\n1)\n(# a note\nprint a)\n": [1, 3],
            "print a (#i because it retries)\n": [1],
        }
        for text, want in cases.items():
            for path, first in (
                ("a.zsh", ""),
                ("dot_zshrc.tmpl", ""),
                ("a", "#!/usr/bin/env zsh\n"),
            ):
                with self.subTest(path=path, text=text):
                    lines = [n - first.count("\n") for n in flagged(path, first + text)]
                    self.assertEqual(lines, want)

    def test_bash_has_no_glob_flag(self) -> None:
        self.assertEqual(flagged("a.sh", "x=(#i)\n1)\n"), [1])

    def test_each_type_is_in_the_list_the_hook_selects_by(self) -> None:
        types = "globalconfig jq service timer winget fragments hujson user-data zsh"
        shells = "zshrc zshenv zprofile"
        want = {f".{name}" for name in f"{types} {shells}".split()}
        self.assertLessEqual(want, lint._CENSUS.code_extensions())


class JqReader(unittest.TestCase):
    def test_a_comment_inside_an_interpolation_is_found(self) -> None:
        text = '"a # \\(.b # c\n) # d" # e\n'
        self.assertEqual(comment_text("a.jq", text), ["# c", "# e"])

    def test_an_odd_backslash_run_continues_a_comment(self) -> None:
        self.assertEqual(comment_text("a.jq", "# a \\\nb\n.\n"), ["# a \\\nb"])
        self.assertEqual(comment_text("a.jq", "# a \\\\\n.\n"), ["# a \\\\"])

    def test_an_escaped_quote_or_nested_parenthesis_keeps_the_string_open(self) -> None:
        text = '"\\" # \\((1 | (2))) #" # a\n'
        self.assertEqual(comment_text("a.jq", text), ["# a"])


class CloudConfigHeader(unittest.TestCase):
    def test_the_header_is_syntax_on_the_first_line_only(self) -> None:
        cases = (
            ("#cloud-config\na: 1\n", []),
            ("#cloud-config\r\na: 1\r\n", []),
            ("a: 1\n#cloud-config\n", [2]),
            ("#cloud-config is set below\na: 1\n", [1]),
        )
        for text, want in cases:
            with self.subTest(text=text):
                self.assertEqual(flagged("a.user-data", text), want)

    def test_the_header_is_a_comment_in_any_other_yaml_file(self) -> None:
        self.assertEqual(flagged("a.yaml", "#cloud-config\na: 1\n"), [1])

    def test_the_header_is_not_counted_as_a_comment(self) -> None:
        self.assertEqual(comment_text("a.user-data", "#cloud-config\n# a\n"), ["# a"])


class TemplateComments(unittest.TestCase):
    def test_a_comment_over_several_lines_fails_whatever_the_template_renders(
        self,
    ) -> None:
        paths = "a.sh a.ps1 dot_x.toml NOTES.md a.json dot_gitconfig modify_a.json"
        for path in paths.split():
            with self.subTest(path=path):
                self.assertEqual(flagged(f"{path}.tmpl", "x\n" + LONG + "y\n"), [2, 3])

    def test_a_comment_on_one_line_passes(self) -> None:
        self.assertEqual(flagged("a.sh.tmpl", "{{- /* the host */ -}}\nx=1\n"), [])
        self.assertIsNone(lint.findings("a.md.tmpl", "{{/* x */}}\n", [], "necessary"))

    def test_a_linked_comment_within_the_limit_passes(self) -> None:
        for text in (
            "{{- /* Follows\n  https://example.com/x */ -}}\nx=1\n",
            "{{- /*\n  Follows\n  https://example.com/x\n*/ -}}\nx=1\n",
        ):
            with self.subTest(text=text):
                self.assertEqual(flagged("a.sh.tmpl", text), [])

    def test_a_comment_in_a_here_document_or_shaped_as_a_doc_comment_fails(
        self,
    ) -> None:
        self.assertEqual(flagged("a.sh.tmpl", f"cat <<E\n{LONG}E\n"), [2, 3])
        doc = LONG.replace("/*", "/**")
        self.assertEqual(flagged("a.sh.tmpl", doc), [1, 2])

    def test_actions_and_strings_are_no_comments(self) -> None:
        for text in (
            "{{ if\n  .a }}\nx=1\n{{ end }}\n",
            '{{ "/* not\n  a comment */" }}\nx=1\n',
            "x='/* not\n a comment */'\n",
        ):
            with self.subTest(text=text):
                self.assertEqual(flagged("a.sh.tmpl", text), [])

    def test_the_code_around_a_comment_is_still_read(self) -> None:
        text = f"x='a\n{LONG}# not'\ny=1 # a note\n"
        self.assertEqual(flagged("a.sh.tmpl", text), [2, 3, 5])

    def test_tokens_cover_the_text_with_each_comment_whole(self) -> None:
        comment = "/* a\r\n b }} c */"
        text = f"\ufeffx=1\r\n{{{{- {comment} -}}}} y=2 # z\r\n{{{{/* q\n*/}}}}"
        census = lint._CENSUS
        got = census.tokens(text, census.lexer_for("a.sh.tmpl", text))
        self.assertEqual(
            "".join(value for _, value in got),
            "x=1\n    /* a\n b }} c */     y=2 # z\n  /* q\n*/  ",
        )
        self.assertEqual(
            comment_text("a.sh.tmpl", text), ["/* a\n b }} c */", "# z", "/* q\n*/"]
        )

    def test_the_opening_comment_passes_where_the_policy_keeps_it(self) -> None:
        text = LONG + "x=1\n" + LONG
        self.assertEqual(flagged("a.sh.tmpl", text, keep_opening=True), [4, 5])


if __name__ == "__main__":
    unittest.main()
