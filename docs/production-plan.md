# rho production plan — 0.2.1 and the 0.2.x line

**Status**: the 0.2.x plan below is the historical production baseline.
The current product direction lives in
[`product-charter.md`](product-charter.md), and all work after the 0.4.0
closing window follows [`evolution.md`](evolution.md). **0.4.0 is the
final planned source-breaking language window**: capabilities whose
addition would redefine valid source — including value/view/mut/Hash-key
semantics and existing public error signatures — must be decided before
its release cut. Native C ABI is release-blocking, not a deferrable
ecosystem extra.

**Historical scope**: target release **0.2.1**; the line documented below
stays in **0.2.x**. **0.3.0 is the native backends** (§2.4) and **0.4.0
is the breaking register** (§2.5) — both shipped or scheduled in that
order.

**Route (recorded 2026-10-07)**: the line finishes the basic language
first. **The index/`len` unification to `usize` is the FIRST item of
0.2.x** (§2.2) — the one gap whose cost grows with every wave that
touches it — and the register splits: `usize` and `Clone` move into
0.2.x, the rest become the ordered 0.4.0 register (§2.5). `Ord`
auto-derive stays out on D27. **One register item moved forward the
same evening: `tuples` is now `W.0.2.3b`, the second slice of
0.2.3** (§2.3) — it is pure A2, so it lands before the migration-
heavy ABI and counting-law slices rather than after them, and the
Iterator protocol below needs its pairs. The index **tightening**
(index demands `usize` exactly) is the single breaking window of the
0.3.0 native wave — see §2.2 for why it cannot ride inside A1/A2.

**Baseline**: `HEAD = 9c21342` (H2.2 + H2.3 DONE — 0.2.0 released as
`rho-boot` for darwin-aarch64 / linux-arm64 / linux-amd64 plus
`rho-0.2.0.wasm`; the self-host ring boot → mirror → child → grandchild is
byte-identical; boot has retired to trust root). Measurements in this
document were taken at that commit; §14 reproduces every number.

**Authorization**: this plan is allowed to change boot. It is also allowed
to change the frozen 0.1.0 surface — but only additively (§0).

**Why this document exists**: rho is rigorous but not yet usable. It cannot
talk to a host, cannot manage its own memory, and writes everything through
index loops. This plan is the ordered path from "well-specified" to
"production-usable for efficient, safe wasm", with every decision recorded
(§11) and every claim measurable (§8).

---

## 0. Version discipline — the additive law

The whole plan lives or dies on this section. 0.2.0 is released, so 0.2.x
must be able to grow without ever changing what an existing program means.

### 0.1 What 0.2.x may contain

| Class | Condition | Examples |
| --- | --- | --- |
| **A1 source-additive** | New syntax may only consist of token sequences that are impossible today. A new word is either **already reserved** (`for`) or a **contextual keyword** (`unsafe`, `ptr`, `never`, `intrinsics`) — never a hard reservation, which would break 0.2.0 programs using it as an identifier | `for`, `/* */`, `=> return e,` |
| **A2 behavior-additive** | Programs refused today may start compiling; programs that compile today keep their exact meaning | `?` cross-channel, `.ok_or`, two-segment `extern`, `Drop`, `Clone`, marker traits, `derive` opt-in, tuples |
| **A3 new surface** | Additive only: new CLI flags, new std/kernel APIs, new codegen flags | `--export`, `--emit-header`, `-O`, `Vec.new()`, `intrinsics.*` |
| **A4 non-semantic optimization** | Product bytes may move; behavior (stdout + exit) must not | escape analysis, kernel/walker trimming, bounds-check elision |

### 0.2 What 0.2.x may never contain

- Any change to the type, evaluation, emission semantics, or **diagnostic
  strictness** of a program that compiles today.
- Any removal or semantic change, including "deprecate now, delete later".
- Anything in §2.5 (the 0.4.0 register).
- Anything that **adds a refusal** to a program that compiles today.
  A1 admits new token sequences, A2 admits new *compiling* programs;
  neither admits "this used to compile, now it does not" — that is a
  breaking window (§2.2), never an in-line 0.2.x change.

- **[AMENDED 2026-10-10 — THE DEFECT CARVE-OUT.]** The four bullets
  above govern **feature** changes, and the bar they set is the right
  one: a 0.2.x release must not quietly redefine what a *correct*
  program means. They were written without a carve-out for the one
  case that is not a feature — **the law currently permits a value
  no count can hold, and hands back a silently wrong result**. That is
  a defect, not a design choice, and a defect correction is not a
  breaking window: the programs it moves were already outside the
  law. The project has in fact always worked this way — defect 93
  (an index feeding an i32 local and emitting an **invalid module**)
  ADDED a refusal inside 0.2.x and needed no §0.2 argument, because
  every program it touched was already miscompiled. What was missing
  is the text, and the text is what this row adds.
  **The test the carve-out must pass**: *was this value, or this
  result, ever legal?* If no — an impossible value, a silent wrong
  answer, a miscompiled module — it lands in 0.2.x. If yes — the
  meaning of a program that was RIGHT changes — it stays a breaking
  window. The bar is not "is anyone using it", it is "was it ever
  right".
  Registered under the carve-out, with the impossible thing each one
  fixes named:
  1. **`make`'s negative count** (spec §20). Today it compiles and
     returns a slice whose `len()` is `0` — a result no count may
     have, reached by no legal path. It becomes §7's defined panic.
  2. **The count type** (slice 11b). A non-negative quantity typed
     SIGNED admits a value no length can hold; `Vec.get(-1)`
     compiles and is caught by a runtime `if i < 0`. The type law
     subsumes that check — the same argument slice 10 accepted for the
     negative-init guard family, where "the type law subsumes it".
  Both land in **0.2.x**, both on BOTH compilers, and both carry a
  conformance row so the corpus shows the move rather than hides it.

### 0.3 The three compatibility promises (written into `spec.md §10`)

1. **Permanent, all versions**: zero UB on the safe subset, byte-level
   determinism, the kernel boundary law (§9), the completeness of the panic
   catalog (§3). No release may relax these.
2. **The 0.2.0 floor**: any program that compiles under 0.2.0 and produces
   output X still compiles and still produces X under every 0.2.x. Held by
   the corpus (154 files), the pinned canaries, and the self-host ring,
   release over release.
3. **Diagnostics are not covered** (§11 D1) — they are explicitly free to
   change and to improve.

### 0.4 Landing rule: additive surface lands on **both** compilers

| Change kind | boot (C reference) | self-hosted | Why |
| --- | --- | --- | --- |
| Additive **language surface** | **implement** | implement | The differential floor (boot vs self, identical stdout + exit) is the only surviving oracle; a surface that exists on one side is structurally outside the floor. The three parity legs (`--dump-tokens` / `--dump-ast` / `--dump-types`) require identical ASTs on both sides. And **std must stay compilable by boot** to enter the floor — so std can only use new syntax if boot has it. |
| **Performance / emission** | **implement** | implement | Behavior is unchanged, so the floor keeps working and the dev loop matches the shipped artifact. |
| **Semantic change** | not synchronized (boot stays on the 0.2.0 surface) | implement | No oracle synchronization needed; only the 0.2.0 floor must stay green. |

Cost is bounded: `for` is sugar that the checker lowers to an index loop;
`=> return e,` and `/* */` are parser-level; `?`/`ok_or` are two prelude
declarations.

---

## 1. Current state

### 1.1 What is already strong (protect it)

- **Self-hosting is closed**: mirror → child → grandchild byte-identical;
  boot cross-builds under musl; three platforms at 154/154 suites with
  byte-identical canaries; `rho-0.2.0.wasm` double-build identical.
- **The differential floor** and three byte-parity legs (tokens / AST /
  types) plus a self-hosting ring — this is the discipline the whole plan
  leans on.
- **The memory runtime**: 15 size classes (16…2048) with per-class free
  lists, a bump fallback for large blocks, 64 KiB `memory.grow`, a named
  OOM panic, and an i32-heap-wrap guard.
- **Structured control flow**: `while` emits `loop`/`block`/`br_if`, not
  goto spaghetti.
