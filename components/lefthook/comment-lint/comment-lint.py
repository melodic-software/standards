#!/usr/bin/env python3
from __future__ import annotations

import argparse
import importlib
import importlib.util
import re
import shutil
import subprocess
import sys
from collections import Counter
from pathlib import Path
from typing import Any, NamedTuple

USAGE = """\
Judge the comments a change adds against a comment posture.

Reads NUL-separated repository paths on stdin. Each path's text is <root>/<path>, and
<ranges> holds the added lines as <path>TAB<first>TAB<last> rows. A comment token of
the pygments lexer for the path's name or shebang (comment-census.py's lexer_for; for a
shell script, a comment by POSIX and Bash token rules, comment-census.py's tokens), on an
added line, passes when it is one of the
allowed shapes or an extended regular expression in <allow> (one per line, matched with
grep -E) matches its text; every other one prints
  <path>:<line>: comment outside the <posture> posture: ...
on stdout. A path with no lexer is skipped with one notice on stderr. In a .tmpl file a
{{/* */}} comment over more than one line is judged too. A region or endregion comment is an
allowed shape only as one of a nested pair. When the installed pygments is not the version
requirements.txt beside this script pins, one notice on stderr names both. Under necessary, a URL
or RFC passes its own paragraph (comment lines with a word character, bounded by any other
line and by a line that passes by its own shape, such as a directive) when that paragraph is at
most <class-c-max-lines> lines (default 2), and a blank comment line (only comment markers)
of the same comment passes with it. A one-line ADR pointer (ADR-0042, or a path into <adr-dir>) passes only when the record exists
under <adr-dir> (default docs/adr; one outside <records> falls back to it) of <records>, the
repository as the change holds it; with no <records> it fails.

A doc comment passes by its own rule (doc_comments.py): one that a program prints or a type
checker reads always passes; any other passes when <doc-scope> covers it (all, the default;
public: code outside the repository can reach what it documents; none) and it has at most
<doc-max-lines> lines of text (default: no limit). One that fails prints one finding.

With <diff> (git diff -U0 output with a/ and b/ prefixes), a comment on an added code line is
not judged when the base line it replaces carried the same comment text on a code line: paired in
order in a hunk that adds as many lines as it removes, else with the one removed code line of the
hunk holding that comment, when no other added code line of the hunk holds it too. A full-line
comment on an added line that fails is not reported when it rewrites, without adding comment
lines, a base comment that fails too. In a hunk that adds as many lines as it removes, the base
comment line at the same place fails, and the run (consecutive comment lines with no code) has no
more lines than the base run there. In any other hunk, the removed lines touch one base run and
the added lines one run, and the added lines hold no more lines, and no more failing lines, of
their run than the removed lines hold of the base run. A path that appears in
more than one diff, or whose hunks do not fit its text, pairs no line.

With <diff> and <orphans>, a comment line the change left in place is judged too, and reported
when it passed in the base and fails now, such as one whose link or directive was removed.

With <keep-opening> (NUL-separated paths), each of those paths' opening comment block is not
judged: the comment lines with no code after an optional shebang (comment-census.py's
shebang_lines: line 1, or each line a template branch can render first) and any blank
or set - lines, up to the first other line.

A path the comment reader fails on is named on stderr and not judged; the others still are.

Exit: 0 judged; 2 usage; 3 pygments is not importable; 4 grep -E rejected an allow pattern;
5 every other path judged, findings printed, but at least one path not judged.
"""

MESSAGES = {
    "necessary": (
        "comment outside the necessary posture: delete it, move the reason into the code or the "
        "commit message, or state the outside constraint with its link in at most {max_lines} "
        "comment lines; /code-tidying:remove-comments fixes it"
    ),
    "none": (
        "comment outside the none posture: delete it, or move the reason into the code or the "
        "commit message; /code-tidying:remove-comments fixes it"
    ),
}

REGION_FIX = "; a real region marker passes once each one has its partner"

