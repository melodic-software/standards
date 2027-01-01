import unittest

from test_comment_lint import flagged

OPENINGS = ("Why:", "Invariant:", "Safety:", "Constraint:")
COMMENTS = (
    ("a.py", "# {}\nx = 1\n"),
    ("a.sh", "x=1 # {}\n"),
    (".github/workflows/a.yml", "# {}\nname: a\n"),
    ("a.ts", "// {}\nconst x = 1;\n"),
    ("a.go", "package a\n\n// {}\nvar x = 1\n"),
    ("a.css", "/* {} */\n"),
    ("a.sql", "-- {}\nSELECT 1;\n"),
    ("a.html", "<!-- {} -->\n<p>a</p>\n"),
)
CASES = [
    (path, comment, spelling)
    for path, comment in COMMENTS
    for opening in OPENINGS
    for spelling in (opening, opening.lower())
]


class OpeningOfALocalReason(unittest.TestCase):
    def test_it_fails_without_a_source(self) -> None:
        for path, comment, opening in CASES:
            text = comment.format(f"{opening} callers hold the lock.")
            line = text[: text.index(opening)].count("\n") + 1
            for posture in ("necessary", "none"):
                with self.subTest(text=text, posture=posture):
                    self.assertEqual(flagged(path, text, posture), [line])

    def test_it_passes_with_a_source_as_any_other_comment(self) -> None:
        for source in ("https://example.com/limits", "RFC 9110 section 9.2.2"):
            for path, comment, opening in CASES:
                text = comment.format(f"{opening} idle sockets close, {source}")
                with self.subTest(text=text):
                    self.assertEqual(flagged(path, text), [])

    def test_a_source_in_another_paragraph_does_not_excuse_it(self) -> None:
        text = "# Why: a\n#\n# Idle: https://example.com/limits\nx = 1\n"
        self.assertEqual(flagged("a.py", text), [1])

    def test_a_source_does_not_lift_the_line_limit(self) -> None:
        text = "# Why: a\n# b\n# https://example.com/limits\nx = 1\n"
        self.assertEqual(flagged("a.py", text), [1, 2, 3])

    def test_it_does_not_excuse_a_todo(self) -> None:
        self.assertEqual(flagged("a.py", "# Why: TODO fix later\nx = 1\n"), [1])


if __name__ == "__main__":
    unittest.main()