- **Native groundwork is real**: `libs/compiler/backends/native` (~620
  lines at the baseline) holds target descriptors with **calling conventions as data**
  (aapcs64 / sysv / win64, win64's shadow space included), a deterministic
  linear-scan register allocator, and a byte-level asm builder with rel32
  fixups — 8 white-box rows. **Since then it has grown into real
  codegen** (integer ISel for amd64 and arm64, load/store on both, block
  arguments) and a static **ELF64** writer whose two hand-written demo
  images `exit(42)` under docker. **No real rho program has been
  compiled natively yet, and there is no differential native leg** —
  `tools/native_smoke.sh` runs hand-written byte blobs, is **not** a
  gate leg, and SKIPs without docker. The remaining path (Call first —
  the wasm kernel fns are not native fns) is the 0.3.0 release (§2.4).
- **Size**: 45.9k lines of rho in `libs/`, 36.6k lines of C in `boot/`.

### 1.2 Gaps that block production

| # | Gap | Measured evidence |
| --- | --- | --- |
| **L1** | **No host FFI.** `extern name : fn_type;` parses and prints but has no semantics; boot emits only `fd_write` and `proc_exit`; prelude anchors are `io_read/io_write/io_open/io_close/str_ptr/slice_ptr/str_from_bytes`. A rho program can print and exit — nothing else. | source + prelude |
| **L2** | **No `unsafe`, no user intrinsics.** `intrinsics.` and `__`-prefixed names are prelude-only, so users cannot write an arena, a `memcpy`, a ring buffer, or a SIMD kernel. | `spec.md §1.2` |
| **L3** | **No loop syntax.** `for` is reserved (`syntax.md §2.1`) but does not parse. The tree holds **948 `while`, 21 `loop`, 0 `for`**. | counted |
| **L4** | **Index/len type mismatch.** The spec says the index type is `usize`; `Vec.len`/`Map.len` return `i32`, and `make`'s count is still an **i32** want. Recounted 2026-10-10 after slice 10: **1,614 `as i32`** + **577 `as usize`** across std+libs+tests (libs alone 1,455 / 440). **NOW REGISTERED as `TODO.md` N1.0 slice 11** and scheduled with this wave: 11c the integer-literal width suffix (A1, 0.2.x), 11a the range-bound literal adaptation (A2, 0.2.x), 11b the count type itself — **breaking, but landing in 0.2.x under §0.2's defect carve-out** (the amendment above; `spec.md` §10 promise 2a). The position is a count, and a count is `usize`. | counted, registered |
| **L5** | **`?` cannot cross channels.** `?` on an `Option` inside a `Result`-returning function is refused, so `?` appears **0 times** in 45.9k lines. | checked |
| **L6** | **Match arms cannot be statements.** `=> return e,` does not parse, so every branch needs braces. | checked |
| **L7** | **No block comments.** `/* */` does not parse. | checked |
| **L8** | **No tail calls, no iterators.** wasm has no TCO and stack overflow is a named panic, so deep recursion must be hand-written as `loop` + state. `.each(` is used **0 times** despite existing. | counted |
| **L9** | **std is the performance floor.** `std.io` has **3 public functions**: `read_file` accumulates with `out = out + piece` (**O(n²)**), `read_line` issues **one syscall per byte**. `Vec` has 6 methods, `Map` 7; no `pop`/`insert`/`sort`/`with_capacity`/`fold`; **602 `Vec { buf: [], n: 0 }` literals** leak the representation. | source + counted |
| **L10** | **Kernel bloat.** A float-free ~20-line program emits 6062 WAT lines, of which the f64 formatting family is **1930 (~32%)**. | `--emit-wat` |
| **L11** | **No escape analysis.** Every struct literal is one `k.alloc`, every buffer one `k.buf_alloc`; the lowering has no frame-slot path. | `ir/lower.rho` |
| **L12** | **Bounds checks are unconditional.** `emit_bounds_check` is a compare plus panic with no elision anywhere in the tree. | source |
| **L13** | **Formatter verbosity.** `rho fmt` expands `if x > 0 { return 1; }` to three lines but leaves `match` arms on one line — two densities in one language — and gate leg 4 requires every file to be fmt-clean, so compact control flow is physically inexpressible. **Owned by R14**; measured worse than recorded: the tree also folds **1,120** single-line control statements under a 60-column budget, so one character of editing reflows a line and the diff stops being trustworthy (§14 reproduces the count). | `rho fmt` |
| **L14** | **The amd64 window stores are disp8-only.** `emit_win_gpr`/`emit_win_f64`/`emit_win_f32` (`backends/native/iselh_f32.rho:160-190`) carry mod=01 with `disp as u8` — seat 16's store (disp 128) truncates to 0x80 and mod=01 sign-extends, landing **128 bytes BELOW the window**; the callee's disp32 reads then answer stale stack. Latent since landing: `ARGWIN_CAP` was 12 (max disp 88) and no smoke fixture exec'd past 14 spilled lanes (disp 120) — the cap-64 raise exposed it the same day (native154: 18 spilled, the last two args' stores corrupt, amd64 answers 253/junk where arm64 answers 300 whole). The float twins carry the same break: a 26-f64 call (18 spilled, seats 16–17 = disp 128/136) answers 300.0 where the sum is 351 — the last two args lost, the int ladder's exact shape (the 24-f64 probe at 16 spilled answered whole, disp 120 still inside disp8). The spill family's own `emit_slot_modrm` carries the two-form law (`d >= -128` → disp8, else mod=10 + disp32) — the window family owes the same branch. Red witness: `tests/ir/native157.rho` (the ladder — amd64 breaks exactly past seat 15, wasm + arm64 answer whole). | `iselh_f32.rho` window family |

> **L4 measured correction (2026-10-07)** — the L4 row is the
> baseline (`9c21342`) measurement, and **two of its three clauses no
> longer describe the tree**. (a) `std/collections` has **no `len`
> method at all** (no `fn len`, no `.len()`), so the named APIs do not
> exist; (b) the **builtin `len` returns `usize` on both compilers**
> (`boot/src/check_stmt.c`, `check/lib.rho`) — the mismatch was never
> in `len`, it is in the counters and the residual casts; (c) the casts
> are **939 across 69 files** now (1007 at the correction, 869 at
> baseline), and **172 of them were spent by W.R16** — the residue is
> mostly unrelated to `len` (`num as i32` in arithmetic), so "spend
> all the casts" was always the wrong target; what §2.2 fixes is the
> LAW, the counter annotations, and the two compilers' agreement.
> The baseline numbers stay as recorded per §14; this block is the
> dated correction.

### 1.3 Existing defects to fix in 0.2.1

- **B1** `runner.run_paths` uses an insertion sort that never displaces the
  element at the insertion point, so the report order is wrong — and **no
  test asserts order**, which is why the bug survived.
- **B2** `parse_i32` silently yields 0 for a malformed `// exit:` header, so a
  typo silently pins 0.
- **B3** `eprintf` was added to boot's prelude after the `v0.1.0` tag
  without amending the freeze audit, and has **zero test coverage**.
- **B4** `README.md` still says "pre-0.1.0" and `docs/freeze-audit.md`
  carries stale counts.

---

## 2. Release scope

### 2.1 0.2.1 — the production floor

Without these, "write efficient, safe wasm" is not achievable.

| # | Item | Class | Acceptance |
| --- | --- | --- | --- |
| **R1** | Fix B1–B4, including a **new order-asserting test** for B1 | — | white-box + diag green |
| **R2** | `fmt` short-block single-line law — **superseded by R14**; the 60-column fold is withdrawn | non-language | — |
| **R3** | Escape analysis / frame-slot allocation | A4 | M9 |
| **R4** | On-demand emission, extended from the kernel **to user-type walkers** | A4 | M4 |
| **R5** | Bounds-check elimination on checker-proven cases | A4 | M3 |
| **R6** | `for i in a..b` / `for x in slice` | A1 | syntax identical on both compilers; leg 2f |
| **R7** | Statements in match arms | A1 | branch boilerplate shrinks |
| **R8** | Nested block comments | A1 | wired to the comment side table |
| **R9** | `?` cross-channel + `.ok_or` / `.ok_or_else` | A2 | `?` appears in library code |
| **R10** | Host FFI: two-segment `extern`, minimal import set, `--export`, `--import-module`, `--no-entry`, wasm memory flags | A2/A3 | M1 |
| **R11** | `unsafe` + `intrinsics.core` + `intrinsics.wasm` | A1/A3 | M2 |
| **R12** | `std.time` (clock anchor + pure-integer calendar + format/parse) | A2 | M11 |
| **R13** | `std.rand` (pinned PRNG + explicit seed + distributions) | A2 | M11 |
| **R14** | `fmt` layout law: **braces always break**, no width budget (`spec/formatting.md` §3) | non-language | both printers byte-identical; tree re-fmt'd; idempotence re-proven |
| **R15** | `fmt` closure path: §3.1 exception-free — retire the closure carve-out (`spec/formatting.md` §7.1) | non-language | both printers byte-identical; no `let` inside any inline body; closure goldens hand-written |
| **T1** | Static-dispatch law: white-box test proving a bound call emits a **direct call** | non-language | battery |
| **D7** | Also in 0.2.1: `never` (contextual keyword) + two lints (`+=`, bare variant names) | A1 | — |