SUPPRESSION_SHAPES = r"""
    \bnoqa\b | \btype:\s*ignore\b | \bpylint:\s*(?:disable|skip-file)
    | \bpyright:\s*(?:ignore\b | .*=\s*(?:false|none|information)\b)
    | \bmypy:\s*(?:(?:allow|disable|ignore|no)\b | .*=\s*(?:False|false)\b)
    | \bpragma:\s*no\s*(?:cover|branch) | \bfmt:\s*(?:off|skip)\b | \bisort:\s*(?:off|skip)
    | \bnosec\b | \bnosemgrep\b | \bgitleaks:allow\b
    | \bportability-ok: | \bshellcheck\s+(?:[\w-]+=\S+\s+)*(?:disable=|extended-analysis=false\b)
    | \beslint-disable(?:-next-line|-line)?\b(?=[\s:*]|$)
    | /\*\s*eslint\s[^*{]*:\s*\[?\s*["']?(?:off|0)\b
    | \bclang-format\s+off\b | \bcppcheck-suppress\b | \bluacheck:\s*(?:ignore|no|only|std|(?:new\s+)?(?:read\s+)?globals)\b
    | ^\s*--\#?\s*selene:\s*allow\( | \bstylua:\s*ignore | ---@diagnostic\s+disable
    | \bpragma:\s*allowlist\s+secret\b | \bpyre-(?:ignore|fixme)\b
    | @ts-(?:ignore|expect-error|nocheck)\b | \bprettier-ignore\b | \bbiome-ignore\b
    | \b(?:istanbul|c8|v8)\s+ignore\b | \bdeno-lint-ignore | \bNOLINT | //\s*nolint\b | \bnolint:
    | \brubocop:(?:disable|todo)\b | \bStryker\s+disable\b | \bNOSONAR\b
    | \bstylelint-disable(?:-next-line|-line)?\b | \bmarkdownlint-disable
    | \bspellchecker:\s*(?:off|disable|ignore-next-line) | \bc[sS]pell:\s*(?:disable|ignore)
    | \btypos:\s*(?:off|ignore) | \bcodespell:\s*ignore | \bzizmor:\s*ignore
    | \bactionlint[:-]ignore(?:-next-line)?(?=\s|$)
    | \bhadolint\s+ignore= | \byamllint\s+disable | \bcheckov:skip= | \btfsec:ignore
    | \btrivy:ignore | \bReSharper\s+disable\b | \bnoinspection\b
    | \b@formatter:off\b | \blgtm\b | \bcoverage:\s*ignore
"""
OTHER_DIRECTIVE_SHAPES = r"""
    \bpyright:\s*\w+\s*(?:[=,]|$) | \bpylint:\s*enable | \bmypy:\s*[\w-]+\s*(?:[=,]|$)
    | \bfmt:\s*on\b | \bisort:\s*[\w-]+\s*(?::|$)
    | \bruff:\s*isort | ^\s*\#\s*portability-scope:
    | \bshellcheck\s+(?:enable|shell|source(?:-path)?|external-sources|extended-analysis)=
    | \beslint-enable(?:-next-line|-line)?\b(?=[\s:*]|$) | /\*\s*eslint(?:-env)?\s | /\*\s*globals?\s[^*]*\*/
    | \bclang-format\s+on\b | \bluacheck:\s*(?:push|pop|enable|not|max|allow|compat|module|unused|redefined|global|self)\b
    | ^\s*--\#?\s*selene:\s*(?:deny|warn)\( | ---@diagnostic\b
    | ^\s*\#\s*typed:\s*\w | ^\s*\#:schema\s | @ts-check\b
    | \brubocop:enable\b | \bStryker\s+restore\b
    | \bstylelint-enable(?:-next-line|-line)?\b | [#@]\s*source(?:Mapping)?URL=
    | \bmarkdownlint-(?:enable|capture|restore) | \bspellchecker:\s*on
    | \bc[sS]pell:\s*(?:enable|words?\b|language\b|locale\b|dictionary\b|dictionaries\b|includeRegExp|flagWords|(?:no)?[cC]aseSensitive)
    | \btypos:\s*on | \byamllint\s+enable
    | \bdotnet_diagnostic | \bReSharper\s+restore\b | \b@formatter:on\b
    | ^\s*//go:\w | ^\s*//\s*\+build\b | ^\s*//line\s | ^\s*///\s*<reference\b
    | <editor-fold\b | </editor-fold> | \{\{\{\d*\s*$ | \}\}\}\d*\s*$
    | (?:^|\s)(?:vim?|ex):\s*(?:set?\s|[a-z]+=) | -\*-.*-\*- | \bLocal\s+Variables:
    | \byaml-language-server:\s*\$schema= | \bfrozen_string_literal:\s*(?:true|false) | ^\s*\#\s*syntax=
"""
SUPPRESSION = re.compile(SUPPRESSION_SHAPES, re.VERBOSE)
DIRECTIVE = re.compile(f"{SUPPRESSION_SHAPES} | {OTHER_DIRECTIVE_SHAPES}", re.VERBOSE)
COOKIE = re.compile(r"^[ \t\f]*#.*?coding[:=][ \t]*[-\w.]+")
LICENSE = re.compile(
    r"\bcopyright\b|\bSPDX-License-Identifier\b|\blicen[sc]ed\s+under\b|\ball\s+rights\s+reserved\b|©"
    r"|@license\b|\(c\)\s*\d{4}|\bpermission\s+is\s+hereby\s+granted\b"
    r"|\b(?:GNU\s+(?:Lesser\s+|Affero\s+)?General\s+Public|Apache|MIT|BSD|Mozilla\s+Public)\s+License\b",
    re.IGNORECASE,
)
TRACKED = re.compile(r"\bTODO\((?:[\w.-]+/[\w.-]+)?#\d+\)")
PINNED_SHA = re.compile(
    r"^\s*(?:-\s+)?(?:uses:\s*[\"']?[^\s\"'#]+@|ref:\s*[\"']?)[0-9a-fA-F]{40}[\"']?\s*$"
)
WORKFLOW_PATH = re.compile(r"^\.github/workflows/[^/]+\.ya?ml$")
PERMISSIONS_KEY = re.compile(r"^(\s*)permissions:\s*(?:#.*)?$")
PERMISSION = re.compile(r"^(\s*)([a-z][a-z-]*):\s*(read|write|none)\s*(?:#.*)?$")
IGNORE = "remove-comments-ignore"
DISSOLVE = "dissolve-comments-ignore"
LINK = re.compile(r"https?://\S|\bRFC[\s-]?\d+", re.IGNORECASE)
PROSE = re.compile(r"\w")
BLANK = re.compile(r"^\s*(?:#+|//+|/\*+|\*|--|;+|%+|<!--)?\s*(?:\*/|-->)?\s*$")
CLASS_C_MAX_LINES = 2
PINS = Path(__file__).resolve().with_name("requirements.txt")
PYGMENTS_PIN = re.compile(r"^pygments==([^\s;\\]+)", re.IGNORECASE | re.MULTILINE)
ADR_DIR = "docs/adr"
ADR_POINTER = re.compile(
    r"^[#/*;!%\s-]*(?:see\s+)?(?:adr[\s-]?(\d+)|([\w.-]*/[\w./-]+))[\s*/]*$",
    re.IGNORECASE,
)
LEADING_NUMBER = re.compile(r"\d+")
EXIT_HEADING = re.compile(
    r"^#+\s*(?:exit(?:\s+codes)?|exits)\s*:?(?:\s+(\d).*)?$", re.IGNORECASE
)
EXIT_ENTRY = re.compile(r"^#+\s+\d+\b[^\w\n]*\w")
HASH_INDENT = re.compile(r"^#+(\s*)")
SET_LINE = re.compile(r"^\s*set\s+-")
PS_REQUIRES = re.compile(r"^\s*#Requires\s+-", re.IGNORECASE)
PS_SIGNATURE = re.compile(r"^\s*# SIG # ")
CODE_WAIVER = re.compile(
    r"@SuppressWarnings\b|@Suppress\(|\bSuppressMessage(?:Attribute)?\b|#\s*pragma\s+warning\b"
    r"|\[Diagnostics\.CodeAnalysis\.|\bExcludeFromCodeCoverage\b"
)
WARNING_RESTORE = re.compile(r"#\s*pragma\s+warning\s+restore\b")


