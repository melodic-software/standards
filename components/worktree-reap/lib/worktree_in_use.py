from __future__ import annotations

import contextlib
import ctypes
import errno
import functools
import importlib.util
import json
import os
import re
import sqlite3
import sys
import urllib.parse
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Iterable

_PROC_SPEC = importlib.util.spec_from_file_location(
    "worktree_in_use_proc", Path(__file__).resolve().parent / "worktree_in_use_proc.py"
)
if _PROC_SPEC is None or _PROC_SPEC.loader is None:
    raise ImportError("Unable to load worktree_in_use_proc.py")
_PROC_MOD = importlib.util.module_from_spec(_PROC_SPEC)
_PROC_SPEC.loader.exec_module(_PROC_MOD)

MSYS_DRIVE_RE = re.compile(r"^/(?:cygdrive/)?([A-Za-z])(?:/(.*))?$")

_source_ok = cast("Callable[..., dict[str, object]]", _PROC_MOD._source_ok)
_source_err = cast("Callable[[str], dict[str, object]]", _PROC_MOD._source_err)


def _norm_slash(raw: str) -> str:
    p = raw.replace("\\", "/")
    while len(p) > 1 and p.endswith("/"):
        p = p[:-1]
    return p


def _is_win(on_win: bool = False) -> bool:
    return on_win or sys.platform in ("win32", "cygwin", "msys")


def _to_win_drive(p: str, is_win: bool = False) -> str:
    if not _is_win(is_win):
        return p
    m = MSYS_DRIVE_RE.match(p)
    if not m:
        return p
    drive = m.group(1).upper()
    rest = m.group(2) or ""
    return f"{drive}:/{rest}" if rest else f"{drive}:/"


def _norm_match(raw: str, is_win: bool = False) -> str:
    p = _to_win_drive(_norm_slash(raw), is_win)
    if _is_win(is_win):
        return p.lower()
    return p


@functools.cache
def norm_path(raw: str) -> str:
    p = raw.strip().strip("\r\n")
    if not p:
        return ""
    if p.startswith("file://"):
        parsed = urllib.parse.urlparse(p)
        p = urllib.parse.unquote(parsed.path or "")
        if re.match(r"^/[A-Za-z]:", p):
            p = p[1:]
    p = _to_win_drive(_norm_slash(p))
    if p.startswith("/") or re.match(r"^[A-Za-z]:/", p):
        try:
            path_obj = Path(p)
            if path_obj.exists():
                p = _norm_slash(str(path_obj.resolve()))
        except OSError:
            pass
        return p
    return ""


def add_path(dest: set[str], raw: str) -> None:
    p = norm_path(raw)
    if p:
        dest.add(p)


def proc_start_linux(proc_base: str, pid: int) -> str | None:
    try:
        data = (Path(proc_base) / str(pid) / "stat").read_text(
            encoding="utf-8", errors="replace"
        )
        idx = data.rfind(")")
        if idx < 0:
            return None
        fields = data[idx + 2 :].split()
        return fields[19] if len(fields) > 19 else None
    except OSError:
        return None


def _win_pid_alive(pid: int) -> bool:
    win_dll: Any = getattr(ctypes, "WinDLL", None)
    use_ctypes_err = callable(win_dll)
    kernel32: Any
    if use_ctypes_err:
        kernel32 = win_dll("kernel32", use_last_error=True)
    else:
        windll: Any = getattr(ctypes, "windll", None)
        kernel32 = None if windll is None else getattr(windll, "kernel32", None)
    if kernel32 is None:
        return True
    process_query_limited_info = 0x1000
    still_active = 259
    error_invalid_parameter = 87
    handle: Any = kernel32.OpenProcess(process_query_limited_info, False, pid)
    if not handle:
        get_last_error: Any = getattr(ctypes, "get_last_error", None)
        raw_err: object = (
            get_last_error()
            if use_ctypes_err and callable(get_last_error)
            else kernel32.GetLastError()
        )
        return not (isinstance(raw_err, int) and raw_err == error_invalid_parameter)
    try:
        exit_code = ctypes.c_ulong(0)
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return True
        return int(exit_code.value) == still_active
    finally:
        kernel32.CloseHandle(handle)


def _pid_alive(proc_root: str, pid: int, pstart: str) -> bool:
    if sys.platform == "win32":
        return _win_pid_alive(pid)
    if sys.platform == "linux" and Path(proc_root).is_dir():
        if not (Path(proc_root) / str(pid)).is_dir():
            return False
        cur_start = proc_start_linux(proc_root, pid)
        return not pstart or cur_start is None or cur_start == pstart
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except ProcessLookupError:
        return False
    except OSError:
        return True


