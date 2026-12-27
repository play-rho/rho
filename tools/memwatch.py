#!/usr/bin/env python3
"""Memory watchdog for commands and the agent lanes sharing this machine.

Two modes, one law: a process or command tree that crosses its resident
memory ceiling is killed with SIGKILL immediately.

  memwatch.py run   [options] -- COMMAND [ARGS...]
      Run COMMAND in its own process group, pass its stdio through, and
      watch every descendant until the whole tree exits.  This is the
      bounded runner for fuzz, tests, builds, benchmarks and profiling.

  memwatch.py watch [options]
      A daemon for commands that were started without the runner.  It
      watches same-user processes whose working directory is a rho
      checkout (the main tree and every registered git worktree by
      default) and kills any tool process or process group over budget.

Memory is physical footprint on macOS (proc_pid_rusage's
ri_phys_footprint), resident set size on Linux.  It is deliberately not
V8's JavaScript heap: the incident this tool answers grew inside
native Liftoff compilation while --max-old-space-size was set.

Exit statuses for `run`: the command's own status normally, 137 when the
watchdog killed it for memory, 124 on the wall-clock timeout, 125 when
the watchdog itself failed — could not observe the tree, could not kill
it, or could not run at all — and 126/127 when the command could not be
executed.  The watchdog fails closed: a command it cannot observe or
cannot kill is a killed command, never an unbounded one.  Breach details
go to stderr (and to --log when given); the command's stdout is never
touched.
"""

from __future__ import annotations

import argparse
import ctypes
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

MIB = 1024 * 1024
DEFAULT_PROCESS_MIB = 2048
DEFAULT_TREE_MIB = 4096
DEFAULT_INTERVAL = 0.1
DEFAULT_OBSERVE_GRACE = 1.0

EXIT_MEMORY = 137
EXIT_TIMEOUT = 124
EXIT_WATCHER = 125


class SamplerError(Exception):
    """The host stopped letting us observe a process or its tree."""

# Executables that are command workloads rather than the desktop/agent
# infrastructure sharing the machine.  A process inside a watched checkout
# whose executable lives under that checkout is also eligible.
TOOL_BASENAMES = {
    "node", "nodejs", "deno", "bun",
    "pnpm", "npm", "npx", "corepack", "yarn",
    "python", "python3", "pypy", "pypy3",
    "tsc", "tsgo", "tsx", "esbuild", "vitest", "jest", "mocha", "c8", "nyc",
    "wasmtime", "wasm-opt", "wasm-tools", "wasm-merge", "wat2wasm", "wasm2wat",
    "cargo", "rustc", "rustdoc", "go", "java", "dotnet", "ruby", "perl", "php",
    "cc", "c++", "gcc", "g++", "clang", "clang++", "ld", "lld", "make", "cmake", "ninja",
    "rho",
}


def _mib(n: int) -> str:
    return f"{n / MIB:.1f}MiB"


def _now_stamp() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(t)) + f".{int((t % 1) * 1000):03d}"


class Logger:
    def __init__(self, path: str | None, quiet: bool = False):
        self.path = path
        self.quiet = quiet

    def __call__(self, message: str, *, always: bool = False) -> None:
        line = f"[memwatch {_now_stamp()}] {message}"
        if always or not self.quiet:
            print(line, file=sys.stderr, flush=True)
        if self.path:
            try:
                with open(self.path, "a", encoding="utf-8") as f:
                    f.write(line + "\n")
            except OSError as exc:
                print(f"[memwatch] cannot write log {self.path}: {exc}", file=sys.stderr, flush=True)


# --------------------------------------------------------------- samplers --