class PatternError(ValueError):
    pass


def _census():
    here = Path(__file__).resolve().parent
    for candidate in (
        here / "comment-census.py",
        here.parent / "scripts" / "comment-census.py",
    ):
        if candidate.is_file():
            spec = importlib.util.spec_from_file_location("comment_census", candidate)
            if spec is None or spec.loader is None:
                raise RuntimeError(f"cannot load {candidate}")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise FileNotFoundError(
        "comment-census.py is neither beside comment-lint.py nor at ../scripts"
    )


_CENSUS = _census()
_REGIONS = _CENSUS._sibling("comment_regions")
_DOCS = _CENSUS._sibling("doc_comments")


def _is_comment(tok) -> bool:
    from pygments.token import Comment

    return (
        _CENSUS.is_comment_token(tok)
        and tok not in Comment.Preproc
        and tok not in Comment.PreprocFile
    )


class _Line:
    __slots__ = (
        "closes",
        "code",
        "comment",
        "covered",
        "doc",
        "opens",
        "paired_region",
        "shebang",
    )

    def __init__(self):
        self.comment = ""
        self.code = False
        self.covered = False
        self.doc = False
        self.paired_region = False
        self.shebang = False
        self.opens = False
        self.closes = False


def _layout(tokens, count: int) -> list[_Line]:
    from pygments.token import Comment, String

    lines = [_Line() for _ in range(count + 2)]
    line = 1
    for tok, text in tokens:
        parts = text.split("\n")
        comment = _is_comment(tok)
        doc = tok in String.Doc or (
            comment
            and tok not in Comment.Template
            and text.lstrip().startswith(("/**", "///", "//!"))
        )
        for i, part in enumerate(parts):
            n = line + i
            if n >= len(lines):
                break
            if comment and i and i == len(parts) - 1 and not part:
                continue
            if comment:
                lines[n].covered = True
                lines[n].doc |= doc
                lines[n].opens |= tok in Comment.Multiline and text == "<#"
                lines[n].closes |= tok in Comment.Multiline and text == "#>"
                if part.strip():
                    lines[n].comment = (lines[n].comment + " " + part.strip()).strip()
            elif part.strip():
                lines[n].code = True
        line += len(parts) - 1
    return lines


