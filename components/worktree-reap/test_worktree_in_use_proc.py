import errno
import importlib.util
import json
import os
import shutil
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path
from unittest import mock

LIB = Path(__file__).resolve().parent / "lib" / "worktree_in_use.py"
spec = importlib.util.spec_from_file_location("worktree_in_use", LIB)
if spec is None or spec.loader is None:
    raise ImportError(f"cannot load {LIB}")
in_use = importlib.util.module_from_spec(spec)
spec.loader.exec_module(in_use)
scan = in_use._PROC_MOD

UNREADABLE = PermissionError(errno.EACCES, "Permission denied")
GONE = OSError(errno.ESRCH, "No such process")


class ExitDuringScan(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.paths: set[str] = set()

    def process(
        self, pid: str, state: str, *, flags: int = 0, threads: int = 1
    ) -> Path:
        entry = self.root / pid
        (entry / "fd").mkdir(parents=True)
        (entry / "stat").write_text(
            f"{pid} (sh) {state} 1 1 1 0 -1 {flags} {'0 ' * 8}20 0 {threads} 0 \n",
            encoding="utf-8",
        )
        return entry

    def context(
        self, proc_root: str
    ) -> tuple[str, int, bool, Callable[[set[str], str], None]]:
        return (proc_root, os.getuid(), False, lambda found, path: found.add(path))

    def scan_process(self, entry: Path, proc_root: str) -> tuple[bool, str | None]:
        return scan._scan_one_proc(entry, self.context(proc_root), self.paths, [])

    def scan_fds(self, entry: Path, proc_root: str) -> str | None:
        return scan._scan_proc_fds(entry, self.context(proc_root), True, self.paths)

    def test_a_missing_cwd_is_an_exit_only_under_proc(self) -> None:
        entry = self.process("42424", "S")
        self.assertEqual(self.scan_process(entry, "/proc"), (False, None))
        self.assertIn(
            "unreadable cwd", self.scan_process(entry, str(self.root))[1] or ""
        )

    def test_a_zombie_with_unreadable_open_files_is_skipped_only_under_proc(
        self,
    ) -> None:
        entry = self.process("42425", "Z")
        with mock.patch.object(Path, "iterdir", side_effect=UNREADABLE):
            self.assertIsNone(self.scan_fds(entry, "/proc"))
            self.assertIsNotNone(self.scan_fds(entry, str(self.root)))

    def test_an_exiting_process_with_unreadable_files_is_skipped(self) -> None:
        entry = self.process("42426", "R", flags=scan.PF_EXITING)
        with mock.patch.object(Path, "iterdir", side_effect=UNREADABLE):
            self.assertIsNone(self.scan_fds(entry, "/proc"))
        with mock.patch.object(Path, "readlink", side_effect=UNREADABLE):
            self.assertEqual(self.scan_process(entry, "/proc"), (False, None))

    def test_an_exiting_main_thread_with_a_live_thread_fails_the_scan(self) -> None:
        entry = self.process("42426", "R", flags=scan.PF_EXITING, threads=2)
        with mock.patch.object(Path, "iterdir", side_effect=UNREADABLE):
            self.assertIn("unreadable fd dir", self.scan_fds(entry, "/proc") or "")

    def test_a_process_that_exits_while_its_access_is_judged_is_skipped(self) -> None:
        entry = self.process("42426", "R")
        stat = Path.stat

        def exit_at_environ(path: Path, **options: bool) -> os.stat_result:
            if path.name == "environ" and entry.exists():
                shutil.rmtree(entry)
            return stat(path, **options)

        with (
            mock.patch.object(Path, "iterdir", side_effect=UNREADABLE),
            mock.patch.object(Path, "stat", exit_at_environ),
        ):
            self.assertIsNone(self.scan_fds(entry, "/proc"))
        self.assertFalse(entry.exists())

    def test_a_live_process_with_unreadable_open_files_fails_the_scan(self) -> None:
        entry = self.process("42426", "S")
        with mock.patch.object(Path, "iterdir", side_effect=UNREADABLE):
            self.assertIn("unreadable fd dir", self.scan_fds(entry, "/proc") or "")

    def test_a_live_process_with_unreadable_maps_fails_the_scan(self) -> None:
        entry = self.process("42426", "S")
        with mock.patch.object(Path, "open", side_effect=UNREADABLE):
            error = scan._scan_proc_maps(entry, self.context("/proc"), True, self.paths)
        self.assertIn("unreadable maps for pid", error or "")

    def test_a_process_that_exits_before_its_maps_are_read_is_skipped(self) -> None:
        entry = self.process("42426", "S")
        with mock.patch.object(Path, "open", side_effect=GONE):
            self.assertIsNone(
                scan._scan_proc_maps(entry, self.context("/proc"), True, self.paths)
            )

    def test_a_process_that_exits_at_one_open_file_is_skipped(self) -> None:
        entry = self.process("42426", "S")
        (entry / "fd" / "3").symlink_to(self.root)
        with mock.patch.object(Path, "readlink", side_effect=GONE):
            self.assertIsNone(self.scan_fds(entry, "/proc"))

    def test_a_live_process_with_an_unreadable_cwd_fails_the_scan(self) -> None:
        entry = self.process("42426", "S")
        with mock.patch.object(Path, "readlink", side_effect=UNREADABLE):
            error = self.scan_process(entry, "/proc")[1]
        self.assertIn("unreadable cwd for owned pid", error or "")

    def test_a_process_that_exits_before_its_open_files_are_listed_is_skipped(
        self,
    ) -> None:
        entry = self.process("42426", "S")
        is_dir = Path.is_dir

        def vanish_after_is_dir(path: Path) -> bool:
            found = is_dir(path)
            if found and path == entry / "fd":
                path.rmdir()
            return found

        with mock.patch.object(Path, "is_dir", vanish_after_is_dir):
            self.assertIsNone(self.scan_fds(entry, "/proc"))

    def test_a_path_in_every_form_of_argument_is_found(self) -> None:
        entry = self.process("42426", "S")
        arguments = (b"/plain", b"--root='/a b'", b"cd /inner; ls", b"x", b"")
        (entry / "cmdline").write_bytes(b"\0".join(arguments))
        scan._scan_proc_cmdline(entry, self.paths, self.context("/proc")[3])
        self.assertLessEqual({"/plain", "/a b", "/inner"}, self.paths)
        self.assertFalse(self.paths & {"", "x"})


class ClaudeSessions(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()

    def test_only_a_session_with_a_live_process_and_a_folder_counts(self) -> None:
        entries = {
            "live": {"pid": os.getpid(), "cwd": "/live"},
            "no-folder": {"pid": os.getpid(), "cwd": ""},
            "true-is-no-process": {"pid": True, "cwd": "/true"},
            "no-process": {"pid": 0, "cwd": "/zero"},
            "list": ["cwd"],
        }
        for name, entry in entries.items():
            (self.root / f"{name}.json").write_text(json.dumps(entry), encoding="utf-8")
        (self.root / "broken.json").write_text("{", encoding="utf-8")
        found: set[str] = set()
        self.assertIsNone(in_use._scan_claude_sessions(self.root, "/proc", found))
        self.assertEqual(found, {"/live"})

    def test_the_transcripts_of_the_caller_and_old_ones_do_not_count(self) -> None:
        for name in ("me", "me/subagents/agent", "other", "old"):
            transcript = self.root / f"{name}.jsonl"
            transcript.parent.mkdir(parents=True, exist_ok=True)
            transcript.write_text(json.dumps({"cwd": f"/{name}"}), encoding="utf-8")
        os.utime(self.root / "old.jsonl", (1, 1))
        found: set[str] = set()
        self.assertIsNone(in_use._scan_claude_projects(self.root, "me", 2, found))
        self.assertEqual(found, {"/other"})


if __name__ == "__main__":
    unittest.main()
