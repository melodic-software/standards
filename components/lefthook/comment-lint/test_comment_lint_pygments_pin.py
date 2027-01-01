import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import pygments
from test_comment_lint import lint, run_main


class PygmentsPin(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.pins = self.root / "requirements.txt"
        (self.root / "a.sh").write_text("# a note\n", encoding="utf-8")
        (self.root / "ranges").write_text("a.sh\t1\t1\n", encoding="utf-8")

    def run_lint(self) -> str:
        ranges = self.root / "ranges"
        argv = ["--posture=necessary", f"--root={self.root}", f"--ranges={ranges}"]
        with mock.patch.object(lint, "PINS", self.pins):
            code, out, err = run_main(argv, b"a.sh\0")
        self.assertEqual((code, out.count("\n")), (0, 1))
        return err

    def pin(self, version: str) -> None:
        self.pins.write_text(f"pygments=={version} \\\n    --hash=sha256:0\n")

    def test_a_different_version_is_named_once_and_does_not_fail(self) -> None:
        self.pin("0.0.1")
        self.assertEqual(
            self.run_lint(),
            f"comment-lint: pygments {pygments.__version__} is installed and {self.pins} "
            "pins 0.0.1, so CI can judge a comment differently. Install the pinned version: "
            f"uv pip install --python '{sys.executable}' --break-system-packages "
            f"--require-hashes -r '{self.pins}'\n",
        )

    def test_the_pinned_version_or_no_pin_prints_nothing(self) -> None:
        self.assertEqual(self.run_lint(), "")
        self.pin(pygments.__version__)
        self.assertEqual(self.run_lint(), "")

    def test_the_pin_is_read_from_the_file_beside_the_engine(self) -> None:
        beside = Path(__file__).with_name("requirements.txt")
        self.assertEqual(lint.PINS, beside)
        self.assertRegex(beside.read_text(encoding="utf-8"), lint.PYGMENTS_PIN)


if __name__ == "__main__":
    unittest.main()
