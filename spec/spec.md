# rho specification — memory, compilation, determinism, versions

The four documents together are the law: `syntax.md`,
`type-system.md`, `module-system.md`, and this one.

## 1. Memory model

### 1.1 RC + weak

Reference counting with weak references. Every heap block carries a
**24-byte header** `{rc, wrc, drop}`:

- `rc` — strong count. `rc → 0` runs the generated destructor
  (`drop`), which releases owned fields, then the block dies.
- `wrc` — weak count. While `wrc > 0` the (dead) header stays alive
  so weak references can observe death (`weak.get()` returns
  `?*T`).
- Managed values: `*T` (structs/enums behind pointers), `string`,
  `[]T` slices, `dyn Trait`. Integers, floats, bools, and inline
  structs/enums are unmanaged.

No garbage collector is ever promised; no borrow checking is ever
promised.

### 1.2 Zero UB is law

On the safe subset there is **no undefined behavior**. Every
violation is a defined panic: out-of-bounds index, arithmetic panic
(`/0`, `%0`), `?` misuse caught at compile time, stack overflow. The
only unsafe window is the `intrinsics.` namespace — reserved for the
prelude's own bit-level needs, never part of the public surface.

### 1.3 Zeroed allocations

`new` (and `make`, where a buffer is grown) yields **zeroed** memory:
every byte reads as 0 before it is written — including reused blocks
from the allocator. A constructor that does not initialize a field
reads 0 (for a pointer field that is the *non-null violation* case —
pointer fields must be initialized; see 1.5).

### 1.4 Counting = pure-local syntax insertion

Retains/releases are inserted mechanically:

- one **retain** per copy of a managed value into a longer-lived
  place (assignment, argument passing, field init, collection
  insert);
- one **release** per destruction of a managed value (scope exit,
  overwrite, container drop).

**Container ownership**: a container (struct/slice owning managed
fields) walks its elements only at the **rc==1 death check** — when
a block's rc drops to 1 and the last owning reference is destroyed,
the destructor walks elements and releases each. Redundant
retain/release pairs may be eliminated by the optimizer later; the
baseline semantics are exact.

### 1.5 Pointers

`*T` is non-null. A `new T { … }` must initialize every pointer-typed
field (leaving one zeroed is a compile error for `*T`/string/slice
fields); integer/float/bool fields may be left to read 0. `?T` is
`Option[T]`; there is no `null`.

## 2. Errors

- **panic = a programmer bug, process-fatal.** No catch, no recover,
  no unwinding machinery — ever. A panic prints one line to stderr
  (`panic: <message>`) and exits with code **101**. Panic messages
  are deterministic.
- **defer** runs on every scope exit path **except panic**.
- `Result[T, E]` / `Option[T]` + `?` are the only error channel. `?`
  propagates; `match` consumes.

## 3. Panic catalog (complete)

| panic                 | when                                        |
| --------------------- | ------------------------------------------- |
| `index out of bounds` | `s[i]` with `i >= len(s)`                   |
| `division by zero`    | `/0`, `%0` on integers                      |
| `stack overflow`      | unbounded recursion, cyclic `==`            |
| `unwrap on empty`     | prelude `Option.get()`-family on None       |

Stack overflow is a **defined panic** (exit 101, message `panic:
stack overflow`), detected via the wasm stack-exhaustion path; the
safe subset never traps with a raw wasm `unreachable`.

## 4. Operators and numbers

- Integers are two's complement and **wrap** on overflow.
  `MIN / -1 = MIN` (no trap); `/0` and `%0` panic. Shifts mask the
  shift count by the left operand's width (`1 << 33` on i32 shifts
  by 1).
- Floats are IEEE-754: `/0.0` = ±inf, `NaN != NaN`, no trapping.
  Float *literals* are held to the fit law — out of range is a
  compile error, never a silent inf.
- `&&`/`||` short-circuit; assignment is a statement.
- Comparisons on user types resolve through the operator traits
  (`type-system.md` §15); the never-compare list is locked.

## 5. Strings

- `string` is an immutable UTF-8 **byte slice**. `len`, indexing
  (`s[i]` yields `u8`), and slicing (`s[a:b]`) are byte-based; no
  built-in char abstraction (a utf-8 **package** may add code-point
  iteration). Slicing yields a **fresh owning slice** (the elements
  are copied; managed elements are retained per §1.4) — the source
  is never aliased, matching §11's everything-is-a-value law.
- `+` concatenates strings and never coerces (no `string + int`).
- `printf`/`eprintf`/`format`: literal format string, `{}`
  placeholders counted at **compile time** (mismatch = compile
  error); every value prints via its `to_str` (builtins have one;
  aggregates are not printable — passing a struct/enum/slice/
  Option/Result is a compile error).
- Triple-quoted strings are fully verbatim (`syntax.md` §2.5).
- Hot string building uses `[]u8` buffers; per-character string
  building is an anti-pattern the optimizer may fix later.

## 6. Build parameters

- Root-file consts are ordinary consts with **prelude status**:
  visible in every module; shadowing them is an error
  (`module-system.md` §9).
- `--set name=value` overrides any root const whose type has a text
  form: `bool`, all integer widths (`i8`…`u64`, `usize`), `f32`/
  `f64`, `string`. Values are range-checked; a refusal (unknown
  name, malformed value, out of range) exits with code **2** and a
  diagnostic.
- **Comptime folding**: conditions over comptime-known values (root
  consts, literals, folded expressions) fold at compile time. Only
  the live branch is checked and emitted; dead branches are skipped
  whole (parsed, not checked). `use` statements in dead branches are
  pruned (reachability prunes modules).