if sys.platform == "darwin":

    class _RusageV4(ctypes.Structure):
        # struct rusage_info_v4, sys/resource.h: a 16-byte uuid followed by
        # 35 uint64 fields; ri_phys_footprint is the eighth counter.
        _fields_ = [("ri_uuid", ctypes.c_uint8 * 16)] + [
            (name, ctypes.c_uint64)
            for name in (
                "ri_user_time", "ri_system_time", "ri_pkg_idle_wkups", "ri_interrupt_wkups",
                "ri_pageins", "ri_wired_size", "ri_resident_size", "ri_phys_footprint",
                "ri_proc_start_abstime", "ri_proc_exit_abstime", "ri_child_user_time",
                "ri_child_system_time", "ri_child_pkg_idle_wkups", "ri_child_interrupt_wkups",
                "ri_child_pageins", "ri_child_elapsed_abstime", "ri_diskio_bytesread",
                "ri_diskio_byteswritten", "ri_cpu_time_qos_default", "ri_cpu_time_qos_maintenance",
                "ri_cpu_time_qos_background", "ri_cpu_time_qos_utility", "ri_cpu_time_qos_legacy",
                "ri_cpu_time_qos_user_initiated", "ri_cpu_time_qos_user_interactive",
                "ri_billed_system_time", "ri_serviced_system_time", "ri_logical_writes",
                "ri_lifetime_max_phys_footprint", "ri_instructions", "ri_cycles",
                "ri_billed_energy", "ri_serviced_energy", "ri_interval_max_phys_footprint",
                "ri_runnable_time",
            )
        ]

    class _TaskInfo(ctypes.Structure):
        _fields_ = [
            ("pti_virtual_size", ctypes.c_uint64), ("pti_resident_size", ctypes.c_uint64),
            ("pti_total_user", ctypes.c_uint64), ("pti_total_system", ctypes.c_uint64),
            ("pti_threads_user", ctypes.c_uint64), ("pti_threads_system", ctypes.c_uint64),
            ("pti_policy", ctypes.c_int32), ("pti_faults", ctypes.c_int32),
            ("pti_pageins", ctypes.c_int32), ("pti_cow_faults", ctypes.c_int32),
            ("pti_messages_sent", ctypes.c_int32), ("pti_messages_received", ctypes.c_int32),
            ("pti_syscalls_mach", ctypes.c_int32), ("pti_syscalls_unix", ctypes.c_int32),
            ("pti_csw", ctypes.c_int32), ("pti_threadnum", ctypes.c_int32),
            ("pti_numrunning", ctypes.c_int32), ("pti_priority", ctypes.c_int32),
        ]

    class Sampler:
        """darwin: direct libproc queries, fast enough to poll every 50ms."""

        def __init__(self) -> None:
            self.lib = ctypes.CDLL("/usr/lib/libproc.dylib")
            self.lib.proc_listallpids.argtypes = [ctypes.c_void_p, ctypes.c_int]
            self.lib.proc_listallpids.restype = ctypes.c_int
            self.lib.proc_listchildpids.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
            self.lib.proc_listchildpids.restype = ctypes.c_int
            self.lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
            self.lib.proc_pidinfo.restype = ctypes.c_int
            self.lib.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
            self.lib.proc_pid_rusage.restype = ctypes.c_int
            self.lib.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
            self.lib.proc_pidpath.restype = ctypes.c_int
            self._path_cache: dict[int, str] = {}

        def all_pids(self) -> list[int]:
            arr = (ctypes.c_int * 32768)()
            n = self.lib.proc_listallpids(arr, ctypes.sizeof(arr))
            # proc_listallpids returns the number of bytes written, or -1.
            if n < 0:
                raise SamplerError("proc_listallpids failed")
            if n <= 0:
                return []
            return [int(arr[i]) for i in range(n // ctypes.sizeof(ctypes.c_int)) if arr[i] > 0]

        def children(self, pid: int) -> list[int]:
            arr = (ctypes.c_int * 4096)()
            n = self.lib.proc_listchildpids(pid, arr, ctypes.sizeof(arr))
            # proc_listchildpids returns the number of pids written, or -1.
            if n < 0:
                raise SamplerError(f"proc_listchildpids({pid}) failed")
            return [int(arr[i]) for i in range(n) if arr[i] > 0]

        def footprint(self, pid: int) -> int | None:
            # Zero is a real answer (a readable process with an empty
            # footprint — a zombie between exit and reap), not a missing
            # one; only None means the sampler could not see the pid.
            ru = _RusageV4()
            if self.lib.proc_pid_rusage(pid, 4, ctypes.byref(ru)) == 0:
                return int(ru.ri_phys_footprint)
            info = _TaskInfo()
            if self.lib.proc_pidinfo(pid, 4, 0, ctypes.byref(info), ctypes.sizeof(info)) > 0:
                return int(info.pti_resident_size)
            return None

        def path(self, pid: int) -> str | None:
            buf = ctypes.create_string_buffer(4096)
            n = self.lib.proc_pidpath(pid, buf, len(buf))
            if n <= 0:
                return None
            return buf.raw[:n].split(b"\0", 1)[0].decode("utf-8", "replace")

        def cwd(self, pid: int) -> str | None:
            buf = ctypes.create_string_buffer(4096)
            n = self.lib.proc_pidinfo(pid, 9, 0, buf, len(buf))  # PROC_PIDVNODEPATHINFO
            if n <= 0:
                return None
            raw = buf.raw[: min(n, len(buf))]
            for token in raw.split(b"\0"):
                if not token.startswith(b"/"):
                    continue
                try:
                    text = token.decode("utf-8")
                except UnicodeDecodeError:
                    continue
                if not any(ord(ch) < 32 for ch in text):
                    return text
            return None

else:

    class Sampler:
        """Linux fallback: /proc resident set; no macOS dependency."""

        def all_pids(self) -> list[int]:
            try:
                return [int(name) for name in os.listdir("/proc") if name.isdigit()]
            except OSError:
                return []

        def children(self, pid: int) -> list[int]:
            try:
                text = Path(f"/proc/{pid}/task/{pid}/children").read_text().strip()
            except FileNotFoundError:
                return []  # the process is gone
            except OSError as exc:
                raise SamplerError(f"cannot list children of {pid}: {exc}") from exc
            return [int(x) for x in text.split()] if text else []

        def footprint(self, pid: int) -> int | None:
            try:
                for line in Path(f"/proc/{pid}/status").read_text().splitlines():
                    if line.startswith("VmRSS:"):
                        # Zero is a real answer (a readable process with an
                        # empty footprint — a zombie between exit and reap),
                        # not a missing one; only None means the sampler
                        # could not see the pid.
                        return int(line.split()[1]) * 1024
            except FileNotFoundError:
                return None  # the process is gone
            except (ValueError, IndexError):
                return None  # a kernel thread or a just-exited race
            except OSError as exc:
                raise SamplerError(f"cannot read /proc/{pid}/status: {exc}") from exc
            return None

        def path(self, pid: int) -> str | None:
            try:
                return os.readlink(f"/proc/{pid}/exe").removesuffix(" (deleted)")
            except OSError:
                return None

        def cwd(self, pid: int) -> str | None:
            try:
                return os.readlink(f"/proc/{pid}/cwd")
            except OSError:
                return None


def _within(path: str, roots: list[str]) -> bool:
    for root in roots:
        try:
            if os.path.commonpath([path, root]) == root:
                return True
        except ValueError:
            continue
    return False


def _descendants(sampler, roots: set[int]) -> set[int]:
    seen = set(roots)
    stack = list(roots)
    while stack:
        pid = stack.pop()
        for child in sampler.children(pid):
            if child not in seen:
                seen.add(child)
                stack.append(child)
    return seen


def _alive(pid: int) -> bool:
    """Liveness by signal 0: the sampler says footprint, this says existence."""
    if pid <= 1 or pid == os.getpid():
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True  # EPERM and friends mean the pid exists
    return True


def _kill_pid(pid: int) -> None:
    if pid <= 1 or pid == os.getpid():
        return
    try:
        os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass


def _kill_group(pgid: int) -> None:
    if pgid <= 1 or pgid == os.getpgid(0):
        return
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass


def _status_text(rc: int) -> str:
    if rc < 0:
        return f"signal {signal.Signals(-rc).name}"
    return f"exit code {rc}"


# ------------------------------------------------------------ run a command --

_stop_signal: int | None = None


def _on_stop_signal(signum, _frame) -> None:
    global _stop_signal
    _stop_signal = signum


class _UnobservableSampler:
    """Fault hook for the tests: every footprint query reports nothing.

    Set MEMWATCH_FAULT_UNOBSERVABLE=1 in the environment of `run` to
    simulate a host that hides the command tree from the sampler; the
    watchdog must answer by killing the tree and exiting 125, never by
    letting an unobservable command run on.
    """

    def __init__(self, inner: Sampler) -> None:
        self._inner = inner

    def all_pids(self) -> list[int]:
        return self._inner.all_pids()

    def children(self, pid: int) -> list[int]:
        return self._inner.children(pid)

    def footprint(self, _pid: int) -> int | None:
        return None

    def path(self, pid: int) -> str | None:
        return self._inner.path(pid)

    def cwd(self, pid: int) -> str | None:
        return self._inner.cwd(pid)


def run_command(args) -> int:
    argv = list(args.command)
    if argv and argv[0] == "--":
        argv = argv[1:]
    if not argv:
        print("memwatch: run needs a command after --", file=sys.stderr)
        return EXIT_WATCHER

    log = Logger(args.log, args.quiet)
    process_limit = args.process_mib * MIB
    tree_limit = args.tree_mib * MIB
    interval = args.interval
    timeout = args.timeout
    grace = args.observe_grace
    try:
        sampler: Sampler | _UnobservableSampler = Sampler()
    except Exception as exc:
        print(f"memwatch: cannot initialise memory sampler: {exc}", file=sys.stderr)
        return EXIT_WATCHER
    if os.environ.get("MEMWATCH_FAULT_UNOBSERVABLE"):
        sampler = _UnobservableSampler(sampler)
    try:
        child = subprocess.Popen(argv, start_new_session=True)
    except FileNotFoundError:
        print(f"memwatch: command not found: {argv[0]}", file=sys.stderr)
        return 127
    except PermissionError:
        print(f"memwatch: command not executable: {argv[0]}", file=sys.stderr)
        return 126
    except OSError as exc:
        print(f"memwatch: cannot start command: {exc}", file=sys.stderr)
        return EXIT_WATCHER

    global _stop_signal
    _stop_signal = None
    previous = {sig: signal.getsignal(sig) for sig in (signal.SIGINT, signal.SIGTERM)}
    signal.signal(signal.SIGINT, _on_stop_signal)
    signal.signal(signal.SIGTERM, _on_stop_signal)

    started = time.monotonic()
    root = child.pid
    pgid = root  # start_new_session makes the child its own group leader
    tracked: set[int] = {root}
    root_rc: int | None = None
    peak_process = 0
    peak_tree = 0
    unobservable_since: float | None = None
    tolerated_reported: set[int] = set()
    timeout_text = f"{timeout:g}s" if timeout > 0 else "none"
    shown_command = " ".join(" ".join(argv).split())[:240]
    log(
        f"start pid={root} processLimit={_mib(process_limit)} treeLimit={_mib(tree_limit)} "
        f"interval={interval:g}s timeout={timeout_text} command={shown_command}"
    )

    def sample_tree() -> tuple[dict[int, int], set[int], bool]:
        """Footprints per tracked pid, alive-but-unobservable pids, discovery health."""
        discovery_ok = True
        try:
            tracked.update(_descendants(sampler, set(tracked)))
        except SamplerError:
            discovery_ok = False
        memory: dict[int, int] = {}
        unobserved: set[int] = set()
        for pid in sorted(tracked):
            try:
                used = sampler.footprint(pid)
            except SamplerError:
                unobserved.add(pid)
                continue
            if used is None:
                unobserved.add(pid)
            else:
                # Zero included: a readable process with an empty footprint
                # (a zombie between exit and reap) is fully observed, not
                # hidden — calling it unmeasurable fail-closed the whole
                # tree on the browser legs' short-lived helpers.
                memory[pid] = used
        # None normally means the pid is gone; a liveness probe that
        # still finds it means observation broke for that pid.
        broken = {pid for pid in unobserved if _alive(pid)}
        tracked.difference_update(unobserved - broken)
        return memory, broken, discovery_ok

    def kill_everything() -> None:
        # The group kill covers children forked after the last sample; the
        # explicit set covers anything that changed process group.
        try:
            all_pids = _descendants(sampler, set(tracked) | {root})
        except SamplerError:
            all_pids = set(tracked) | {root}
        _kill_group(pgid)
        for pid in all_pids:
            _kill_pid(pid)
        try:
            child.wait(timeout=2)
        except subprocess.TimeoutExpired:
            _kill_group(pgid)
            _kill_pid(root)

    def confirm_dead(budget_s: float = 3.0) -> set[int]:
        """Re-kill until the tree reports no live footprint, or give up."""
        deadline = time.monotonic() + budget_s
        survivors: set[int] = set()
        while True:
            survivors = set()
            for pid in tracked | {root}:
                try:
                    used = sampler.footprint(pid)
                except SamplerError:
                    used = 1
                if used and _alive(pid):
                    survivors.add(pid)
            if not survivors:
                return set()
            if time.monotonic() >= deadline:
                return survivors
            _kill_group(pgid)
            for pid in survivors:
                _kill_pid(pid)
            try:
                child.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                pass
            time.sleep(0.05)

    def finish_killed(reason: str, detail: str, code: int, elapsed: float) -> int:
        kill_everything()
        survivors = confirm_dead()
        log(
            f"KILLED reason={reason} {detail} elapsed={elapsed:.2f}s "
            f"peakProcess={_mib(peak_process)} peakTree={_mib(peak_tree)}",
            always=True,
        )
        if survivors:
            log(
                f"cannot kill tree: pids={','.join(str(p) for p in sorted(survivors))} "
                f"survived SIGKILL -> exit {EXIT_WATCHER}",
                always=True,
            )
            return EXIT_WATCHER
        if code in (EXIT_MEMORY, EXIT_TIMEOUT):
            log(f"command killed: {'memory' if code == EXIT_MEMORY else 'timeout'} -> exit {code}", always=True)
        return code

    try:
        while True:
            elapsed = time.monotonic() - started
            # Expand before polling: once the root is reaped, its children
            # are reparented and no longer discoverable through its pid.
            memory, broken, discovery_ok = sample_tree()
            current = child.poll()
            if current is not None:
                root_rc = current
                tracked.discard(root)
                broken.discard(root)

            if root_rc is not None and not memory and not broken:
                break

            # Fail closed on an unobservable tree: alive but unmeasurable is
            # how an unbounded process hides, so it dies after the grace.
            # The named --tolerate-unobservable exemption keeps every
            # observable pid budget-bounded and the wall clock over the
            # whole tree, and lets the tree ride instead: the hosted Linux
            # runners' Chrome keeps one helper the /proc sampler cannot
            # read (runs 52073202576 pid 11118 and 52074289977 pid 10874
            # both died mid-suite on it), and the browser chain names the
            # exemption at the call site because a process the host shows
            # you opaquely is the host's guest, not a rogue workload.
            if broken or not discovery_ok or (root_rc is None and root not in memory):
                if args.tolerate_unobservable:
                    fresh = {p for p in broken if p not in tolerated_reported}
                    if fresh:
                        names = []
                        for pid in sorted(fresh):
                            label = str(pid)
                            try:
                                with open(f"/proc/{pid}/comm", "rb") as fh:
                                    label = f"{pid}={fh.read().decode('utf-8', 'replace').strip()}"
                            except OSError:
                                pass
                            names.append(label)
                        log(
                            f"unobservable pids={','.join(names) or str(root)} grace={grace:g}s "
                            f"tolerated by name at the call site",
                            always=True,
                        )
                        tolerated_reported |= fresh
                    unobservable_since = None
                elif unobservable_since is None:
                    unobservable_since = time.monotonic()
                elif time.monotonic() - unobservable_since >= grace:
                    return finish_killed(
                        "unobservable",
                        f"pids={','.join(str(p) for p in sorted(broken)) or str(root)} "
                        f"grace={grace:g}s",
                        EXIT_WATCHER,
                        elapsed,
                    )
            else:
                unobservable_since = None
                tolerated_reported.clear()

            if memory:
                worst_pid, worst = max(memory.items(), key=lambda item: item[1])
                total = sum(memory.values())
                peak_process = max(peak_process, worst)
                peak_tree = max(peak_tree, total)
                over_process = worst > process_limit
                over_tree = total > tree_limit
            else:
                worst_pid, worst, total = root, 0, 0
                over_process = over_tree = False
            # The wall clock fires even when a sample observes nothing.
            over_time = timeout > 0 and elapsed >= timeout
            if over_process or over_tree or over_time:
                # Refresh descendants and footprints once more so the
                # report names what was actually killed.
                try:
                    tracked.update(_descendants(sampler, set(tracked)))
                except SamplerError:
                    pass
                for pid in sorted(tracked):
                    try:
                        used = sampler.footprint(pid)
                    except SamplerError:
                        continue
                    if used:
                        memory[pid] = used
                total = sum(memory.values())
                peak_tree = max(peak_tree, total)
                peak_process = max(peak_process, max(memory.values(), default=0))
                if _stop_signal is not None:
                    reason, code, detail = "stopped-by-signal", 128 + _stop_signal, f"signal={_stop_signal}"
                elif over_process:
                    reason, code = "process-footprint", EXIT_MEMORY
                    detail = (
                        f"pid={worst_pid} process={_mib(memory.get(worst_pid, worst))} "
                        f"processLimit={_mib(process_limit)} tree={_mib(total)} treeLimit={_mib(tree_limit)}"
                    )
                elif over_tree:
                    reason, code = "tree-footprint", EXIT_MEMORY
                    detail = (
                        f"tree={_mib(total)} treeLimit={_mib(tree_limit)} peakProcess={_mib(worst)} "
                        f"processLimit={_mib(process_limit)} pids={','.join(str(p) for p in sorted(memory))}"
                    )
                else:
                    reason, code = "timeout", EXIT_TIMEOUT
                    detail = f"timeout={timeout:g}s"
                return finish_killed(reason, detail, code, elapsed)

            if _stop_signal is not None:
                return finish_killed(
                    "stopped-by-signal", f"signal={_stop_signal}", 128 + _stop_signal, elapsed
                )
            time.sleep(interval)
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)

    code = root_rc if root_rc is not None else 1
    if code < 0:
        rc = 128 + (-code)
        log(f"command terminated by {_status_text(code)} elapsed={time.monotonic() - started:.2f}s peakProcess={_mib(peak_process)} peakTree={_mib(peak_tree)}")
        return rc
    log(f"command exited code={code} elapsed={time.monotonic() - started:.2f}s peakProcess={_mib(peak_process)} peakTree={_mib(peak_tree)}")
    return code


# --------------------------------------------------------------- watch mode --


def _default_roots() -> list[str]:
    repo = Path(__file__).resolve().parent.parent
    candidates: list[Path] = [repo]
    worktrees = repo.parent / "worktrees"
    if worktrees.is_dir():
        candidates.append(worktrees)
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "worktree", "list", "--porcelain"],
            capture_output=True, text=True, timeout=3, check=False,
        ).stdout
        for line in out.splitlines():
            if line.startswith("worktree "):
                candidates.append(Path(line[len("worktree "):]))
    except (OSError, subprocess.SubprocessError):
        pass
    roots: list[str] = []
    for path in candidates:
        real = os.path.realpath(str(path))
        if os.path.isdir(real) and real not in roots:
            roots.append(real)
    return roots


