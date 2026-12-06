# rho specification — memory, compilation, determinism, versions

The four documents together are the law: `syntax.md`,
`type-system.md`, `module-system.md`, and this one.

## 1. Memory model

### 1.1 References and counting

Reference counting with weak views. Struct objects and managed
buffers (strings, slices) are reference-counted; every **heap**
block carries a header — the strong count `rc`, the weak count
`wrc`, the vtable pointer `vt` (§1.6), and the size-class word
plus, for data blocks, the element count and capacity. The first
three fields are **law** (§1.6, the object ABI): `rc` at offset 0,
`wrc` at 4, `vt` at 8 — every further field is the
implementation's, not law. Pool literals (interned read-only
strings) carry no header at all: release on them is a no-op, and
they are distinguishable by address (below the pool top).

- `rc` — strong count. `rc → 0` runs the block's drop walker, which
  releases every managed field and element; the block is then dead.
  When the type carries an `impl Drop` (type-system §24), the
  walker runs that hook FIRST — the body sees the fields alive —
  and the field releases follow unchanged (`Drop` is a hook, not
  a replacement). While the hook runs, `rc` sits at a negative
  sentinel: weak views read the block as dead (`weak.get()` is
  `None` — aliveness is `rc > 0`), and no transient retain can
  re-fire the walker. The hook never runs on panic paths.
- `wrc` — weak count: the number of live weak views. A weak view
  is a **managed value** — every copy of it retains (`wrc` += 1)
  and every destruction of it releases (`wrc` -= 1), the same
  pure-local counting law as `rc` (§1.4). While `wrc > 0` a dead
  block stays in place so weak views can observe death
  (`weak.get()` returns `T?`). A block's memory becomes reusable
  when `rc` and `wrc` have both reached 0 — the allocator
  reclaims; §1.3. Nothing is ever leaked by observation: the last
  view's release lets a dead block die.
- **A strong reference cycle is never reclaimed.** Counting alone
  cannot detect a cycle, and there is no collector: two structs
  that strongly reference each other remain allocated for the life
  of the process. Their memory stays valid and every access remains
  checked, but the retention is unbounded and belongs to the
  program. A graph that can contain cycles must break at least one
  strong edge with `weak[T]` and observe it through `weak.get()`.
- Managed values: struct references, `string`, `[]T`, weak
  views `weak[T]`, and fn values. Unmanaged: integers, floats,
  bools, inline enums.
- **Inline aggregates carry their managed elements' counts** (the
  S1.3 conversion, landed in the 0.3.0 window): a tuple, an
  array, or a managed-payload enum is itself headerless — no rc of
  its own — but the VALUE owns +1 per managed element it carries.
  Every read of the whole row retains (a copy aliases the row, so
  retain-on-copy and release-at-death land paired); every death
  releases — scope ends, param deaths, overwrites, discards,
  match scrutinee parks, eq operand rows. A projection is a
  SELECT: the projected element's +1 passes to the consumer bare,
  the row's other counts die at the selection. Inside a struct
  field, a slice cell, or a closure capture the aggregate rides
  the containing object's walker (`type-system.md` §22-6, §23-6).
- **fn values are managed values.** A closure's capture
  environment is a block carrying the counting header: it holds
  the captured values; copying the closure value retains the
  environment, destroying it releases, and at the death check
  the environment's drop walker releases every captured managed
  value (§1.4). A capture-free fn value (a plain function) owns
  nothing — its retains and releases are no-ops. Being managed
  changes no capability: fn values stay never-comparable, never-
  hashable, never-printable (type-system §10/§15/§16) — but they
  hold and keep their captures alive.
- **Two axes meet here and must not be conflated.** *Managed*
  (ownership — retain/release): struct references, `string`,
  `[]T`, `weak[T]`, fn values. *Handle* (the mut law's
  store-through notion, `type-system.md` §14): struct references,
  `[]T`, `string` only. Every handle is managed; `weak[T]` and
  fn values are managed but not handles — owned and released,
  never written through. A `let mut` binding exists for any type
  (rebinding); `mut` *parameters and receivers* exist only for
  handles.

No garbage collector is ever promised; no borrow checking is ever
promised.

### 1.2 Zero UB is law

On the safe subset there is **no undefined behavior**. Every
violation is a defined panic: out-of-bounds index, arithmetic panic
(`/0`, `%0`), out of memory, stack overflow, comparison cycles; `?`
misuse is caught at
compile time. The only unsafe window is the `intrinsics.`
namespace — reserved for the prelude's own bit-level needs, never
part of the public surface. Identifiers prefixed `__` are likewise
reserved to the prelude: user code never defines or calls them.

### 1.3 Zeroed allocations

Construction, `make`, and buffer growth yield **zeroed** memory:
every byte reads as 0 before it is written — including blocks
**reused** by the allocator (reclamation per §1.1 makes reuse the
norm; zeroing is what keeps it safe).

