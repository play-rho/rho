# User-level concurrency — the profile law (W.ulc, docs-first)

**Status**: design RFC for W.ulc (0.4.x), registered docs-first
(2026-11-23). The row's own registration law: the profile is
written BEFORE any code — "the scheduler shape decided by the
profile, not by fashion; registration only; nothing starts
before the profile row is green." This document IS the profile
row: the measurements (made 2026-11-23 on the release-candidate
tree, darwin 25.2 / arm64 / 12 physical cores, reproducible via
[`tools/ulc_probe_c.sh`](../../tools/ulc_probe_c.sh) — the host
cost classes and the wake-delivery legs — and
[`tools/ulc_probe_rho.sh`](../../tools/ulc_probe_rho.sh) — the
shipped seats on all four roads), the three seat finds the
profiling itself surfaced, and the five registered questions
answered. The CODE rows — the stack-switch seats, the runner,
the std surface — ride their own window after 0.4.0, and after
the P1 find's one-immediate fix (a prerequisite: every ulc
parking seat rides a WORKING wake).

## What landed threads are (the baseline this row builds on)

§27 (W.0.2.3h + E2) landed OS threads whole: `Shared[T]`/
`Atomic[T]` with the futex pair (`a.wait(expect)`/`a.notify_all()`
— the 4-byte cell alone, the 50ms BOUND law, the ABA discipline
where the wrapper re-checks and retries and a lost wake costs one
timeout cycle), `thread_spawn`/`thread_join` through the prelude
anchor, `std.sync`'s `Mutex`/`RwLock`/`Channel`
([`design/sync.md`](sync.md)), the capability interlock
(`have_threads` + `// concurrent:` markers), and the profile
table: wasm32-wasi refuses atomics; wasm32-wasi-threads seats
them over shared memory (the passive-segment + `memory.init`
prologue law); the native mac lane seats spawn/join through
libSystem `pthread_create`/`pthread_join` and the futex pair
over the darwin `__ulock`; the linux lanes seat the family over
raw `clone(2)`/`futex(2)` (LSE/LOCK rmw forms, the atomic bump).
Multithreaded programs sit outside the deterministic floor
(§27-8): interleaving is nondeterministic, verified by
repeat-run final-state invariants.

## The profile (measured, not asserted)

### The host cost classes — `tools/ulc_probe_c.sh`

