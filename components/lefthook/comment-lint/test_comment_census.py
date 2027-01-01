import contextlib
import importlib.util
import io
import json
import os
import shutil
import tempfile
import unittest
from collections.abc import Mapping
from pathlib import Path
from unittest import mock

from comment_census_report import CensusReport, FileRecord
from test_comment_lint import GitDiff, write_files

HERE = Path(__file__).parent
_spec = importlib.util.spec_from_file_location(
    "comment_census_cli", HERE / "comment-census.py"
)
if _spec is None or _spec.loader is None:
    raise RuntimeError("cannot load comment-census.py")
census = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(census)

MOD_PY = "# a comment\nx = 1\n"
HEREDOC_SH = """#!/usr/bin/env bash
# real comment one
cat >f <<'EOF'
# NOT a comment: heredoc data
EOF
x=1  # trailing comment
y="${v#prefix}"
"""
DOCSTRING_PY = '''"""Module docstring."""

def fire():
    """Function docstring over
    a second line.
    """
    x = "ordinary double is not a comment"
    y = """assigned triple quote is not a comment"""
'''


def enter_directory(case: unittest.TestCase, directory: Path) -> None:
    case.addCleanup(os.chdir, Path.cwd())
    os.chdir(directory)


def record(report: CensusReport, name: str) -> FileRecord:
    return next(r for r in report["files"] if Path(r["path"]).name == name)