## 7. Compilation model

- **0.1.0 has exactly one backend: wasm32-wasi.** No native targets.
- **boot** — the seed compiler written in C. Arena-allocated,
  one-shot, implements every rule in these documents, emits wasm,
  and executes it in its own in-process interpreter (`rho run`,
  `rho test` never shell out). boot is the reference compiler; after
  0.1.0 it freezes with the language.
- **The self-hosted compiler** (`libs/compiler`) is written in rho,
  built by boot, graded **behaviorally** against boot across the
  whole corpus: same program → same stdout + exit.
- **Trust root = pure-source rebuild.** Every gate run rebuilds the
  seed from boot's C sources on the spot; a pinned `seed.wasm`
  canary must match byte-for-byte — inequality is a determinism
  alarm.
- Symbol policy: lib artifacts keep public names and minify
  internals; cli/app artifacts minify everything but `main`/
  `_start`; diagnostics never reference mangled names; `-g` keeps
  full names.

## 8. Determinism

- Same compiler + same version + same target + same input →
  **byte-identical output**: the wasm module, diagnostics, symbol
  order, folded constants — all of it. No timestamps, no hash-seed
  order, no environment-dependent behavior.
- Different backends / different compilers (boot vs self-hosted):
  bytes differ, **behavior must match** — stdout + exit code.
- Library containers have a deterministic, documented iteration
  order (std.collections).

## 9. Kernel boundary

The prelude holds **exactly the mechanism-required kernel**:

- `Option`/`Result` + `?` machinery,
- the operator traits `Eq`/`Ord`/`Hash` (+ `Self`),
- the `Show` trait + `to_str` family + variadic format sinks
  (printf/eprintf/format desugaring),
- panic/assert + hooks,
- allocator + rc glue,
- string primitives (concat, content equality),
- raw per-target syscall tails (fd_write/proc_exit; file io and args
  grow with std.io / the CLI, per the kernel-grows-only-with-a-
  mechanism law).

**The kernel grows only when a language mechanism grows.** Everything
else — collections, io (read_line lives in std.io, not the kernel),
json, utf-8 — is a package in `std/`.

## 10. Version policy

One version: **0.1.0**, tagged when the wasm self-hosting gate is
green. No intermediate numbers, no other tags, no evolution after
the freeze: this document set is the whole language. Post-0.1.0
growth is libraries (utf-8, collections, io, net, native backends as
std-library components) and tooling quality — never language
surface.

## 11. Conformance map — every rule → the suite that holds it

Suites live in `tests/` (directories of `.rho` cases with expected
stdout+exit, run through the full compiler; diagnostic cases carry
`// expect:` substrings and must fail). Every case names its law in a
`// spec: <doc> §<n>` anchor; a rule whose test does not exist is a
rule not implemented. The map fills in as the suites land (B9.x);

| rule | suite area |
| ---- | ---------- |
| S2.2 int literals, defaults | lang/literals |
| S2.3 float literal fit (refusals) | diag |
| S2.5 verbatim triple-quoted; exact escape set | multiline, lang/escapes |
| S4.1 bounds grammar; variadic placement | lang/generics, diag |
| S4.4 use one form / pub use four | modsys |
| S5 inner shadowing legal; same-scope rebind error | lang/shadow, diag |
| S5 labels; compound bitwise | lang/labels, lang/compound |
| S6.1 precedence table | lang/precedence |
| S7 pattern forms + exhaustiveness + guards | lang/match, diag |
| T1 consumer-typed literals | lang/literals |
| T2 const inference/pin; cross-module fold | lang/const, modsys |
| T3 `as` unified truncation | lang/as |
| T5 overload exact-match-unique | lang/overload, diag |
| T6 method visibility import-scoped | modsys |
| T8 bounds per instantiation | lang/generics |
| T9 `?T` sugar, non-null; no `null` | lang/option, diag |
| T10/§15 `==` law, Eq/Ord/Hash, never-list | eq |
| T12 `?` channel law | lang/qmark, diag |
| T14 mut view (stores, receivers, markers) | lang/mut, diag |
| §1 memory: rc/weak/zeroed/counting | corpus + lang/rc |
| §2/§3 panic catalog + exit codes | corpus + lang/panic |
| §4 wrap/MIN/shift-mask/IEEE | corpus + lang/arith |
| §5 strings byte semantics | strops |
| §6 --set face + folding/pruning | params |
| §7 wasm32-wasi only; in-process run | gate |
| §8 byte-identical determinism | gate (canary) |
| §9 kernel exact set | kernel audit test |
| §12 test protocol | the verb itself (self-hosted fixtures) |

## 12. The test protocol

Two test forms, one verb. **File tests** — a `*_test.rho` file is a
program: `fn main` runs, exit 0 passes; `// out:` lines pin stdout
byte-for-byte, `// exit:` pins the exit code, `// set:` feeds build
parameters. **Test blocks** — a top-level `test "name" { … }` is a
synthesized void fn in its own module (white-box), judged by panic
versus clean return. The verb `rho test <path>… [filter]` takes
files or directories (a directory picks up `*_test.rho` files and
files carrying test blocks, name sorted); every test compiles as its
own program instance (per-test isolation), runs under a hard time
cap, and the verb exits 1 on any failure **including when nothing
matched**. Test blocks are checked in every mode, emitted only under
the verb. No kernel growth, no new mechanisms: the protocol lowers
through build parameters and the existing panic law.