def _session_claim(raw: object) -> tuple[int, str, str] | None:
    if not isinstance(raw, dict):
        return None
    data = cast("dict[str, object]", raw)
    pid, cwd = data.get("pid"), data.get("cwd")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None
    if not isinstance(cwd, str) or not cwd:
        return None
    return pid, str(data.get("procStart") or ""), cwd


def _scan_claude_sessions(
    sessions_dir: Path, proc_root: str, paths: set[str]
) -> str | None:
    if not sessions_dir.exists():
        return None
    if not os.access(sessions_dir, os.R_OK | os.X_OK):
        return f"unreadable directory: {sessions_dir}"
    for entry in sessions_dir.glob("*.json"):
        try:
            claim = _session_claim(json.loads(entry.read_text(encoding="utf-8")))
        except ValueError:
            continue
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                continue
            return f"unreadable session {entry}: {exc}"
        if claim is None:
            continue
        pid, pstart, cwd = claim
        if _pid_alive(proc_root, pid, pstart):
            add_path(paths, cwd)
    return None


def _extract_jsonl_cwds(fpath: Path, paths: set[str]) -> str | None:
    try:
        with fpath.open(encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if '"cwd"' not in line:
                    continue
                try:
                    raw_obj: object = json.loads(line)
                except ValueError:
                    continue
                if isinstance(raw_obj, dict):
                    cwd_v = cast("dict[str, object]", raw_obj).get("cwd")
                    if isinstance(cwd_v, str):
                        add_path(paths, cwd_v)
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            return None
        return f"unreadable transcript {fpath}: {exc}"
    return None


def _walk_jsonl_files(root_dir: Path) -> tuple[list[Path], str | None]:
    walk_err: list[str] = []

    def _on_err(exc: OSError) -> None:
        if exc.errno != errno.ENOENT:
            walk_err.append(f"unreadable directory {exc.filename or root_dir}: {exc}")

    found: list[Path] = []
    for cur_root, _dirs, files in os.walk(root_dir, onerror=_on_err):
        found.extend(
            Path(cur_root) / fname for fname in files if fname.endswith(".jsonl")
        )
    if walk_err:
        return [], walk_err[0]
    return found, None


def _belongs_to_session(transcript: Path, sid: str) -> bool:
    return bool(sid) and (
        transcript.name == f"{sid}.jsonl"
        or f"/{sid}/subagents/" in _norm_slash(str(transcript))
    )


def _scan_claude_projects(
    projects_dir: Path, caller_sid: str, cutoff: int, paths: set[str]
) -> str | None:
    if not projects_dir.exists():
        return None
    if not os.access(projects_dir, os.R_OK | os.X_OK):
        return f"unreadable directory: {projects_dir}"
    files, walk_err = _walk_jsonl_files(projects_dir)
    if walk_err:
        return walk_err
    for fpath in files:
        if _belongs_to_session(fpath, caller_sid):
            continue
        try:
            if fpath.stat().st_mtime < cutoff:
                continue
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                continue
            return f"unreadable transcript {fpath}: {exc}"
        err = _extract_jsonl_cwds(fpath, paths)
        if err:
            return err
    return None


def scan_claude_code(
    claude_dir: str, proc_root: str, caller_sid: str, cutoff: int
) -> dict[str, object]:
    base = Path(claude_dir)
    if not base.exists():
        return _source_ok(set())
    if not os.access(base, os.R_OK | os.X_OK):
        return _source_err(f"unreadable directory: {base}")
    paths: set[str] = set()
    err = _scan_claude_sessions(base / "sessions", proc_root, paths)
    if err:
        return _source_err(err)
    err = _scan_claude_projects(base / "projects", caller_sid, cutoff, paths)
    if err:
        return _source_err(err)
    return _source_ok(paths)


def _read_codex_session_cwds(fpath: Path, cutoff: int, paths: set[str]) -> str | None:
    try:
        if fpath.stat().st_mtime < cutoff:
            return None
        with fpath.open(encoding="utf-8", errors="replace") as fh:
            first = fh.readline()
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            return None
        return f"unreadable codex session {fpath}: {exc}"
    try:
        raw_obj: object = json.loads(first)
    except ValueError:
        return None
    if not isinstance(raw_obj, dict):
        return None
    obj = cast("dict[str, object]", raw_obj)
    payload = obj.get("payload")
    if isinstance(payload, dict):
        pcwd = cast("dict[str, object]", payload).get("cwd")
        if isinstance(pcwd, str):
            add_path(paths, pcwd)
    cwd_v = obj.get("cwd")
    if isinstance(cwd_v, str):
        add_path(paths, cwd_v)
    return None


def _scan_codex_sessions(
    sessions_dir: Path, cutoff: int, paths: set[str]
) -> str | None:
    if not sessions_dir.exists():
        return None
    if not os.access(sessions_dir, os.R_OK | os.X_OK):
        return f"unreadable directory: {sessions_dir}"
    files, walk_err = _walk_jsonl_files(sessions_dir)
    if walk_err:
        return walk_err
    for fpath in files:
        err = _read_codex_session_cwds(fpath, cutoff, paths)
        if err:
            return err
    return None


def _scan_codex_sqlite(db_path: Path, cutoff: int, paths: set[str]) -> str | None:
    if not os.access(db_path, os.R_OK):
        return f"unreadable sqlite db: {db_path}"
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        try:
            cols = {r[1] for r in con.execute("PRAGMA table_info(threads)")}
            if "cwd" not in cols or "updated_at" not in cols:
                return None
            if "archived" in cols:
                rows = con.execute(
                    "SELECT cwd FROM threads WHERE updated_at >= ? "
                    "AND COALESCE(archived, 0) = 0",
                    (cutoff,),
                )
            else:
                rows = con.execute(
                    "SELECT cwd FROM threads WHERE updated_at >= ?", (cutoff,)
                )
            for (cwd,) in rows:
                if isinstance(cwd, str) and cwd:
                    add_path(paths, cwd)
        finally:
            con.close()
    except sqlite3.Error as exc:
        return f"sqlite error in {db_path}: {exc}"
    return None


def scan_codex(codex_dir: str, cutoff: int) -> dict[str, object]:
    base = Path(codex_dir)
    if not base.exists():
        return _source_ok(set())
    if not os.access(base, os.R_OK | os.X_OK):
        return _source_err(f"unreadable directory: {base}")
    paths: set[str] = set()
    err = _scan_codex_sessions(base / "sessions", cutoff, paths)
    if err:
        return _source_err(err)
    for db_path in sorted(base.glob("state_*.sqlite")):
        err = _scan_codex_sqlite(db_path, cutoff, paths)
        if err:
            return _source_err(err)
    return _source_ok(paths)


def _add_str_items(raw: object, paths: set[str]) -> None:
    if isinstance(raw, list):
        for item in cast("list[object]", raw):
            if isinstance(item, str):
                add_path(paths, item)


def _add_workspace_uris(uris: object, paths: set[str]) -> None:
    if not isinstance(uris, str) or not uris:
        return
    try:
        parsed: object = json.loads(uris)
    except ValueError:
        for tok in re.split(r"[\s,]+", uris):
            if tok:
                add_path(paths, tok)
        return
    if isinstance(parsed, str):
        add_path(paths, parsed)
    else:
        _add_str_items(parsed, paths)


def _record_agy_summary_row(
    row_map: dict[str, object],
    wt_base: Path,
    cutoff: int,
    paths: set[str],
    conv_roots: set[str],
) -> None:
    if row_map.get("killed"):
        return
    mtime = row_map.get("last_modified_time")
    ts = 0
    if isinstance(mtime, (int, float)):
        ts = int(mtime / 1000) if mtime > 10**11 else int(mtime)
    active = (
        row_map.get("status") == "CASCADE_RUN_STATUS_RUNNING"
        or bool(row_map.get("not_fully_idle"))
        or ts >= cutoff
    )
    if not active:
        return
    cid = row_map.get("conversation_id")
    if isinstance(cid, str) and cid:
        add_path(conv_roots, str(wt_base / cid))
    _add_workspace_uris(row_map.get("workspace_uris"), paths)


def _scan_agy_db(
    db_path: Path, wt_base: Path, cutoff: int, paths: set[str], conv_roots: set[str]
) -> str | None:
    if not db_path.exists():
        return None
    if not os.access(db_path, os.R_OK):
        return f"unreadable sqlite db: {db_path}"
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        try:
            cur = con.execute("SELECT * FROM conversation_summaries")
            col_names = [desc[0] for desc in (cur.description or ())]
            if "conversation_id" not in col_names:
                return None
            for row in cur:
                row_map = {
                    col_names[i]: row[i] for i in range(min(len(col_names), len(row)))
                }
                _record_agy_summary_row(row_map, wt_base, cutoff, paths, conv_roots)
        finally:
            con.close()
    except sqlite3.Error as exc:
        return f"sqlite error in {db_path}: {exc}"
    return None


def _read_conv_mtime(entry: Path) -> tuple[float | None, str | None]:
    try:
        return entry.stat().st_mtime, None
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            return None, None
        return None, f"unreadable conversation {entry}: {exc}"


def _scan_agy_conversations(
    conv_dir: Path, wt_base: Path, cutoff: int, conv_roots: set[str]
) -> str | None:
    if not conv_dir.exists():
        return None
    if not os.access(conv_dir, os.R_OK | os.X_OK):
        return f"unreadable directory: {conv_dir}"
    for entry in conv_dir.glob("*.pb"):
        mtime, err = _read_conv_mtime(entry)
        if err is not None:
            return err
        if mtime is not None and mtime >= cutoff:
            add_path(conv_roots, str(wt_base / entry.stem))
    return None


def _scan_agy_brain_child(
    child: Path, wt_base: Path, cutoff: int, paths: set[str], conv_roots: set[str]
) -> str | None:
    tpath = child / ".system_generated" / "logs" / "transcript.jsonl"
    try:
        st = tpath.stat() if tpath.exists() else child.stat()
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            return None
        return f"unreadable brain dir {child}: {exc}"
    if st.st_mtime < cutoff:
        return None
    add_path(conv_roots, str(wt_base / child.name))
    meta_file = child / "active_workspaces.json"
    if not meta_file.is_file():
        return None
    try:
        raw_meta: object = json.loads(meta_file.read_text(encoding="utf-8"))
        _add_str_items(raw_meta, paths)
    except ValueError:
        return None
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            return None
        return f"unreadable workspace metadata {meta_file}: {exc}"
    return None


def _scan_agy_brain(
    brain_dir: Path,
    wt_base: Path,
    caller_agy: str,
    cutoff: int,
    out: tuple[set[str], set[str]],
) -> str | None:
    paths, conv_roots = out
    if not brain_dir.exists():
        return None
    if not os.access(brain_dir, os.R_OK | os.X_OK):
        return f"unreadable directory: {brain_dir}"
    for child in brain_dir.iterdir():
        if not child.is_dir():
            continue
        if caller_agy and child.name == caller_agy:
            continue
        err = _scan_agy_brain_child(child, wt_base, cutoff, paths, conv_roots)
        if err:
            return err
    return None


def scan_antigravity(
    agy_dir: str, caller_agy: str, cutoff: int
) -> tuple[dict[str, object], list[str]]:
    base = Path(agy_dir)
    if not base.exists():
        return _source_ok(set()), []
    if not os.access(base, os.R_OK | os.X_OK):
        return _source_err(f"unreadable directory: {base}"), []
    paths: set[str] = set()
    conv_roots: set[str] = set()
    wt_base = base / "worktrees"
    err = _scan_agy_db(
        base / "conversation_summaries.db", wt_base, cutoff, paths, conv_roots
    )
    if err:
        return _source_err(err), []
    err = _scan_agy_conversations(base / "conversations", wt_base, cutoff, conv_roots)
    if err:
        return _source_err(err), []
    err = _scan_agy_brain(
        base / "brain", wt_base, caller_agy, cutoff, (paths, conv_roots)
    )
    if err:
        return _source_err(err), []
    return _source_ok(paths | conv_roots), sorted(conv_roots)


def scan_processes(
    proc_root: str, self_pids: set[int], on_win: bool
) -> tuple[dict[str, object], list[str]]:
    return cast(
        tuple[dict[str, object], list[str]],
        _PROC_MOD.scan_processes(proc_root, self_pids, on_win, add_path),
    )


def cmd_collect(argv: list[str]) -> int:
    (
        out_file,
        idle_s,
        caller_sid,
        proc_root,
        now_s,
        claude_dir,
        codex_dir,
        agy_dir,
        caller_agy,
        self_pids_s,
        on_win_s,
    ) = argv[:11]
    cutoff = int(now_s) - max(0, int(idle_s)) * 60
    on_win = on_win_s == "1"
    self_pids = {int(x) for x in re.findall(r"\d+", self_pids_s)}
    self_pids.add(os.getpid())
    self_pids.add(os.getppid())

    cc = scan_claude_code(claude_dir, proc_root, caller_sid, cutoff)
    cx = scan_codex(codex_dir, cutoff)
    ag, agy_conv_roots = scan_antigravity(agy_dir, caller_agy, cutoff)
    pr, win_lines = scan_processes(proc_root, self_pids, on_win)

    all_in_use: set[str] = set()
    for src in (cc, cx, ag, pr):
        raw_paths = src.get("paths")
        if isinstance(raw_paths, list):
            for p in cast("list[object]", raw_paths):
                if isinstance(p, str) and p:
                    all_in_use.add(p)

    report = {
        "on_win": on_win,
        "sources": {"claude_code": cc, "codex": cx, "antigravity": ag, "processes": pr},
        "in_use": sorted(all_in_use),
        "antigravity_conv_roots": agy_conv_roots,
        "win_lines": win_lines,
    }
    with Path(out_file).open("w", encoding="utf-8") as fh:
        json.dump(report, fh, sort_keys=True)
        fh.write("\n")
    return 0


def _norm_str_list(raw: object, is_win: bool) -> list[str]:
    if not isinstance(raw, list):
        return []
    return [
        _norm_match(str(item), is_win) for item in cast("list[object]", raw) if item
    ]


def _extract_source_paths(
    report: dict[str, object], is_win: bool
) -> list[tuple[str, list[str]]]:
    raw_sources = report.get("sources")
    sources = (
        cast("dict[str, object]", raw_sources) if isinstance(raw_sources, dict) else {}
    )
    out: list[tuple[str, list[str]]] = []
    for name in ("processes", "claude_code", "codex", "antigravity"):
        raw_entry = sources.get(name)
        plist = (
            _norm_str_list(cast("dict[str, object]", raw_entry).get("paths"), is_win)
            if isinstance(raw_entry, dict)
            else []
        )
        out.append((name, plist))
    return out


def _target_candidates(target: str, is_win: bool) -> set[str]:
    norm_t = _to_win_drive(_norm_slash(target), is_win)
    cands = {_norm_match(target, is_win), _norm_match(norm_t, is_win)}
    path_obj = Path(norm_t)
    if path_obj.exists():
        with contextlib.suppress(OSError):
            cands.add(_norm_match(str(path_obj.resolve()), is_win))
    cands.discard("")
    return cands


def _paths_match(plist: Iterable[str], cands: Collection[str]) -> bool:
    for p in plist:
        for c in cands:
            if p == c or p.startswith(c + "/"):
                return True
    return False


def _match_one_target(
    target: str,
    source_paths: list[tuple[str, list[str]]],
    extra_ctx: tuple[list[str], list[str], list[str], bool],
) -> str:
    extra_in_use, win_lines, agy_conv_roots, is_win = extra_ctx
    cands = _target_candidates(target, is_win)
    for name, plist in source_paths:
        if _paths_match(plist, cands):
            return name
    if _paths_match(cands, agy_conv_roots):
        return "antigravity"
    if _paths_match(extra_in_use, cands):
        return "in-use"
    if win_lines:
        for c in cands:
            wc = c.lower().replace("/", "\\")
            pat = re.compile(re.escape(wc) + r'[\\"\' \n]')
            if any(pat.search(ln) for ln in win_lines):
                return "processes"
    return ""


def cmd_match(argv: list[str]) -> int:
    try:
        with Path(argv[0]).open(encoding="utf-8") as fh:
            raw_d: object = json.load(fh)
    except (OSError, ValueError):
        return 2
    if not isinstance(raw_d, dict):
        return 2
    d = cast("dict[str, object]", raw_d)
    is_win = _is_win(bool(d.get("on_win")))

    source_paths = _extract_source_paths(d, is_win)
    extra_in_use = _norm_str_list(d.get("in_use"), is_win)
    raw_win = d.get("win_lines")
    win_lines = (
        [
            str(ln).lower().replace("/", "\\") + "\n"
            for ln in cast("list[object]", raw_win)
            if ln
        ]
        if isinstance(raw_win, list)
        else []
    )
    agy_conv_roots = _norm_str_list(d.get("antigravity_conv_roots"), is_win)
    extra_ctx = (extra_in_use, win_lines, agy_conv_roots, is_win)

    raw_in = sys.stdin.buffer.read()
    targets = [
        t.decode("utf-8", errors="surrogateescape") for t in raw_in.split(b"\0") if t
    ]
    for target in targets:
        matched = _match_one_target(target, source_paths, extra_ctx)
        if matched:
            sys.stdout.buffer.write(
                f"{target}\t{matched}\n".encode("utf-8", errors="surrogateescape")
            )
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        return 2
    cmd = sys.argv[1]
    if cmd == "collect":
        return cmd_collect(sys.argv[2:])
    if cmd == "match":
        return cmd_match(sys.argv[2:])
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