### 2.2 0.2.2 — the index unification, then standard-library productivity

- **The index/`len` unification to `usize` — the FIRST item of the
  0.2.x line** (recorded 2026-10-07; it is the one gap whose cost
  grows with every wave that touches an index). **LANDED IN STEPS
  1-3 as `W.R16`, 2026-10-07, AND STEP 4 as N1.0 slice 10,
  2026-10-10 — the row is COMPLETE.**
  (1) **THE LAW** — `type-system.md` §20 landed: `len` returns
  `usize`, an index / slice bound / `make` count is a `usize`
  position whose consumer type adapts literals, widths never mix
  implicitly (§1/§13), a non-integer slice index is a compile error,
  and two **transitional acceptances** ride until 0.3.0 — a `string`
  receiver accepts any index lane, and unchecked slice bounds
  saturate — each now with defined behavior instead of broken output.
  (2) **SPEND THE CASTS** — 172 landed (not the ~1007 first estimated:
  most `as i32` sites are arithmetic, not `len`). (3) **ALIGN THE
  COMPILERS** — this is where the plan's own pre-landing reading was
  wrong twice over, and the correction is the interesting part: the
  divergence was **not** a diagnostic difference but a **miscompile**.
  Boot accepted `xs[i64var]` (load AND store), `s[1.5]` and
  `xs[1.5..2]`; the emitter fed the index into an **i32 local**, so
  the build succeeded and produced an **invalid module**
  (`local.set` type mismatch; `rho run` exits 20 silently,
  `wasm-validate` names the byte), and self emitted the same invalid
  module for the unchecked float bounds — **defect 93**. The fix is
  the lane law now in §20: the index site checks in the VALUE's own
  domain and then lands on the i32 address lane, so `xs[2³²+k]`
  **traps and never silently reads `xs[k]`** — both compilers agreed
  there, and self's refusal text matched boot's. **STEP 4 LANDED as
  N1.0 slice 10, 2026-10-10**, so the "every integer width RIDES"
  state this paragraph describes is GONE: index AND slice bounds now
  demand `usize` exactly, one refusal text on both sides (`index needs
  usize, got '<t>'` / `slice bound needs usize, got '<t>'`), and the
  ~380-cast corpus migration went with it. What survived the tightening
  is the EXPLICIT CAST path, and it is §3's own law, not a hole: an
  integer cast wraps, so `xs[(2³²+1) as i64 as usize]` is an IN-BOUNDS
  read of the WRONG element — pinned deliberately as defined behavior
  (`tests/lang/index_cast_wrap_inbounds_test.rho`, beside
  `index_cast_wrap_trap_test.rho` for the negative-i32 sibling that
  DOES trap). Step 4 bought compile-time diagnostics exactly as
  predicted below — every access keeps its runtime bounds check either
  way, since elision only ever covers the proven forms. **THE ROW IS
  NOT CLOSED**: what remains is the OTHER half of L4 — `Vec.len`/
  `Map.len` and `make`'s count are still typed `i32` — now registered
  as `TODO.md` N1.0 **slice 11** and scheduled with this wave (11c the
  literal width suffix, A1/0.2.x; 11a the range-bound adaptation,
  A2/0.2.x; 11b the count type itself — the breaking half, which
  §0.2's DEFECT CARVE-OUT as amended above moves INTO 0.2.x with
  them, since a negative count is a value no count can hold).