class CensusFolder(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        enter_directory(self, self.tmp)

    def write(self, files: Mapping[str, str]) -> None:
        write_files(self.tmp, files)

    def cli(self, *argv: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = census.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def report(self, *argv: str, layer: str = "pygments") -> CensusReport:
        code, out, err = self.cli(".", "--json", "--layer", layer, *argv)
        self.assertEqual(code, 0, err)
        return json.loads(out)


class CommentCounts(CensusFolder):
    def test_only_comments_and_docstrings_are_counted(self) -> None:
        self.write({"a.sh": HEREDOC_SH, "m.py": MOD_PY, "doc.py": DOCSTRING_PY})
        self.write({"a.c": "#include <stdio.h>\nint x; // a note\n"})
        report = self.report()
        for name, want in (("a.sh", 2), ("m.py", 1), ("doc.py", 4), ("a.c", 1)):
            with self.subTest(name=name):
                self.assertEqual(record(report, name)["comment_lines"], want)

    def test_comment_in_a_csharp_collection_expression_is_counted(self) -> None:
        self.write({"a.cs": "int[] A =\n[\n    // a note\n    1,\n];\n"})
        self.assertEqual(record(self.report(), "a.cs")["comment_lines"], 1)

    def test_a_file_the_shell_reader_fails_on_is_named_and_left_unlexed(self) -> None:
        self.write({"a.sh": HEREDOC_SH})
        err = io.StringIO()
        with (
            mock.patch.object(
                census._ShellComments, "tokens", side_effect=RuntimeError("boom")
            ),
            contextlib.redirect_stderr(err),
        ):
            got = census.pygments_counts(Path("a.sh"))
        self.assertFalse(got["lexed"], got)
        self.assertIn(
            "a.sh: not counted, the comment reader failed: boom", err.getvalue()
        )


class Report(CensusFolder):
    def setUp(self) -> None:
        super().setUp()
        self.write({"a.sh": HEREDOC_SH, "README.md": "# never counted\n"})
        self.write(dict.fromkeys(("m.py", "copy1.py", "copy2.py"), MOD_PY))

    def test_byte_identical_copies_collapse_in_deduped_totals_only(self) -> None:
        report = self.report()
        self.assertEqual(report["raw"]["files"], 4)
        self.assertEqual(report["deduped"]["files"], 2)
        self.assertEqual(report["deduped"]["duplicate_copies_collapsed"], 2)
        self.assertEqual(
            report["raw"]["comment_lines"], report["deduped"]["comment_lines"] + 2
        )

    def test_token_estimate_is_labeled_bytes_over_four(self) -> None:
        report = self.report()
        totals = report["deduped"]
        self.assertEqual(totals["approx_tokens"], totals["comment_bytes"] // 4)
        self.assertEqual(report["token_estimate"], "comment_bytes / 4")
        text = self.cli(".", "--layer", "pygments")[1]
        self.assertIn("tokens are an estimate", text)
        self.assertIn("bytes=pygments", text)
        self.assertEqual(text, self.cli(".", "--layer", "pygments")[1])

    def test_baseline_delta_reports_movement(self) -> None:
        self.write({"base.json": json.dumps(self.report())})
        self.write(dict.fromkeys(("m.py", "copy1.py", "copy2.py"), "x = 1\n"))
        delta = self.report("--baseline", "base.json")["delta"]
        self.assertEqual(delta["comment_lines"], -1)
        self.assertLess(delta["comment_bytes"], 0)
        text = self.cli(".", "--layer", "pygments", "--baseline", "base.json")[1]
        self.assertIn("delta vs baseline", text)

    def test_top_list_shows_one_of_each_content_and_ends_at_the_limit(self) -> None:
        for top, want in (("1", ["a.sh"]), ("9", ["a.sh", "copy1.py"])):
            with self.subTest(top=top):
                text = self.cli(".", "--layer", "pygments", "--top", top)[1]
                shown = text.partition("(deduplicated)\n")[2].splitlines()
                self.assertEqual([Path(row.split("\t")[2]).name for row in shown], want)

    def test_a_file_that_no_layer_reads_is_named_in_a_note(self) -> None:
        self.write({"x.md.tmpl": "x\n"})
        self.assertEqual(self.report()["deduped"]["unread_files"], 1)
        text = self.cli(".", "--layer", "pygments")[1]
        self.assertIn("NOTE: 1 file(s) no analyzer could read", text)

    def test_missing_path_is_a_usage_error(self) -> None:
        self.assertEqual(self.cli("no-such-path")[0], census.EXIT_USAGE)


class Layers(CensusFolder):
    def test_flag_shaped_file_name_reaches_scc_as_a_path(self) -> None:
        self.write({"-o=evil.py": MOD_PY})
        done = mock.Mock(returncode=0, stdout="[]")
        with (
            mock.patch.object(census.shutil, "which", return_value="/opt/scc"),
            mock.patch.object(census.subprocess, "run", return_value=done) as run,
        ):
            census.scc_counts([Path("-o=evil.py")])
        argv = run.call_args.args[0]
        self.assertEqual(argv[argv.index("--") + 1 :], ["./-o=evil.py"])
        self.assertNotIn("-o=evil.py", argv[: argv.index("--")])

    @unittest.skipUnless(shutil.which("scc"), "scc not on PATH")
    def test_scc_supplies_lines_and_complexity(self) -> None:
        self.write({"a.sh": HEREDOC_SH, "-o=evil.py": MOD_PY})
        report = self.report(layer="scc")
        self.assertEqual(
            report["sources"],
            {
                "comment_lines": "scc",
                "lines": "scc",
                "bytes": None,
                "complexity": "scc",
            },
        )
        self.assertIn("complexity", record(report, "a.sh"))
        self.assertIn("complexity", record(report, "-o=evil.py"))
        self.assertFalse(Path("evil.py").exists())

    @unittest.skipUnless(shutil.which("scc"), "scc not on PATH")
    def test_comment_lines_come_from_the_lexer_and_the_rest_from_scc(self) -> None:
        glob = 'const a = "node --test tests/*.test.mjs";\nconst b = 1;\n'
        self.write({"a.sh": HEREDOC_SH, "a.mjs": glob, "m.py": MOD_PY})
        report = self.report(layer="auto")
        for name, want in (("a.sh", 2), ("a.mjs", 0), ("m.py", 1)):
            with self.subTest(name=name):
                found = record(report, name)
                self.assertEqual(found["comment_lines"], want)
                self.assertIn("code_lines", found)
        text = self.cli(".")[1]
        self.assertIn(
            "layers: comment_lines=pygments lines=scc bytes=pygments complexity=scc\n",
            text,
        )

    @unittest.skipUnless(shutil.which("scc"), "scc not on PATH")
    def test_each_layer_that_read_some_of_the_files_is_named(self) -> None:
        self.write({"m.py": MOD_PY, "a.winget": "# a\na: 1\n", "x.md.tmpl": "x\n"})
        sources = self.report(layer="auto")["sources"]
        self.assertEqual(sources["lines"], "scc+pygments")

    @unittest.skipUnless(shutil.which("scc"), "scc not on PATH")
    def test_a_path_with_a_parent_step_keeps_its_scc_counts(self) -> None:
        self.write({"sub/m.py": MOD_PY})
        self.assertIsNotNone(census.scc_counts([Path("sub/../sub/m.py")]))
        records, _ = census.census([Path("sub/../sub/m.py")], "auto")
        self.assertIn("complexity", records[0])

    def test_no_layer_exits_with_the_install_hint(self) -> None:
        for files in ({"m.py": MOD_PY}, {"README.md": "no code\n"}):
            with (
                self.subTest(files=files),
                mock.patch.object(census.shutil, "which", return_value=None),
                mock.patch.object(census, "pygments_available", return_value=False),
            ):
                code, _, err = self.cli(".", "--json")
                self.assertEqual(code, census.EXIT_NO_LAYER)
                self.assertIn("UNAVAILABLE", err)
                self.assertIn("pygments", err)

    def test_empty_scope_with_a_layer_installed_is_a_clean_report(self) -> None:
        self.write({"README.md": "no code\n"})
        with (
            mock.patch.object(census.shutil, "which", return_value="/opt/scc"),
            mock.patch.object(census, "pygments_available", return_value=False),
        ):
            self.assertEqual(self.cli(".", "--json")[0], 0)

    def test_missing_extension_list_exits_naming_its_path(self) -> None:
        missing = self.tmp / "code-extensions.txt"
        with mock.patch.object(census, "CODE_EXT_FILE", missing):
            code, out, err = self.cli(".")
        self.assertEqual((code, out), (census.EXIT_NO_EXTENSION_LIST, ""))
        self.assertIn(str(missing), err)


class FileSelection(CensusFolder):
    def selected(self) -> list[str]:
        return sorted(p.name for p in census.tracked_files([self.tmp]))

    def test_one_file_per_listed_extension_is_selected(self) -> None:
        names = {f"f{ext}" for ext in census.code_extensions()}
        self.write(dict.fromkeys(names | {"notes.txt"}, "x\n"))
        self.assertEqual(self.selected(), sorted(names))

    def test_dotfile_upper_case_and_shebang_scripts_are_selected(self) -> None:
        self.write(
            {
                ".editorconfig": "root = true\n",
                "NOTES": "x\n",
                "UPPER.CSS": "a { }\n",
                "bashrc": "# shellcheck shell=bash\n",
                "dsh": "#!/bin/dash\n",
                "gen": "#!/usr/bin/python3\n",
                "kshrc": "# shellcheck shell=ksh\n",
                "old": "#!/usr/bin/perl\n",
                "run": "#!/usr/bin/env -S node --no-warnings\n",
                "tool": "#!/usr/bin/env bash\n",
                "tool.bak": "#!/bin/sh\n",
            }
        )
        self.assertEqual(
            self.selected(),
            [".editorconfig", "UPPER.CSS", "bashrc", "dsh", "gen", "run", "tool"],
        )


class TrackedSubdirectory(GitDiff, unittest.TestCase):
    def test_git_is_run_by_the_path_it_was_found_at(self) -> None:
        self.commit({"m.py": MOD_PY})
        with mock.patch.object(
            census.subprocess, "run", wraps=census.subprocess.run
        ) as run:
            self.assertEqual(census.tracked_files([self.repo]), [self.repo / "m.py"])
        self.assertEqual(run.call_args.args[0][0], shutil.which("git"))

    def test_without_git_every_file_in_the_folder_is_listed(self) -> None:
        self.commit({"m.py": MOD_PY})
        (self.repo / "untracked.py").write_text(MOD_PY, encoding="utf-8")
        with mock.patch.object(census.shutil, "which", return_value=None):
            found = census.tracked_files([self.repo])
        self.assertEqual([p.name for p in found], ["m.py", "untracked.py"])

    def test_only_the_named_folder_is_listed(self) -> None:
        enter_directory(self, self.repo)
        Path("sub").mkdir()
        self.commit({"sub/m.py": MOD_PY, "top.py": MOD_PY})
        (self.repo / "sub/untracked.py").write_text(MOD_PY, encoding="utf-8")
        self.assertEqual(census.tracked_files([Path("sub")]), [Path("sub/m.py")])


class Templates(unittest.TestCase):
    def test_target_drops_the_suffix_and_maps_chezmoi_prefixes(self) -> None:
        cases = {
            "a.yaml.tmpl": "a.yaml",
            "create_dot_foo.tmpl": ".foo",
            "dot_run_me.tmpl": ".run_me",
            "dot_zshrc.tmpl": ".zshrc",
            "encrypted_private_dot_k.tmpl": ".k",
            "executable_literal_dot_y.tmpl": "dot_y",
            "literal_run_x.tmpl": "run_x",
            "modify_private_dot_bashrc.tmpl": ".bashrc",
            "private_executable_dot_x.sh.tmpl": ".x.sh",
            "readonly_empty_dot_y.tmpl": ".y",
            "run_once_before_install.sh.tmpl": "install.sh",
            "run_onchange_after_z.tmpl": "z",
        }
        for source, target in cases.items():
            with self.subTest(source=source):
                self.assertEqual(census.template_target(source), target)

    def test_blanked_actions_keep_every_other_character_in_place(self) -> None:
        text = (
            'a {{ "}}" }} b\n{{- if\n .x -}}\nc {{/* }} */}} d {{ `}}` }}e\nf {{ open'
        )
        got = census.blank_actions(text)
        self.assertEqual(len(got), len(text))
        self.assertEqual(
            [line.split() for line in got.split("\n")],
            [["a", "b"], [], [], ["c", "d", "_e"], ["f"]],
        )

    def test_msbuild_files_are_read_as_xml(self) -> None:
        for name in ("a.csproj", "Directory.Packages.props", "Directory.Build.targets"):
            with self.subTest(name=name):
                self.assertEqual(census.lexer_for(name, "<Project />\n").name, "XML")


if __name__ == "__main__":
    unittest.main()
