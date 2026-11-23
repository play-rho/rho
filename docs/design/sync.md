# The synchronization surface — Mutex, RwLock, Channel (E2 design RFC)

**Status**: design RFC for E2's std surface, registered docs-first
(2026-11-13). The language seat became LAW the same day — the futex on
`Atomic` landed whole as `spec/type-system.md` §27-2 on both roads (the
wait/notify E2E + the lane refusals), and the user wait's OWN BOUND
landed in the same window (the 50ms law generalized from the join
protocol: a timeout folds true — false is the entry mismatch alone;
never a hang, at every seat). std.sync's cut 1 landed the API
table's unit-returning shape (2026-11-13; the value-returning `with[R]`
is deferred — registered on the method-level type parameter's emit
heal), and the futex backing landed 2026-11-14 (the hybrid acquire +
the per-slot-sequence ring). The acceptance table's seats
landed whole (every item below LANDED, item 4 closed with E2
2026-11-20). Current threads law is
`spec/type-system.md` §27 (Shared, Atomic, spawn/join). This document
designs the std API shape E2 names —
`Mutex[T]`, `RwLock[T]`, `Channel[T]` with ONE api shape on every road —
and the one language-seat addition it needs: the futex on `Atomic`.

## The futex seat (the only language change)

The threads profile's join protocol already waits and notifies through
the kernel's own futex tails (wasm `memory.wait/notify`; the same shape
the native roads will seat). User-level blocking needs the same two
operations on an atomic word:

```
a.wait(expect) -> bool     // bounded-parks while a.load() == expect
                           // (the join's own 50ms law); false ONLY on
                           // an entry mismatch — a timeout returns as
                           // a wake; the caller re-checks and retries
a.notify_all() -> ()       // wakes every waiter on this word
```

- `wait` takes the element's own type (a u32/i32 slot alone — the wait
  compares the whole 4-byte cell; the bool and wider integer lanes
  refuse by name), no managed values — the futex pair narrows §27-2's
  slot lanes to the 4-byte cell.