def _pair_regions(lines: list[_Line], base=None):
    regions = _REGIONS.pair((line.comment for line in lines), base)
    for n in regions.markers:
        lines[n].paired_region = n in regions.paired
    return regions


def _runs(lines: list[_Line]) -> dict[int, list[int]]:
    run_of: dict[int, list[int]] = {}
    current: list[int] = []
    for n in range(1, len(lines)):
        ln = lines[n]
        if ln.covered and not ln.code:
            current.append(n)
            run_of[n] = current
            continue
        current = []
        if ln.covered:
            run_of[n] = [n]
    return run_of


def _paragraphs(
    lines: list[_Line], run_of: dict[int, list[int]]
) -> dict[int, list[int]]:
    block_of: dict[int, list[int]] = {}
    current: list[int] = []
    last = 0
    for n in range(1, len(lines)):
        run = run_of.get(n)
        if run is None or lines[n].code:
            continue
        if n == run[0] and not (current and n - last == 2 and not lines[n - 1].code):
            current = []
        current.append(n)
        block_of[n] = current
        last = n
    return block_of


def _has_prose(line: _Line) -> bool:
    return bool(PROSE.search(line.comment))


def _own_shape(n: int, line: _Line) -> bool:
    text = line.comment
    return (
        line.shebang
        or line.paired_region
        or (n <= 2 and bool(COOKIE.match(text)))
        or bool(DIRECTIVE.search(text) or TRACKED.search(text))
        or IGNORE in text
        or DISSOLVE in text
    )


def _in_paragraph(m: int, lines: list[_Line]) -> bool:
    return _has_prose(lines[m]) and not _own_shape(m, lines[m])


def _paragraph(n: int, run: list[int], lines: list[_Line]) -> list[int]:
    low = high = run.index(n)
    while low > 0 and _in_paragraph(run[low - 1], lines):
        low -= 1
    while high < len(run) - 1 and _in_paragraph(run[high + 1], lines):
        high += 1
    return run[low : high + 1]


def _linked(n: int, run: list[int], lines: list[_Line], max_lines: int) -> bool:
    if BLANK.match(lines[n].comment):
        return any(
            _in_paragraph(m, lines) and _linked(m, run, lines, max_lines) for m in run
        )
    if not _has_prose(lines[n]):
        return False
    paragraph = _paragraph(n, run, lines)
    return len(paragraph) <= max_lines and any(
        LINK.search(lines[m].comment) for m in paragraph
    )


def _adr_folder(repo: Path, adr_dir: str) -> Path:
    root = repo.resolve()
    folder = (root / adr_dir).resolve()
    if folder == root or not folder.is_relative_to(root):
        return (root / ADR_DIR).resolve()
    return folder


def _adr_pointer(text: str, path: str, repo: Path | None, adr_dir: str) -> bool:
    match = ADR_POINTER.match(text)
    if not match or repo is None:
        return False
    folder = _adr_folder(repo, adr_dir)
    if not folder.is_dir():
        return False
    if match.group(1):
        number = int(match.group(1))
        return any(
            (lead := LEADING_NUMBER.match(f.name)) and int(lead.group()) == number
            for f in folder.iterdir()
        )
    for base in (repo, (repo / path).parent):
        target = (base / match.group(2)).resolve()
        if not target.is_relative_to(folder) or not target.parent.is_dir():
            continue
        if target.is_file() or any(
            f.name.startswith((target.name + "-", target.name + "."))
            for f in target.parent.iterdir()
        ):
            return True
    return False


class _FileLayout(NamedTuple):
    path: str
    lexer_name: str
    source: list[str]
    lines: list[_Line]
    run_of: dict[int, list[int]]
    block_of: dict[int, list[int]]
    shebangs: list[int]
    regions: Any
    docs: Any

    def bodies(self) -> list[int]:
        return [n + 1 for n in self.shebangs] or [1]


class LintOptions(NamedTuple):
    allow: list[str] | tuple[str, ...] = ()
    repo: Path | None = None
    adr_dir: str = ADR_DIR
    max_lines: int = CLASS_C_MAX_LINES
    hunks: list | None = None
    keep_opening: bool = False
    orphans: bool = False
    docs: Any = _DOCS.DocRule()
    tree: Path | None = None


class _Policy(NamedTuple):
    posture: str
    options: LintOptions


Span = tuple[int, int, int, int]


class _BaseDiff(NamedTuple):
    layout: _FileLayout
    span_of: dict[int, Span]
    origin: dict[int, int]


