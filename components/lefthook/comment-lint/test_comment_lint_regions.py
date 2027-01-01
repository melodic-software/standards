import unittest

from test_comment_lint import GitDiff, flagged, line_numbers, lint

PAIR = "# region helpers\nx=1\n# endregion\n"
START = "# region satisfies the caller\n"
END = "# endregion because the caller needs it\n"


class RegionsInAWholeFile(unittest.TestCase):
    def test_paired_markers_pass(self) -> None:
        nested = f"# region outer\n{PAIR}# endregion outer\n"
        for text in (PAIR, nested, PAIR + PAIR):
            with self.subTest(text=text):
                self.assertEqual(flagged("a.sh", text), [])

    def test_prose_that_starts_with_a_marker_word_fails(self) -> None:
        self.assertEqual(flagged("a.sh", START + "x=1\n"), [1])
        self.assertEqual(flagged("a.sh", PAIR + START + "x=1\n"), [4])
        self.assertEqual(flagged("a.sh", END + PAIR), [1])

    def test_each_marker_that_could_be_the_one_without_a_partner_fails(self) -> None:
        cases = {
            START + PAIR: [1, 2],
            f"# region helpers\nx=1\n{START}y=2\n# endregion\n": [1, 3],
            f"# region helpers\nx=1\n{END}y=2\n# endregion\n": [3, 5],
            PAIR + END: [3, 4],
        }
        for text, want in cases.items():
            with self.subTest(text=text):
                self.assertEqual(flagged("a.sh", text), want)

    def test_a_marker_in_code_or_a_string_pairs_with_no_comment(self) -> None:
        self.assertEqual(flagged("a.sh", START + "echo '# endregion'\n"), [1])

    def test_a_link_beside_an_unpaired_marker_covers_it_like_any_comment(self) -> None:
        text = START + "# https://example.com/x\nx=1\n"
        self.assertEqual(flagged("a.sh", text), [])

    def test_the_finding_on_a_marker_says_what_a_real_one_needs(self) -> None:
        [found] = lint.findings("a.sh", START + "x=1\n", [(1, 1)], "necessary")
        self.assertTrue(
            found.endswith("a real region marker passes once each one has its partner")
        )


class RegionsInAChange(GitDiff, unittest.TestCase):
    def judged(self, old: str, new: str) -> list[int]:
        path = f"{len(list(self.repo.iterdir()))}.sh"
        hunks, added = self.change(path, old, new)
        found = {}
        for orphans in (True, False):
            options = lint.LintOptions(hunks=hunks, orphans=orphans)
            got = lint.findings(path, new, added, "necessary", options)
            found[orphans] = line_numbers(got)
        self.assertEqual(found[True], found[False])
        return found[True]

    def test_prose_inside_a_region_fails_and_the_region_passes(self) -> None:
        head, tail = "# region helpers\nx=1\n", "# endregion\n"
        for prose in (START, END):
            with self.subTest(prose=prose):
                new = f"{head}{prose}y=2\n{tail}"
                self.assertEqual(self.judged(head + tail, new), [3])

    def test_prose_beside_a_region_fails_and_the_region_passes(self) -> None:
        self.assertEqual(self.judged(PAIR, START + PAIR), [1])
        self.assertEqual(self.judged(PAIR, PAIR + END), [4])

    def test_a_new_region_passes_inside_around_and_beside_an_old_one(self) -> None:
        head, tail = "# region helpers\nx=1\n", "# endregion\n"
        for new in (
            f"{head}# region inner\ny=2\n# endregion\n{tail}",
            f"# region outer\n{PAIR}# endregion outer\n",
            PAIR + "# region next\ny=2\n# endregion\n",
        ):
            with self.subTest(new=new):
                self.assertEqual(self.judged(PAIR, new), [])

    def test_a_renamed_or_moved_marker_passes(self) -> None:
        self.assertEqual(self.judged(PAIR, PAIR.replace("helpers", "tools")), [])
        self.assertEqual(
            self.judged(PAIR + "y=2\n", PAIR[:-12] + "y=2\n# endregion\n"), []
        )

    def test_prose_beside_a_renamed_marker_fails(self) -> None:
        new = f"# region tools\nx=1\n{START}y=2\n# endregion\n"
        self.assertEqual(self.judged(PAIR, new), [1, 3])

    def test_an_old_marker_without_a_partner_does_not_fail_a_new_region(self) -> None:
        old = "# region left open\nx=1\n"
        self.assertEqual(self.judged(old, old + PAIR), [])
        self.assertEqual(self.judged(old, old + "# endregion\n"), [])

    def test_deleting_an_end_marker_fails_the_start_that_stays(self) -> None:
        new = PAIR.replace("# endregion\n", "")
        self.assertEqual(self.rewritten("a.sh", PAIR, new), [1])


if __name__ == "__main__":
    unittest.main()
