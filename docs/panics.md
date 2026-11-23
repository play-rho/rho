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
| `index out of bounds` | `s[i]` with `i >= len(s)` — slices, strings, arrays; the same law for `s[a..b]` slices (`slice out of bounds`) |
| `index out of range` | an integer at a [`spec/type-system.md`](../spec/type-system.md) §20 conversion seat is negative or cannot be represented by the target's `usize`; comptime-known values panic here too |
| `division by zero` | `/0`, `%0` on integers |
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
[`spec/spec.md`](../spec/spec.md) §11's conformance map — a rule
whose test does not exist is a rule not implemented. Highlights
of the panic rows' anchors:

| row | pinned by |
| --- | --- |
| index/slice out of bounds | `lang/array_*`, `strops/slicing`, the truncation fuzz leg (truncated sources stay defined) |
| index out of range | `lang/make_count` and the index/slice lane rows, with expectations migrated under W.R19 C1 |
| division by zero | `lang` operator rows; the differential corpus compares the panic class across all four roads |
| unwrap on empty | `lang/panic_test` (the one-line law), the Option/Result method rows (`lang/prelude_methods`) |
| the std.text separator law | `std/text_panic_test` |
| stack overflow | the interpreter's depth cap; the smoke batteries' recursion rows |

A panic row without its anchor is a defect in this page — the
catalog and the map move in the same commit or neither moves.