def _file_layout(path: str, text: str, lexer, options: LintOptions) -> _FileLayout:
    template = lexer.options.get("template", False)
    source = (_CENSUS.template_text(text) if template else text).split("\n")
    tokens = list(_CENSUS.tokens(text, lexer))
    lines = _layout(tokens, len(source))
    shebangs = [n for n in _shebangs(text, template) if n < len(lines)]
    for n in shebangs:
        lines[n].shebang = lines[n].comment.startswith("#!")
    regions = _pair_regions(lines)
    _DOCS.mark(lexer.name, source, lines)
    run_of = _runs(lines)
    file = _DOCS.DocFile(
        path=path,
        language=lexer.name,
        tokens=tokens,
        source=source,
        lines=lines,
        run_of=run_of,
        tree=options.tree,
        license=LICENSE,
        directive=DIRECTIVE,
    )
    return _FileLayout(
        path=path,
        lexer_name=lexer.name,
        source=source,
        lines=lines,
        run_of=run_of,
        block_of=_paragraphs(lines, run_of),
        shebangs=shebangs,
        regions=regions,
        docs=_DOCS.judge(file, options.docs),
    )


def _passes_language(n: int, run: list[int], layout: _FileLayout) -> bool:
    lines = layout.lines
    return layout.lexer_name == "PowerShell" and (
        bool(PS_REQUIRES.match(lines[n].comment))
        or any(PS_SIGNATURE.match(lines[m].comment) for m in run)
    )


def _passes_necessary(
    n: int, run: list[int], layout: _FileLayout, policy: _Policy
) -> bool:
    if policy.posture != "necessary":
        return False
    lines, options = layout.lines, policy.options
    if _linked(n, run, lines, options.max_lines):
        return True
    if [m for m in run if _has_prose(lines[m])] == [n] and _adr_pointer(
        lines[n].comment, layout.path, options.repo, options.adr_dir
    ):
        return True
    return any(
        n in _exit_doc(_header(lines, layout.run_of, layout.source, body), lines)
        for body in layout.bodies()
    )


def _passes_self_or_run(n: int, run: list[int], src: str, layout: _FileLayout) -> bool:
    lines = layout.lines
    ln = lines[n]
    text = ln.comment
    if (
        ln.shebang
        or ln.paired_region
        or n in layout.docs.passing
        or (n <= 2 and COOKIE.match(text))
        or DIRECTIVE.search(text)
        or IGNORE in text
        or DISSOLVE in text
        or any(LICENSE.search(lines[m].comment) for m in run)
        or TRACKED.search(text)
        or (TRACKED.search(lines[run[0]].comment) and not ln.code)
    ):
        return True
    return bool(
        ln.code
        and (
            PINNED_SHA.match(_code_part(src, text))
            or _permission_reason(n, layout.source, text, layout.path)
            or CODE_WAIVER.search(src)
        )
    )


def _passes(n: int, layout: _FileLayout, policy: _Policy) -> bool:
    lines, source = layout.lines, layout.source
    run = layout.run_of.get(n, [n])
    if any(LICENSE.search(lines[m].comment) for m in layout.block_of.get(n, [])):
        return True
    src = source[n - 1] if n - 1 < len(source) else ""
    if (
        _passes_self_or_run(n, run, src, layout)
        or _passes_language(n, run, layout)
        or _passes_necessary(n, run, layout, policy)
    ):
        return True
    prev = lines[n - 1].comment if n > 1 else ""
    if IGNORE in prev or DISSOLVE in prev:
        return True
    following = lines[n + 1].comment if n + 1 < len(lines) else ""
    nxt = source[n] if n < len(source) else ""
    waived = CODE_WAIVER.search(nxt) and not WARNING_RESTORE.search(nxt)
    return bool(SUPPRESSION.search(following) or waived)


def _header(
    lines: list[_Line], run_of: dict[int, list[int]], source: list[str], start: int
) -> list[int]:
    while start <= len(source) and not source[start - 1].strip():
        start += 1
    if start >= len(lines) or lines[start].code or not lines[start].covered:
        return []
    return run_of.get(start, [])


def _opening(
    lines: list[_Line], run_of: dict[int, list[int]], source: list[str], n: int
) -> set[int]:
    while n <= len(source) and (
        not source[n - 1].strip() or SET_LINE.match(source[n - 1])
    ):
        n += 1
    return set() if n >= len(lines) or lines[n].code else set(run_of.get(n, []))


def _shebangs(text: str, template: bool) -> list[int]:
    """The line of each shebang comment-census.py's shebang_lines finds."""
    return [
        text.count("\n", 0, at) + 1 for at, _ in _CENSUS.shebang_lines(text, template)
    ]


def _hash_indent(comment: str) -> int:
    match = HASH_INDENT.match(comment)
    return len(match.group(1)) if match else -1


def _exit_doc(header: list[int], lines: list[_Line]) -> set[int]:
    passing: set[int] = set()
    listing, entry_indent = False, None
    for m in header:
        text = lines[m].comment
        heading = EXIT_HEADING.match(text)
        if heading:
            listing = True
            entry_indent = None
            if heading.group(1):
                entry_indent = heading.start(1) - (len(text) - len(text.lstrip("#")))
        elif listing and EXIT_ENTRY.match(text):
            entry_indent = _hash_indent(text)
        elif not (
            listing and entry_indent is not None and _hash_indent(text) > entry_indent
        ):
            listing = False
            continue
        passing.add(m)
    return passing