- The ABA discipline is the caller's: every blocking std wrapper rechecks
  its predicate after `wait` returns — `true` or `false` — and retries.
  `true` only means the wait ended; another thread may already have
  taken the state (the loop is the wrapper's, not the user's; the join
  protocol's own loop drops the result and re-tests). The wait is
  BOUNDED — the join's own 50ms law — so even a lost wake costs one
  timeout cycle, never a hang.
- Roads: wasm-threads maps to `memory.wait/notify` (the join protocol's
  tails, already emitted); the native roads map to their futex syscall
  when E2's native seat lands (carrying the same 50ms bound); a road
  without the threads profile
  REFUSES at build (the capability interlock, §27-3's shape — a wait on
  a single-threaded road is a deadlock by construction, the named
  refusal beats the hang).
- This is an additive method surface on a builtin type former: §27-2's
  list grows the two names; the never-list is untouched. Both
  compilers, one window.

## Mutex[T] — the guarded cell

```
Mutex.new(v: T) -> Mutex[T]
Mutex.with(mut self, f: fn(T))     // the landed shape (unit-returning)
Mutex.with[R](mut self, f: fn(mut T) -> R) -> R   // DEFERRED, registered
```

- The lock word is an `Atomic[u32]` (0 free, 1 held) beside the value.
- `with` acquires (cas spin, futex wait on contention), runs `f` with
  the guarded value, releases (store + notify_all). The LANDED shape
  returns unit; the value-returning `with[R]` is deferred (registered:
  a method with an own gparam refuses at emit until the heal). A named
  fn's `mut` param mutates the guarded value through the call-site
  convention (the type erases the mut, the call applies it); a closure
  literal reads. **There is no lock/unlock pair** — the scoped
  closure IS the guard; rho has no borrow checker to police a manual
  pair, and a leaked lock would be a silent deadlock class. The value
  never leaves the closure's parameter.
- `f` runs to completion (no early-exit puzzle: rho closures return
  whole); a panic inside `f` still releases (the release rides the
  frame's death path — the same law the allocator lock obeys).
- Reentrancy is a deadlock (documented, not detected: a recursive
  acquire would hang on the futex — the honest semantics for a
  non-reentrant lock).

## RwLock[T] — the reader/writer cell

```
RwLock.new(v: T) -> RwLock[T]
RwLock.read(mut self, f: fn(T))     // the landed shape (unit-returning)
RwLock.write(mut self, f: fn(T))    // the landed shape (unit-returning)
```

- One `Atomic[u32]` word: the high bit is the writer, the low 31 bits
  the reader count. `read` increments (cas loop, waits when a writer
  holds), `write` sets the bit (waits until readers drain), both notify
  on release. Writer preference on release (notify_all wakes both
  classes; each rechecks its predicate).
- The same scoped-closure law as `Mutex.with`: no manual pairs, the
  value stays inside. The `[R]`/`fn(mut T)` shapes defer with
  `Mutex.with[R]`.

## Channel[T] — the bounded MPMC queue

```
Channel.new(cap: usize, fill: T) -> Channel[T]
Channel.send(mut self, v: T) -> bool     // false only when CLOSED
Channel.recv(mut self) -> Option[T]      // None only when closed+empty
Channel.close(mut self)                  // wakes every waiter
```

- Bounded only: `cap` slots ring-buffered, every slot born `fill`
  (rho has no uninitialised unit — the mint needs a value); an
  unbounded queue is an
  allocator-under-lock story E2's allocator row owns separately.
- `send` blocks when full (futex on the slot's sequence word),
  returns false when closed (the value is dropped — the caller's +1
  moved in and dies); `recv` blocks when empty (futex on the same
  word), `Option.None` when closed and drained. Close wakes all
  waiters; the post-close law is total (send false, recv None).
- The ring's head/tail claim slot ORDER by fetch_add, and every cell
  carries its own sequence word — the PER-SLOT SEQUENCE LAW (Vyukov's
  bounded-queue shape, LANDED 2026-11-14): cell i's FREE marker for
  round s is `2s` (even) and its PUBLISH marker `2s+1` (odd); the
  plain cell stores are safe under the sequence discipline alone.
  The parity split matters — the naive `s+1`/`s+cap` markers COLLIDE
  at cap 1, and the count-only ring (head/tail alone) races its
  claim/publish gap: a timing probe DROPPED a value through both
  (a receiver read a cell before its sender's plain store landed;
  a sender overwrote a cell its reader had claimed but not read).
  A count-only ring is a defect class, not an implementation
  choice.
- Iteration/fold over a channel is deliberately absent (a `for` over a
  live channel is an unbounded loop the type cannot express honestly);
  `recv` in a while loop with the closed check is the shape.

## The one-shape law

Every road answers the SAME method table — the wasm-threads road, the
native threads roads, and (for compile-only use) every other road: the
types exist everywhere, the blocking methods build everywhere the
futex seat builds, and a road without the capability refuses at BUILD
time by name (never a hang at run time). `// concurrent:` fixtures gate
which roads RUN the blocking paths.

## E2's remaining seats (not this document's)

- `thread_spawn/join` on the native roads (clone/futex syscall tails).
  The MAC road LANDED 2026-11-15 (E2 native cut 4 — the pthread seat
  over libSystem; the register's E2 row owns the record). The linux
  rows keep their clone/futex tails.
- The allocator lock's native seat (the rt files' single-threaded
  comments retire with it). LANDED 2026-11-15 (E2 native cut 3).
- The `// concurrent:` protocol's native lanes and §27's profile table
  amendment. LANDED 2026-11-15 (E2 native cut 5 — §27-7 names the mac
  lane's seats; §27-8 names the native lanes' marker law; the smoke's
  final-state rows are the verification).
- std.sync's native E2E: PART 1 LANDED 2026-11-15 (E2 native cut 5 —
  Mutex/RwLock/the Atomic flag handoff in the JOIN-FENCED discipline,
  native126; the RC LAW it seats: a fixture never touches one struct
  concurrently from two threads — the rc words are plain on every
  road, the contended twins ride the Shared native seat). THE CHANNEL
  TWIN LANDED 2026-11-16 (native127, the ring whole join-fenced; the
  heal it forced is THE PAIR-PARK LAW — the trampoline parks the
  spawn's pair box at its frame's [sp,#0x18] slot ACROSS the closure
  call: x19 is the generated code's own scratch, never a preservation
  seat, and the first flight's x19 park released whatever the closure
  left there — the live ring's data pointer, the v-1 corruption on
  cell 0; native128 is the engineered shape that pins it, and the
  allocator hardening landed with it is the register's own record).
  The channel's wrap law itself healed the same session (the recycle
  word, 9812b3b) — the wasm road carries the wrap whole.

## The native seat's shape (addendum, drafted 2026-11-15 after D2c cuts 2-4)

DRAFTED, then LANDED WHOLE by E2's native cuts 1-4 (2026-11-15) —
the addendum below is the record of the shape as it now stands in
the tree, with the pthread seat's own law seated by cut 4: the
spawn answers a small i32 SLOT HANDLE (the window band's 64-slot
table parks the full 64-bit pthread_t — darwin's is a 47-bit TCB
pointer, not a mach port), one spawn surface with the wasm road:

- **THE PER-THREAD WINDOW LAW is already proven.** D2c cut 2's thunk
  design — reload x27 from a __DATA cell per call, never trust the
  register across frames — is exactly the spawn law a native thread
  needs: a thread born on a fresh stack enters through a thunk-shaped
  trampoline (pthread's start-routine shape: one `void*` argument),
  which establishes its own x27 from the base cell BEFORE any module
  code runs. The initializer stores the cell once at load; every
  thread's entry reloads it. No per-thread re-mmap, no per-thread
  allocator state — ONE window, ONE heap, shared across threads (the
  allocator lock below is the whole cost of that sharing).
- **THE MAC ROAD SPAWNS THROUGH LIBSYSTEM, not raw syscalls.** Darwin
  has no clone(2); the sanctioned thread birth is `pthread_create` —
  and D2's C lane already imports from libSystem through the dylib and
  executable roads alike (`extern "C"` + the bind machinery, cuts 1-4).
  The spawn seat on mac is: `extern "C" "pthread_create"` /
  `pthread_join` over a trampoline the compiler emits beside the
  module's fns (the cut-2 thunk shape with the closure pair —
  `[fnidx, box]` — arriving as pthread's single `void*` argument; the
  wasm spawn protocol's own carrier is the same pair). Linux keeps the
  clone/futex tails (asm-generic, the registered shape).
- **THE FUTEX NATIVE TAIL** carries the same 50ms bound the wasm seat
  lawed: `a.wait` maps to `__ulock_wait` on mac (libSystem, the same
  lane) or `futex(FUTEX_WAIT_PRIVATE)` on linux; `notify_all` to
  `__ulock_wake`/`futex(WAKE)`. The ABA discipline is unchanged (the
  wrapper re-checks and retries; a lost wake costs one timeout cycle).
- **THE ALLOCATOR LOCK** is the one rt change: k.alloc/k.free's
  pop/push walks gain a spinlock (an Atomic[u32] in the window's band
  — the class heads' own guard), the wasm road keeping h4's existing
  lock shape. The "single-threaded child" comments in the rt files
  retire with it. The lock is held for the pop/push alone, never
  across user code.
- **The one-shape law holds**: `thread_spawn/join` answer identically
  on wasm-threads and native; `// concurrent:` gates which roads RUN;
  a road without the capability refuses at BUILD by name.

## Acceptance (the owning wave's rows)

1. The futex seat: LANDED 2026-11-13 — both compilers, §27-2 amended,
   the wait/notify E2E fixture under `// concurrent: wasi`
   (`tests/threads/futex_seat_test.rho`: the mismatch half, the
   cross-thread handoff, the final lines pinned; the lane refusals
   ride `futex_lane_refusal_test`, both roads); the wait's BOUND
   pinned by `tests/threads/futex_timeout_test.rho` (a no-notify
   wait returns true within the bound — never a hang).
2. `std.sync` with `Mutex`/`RwLock`/`Channel` whole: LANDED as the
   unit-returning subset — cut 1 (2026-11-13) the API table's landed
   shape above (`fn(T)` wrappers, `Channel.new(cap, fill)`; the
   value-returning `with[R]` deferred, registered); the futex backing
   (2026-11-14) the hybrid acquire + the per-slot-sequence ring (the
   count-only Channel's claim/publish race caught by its own probe
   and closed); the park lanes witnessed by the sync suite under
   `// concurrent: wasi`.
3. The deadlock refusal: LANDED — a wait on a capability-less road
   refuses by name at build (the D19 guard); the lane refusals fire
   identically both roads.
4. ~~OPEN (E2's native wave): the native seats (spawn/join, the
   allocator lock) land with the same fixtures per road.~~
   LANDED WHOLE — the wave closed with E2 (2026-11-20; the
   register's own record).
   [CUT 1 LANDED 2026-11-15: the atomic rmw family on the mac
   road — the LSE lane, both widths.
   CUT 2 LANDED the same day: the futex pair over the darwin
   ulock (raw svc through the rt band, the `!= 0` fold, the
   50ms bound in µs) — the mismatch and bound halves E2E; the
   cross-thread wake rides the pthread cut. The register's E2
   row owns the records.
   CUT 3 LANDED 2026-11-15: the allocator lock's native seat.
   CUT 4 LANDED 2026-11-15: the pthread spawn/join seat (the
   slot-handle law, the trampoline).
   CUT 5 LANDED 2026-11-15: the `// concurrent:` native lanes +
   std.sync's native E2E part 1.
   CUTS 6-9 LANDED 2026-11-19: the linux window whole (the
   real futex(2) pair, the lock-form rmw family, the
   clone(2) spawn/join, the ELF allocator seats).
   THE CHANNEL TWIN LANDED 2026-11-16 (native127/128, the
   pair-park law). ONE LATENCY DEFECT registered on this
   surface AFTER the close, found by W.ulc's profile
   (2026-11-23): the mac lane's `k.futex_wake` op word targets
   the wrong ulock queue — every cross-thread wake on mac pays
   the 50ms bound until the one-immediate fix lands (the
   ulc.find-a row, phase-w-production; the linux roads
   measured clean end to end).]
