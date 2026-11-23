# User-level concurrency — the std surface (W.ulc's code-row RFC)

**Status**: design RFC for the ulc CODE rows (0.4.x), the sequel
to [`design/ulc.md`](ulc.md) — the profile row, GREEN 2026-11-23.
Everything here inherits the profile's decided laws unchanged
(cooperative, deterministic, single-runner-per-thread,
thread-affine tasks; a switch is not a release point, a task
death is; yield points are the only scheduling points; the
compile lanes stay fork; wasm refuses ulc by name). This
document settles what the sketch left open — the `Task[T]`
result law, panic surfacing, the per-task stack law, the runner's
exit protocol, the refusal matrix's mechanism, the ulc-aware
seats' shapes, and the symbol-space rows — so the post-0.4.0
window opens with the surface argued, not sketched. Spec law only
at that window's own cuts: this file is an RFC under
[`docs/evolution.md`](../evolution.md), not law.

## The task type — `Task[T]`, results plumbed through the join

The profile's sketch had a bare `Task`; the decided surface is
generic, because structured concurrency's whole value is the
join returning the body's value, and rho's closure mint already
carries the type:

```
use std.task;

task.spawn(f: fn() -> T) -> Task[T]   // the closure pair mint (+1-move)
task.join(t: Task[T]) -> T            // joins ONCE; frees the slot
task.yield()                          // the explicit switch point
task.count() -> usize                 // live tasks on this runner
```

- **The result cell** is a slot in the task's own frame, written
  by the death tail (which runs ON the task's stack, per the RC
  table) and moved out by the join — one move, no extra rc
  traffic: the +1 the mint paid is the +1 the join's move
  consumes, exactly the spawn protocol's own carrier law.
- **`T` has no bound**: any owned value crosses; the frame's
  drops for the task's own locals run in the death tail, the
  result slot alone survives to the join (the slot is the frame's
  one deferred-death field — the same shape a closure capture
  cell already has).
- **The handle law** (the profile's wording, executed): slots
  recycle AT JOIN — the handle word is `generation << 6 | slot`
  (64 slots per table page; the table grows by pages, no magic
  64 cap on live tasks); a join on a recycled or never-live
  handle is a defined panic by name (`task: stale handle`),
  never a wrong-task join. Exhaustion is a live-threads refusal
  (`task: table full`), a memory-law event, never a lifetime cap
  — Find B's lesson made law.
- **A double join is the stale-handle class**: the first join
  frees the slot; the second sees the bumped generation and
  panics with the same name. (Runtime-refused, not
  compile-refused: the language has no move-analysis escape
  hatch and none is added.)

## Panic in a task — printed at the death, surfaced at the join

The RC table already decided the mechanics: the panic prints the
task's own frame chain (the trampoline seeds fp = 0; the walker
stops at the task root and prints the boundary), the death tail
runs, the RUNNER continues. What was open is what the JOIN sees.
rho has no catch; a panicked task's result slot never fills; a
join that blocked on it would hang — the exact class the
refusal matrix exists to kill. The law:

**Joining a task that died of panic is a defined panic at the
join seat** — message `panic: task: joined a panicked task` —
exit 101, the join site's own frame in the print (the task's
frames were already printed at its death; the runner does not
reprint them). Deterministic, defined, and honest: the program's
bug is surfaced where the program asked for the value, not
swallowed, not hung. The fixture family pins all three shapes
(healthy join returns the value; panicked-task join panics at
the join; the runner continues past both).

## The per-task stack — the same overflow law, one limit word per task

