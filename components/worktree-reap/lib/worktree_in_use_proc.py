from __future__ import annotations

import errno
import os
import re
from collections.abc import Callable, Iterator
from pathlib import Path

PATH_RE = re.compile(r'(?:[A-Za-z]:[/\\]|/)[^\s"\'`<>|;,()\[\]{}]{2,}')
QUOTED_PATH_RE = re.compile(
    r"'((?:[A-Za-z]:[/\\]|/)[^'\r\n]+)'|\"((?:[A-Za-z]:[/\\]|/)[^\"\r\n]+)\""
)

STAT_FLAGS_AND_THREADS_RE = re.compile(r"\) \S (?:\S+ ){5}(\d+) (?:\S+ ){10}(\d+) ")
PF_EXITING = 0x4


def _source_ok(paths: set[str], partial: list[str] | None = None) -> dict[str, object]:
    out: dict[str, object] = {"checked": True, "error": "", "paths": sorted(paths)}
    if partial:
        out["partial"] = partial
    return out


def _source_err(error: str) -> dict[str, object]:
    return {"checked": False, "error": error, "paths": []}


def is_user_manager(proc_base: str, pid: int, uid: int, allow_pam: bool = True) -> bool:
    try:
        cg = (Path(proc_base) / str(pid) / "cgroup").read_text(
            encoding="utf-8", errors="replace"
        )
        if cg != f"0::/user.slice/user-{uid}.slice/user@{uid}.service/init.scope\n":
            return False
        st = (Path(proc_base) / str(pid) / "stat").read_text(
            encoding="utf-8", errors="replace"
        )
    except OSError:
        return False
    if re.match(r"^\d+ \(systemd\) \S+ 1 ", st):
        return True
    if allow_pam:
        m = re.match(r"^\d+ \(\(sd-pam\)\) \S+ (\d+) ", st)
        if m:
            return is_user_manager(proc_base, int(m.group(1)), uid, False)
    return False


def _handle_unreadable_cwd(
    entry: Path, proc_root: str, owned: bool, my_uid: int, on_win: bool
) -> str | None:
    if not on_win and proc_root != "/proc":
        return f"unreadable cwd in {entry}"
    if not (owned and entry.is_dir()):
        return None
    pid = int(entry.name)
    if is_user_manager(proc_root, pid, my_uid) or _is_leaving(entry):
        return None
    return f"unreadable cwd for owned pid {pid}"


def _is_non_dumpable(entry: Path, my_uid: int) -> bool:
    # The dumpable attribute: https://man7.org/linux/man-pages/man5/proc_pid.5.html
    try:
        return (entry / "environ").stat().st_uid != my_uid
    except OSError:
        return False


def _proc_comm(entry: Path) -> str:
    try:
        return (entry / "comm").read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return "?"


def _is_leaving(entry: Path) -> bool:
    try:
        stat_txt = (entry / "stat").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return not entry.is_dir()
    if re.search(r"\) [ZX] ", stat_txt):
        return True
    fields = STAT_FLAGS_AND_THREADS_RE.search(stat_txt)
    return bool(fields and int(fields[1]) & PF_EXITING and int(fields[2]) < 2)


def _ignore_live_fd_race(entry: Path, proc_root: str, my_uid: int) -> bool:
    if proc_root != "/proc":
        return False
    is_exempt = my_uid >= 0 and (
        _is_non_dumpable(entry, my_uid)
        or is_user_manager(proc_root, int(entry.name), my_uid)
    )
    # Invariant: an exit is final, so it is read last; read earlier, it misses a process that exits before the other reads.
    return is_exempt or _is_leaving(entry)


def _scan_fd_links(
    entry: Path,
    ctx: tuple[str, int, bool, Callable[[set[str], str], None]],
    owned: bool,
    paths: set[str],
) -> str | None:
    proc_root, my_uid, _on_win, add_path = ctx
    for fd_entry in (entry / "fd").iterdir():
        if not fd_entry.name.isdigit():
            continue
        try:
            add_path(paths, str(fd_entry.readlink()))
        except OSError as exc:
            if exc.errno in (errno.ENOENT, errno.ESRCH):
                continue
            if _ignore_live_fd_race(entry, proc_root, my_uid):
                return None
            if owned:
                return f"unreadable fd for pid {int(entry.name)}"
    return None


def _scan_proc_fds(
    entry: Path,
    ctx: tuple[str, int, bool, Callable[[set[str], str], None]],
    owned: bool,
    paths: set[str],
) -> str | None:
    proc_root, my_uid, _on_win, _add_path = ctx
    fd_dir = entry / "fd"
    if not fd_dir.is_dir():
        return None
    pid = int(entry.name)
    try:
        return _scan_fd_links(entry, ctx, owned, paths)
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.ESRCH) or _ignore_live_fd_race(
            entry, proc_root, my_uid
        ):
            return None
        if owned or proc_root != "/proc":
            return f"unreadable fd dir for pid {pid}"
    return None


