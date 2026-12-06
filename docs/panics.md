# rho's complete behavior boundary — the panic catalog

> The user-facing receipt of the language's core promise: **zero
> undefined behavior**. Every runtime violation in rho is a
> defined panic — one line on stderr, exit code 101 — and the
> table below is the COMPLETE list. If a program can make the
> toolchain do something not in this table (a raw trap, a silent
> miscompile, memory corruption), that is a defect, not a
> behavior. The law itself lives in
> [`spec/spec.md`](../spec/spec.md) §3; the suite that pins every
> row is §11's conformance map.

## The catalog (complete)

Every panic prints exactly `panic: <message>` on stderr and exits
101. Nothing else is a legal stop for a checked program.

| panic | when |
| --------------------- | ------------------------------------------- |
| `index out of bounds` | `s[i]` with `i >= len(s)` — slices, strings, and arrays |
| `slice out of bounds` | invalid `s[a..b]` or `s[a..=b]` bounds, including a closed upper bound at the target's maximum `usize` whose exclusive successor cannot be represented ([`spec/type-system.md`](../spec/type-system.md) §20; defect A9 tracks the current desugar bug) |
| `index out of range` | an integer at a [`spec/type-system.md`](../spec/type-system.md) §20 conversion seat (an index, a slice bound, a `make` count) is negative or cannot be represented by the target's `usize` — **landed 2026-11-28 (W.R19 C1)**; the retired `make count negative` spelling folded into this row |
| `division by zero` | `/0` and `%0`, comptime or runtime, signed or unsigned, on every road — both compilers' wasm seats, both native ISels, and the comptime fold answer the same message (the cross-road split the unsigned boot seat used to carry retired at A11's backend-guard landing, 2026-11-26) |
| `out of memory` | allocator growth failure |
| `stack overflow` | unbounded user recursion |
| `eq cycle` | default `==` met a strong reference cycle |
| `hash cycle` | default `hash` met a strong reference cycle |
| `unwrap on empty` | prelude `Option.get` / `Result.unwrap` on `None`/`Err`; `Option.expect(msg)` / `Result.expect(msg)` panic with the caller's message |
| `assertion failed` | prelude `assert(cond)` on a false condition |
| `assert_eq failed` | prelude `assert_eq(a, b)` on unequal operands |
| `the separator is empty` | a `std.text` splitter with an empty separator (`split`, `split_once`) |
| `the pattern is empty` | `std.text` `replace` with an empty pattern |
| `the span is out of bounds` | a `std.text` span argument outside the string (`at > to || to > len`) |
| `channel: the capacity is the ring's slot count — zero has no bounded meaning` | a `Channel` built with capacity 0 — the bounded ring's modulo would be undefined |
| `rand: random_get failed` | the host's `random_get` returned failure (std.rand's seat) |
| `time: clock_time_get failed` | the host's `clock_time_get` returned failure (std.time's seat) |
| `thread: spawn refused by host` | a spawn reached a host with no threads (the capability const prunes the path at compile time — this panic is the honesty backstop) |
| `thread: the spawn slot table is full` | a spawn into an exhausted 64-slot spawn table ([`spec/type-system.md`](../spec/type-system.md) §27) |
| `task: the live task table is full (64)` | a spawn into a runner whose 64 live-task table has no free slot (W.ulc cut 3 — the cap counts LIVE tasks, never a lifetime: slots recycle at join) |
| `task: stale join (the handle's generation is gone)` | a `std.task.join` on a handle whose slot's generation has moved under it — a recycled slot or an already-joined task (the handle word carries generation bits; a stale join refuses by name, never answers a stranger's death word) |
| `task: death outside a task` | `std.task.death` reached with no current task (main's own body) — the runner's honesty backstop; death is the task body's lawful tail |
| `task: joined a panicked task` | the typed `std.task` join (cut 4's `task_join_t`) on a row whose body died panicked — the death word's bit 63 marks the row DEAD-PANICKED, the runner continues past it, and the join refuses by name at its seat (the join site's frame in the print, exit 101 on the classic lane) |
| `task: the task fuel is spent` | a cooperative point (`std.task.yield`, the join's wait) with the `RHO_TASK_FUEL` budget burned to zero — the runner's per-task fuel seat reads 0 and the next yield refuses (unset is unlimited; the env lever is the forceable road, no fixture drives it) |
| `task: the typed task surface needs the runner's native roads` | the typed face's plain body reached — the wasm road (no runner there; a generic `T` has no dummy return, so the body's refusal is the named backstop); the native runner roads intercept at the lower and never run it |
| `task: the mailbox ring is full` | a `mailbox_send` into a mailbox whose value ring is at capacity — the bounded ring's cap backstop (W.ulc cut 6; the ring's cap word is the send kernel's own guard) |
| `task: the mailbox surface needs the runner's native roads` | a mailbox program's plain body reached on a road without the runner (the wasm/interp backstop, W.ulc cut 6's twin of the typed row above); the native runner roads intercept at the lower and never run it |
| `the runner is deadlocked (no ready task, no armed timer)` | the idle law found the ready ring empty, the timer wheel empty, and a waiter parked on a mailbox no live task can ever send — the deadlock-by-wait class retires by name at the idle scan (W.ulc cut 6, rc 101) |

## The boundary statements behind the table

**Stack overflow is a defined panic.** It is detected by the
executing rho runtime's own stack-exhaustion check — the
in-process interpreter caps call depth and reports the panic.
External wasm engines used as development harnesses surface the
same event as their native call-stack-exhausted trap; the
differential harness compares the event class for this one
panic, not the exit code. The safe subset never traps with a raw
`unreachable`.

**The cycle panics are the comparison walkers' own checks.**
Acyclic data — any depth, any sharing — always compares and
hashes: the walkers are iterative and never consume the call
stack. A cycle through compared struct references is the defined
stop. `weak` slots are never traversed, so the weak back-edge
pattern never meets these panics.

**Panics carry no formatted payloads.** The divergence
expression takes one string — compose the message yourself (the
register's never-list lawed formatted panics away; §9.3 of the
symbol-space register).

## Where every row is pinned

The binding index from rule to suite is
[`spec/spec.md`](../spec/spec.md) §11's conformance map. Every row
below names its existing anchors (C1's landing 2026-11-28 retired
the page's last pending row):

| row | pinned by |
| --- | --- |
| `index out of bounds` / `slice out of bounds` | `lang/array_*`, `strops/slicing`, the truncation fuzz leg (truncated sources stay defined) |
| maximum closed slice bound (defect A9) | `lang/slice_closed_max_test.rho` (`a[0..=m]`) and `lang/slice_closed_openlo_max_test.rho` (`a[..=m]`) — both pin exit 101 + stderr on the wrapped-increment shape (W.R19 A9, landed 2026-11-26) |
| `index out of range` | `lang/make_negative_test`, `lang/make_negative_var_test`, `lang/index_signed_test`, `lang/index_wide_test` (the 64-lane conversion, 2^32+k never reads k), and `diag/make_count_type_test`; C1 landed 2026-11-28 and the old pending row retires with its anchors in place |
| `division by zero` | `corpus/082_panic_div_test.rho` pins constant `/0`; the runtime matrix is pinned whole on every road — `lang/div_zero_signed_test.rho` (i64), `lang/div_zero_s32_test.rho` (i32), `lang/div_zero_unsigned_test.rho` (usize), `lang/div_zero_u64_test.rho` (u64), `lang/rem_zero_signed_test.rho` (i64), `lang/rem_zero_s32_test.rho` (i32), `lang/rem_zero_test.rho` (usize), `lang/rem_zero_u64_test.rho` (u64) for the guards, `lang/divmin_test.rho` + `lang/modmin_test.rho` for A10's defined MIN/-1 answers |
| `out of memory` | the allocator's own growth-failure stop; `corpus/095_heap_block_ceiling_test.rho` pins the single-block ceiling deterministically (the refusal fires up front, before any grow — cheap on every road), while the host's own memory ceiling stays unforceable |
| `stack overflow` | the interpreter's depth cap; `corpus/083_stack_overflow_test.rho` and the smoke batteries' recursion rows |
| `eq cycle` | `corpus/084_eq_cycle_test.rho` |
| `hash cycle` | `corpus/085_hash_cycle_test.rho` |
| `unwrap on empty` | `corpus/081_panic_unwrap_test.rho` — `Option.get` on `None` is the one-line law; `lang/panic_test` and the method-family rows (`lang/prelude_methods`) ride exit-0 or other pins and never asserted this message (the resolution check's first find, healed 2026-12-02) |
| `assertion failed` | `lang/assert_panic_test.rho` |
| `assert_eq failed` | `lang/assert_eq_panic_test.rho` |
| `the separator is empty` | `std/text_panic_test` |
| `the pattern is empty` | `std/text_pattern_panic_test.rho` |
| `the span is out of bounds` | `std/text_span_panic_test`, `std/text_span_panic2_test` |
| `channel: the capacity is the ring's slot count — zero has no bounded meaning` | `lang/sync_channel_cap0_test` |
| `rand: random_get failed` | the wasi host contract plus the seat's own guard (a failing host is not forceable deterministically) |
| `time: clock_time_get failed` | the wasi host contract plus the seat's own guard (same shape) |
| `thread: spawn refused by host` | the capability const's compile-time pruning plus the emission seat — the honesty backstop no fixture can reach |
| `thread: the spawn slot table is full` | `threads/spawn_slots_limit_test.rho` — deterministic (64 sequential spawn+join pairs ride the monotonic claim counter to the ceiling, the 65th birth refuses; no timing rides the verdict); the 64-slot table law itself is `spec/type-system.md` §27 |
| `task: the live task table is full (64)` | `libs/compiler/ulc_full.rho` (64 limbo tasks arm the table, the 65th spawn refuses) — judged by the ulc E2E fly (`tools/ulc_e2e_fly.sh`, gate leg 2b), five byte-stable runs each: the runner is the native mac road, no suite `// err:` pin can drive it (the prose-anchor reason in the tool carries the same words) |
| `task: stale join (the handle's generation is gone)` | `libs/compiler/ulc_stale_join.rho` (the recycled slot's old handle refuses) and `libs/compiler/ulc_join_once.rho` (the second join rides the same arm) — the same fly |
| `task: death outside a task` | `libs/compiler/ulc_death_outside.rho` (main calls `std.task.death` with no current task) — the same fly |
| `task: joined a panicked task` | `libs/compiler/ulc_panic_join.rho` (the body panics mid-run, the runner continues, the typed join refuses at its seat) — the same fly |
| `task: the task fuel is spent` | the `RHO_TASK_FUEL` env lever's own refusal at the cooperative points (the burn seat rides every yield; the seat's bytes are the battery's pins) — the env-lever class, no fly fixture rides it this cut |
| `task: the typed task surface needs the runner's native roads` | the wasm road's reach of the plain body (no runner there); the native roads intercept at the lower — the compile-time refusal on the proc lanes names the same truth |
| `task: the mailbox ring is full` | the ring's cap backstop — no standing fixture fills a mailbox this cut (the E2E drains as it goes; the cap word's bytes are the battery's pins) — the prose-anchor class, the reason in the tool carries the same words |
| `task: the mailbox surface needs the runner's native roads` | the wasm road's reach of a mailbox body (no runner there); the native roads intercept at the lower — the amd64 verb's compile-time refusal on the sleep/mailbox anchors names the same truth (the battery's road-gate row pins the text) |
| `the runner is deadlocked (no ready task, no armed timer)` | `libs/compiler/ulc_mb_dead.rho` (a waiter parked on a mailbox no live task can send, the wheel unarmed) — judged by the ulc E2E fly, five byte-stable runs: the runner is the native mac road, no suite `// err:` pin can drive it (the same fly class as the table's ulc rows) |

A current panic row without its anchor is a defect in this page —
the catalog and the map move in the same commit or neither moves. A
pending row must gain its anchors before its implementation is
recorded as landed.
