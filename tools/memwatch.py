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
      checkout — the main tree, the worktree folders inside and beside
      it, and every registered git worktree, re-discovered while it
      patrols so lanes can come and go underneath it — and kills any
      tool process or process group over budget.  Commands started
      through `run` are held to their own budgets instead: `run`
      publishes them under its pid in the checkout's
      tools/.memwatch-registry/ or in the checkout-root
      .memwatch-registry/ a lane's $RHO_MEMWATCH_REGISTRY names, for
      the command's lifetime, and the daemon consults every discovered
      checkout's registry in both shapes and defers to a registered
      tree — the run's own watchdog stays the only enforcer — falling
      back to these defaults for unregistered processes, stale records
      and unreadable registries.  Unregistered prey is judged only after
      it has been seen for the settle (--settle, one second): a run's
      wrapper is observable for the moments its interpreter takes to reach
      its record, and judged inside that window it is an unregistered
      member of its process group — the group's other unregistered
      members die with it.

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
import json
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
DEFAULT_SETTLE_S = 1.0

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

def _proc_status_footprint(status: str) -> int | None:
    """The footprint a Linux /proc/<pid>/status text answers, in bytes.

    VmRSS is the resident set. A task with no VmRSS line has no mm: a zombie
    (State Z — exited, waiting for its parent's reap) or a dead task (State
    X/x, on the kernels that still show one) is a readable process with an
    empty footprint, and the answer is zero — the answer proc_pid_rusage
    gives a zombie on macOS — never a missing observation. A reader that
    believes only VmRSS calls the zombie class unmeasurable, and the
    fail-closed law then kills the whole command tree after the grace (CI
    run 52087455417, both nodes: the outer watchdog killed the whole test
    batch on the zombie tools/memwatch.test.mjs spawns). Any other task
    without a VmRSS line (a kernel thread, a task caught between its exit
    and its status line's removal) stays None. A pure function of the
    status text, so its law is pinned on every host.
    """
    state = None
    for line in status.splitlines():
        if line.startswith("VmRSS:"):
            return int(line.split()[1]) * 1024
        if line.startswith("State:"):
            state = line.split()[1]
    return 0 if state in ("Z", "X", "x") else None


def _status_read_answer(read, pid: int) -> int | None:
    """Turn one /proc/<pid>/status read into the sampler's answer contract.

    The read races the process's exit: FileNotFoundError answers ENOENT and
    ProcessLookupError answers ESRCH, and both mean only that the pid is
    gone between the pid listing and the read — a vanished process is not
    an unmeasurable one (CI run 52189785041: the watch daemon died on the
    ESRCH its footprint read never expected, taking the coordination suite
    with it). A text that does not parse is a task caught mid-exit. All
    three answer None. Any other OSError means the host stopped letting us
    look, which stays SamplerError so `run` can fail closed on it. A pure
    function of the read's outcome, so the law is pinned on every host.
    """
    try:
        return _proc_status_footprint(read())
    except (FileNotFoundError, ProcessLookupError):
        return None  # the pid is gone — ENOENT or ESRCH
    except (ValueError, IndexError):
        return None  # a kernel thread or a just-exited race
    except OSError as exc:
        raise SamplerError(f"cannot read /proc/{pid}/status: {exc}") from exc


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
            except (FileNotFoundError, ProcessLookupError):
                return []  # the process is gone
            except OSError as exc:
                raise SamplerError(f"cannot list children of {pid}: {exc}") from exc
            return [int(x) for x in text.split()] if text else []

        def footprint(self, pid: int) -> int | None:
            # Zero is a real answer (a readable task with an empty footprint
            # — a zombie between exit and reap), not a missing one; only
            # None means the sampler could not see the pid.
            return _status_read_answer(lambda: Path(f"/proc/{pid}/status").read_text(), pid)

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


# ----------------------------------------------------------- budget registry --

# `run` publishes its budgets here for the command's lifetime so a
# patrolling `watch` daemon holds the registered tree to its own budgets
# instead of the daemon's.  Without the coordination, a resident daemon
# killed lanes' heavy legs whose locally named budgets were HIGHER than
# the daemon's, and could beat a run's own watchdog to a kill.  The
# registry is a hint set, never the enforcement itself: the run-mode
# watchdog stays the only killer of its tree, and every consult path
# fails safe toward daemon enforcement.
REGISTRY_DIRNAME = ".memwatch-registry"
REGISTRY_ENV = "RHO_MEMWATCH_REGISTRY"
REGISTRY_VERSION = 1
# The run watchdog kills within an interval or two of its wall deadline;
# only past the deadline plus this grace does a record stop shielding, so
# a daemon never double-enforces a run's last moments.
REGISTRY_EXPIRY_GRACE_S = 30.0
# Readers only prune records at least this old: a fresh file may have been
# atomically replaced behind the content that just failed validation.
REGISTRY_PRUNE_AGE_S = 60.0