`spec.md`'s panic catalog already law stack overflow as a
**defined panic** detected by the executing runtime's own
stack-exhaustion check (the interpreter's call cap; the native
lanes' limit check). Per-task stacks extend the SAME law, not a
new one:

- A task stack is allocated from the thread's heap by the
  existing class ladder (default 256 KiB, `RHO_TASK_STACK` the
  test knob, the `testrun` precedent: env override, unset keeps
  the default; allocation failure is the OOM panic).
- The task's context block — the same 168-byte AAPCS64 park the
  switch owns — carries the stack's LIMIT word beside its base.
  The switch loads sp AND publishes the limit into the thread's
  window cell (the existing per-thread window, x27 / the ELF
  bases — the runtime's exhaustion check reads it from there,
  one indirection, no new register convention). The main task's
  limit is seeded at runner start; every task inherits the
  check for free because the check is the runtime's, per
  current-stack, not per call site.
- Overflow inside a task is therefore the catalog's own panic
  (`panic: stack overflow`, exit 101) with the task's frame
  chain in the print — the death tail cannot run past a blown
  stack (the runner reclaims the stack page itself; the task's
  reachable graph is released by the runner's sweep of the
  table at join, the one place the RC table's "death tail"
  answer gains a fallback path, registered here as the
  blown-stack exception).

## The runner's exit protocol — main's return joins, in spawn order

No daemon class exists and none is added: abandonment is a leak
class (the RC table: a parked task pins its reachable graph), so
the runner's exit is structured. **When the main task returns,
the runner joins every live task in SPAWN ORDER** (the FIFO is
already the deterministic order), then parks itself; the
process's exit code is the main task's own return value —
UNLESS an implicit join surfaces a joined task's panic, and
then the exit is 101 at that join exactly as an explicit one
would be (one law, two seats; the exit code is the FIRST
panic's, joins in spawn order). A program that wants early
exit returns; a program that wants overlap spawns; neither
shape can strand a task. The `task.count()` introspection plus
the exit protocol's determinism make the whole lifecycle
canary-eligible (below).

## The refusal matrix — build-time, by call-graph reach

The profile's law: the §27-2 blocking seats refuse INSIDE A
TASK, the named refusal beating the hang. The mechanism:

- `task.spawn`'s closure is a **task body**; the checker marks
  it (the same seat the `// concurrent:` capability marker
  rides) and walks its call graph — any reach of
  `Atomic.wait`, `Mutex.with`, `RwLock.read`/`write`,
  `Channel.send`/`recv`, `thread_join`, or `thread_spawn`
  refuses at BUILD with the seat's name and the task body in
  the span (`task body cannot reach blocking seat 'Channel.recv'`
  — the interlock's own shape, the finder the deferred-five arc
  already proved on bounds reach).
- The walk is conservative and whole-program within the crate:
  a generic instantiated at both a task body and a plain call
  site is fine (the refusal is per REACH from a marked body,
  not per declaration); an `extern` or indirect seat the graph
  cannot see is the never-list's own honesty row, registered
  with the window's spec cut.
- **`thread_spawn` inside a task is refused with the rest** —
  mixing the two concurrency families in one body is the
  confusion class this window refuses whole; the revisit
  condition rides the same registration as work-stealing (a
  real program the refusal blocks, measured).

## The ulc-aware seats — `Mailbox[T]` and the timer, one runner, no locks

Cross-TASK communication on one runner needs no futex, no
`Shared`, no ABA discipline — the runner IS the serialization.
The seats are therefore their own shapes, not Channel variants:

```
task.Mailbox.new(cap: usize, fill: T) -> Mailbox[T]
Mailbox.send(mut self, v: T) -> bool     // false after close; yields when full
Mailbox.recv(mut self) -> Option[T]      // None after close+drain; yields when empty
Mailbox.close(mut self)
task.sleep_ns(n: u64)                    // yields until the deadline
```

- The buffer is a plain ring owned by the Mailbox (a struct
  ref like `Channel`'s, but its words are PLAIN — no atomics:
  single-runner cross-task access is intra-thread, the
  join-fenced discipline's own class). `send`/`recv` on a
  full/empty (not closed) mailbox YIELD — the task deschedules
  to the back of the FIFO and the runner advances its siblings;
  nothing spins. When EVERY task on the runner sits yielded on
  a mailbox, the RUNNER detects the quiescent cycle and panics
  defined (`task: all tasks parked`) — the bounded-answer law,
  no hang, ever.
- `Option`/`bool` mirror `Channel`'s own law exactly (close is
  the one-way drain: recv drains then returns None; send
  returns false) — one mental model across both families.
  **Close wakes the parked**: a `close` moves every task the
  mailbox has parked (senders waiting on full, receivers
  waiting on empty) to the ready queue at the close's own
  yield; each re-checks and answers its side of the law
  (send false, recv the drain-then-None sequence). No parked
  task outlives the mailbox's close — the quiescent-cycle
  panic below can never fire ON a closed mailbox.
- `Mailbox` is THREAD-AFFINE with the task family (passing one
  across a `thread_spawn` boundary is the `weak` affinity
  refusal, the same law); cross-THREAD coordination stays
  `std.sync.Channel` on `Shared` words — the two families do
  not mix by construction, and the refusal matrix above is
  what enforces it.
- `task.sleep_ns` is Find C's dependent (the mac clock anchor
  — the registered prerequisite): the timer wheel is the
  runner's own (a sorted-by-deadline side queue the yield path
  consults; on one runner it is a plain vector, no locks). Its
  determinism note: on ONE runner the wake order is
  deadline-then-FIFO, a pure function of the spawn/yield
  history.