def _tool_executable(path: str | None, roots: list[str]) -> bool:
    if not path:
        return False
    # proc_pidpath reports the framework executable's real name on macOS
    # (for example ".../Python.app/Contents/MacOS/Python" for python3).
    base = os.path.basename(path).lower()
    if base in TOOL_BASENAMES or base.startswith("python3.") or base.startswith("python2."):
        return True
    return _within(os.path.realpath(path), roots)


def watch(args) -> int:
    log = Logger(args.log, args.quiet)
    process_limit = args.process_mib * MIB
    tree_limit = args.tree_mib * MIB
    interval = args.interval
    roots = [os.path.realpath(str(p)) for p in args.root] if args.root else _default_roots()
    if not roots:
        print("memwatch: no existing roots to watch", file=sys.stderr)
        return EXIT_WATCHER
    try:
        sampler = Sampler()
    except Exception as exc:
        print(f"memwatch: cannot initialise memory sampler: {exc}", file=sys.stderr)
        return EXIT_WATCHER

    global _stop_signal
    _stop_signal = None
    signal.signal(signal.SIGINT, _on_stop_signal)
    signal.signal(signal.SIGTERM, _on_stop_signal)
    # Never let the safety net kill itself, its parent, or their group.
    protected = {os.getpid(), os.getppid()}
    try:
        protected_groups = {os.getpgid(0), os.getpgid(os.getppid())}
    except OSError:
        protected_groups = {os.getpgid(0)}
    log(
        f"watching roots={','.join(roots)} processLimit={_mib(process_limit)} treeLimit={_mib(tree_limit)} "
        f"interval={interval:g}s self={os.getpid()}"
    )
    recent: dict[int, float] = {}
    broken_sweeps = 0
    while _stop_signal is None:
        started = time.monotonic()
        try:
            pids = sampler.all_pids()
        except SamplerError as exc:
            # A safety net that cannot see the machine must say so, not spin.
            broken_sweeps += 1
            if broken_sweeps >= 100:
                log(f"cannot observe the machine ({exc}); stopping -> exit {EXIT_WATCHER}", always=True)
                return EXIT_WATCHER
            time.sleep(interval)
            continue
        broken_sweeps = 0
        footprints: dict[int, int] = {}
        eligible: dict[int, dict] = {}
        for pid in pids:
            if pid in protected:
                continue
            used = sampler.footprint(pid)
            if not used:
                continue
            footprints[pid] = used
            exe = sampler.path(pid)
            if not _tool_executable(exe, roots):
                continue
            cwd = sampler.cwd(pid)
            if not cwd or not _within(cwd, roots):
                continue
            try:
                pgid = os.getpgid(pid)
            except OSError:
                continue
            eligible[pid] = {"bytes": used, "pgid": pgid, "exe": exe, "cwd": cwd}
        if eligible:
            group_ids = {info["pgid"] for info in eligible.values()}
            group_total: dict[int, int] = {}
            group_members: dict[int, list[int]] = {}
            for pid, used in footprints.items():
                try:
                    pgid = os.getpgid(pid)
                except OSError:
                    continue
                if pgid in group_ids:
                    group_total[pgid] = group_total.get(pgid, 0) + used
                    group_members.setdefault(pgid, []).append(pid)

            events: list[tuple[str, int, int, int]] = []  # kind, pid, pgid, observed
            for pid, info in eligible.items():
                if info["bytes"] > process_limit and pid not in recent:
                    events.append(("process-footprint", pid, info["pgid"], info["bytes"]))
            for pgid, total in group_total.items():
                if total > tree_limit and not any(pid in recent for pid in group_members.get(pgid, [])):
                    representative = next(pid for pid, info in eligible.items() if info["pgid"] == pgid)
                    events.append(("tree-footprint", representative, pgid, total))

            killed_groups: set[int] = set()
            killed_pids: set[int] = set()
            for kind, pid, pgid, observed in events:
                if kind == "process-footprint":
                    detail = f"pid={pid} observed={_mib(observed)} limit={_mib(process_limit)}"
                else:
                    detail = f"pgid={pgid} observed={_mib(observed)} limit={_mib(tree_limit)}"
                # A group shared with the watcher or its parent is never
                # group-killed; only the offending subtree is.
                if pgid not in protected_groups:
                    if pgid not in killed_groups:
                        _kill_group(pgid)
                        killed_groups.add(pgid)
                    targets = set(group_members.get(pgid, [pid])) | {pid}
                    for target in targets:
                        _kill_pid(target)
                else:
                    targets = _descendants(sampler, {pid})
                    for target in targets:
                        _kill_pid(target)
                for target in targets:
                    killed_pids.add(target)
                    recent[target] = time.monotonic() + 3.0
                info = eligible.get(pid, {})
                log(
                    f"KILLED reason={kind} {detail} pgid={pgid} executable={info.get('exe', '?')} "
                    f"cwd={info.get('cwd', '?')}",
                    always=True,
                )
            if killed_pids:
                # Let the kernel reap and drop the killed footprints before
                # the next sample so one breach is one log line.
                time.sleep(min(0.05, interval))

        # Forget stale pid suppression (pids can be reused after death).
        now = time.monotonic()
        recent = {pid: until for pid, until in recent.items() if until > now}
        delay = interval - (time.monotonic() - started)
        if delay > 0 and _stop_signal is None:
            time.sleep(delay)

    log(f"stopped signal={_stop_signal}")
    return 0