def _registry_dir() -> Path:
    """Where this checkout's `run` publishes its record."""
    override = os.environ.get(REGISTRY_ENV)
    if override:
        return Path(override)
    return Path(__file__).resolve().parent / REGISTRY_DIRNAME


def _registry_dirs(roots: list[str]) -> list[str]:
    """Every registry a `watch` consults: each watched checkout's own
    registries in both shapes — the tools/ directory its `run` records
    beside the script, and the checkout root a lane's
    $RHO_MEMWATCH_REGISTRY=$PWD/.memwatch-registry names (the worktree
    lane the daemon used to miss) — plus the override, deduplicated."""
    candidates: list[str] = []
    override = os.environ.get(REGISTRY_ENV)
    if override:
        candidates.append(override)
    for root in roots:
        candidates.append(os.path.join(root, "tools", REGISTRY_DIRNAME))
        candidates.append(os.path.join(root, REGISTRY_DIRNAME))
    dirs: list[str] = []
    for candidate in candidates:
        real = os.path.realpath(candidate)
        if real not in dirs:
            dirs.append(real)
    return dirs


def _register_run(process_mib: int, tree_mib: int, timeout: float, argv: list[str]) -> Path | None:
    """Atomically publish this run's budgets under its own pid.

    Returns the record path, or None when the registry is unwritable —
    a run bounds its tree with or without a record; the record only
    tells a patrolling daemon to stay on its side.
    """
    started = time.time()
    record = {
        "version": REGISTRY_VERSION,
        "pid": os.getpid(),
        "interpreter": sys.executable,
        "process_mib": process_mib,
        "tree_mib": tree_mib,
        "timeout_s": timeout,
        "started": started,
        # 0 means no wall deadline; validity then rests on the root pid.
        "deadline": started + timeout if timeout > 0 else 0.0,
        # collapsed like the start log's command so daemon lines stay single-line
        "command": " ".join(" ".join(argv).split())[:240],
    }
    final = _registry_dir() / f"{os.getpid()}.json"
    # The temp name carries no .json suffix so a concurrent reader never
    # parses the half-written file; the rename is the publication.
    tmp = final.with_name(f"{final.name}.tmp-{time.time_ns()}")
    try:
        final.parent.mkdir(parents=True, exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(record, f)
        os.replace(tmp, final)
        return final
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return None


def _remove_record(path: Path | None) -> None:
    if path is None:
        return
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _program_family(path: str) -> str:
    """The interpreter kind a path names: python3.15, python3, and a
    framework's .../MacOS/Python are all 'python'.  Deliberately coarse —
    installations spell the same interpreter several ways, and a false
    'same' only leaves the shield up beneath a live root, while a false
    'different' silently reverts the coordination."""
    return os.path.basename(path).lower().rstrip("0123456789.")


def _record_shields(record, sampler, now: float) -> bool:
    """Would this record make a daemon defer to its run?

    A record shields only while it is whole (the expected shape), its
    wall deadline plus grace has not passed, its root pid is alive, and
    the pid was not reused by a different kind of program.  Anything
    else falls back to the daemon's own budgets — fail safe toward
    enforcement.
    """
    if not isinstance(record, dict) or record.get("version") != REGISTRY_VERSION:
        return False
    pid = record.get("pid")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return False
    deadline = record.get("deadline")
    if not isinstance(deadline, (int, float)) or isinstance(deadline, bool) or deadline < 0:
        return False
    if deadline and now > deadline + REGISTRY_EXPIRY_GRACE_S:
        return False
    if not _alive(pid):
        return False
    interpreter = record.get("interpreter")
    live = sampler.path(pid)
    if live and isinstance(interpreter, str) and interpreter:
        if _program_family(live) != _program_family(interpreter):
            return False  # the pid now belongs to a different program
    return True


def _prune_record(path: str, now: float) -> None:
    """Best-effort removal of a record no reader can honor again.  Fresh
    files are left alone: a concurrent run may have just replaced the
    bytes behind the content that failed validation."""
    try:
        if os.path.getmtime(path) > now - REGISTRY_PRUNE_AGE_S:
            return
        os.unlink(path)
    except OSError:
        pass


def _registered_runs(sampler, roots: list[str]) -> dict[int, dict]:
    """Live registered runs keyed by their root pid.

    Unreadable directories, unreadable files and corrupt JSON all degrade
    to 'no record': the daemon then enforces its own budgets exactly as
    before the registry existed.
    """
    now = time.time()
    runs: dict[int, dict] = {}
    for directory in _registry_dirs(roots):
        try:
            names = sorted(os.listdir(directory))
        except OSError:
            continue
        for name in names:
            if not name.endswith(".json"):
                continue
            path = os.path.join(directory, name)
            try:
                with open(path, "r", encoding="utf-8") as f:
                    record = json.load(f)
            except (OSError, ValueError):
                _prune_record(path, now)
                continue
            if _record_shields(record, sampler, now):
                runs.setdefault(record["pid"], record)
            elif isinstance(record, dict) and record.get("version") == REGISTRY_VERSION:
                _prune_record(path, now)
    return runs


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


def run_command(args, record_path: Path | None = None) -> int:
    argv = list(args.command)
    if argv and argv[0] == "--":
        argv = argv[1:]
    if not argv:
        print("memwatch: run needs a command after --", file=sys.stderr)
        return EXIT_WATCHER

    log = Logger(args.log, args.quiet)
    if record_path is None:
        log(
            "no budget registry record was written; a patrolling watch daemon"
            " may hold this tree to its own budgets instead of these",
            always=True,
        )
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
        f"interval={interval:g}s timeout={timeout_text} command={shown_command} "
        f"registry={record_path if record_path is not None else 'unwritten'}"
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

# The checkout set a daemon patrols is re-discovered at least this often,
# and within a sweep of any lane joining or leaving a scanned directory
# (see _dir_marks).  A cadence is the backstop for everything the marks
# cannot see — git-registered worktrees parked outside the scanned
# folders change through git's own bookkeeping; the sweep-time stat cost
# of the marks keeps the common case immediate.
WATCH_RESCAN_INTERVAL_S = 10.0


def _scan_dirs(explicit: list[str] | None) -> list[Path]:
    """The directories whose own members the checkout scan enumerates:
    the named roots when --root anchors the watch (a lane parks one
    level down), otherwise the repo's worktree folders — the one inside
    the repo and the one beside it — plus the main checkout's
    .git/worktrees bookkeeping, whose mtime tells that a registered
    worktree joined, moved or left wherever it parked.  Their mtimes are
    the cheap per-sweep tell; see _dir_marks."""
    if explicit is not None:
        return [Path(root) for root in explicit]
    repo = Path(__file__).resolve().parent.parent
    dirs = [repo.parent / "worktrees", repo / "worktrees"]
    git_dir = repo / ".git"
    if git_dir.is_dir():
        dirs.append(git_dir)
        dirs.append(git_dir / "worktrees")
    return dirs


def _dir_marks(dirs: list[Path]) -> dict[str, int]:
    """Each scanned directory's mtime in ns, when it exists.  Comparing
    one snapshot to the next is the per-sweep tell that a worktree lane
    appeared or went, so the checkout scan re-runs within a sweep of the
    change instead of at the next cadence tick — a lane that publishes
    its record the moment it exists must be discovered before the
    daemon's settle judges its wrapper unregistered.  A directory that
    cannot be stat'ed marks nothing; the rescan refreshes both the marks
    and the roots, so a stable change converges instead of looping."""
    marks: dict[str, int] = {}
    for path in dirs:
        real = os.path.realpath(str(path))
        try:
            marks[real] = os.stat(real).st_mtime_ns
        except OSError:
            continue
    return marks


def _git_worktree_paths(repo: Path) -> list[Path]:
    """Worktree checkout paths `git worktree list --porcelain` names,
    wherever they park — lanes live in the worktrees folders inside and
    beside the repo and anywhere else a lane chose.  A missing or
    failing git answers an empty list and the folder scans still carry
    the common layouts; a locked worktree lists like any other, and a
    deleted one fails the existence filter in _watch_roots."""
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "worktree", "list", "--porcelain"],
            capture_output=True, text=True, timeout=3, check=False,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [Path(line[len("worktree "):]) for line in out.splitlines() if line.startswith("worktree ")]