A type is **zero-safe** when zeroed memory is a legal value of it:
the scalars, bool, and enums whose first-declared variant's payload
is zero-safe (no payload qualifies — the prelude declares `None`
first, so `T?` of any `T` is zero-safe and reads `None`). Struct
types, `string`, slices, and `fn` types are not zero-safe: zero
would violate their representation invariants. `weak[T]` is
zero-safe and reads `weak.none`. A struct literal may leave fields of
zero-safe type unwritten (they read zero); fields of non-zero-safe
type must be initialized. `make([]T, n)` requires a zero-safe `T`;
`make([]T, n, fill)` accepts any `T` and fills every slot with
`fill` — **shared, not cloned**: each slot receives a reference to
the same object (one retain per slot); clone explicitly when
distinct objects are wanted. **W.R19 C1 (landed 2026-11-28)**
extends `make`'s count to any integer and converts it to `usize`
under `type-system.md` §20. A negative or target-unrepresentable
count panics `index out of range` at runtime, including when the
value is comptime-known and whichever spelling computed it (the
guard rides the value, not the static lane). Zero is legal. The empty slice is reachable two ways (the
`[]` literal and `make([]T, 0)`), and the two ways own different
memory — **the `[]` literal is the null pair**: `(0, 0)` on two
const lanes, no counted block, the null base owned by every
boundary's zero guard (retain/release test the pool bound first, a
length-0 walk loops zero times, a length-0 span never reads its
base), while **`make([]T, 0)` allocates a counted block** (the
24-byte header's class round-up) exactly as `make` of any count
does. Conversion failure remains a runtime panic rather than a
compile refusal, so comptime-known and runtime values share one law.

### 1.4 Counting = pure-local syntax insertion

Retains/releases are inserted mechanically:

- one **retain** per copy of a managed value into a longer-lived
  place (assignment, argument passing, field init, collection
  insert, closure capture);
- one **release** per destruction of a managed value (scope exit,
  overwrite, container drop).

Objects are born **zero-fresh** (`rc` 0) — the consumer's retain is
the only owner, so every keep/release pair balances and `rc` reaches
exactly 0 at the last owner's exit; exact counts are law because
weak death is observable.

**The shared amendment (W.0.2.3h)**: on ordinary objects the
insertion stays pure-local as above. On `Shared[T]` (type-system
§27) every inserted retain/release is an **atomic RMW** — the
insertion is mechanical exactly as before, only atomic at shared
points; counts stay exact, and single-threaded programs pay
nothing. A container (a struct, slice, or
closure environment owning managed fields) walks its elements
only at the **death check** —
the release that takes `rc` to 0. Redundant retain/release pairs may
be eliminated later by the optimizer, but only where no weak
observation can intervene; the baseline semantics are exact.

### 1.5 References

A struct type is a **non-null reference**. Assignment and argument
passing share the object (a retain); copies never duplicate the
object. There is no `null`, no address-of, no dereference operator,
and no pointer arithmetic. `T?` is `Option[T]`. Whether an object
lives in a frame slot or a heap block is unobservable — §8.

### 1.6 The object ABI (fixed, 0.2.3g)

The object header's first three fields are law, so a C caller can
hold, inspect, and release a rho object without copying:

```c
/* rho/abi.h — the object ABI's published shape; `rho build
 * --emit-header` writes it beside the artifact as
 * <stem>.abi.h (the canonical install name is rho/abi.h) */
typedef struct rho_obj {            /* MUST be the FIRST field of
                                     * every heap block, so rho_obj*
                                     * aliases any object pointer */
    uint32_t rc, wrc;               /* exact counts, §1.1 */
    const struct rho_vtable *vt;
} rho_obj;

typedef struct rho_str { const uint8_t *data; size_t len; } rho_str;

struct rho_vtable {                 /* the walker table, widened */
    void     (*release)(void *self);
    void     (*retain) (void *self);
    void     (*drop)   (void *self);   /* the drop walker, §1.1 */
    uint64_t (*hash)   (void *self);   /* hand impl or slotwalker */
    int      (*eq)     (void *a, void *b);
    void     (*show)   (void *self, rho_str *out);  /* 0 if none */
    size_t   (*stride) (void);          /* payload bytes */
    void     (*clone)  (void *self, void *dst); /* §1.5: the
                                     user-registered Clone impl,
                                     0 when the type has none */
};
```

- **wasm repr**: `vt` is a 4-byte **data-section offset** of the
  vtable record; natively it is the record's address. A record's
  entries are function-table indices on wasm and code pointers
  natively; an entry with no function is 0. Every heap block —
  struct object, buffer, closure environment — points at one
  record; `release`/`retain` name the kernel lanes, `drop` the
  walker the old walker id selected.
- **The exported runtime surface** (C names; the wasm module
  exports the same shapes): `rho_abi_version`, `rho_alloc`,
  `rho_retain`, `rho_release`, `rho_size_of`, `rho_pin`,
  `rho_panic`.
- **The FFI whitelist**: extern fn types accept scalars,
  payload-free enums (the C-enum shape — a payload enum's
  tag+row is multi-lane), `ptr[T]`, `string`, `[]T`, struct
  references (a reference IS the pointer), and — the 0.4.0
  opening, type-system.md §31 — `#[repr(C)]` aggregates by
  value (the scalar-whitelist payload as a plain copy; sret by
  the platform rule). **Refused**: variadics (the fn-type
  grammar parses a trailing `...` and it refuses by name at
  check everywhere except the extern `"C"` annotation's last
  parameter — D2-LNX cut 5 opens that one seat alone), tuple
  parameters or results (rho's
  by-value aggregate shape — pass a struct reference or separate
  scalars), any multi-lane seat (until an sret lowering exists),
  and `fn`/`weak`/`Shared`/`Atomic` types on either side —
  never in the whitelist.
- **The C lane's selector (D2b, 0.4.0)**: a two-segment extern
  whose FIRST segment is exactly `"C"` selects the native C ABI
  (`extern "C" "getpid" : fn() -> i32;` — the wasm road refuses
  the selector by name: its two-segment extern names a wasm
  module, never `"C"`). The C lane's seats are the SCALAR class
  alone — the integer and float widths, `bool`, `usize`,
  `ptr[T]`, a payload-free enum; managed seats (`string`, `[]T`,
  struct references) refuse by name (a rho object handle is
  never a C shape — pass `ptr[T]` and a length parameter; the
  mint is `intrinsics.native.data_ptr` over the buffer,
  type-system §19.2's one non-fact entry). **The C variadic
  tail (D2-LNX cut 5, 0.4.0)**: the annotation's LAST parameter
  may be `...` (`extern "C" "printf" : fn(ptr[u8], ...) -> i32;`
  — at least one named parameter before it); a call site passes
  any number of extras, each a C-scalar seat by the same
  whitelist, and the extras ride the PLATFORM's own variadic
  classification — aarch64-linux the PCS's unified classes
  (integers the gr sequence, floats the vr sequence, overflow
  the stack), x86-64 the SysV seats with **AL = the count of
  vector registers used** at the call; the mac native road
  refuses the tail by name (Darwin's PCS stacks the variadic
  args — its own later row), the wasm road keeps refusing the
  selector whole, and every other fn-type seat (wasm externs,
  fn declarations, annotations) refuses `...` by name. The
  mac native road crosses the call through a dyld stub/GOT pair
  bound against `libSystem` (the classical bind stream, an
  undefined-symbol row per import, `MH_NOUNDEFS` cleared); the
  ELF lanes' C rows ride D2b's linux seats. **The library rows
  (D2b cut 3)**: a build may carry `--dylib=<path>` flags
  (repeatable, flag order) — each path is a declared build input
  under the reproducible contract; the compiler reads the
  dylib's export trie and binds each symbol to the FIRST
  library that exports it, `libSystem` last (the implicit
  fallback). One `LC_LOAD_DYLIB` rides per row, the bind stream
  and the undefined-symbol ordinals per symbol.
- **Borrow validity**: a `(ptr, len)` handed across the boundary
  is valid **until the next rho call that can allocate or grow**;
  a caller that needs it longer calls `rho_pin` for an
  independent copy. The string pool reallocates and moves.
- C never `free()`s a rho object — only `rho_release`. No
  unwinding crosses the boundary: a panic crossing it terminates
  the process after one stderr line.

`spec.md` §9's walker-table sentence is amended by this section:
the table is now the **vtable record**, still the only type
channel.

## 2. Errors

- **panic = a programmer bug, process-fatal.** No catch, no recover,
  no unwinding machinery — ever. A panic prints one line to stderr
  (`panic: <message>`) and exits with code **101**. Panic messages
  are deterministic. User code reaches a panic through the
  `panic(e)` divergence expression (`syntax.md` §6.6), the
  prelude's `assert`/`assert_eq`, and the runtime checks of this
  catalog.
- **defer** runs on every scope exit path **except panic**.
- `Result[T, E]` / `Option[T]` + `?` are the only error channel. `?`
  propagates; `match` consumes.
- **The unsafe window (0.2.x additive, W.R11, type-system §19)**:
  `unsafe { … }` opens the `intrinsics.` namespace and nothing else;
  inside it **UB is the programmer's**. The zero-UB promise of §1.2
  covers the whole safe subset — programs that never open the
  window — and is unchanged by its existence.
- **Advisories (0.2.x additive, W.D7)**: the compiler may emit
  `warning:` lines for programs that compile — rendered like a
  diagnostic but never counted, never an exit code, and never part
  of the compatibility floor (§10's diagnostic exemption covers
  them). `--no-warn` mutes. Two advisories exist (0.2.1): a
  string rebuilt from itself (`x = x + …` — each step recopies the
  whole string, quadratic; compound `x += …` appends in place and
  is the hot path) and a `let` binding named
  like a prelude variant (`None`/`Some`/`Ok`/`Err` — the bare
  name reads as a constructor). Advisories never refuse: a program
  that compiled under 0.2.0 still compiles with identical meaning.

## 3. Panic catalog (complete)

| panic                 | when                                        |
| --------------------- | ------------------------------------------- |
| `index out of bounds` | `s[i]` with `i >= len(s)` — slices, strings, and arrays |
| `slice out of bounds` | invalid `s[a..b]` or `s[a..=b]` bounds, including a closed upper bound at the target's maximum `usize` whose exclusive successor cannot be represented (`type-system.md` §20; A9 landed 2026-11-27 — the checked successor rides both compilers' lowering, the authored `..=` prints back in both printers) |
| `index out of range` | an integer at a `type-system.md` §20 conversion seat (an index, a slice bound, a `make` count) is negative or cannot be represented by the target's `usize` — **landed 2026-11-28 (W.R19 C1)**; the retired `make count negative` spelling folded into this row |
| `division by zero`    | `/0` and `%0`, comptime or runtime, signed or unsigned, on every road — both compilers' wasm seats, both native ISels, and the comptime fold answer the same message (the unsigned boot seat's split retired at A11's landing, 2026-11-26) |
| `out of memory`       | allocator growth failure                    |
| `stack overflow`      | unbounded user recursion                   |
| `eq cycle`            | default `==` met a strong reference cycle  |
| `hash cycle`          | default `hash` met a strong reference cycle |
| `unwrap on empty`     | prelude `Option.get` / `Result.unwrap` on None |
| `thread: spawn refused by host` | a spawn reached a host with no threads (W.0.2.3h; the capability const prunes the path at compile time — this panic is the honesty backstop) |
| `thread: the spawn slot table is full` | a spawn into an exhausted 64-slot spawn table (`type-system.md` §27) |
| `task: the live task table is full (64)` | a spawn into a runner whose 64 live-task table has no free slot (W.ulc cut 3 — the cap counts LIVE tasks, never a lifetime: slots recycle at join) |
| `task: stale join (the handle's generation is gone)` | a `std.task.join` on a handle whose slot's generation has moved under it — a recycled slot or an already-joined task (the handle word carries generation bits; a stale join refuses by name, never answers a stranger's death word) |
| `task: death outside a task` | `std.task.death` reached with no current task (main's own body) — the runner's honesty backstop; death is the task body's lawful tail |
| `task: joined a panicked task` | the typed `std.task` join (cut 4's `task_join_t`) on a row whose body died panicked — the death word's bit 63 marks the row DEAD-PANICKED, the runner continues past it, and the join refuses by name at its seat (the join site's frame in the print, exit 101 on the classic lane) |
| `task: the task fuel is spent` | a cooperative point (`std.task.yield`, the join's wait) with the `RHO_TASK_FUEL` budget burned to zero — the runner's per-task fuel seat reads 0 and the next yield refuses (unset is unlimited; the env lever is the forceable road, no fixture drives it) |
| `task: the typed task surface needs the runner's native roads` | the typed face's plain body reached — the wasm road (no runner there; a generic `T` has no dummy return, so the body's refusal is the named backstop); the native runner roads intercept at the lower and never run it |
| `task: the mailbox ring is full` | a `mailbox_send` into a mailbox whose value ring is at capacity — the bounded ring's cap backstop (W.ulc cut 6; the ring's cap word is the send kernel's own guard) |
| `task: the mailbox surface needs the runner's native roads` | a mailbox program's plain body reached on a road without the runner (the wasm/interp backstop, W.ulc cut 6's twin of the typed row above); the native runner roads intercept at the lower and never run it |
| `the runner is deadlocked (no ready task, no armed timer)` | the idle law found the ready ring empty, the timer wheel empty, and a waiter parked on a mailbox no live task can ever send — the deadlock-by-wait class retires by name at the idle scan (W.ulc cut 6, rc 101) |
| `the separator is empty` | a `std.text` splitter with an empty separator (`split`, `split_once`) |
| `assertion failed` | prelude `assert(cond)` on a false condition |
| `assert_eq failed` | prelude `assert_eq(a, b)` on unequal operands |
| `the pattern is empty` | a `std.text` `replace` with an empty pattern |
| `the span is out of bounds` | a `std.text` span argument outside the string (`at > to || to > len`) |
| `channel: the capacity is the ring's slot count — zero has no bounded meaning` | a `Channel` built with capacity 0 — the bounded ring's modulo would be undefined |
| `rand: random_get failed` | the host's `random_get` returned failure (std.rand's seat) |
| `time: clock_time_get failed` | the host's `clock_time_get` returned failure (std.time's seat) |