# -------------------------------------------------------------------- CLI --


def _positive_int(text: str) -> int:
    try:
        value = int(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not an integer: {text}") from exc
    if value <= 0:
        raise argparse.ArgumentTypeError("must be greater than zero")
    return value


def _positive_float(text: str) -> float:
    try:
        value = float(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not a number: {text}") from exc
    if not value > 0 or value != value or value == float("inf"):
        raise argparse.ArgumentTypeError("must be a finite number greater than zero")
    return value


def _nonnegative_float(text: str) -> float:
    try:
        value = float(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not a number: {text}") from exc
    if value < 0 or value != value or value == float("inf"):
        raise argparse.ArgumentTypeError("must be a finite number >= 0")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="memwatch.py",
        description="Watch resident memory and SIGKILL commands that exceed their budget.",
        epilog=(
            "examples:\n"
            "  tools/memwatch.py run -- node tools/fuzz.mjs --mode all --start 9000002000 --seeds 100\n"
            "  tools/memwatch.py run --process-mib 1024 --tree-mib 2048 --timeout 300 -- pnpm test\n"
            "  tools/memwatch.py watch --log /tmp/rho-memwatch.log\n"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(dest="mode", required=True)

    runner = sub.add_parser("run", help="run and guard one command tree")
    runner.add_argument("--process-mib", type=_positive_int, default=DEFAULT_PROCESS_MIB, help="per-process ceiling (default %(default)s MiB)")
    runner.add_argument("--tree-mib", type=_positive_int, default=DEFAULT_TREE_MIB, help="whole command tree ceiling (default %(default)s MiB)")
    runner.add_argument("--interval", type=_positive_float, default=DEFAULT_INTERVAL, help="sampling interval in seconds (default %(default)s)")
    runner.add_argument("--observe-grace", type=_nonnegative_float, default=DEFAULT_OBSERVE_GRACE, help="how long a live-but-unobservable command tree is tolerated before the watchdog kills it and exits 125 (default %(default)s)")
    runner.add_argument("--tolerate-unobservable", action="store_true", help="named call-site exemption: log unobservable pids (budget and wall ceilings still enforced on everything observable) instead of killing the tree after the grace — for hosts whose browser keeps a helper /proc cannot read")
    runner.add_argument("--timeout", type=_nonnegative_float, default=0.0, help="wall-clock ceiling in seconds; 0 means none")
    runner.add_argument("--log", help="also append watchdog events to this file")
    runner.add_argument("--quiet", action="store_true", help="suppress start/normal-exit lines; breaches still print")
    runner.add_argument("command", nargs=argparse.REMAINDER, metavar="-- COMMAND [ARGS...]")

    daemon = sub.add_parser("watch", help="guard already-running commands in rho checkouts")
    daemon.add_argument("--root", action="append", help="watch commands whose cwd is under this directory (repeatable; default: all rho worktrees)")
    daemon.add_argument("--process-mib", type=_positive_int, default=DEFAULT_PROCESS_MIB, help="per-process ceiling (default %(default)s MiB)")
    daemon.add_argument("--tree-mib", type=_positive_int, default=DEFAULT_TREE_MIB, help="process-group ceiling (default %(default)s MiB)")
    daemon.add_argument("--interval", type=_positive_float, default=DEFAULT_INTERVAL, help="sampling interval in seconds (default %(default)s)")
    daemon.add_argument("--log", help="also append watchdog events to this file")
    daemon.add_argument("--quiet", action="store_true", help="suppress start/stop lines; breaches still print")

    parsed = parser.parse_args(argv)
    return run_command(parsed) if parsed.mode == "run" else watch(parsed)


if __name__ == "__main__":
    raise SystemExit(main())