def _watch_roots(explicit: list[str] | None) -> list[str]:
    """The checkout directories to patrol right now.

    Without an explicit --root list: this repo, every first-level
    directory of its worktree folders, and every path `git worktree
    list` names.  With one: the named roots plus the checkout folders
    directly inside them.  The scan re-runs while the daemon patrols
    (WATCH_RESCAN_INTERVAL_S, or sooner when a scanned directory's
    members change), so a worktree lane created after the daemon
    started is watched and its registry consulted.  Only existing
    directories return — a deleted worktree drops out until it is
    back, and a scan that finds nothing changes nothing."""
    if explicit is not None:
        candidates: list[Path] = [Path(root) for root in explicit]
        for root in explicit:
            try:
                candidates.extend(p for p in sorted(Path(root).iterdir()) if p.is_dir())
            except OSError:
                continue
    else:
        repo = Path(__file__).resolve().parent.parent
        candidates = [repo]
        for container in (repo.parent / "worktrees", repo / "worktrees"):
            if container.is_dir():
                candidates.append(container)
                try:
                    candidates.extend(p for p in sorted(container.iterdir()) if p.is_dir())
                except OSError:
                    continue
        candidates.extend(_git_worktree_paths(repo))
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


def _log_deferred(
    log, quiet_until: dict[str, float], pid: int, kind: str, observed: int,
    shield: dict[int, int], runs: dict[int, dict], limit: int,
) -> None:
    """Say once per quiet window why the daemon is not killing a tree it
    would otherwise kill: a registered run holds it to its own budgets,
    and the run's watchdog is the enforcer there."""
    key = f"{pid}|{kind}"
    now = time.monotonic()
    if quiet_until.get(key, 0.0) > now:
        return
    quiet_until[key] = now + 60.0
    record = runs.get(shield.get(pid, 0), {})
    log(
        f"held reason={kind} pid={pid} observed={_mib(observed)} daemonLimit={_mib(limit)} "
        f"registeredRun pid={shield.get(pid, '?')} processMib={record.get('process_mib', '?')} "
        f"treeMib={record.get('tree_mib', '?')} command={record.get('command', '?')}"
    )