Stack overflow is a **defined panic** (exit 101, message `panic:
stack overflow`), detected by the executing **rho runtime's** own
stack-exhaustion check — boot's in-process interpreter caps call
depth and reports the panic. External wasm engines used as
development harnesses surface the same event as their native
call-stack-exhausted trap; the differential harness compares the
event class for this one panic, not the exit code. The safe subset
never traps with a raw wasm `unreachable`.

The cycle panics are the comparison walkers' own checks
(`type-system.md` §10): acyclic data — any depth, any sharing —
always compares and hashes (the walkers are iterative and never
consume the call stack); a cycle through compared struct references
is the defined stop. `weak` slots are never traversed, so the
weak back-edge pattern never meets these panics.

## 4. Operators and numbers

- Integers are two's complement and **wrap** on overflow.
  `MIN / -1 = MIN` and `MIN % -1 = 0` (no trap); `/0` and `%0`
  panic. Shifts mask the shift count by the left operand's width
  (`1 << 33` on i32 shifts by 1).
- Floats are IEEE-754: `/0.0` = ±inf, `NaN != NaN`, no trapping.
  Float *literals* are held to the fit law — out of range is a
  compile error, never a silent inf.
- `f64_sqrt(x)` is the f64 square root as a plain builtin: one
  `f64` operand, the IEEE-754 **correctly rounded** root back
  (wasm's `f64.sqrt`, 0x9F, on every target that has it). A
  negative operand (both zeros aside) yields NaN, `-0.0` and
  `+inf` are preserved. It carries no operand-order or mutation
  law — it is not an intrinsic: no `unsafe` window and no import
  is needed, exactly as `len` needs none.
- `&&`/`||` short-circuit; assignment is a statement.
- Comparisons on user types resolve through the operator traits
  (`type-system.md` §15); the never-compare list is locked.

## 5. Strings

- `string` is an immutable UTF-8 **byte slice**. `len`, indexing
  (`s[i]` yields `u8`), and slicing (`s[a..b]`) are byte-based; no
  built-in char abstraction (a utf-8 **package** may add code-point
  iteration). Slicing yields a **fresh owning slice** (the elements
  are copied; managed elements are retained per §1.4) — the source
  is never aliased, matching the value/sharing law
  (`type-system.md` §11).
- `+` concatenates strings and never coerces (no `string + int`).
- `printf`/`eprintf`/`format`: a **literal** format string of
  placeholders, counted at **compile time** (mismatch = compile
  error). A placeholder is `{}` (default rendering) or directed,
  `{:spec}` (F1.5): `[align] ['0'] [width] ['.' prec] [base]` —
  alignment `<` `>` `^` (default: left for text, right for
  numbers; `^` puts the floor half on the left), `'0'` + width
  zero-fills a **number** (sign first, the total length counts),
  width 1..=1024 space-pads without truncating, `.prec` (0..=99)
  fixes a float's fractional digits in fixed notation, rounded
  half-even on the exact value (`.0` prints no point; `inf`/
  `nan` render as-is, width still pads), and `x`/`X`/`o`/`b`
  render an integer's two's-complement **declared-width bits**
  unsigned (no prefix, no leading zeros). `{{` and `}}` are
  literal braces; any other stray brace is a compile error, as
  is a directive disagreeing with its argument's type (base
  needs an integer, `'0'` a number, precision a float —
  `type-system.md` §16). One more directive, alone: `{:?}` routes
  through the Debug lane (`type-system.md` §16.1) and takes no
  companions — any spec beside `?` is a compile error. Every value
  prints via its `to_str` —
  the text kinds natively, user types through a visible `impl
  Show`; `Option`/`Result`, slices, and `fn` values are not
  printable — passing one is a compile error.
