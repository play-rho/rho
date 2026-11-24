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
| `make count negative` | **Current behavior until W.R19 C1 lands**: `make([]T, n)` with `n < 0`, including a comptime-known negative |
| `index out of range` | **Pending W.R19 C1, not current behavior**: an integer at a [`spec/type-system.md`](../spec/type-system.md) §20 conversion seat is negative or cannot be represented by the target's `usize`; C1 retires `make count negative` in the same landing |
| `division by zero` | `/0`, `%0` on integers (A11 tracks self wasm's runtime zero-divisor guard gap; A10 separately tracks the signed-MIN lowering defects — [`TODO.md`](../TODO.md) W.R19; the comptime and native zero-divisor guards conform) |
| `out of memory` | allocator growth failure |
| `stack overflow` | unbounded user recursion |
| `eq cycle` | default `==` met a strong reference cycle |
| `hash cycle` | default `hash` met a strong reference cycle |
| `unwrap on empty` | prelude `Option.get` / `Result.unwrap` on `None`/`Err`; `Option.expect(msg)` / `Result.expect(msg)` panic with the caller's message |
| `the separator is empty` | a `std.text` splitter with an empty separator (`split`, `split_once`, `replace`'s empty pattern) |
| `thread: spawn refused by host` | a spawn reached a host with no threads (the capability const prunes the path at compile time — this panic is the honesty backstop) |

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
[`spec/spec.md`](../spec/spec.md) §11's conformance map. Current
rows below name existing anchors; the pending row names the fixture
set that must migrate before C1 may be called landed:

| row | pinned by |
| --- | --- |
| index/slice out of bounds | `lang/array_*`, `strops/slicing`, the truncation fuzz leg (truncated sources stay defined) |
| maximum closed slice bound (defect A9) | new exit-101/stderr regression required by TODO.md W.R19 A9; not currently present |
| make count negative | `lang/make_negative_test`, `lang/make_negative_var_test` |
| index out of range (pending C1) | current `make` anchors above plus `diag/make_count_type_test` and `diag/make_neg_unfit_test`; new conversion fixtures are registered and these anchors migrate at C1's landing |
| division by zero | `corpus/082_panic_div_test.rho` pins constant `/0`; there is no current `%0` or non-foldable runtime matrix. A11 owes signed/unsigned i32/i64 `/0` AND `%0` rows on every backend before this coverage claim is complete; A10 separately owns the signed-MIN value rows |
| unwrap on empty | `lang/panic_test` (the one-line law), the Option/Result method rows (`lang/prelude_methods`) |
| the std.text separator law | `std/text_panic_test` |
| stack overflow | the interpreter's depth cap; the smoke batteries' recursion rows |

A current panic row without its anchor is a defect in this page —
the catalog and the map move in the same commit or neither moves. A
pending row must gain its anchors before its implementation is
recorded as landed.