def watch(args) -> int:
    log = Logger(args.log, args.quiet)
    process_limit = args.process_mib * MIB
    tree_limit = args.tree_mib * MIB
    interval = args.interval
    settle = args.settle
    explicit = [str(p) for p in args.root] if args.root else None
    scan_dirs = _scan_dirs(explicit)
    roots = _watch_roots(explicit)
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
        f"interval={interval:g}s settle={settle:g}s self={os.getpid()} registries={','.join(_registry_dirs(roots)) or 'none'}"
    )
    marks = _dir_marks(scan_dirs)
    next_scan = time.monotonic() + WATCH_RESCAN_INTERVAL_S
    recent: dict[int, float] = {}
    deferred: dict[str, float] = {}
    # When each pid was first seen as prey (eligible and unregistered).
    unmet: dict[int, float] = {}
    broken_sweeps = 0
    while _stop_signal is None:
        started = time.monotonic()
        if started >= next_scan or _dir_marks(scan_dirs) != marks:
            fresh = _watch_roots(explicit)
            if fresh and set(fresh) != set(roots):
                added = sorted(set(fresh) - set(roots))
                removed = sorted(set(roots) - set(fresh))
                log(
                    "worktrees changed"
                    + (f" joined={','.join(added)}" if added else "")
                    + (f" left={','.join(removed)}" if removed else "")
                )
            if fresh:
                roots = fresh
            marks = _dir_marks(scan_dirs)
            next_scan = started + WATCH_RESCAN_INTERVAL_S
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
        footprints: dict[int, int] = {}
        eligible: dict[int, dict] = {}
        probed = 0
        unreadable = 0
        for pid in pids:
            if pid in protected:
                continue
            probed += 1
            try:
                used = sampler.footprint(pid)
            except SamplerError:
                # One pid the host would not show this sweep is not prey
                # this sweep; the next interval re-probes it. Only when
                # every probe failed is the daemon blind, and that is the
                # broken-sweep path below — a safety net that cannot see
                # the machine must say so, not spin.
                unreadable += 1
                continue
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
        if probed and unreadable == probed:
            # The same patience the pid-listing path applies: 100 blind
            # sweeps, then the named exit.
            broken_sweeps += 1
            if broken_sweeps >= 100:
                log(
                    f"cannot observe any process ({unreadable} unreadable of {probed});"
                    f" stopping -> exit {EXIT_WATCHER}",
                    always=True,
                )
                return EXIT_WATCHER
            time.sleep(interval)
            continue
        # At least one probe answered: the machine is visible again.
        broken_sweeps = 0
        unmet = {pid: seen for pid, seen in unmet.items() if pid in eligible}
        if eligible:
            # Registered runs are held to their own budgets: map every pid
            # that descends from a live record's root to that root.  The
            # genealogy, not the record alone, is what spares a pid — a
            # stale record can only ever shield a tree that is actually
            # running beneath its (live) root.
            runs = _registered_runs(sampler, roots)
            shield: dict[int, int] = {}
            for root_pid in runs:
                try:
                    descendants = _descendants(sampler, {root_pid})
                except SamplerError:
                    descendants = {root_pid}
                for pid in descendants:
                    shield.setdefault(pid, root_pid)

            # Prey the daemon has only just met is not judged yet: a run's
            # wrapper is observable for the moments its interpreter takes to
            # reach its record, and judged inside that window it is an
            # unregistered member of its process group — every other
            # unregistered member dies with it (CI run 52087455417 lost the
            # whole test batch to this very file's coordination test that
            # way). Prey must be seen unregistered for the settle before it
            # counts; a registered tree never waits.
            now = time.monotonic()
            prey = {pid for pid in eligible if pid not in shield}
            unmet = {pid: seen for pid, seen in unmet.items() if pid in prey}
            for pid in prey:
                unmet.setdefault(pid, now)
            settled = {pid for pid in prey if now - unmet[pid] >= settle}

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

            # kind, pid, pgid, observed, unregistered group members
            events: list[tuple[str, int, int, int, set[int]]] = []
            for pid, info in eligible.items():
                if info["bytes"] > process_limit and pid not in recent:
                    if pid in shield:
                        _log_deferred(log, deferred, pid, "process-footprint", info["bytes"], shield, runs, process_limit)
                        continue
                    if pid not in settled:
                        continue
                    events.append(("process-footprint", pid, info["pgid"], info["bytes"], set()))
            for pgid, total in group_total.items():
                if total > tree_limit and not any(pid in recent for pid in group_members.get(pgid, [])):
                    members = group_members.get(pgid, [])
                    unregistered = [p for p in members if p not in shield]
                    unregistered_total = sum(footprints.get(p, 0) for p in unregistered)
                    if unregistered_total > tree_limit:
                        representative = next((p for p in unregistered if p in settled), None)
                        if representative is not None:
                            events.append(
                                ("tree-footprint", representative, pgid, unregistered_total, set(unregistered))
                            )
                    else:
                        # The group's over-budget mass belongs entirely to
                        # registered runs: their watchdogs hold them to
                        # their own budgets, so the daemon stays its hand.
                        for p in members:
                            if p in shield and p in eligible:
                                _log_deferred(log, deferred, p, "tree-footprint", total, shield, runs, tree_limit)

            killed_groups: set[int] = set()
            killed_pids: set[int] = set()
            for kind, pid, pgid, observed, unregistered in events:
                if kind == "process-footprint":
                    detail = f"pid={pid} observed={_mib(observed)} limit={_mib(process_limit)}"
                else:
                    detail = f"pgid={pgid} observed={_mib(observed)} limit={_mib(tree_limit)}"
                members = set(group_members.get(pgid, [pid])) | {pid}
                shielded = members & shield.keys()
                seeds = set(unregistered) if unregistered else {pid}
                # A group shared with the watcher, its parent, or a
                # registered run is never group-killed; only the offending
                # unregistered subtree is.
                if pgid not in protected_groups and not shielded:
                    if pgid not in killed_groups:
                        _kill_group(pgid)
                        killed_groups.add(pgid)
                    targets = set(unregistered) if unregistered else members
                else:
                    targets = set()
                    for seed in seeds:
                        try:
                            targets |= _descendants(sampler, {seed})
                        except SamplerError:
                            targets.add(seed)
                    targets -= shield.keys()
                targets.discard(os.getpid())
                for target in targets:
                    _kill_pid(target)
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
        deferred = {key: until for key, until in deferred.items() if until > now}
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
            "  RHO_MEMWATCH_REGISTRY=/tmp/memwatch-reg tools/memwatch.py run --process-mib 6144 -- make test\n"
            "  tools/memwatch.py watch --log /tmp/rho-memwatch.log\n"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(dest="mode", required=True)

    runner = sub.add_parser(
        "run",
        help="run and guard one command tree",
        description=(
            "Run COMMAND in its own process group and SIGKILL the tree on the first"
            " budget breach.  The budgets are published under this process's pid in"
            " the checkout's tools/.memwatch-registry/ (override with"
            " $RHO_MEMWATCH_REGISTRY) for the command's lifetime, so a patrolling"
            " `watch` daemon holds this tree to these budgets instead of its own;"
            " the record is removed on exit, and stale records shield nothing."
        ),
    )
    runner.add_argument("--process-mib", type=_positive_int, default=DEFAULT_PROCESS_MIB, help="per-process ceiling (default %(default)s MiB)")
    runner.add_argument("--tree-mib", type=_positive_int, default=DEFAULT_TREE_MIB, help="whole command tree ceiling (default %(default)s MiB)")
    runner.add_argument("--interval", type=_positive_float, default=DEFAULT_INTERVAL, help="sampling interval in seconds (default %(default)s)")
    runner.add_argument("--observe-grace", type=_nonnegative_float, default=DEFAULT_OBSERVE_GRACE, help="how long a live-but-unobservable command tree is tolerated before the watchdog kills it and exits 125 (default %(default)s)")
    runner.add_argument("--tolerate-unobservable", action="store_true", help="named call-site exemption: log unobservable pids (budget and wall ceilings still enforced on everything observable) instead of killing the tree after the grace — for hosts whose browser keeps a helper /proc cannot read")
    runner.add_argument("--timeout", type=_nonnegative_float, default=0.0, help="wall-clock ceiling in seconds; 0 means none")
    runner.add_argument("--log", help="also append watchdog events to this file")
    runner.add_argument("--quiet", action="store_true", help="suppress start/normal-exit lines; breaches still print")
    runner.add_argument("command", nargs=argparse.REMAINDER, metavar="-- COMMAND [ARGS...]")

    daemon = sub.add_parser(
        "watch",
        help="guard already-running commands in rho checkouts",
        description=(
            "Patrol same-user tool processes whose cwd is a rho checkout and"
            " SIGKILL the ones over these budgets.  The checkout set — the repo,"
            " its worktree folders and every registered git worktree — is"
            " re-discovered while the daemon runs, so a worktree lane created"
            " after startup is watched and its registry honored within a rescan."
            "  A command tree started through `run` is exempt: its registry"
            " record (tools/.memwatch-registry/ or the checkout-root"
            " .memwatch-registry/ a lane's $RHO_MEMWATCH_REGISTRY names) holds"
            " its own budgets, its run watchdog is already enforcing them, and"
            " this daemon stays its hand — logging \"held\" instead of"
            ' "KILLED".  Only unregistered tool processes face these defaults;'
            " dead pids, expired wall deadlines and corrupt or unreadable"
            " records all fall back to them."
        ),
    )
    daemon.add_argument("--root", action="append", help="watch commands whose cwd is under this directory, together with the checkout folders directly inside it (repeatable; default: the repo, its worktree folders and every registered git worktree, re-scanned as lanes come and go)")
    daemon.add_argument("--process-mib", type=_positive_int, default=DEFAULT_PROCESS_MIB, help="per-process ceiling (default %(default)s MiB)")
    daemon.add_argument("--tree-mib", type=_positive_int, default=DEFAULT_TREE_MIB, help="process-group ceiling (default %(default)s MiB)")
    daemon.add_argument("--interval", type=_positive_float, default=DEFAULT_INTERVAL, help="sampling interval in seconds (default %(default)s)")
    daemon.add_argument("--settle", type=_nonnegative_float, default=DEFAULT_SETTLE_S, help="how long unregistered prey must have been observable before the daemon judges it (default %(default)ss): a run's wrapper is observable for the moments its interpreter takes to publish its record, and judged inside that window it is an unregistered member of its process group, whose other unregistered members die with it")
    daemon.add_argument("--log", help="also append watchdog events to this file")
    daemon.add_argument("--quiet", action="store_true", help="suppress start/stop lines; breaches still print")

    parsed = parser.parse_args(argv)
    if parsed.mode != "run":
        return watch(parsed)
    # Publish the budgets before the command exists: a daemon sampling the
    # first moments of a heavy command must already see the record.  The
    # finally removes it whatever way the run ends — including SIGKILL of
    # the command's children leaving early exits — and a run killed dead
    # without cleanup leaves a record its dead pid invalidates.
    argv_record = list(parsed.command)
    if argv_record and argv_record[0] == "--":
        argv_record = argv_record[1:]
    record = _register_run(parsed.process_mib, parsed.tree_mib, parsed.timeout, argv_record)
    try:
        return run_command(parsed, record)
    finally:
        _remove_record(record)


if __name__ == "__main__":
    raise SystemExit(main())
