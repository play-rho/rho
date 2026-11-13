# The synchronization surface — Mutex, RwLock, Channel (E2 design RFC)

**Status**: design RFC for E2's std surface, registered docs-first
(2026-11-13). Not law: it authorizes no implementation until the owning
rows land. Current threads law is `spec/type-system.md` §27 (Shared,
Atomic, spawn/join). This document designs the std API shape E2 names —
`Mutex[T]`, `RwLock[T]`, `Channel[T]` with ONE api shape on every road —
and the one language-seat addition it needs: the futex on `Atomic`.

## The futex seat (the only language change)

The threads profile's join protocol already waits and notifies through
the kernel's own futex tails (wasm `memory.wait/notify`; the same shape
the native roads will seat). User-level blocking needs the same two
operations on an atomic word:

```
a.wait(expect) -> bool     // blocks while a.load() == expect; false if
                           // the value differs at entry (the caller
                           // re-checks its condition and retries)
a.notify_all() -> ()       // wakes every waiter on this word
```

- `wait` takes the element's own type (an integer or bool slot), no
  managed values — §27-2's lane law unchanged.
- The ABA discipline is the caller's: every blocking std wrapper rechecks
  its predicate after a `false` return (the loop is the wrapper's, not
  the user's).
- Roads: wasm-threads maps to `memory.wait/notify` (the join protocol's
  tails, already emitted); the native roads map to their futex syscall
  when E2's native seat lands; a road without the threads profile
  REFUSES at build (the capability interlock, §27-3's shape — a wait on
  a single-threaded road is a deadlock by construction, the named
  refusal beats the hang).
- This is an additive method surface on a builtin type former: §27-2's
  list grows the two names; the never-list is untouched. Both
  compilers, one window.

## Mutex[T] — the guarded cell

```
Mutex.new(v: T) -> Mutex[T]
Mutex.with[R](mut self, f: fn(mut T) -> R) -> R
```

- The lock word is an `Atomic[u32]` (0 free, 1 held) beside the value.
- `with` acquires (cas spin, futex wait on contention), runs `f` with
  the guarded value as a mut borrow, releases (store + notify_all), and
  returns `f`'s value. **There is no lock/unlock pair** — the scoped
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
RwLock.read[R](mut self, f: fn(T) -> R) -> R
RwLock.write[R](mut self, f: fn(mut T) -> R) -> R
```

- One `Atomic[u32]` word: the high bit is the writer, the low 31 bits
  the reader count. `read` increments (cas loop, waits when a writer
  holds), `write` sets the bit (waits until readers drain), both notify
  on release. Writer preference on release (notify_all wakes both
  classes; each rechecks its predicate).
- The same scoped-closure law as `Mutex.with`: no manual pairs, the
  value stays inside.

## Channel[T] — the bounded MPMC queue

```
Channel.new(cap: usize) -> Channel[T]
Channel.send(mut self, v: T) -> bool     // false only when CLOSED
Channel.recv(mut self) -> Option[T]      // None only when closed+empty
Channel.close(mut self)                  // wakes every waiter
```

- Bounded only: `cap` slots ring-buffered; an unbounded queue is an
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
- The allocator lock's native seat (the rt files' single-threaded
  comments retire with it).
- The `// concurrent:` protocol's native lanes and §27's profile table
  amendment ride the implementation waves, each with its fixtures.

## Acceptance (the owning wave's rows)

1. The futex seat: both compilers, §27-2 amended, a wait/notify E2E
   fixture under `// concurrent: wasi` (two threads, a handoff, the
   final line pinned).
2. `std.sync` lands with `Mutex`/`RwLock`/`Channel` whole: the API
   table above verbatim; per-type fixtures (mutual exclusion under
   contention, reader parallelism accounting, the MPMC handoff, the
   closed-channel law) under `// concurrent: wasi`.
3. The deadlock refusal: a wait on a capability-less road refuses by
   name at build.
4. The native seats (spawn/join, the allocator lock) land under E2's
   native wave with the same fixtures per road.