- `Vec.new/with_capacity/pop/insert/remove_at`, `Map` entry API + `reserve`,
  **fields made private** (kills the 602 representation literals).
  [AMENDED 2026-10-10: the language has NO field visibility —
  `module-system.md` §5 now says so outright, since the grammar is
  `field := ident ':' type` and the two tiers cover items only. So
  "made private" was never a language act available to 0.2.1; the
  surface was mitigated by accessors (`Vec` ships 12 `pub fn`
  methods over 2 bare fields) rather than closed. **The consequence
  is recorded because it sizes a later wave**: every field is
  public and frozen, so `Vec.n: i32 → usize` reaches every importer
  and cannot be staged behind a privacy change first — it is
  `TODO.md` N1.0 slice 11b's breaking half.]
- `ByteBuf` + `push_str`; `read_file`/`read_line` rewritten on it — this is
  what `spec.md §5` already promised ("byte-buffer accumulators supersede
  `s = s + piece`").
- `sort` (stable), `binary_search`, `bytes_starts_with` / `bytes_contains`,
  integer/float `parse` and `to_text`.
- Zero-allocation pipelines: `fold`/`map`/`filter` written as index +
  callback (no lazy sequence type is introduced).
- `std.fs` (directory listing, rename, remove, metadata, seek, append),
  `std.process` (env/args/exit codes/stdio handles), `std.encoding`
  (hex/base64), `std.hash` (FNV/SipHash + **sha256 seeded from the existing
  `boot/src/sha256.c`**, saving a fresh correctness audit).
- `std.wasi` completion: `args`, `environ`, `clock_time_get`, `random_get`,
  the full `fd_*` set, `path_*`, `proc_exit`, single-threaded `poll`.

### 2.3 0.2.3 — ABI, threads, resources, iteration

The largest wave, isolated on purpose (§11 D20).

**Slice ladder** (expanded 2026-10-07 evening into `W.0.2.3a`–`j`,
smallest-unblock-first; `TODO.md` governs each slice's pins):

- **W.0.2.3b TUPLES — first, deliberately** (2026-10-07 evening;
  the register's item 1, pulled forward from §2.5 #1). Four reasons
  it precedes the two migration-heavy slices below: it is pure **A2**,
  so it touches **zero** existing programs and can therefore land
  BEFORE the counting-law amendment rather than after it; it is the
  **head of the 0.4.0 chain** (tuples → `#[repr(C)]` by-value →
  `dyn`), so deferring it defers the item that needs a T1 revision;
  the friction is **daily and already visible** — `Map` ships
  `keys()` and no `entries()` because an entry IS a `(K, V)` pair;
  and the Iterator protocol (W.0.2.3h) is pair-shaped throughout
  (`next() -> Option[(K, V)]`, `zip`/`enumerate` yielding `(i, T)`).
  NOT a value-model change: enum payload slots are already inline
  multi-field values (`type-system.md §15`), so this is a type
  identity plus the tuple literal as a new expression kind.
  **Design decisions to settle before code** (each is a spec
  question): element access form (the language has **no** positional
  access today — every field read is named); destructuring and tuple
  patterns in the pattern grammar; `(e)` vs `(T,)` disambiguation;
  comptime behaviour (fold or refuse by name, never silently);
  fmt/dump shape; and **where the code lives** — this wave must touch
  `check/lib.rho` (5.7k lines) and `ir/lower.rho` (8.3k), both
  already over the file-size law, so the tuple code lands in NEW
  files and the wave repays part of that debt.
- **W.0.2.3c ARRAY TYPES `[N]T` — third, and the one gap that was
  never on any register** (found by the 2026-10-07 review). The spec
  has **zero** array types and `make` is the only fixed-size
  allocation, **on the heap** — so there is no way to put a buffer in
  a frame slot *by type*. For a language that calls itself
  systems-level that is the capability, not a nicety, and it is why
  this lands with the same reasoning as tuples: pure **A2**, an
  aggregate-value identity change, sharing their implementation
  surface, and ahead of the two migration-heavy slices. It even has a
  free synergy — W.R5's const-width pass already proves constant
  indices on a literal-backed value, which is exactly what
  `let buf = [0; 4]` is. **The decision that matters** is where an
  array lives: wasm has no vector locals, so it is either a
  **frame-slot block** (generalizing W.R3's frame-slot emitter),
  always heap (today's only path), or scalarized when small. That
  choice decides whether arrays are worth having on wasm at all, so
  it is settled first, in the open, before any code. The rest of the
  checklist (repeat-literal folding against the existing `comptime`
  machinery, the three-way `[` grammar, N's domain and cap,
  copy-vs-reference on assignment, the §15-slotwise operator defaults
  with `Ord` still non-derived, and new-file placement against the
  file-size law) is in the `TODO.md` entry.

- **The fixed ABI** (§3) — C ABI plus the minimal extension, plus
  `--emit-header`.
- **Threads and capability gating** (§4).
- **Traits and resources** (§5): `Drop`, marker traits, `derive` opt-in,
  `Default`, and **`Clone`** — the deep-copy trait the register used
  to hold back. It is not an ABI dependency (§3.4: "the ABI does not
  gain a generic deep copy"; D11's vtable pointer is user-registered),
  but shipping `Drop` without it leaves every copy site hand-written,
  so it rides this wave as A2 alongside `Drop`.
- **Method-level type parameters** — already promised by
  `freeze-audit.md` (the generic-`E` tail of `ok_or`); made explicit
  here because associated types (0.4.0) sit on top of it.
- `become` (tail call with frame reuse) and the `Iterator` protocol with
  `for`-in.
- `intrinsics.v128` (SIMD minimal set).

### 2.4 0.3.0 — the native backends

`TODO.md` Phase N in full, scheduled now (recorded 2026-10-07; it was
"0.2.x+" by label only and never scheduled): the amd64 + arm64
instruction selection, the IR→asm lowering, the object formats
(static ELF64 for linux, **Mach-O for darwin/arm64**), the own
assemblers, `std.native…` through rho-pkg, and the differential native
leg over the corpus plus the ring CI step. Self-hosted side only; the
language never changes for it (§4's counting amendment exists exactly
because of that). **Two surface moves ride this wave**: the index
**tightening** from §2.2 step 4 (the one breaking window), and
`intrinsics.native` (D6) — which had no consumer while it sat in
0.2.3.

### 2.5 The 0.4.0 register (recorded, ordered, not all scheduled)

Promoted out of the old unscheduled 0.3.0 register by the 2026-10-07
route. Ordered by dependency, and each item now carries a classification
(§0.1):

| # | Item | Depends on | Class / note |
| --- | --- | --- | --- |
| 1 | **tuples** | nothing — multi-field inline values already exist (enum payloads), so a tuple needs a *type identity* (Eq/Hash/Show/Ord, generics, walker demand), not a new value model | **PULLED FORWARD into 0.2.x** (2026-10-07 evening) as `W.0.2.3b`, ahead of the migration-heavy slices — pure A2, chain head, `Map` has no `entries()` without it, and the Iterator protocol is pair-shaped. It stays the head of this chain, so §2.5 #3 and #4 still wait on it. |
| 2 | **associated types** | the 0.2.3 method-gparams wave | A2 |
| 3 | **`#[repr(C)]` by-value aggregates** | #1 plus a D30/D34 opening (pointers-only today) | A2 + D34 revision. **Recommended to move into 0.2.x** (2026-10-07 night): additive, its prerequisite is landing in 0.2.3, the §3 ABI is **pointer-based by design** (`rho_obj` is the first field of every user object; the conversion is a cast), so nothing waits on it — and it unlocks the most common real C-interop shape after strings. Pending an explicit D30/D34 revision. |
| 4 | **`dyn` / trait objects** | #3, plus **a T1 revision** — T1 pins "no `call_indirect` outside the kernel" (`TODO.md`, landed `84ebf23`) and §5.5 records static dispatch as an asset. Note it also carries the runtime-inspection half this project has never had (no `type_name`, no downcast, no `is` anywhere in the spec) | A2 + T1 revision. **Stays after native**: nothing in 0.3.0's remaining path (Call, floats, the object formats, driver wiring, the differential leg) needs `dyn`, and the T1 story is stronger once a second backend constrains indirect calls by a real ABI |
| 5 | **`std.regex`**, **`std.net`**, **`std.term`** | native (0.3.0) — they "depend on target capabilities"; `std.regex` also needs a step-limit panic | A3 |
| — | **automatic `Ord` derivation** | — | **NOT SCHEDULED.** D27 keeps `Ord` non-derived and `type-system.md §15` states "no lexicographic auto-derive"; the old register listed it anyway. Reopening it needs a D27 revision plus a float/NaN law. Recorded as a reconsideration item. |

---

## 3. The fixed ABI (0.2.x) — C ABI plus a minimal extension

The goal is a **stable, toolchain-friendly boundary** that costs one header
field plus a small exported runtime surface, and that lets a C caller hold,
inspect, and release a rho object without copying.

### 3.1 Shape

```c
/* rho/abi.h — published by `rho build --emit-header` */
typedef struct rho_obj {            /* MUST be the FIRST field of every
                                     * user object, so the conversion is a
                                     * cast and not an offset lookup */
    uint32_t rc, wrc;               /* exact counts, per spec §1.1 */
    const struct rho_vtable *vt;
} rho_obj;

typedef struct rho_str { const uint8_t *data; size_t len; } rho_str;

struct rho_vtable {                 /* the C++/Rust vtable shape; the pointee
                                     * IS the existing walker table, widened
                                     * from 1 entry to 7 */
    void     (*release)(void *self);
    void     (*retain) (void *self);
    void     (*drop)   (void *self);   /* walker → user Drop hook (§5.1) */
    uint64_t (*hash)   (void *self);
    int      (*eq)     (void *a, void *b);
    void     (*show)   (void *self, rho_str *out);
    size_t   (*stride) (void);
    void     (*clone)  (void *self, void *dst); /* user-registered (§3.4) */
};

/* the exported runtime surface (C signature, ~8 entries) */
const char *rho_abi_version(void);
void       *rho_alloc(size_t n);
void        rho_retain(void *p);
void        rho_release(void *p);
size_t      rho_size_of(const void *p);
void        rho_pin(const void *p, void *out, size_t n); /* §3.5 */
void        rho_panic(const char *msg);
```

Three extensions total: **the header must be the first field** (so
`rho_obj*` aliases a user pointer), **`vt` is a pointer rather than a u32
walker id** (which also settles the "walker id versus code pointer"
portability question: an offset in wasm, an address natively), and **the
exported function set**.

`vt` pointing at a runtime-owned static table also keeps `spec.md §9` intact:
the walker table remains the only type channel, now reachable from C.

### 3.2 What the C ABI gives us for free

Calling conventions (already data tables in `backends/native`), symbol naming
and dynamic linking (`extern`'s provider hint *is* the library name), DWARF /
perf / sanitizers on rho objects, the entire C FFI ecosystem, and
bidirectional interop with anything publishing a C ABI (Rust, Go, Python).

### 3.3 Restrictions (without these the ABI rots)

- **FFI signature whitelist**: scalars, pointers, `string` (ptr+len), and
  enums only. **By-value aggregates are refused** — pass a pointer. This
  matches the existing scalar-only `Abi` tables exactly, so it costs nothing
  today, and the refusal gets a clear diagnostic.
- **No variadics across the boundary.** `printf`-style variadics exist inside
  rho, but default argument promotion is a portability trap.
- **Exported symbols are never minified** (`spec.md §7` gains a sentence).
- **No unwinding.** C++ exceptions must not cross rho frames; a rho panic
  crossing the boundary terminates the process after one stderr line.
- **C must never `free()`** — only `rho_release`.
- **Multi-value returns** lower to an sret out-parameter or are refused.

### 3.4 Deep copy stays §1.5

`spec.md §1.5` states there is no deep-copy operator; cloning is a
user-written constructor. That is kept. The vtable therefore carries a
**user-registered `clone` function pointer**, and a C caller clones by
calling *that*, per type. The ABI does not gain a generic deep copy.

### 3.5 Pointer validity: borrow = frozen

The string pool **reallocates and moves** (`kernel.c`, the in-place/realloc
append path). Therefore:

> A `(ptr, len)` handed across the boundary is valid **until the next rho
> call that can allocate or grow**. A caller that needs to hold it longer
> must call `rho_pin` to obtain an independent copy.

This is the single easiest place in the whole ABI to produce UB, so it is a
law, a diagnostic, and a robust-suite fixture.

### 3.6 wasm parity — one header, two targets

wasm has no C ABI, but the community convention (emscripten, wit-bindgen) is
exactly this shape: `(ptr, len)` for strings, `i32` handles, and an exported
allocator pair. Defining the ABI in that shape makes **the same
`rho/abi.h` valid for native and for wasm**.

### 3.7 The ABI conformance gate leg (D32)

`tools/gate.sh` gains a leg that compiles a C program with
`clang -std=c11 -Wall -Wextra -Werror`, links the rho runtime, and runs it on
**every target**:

```c
_Static_assert(offsetof(rho_obj, rc) == 0, "rc first");
_Static_assert(offsetof(rho_obj, vt) == 8, "vt at 8");
_Static_assert(sizeof(rho_str) == 2 * sizeof(void *), "ptr+len");
int main(void) {
    rho_obj *p = rho_alloc(64);
    rho_retain(p); rho_release(p);
    return strcmp(rho_abi_version(), RHO_ABI_VERSION) != 0;
}
```

The ABI becomes an executable contract rather than a documentation promise.

---

## 4. Threads and capability gating (0.2.x)

`TODO.md`'s Phase N fixes the policy: native backends are "self-hosted
side only; **the language never changes**" (and now, recorded
2026-10-07, they are the 0.3.0 release — §2.4). Therefore the counting law must
be amended now, and thread availability must be a **build-time capability**,
not a runtime probe.

### 4.1 Counting model: explicit `Shared[T]` / `Atomic[T]`

Retain/release stay pure-local syntax insertion (§1.4) for ordinary objects —
single-threaded programs pay nothing. Sharing is **explicit**: a value that
crosses a thread boundary lives in `Shared[T]` (atomic refcount) or
`Atomic[T]` (atomic slot). Atomic RMW still yields **exact counts**, so
§1.1's exactness survives; the amendment is that the insertion is atomic at
shared points.

Rejected alternatives: global atomics (every retain becomes an atomic RMW —
it would hollow out §1.4 and cost single-threaded programs), and a per-object
atomic flag (still needs a static discipline, only hides it).

### 4.2 `weak` is thread-affine

`weak[T]` views may only be used by the thread that created them; sharing one
across threads is a compile error. This keeps weak death observation
deterministic — the alternative (racy death timing) would violate §8.

### 4.3 Multithreaded programs sit outside the deterministic floor

Interleaving is nondeterministic, so byte-level comparison cannot apply. The
test protocol gains `// concurrent: true`; such cases are verified by
**repeat-run invariants** (run N times, compare the final state) and are
explicitly excluded from the canary and from byte comparison.

### 4.4 Capability constants (compile-time) plus a runtime named panic

Capability is a **root const**, overridable with the existing `--set` face
(`spec.md §6`), so dead-branch pruning (§6) removes the unavailable path at
compile time — zero size, zero runtime cost:

```
const have_threads: bool = true;    // --set have_threads=false prunes it
```

and, when a program declares a capability the host then refuses, a **named
panic** closes the gap: `thread: spawn refused by host`. Both halves are
needed: compile-time pruning for size, the runtime panic for honesty.

### 4.5 Target profiles (D19)

| Profile | Atomics | Notes |
| --- | --- | --- |
| `wasm32/wasi` | no | browsers without cross-origin isolation, most wasmtime configurations |
| `wasm32/wasi-threads` | yes | shared memory + atomics |
| native (`darwin-arm64`, `linux-amd64`, `linux-arm64`) | yes | one profile; both architectures have atomics |

A wasm module **fails validation** when it uses atomics on a
non-threads target, so this must be known at build time — never probed.

---

## 5. Traits, resources, and dispatch

### 5.1 `Drop` — the RAII gap (the blocker for §3 + §4)

`grep -rn "Drop|析构|destructor" spec/*.md` returns **nothing**: destructors
are entirely compiler-generated, so a user cannot write "release on scope
exit". Today the only tool is `defer` (22 uses), which does not compose into
a type and does not run on panic. For C handles and mutex guards — exactly
the workloads §3 and §4 open up — this is a blocker.

Design:

```
trait Drop { fn drop(mut self); }
```

Three laws, settled now:

1. **Panic paths do not run drop**, matching `defer` (§2): panic is
   process-fatal, so "resources are not released on panic" is acceptable
   because the process is ending. Users must not use drop for persistence.
2. **No resurrect**: inside `drop`, a value may not retain itself or move its
   own fields into an external container — otherwise §1.4 and the death check
   re-enter each other.
3. **`Drop` is a hook, not a replacement.** A type without `impl Drop` still
   gets the default walker (managed slots released). This is deliberately the
   **opposite** of `Eq`, whose impl "replaces the default entirely" (§15), and
   the asymmetry must be written down or the two mental models contaminate
   each other.

### 5.2 Marker traits (D25)

One marker family expresses "may cross a thread boundary"
(`Shared[T]`'s requirement, and `weak[T]`'s refusal). Markers are
**compile-time only** — no vtable entry, no walker, nothing in the §9 kernel
surface. Suggested names: `Sendable` / `Syncable`, or one `Thread*` family;
final naming is a review item.

### 5.3 `derive Eq, Hash` opt-in (D27)

There is no `derive` syntax today: the slotwise default *is* the derivation,
with the FNV-1a byte law pinned exactly (§15). But a struct with a `[]T`,
`fn`, `weak`, or `Result` slot has its default disabled and must hand-write
both `eq` and `hash` **while satisfying the byte law**. Add a
context-qualified `derive Eq, Hash` opt-in that changes no existing default.
`Ord` **stays non-derived** — §15's "no lexicographic auto-derive" stands.

### 5.4 `Default` (D28)

`T::default()` / `empty()`. With `Drop` landed, "construct a legal initial
value" becomes a real need rather than a convenience.

### 5.5 Static dispatch is already true — pin it (T1)

§15 already ends with "`[T: Eq]` / `[T: Ord]` / `[T: Hash]` as ordinary §8
bounds with **static dispatch**", and generic instances are monomorphized
through the `GInst` registry. So there is no dispatch performance gap. What
is missing is a **test**: a white-box row asserting that a bound call emits a
direct call and no table lookup, plus making the monomorphization blow-up
factor (M6) a visible gate metric.

### 5.6 Walker trimming (T2, folded into R4)

A float-free program still emits `k.eq`, `k.hash`, and per-type hash walkers
it never calls. On-demand emission therefore covers **user-type walkers**, not
just the kernel — same wave, same canary re-pin.

---

## 6. Syntax and ergonomics

### 6.1 `fmt` layout law (R14)

A brace is not an opportunity to save a line. The `{` opening a
block body and the `}` closing it each occupy their own line — for
control bodies, for match-arm bodies, and for bare block
expressions — and **no line width decides a fold**. A block
containing a `let` always breaks (a binding is a name the reader
must see standing alone); a braceless arm body stays inline
(`Ok(v) => f(v),`); a struct/enum *literal* is not a block and
keeps its one-line form.

The law withdraws R2's 60-column fold rather than extending it: the
cliff was the defect — **1,120** folded control statements in the
tree, **105** of them sitting one character from a three-line
reflow, which is a whitespace change wearing a semantic diff's
clothes. One density, no exception clause, is also the smaller text
for two implementations to mirror.

The full law, its status, and the four literal/shape rules that
were previously only in code comments now live in
**`spec/formatting.md`** — the contract both printers share. As
always the rule must land on **both** formatters
(`libs/compiler/fmt/lib.rho` and `boot/src/fmt.c`) in the same
wave, or gate leg 2e drifts. One carve-out survived the landing:
the closure literal (§3.5 of that document), which **R15 retired**
(2026-10-06) by deleting the inline branch rather than documenting
it further — goldens hand-written at two depths first, both
printers in one wave, both canaries byte-stable.

### 6.2 `for` (R6)

```
forstmt := [ident ':'] 'for' ident 'in' expr block
expr    := range | slice | Vec | any Iterator
```

Semantics fixed now, unchangeable inside 0.2.x:

1. range bounds are each evaluated **once**;
2. `for x in slice` binds an **immutable copy** — to write through, use
   `for i in 0..len(s)`;
3. the iteration takes a **snapshot** of `len` (pushing inside the loop does
   not extend it);
4. empty collections iterate zero times; `break`/`continue`/labels behave
   exactly as today;
5. it lowers to an index loop → **zero kernel growth**, satisfying §9.

`for` is also the main cure for L4: a loop variable needs no cast, which
removes most of the `as i32` casts **without touching the type system** —
and it has: the unification is now the FIRST 0.2.x item (§2.2), with
`for` having already done most of the work.

### 6.3 Statements in match arms (R7)

```
arm := arm_pat ['if' expr] '=>' (expr | block | stmt)
```

allowing `=> return e,`, `=> break;`, `=> continue;`.

### 6.4 Nested block comments (R8)

`/* … */`, nested, attached to the existing comment side table and line
stamps. Lexically risk-free: `/` followed by `*` cannot occur today.

### 6.5 `?` cross-channel + `.ok_or` (R9)

Prelude gains `Option.ok_or(self, e: E) -> Result[T, E]` and
`Option.ok_or_else(self, f: fn() -> E)`. Same-channel `?` semantics are
untouched (§12 stays as written). Two prelude methods on the kernel surface
are justified under §9 as growth of an existing mechanism.

### 6.6 `extern` (R10) — target-neutral, not wasm-shaped

```
extern "wasi" "clock_time_get" : fn(i32, i64, i32) -> i32;  /* two-segment → real symbol */
extern putc : fn(u8);                                         /* one-segment → 0.2.0 inert */
```

The surface promises only "an external symbol name plus an optional provider
hint". The binding rule is per target: for wasm the provider is the import
module; for native it is a library name (`.so` / `.dylib` / `.a`) plus the
platform's symbol decoration. **No WASI spelling enters the grammar** —
Phase N's "the language never changes" requires it.

`--export` produces a wasm export on wasm and an export plus a C header
(native). Flags `--emit-header`, `--import-module`, `--no-entry`,
`--import-memory`, `--initial-memory` are additive; the memory flags are
wasm-only and are documented as such.

### 6.7 `unsafe` + `intrinsics` (R11)

```
unsafe { … }                    /* contextual keyword; UB is the programmer's */
ptr[T]                          /* constructible only inside unsafe */
intrinsics.core.{alloc, free, realloc, memcpy, memmove, memset,
                 size_of, align_of, load, store, ptr_add, reinterpret}
intrinsics.wasm.{memory_size, memory_grow, table_size}
```

`intrinsics.v128` and `intrinsics.native` land with the native wave —
`v128` in 0.2.3, `native` in **0.3.0** (recorded 2026-10-07;
`intrinsics.native` had no consumer while it sat in 0.2.3). The split exists so
that "grow the linear memory" — a concept that does not exist natively — never
becomes a portable primitive.

New `type-system.md §19` defines the two layers; `spec.md §1.2` widens "the
only unsafe window" from the prelude to `unsafe` blocks **while stating that
the zero-UB promise still covers the whole safe subset**; §3's panic catalog
grows nothing (unsafe does not panic).

---

## 7. Time and randomness (0.2.1)

These are not conveniences — they are prerequisites for the gate itself and
for the FFI minimum.

**Why they are required**

1. **Gate correctness.** The differential floor demands identical stdout +
   exit from boot and self. A case reading the wall clock or ambient entropy
   diverges legitimately and the floor false-alarms. Therefore they must be
   **pinnable**.
2. **The FFI minimum** is exactly `clock_time_get` + `random_get`.
3. **Production need**: timestamps, ids, backoff, sampling, timeouts.

**Design rules (determinism first)**

| Rule | Consequence |
| --- | --- |
| Pinned algorithm, written constants | `std.rand` specifies the state transition and output extraction byte for byte, so the same seed yields the same bytes on both compilers |
| No ambient entropy by default | `rand.seed_from_os()` is explicit opt-in, documented as determinism-breaking, and **never used by the gate** |
| **Clock is a build parameter first** | `// set: fake_clock_nanos=…`; `std.time.now()` returns it when positive, otherwise it calls the anchor. Reuses the existing `--set` root-const law and is purely additive |
| Timezone is never ambient | an explicit parameter (fixed offset or a std table package); the host `TZ` is never read |
| Wall clock vs monotonic | `now_nanos()` is pinnable; `monotonic_nanos()` is explicitly **outside** the deterministic floor |
| Calendar math is pure integer | civil ↔ days implemented in std, never through libc, so libc version differences cannot change bytes |
| House style | follow `std/utf8/lib.rho`: "a package, never the kernel", total-over-valid laws, caller-decides-policy |

**New law — `spec.md §8.x`**: the only entrances to environmental
nondeterminism are `--set` build parameters (pinnable, usable in goldens) and
the explicit `seed_from_os()` (not pinnable, forbidden in the gate).
**Libraries must not implicitly read host time, entropy, timezone, or a
random source**, and calendar conversion must be pure integer math.

**Sibling modules** (the "and things like that" question):

| Level | Packages | Why |
| --- | --- | --- |
| **0.2.1** | `std.time`, `std.rand` | §7's three constraints; also the fixtures for legs 2f and 5b need them |
| **0.2.2** | `std.fs`, `std.process`, `std.encoding`, `std.hash` | `std.io` has 3 public functions today; any real CLI needs the rest. sha256 reuses `boot/src/sha256.c` |
| **0.4.0 (after native)** | `std.regex` (needs a step limit → panic), `std.net`, `std.term` | depend on target capabilities |
| **Never** | implicit-entropy `rand`, implicit local timezone, libc-based calendar/formatting | each would break §8 |

New anchors `clock_time_get` and `random_get` join the same additive wave as
R10/R11, so the canary is re-pinned once.

---

## 8. Metrics

| # | Metric | Today | Target |
| --- | --- | --- | --- |
| **M1** | A user program declares and calls host imports | impossible | possible (0.2.1) |
| **M2** | A user writes an arena / `memcpy` / SIMD kernel | impossible | possible in `unsafe` (0.2.1) |
| **M3** | Bounds checks eliminated on provable accesses | 0% | 100% (0.2.1) |
| **M4** | f64 family share of a float-free module | ~32% | < 2% (0.2.1) |
| **M5** | Tail-recursion depth after `become` | bounded by a panic | ≥ 10⁶ (0.2.3) |
| **M6** | Monomorphization blow-up factor | unmeasured | measured, threshold written down (0.2.3) |
| **M7** | `read_file` / `read_line` complexity | O(n²) / one syscall per byte | O(n) / buffered (read_file 0.2.2; read_line F2, 0.4.0 — measured under wasmtime, 1MB stdin: 0.058s buffered vs 0.222s byte-at-a-time, 245 syscalls vs 1,000,000) |
| **M8** | Compile time for a 5000-line file | re-baseline | baseline pinned, no regression |
| **M9** | Heap allocations for a non-escaping aggregate | 1 per literal | 0 (0.2.1) |
| **M10** | Module size / startup time | unmeasured | baseline + size-regression leg |
| **M11** | Time/rand pinnability: gate cases using them, byte-identical across compilers | none | ≥ 1 case per package (0.2.1) |
| **M12** | fs / encoding / hash coverage in the corpus | none | per-target suites (0.2.2) |

---

## 9. Gate legs

| Leg | Content | Why it must exist |
| --- | --- | --- |
| **2f** | Semantic equivalence floor: the same program written with old `while` and new `for` compiles to identical bytes | the one-time proof that 0.2.1 is additive |
| **5b** | `wasm-validate` + `wasmtime` over the unsafe and FFI fixtures | the only external judge for the new surface |
| **ABI** | `clang -Wall -Werror` C program + `_Static_assert(offsetof(...))` + real retain/release calls, on every target | turns the ABI from a document into an executable contract (§3.7) |
| **14** | Size regression: byte ceiling on benchmark fixtures (M4/M10) | stops the kernel from re-inflating |
| **15** | Performance smoke: reports M3/M7/M9 timings and counters (not a hard gate) | keeps "efficient" continuously visible |
| **profiles** | Every leg runs on **both** the single-threaded and threads profiles | the §4.5 promise must be tested, not assumed |
| **concurrent** | `// concurrent: true` cases run N times against invariants; excluded from canary | §4.3 |
| **2 (edit)** | Drop the hardcoded `128/128`; discover the suite count and assert zero failures | every added test file currently forces a gate edit |
| **9 (edit)** | Port map covers the new kernel surface and flags | keeps "white-box block ↔ spec clause" complete |

---

## 10. Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Re-cutting 0.2.x surface breaks the 0.2.0 promise | high | the additive law (§0), one-segment `extern` stays inert, `for` was pre-reserved, leg 2f |
| The `usize` migration (cast spend + law) | medium | **now the first 0.2.x item** (§2.2); the cast spend is A2-safe, the index tightening rides 0.3.0 as the one breaking window |
| Escape analysis introduces memory corruption | high | do it self-side first with the floor as judge, then synchronize; extend corpus memory-pressure rows |
| Walker/kernel trimming drops something reachable | medium | the decision is a pure function of the IR; floor + size leg + robustness suites |
| Bounds-check elision mis-proves | high | only checker-produced conservative proofs; unproven ⇒ check; dedicated fuzz |
| `unsafe` widens the unsound surface | medium | the safe subset's promise is untouched and stated as such; unsafe gets no UB detection, so it gets review discipline |
| ABI churn once C depends on it | high | `rho_abi_version()` + a 0.2.x freeze; the conformance leg makes drift visible immediately |
| Threads make the floor flaky | high | excluded by §4.3 with `// concurrent:` and repeat-run invariants |
| The 0.2.3 wave is too large | medium | ABI and threads are isolated there precisely so 0.2.1's regression surface stays small |
| Dual-implementation tax stalls progress | medium | §0.4 keeps language additions synchronized only where the oracle matters; optimizations may go self-side first |

---

## 11. Decision register

All decisions below are **accepted**. Numbering is final: D1–D34 keep
their numbers and their meanings. **D35** (recorded 2026-10-07) records the
release route after the fact — it schedules the native backends as 0.3.0 and
the old unscheduled 0.3.0 register as 0.4.0 (§2.5); it reopens no decision.

| # | Decision | Resolution |
| --- | --- | --- |
| **D1** | Are diagnostic texts part of the compatibility promise? | **No** — and they should keep improving. Only program behavior and product bytes are protected |
| **D2** | When is the ABI fixed? | **In 0.2.x** |
| **D3** | Are threads in scope? | **Yes, in 0.2.x**, gated by runtime capability, with a defined answer for thread-less environments (§4) |
| **D4** | Additive language surface on both compilers? | **Yes** (§0.4) |
| **D5** | `for x in slice` binding | An **immutable copy**; write through with `for i in 0..len(s)` |
| **D6** | `intrinsics` surface in 0.2.1 | **core + wasm**; `v128` in 0.2.3, `native` in 0.3.0 (§2.4) |
| **D7** | 0.2.1 extras | `never` + the two lints only; flags slip to 0.2.2 |
| **D8** | Which PRNG does `std.rand` pin? | **SplitMix64** |
| **D9** | What does the ABI expose? | Header layout + ptr+len strings + allocator entry points + **a per-type vtable pointer** in the header |
| **D10** | Cross-boundary pointer validity | **Borrow = frozen**; `rho_pin` for longer-lived copies (§3.5) |
| **D11** | Deep copy across the boundary | **§1.5 is kept**; the vtable carries a user-registered `clone` pointer |
| **D12** | May C allocate? | **No** — `rho_alloc` only; `free()` is forbidden |
| **D13** | ABI versioning | `rho_abi_version()`; frozen for 0.2.x; changes with the 0.3.0 native wave |
| **D14** | Width parameterization | **Parameterized** by `ptr_bits`, with identical field order and semantics; stride carried explicitly |
| **D15** | Counting model | **(B)** explicit `Shared[T]`/`Atomic[T]`; ordinary objects keep plain counting |
| **D16** | Can `weak` cross threads? | **No** — thread-affine; sharing is a compile error |
| **D17** | Multithreading vs the deterministic floor | **Excluded**, with a `// concurrent: true` header and repeat-run invariants |
| **D18** | Capability detection | **Both** — compile-time capability root consts (pruned by §6) plus a runtime named panic |
| **D19** | Target profiles | **Three**: `wasm32-wasi` (0.2.0), `wasm32-wasi-threads` (0.2.3), native (0.3.0) |
| **D20** | Which release carries the ABI + threads? | **0.2.3** |
| **D21** | Additive surface on boot + self | **Synchronized** (§0.4) |
| **D22** | New gate legs | **Approved** (§9) |
| **D23** | Write this document | **Approved** — `docs/production-plan.md` |
| **D24** | `Drop`? | **Yes, in 0.2.3. Not run on panic paths** (matching `defer`); no resurrect; it is a hook, not a default replacement |
| **D25** | Marker traits | **Compile-time only**, nothing in the §9 kernel surface; naming `Sendable`/`Syncable` pending review |
| **D26** | Walker trimming | **Folded into R4**, one additive wave, one canary re-pin |
| **D27** | `derive` opt-in | **`derive Eq, Hash` yes**; **`Ord` stays non-derived** (`type-system.md §15`); the 0.4.0 register's `Ord` row is a reconsideration item, not work |
| **D28** | `Default` trait | **Yes, in 0.2.3** |
| **D29** | ABI shape | **Borrow the C ABI with a minimal extension** (§3) |
| **D30** | FFI signature whitelist | Scalars, pointers, `string`, enums; **no by-value aggregates, no variadics**. **REVISED 2026-11-10 (session 140, the 0.4.0 opening): `#[repr(C)]` aggregates join the whitelist by value** — exactly the class type-system.md §31 settles (scalar-whitelist fields in declaration order, no header in the copy, sret by the platform rule); the tuple and variadics stay refused |
| **D31** | vtable form | **Pointer** (unifies wasm and native; tooling-friendly) |
| **D32** | ABI conformance gate leg | **Yes** (§3.7) |
| **D33** | Header flag | **`--emit-header`** |
| **D34** | `#[repr(C)]` by-value aggregates in 0.2.x | **No** — pointers only; a clear diagnostic, registered for 0.4.0 (§2.5 #3). **AMENDED 2026-11-10 (session 140): the 0.4.0 row is docs-first settled — type-system.md §31 carries the law whole** (the attribute seat, the scalar field law, the layout, the sret crossing, the ownership law: no Drop on a value copy, the roads' byte law). The 0.2.x move-on recommendation is overtaken: 0.3.0 shipped, the row rides 0.4.0 as scheduled, W.ffi-native consumes the table |
| **D35** | Release route: 0.2.x finishes the language, 0.3.0 = native, 0.4.0 = register | **Recorded 2026-10-07; amended twice the same day.** The `usize` index/`len` unification is the first 0.2.x item (§2.2) and `Clone` joins the 0.2.3 traits wave; the index *tightening* is the one breaking window and rides 0.3.0; the old unscheduled 0.3.0 register becomes the ordered 0.4.0 register (§2.5), with automatic `Ord` derivation excluded on D27. **First amendment**: `tuples` moves out of the register into the 0.2.3 ladder as `W.0.2.3b` (§2.3) — pure A2, the chain head, and a daily-friction item the shipped std API already routes around; §2.5 #3 and #4 still depend on it, so only the first link moved a release earlier. **Second amendment**: **array types `[N]T`** — a gap that was on NO register at all — join 0.2.x as `W.0.2.3c`, immediately beside tuples, for the same reasons plus the shared implementation surface. **Also decided**: `#[repr(C)]` by-value (§2.5 #3) is *recommended* into 0.2.x pending a D30/D34 revision, while `dyn` (#4) **stays in 0.4.0** — neither is a foundation for 0.3.0: 0.3.0's remaining path is Call, floats, the object formats, driver wiring and the differential leg, and the §3 ABI is pointer-based by design. D1–D34 keep their numbers and their meanings — this row records the route, it reopens no decision. |

---

## 12. Spec and documentation updates this plan requires

Not yet made — they land with the implementation that needs them.

1. `spec.md §1.1` — the header layout stops being "the implementation's, not
   law" and becomes **part of the ABI** for 0.2.x.
2. `spec.md §1.2` — the unsafe window widens from the prelude to `unsafe`
   blocks, with the safe subset's zero-UB promise restated.
3. `spec.md §1.4` — counting becomes pure-local insertion plus atomic pairs at
   shared points; §1.1's exactness is preserved.
4. `spec.md §8` — add the "product bytes are pinned, the system toolchain is
   a declared external input" clause (the native canary form) and the new
   **§8.x** environmental-nondeterminism clause (§7).
5. `spec.md §9` — argue the kernel growth for `ok_or`/`ok_or_else`, the
   intrinsics split, the clock/random anchors, and the ABI runtime surface.
6. `spec.md §10` — the **0.2.x clause**: the additive law, the three
   promises, the diagnostic exemption, the landing rule.
7. `spec.md §7` — exported symbols are never minified; the ABI artifact list.
8. `syntax.md §2`/`§4.3`/`§5`/`§7` — block comments, the two-segment
   `extern`, `for`, statements in arms.
9. `type-system.md §12`/`§15`/`§16` and a new **§19** — the `?` channel
   note, `derive`, `Drop`, marker traits, and the safe/unsafe split.
10. `spec.md §11` — the conformance map gains a row per new law, each with a
    `// spec:` anchor in a suite.
11. `spec.md §12` — the test protocol gains `// concurrent: true`.
12. `docs/freeze-audit.md` — a new "0.2.1 additive wave" section, plus the
    `eprintf` entry (B3).
13. `README.md` — the status line (B4).
14. `TODO.md` — the phase status log for this wave.

---

## 13. Release process for 0.2.1

1. **Canaries re-pinned in the same commit** as the emission-affecting change:
   `seed.wasm` + `seed.sha256` (R3/R4/R5 change emission), plus a
   `native-*.sha256` shape reserved for when native emission lands.
2. **Gate green** with the new legs; both wasm profiles exercised.
3. **`release.sh` as today**: three-platform cross build (darwin-aarch64,
   linux-arm64 via docker, linux-amd64 via qemu/alpine), hello smoke +
   **full suites** + canary byte comparison per platform, plus
   `rho-0.2.1.wasm` double-build determinism and `wasm-validate`.
4. **`RELEASE.md`** in English, `SHA256SUMS`, and the self-host ring verified
   (mirror → child → grandchild byte-identical) before tagging.
5. **Per-commit self-review** (AGENTS.md rule 2): no debug leftovers, no dead
   code, tests covering core logic and boundaries.

---

## 14. Evidence appendix — reproducing every number

```bash
# sizes and scale
find libs -name '*.rho' | xargs cat | wc -l                       # 45861
cat boot/src/*.c boot/include/*.h | wc -l                          # 36611
git ls-files 'tests/**/*_test.rho' | wc -l                         # 154

# ergonomics
grep -rho "^\s*while \|^\s*loop \|^\s*for " libs --include=*.rho \
  | sed 's/^ *//' | sort | uniq -c                                 # 948 / 21 / 0
grep -rho "as i32" libs --include=*.rho | wc -l                    # 869
grep -rho "{ buf: \[\], n: 0 }" libs --include=*.rho | wc -l       # 602
grep -rho "\.each(" libs --include=*.rho | wc -l                   # 0

# syntax gaps (all three refuse)
printf 'fn main() -> i32 {\n  for i in 0..3 { }\n  return 0;\n}\n' > /tmp/f.rho
./build/rho check /tmp/f.rho
printf 'fn g(o: Option[i32]) -> i32 {\n  match o {\n    Option.Some(v) => return v,\n    Option.None => return 0,\n  }\n}\n' > /tmp/g.rho
./build/rho check /tmp/g.rho
printf '/* x */\nfn main() -> i32 { return 0; }\n' > /tmp/h.rho
./build/rho check /tmp/h.rho

# formatter density: pre-R14 the one-line `if` folds to itself and
# the braceless arms fold with it; R14 breaks the `if` and keeps the
# arms (spec/formatting.md §3, §3.5)
printf 'fn f(x: i32) -> i32 {\n  if x > 0 { return 1; }\n  match x { 0 => return 2, _ => return 3, }\n}\n' > /tmp/b.rho
./build/rho fmt /tmp/b.rho

# the R14 migration sweep (spec/formatting.md §7 counts): the sites
# that must re-flow once braces always break
git ls-files '*.rho' | grep -v '^tests/diag/' > /tmp/rhofiles.txt
xargs grep -hcE '^\s*(else )?(if|while|for|loop)\b[^{]*\{.*\}' < /tmp/rhofiles.txt \
  | awk '{s+=$1} END {print "single-line control statements:", s}'   # 1120
xargs grep -hcE '^\s*match\b.*\{.*\}' < /tmp/rhofiles.txt \
  | awk '{s+=$1} END {print "single-line match statements:", s}'      # 143
xargs grep -hoE '=> \{.*\}' < /tmp/rhofiles.txt | wc -l               # 2847 arms
xargs grep -hoE '.+\{ [^{}]+ \}' < /tmp/rhofiles.txt \
  | grep -v '=> {' | wc -l                                            # 2469 others
xargs grep -hoE '\{ [^{}]+ \}' < /tmp/rhofiles.txt | grep -c 'let '   # 65 of them
xargs grep -hE '^\s*(else )?(if|while|for|loop)\b[^{]*\{.*\}' \
  < /tmp/rhofiles.txt | awk 'length($0)>=56 && length($0)<=59' | wc -l  # 105

# kernel size (M4): a float-free ~20-line program still carries the
# whole f64 formatting family
cat > /tmp/hot.rho <<'EOF'
fn sum(xs: []i32, n: i32) -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < n {
    acc = acc + xs[i];
    i = i + 1;
  }
  return acc;
}
struct P { x: i32, y: i32 }
fn mk(a: i32) -> P { return P { x: a, y: a + 1 }; }
fn main() -> i32 {
  let v = make([]i32, 8, 0);
  let p = mk(3);
  printf("{}\n", sum(v, 8) + p.x);
  return 0;
}
EOF
./build/rho build /tmp/hot.rho -o /tmp/hot.wasm --emit-wat
grep -c "" /tmp/hot.wasm.wat                                  # 6062
awk '/^  \(func /{f=($0 ~ /f64|float/)?1:0} f{n++} END{print n}' \
  /tmp/hot.wasm.wat                                          # 1930

# unused walkers (T2): never compares, never hashes, still emitted
cat > /tmp/t2.rho <<'EOF'
struct A { x: i32, y: i32 }
struct B { p: string, q: bool }
fn main() -> i32 { let a = A { x: 1, y: 2 }; let b = B { p: "hi", q: true };
  printf("{}\n", a.x); return 0; }
EOF
./build/rho build /tmp/t2.rho -o /tmp/t2.wasm --emit-wat
grep -oE '\$f[0-9]+_[a-zA-Z0-9_.]*' /tmp/t2.wasm.wat | sed 's/.*_//' | sort -u \
  | grep -iE "eq|hash|walk"   # k.eq k.hash k.hash.B k.strequal k.walk.B ...

# std performance floor (M7)
grep -n "out = out +" std/io/lib.rho        # read_file and read_line
grep -c "pub fn" std/io/lib.rho             # 3

# no user destructor (§5.1)
grep -rn "Drop\|析构\|destructor" spec/*.md  # no hits

# the pool moves, which is why borrow = frozen (§3.5)
grep -n "K_OFF_POOLTOP\|in-place/realloc" boot/src/kernel.c

# ABI tables already data-shaped (native/lib.rho) and no Drop yet
wc -l libs/compiler/backends/native/lib.rho # ~620 at the baseline

# Phase N policy and the baseline (roadmap: index in TODO.md, rows per phase)
grep -n -A9 '^# Phase N' docs/roadmap/phase-n-native.md   # the 0.3.0 policy paragraph
git log --oneline -1                        # 9c21342
git tag -n99 v0.1.0                          # the historical 0.1.0 snapshot
```

---

## 15. Summary

rho's rigor is not the problem; its *outlets* are. This plan adds exactly
three things the language cannot do without — a **host boundary** (§3), a
**memory escape hatch** (§6.7), and **allocation-free hot paths** (§2.1
R3/R5) — plus the syntax and standard library that make ordinary code
readable and fast. Everything else keeps the promises that make rho worth
caring about: zero UB on the safe subset, byte-level determinism, a kernel
that grows only with a mechanism, and a test law where every clause has an
anchor. All of the 0.2.x work fits inside **0.2.x**; the two later
releases are the native backends (**0.3.0**, §2.4) and the breaking
register (**0.4.0**, §2.5), both scheduled after it.