def _code_part(src: str, comment: str) -> str:
    code = src.rstrip()
    return code[: -len(comment)] if comment and code.endswith(comment) else code


def _permission_reason(n: int, source: list[str], comment: str, path: str) -> bool:
    """Whether line n is a scope entry of a workflow permissions block, other than contents: read (zizmor undocumented-permissions)."""
    if not WORKFLOW_PATH.match(path):
        return False
    entry = PERMISSION.match(_code_part(source[n - 1], comment))
    if not entry or entry.group(2, 3) == ("contents", "read"):
        return False
    indent = len(entry.group(1))
    for line in reversed(source[: n - 1]):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        depth = len(line) - len(line.lstrip())
        if depth == indent and not PERMISSION.match(line):
            return False
        if depth < indent:
            return bool(PERMISSIONS_KEY.match(line))
    return False


def _inside_word(src: str, comment: str) -> bool:
    at = src.find(comment)
    return at > 0 and not src[at - 1].isspace()


def _allowed(texts: list[str], allow: list[str] | tuple[str, ...]) -> set[int]:
    if not allow or not texts:
        return set()
    args = [shutil.which("grep") or "grep", "-E", "-n"]
    for pattern in allow:
        args += ["-e", pattern]
    proc = subprocess.run(  # noqa: S603  # false-positive: grep's own path, no shell, patterns behind -e
        args, input="\n".join(texts) + "\n", capture_output=True, text=True, check=False
    )
    if proc.returncode > 1:
        raise PatternError(
            proc.stderr.strip() or "grep -E exited " + str(proc.returncode)
        )
    return {int(row.split(":", 1)[0]) - 1 for row in proc.stdout.splitlines() if row}


def _read_hunk_row(
    row: str, removed: list[str] | None, left: int, right: int
) -> tuple[int, int]:
    if row.startswith(" "):
        return left - 1, right - 1
    if row.startswith("-"):
        if removed is not None:
            removed.append(row[1:])
        return left - 1, right
    if row.startswith("+"):
        return left, right - 1
    return left, right


def _hunks(diff: Path | None) -> dict[str, list | None]:
    """Each path's -U0 hunks as (old start, removed lines, new start, added count); None for a path in more than one diff."""
    out: dict[str, list | None] = {}
    if diff is None:
        return out
    path, hunk, left, right = None, None, 0, 0
    for row in diff.read_text(encoding="utf-8", errors="replace").split("\n"):
        if left > 0 or right > 0:
            left, right = _read_hunk_row(row, hunk[1] if hunk else None, left, right)
            continue
        if row.startswith("+++ "):
            name = row[4:].removesuffix("\t")
            path, hunk = (name[2:] if name.startswith("b/") else None), None
            if path is not None:
                out[path] = None if path in out else []
        elif row.startswith("@@ "):
            old, new = row.split(" ")[1:3]
            a, _, b = old[1:].partition(",")
            c, _, d = new[1:].partition(",")
            left, right = (int(b) if b else 1), (int(d) if d else 1)
            hunk = None
            if path is not None:
                entries = out[path]
                if entries is not None:
                    hunk = (int(a), [], int(c), right)
                    entries.append(hunk)
    return out


def _base(
    source: list[str], hunks: list
) -> tuple[list[str], dict[int, Span], dict[int, int]] | None:
    """The base text the hunks were taken from, each added line's hunk as (new start, added, old start, removed), and each other line's base line; None when the hunks do not fit."""
    old: list[str] = []
    span_of: dict[int, Span] = {}
    origin: dict[int, int] = {}
    at = 1
    for a, removed, c, d in hunks:
        stop = c if d == 0 else c - 1
        if stop < at - 1 or stop > len(source):
            return None
        origin.update((n, n - at + len(old) + 1) for n in range(at, stop + 1))
        old.extend(source[at - 1 : stop])
        if removed and len(old) + 1 != a:
            return None
        span = (c, d, len(old) + 1, len(removed))
        span_of.update((c + i, span) for i in range(d))
        old.extend(removed)
        at = stop + 1 + d
    origin.update((n, n - at + len(old) + 1) for n in range(at, len(source) + 1))
    old.extend(source[at - 1 :])
    return old, span_of, origin


def _base_diff(
    layout: _FileLayout, text: str, lexer, options: LintOptions
) -> _BaseDiff | None:
    found = _base(text.split("\n"), options.hunks or [])
    if found is None:
        return None
    old, span_of, origin = found
    base = _file_layout(layout.path, "\n".join(old), lexer, options)
    _pair_regions(layout.lines, _REGIONS.Base(base.regions, origin))
    return _BaseDiff(base, span_of, origin)