def _possible_paths(argument: str) -> Iterator[str]:
    yield argument
    _, _, value = argument.partition("=")
    yield value.strip("\"'")
    for single_quoted, double_quoted in QUOTED_PATH_RE.findall(argument):
        yield single_quoted or double_quoted
    yield from PATH_RE.findall(argument)


def _scan_proc_cmdline(
    entry: Path, paths: set[str], add_path: Callable[[set[str], str], None]
) -> None:
    cmdline_file = entry / "cmdline"
    if not cmdline_file.is_file():
        return
    try:
        raw_cmd = cmdline_file.read_bytes()
    except OSError:
        return
    for part in raw_cmd.split(b"\0"):
        for text in _possible_paths(part.decode("utf-8", errors="ignore")):
            if len(text) > 1:
                add_path(paths, text)


def _scan_proc_maps(
    entry: Path,
    ctx: tuple[str, int, bool, Callable[[set[str], str], None]],
    owned: bool,
    paths: set[str],
) -> str | None:
    proc_root, my_uid, _on_win, add_path = ctx
    try:
        with (entry / "maps").open(encoding="utf-8", errors="surrogateescape") as fh:
            mapped = {ln.split(None, 5)[5].rstrip("\n") for ln in fh if "/" in ln}
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.ESRCH) or _ignore_live_fd_race(
            entry, proc_root, my_uid
        ):
            return None
        return f"unreadable maps for pid {int(entry.name)}" if owned else None
    for path in mapped:
        add_path(paths, path)
    return None


def _scan_one_proc(
    entry: Path,
    ctx: tuple[str, int, bool, Callable[[set[str], str], None]],
    paths: set[str],
    partial: list[str],
) -> tuple[bool, str | None]:
    proc_root, my_uid, on_win, add_path = ctx
    try:
        st = entry.stat()
    except OSError:
        return False, None
    owned = my_uid >= 0 and st.st_uid == my_uid
    try:
        add_path(paths, str((entry / "cwd").readlink()))
    except OSError as exc:
        if proc_root == "/proc" and exc.errno in (errno.ENOENT, errno.ESRCH):
            return False, None
        if owned and proc_root == "/proc" and _is_non_dumpable(entry, my_uid):
            _scan_proc_cmdline(entry, paths, add_path)
            partial.append(
                f"pid {entry.name} ({_proc_comm(entry)}) non-dumpable: cwd and open files unreadable, arguments checked"
            )
            return False, None
        return False, _handle_unreadable_cwd(entry, proc_root, owned, my_uid, on_win)
    err = _scan_proc_fds(entry, ctx, owned, paths) or _scan_proc_maps(
        entry, ctx, owned, paths
    )
    if err:
        return True, err
    _scan_proc_cmdline(entry, paths, add_path)
    return True, None


def _scan_proc_root(
    pbase: Path,
    self_pids: set[int],
    ctx: tuple[str, int, bool, Callable[[set[str], str], None]],
) -> dict[str, object]:
    try:
        entries = list(pbase.iterdir())
    except OSError as exc:
        return _source_err(str(exc))
    paths: set[str] = set()
    partial: list[str] = []
    seen_any = False
    for entry in entries:
        if not entry.name.isdigit() or int(entry.name) in self_pids:
            continue
        read_cwd, err = _scan_one_proc(entry, ctx, paths, partial)
        seen_any = seen_any or read_cwd
        if err:
            return _source_err(err)
    _proc_root, _my_uid, on_win, _add_path = ctx
    if not seen_any and not on_win:
        return _source_err(f"proc scan saw zero readable processes under {pbase}")
    return _source_ok(paths, partial)


def scan_processes(
    proc_root: str,
    self_pids: set[int],
    on_win: bool,
    add_path: Callable[[set[str], str], None],
) -> tuple[dict[str, object], list[str]]:
    win_lines: list[str] = []
    if on_win:
        raw_win = os.environ.get("IN_USE_WIN_PROCS", "")
        win_lines = [ln for ln in raw_win.splitlines() if ln.strip()]
        if not win_lines:
            return _source_err("Windows Win32_Process query read no process"), []
    pbase = Path(proc_root)
    if not pbase.is_dir() or not os.access(pbase, os.R_OK | os.X_OK):
        if on_win:
            return _source_ok(set()), win_lines
        return _source_err(f"proc root unreadable: {pbase}"), win_lines
    my_uid = os.getuid() if hasattr(os, "getuid") else -1
    ctx = (proc_root, my_uid, on_win, add_path)
    return _scan_proc_root(pbase, self_pids, ctx), win_lines