| leg | cost | class |
| --- | --- | --- |
| plain call (the floor) | 1.2 ns | call |
| **one cooperative stack switch** (the complete AAPCS64 callee-saved park: x19–x28, fp, lr, d8–d15, sp — 21 words, 168 bytes; the D2d callback row's own law — park the WHOLE set, never a subset) | **6.6 ns** | call |
| `__ulock_wait` on an already-changed word (the cheapest futex-class op: entry + compare + return) | 100 ns | syscall |
| `pthread_create` + `pthread_join` (trivial body) | 12,157 ns | syscall+ |

The ratios the scheduler decision rides: a cooperative switch is
**~5.5× the plain call** and **~1/15 of the cheapest syscall**;
an OS-thread birth+death is **~1,850 cooperative switches**. A
task switch is in the call class, not the syscall class — that
is the whole economic case for user-level scheduling, and it is
the ONLY case the profile supports: everything heavier (a park,
a wake, a thread birth) is a syscall-class event.

### The shipped seats, end to end — the staged-mirror probes

Three one-file rho programs (spawn/join loops at N=1/60/60,
externally timed over 200 runs each, min-diff arithmetic; not
fixtures, no registered count), built through the self mirror
(`tools/self_mirror.sh --native`) on the mac lane — now
REPRODUCIBLE as [`tools/ulc_probe_rho.sh`](../../tools/ulc_probe_rho.sh)
(`--mac` default, `--docker` for both ELF roads, `--wasm` for
the threads road; the handoff row is the find-a fix's own
before/after pin):

- **spawn+join, trivial closure: ~94 µs end to end** — the pair
  mint, the `LDADDAL` slot claim, `pthread_create` through the
  module's stub, the trampoline, `pthread_join` through the
  stub. ~7.6× the raw host pthread number: the seat's own path
  is the cost, and it is syscall-class as expected.
- **cross-thread futex handoff (store+notify vs parked wait):
  ~50 ms** — NOT a cost class. It is the bound, and it is the
  P1 defect below: on this seat the wake does not land.

### The linux lanes and the wasm road, measured end to end

The same three probe shapes built for both ELF roads
(`self_mirror.sh --target=native-arm64|native-amd64`, the
extension this profile added) and run under alpine:3.20
containers, 200 runs per variant with the container's own
startup amortized into the diff (amd64 rides docker emulation
on this arm64 host — a ~2× penalty visible in its baseline;
the arm64-linux numbers are native). The wasm road rides BOOT
directly (`--target=wasm32-wasi-threads`, the one threads
target boot seats) under the external engine with `-S threads`
— a SPAWNING module imports `wasi::thread-spawn`, which only
the wasi-threads HOST defines (`-W threads` alone validates
but cannot instantiate; the non-spawning lang fixtures run
either way — spawn_leg's own recorded shape):

| lane | spawn+join | futex handoff |
| --- | --- | --- |
| arm64-linux | 35.0 µs | 37.4 µs |
| amd64-linux | 65.8 µs | 29.7 µs |
| wasm-threads | 34.9 µs | 40.1 µs |

The linux futex wakes DELIVER and the wasm engine wakes
DELIVER (`memory.notify` through the host) — every handoff
sits at the spawn+wake cost class, three orders of magnitude
under the mac lane's bound-bound handoff. Find A's exemption
for every road but mac is now measured, not inspected: the
real `futex(2)` pair on both ELF roads and the engine's
`memory.wait/notify` answer cross-thread wakes correctly end
to end. (All four roads reproduce via
`tools/ulc_probe_rho.sh --mac|--docker|--wasm`.)

### Find A (P1, registered): the mac wake-op word never wakes

`k.futex_wake` (rt_arm64_mac_sync) emits `movz x0, #258` — op
`0x102` = `UL_UNFAIR_LOCK | ULF_WAKE_ALL`. A waiter parked by
`k.futex_wait` sits in the **`UL_COMPARE_AND_WAIT`** queue (op
`1`). The wake targets a different queue: **it delivers
nothing.** Evidence, two independent roads:

1. The rho probe above: one handoff ≈ the full 50ms bound, with
   `wait` returning `true` — the timeout fold, not a wake.
2. The host experiment (now `ulc_probe_c.sh`'s `wake102`/
   `wake101` legs, the seat's own raw-svc shape — syscall
   515/516 with the arm64 class bits, plain op words):
   `wake102_ms 3001.0` (the full 3s bound; the waiter returns
   ETIMEDOUT(60), the wake returns 33) vs `wake101_ms 101.8`
   (the delivered wake, arriving after the waker's own 100ms
   sleep). `0x101` = `UL_COMPARE_AND_WAIT | ULF_WAKE_ALL` is
   the matching-queue word.

Blast radius: **correctness is intact** — the 50ms bound law
folds a timeout into `true`, the ABA loops re-check and retry,
and every `// concurrent:` fixture's real synchronization rides
`thread_join` (mac: `pthread_join`, which does not pass through
`k.futex_wake`). The fixtures are green through the timeout
path and cannot see the difference. But every BLOCKED wait
cycle on the mac lane — a contended `Mutex.with`, an empty
`Channel.recv`, a `join`-protocol gate — pays the full bound
until the fix. The linux lanes have no such class: their tail
is the real `futex(2)` pair `FUTEX_WAIT_PRIVATE(128)`/
`FUTEX_WAKE_PRIVATE(129)` on the same word — matching queues by
construction (rt_amd64_os cut 6a), and now MEASURED clean end
to end on both ELF roads (the table above: the handoff delivers
at the µs class).

**The fix is one immediate**: `movz x0, #258` → `#257` in
`k.futex_wake` (257 = 0x101). It sits in `libs/` — frozen until
the ring parks (the 2026-11-23 no-edits-during-flight law); the
row registers the fix + its pins for the park: the
`wake102`/`wake101` probe legs, plus a rho handoff-latency row
(20 handoffs under a budget the 50ms path cannot fit — red
today by measurement, landing with the fix, never before: no
known-failure markers, ever).

### Find B (registered, with credit): the spawn table is 64 births per process LIFETIME — the settled law, empirically confirmed, two pins missing

`k.thread_spawn` claims slots by `LDADDAL` on a monotonic
counter; `k.thread_join` masks the handle `&63`, loads the
pthread_t, joins — and never frees the slot. §27-7's "the 65th
spawn the defined panic" is implemented as the 65th spawn
EVER, not the 65th CONCURRENT: a program that spawns and joins
one thread at a time dies at the 65th birth. The probe hit the
defined panic mid-loop at exactly that point. **The lifetime
law is not a new find**: `spawn_slots_test`'s own comment
records "the counter never recycles, the settled protocol's own
law — a recycling redesign is a recorded reconsideration item,
not a defect" — the profile's contribution is the empirical
confirmation plus the two missing pins: (1) the OVER-limit
panic path (the fixture pins 60 sequential pairs WITHIN the
table; the 65th birth's defined panic itself is unpinned);
(2) no fixture runs more than ~3 LIVE threads (the concurrent
fan-out shape — the table's claim path under real contention).
The recycle redesign (clear-at-join + generation bits) is the
recorded reconsideration item, now scheduled with Find A's
post-park window; **the ulc handle law below recycles at join
by design** — the workload framing (task-shape programs need
thousands of births) is why it moves from reconsideration to
the ulc window's own law.

### Find C (registered prerequisite): `std.time` refuses on the mac native road

The mirror refused the first probe shape by name: "the
clock/os-seed, stat, and fs-write anchors ride the linux roads
alone (the mac road's raw-svc wall — E1's register)". The
profiling itself had to fall back to external timing. Any ulc
surface with timeouts, any future latency-sensitive std row on
mac, needs the clock anchor's mac seat (a `clock_gettime`
raw-svc row — darwin has it; E1's wall is a registration, not a
law of nature). Registered as a prerequisite of the ulc window,
not of the design below.

### The workload profile

rho's flagship program — the compiler — parallelizes by **fork**
(`native_fork`, the par lanes: process isolation gives
vintage-deterministic shards, crash isolation, and the measured
waves; the row's own law: process-parallel compilation STAYS
fork). No rho program today spawns more than a handful of
threads; the production mission (native tools: servers,
pipelines, request fan-out) is precisely the shape the landed
surface cannot serve: syscall-class births, a 64-lifetime cap,
and (until Find A lands) 50ms blocked cycles on mac. That is
the ulc niche: **many cheap, structured, mostly-parked units
inside one process** — where the switch is call-class and the
OS thread is not.

## Question 1 — the stack-switch primitives (all three native lanes)

One primitive per lane, emitted by the rt band beside the
existing seats, measured by this profile at 6.6ns:

- **arm64-mac and arm64-linux (one seat)**: park and load the
  complete AAPCS64 callee-saved set — x19–x28, fp(x29),
  lr(x30), d8–d15, sp — 21 slots, 168 bytes per context. The
  probe's `ctx_switch` is the reference shape (store-pair the
  park, `ldr`/`mov` the sp swap, load-pair the restore, `ret`
  to the loaded lr). The first switch fabricates the context:
  sp = the new stack top (16-aligned), lr = the task's
  trampoline entry. The NOINLINE law is load-bearing on the
  codegen side too: the switch must be a real call whose x30
  IS the resume address (an inlined switch parks the wrong link
  register — the probe's first draft wedged exactly there).
- **amd64-linux**: the SysV park — rbx, rbp, r12–r15, rsp
  (6 slots, 48 bytes) + the mxcsr/x87 control words stored
  once per stack birth (the lanes' fp discipline; the switch
  itself swaps the GP set alone).
- **The window law carries unchanged**: x27 (mac) / the FS/GS
  bases (linux ELF) are per-THREAD, reloaded from the base cell
  by the existing thunk law — a task switch happens INSIDE one
  thread and never touches the window; ONE window, ONE heap
  per thread, exactly as the pthread seat already lawed.
- **The frame-chain law (N1.d1)**: the trampoline seeds
  fp = 0; a task's stack roots its own walkable chain; the
  panic backtrace walks to the task root, prints the task
  boundary, and stops. A switched stack is a first-class stack
  for every existing walker (backtrace, DWARF line tables,
  lldb by name).

## Question 2 — the scheduler shape (decided by the profile)

**DECIDED: a cooperative, deterministic, single-runner-per-thread
scheduler.** Tasks yield explicitly (`task.yield()`) and at the
parking seats (the ulc-aware channel receive, the timer seat);
the ready queue is FIFO; one runner per OS thread; tasks are
THREAD-AFFINE (like `weak` — passing a task handle across a
spawn boundary is a compile error, the same law).

Work-stealing is REJECTED for this window, by the profile:

| | cooperative 1:1 per thread | work-stealing M:N |
| --- | --- | --- |
| multicore scaling | via OS threads (landed, native_fork for the compile lanes) | via migration — buys nothing the OS thread does not already give |
| interleaving | deterministic at yield points — repeat-run stable, canary-compatible | nondeterministic even at yield points (the stealer) |
| task affinity | tasks thread-affine; plain rc words stay plain (the §27-8 discipline unchanged) | migration breaks `weak`'s affinity law and puts plain rc words in motion |
| the switch | 6.6ns, measured | the same switch + a global deque under contention (syscall-class under load) |
| cost | the landed seats + ~200 lines of runner | a memory-model-correct deque + stealer wakeup path |

The mission decides it: deterministic compilation and a
zero-surprise language are the product; nondeterministic
interleaving is §27-8's already-registered exception for OS
threads, and it will not be extended to the CHEAP concurrency
primitive. The revisit condition (registered, not now): a
profile row showing a real rho program where M:N beats
per-thread cooperative by the measured margin, on a workload
the OS-thread road cannot express.

## Question 3 — the RC kernel interaction table (a switch point is NOT a release point; a task DEATH is)

The registered phrase demanded the table; the honest answer has
one release point, and it is not the switch:

| event | RC kernel action |
| --- | --- |
| task birth | the closure pair mint rides the existing **+1-move law** (the spawn protocol's own carrier — no new rc traffic) |
| a switch (yield/park/resume) | **none** — the parked task's stack IS its root set; every live handle stays live; no implicit release, no compiler-inserted traffic at switch points |
| task completion | the death tail (the frame-death path) runs the task frame's drops and releases ON THE TASK'S OWN STACK before the final switch away — the completion is the release point |
| panic in a task | the panic prints the frame chain (the frame-chain law above), the task dies defined, its death tail runs, the RUNNER continues — no unwinding across a switch, ever |
| `weak` in a task | thread-affine (§27-3): created, used, and died on the one runner |
| the allocator | one heap per thread under the existing allocator lock (mac spin / linux atomic bump) — no per-task heaps in this window |
| cross-TASK shared state | tasks on one runner share the thread: plain rc words are safe (the join-fenced discipline, intra-thread); cross-THREAD stays `Shared[T]` |
| parked-task retention | a parked task pins its reachable graph until it dies or resumes — cycles across parked tasks are the `weak` cycle-breakers' class (registered, documented, not new) |

## Question 4 — the fuel law's native-lane answer

The interpreted roads ride engine fuel (`RHO_FUEL` — the wasm
trap the ring flight itself died on; the wasm lane's budget is
the engine's). The native lanes have no interpreter loop and
claim no fuel. The ulc answer keeps that honesty:

- **Yield points are the only scheduling points.** A task that
  never yields starves its siblings on that runner — exactly
  the class a `while true {}` on the main thread already sits
  in: the language's no-hang floor is `tools/loop_audit.py` and
  the defined-panic discipline, not preemption. No preemption
  claim is made for ulc, anywhere, on any road.
- **`RHO_TASK_FUEL` (the test seat)**: an optional per-task
  budget counted at yield points — the `testrun` fuel
  precedent's shape (env knob, unset keeps the default, the
  budget's own trap a defined panic `task: budget exhausted`).
  Its granularity is the yield point: a task that burns
  unboundedly BETWEEN yields is the loop class above, caught by
  loop_audit, never by this knob. The table is stated, not
  oversold.

## Question 5 — the fork-par compile lanes (stays fork; ulc is for programs)

The compiler's parallelism remains process-parallel
(`native_fork`, the par lanes' park files and waves): process
isolation is what makes each shard's vintage deterministic and
a crashed worker cheap — the ring's own certification logic
depends on that shape. ulc is for PROGRAMS, lands in std + the
rt band, and the compiler never rides it internally. No
retrofit row is registered, in either direction.

## The wasm road's answer

`wasm32-wasi-threads` REFUSES ulc by name at build — the
capability interlock's own shape. There is no
engine-independent stack switch in wasm (the engine owns the
stack; no inline asm; a CPS transform is a different language
shape, not a seat). The wasm road's structured concurrency is
OS threads over wasi-threads, full stop. One API shape on every
road that SEATS it; a road without the capability refuses at
BUILD by name, never a hang at run — the one-shape law.

## The surface sketch (registered here, spec law only at its own window)

> **Superseded whole by
> [`ulc-surface.md`](ulc-surface.md)** (session 188, same
> window): the surface RFC settles every open point below —
> `Task[T]` is GENERIC (results ride the join), the panic and
> stack laws, the structured exit, the refusal matrix's
> mechanism, and the Mailbox/timer seats. This sketch stays as
> the profile row's own record of what was decided THEN.

```
task.spawn(f) -> Task          // the closure pair mint; the handle RECYCLES at join
task.join(t: Task)             // frees the handle slot (Find B's lesson), joins once
task.yield()                   // the explicit switch point
task.count() -> usize          // live tasks on this runner (the honest introspection)
```

- **The handle law**: slots recycle at join (generation bits in
  the handle word — a stale join on a recycled slot refuses by
  name, the 64-lifetime shape of Find B is explicitly NOT
  carried over); the table is sized by the runner's own memory
  law, not by a magic 64; exhaustion is a LIVE-threads refusal,
  never a lifetime cap.
- **The blocking seats inside a task**: a `wait`/`Mutex.with`/
  `Channel.recv` park would park the RUNNER (the whole thread)
  — the deadlock-by-construction class. The 0.4.x law: the
  §27-2 blocking seats REFUSE INSIDE A TASK at build (the
  capability interlock's shape — the named refusal beats the
  hang); the ulc-aware forms (a channel receive that yields the
  runner, a timer seat) are the integration row of the ulc
  window, std-side, decided against THIS profile's numbers.
- The `// concurrent:` marker law extends unchanged: ulc
  programs are repeat-run verified by final state; the
  deterministic-interleaving property (yield-point
  determinism on one runner) is what makes most ulc tests
  CANARY-eligible — the scheduler row's own gift to the
  evidence line.
- **The symbol-space row**: 0.4.0's syntax close means the
  names above (`task` the module, `Task` the type, its
  methods) are NOT free — the ulc window's first spec act is
  `spec/syntax.md` §9 rows for every name it adds (the
  register's own anti-relapse anchor; the docs-consistency
  gate leg refuses grammar growth without them).

## Acceptance (the profile row's green condition — met by this document)

1. The five registered questions answered docs-first: this
   document, sections above. ✔
2. The measurements reproducible: `tools/ulc_probe_c.sh` (the
   host cost classes + the wake-delivery legs); the rho probes'
   method recorded (staged mirror, external min-diff timing —
   until Find C's clock seat lands). ✔
3. The seat finds registered with pins and owners: Find A
   (the mac wake word — one immediate, post-park, the probe
   legs + a handoff-latency row landing WITH the fix), Find B
   (the 64-lifetime table — the recycle row, same window),
   Find C (the mac clock anchor — the ulc window's
   prerequisite). ✔
4. No code before its window: nothing in this row touches
   `libs/` or `std/` while the release ring is in flight; the
   ulc window itself opens after 0.4.0's release cut. ✔

**The profile row is GREEN. The code rows (the three seats, the
runner, the std surface, the Find A/B/C fixes) are registered
below in the phase file and ride the post-0.4.0 window, Find A
first — every ulc parking seat rides a working wake.**