def _comments_left_in_place(
    added: list[int], layout: _FileLayout, diff: _BaseDiff
) -> dict[int, int]:
    lines, base = layout.lines, diff.layout.lines
    kept = {
        n: m
        for n, m in diff.origin.items()
        if lines[n].comment and lines[n].comment == base[m].comment
    }
    for n in diff.span_of.keys() - set(added):
        _, _, a, k = diff.span_of[n]
        twins = [m for m in range(a, a + k) if base[m].comment == lines[n].comment]
        if lines[n].comment and twins:
            kept[n] = twins[0]
    return kept


def _same_trailing(lines: list[_Line], diff: _BaseDiff) -> set[int]:
    """The lines whose trailing comment is the one their base line already carried (pairing: USAGE)."""
    base = diff.layout.lines
    coded = {
        n: span for n, span in diff.span_of.items() if n < len(lines) and lines[n].code
    }
    news = Counter((span, lines[n].comment) for n, span in coded.items())
    olds = Counter(
        ((c, d, a, k), base[m].comment)
        for c, d, a, k in set(coded.values())
        for m in range(a, min(a + k, len(base)))
        if base[m].code
    )

    def same(n: int, span: Span) -> bool:
        c, d, a, k = span
        text = lines[n].comment
        if k != d:
            return olds[span, text] == news[span, text] == 1
        m = a + n - c
        return m < len(base) and base[m].code and base[m].comment == text

    return {n for n, span in coded.items() if same(n, span)}


def _comment_runs(layout: _FileLayout, first: int, stop: int) -> list[list[int]]:
    lines = range(first, min(stop, len(layout.lines)))
    runs = [layout.run_of.get(m) for m in lines if not layout.lines[m].code]
    return list({id(run): run for run in runs if run is not None}.values())


def _rewrites_failing_comment(
    n: int,
    layout: _FileLayout,
    diff: _BaseDiff,
    base_failing: set[int],
    rewritten: dict[Span, bool],
) -> bool:
    if n not in diff.span_of or layout.lines[n].code:
        return False
    c, d, a, k = diff.span_of[n]
    base = diff.layout
    if k != d:
        return rewritten[c, d, a, k]
    m = a + n - c
    return (
        m in base_failing
        and not base.lines[m].code
        and len(layout.run_of[n]) <= len(base.run_of[m])
    )


def _rewrites_failing_run(
    span: Span,
    layout: _FileLayout,
    failing: set[int],
    diff: _BaseDiff,
    base_failing: set[int],
) -> bool:
    c, d, a, k = span
    olds = _comment_runs(diff.layout, a, a + k)
    news = _comment_runs(layout, c, c + d)
    if len(olds) != 1 or len(news) != 1:
        return False
    added = {x for x in news[0] if c <= x < c + d}
    removed = {m for m in olds[0] if a <= m < a + k}
    return len(added) <= len(removed) and len(added & failing) <= len(
        removed & base_failing
    )


def _failing(numbers: list[int], layout: _FileLayout, policy: _Policy) -> list[int]:
    lines, source = layout.lines, layout.source
    opening: set[int] = set()
    if policy.options.keep_opening:
        opening = opening.union(
            *(_opening(lines, layout.run_of, source, body) for body in layout.bodies())
        )

    def judged(n: int) -> bool:
        if not lines[n].comment or n in opening:
            return False
        src = source[n - 1] if n - 1 < len(source) else ""
        return layout.lexer_name != "PowerShell" or not _inside_word(
            src, lines[n].comment
        )

    failing = [n for n in numbers if judged(n) and not _passes(n, layout, policy)]
    kept = _allowed([lines[n].comment for n in failing], policy.options.allow)
    return [n for i, n in enumerate(failing) if i not in kept]


def _new_failures(
    failing: list[int],
    kept: dict[int, int],
    layout: _FileLayout,
    diff: _BaseDiff,
    policy: _Policy,
) -> list[int]:
    judged = {m for _, _, a, k in diff.span_of.values() for m in range(a, a + k)}
    judged.update(kept[n] for n in failing if n in kept)
    base_failing = set(_failing(sorted(judged), diff.layout, policy))
    added = {n for n in failing if n not in kept}
    rewritten = {
        span: _rewrites_failing_run(span, layout, added, diff, base_failing)
        for span in {diff.span_of[n] for n in added & diff.span_of.keys()}
    }
    return [
        n
        for n in failing
        if (
            kept[n] not in base_failing
            if n in kept
            else not _rewrites_failing_comment(n, layout, diff, base_failing, rewritten)
        )
    ]


