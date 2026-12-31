# Real-time functions

`#[real_time]` states one law about a function: **the function, and
everything it calls, allocates nothing and grows nothing.** It is the
AudioWorklet scenario's check, spelled in the language: an audio callback
runs on the audio thread against a deadline budget, and one allocation — one
buffer growth, one string build — can blow the budget and drop the frame. A
marked function is the programmer's contract that the callback's work is pure
computation over storage someone else laid out; the checker proves the
contract or refuses it, before the program ever runs.

```rho
#[real_time]
fn renderFrame(mut out: Array[f32], inp: Array[f32], frames: i32) -> i32 {
  let mut i = 0;
  while i < frames {
    out[i] = inp[i] * 2;
    i += 1;
  }
  frames
}
```

The law is transitive and exact, not advisory: the checker walks every
function the marked one reaches — directly or through any chain of calls —
and refuses the FIRST allocating call it finds, located at the call site
inside the marked function, naming the allocating callee and the hops that
reach it (`E0308`). A clean proof compiles silently; the program carries no
runtime check, because there is nothing left to catch.

## What counts as allocating

The shapes the refusal names are exactly what the lowering builds a heap
object or grows storage for:

- a heap struct literal (a `value struct` is fine — its value is plain
  locals, never a heap object);
- a boxed enum variant (`Some(x)` over a heap payload; an inline enum's
  value is a group of scalars and is fine);
- an array, map or set construction — a literal or a `new` — and every
  growth of one (`push`, `insert`, `set`, `add`, `remove`, `clear`,
  `truncate`, `toArray`...);
- a closure environment, a fn value, a method value (`h.op` taken as a
  value), a variant constructor taken as a value — every spelling of a
  callable that carries an object; a real-time body names its callbacks as
  functions instead;
- a `dyn Trait` box (every upcast into a trait-object position);
- a string template (`"...${x}..."`), a string or `Bytes` concatenation, a
  substring, a chars array — everything that builds a new text or buffer;
- a `?` propagation (the failure path builds the failure variant);
- a variadic call whose gathered tail builds the rest array (the one-spread
  shape passes — the borrowing view builds nothing);
- the raw-memory grow primitive, and every call whose host side allocates:
  an `extern` is refused outright, because the proof cannot see the host;
- `String`/`Map`/`Set` methods that answer a new object (`keys`, `values`,
  `chars`, `histogram`, an Option-building `get`).

What stays clean: scalar arithmetic and comparisons, element reads and
in-bounds writes on an existing array or `Bytes`, lengths and raw byte/char
reads, static string literals, value structs, inline enums, the atomic
primitives (`std/atomic`), the raw memory loads and stores and the
allocation-statistics scalars (`std/memory`), printing bytes it is handed,
asserts and traps. A `for` over one array, `Bytes`, string or set reads live
and allocates nothing (the pinned no-snapshot law); the pair forms — a map's
entry pair, the two-sequence zip — refuse, because their per-element pair is
a heap tuple.

## What cannot be proven

Two shapes refuse by construction rather than by evidence:

- **An indirect call** — calling through a fn value — and **a dyn dispatch**.
  The callee is a runtime choice; no static proof can answer for every value
  the call could take.
- **An extern call.** The host side is outside the compiler's sight; a
  host that allocates in the callback would defeat the law silently.

Recursion is fine: a cycle of allocation-free functions converges in the
proof, and a cycle hung on one allocating member marks the whole component
dirty in one pass.

## The proof, and where it answers

The check runs over the checked bodies' resolution records — the same
records the lowering reads when it decides to emit an allocation — so the
answer "does this call allocate" is the one the compiled code keeps. The
analysis is bounded: one walk per function, one worklist pass over the call
graph, one chain walk per refusal. It runs whenever the program compiles
cleanly otherwise (a body that already failed has no trustworthy records),
and a generic function is proven where the module carries code — at its
instantiations; an uncalled template compiles to nothing and has no law to
keep.

The refusal is `E0308` (`rho --explain E0308`), and the compile carries it
at the first allocating call. The cure is in the message: make the refused
callee allocate nothing — compute into preallocated buffers, answer raw
words, spell callbacks as named functions — or drop the mark from a function
that legitimately allocates. A mark that states a law the body cannot keep
is the compiler's refusal to record, not a runtime trap to discover at
gigahertz.