## The symbol-space rows (the window's first spec act)

Per the register's anti-relapse anchor, every name the window
adds gets its `spec/syntax.md` §9 row at its own cut, and none
of them is on the never-list today:

| name | kind | row |
| --- | --- | --- |
| `task` | std module (`use std.task`) | §9.1 registered |
| `Task` | struct type (opaque handle, generic) | §9.1 registered |
| `Mailbox` | struct type (thread-affine) | §9.1 registered |
| `spawn`/`join`/`yield`/`count`/`sleep_ns` | `task` module + method names | §9.1 registered |

No keyword is added (`yield` is a METHOD name, not the
keyword-class token some languages burn; rho's grammar is
closed and stays closed). The never-list gains one row —
**preemptive scheduling is never** (`RHO_TASK_FUEL` is the test
seat, not a semantics) — so the profile's "no preemption claim,
anywhere, on any road" outlives the window.

## Determinism, the spec wording, and the evidence plan

The spec cut adds §27-9 (threads' own file, beside §27-8's OS
exception): **tasks on one runner interleave only at yield
points, and the interleaving is a pure function of the
program's spawn and yield history — repeat-run byte-identical
on every road that seats the family.** A ulc program on ONE
thread is therefore canary-eligible WITHOUT the `//`
`concurrent:` marker (the marker stays the gate for any program
that ALSO spawns OS threads); the `// tasks:` count row
registers the fixture convention (the runner's task count the
fixture promises, the repeat-run verifier's own expectation).

The evidence plan, per cut: the switch seats pin the
context-swap shape (a 2000-deep task chain, byte-identical
rebuilds); the runner pins the exit protocol and the
stale-handle/panic-join/blown-stack panics; the Mailbox pins
the drain law and the all-parked panic; the latency pins ride
Find A's fix commit (the profile's handoff row — red today by
measurement, never a known-failure marker); `loop_audit.py`
gains the yield-point row (a task body's unbounded
non-yielding loop is the `while true {}` class, refused by the
audit, not by fuel).

## The cut order (the registered order, one row added)

1. Find A's one immediate + its pins (the prerequisite: every
   ulc parking seat rides a working wake) and Find B's two
   pins; Find C's mac clock anchor.
2. The three switch seats (arm64-mac/linux one seat, amd64),
   context block + limit word, probe-pinned.
3. The runner: FIFO, birth/death tails, the exit protocol, the
   table with recycling handles.
4. The `Task[T]` surface: spawn/join/yield/count, the panic
   laws, `RHO_TASK_STACK`/`RHO_TASK_FUEL` knobs.
5. The refusal matrix (the checker's task-body reach walk).
6. `Mailbox[T]` + `sleep_ns` + the timer wheel.
7. The spec cuts: §27-9, the §9 rows, the never-list row —
   the window's first act landing LAST, when every name has
   its implementation, the register's own close-order law.