- Triple-quoted strings are fully verbatim (`syntax.md` §2.5).
- Within pure 0.1.0 the loop idiom `s = s + piece` is already
  O(total) (the kernel's amortized append, §9); byte-buffer
  accumulators supersede it as `std.collections` lands (0.1.x).

## 6. Build parameters

- Root-file consts are ordinary consts with **prelude status**:
  they are implicitly `pub`, visible in every module without a
  `use`, and shadowing one is an error (`module-system.md` §9).
  They are the only ambient name source outside the prelude.
- A build parameter is a **top-level `const` addressed by its dotted
  path**: `--set name=value` names the entry file's const, and
  `--set mod.sub.NAME=value` names any module's top-level const by
  its module path (lawed 2026-11-23; LANDED 2026-11-28, session 200, row
  W.R19 C2). The path must resolve to a declared `const` at compile
  time — an unknown path, a non-`const` target (`static`, a local),
  a malformed value, a type mismatch, or an out-of-range value
  exits **2** with a diagnostic naming the path. Only text-form
  types are settable: `bool`, `i8`…`u64`, `usize`, `f32`, `f64`,
  `string`.
- **Substitution is a source-compile act.** The value is folded into
  the artifact at compilation; the emitted `.wasm`, `.o`, or shared
  library carries no parameter table and no key namespace. A built
  artifact cannot be re-substituted — changing a parameter is a
  recompilation, never a load-time or run-time override.
- **Comptime folding**: conditions over comptime-known values
  (overridden top-level consts, literals, folded expressions) fold at
  compile time. Only
  the live branch is checked and emitted; dead branches are skipped
  whole (parsed, not checked). `use` statements in dead branches are
  pruned (reachability prunes modules).
- **Capability consts** (W.0.2.3h): `have_threads: bool` is the
  thread capability — an ordinary overridable root const whose
  dead branches prune whole (`--set have_threads=false`); the
  seat is sealed to the profile default plus `--set` (a user
  redeclaration of the name never flips the gate —
  type-system §27-5 law 5); a spawn on a refusing host is the
  named panic in §3, never a silent no-op.

## 7. Compilation model

- **The 0.1.0 baseline backend is `wasm32/wasi`.** Later targets
  exist only as the explicit rows below; a reserved row is not an
  implemented backend.
- **Target identifiers are a closed set of canonical spellings, one
  per row, with no aliases** (lawed 2026-11-24; landed 2026-11-27,
  row W.R20). The whole set:

  | identifier | road |
  | --- | --- |
  | `wasm32/wasi` | wasm, the 0.1.0 backend |
  | `wasm32/wasi-threads` | wasm, the threads profile |
  | `darwin/arm64` | native Mach-O |
  | `darwin/arm64-dylib` | native Mach-O shared library |
  | `linux/arm64` | native static ELF |
  | `linux/amd64` | native static ELF |
  | `linux/arm64-dylib` | native ELF shared object (D2-LNX) |
  | `linux/amd64-dylib` | native ELF shared object (D2-LNX) |
  | `windows/arm64` | reserved (W.0.5) |

  Each identifier is an atomic row key, not an instance of a
  general `<os>/<arch>` grammar; the slash and suffix text is part
  of that row's canonical spelling. **`aarch64`, `x86_64`, `macos`,
  `mac`, the bare `wasm`, and the retired `native-*` spellings are
  not accepted**: an unknown target refuses by name and lists the
  set above. In artifact and canary names the identifier renders
  with its slash as a hyphen (`darwin/arm64` answers
  `<stem>.darwin-arm64`; the dylib and `.so` roads keep their
  file extensions). The canonical spelling appears in artifact
  names, canary names, `rho.lock`'s rows, gate leg names, and
  error text. The table is data — a new target is a new row, never
  a new code branch.
- **boot** — the seed compiler written in C. Arena-allocated,
  one-shot, implements every rule in these documents, emits wasm,
  and executes it in its own in-process interpreter (`rho run`,
  `rho test` never shell out). boot implements exactly the 0.1.0
  language; its language surface never grows (§10). It is the
  reference compiler.
- **The self-hosted compiler** (`libs/compiler`) is written in
  strictly 0.1.0 rho, built by boot into one wasm module, graded
  **behaviorally** against boot across the
  whole corpus: same program → same stdout + exit.
- **Trust root = pure-source rebuild.** Every gate run rebuilds the
  seed from boot's C sources on the spot; a pinned `seed.wasm`
  canary must match byte-for-byte — inequality is a determinism
  alarm.
- Symbol policy: lib artifacts keep public names and minify
  internals; cli/app artifacts minify everything but `main`/
  `_start`; diagnostics never reference mangled names; `-g` keeps
  full names. **Exported symbols are never minified (0.2.1)**: a
  two-segment `extern` import's module/name pair and an
  `--export`ed definition keep their exact bytes in every
  artifact shape — they are the ABI surface a host links against.
  The ABI artifact list: the module/name pairs a module imports,
  the names `--export` marks, and `_start`.

## 8. Determinism

- Same compiler + same version + same target + same input →
  **byte-identical output**: the wasm module, diagnostics, symbol
  order, folded constants — all of it. No timestamps, no hash-seed
  order, no environment-dependent behavior.
- **Multithreaded programs sit outside the byte floor**
  (W.0.2.3h): interleaving is nondeterministic, so output
  comparison cannot apply — the `// concurrent: true` protocol
  (§12) verifies repeat-run invariants instead; `weak` death
  observation stays single-threaded by §27-3's affinity law.
- Different backends / different compilers (boot vs self-hosted):
  bytes differ, **behavior must match** — stdout + exit code.
- **Object placement is unobservable**: addresses are never values,
  never hashed, never compared. Compilers may place non-escaping
  objects in frame slots or heap blocks freely — placement may
  differ across compilers and versions with no behavioral
  consequence; escape analysis is an optimization, never pinned
  semantics. The freedom is bounded by observation: an object that
  is or could be under weak observation never frame-sits —
  `weak.from` is an escape — so exact counts and death timing are
  uniform wherever they are observable. Capturing a handle is an
  escape of the same kind: the capture environment holds the
  reference beyond the frame, so a captured object never
  frame-sits either.
- Library containers have a deterministic, documented iteration
  order (std.collections).
- **Product bytes are pinned; the system toolchain is a declared
  external input** — the native-canary form, reserved for when
  native emission lands (Phase N): a native artifact's bytes are
  pinned against the declared toolchain versions, never against
  whatever happens to be installed.

### 8.x Environmental nondeterminism (0.2.1 — W.R12/R13)

The only entrances to environmental nondeterminism are:

- **`--set` build parameters** (§6) — pinnable, usable in goldens
  (the `// set:` file-test header form).
- **`std.rand.seed_from_os()`** — the one explicit entropy
  entrance: opt-in by name, never implicit, never used by an
  unpinned gate row.

Libraries must not implicitly read host time, entropy, timezone,
or a random source; calendar conversion is pure integer math
(`std.time`, no libc). `std.time.now()` reads the clock anchor
(`clock_time_get`) and is pinned exactly two ways: through the
**fake-clock idiom** — a root `const fake_clock_nanos: i64 = -1;`
plus a comptime-if around `now()`, driven by `--set` (the anchor
call prunes under the set, so the golden holds on every runtime) —
or through the **interpreted contract**: `rho run`'s deterministic
host shims answer `clock_time_get` with timestamp=1 /
resolution=1 and `random_get` with the pinned pattern
`0xA5 ^ (i & 0xFF)`, identically on both compilers — the answers
are the contract, byte-identical release over release. A wall
reading under an external runtime is never pinned cross-runtime.

## 9. Kernel boundary

The prelude holds **exactly the mechanism-required kernel**:

- `Option`/`Result` + `?` machinery — the `get()`-family is
  ordinary rho source over the divergence expression
  (`type-system.md` §17), not intrinsics,
- the operator traits `Eq`/`Ord`/`Hash` (+ `Self`) and `Show` +
  the `to_str` family + variadic format sinks (printf/eprintf/
  format desugaring; F1.5 adds the directive render tails —
  bases, fixed precision, padding — the mechanism's own growth),
- panic/assert + hooks, and the **comparison walker engine** —
  the iterative `==`/`hash` service with per-comparison memo and
  cycle state; the per-type slot walkers are codegened and
  registered alongside the drop walkers (`type-system.md` §10 —
  no runtime type descriptors, the walker table is the only type
  channel; §1.6 widens the table into the vtable record — same
  channel, more seats),
- allocator + rc/weak glue,
- the raw-memory mechanism (W.R11, audited growth): k.memcpy /
  k.memmove / k.memset / k.realloc — byte loops over the linear
  memory serving `intrinsics.core` (type-system §19); raw blocks
  live outside the object world by design,
- string primitives (concat, content equality),
- raw per-target syscall tails (fd_write/proc_exit; file io and args
  grow with std.io / the CLI, per the kernel-grows-only-with-a-
  mechanism law).

**The kernel grows only when a mechanism grows** — a language
mechanism, or (through 0.1.x) a std mechanism (spec §10).
Everything else — collections, io (read_line lives in std.io, not
the kernel), json, utf-8 — is a package in `std/`; 0.2.2's
additions followed the same law: hex/base64 and FNV/SHA-256
(encoding, hash) are ordinary rho over existing kernels, and the
fs/process/wasi kernel wave rode the extern surface (§6.4's
two-segment form) — the preview1 syscall set (path_open's full bit
law, fd_seek/tell/readdir, the path_* mutators, filestat, args/
environ, proc_exit, poll_oneoff) imports per-use with NO new kernel
tails; the interpreted hosts answer the deterministic shims (the
empty-args/environ law, the 0-timeout poll law), one extern owner
per syscall name.

The 0.2.1 additive growth, argued per that law: `Option.ok_or` /
`ok_or_else` (W.R9) are ordinary prelude rho over the existing
Result machinery — no kernel growth; the raw-memory mechanism
(W.R11) grew `k.memcpy`/`k.memmove`/`k.memset`/`k.realloc` as
audited byte loops serving `intrinsics.core`; the clock/random
anchors (W.R10/R12/R13) grew the syscall tails `clock_time_get`
and `random_get` — mechanism-required by `std.time`/`std.rand`,
  each byte-pinned by the interpreted host shims (§8.x). The ABI
  runtime surface grew with W.0.2.3g (§1.6): the vtable records
  and the exported runtime names are kernel surface now.

## 10. Version policy

**0.1.0 — the boot-era language, frozen.** Tagged when boot's gate
is green and the conformance map holds every rule. From that point
the language surface — grammar, type system, prelude, panic catalog
— never changes on boot's side again.

**0.1.x — standard-library completion only.** `std/` packages grow
additively; a std addition may not change the meaning of any program
that compiled before (no capture of a call that already resolves —
the conformance suites are the guard). boot itself takes bug fixes
and the runtime-kernel mechanism surface std needs (new intrinsics
ride the prelude-only window, §9) — never grammar, types, or
semantics.

**0.2.0 — self-hosting.** The compiler is rewritten in rho, in
strictly 0.1.0 rho — the dialect the frozen boot compiles — and boot
compiles it to a single artifact: one wasm module (runnable under
rho-boot's in-process interpreter and under any wasm runtime; no
native backend exists just to self-host). `rho-boot` is released
prebuilt for darwin/aarch64, linux/arm64, and linux/amd64. Further
language evolution (0.2+) happens **only on the self-hosted
compiler**, and only after it can compile itself; the differential
floor keeps boot and the self-hosted compiler in agreement on every
0.1.0 program. Words reserved but unused in 0.1.0 (`dyn`) mark
planned future surface.

**0.2.x — the additive era** (production-plan §0, the law of the
0.2.1+ line). The surface may only grow additively:

- New syntax must consist of token sequences that are impossible
  today — a new word is either already reserved (`for`) or a
  contextual keyword (`unsafe`, `ptr`, `never`, `intrinsics`),
  never a new hard reservation.
- Programs refused today may start compiling; programs that
  compile today keep their exact meaning (types, evaluation,
  emission semantics, diagnostic strictness).
- New CLI/std/kernel surface is additive; optimizations may move
  product bytes but never behavior (stdout + exit).

**The three compatibility promises.** (1) Permanent, all
versions: zero UB on the safe subset, byte-level determinism
(§8), the kernel boundary law (§9), and the completeness of the
panic catalog (§3) — no release may relax these. (2) The 0.2.0
floor: any program that compiles under 0.2.0 and produces output
X still compiles and still produces X under every 0.2.x — held by
the corpus, the pinned canaries, and the self-host ring, release
over release. (2a) **DEFECT CORVE-OUT (added 2026-10-10).** Promise
(2) protects the meaning of a program that was **right**; it does not
freeze a value the law never permitted. So a 0.2.x release may
replace an IMPOSSIBLE value, or a silently wrong result, with the
law's defined outcome — the test is *"was this value or result ever
legal?"*, never *"is anyone using it?"*. Two are registered:
`make`'s negative count (type-system §20 — it compiled and returned a
slice whose `len()` was `0`, a result no count may have; it becomes
§7's defined panic), and the count type itself (§20 + slice 11b — a
non-negative quantity typed signed admitted a value no length can
hold, and the type law subsumes the runtime check that caught it).
Each lands on both compilers with a §11 conformance row, so the corpus
shows the move instead of hiding it. A change to the meaning of a
program that was correct stays a breaking window and rides the 0.3.0
wave. (3) Diagnostics are exempt: free to change and to improve.

**The landing rule.** Additive surface lands on **both**
compilers — the differential floor (boot vs self, identical
stdout + exit) is the only surviving oracle, and std must stay
compilable by boot to enter the floor; the three parity legs
(`--dump-tokens` / `--dump-ast` / `--dump-types`) require
identical trees. Semantic change beyond the 0.2.0 surface lands
on the self-hosted compiler only, with the 0.2.0 floor kept
green.

**0.2.x — the production line (additive only).** The 0.2.x releases
add surface; they never change the meaning of a program that
compiles today, and they never add a refusal to one. Two waves have
shipped (0.2.1 the production floor, 0.2.2 the index unification
plus the standard-library and kernel waves); 0.2.3 carries the fixed
ABI, threads with capability gating, the traits/resources family
(`Drop`, `Default`, `derive Eq, Hash`, marker traits, `Clone`),
method-level type parameters, **tuples (`type-system.md` §22,
W.0.2.3b)**, `become` with an `Iterator` protocol,
and the SIMD intrinsic set. **TWO exceptions are carved out and
they are scheduled, not immediate**: the index **tightening** — an
index position must be `usize` exactly, slice bounds included,
with §20 recording the two transitional acceptances it removes —
and the **field privacy law** (W.0.3.0a, `type-system.md` §29):
struct fields are package-private by default, the `pub` field
modifier is the opt-out, and the four touching lanes refuse by
name outside the declaring package's directory tree. Both land
with 0.3.0. Nothing else in 0.2.x may relax a diagnostic into a
refusal.

**0.3.0 — the native backends.** A target, not a language change:
the language law above is unchanged, and the counting model stays
exactly as the 0.2.x waves left it. The index tightening rides this
release (see above) because a wide index is a compile-time
looseness on wasm and an out-of-bounds read natively. The self-hosted
compiler owns the native emitters; boot retires further and never
grows a second backend.

**0.4.0 — the breaking register.** Scheduled (2026-11-10) and
executing: tuples (already pulled forward into 0.2.3),
associated types (`type-system.md` §30, landed), `#[repr(C)]`
by-value aggregates (§31, in flight), `dyn` with trait
objects, the usability wave, and the std packages that depend
on target capabilities. Automatic `Ord` derivation is
explicitly **not** on the list — the no-auto-derive law in
`type-system.md §15` stands. A 0.4.0 release breaks the 0.2.0
floor by definition; the register's execution line and its
no-partial-landing law live in
[`docs/roadmap/phase-w-0-4-register.md`](../docs/roadmap/phase-w-0-4-register.md).

**0.4.0 — the closing window (registered 2026-11-10, W.0.4.0).**
Three of the window's decisions bind this document itself:
(1) **the landing rule** — 0.4.0 lands on BOTH compilers whole;
boot stays the user's `rho` and the differential floor covers
every new construct (the native-only surface is target surface,
never language surface; boot never grows a second backend,
§7's standing law). (2) **the mission line** — rho 0.4.0 is
production-usable: a first-line wasm language (plugins, edge
compute, serverless, browser components) with native binaries
for CLI and systems tools; the two acceptance tables in the
phase file are the release gate's last legs. (3) **the
symbol-space register** (`syntax.md` §9) — every token sequence
the language could ever want is owned, registered, reserved for
0.5, or never; the syntax closes once, in this window, and a
change that grows the grammar without touching the table is a
defect. The register's never-list is law: the doors it names do
not open in a later window.

**The compatibility close (W.0.4.0g, registered 2026-11-13).** 0.4.0
is the final planned source-breaking language window. After its tag,
valid source, its observable behavior, existing standard-library
signatures and failure channels, published C/Wasm interfaces, and
existing CLI defaults evolve compatibly. There is no routine later
"breaking cleanup" window. A change that cannot meet that bar does not
land as an ordinary rho update; the existing narrow defect carve-out
covers only outcomes that were never legal under the law. The full
integration procedure, the additive-surface audit, and the decision
deadline for existing semantics live in
[`docs/evolution.md`](../docs/evolution.md).

## 11. Conformance map — every rule → the suite that holds it

Suites live in `tests/` (directories of `.rho` cases with expected
stdout+exit, run through the full compiler; diagnostic cases carry
`// expect:` substrings and must fail). Every case names its law in a
`// spec: <doc> §<n>` anchor; a rule whose test does not exist is a
rule not implemented. The map fills in as the suites land (B9.x);

| rule | suite area |
| ---- | ---------- |
| S2.2 int literals, defaults | lang/literals |
| S2.2 int literal WIDTH SUFFIX (11c): the type is pinned, fit is in the suffix's type, unsigned negation refuses, a suffixed literal resolves an overload uniquely, the suffix is printed | lang/{literals,int_suffix}, diag/{int_suffix_malformed,int_suffix_neg_unsigned} (the map-resolution check's first find, healed 2026-12-02 — the old `int_suffix_unknown_suffix`/`int_suffix_unsigned_neg` spellings named no file) |
| T20/§20 **landed 2026-11-28 (W.R19 C1)** `make`'s count and every §20 conversion seat: any integer, minimum 0 after checked conversion, negative or target-unrepresentable values panic `index out of range` at runtime | anchors: `lang/make_negative_test`, `lang/make_negative_var_test`, `lang/index_signed_test`, `lang/index_wide_test`, `lang/index_neg_wide_test`, `lang/slice_bound_neg_wide_test`, `lang/make_neg_wide_test`, `diag/make_count_type_test` |
| S2.3 float literal fit (refusals) | diag |
| S2.5 verbatim triple-quoted; exact escape set | multiline, lang/escapes |
| S4.1 bounds grammar; variadic placement | lang/generics, diag |
| S4.4 use one form / pub use four | modsys |
| S5 inner shadowing legal; same-scope rebind error | lang/shadow, diag |
| S5 sigil labels, labelled break/continue, loop break values; compound bitwise | lang/labels, lang/compound + the W.R19 loop-value fixtures |
| S6.1 precedence table | lang/precedence |
| S6.2/T18 bare variant constructors + construction inference | lang/bare_variants, diag |
| S7 pattern forms + bare variant names + exhaustiveness + guards | lang/match, diag |
| T1 consumer-typed literals | lang/literals |
| T2 const inference/pin; cross-module fold | lang/const, modsys |
| T3 `as` unified truncation | lang/as |
| T5 overload exact-match-unique | lang/overload, diag |
| T6 method visibility import-scoped | modsys |
| T8 bounds per instantiation | lang/generics |
| T9 `T?` sugar, non-null; no `null` | lang/option, diag |
| T10/§15 `==` law, Eq/Ord/Hash, never-list, cycle panics | eq, corpus |
| T12 `?` channel law | lang/qmark, diag |
| T14 mut view (stores, receivers, markers) | lang/mut, diag |
| §29 field privacy (package-scoped default, pub opt-out, four refusal lanes) | diag/{field_privacy_lit,field_privacy_access,field_privacy_pat,payload_field_privacy}, lang/field_pub |
| T16/§16 Show printable law | lang/print |
| T20/§20 `usize` index currency; index, slice-bound, and named count seats accept any integer with checked conversion; other positions still require an explicit `as` cast | lang/{index_lanes,slice_lanes,index_lanes_trap,slice_lanes_trap,index_usize_lit,index_cast_wrap_trap,index_cast_wrap_inbounds,for_range_adapt}, diag/{index_bool,index_float_string,slice_bound_float} + the W.R19 conversion fixtures |
| T22/§22 tuples: identity, projection, patterns/destructuring, defaults, comptime refusal | lang/tuple, diag |
| T17 block/unit values, arm typing, divergence, definite-exit | lang/expr, lang/panic |
| §1 memory: rc/weak/zeroed/counting/reclaim | corpus + lang/rc |
| §2/§3 panic catalog + exit codes | corpus + lang/panic |
| §4 wrap/MIN/shift-mask/IEEE | corpus + lang/arith |
| §4 signed-MIN and runtime-zero div/rem edges | `lang/arith` carries a `MIN % -1` value anchor and `corpus/082_panic_div_test.rho` the constant-`/0` anchor; the NON-FOLDING matrix is pinned whole on every road (self native AMD64 included, A10/A11's landing) — `lang/divmin_test.rho` + `lang/modmin_test.rho` answer the defined MIN/-1 wraps in both widths, and `lang/div_zero_signed_test.rho`, `lang/div_zero_s32_test.rho`, `lang/div_zero_unsigned_test.rho`, `lang/div_zero_u64_test.rho`, `lang/rem_zero_signed_test.rho`, `lang/rem_zero_s32_test.rho`, `lang/rem_zero_test.rho`, `lang/rem_zero_u64_test.rho` pin the runtime guards for signed and unsigned i32/i64 |
| §4 `f64_sqrt` — the correctly rounded root, both zeros' signs, the negative operand's NaN, the far magnitudes, the min subnormal | lang/f64_sqrt |
| §5 strings byte semantics + printable law | strops |
| §6 --set face + folding/pruning | params |
| §6 folds ride the operands' width; the value-if emits its live branch | params/comptime_width |
| §7 canonical target identifiers; `wasm32/wasi` in-process run | gate |
| §8 determinism + placement unobservable | gate (canary) |
| §8.x environmental nondeterminism: anchors, fake-clock idiom, seed_from_os | std/time_now, std/rand_os |
| FM-§3 fmt layout: braces always break, no width budget | gate (fmt fixpoint + leg 2e), boot fmttest, self battery |
| §2 advisories: string '+=', prelude-variant binding names | lang/lints (both runners, stdout/exit unchanged) |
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
**`// concurrent: true`** (W.0.2.3h) marks a file test whose
program uses threads: `// out:` pinning does not apply (interleaving
is nondeterministic); the runner verifies **repeat-run invariants**
instead — the program runs N times, every run must exit cleanly
and agree on any `// final:` lines (state, not schedule). Such
cases are excluded from the canary and from byte comparison.

**`// concurrent: wasi`** (W.0.2.3h h4) marks a file test whose
program SPAWNS: the in-process runner cannot host threads (the
`wasi` spawn import has no in-process seat), so this runner's
share is the build under the threads profile plus module
validation — the run rides the external engine lane, where the
spawn's `// final:` pins apply unchanged.

**`// probe: heap`** (W.weak) marks a file test that reads the
allocator's final state: after a clean run the runner appends one
line to the captured stdout — `heap: bump=<n>`, the final value of
the kernel's heap bump word (§1.1's state region) — and it pins
through the ordinary `// out:` law like any program line. The
value is an **allocation-count witness**: a block that returns to
the free list is reused by later allocations (the bump stays
flat), a leaked or parked block never returns (the bump grows).
The probe reads one defined run: it cannot combine with
`// expect:` (a must-fail fixture never runs) or `// concurrent:`
(the repeat protocol has no single heap state); a value other than
`heap` refuses by name. The bump is deterministic per program
(addresses hand out in order, the free lists pop LIFO); the two
compilers agree byte-for-byte wherever their allocation sequences
agree — a divergence is a program whose emission differs between
the roads, itself a finding.

**`// fuel: <u64>`** (2026-11-04, the enumstr2 canary's closure)
declares the file's own per-case instruction budget: plain decimal
digits, `1..2^64-1`; anything else — a typo, a sign, a zero —
refuses by name (the B2 pin law). The header reaches file tests
through header parsing and block files through a **fuel-only
pre-scan** (block cases take exactly this one header and no
other), so a battery of `test` blocks can declare the budget its
self-hosted rows need. The precedence is total, never blended: a
set-and-valid `RHO_FUEL` — the operator's lever, the gate's
ambient export — **wins** over the declared pin; the declared pin
replaces the 2^31 default when the knob is absent or broken. A
max() blend is refused by construction: a declared budget must
mean its number (the default would otherwise mask a typo'd small
pin), and no file may silently spend past the ambient the gate
declared. The founding case: the floor battery's enumstr2 canary,
a self-hosted row whose interpreted build crossed the 2^31
default — green under the gate's ambient 2^36, red standalone —
now declares `// fuel: 68719476736` beside its rows and holds on
both roads.

**`// cap: <seconds>`** (2026-11-13, the std.text battery twin)
declares the file's own per-case **wall-clock** seconds: plain
decimal digits, `1..86400`; anything else — a typo, a sign, a
zero, a number past a day — refuses by name (the B2 pin law),
file case and block file alike (block cases take the budget
pre-scan beside `// fuel:`). The declared pin replaces the
harness's 45-second default when set; there is deliberately **no
environment knob** — `RHO_FUEL` exists because fuel is
deterministic and a machine's ambient budget is an operator's
fact, but a wall cap is a *promise about the slowest honest case*,
and a knob would let an ambient silently excuse a row the file
promised to bound. A declared cap must mean its number: the
founding case is the floor battery's std.text row, whose
self-hosted build of the whole std.text surface runs ~80s wall —
over the 45s default, under the file's declared `// cap: 200`.