def findings(
    path: str,
    text: str,
    added: list[tuple[int, int]],
    posture: str,
    options: LintOptions | None = None,
) -> list[str] | None:
    """The finding lines for the comments on <added> lines of <path>; None when no lexer reads it."""
    lexer = _CENSUS.lexer_for(path, text)
    if lexer is None:
        return None
    policy = _Policy(posture, options or LintOptions())
    layout = _file_layout(path, text, lexer, policy.options)
    diff = None
    if policy.options.hunks:
        diff = _base_diff(layout, text, lexer, policy.options)
    last_line = len(layout.lines) - 1
    numbers = sorted(
        {
            n
            for first, last in added
            for n in range(max(first, 1), min(last, last_line) + 1)
        }
    )
    kept: dict[int, int] = {}
    if diff:
        if policy.options.orphans:
            kept = _comments_left_in_place(numbers, layout, diff)
        numbers = sorted({*numbers} - _same_trailing(layout.lines, diff))
    failing = _failing(sorted({*numbers, *kept}), layout, policy)
    if diff and failing:
        failing = _new_failures(failing, kept, layout, diff, policy)
    return [f"{path}:{n}: {text}" for n, text in _messages(failing, layout, policy)]


def _messages(
    failing: list[int], layout: _FileLayout, policy: _Policy
) -> list[tuple[int, str]]:
    ordinary = MESSAGES[policy.posture].format(max_lines=policy.options.max_lines)
    rows: list[tuple[int, str]] = []
    blocks: set[int] = set()
    for n in failing:
        doc = layout.docs.findings.get(n)
        if doc is None:
            fix = REGION_FIX if n in layout.regions.markers else ""
            rows.append((n, ordinary + fix))
        elif doc.first not in blocks:
            blocks.add(doc.first)
            rows.append((n, doc.text))
    return rows


def _ranges(path: Path) -> dict[str, list[tuple[int, int]]]:
    out: dict[str, list[tuple[int, int]]] = {}
    for row in path.read_text(encoding="utf-8", errors="surrogateescape").splitlines():
        parts = row.split("\t")
        if len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
            out.setdefault(parts[0], []).append((int(parts[1]), int(parts[2])))
    return out


def _paths(raw: bytes) -> list[str]:
    return [p for p in raw.decode("utf-8", "surrogateescape").split("\0") if p]


def _pygments_pin_notice(installed: str) -> str:
    pin = PINS.is_file() and PYGMENTS_PIN.search(PINS.read_text(encoding="utf-8"))
    if not pin or pin.group(1) == installed:
        return ""
    return (
        f"comment-lint: pygments {installed} is installed and {PINS} pins {pin.group(1)}, so CI "
        "can judge a comment differently. Install the pinned version: uv pip install "
        f"--python '{sys.executable}' --break-system-packages --require-hashes -r '{PINS}'\n"
    )


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        prog="comment-lint.py",
        description=USAGE,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--posture", required=True, choices=("necessary", "none"))
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--ranges", required=True, type=Path)
    parser.add_argument("--allow", type=Path)
    parser.add_argument("--records", type=Path)
    parser.add_argument("--adr-dir", default=ADR_DIR)
    parser.add_argument("--class-c-max-lines", type=int, default=CLASS_C_MAX_LINES)
    parser.add_argument("--doc-scope", choices=("all", "public", "none"), default="all")
    parser.add_argument("--doc-max-lines", type=int)
    parser.add_argument("--diff", type=Path)
    parser.add_argument("--keep-opening", type=Path)
    parser.add_argument("--orphans", action="store_true")
    args = parser.parse_args(argv)
    try:
        pygments = importlib.import_module("pygments")
    except ImportError:
        print(
            "comment-lint: pygments is not importable by " + sys.executable,
            file=sys.stderr,
        )
        return 3
    sys.stderr.write(_pygments_pin_notice(pygments.__version__))
    allow = []
    if args.allow:
        allow = [p for p in args.allow.read_text(encoding="utf-8").splitlines() if p]
    ranges = _ranges(args.ranges)
    hunks = _hunks(args.diff)
    paths = _paths(sys.stdin.buffer.read())
    keep = set(_paths(args.keep_opening.read_bytes())) if args.keep_opening else set()
    out, unjudged = [], False
    for path in paths:
        text = (args.root / path).read_text(encoding="utf-8", errors="replace")
        try:
            got = findings(
                path,
                text,
                ranges.get(path, []),
                args.posture,
                LintOptions(
                    allow=allow,
                    repo=args.records,
                    adr_dir=args.adr_dir,
                    max_lines=args.class_c_max_lines,
                    hunks=hunks.get(path),
                    keep_opening=path in keep,
                    orphans=args.orphans,
                    docs=_DOCS.DocRule(args.doc_scope, args.doc_max_lines),
                    tree=args.root,
                ),
            )
        except PatternError as err:
            print(
                f"comment-lint: grep -E rejected a comment_lint_allow pattern: {err}",
                file=sys.stderr,
            )
            return 4
        except Exception as err:
            print(
                f"comment-lint: {path}: not judged, the comment reader failed: {err}",
                file=sys.stderr,
            )
            unjudged = True
            continue
        if got is None:
            print(
                f"comment-lint: {path}: no pygments lexer for this name, skipped",
                file=sys.stderr,
            )
            continue
        out.extend(got)
    if out:
        sys.stdout.write("\n".join(out) + "\n")
    return 5 if unjudged else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
