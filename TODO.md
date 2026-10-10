# rho — the roadmap

Work started 2026-09-27. This file is the binding plan for the rho
language toolchain in this repository. The previous project
(`~/Developer/ningh-o/monorepo/rho`) is **reference only**: its specs
may be consulted for the language law, its corpus programs may be
adapted as test data, but **no implementation code is ever copied** —
every line here is written from scratch.

## The mission

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

The language's shape — the binding law of `spec/` — in brief:
struct types are **non-null references** (there is no `new`, no
pointer type former, no dereference); equality is **Eq everywhere**
(slotwise defaults, home-module impls replace them) with **no
identity comparison** — addresses are never observable; `mut` is a
**declaration-site view** on handle bindings; there is **no `dyn`**
in 0.1.0 (the keyword stays reserved); the allocator **reclaims**
(zeroed on reuse, weak-count-gated).

The version ladder (spec §10): **0.1.0** tags when boot is done and
freezes the language surface; **0.1.x** is standard-library
completion only — additive, boot takes bug fixes and std's
kernel-mechanism surface, never language law; **0.2.0** is
self-hosting — the compiler rewritten in rho, in strictly 0.1.0
rho, compiled by boot to **one wasm module**, with `rho-boot`
released prebuilt for darwin/aarch64, linux/arm64, and linux/amd64;
later evolution happens only on the self-hosted compiler.

The delivery order is fixed:

1. **boot** — a complete rho → wasm compiler in C supporting the verbs
   `build` / `check` / `fmt` / `run` / `test`, with exactly one
   backend: **wasm32-wasi**. Nothing else starts before boot is done.
   Boot done = tag **0.1.0**; the language surface freezes there.
2. **standard library** (0.1.x) — the basic packages first (io,
   collections), then the rest (utf8, json, wasm). Additive only;
   nothing else rides the 0.1.x line.
3. **self-hosting + releases** (0.2.0) — the compiler rewritten in
   rho (strictly 0.1.0 rho), compiled by boot to one wasm module,
   graded behaviorally against boot; `rho-boot` released prebuilt
   for darwin/aarch64, linux/arm64, linux/amd64.
4. **rho-pkg** (0.2.x) — the package manager; 0.1.x is stdlib-only,
   so this is post-self-host work.
5. **LSP and editor plugins** (0.2.x+) — on the frozen grammar;
   lands before the native backends (re-ordered 2026-10-01).
6. **native backends** (**0.3.0**; scheduled 2026-10-07, was "0.2.x+"
   by label only) — self-hosted side only (std-library components;
   the language never changes). Followed by the **0.4.0 register**
   (`W.register`).

## Reset — the from-zero restart

The plan and the tree both restart; only the history is preserved,
elsewhere. A first implementation pass (2026-09-27, waves B0 →
B7.5d; the wave-by-wave log lives on the backup branch) ran under
an earlier, retired spec — the value/box model with `new`, `*T`,
unary dereference, and dyn — and was green under its own law (52/52
selftests, 39/39 fixtures, wasm-validate clean, wasmtime +
in-process agreement, determinism). The language has since been
re-constituted on the current spec; the first pass implements the
retired law and **none of it rides `master`**.

- **The backup branch.** The complete first pass — sources, tests,
  tools, history — is preserved on `backup/first-pass`. It is
  in-repo reference of exactly the standing of the external
  reference project: its design lessons inform the waves, its
  corpus programs and fixtures adapt as test data, but no
  implementation code is copied onto `master` — every wave is
  written fresh against `spec/`.
- **`master` starts from 0.** The first commit is the documentation
  alone (roadmap, spec, README, docs). Every toolchain file lands
  with the wave that builds it, tested in the same commit — so no
  two laws ever coexist in the tree and no green tick ever refers
  to the retired law.

## Working protocol (every phase, no exceptions)

- Expand each phase into small TODOs **in this file** before starting
  it. Each small TODO is one commit, message in English prefixed with
  the TODO id (`B4.2: checker — overload resolution`).
- **Every commit carries its tests, and they pass.** A red test blocks
  the commit. No skipped / ignored / known-failure markers anywhere,
  ever. A problem is fixed in the commit that triggers it or the
  commit does not happen — **no leftovers drift into later steps.**
- Mark a TODO `[x]` only in the commit that completes it (or the next
  one at the latest). Never mark ahead of the work.
- Every test run is time-capped; no unbounded waits.
- Any path that overwrites an executable writes to a temp file and
  renames.
- Determinism is checked continuously, not audited once at the end.
- **File size law**: no source file exceeds 2000 lines. When one
  approaches the limit, split it along a real architectural seam.
- Commit messages, code comments, and documentation are in English.
- Default branch is `master`.

## Phase 0 — fresh start

- [x] **T0.1** This TODO.md — the binding roadmap, correct order,
      complete feature coverage (boot → pkg → std → self-host →
      native → LSP), protocol laws recorded above.
- [x] **T0.2** README.md, LICENSE (MIT), .gitignore, Makefile
      (build + test targets), initial commit on `master`.
- [x] **T0.3** The spec — four fresh documents encoding the language
      law: `spec/syntax.md`, `spec/type-system.md`,
      `spec/module-system.md`, `spec/spec.md` (memory, compilation,
      determinism, versions, panic catalog). Plus a conformance map:
      every rule → the suite that will hold it.
- [x] **T0.4** `docs/development.md` (commands, layout, testing law)
      and `docs/ecosystem.md` (pkg, LSP, plugins — each with goal,
      dependencies, acceptance).

## Phase B — boot: the complete rho → wasm compiler (C11)

boot is arena-allocated, one-shot (one process, one compile), depends
on nothing outside libc, and implements **every** rule in the spec —
no placeholder stages. It emits wasm32-wasi binaries directly (own
serializer; WAT text available as a debug dump) and **runs them in
its own in-process wasm interpreter** — no external runtime on any
default path (`run`, `test` execute in process).

Layout under `boot/`: `include/` (headers) and `src/` (compilation
units), split so no file exceeds 2000 lines.

- [x] **B0.1** Skeleton: Makefile (clang, C11, `-Wall -Wextra
      -Werror`), arena allocator, string interning, dynamic arrays,
      string→ptr hash map, diagnostics (source locations, error
      catalog, exit codes: 1 compile error, 2 usage/--set refusal —
      **unknown flags and malformed invocations refuse with exit 2,
      never silently swallowed**), CLI verb dispatch (build/check/
      fmt/run/test), selftest harness (`boot --selftest` runs unit
      tests; `make test` wires them).
- [x] **B0.2** Value model of the compiler itself: types (Ty), AST
      node kinds, span discipline — decided and documented in
      `boot/include/rho.h` before the parser grows.
- [x] **B1.1** Lexer: the complete keyword set (`weak`, `make`,
      `panic` included; no
      `new`), identifiers, integer literals (dec/hex/bin, `_`
      separators), float literals (incl. exponent forms), booleans,
      single-line strings with the exact escape set
      (`\n \r \t \\ \0 \" \xHH \u{…}`), **fully verbatim
      triple-quoted strings**, all operators/punctuation, `?T`
      postfix, labels (`ident:`), line comments recorded in a
      side-table (never tokens — fmt's comment law). Normalizes
      `\r\n` → `\n`. Spans = byte offsets. Unit tests over a token
      fixture battery.
- [x] **B1.2** Lexer diagnostics: illegal escape, unterminated
      string, raw newline in single-line string, bad `\x`/`\u`
      digits, stray characters — each a named diagnostic with a test.
- [x] **B2.1** Parser — declarations: fn (generics, bounds, variadic,
      `mut` params, methods `fn T.name(self…)` / associated fns),
      struct, enum (unit/tuple/struct variants), trait (comma-
      separated members — signatures and default-bodied methods,
      trailing comma legal), impl (`impl Trait for Type`, generic
      targets `impl[T: Eq, Hash] Eq for Vec[T]`, bare-`self`
      receivers), const (inferred
      + annotated), static mut, extern, use (dotted + brace sugar +
      `as`), pub use (four forms), test blocks. AST dump verb
      (`--dump-ast`) for tests.
- [x] **B2.2** Parser — statements & expressions: let (annotated /
      inferred), assignment + all compound forms, if/while/loop with
      labels, match (patterns: literals, binders, `_`, variants
      tuple/struct-form, struct patterns through references,
      or-patterns, guards), return, defer, break/continue (+label),
      the full precedence ladder (11 levels + postfix; `as` at
      level 9), calls with `mut` argument markers, method/associated
      calls, field access, indexing, slicing (`a..b`, open ends),
      **struct literals `T { … }` (+explicit generics)**, `make`
      (both forms: zeroed and filled), unary `- ! ~`, closures
      (`fn (…) …`), `?`, path expressions, `weak.from(…)`,
      `panic(e)` (the divergence expression — never a call),
      **block tail expressions** (`block := '{' stmt* [expr] '}'`
      — one-token lookahead: `;` continues the statement list,
      `}` makes the tail).
      Parse-error battery tests (each malformed construct → named
      diagnostic).
- [x] **B2.3** Comment/end-line stamping for fmt (comment side-table
      + per-construct end_line), verified by round-trip tests once
      fmt exists; the parser records what fmt needs from day one.
- [x] **B3.1** Module loader: one file = one module; two lookup
      bases (user's dir, then entry's dir); `std` reserved segment;
      directory packages behind `lib.rho` facades; interior files
      package-private; subpackages closed; module-vs-item final
      segment (item imports); ambiguity errors naming both paths;
      `main` only in the root module. BFS load, cycle detection.
- [x] **B3.2** use-closure computation, `pub use` re-export
      resolution (four forms), root-const prelude status (visible
      everywhere, shadowing = error).
- [x] **B4.1** Checker I — symbols: locals → module items → root
      build params → prelude; overloads share a name (exact-match-
      unique resolution); method candidate sets (native methods +
      extension methods from the use closure); same-signature
      collisions name both modules; visibility tiers enforced.
- [x] **B4.2** Checker II — types: consumer-typed literals (i32/f64
      defaults, fit law incl. float range), const inference + builtin
      annotation pinning, `as`-only conversions (unified truncation),
      operator typing (same-type law, no mixed width), the `==` law
      (Eq everywhere, slotwise defaults, never-list, no identity —
      addresses unobservable; struct slot law — slice/fn/Result
      slots retire the default, weak slots invisible), references
      non-null, values-vs-
      references sharing law, **expression-oriented typing** per
      type-system §17 (block tail values, the unit law — unnameable,
      unbindable, always discardable; arm/branch unification with
      diverging arms exempt; the definite-exit law: `return`,
      always-evaluated `panic(e)`, both-branch ifs, exhaustive
      matches, break-free loops).
- [x] **B4.3** Checker III — the mut view law (§14: stores through
      handles — struct references, slices, strings; mut receivers;
      marker pairing both directions; `let mut p = p;` rebind
      idiom), closure capture law (any binding captureable: value
      locals by copy — `mut` value capture refused; managed locals
      — all five kinds incl. `weak[T]` and fn values — as shared
      views; mut params/receivers are handles-only per the two
      axes, spec §1.1), `?` channel law (Option/Result
      mixing refused), match exhaustiveness by scrutinee kind
      (syntax §7: enum — all variants or `_`; struct — `_` or an
      irrefutable struct-pattern arm; scalars/strings — `_`;
      refutable arms never close) + binder laws +
      or-pattern binder sets + guards never close exhaustiveness,
      pattern form law (braces vs parens vs unit).
- [x] **B4.4** Checker IV — traits: satisfaction is the impl block
      (checked at declaration; bare methods never satisfy;
      (trait, type) uniqueness per module; ambiguity naming both;
      default-body members resolve to the trait's default when the
      impl omits them; generic impls carry their own bounds prefix
      with per-instantiation verification) +
      native satisfaction for builtins (Show text kinds, Eq/Ord/Hash
      per operator; builtin-targeting impls refused); Show (§16);
      operator-trait laws (struct/enum targets only; home module
      only; sealed operator signature shapes; impl Ord requires
      impl Eq; impl Eq retires the default hash); bounds verified
      per instantiation (rides the B7.5 inference work); generic
      monomorphization keys.
- [x] **B5.1** Comptime: const/static folding fixpoint (cross-module
      through use bindings; cycles and non-comptime initializers are
      errors), `--set name=value` with the widened type face (bool,
      all integer widths, f32/f64, string; range-checked; refusal =
      exit 2), dead-branch pruning (only the live branch is checked
      and emitted; `use` in dead branches pruned).
- [x] **B6.1** wasm layer: binary module writer (sections, LEB128,
      deterministic ordering), WAT debug serializer, and the
      in-process interpreter (validate-and-execute; call-depth cap →
      defined `panic: stack overflow`; frames live in a flat frame
      arena, **never host-C recursion per frame** — the first pass
      segfaulted the native stack before its cap fired, do not
      inherit that; host wasi: fd_write,
      proc_exit; deterministic). First target: a hand-written tiny
      module round-trips through writer → interpreter.
- [x] **B6.2** Kernel runtime (emitted into every program):
      [landed complete — the base with B6.x/B7.x: reclaiming
      allocator, rc/weak glue, panic, decimal printer, string
      primitives (content eq, allocating concat), call_indirect +
      tables in the wasm layer, embedded prelude; the comparison
      walker engine with B7.5; the accumulation tails with F1.5
      (the shared builder walk, k.sb_fill/k.sb_zfill/k.append_ch,
      printf as ONE fd_write)]:
      **allocating with reclamation** — size-class free lists; a
      block is reusable exactly when `rc` and `wrc` have both reached
      0 (while `wrc > 0` a dead block stays in place for weak
      observation); zeroed on reuse (§1.3); `memory.grow` failure is
      the defined `panic: out of memory`; tapered growth increments
      at large sizes. rc/weak glue (retain/release on both counts
      — weak views are managed values: every copy retains `wrc`,
      every destruction releases it, drop walkers walk weak fields;
      immortal statics), panic (exit 101, one stderr line), decimal
      + float text printers, string primitives (concat, content eq),
      the accumulation tails under `format()`/`to_str`
      (`$w_copy`/`$w_grow`-style: in-place extension at the heap
      top, tapered copy path), fd_write/proc_exit tails. Prelude
      source (rho) embedded in the binary and compiled like user
      code (Option/Result, the operator traits, Show, printf-family
      anchors; the `get()`-family is ordinary source over the
      divergence expression — no intrinsic anchors; **the embedded
      prelude grows with the emitter waves**: exactly what each
      wave can compile, the generic accessors landing with B7.5's
      value receivers, the full set from B7.5 on). Plus the
      **comparison walker engine**: the iterative `==`/`hash`
      service — pair-memoized eq, node-memoized hash, gray-revisit
      cycle check → `eq cycle` / `hash cycle` panics; memo/mark
      state is **per comparison** (fresh at each top-level
      `==`/`hash`, discarded at its end — the walker is reentrant
      through user `eq` impls, nested comparisons get fresh
      state); per-type slot walkers are codegened and registered
      alongside the drop walkers (type-system §10).
- [x] **B6.3** Emitter I — the scalar core: main/_start, fn calls
      (ABI: scalarized slots; pairs for string/slice; sret for
      large aggregates), literals, arithmetic (wrap, MIN/-1,
      shift-mask, /0 %0 panic checks; float→int `as` saturates —
      trapping convert instructions are forbidden), comparisons,
      bool/&&/||,
      locals, if/while/loop, printf/eprintf/format desugaring
      (compile-time `{}` counting, to_str routing). hello-world →
      build → interpreter run green.
      [landed part 1: calls + literals + arithmetic with panic
      checks + comparisons + control flow incl. labeled break/
      continue + the divergence expression + prelude fn emission
      (prelude bodies now check like user code) + printf/eprintf
      desugaring over the text kinds (fmt-literal law, compile-time
      counting in the checker) + WASI memory export + the wasm-opcode
      byte pins + external legs (wasm-validate + wasmtime vs
      in-process) — landed part 2: the kernel float text printer
      (exact rational long division: bignum R/S, 17 significant
      digits + guard, half-even, trailing-zero trim; inf/nan/-0
      special paths) + f32/f64 to_str routing; `format()` rides
      B7.3 where string values exist; pairs/sret ABI rows ride their
      owning waves. B6.3 DONE]
- [x] **B7.1** Emitter II — references & structs: struct literals
      (zero-fresh objects; the **zero-safe field law** of spec
      §1.3 — non-zero-safe fields (struct, string, slice, weak,
      fn, and enums whose first variant is not zero-safe) must be
      initialized, zero-safe fields may be omitted and read
      zero), field access + stores through references
      (plain + compound + overwrite retain-new/release-old),
      methods + associated fns, assignment, rc insertion per the
      pure-local counting law (retain on copy into longer-lived
      places, release on destruction, container walk at the death
      check), defer LIFO on every exit path.
- [x] **B7.2** Emitter III — enums: tag dispatch, all three variant
      forms, match lowering (binders, guards, or-patterns,
      exhaustiveness), Option/Result + `?` propagation, enum `==`
      (Eq dispatch through payload slots) and `as i32` (tag); the
      prelude `get()`-family as ordinary source (`panic: unwrap on
      empty` via the §17 divergence expression; rides B7.5's
      value-receiver unification). Landed as emit.c + the new
      emit_enum.c/emit_i.h split (the 2000-line law): uniform
      [tag|payload-slot] rows per enum instance with lane unification
      (an 8-byte payload widens its slot; losing kinds bit-park via
      the exact reinterpret pairs, opcodes 0xBE/0xBF added and
      pinned), generic enums instantiate from the consumer's
      annotated type (checker-side want threading; free inference
      rides B7.5), or-pattern alternatives share one binder set
      (first alternative's locals, name-keyed reuse), multi-slot
      if/match values route through result temps (fixes the B7.1
      pair-if invalid wasm), struct fields of enum type sized/stored
      by their slot rows, `?` resolves its fail variant by channel
      and converts payload slots to the payload's own lanes on the
      success path. Mixed float/int payload slots refuse `==` (B7.5
      dispatch); managed payloads refuse cleanly until walkers.
- [x] **B7.3** Emitter IV — slices & strings: `make` (both forms;
      the zeroed form requires a **zero-safe element type**, the
      filled form takes any `T` — shared, not cloned — spec
      §1.3), len, indexing (bounds panic), slicing (open ends), `[]T`
      element stores, string concat `+` (over the copy tail),
      content `==`, byte indexing, string literals in a pooled data
      segment. Left-spine `+` chains flatten at emission (one
      allocation + N copies); all-literal chains fold into the pool.
      The amortized append: managed buffer blocks carry a capacity
      slot; cat results allocate half-again headroom; the two
      single-tail statement shapes — `s += e` and `s = s + e` — emit
      a kernel append that writes in place when the block is
      heap-resident, rc==1 (the counting law proves unaliased), and
      the tail fits the slack. The loop idiom `s = s + piece` is
      O(total).
- [x] **B7.4** Emitter V — closures: **counted capture boxes** —
      fn values are managed values (spec §1.1: copy retains,
      death releases every capture through the drop walkers;
      capture is an escape, captured objects never frame-sit,
      spec §8; capture-free fn values count nothing); fn values
      via table + trampolines, variadic calls (fresh slice
      materialization), labels (unique wasm labels, break/continue
      with label), self tail calls → loops (TCO), if/match/block
      values as expressions (unit rides the existing void ABI —
      no new ABI surface).
- [x] **B7.5** Emitter VI — generics & traits: generic free fns
      (call-site inference, bounds per instantiation, first-use
      monomorphization over the shared AST, TCO), generic
      structs/enums (explicit type args at use, pairwise unification
      in generic fns, tuple-payload ctor inference), generic methods
      (implicit owner-generics; **value-receiver unification on
      generic enums** — the prelude's Option methods need it);
      operator-trait + Show emission (impl Eq replaces the default
      `==`; `<` and its three derivations through lt; structural
      FNV-1a hash with the float normalization and the retire law;
      `{}` to_str routing incl. impl-Show user types); weak views
      (`weak.from`, `get() -> ?T` with the masked-death None;
      weak copies are managed — `wrc` retain/release per §1.1,
      exact counts); **comparison emission**: per-type slot walkers
      registered alongside the drop walkers over the kernel's
      walker engine (`==` and default `hash`, enum payload slots
      included — acyclic totality at any depth + the cycle panics
      per type-system §10; scalar-only structs may compare
      inline); the `intrinsics.` window gated prelude-only.
- [x] **B7.6** Emitter VII — statics: `static mut` as module-private
      globals — reads and writes inside the module's fns, comptime-
      folded initializers emitted as global inits; module privacy
      per module-system §5 (outsiders reach the state through fns).
- [x] **B8.1** `rho fmt`: canonical printer (2-space indent, one
      stmt per line, trailing commas, the block-tail law — a
      block's tail expression prints on its own line without a
      semicolon — normalized spacing per
      spec/syntax §8), the comment law (comments never dropped or
      edited; headers like `// out:` replay verbatim), fixpoint law
      (fmt ∘ fmt = fmt), round-trip parse identity. Format battery
      over every fixture in the tree at this wave; the battery
      re-runs over corpus and suites as B9.1/B9.2 land them, and
      every corpus program is fmt-fixpoint-clean by law.
- [x] **B8.2** `rho test`: the full protocol — file tests
      (`*_test.rho`, headers `// out:` `// exit:` `// set:`
      `// expect:` `// err:`), test blocks (`test "name" { … }`,
      white-box, emitted only under the verb), per-test isolation
      (fresh program instance), name-sorted collection, filter,
      honest zero-match exit 1, time caps.
- [x] **B8.3** Determinism + symbols: byte-identical rebuild law
      (compiler output hash pinned in tests), symbol policy (lib
      artifacts keep public names; cli/app minify all but
      `main`/`_start`; diagnostics never reference mangled names;
      `-g` keeps full names), `--emit-wat` debug dump (write the WAT
      beside the output).
- [x] **B9.1** Corpus: behavioral programs (adapted from the
      reference project's corpus — programs are test data) with
      goldens **regenerated by the new seed** and judged
      stdout+exit. Coverage checklist mirrors the conformance map:
      literals, arithmetic/overflow, control, references/rc, enums,
      slices, strings, weak, defer, closures, generics, traits
      (incl. generic impls + default bodies), eq/hash cycles and
      DAG-sharing equality, modules/packages, params/--set, panics,
      floats.
- [x] **B9.2** Suites in `tests/`: lang, modsys, eq (operator
      traits), print (Show), params (--set + folding), strops,
      multiline, diag (must-fail with `// expect:` substrings),
      robust (hostile inputs, time-capped). Every spec rule anchored
      `// spec: <doc> §<n>`; the §11 conformance map generates from
      the anchors.
- [x] **B9.3** Gate: `tools/gate.sh` — selftest, suites, corpus,
      determinism canary (rebuild → byte-compare), fmt fixpoint,
      and the **external legs: wasm-validate over every emitted
      binary plus a wasmtime run of the corpus** (the in-process
      interpreter is lenient by design — the first pass's invalid-
      wasm bugs were caught only by these legs; they are permanent
      gate members), all legs time-capped. `make test` = the gate.
      **boot is done
      when the gate is green and the conformance map has no empty
      rows.**
- [x] **B7.4-fix** The TCO/tail gaps (`type-system.md` §17,
      `syntax.md` §5): two pre-existing emitter bugs in B7.4's tail
      machinery, exposed by the widened suites. (a) **Function-body
      tail values**: `emit_fn` wrapped every body in the TCO loop
      and emitted `unreachable` past it, assuming value fns never
      fall through — false once blocks gained tail values, so
      `fn f() -> i32 { 5 }` (and every tail ctor) left its value on
      the void loop's stack → invalid wasm (wasmtime rejects; the
      in-process interpreter traps for value tails and passes unit
      ones). The body's normal completion now returns its tail; a
      unit body discards it; `unreachable` is only for a body that
      always returns/diverges. (b) **defer vs TCO**: a live `defer`
      ran before a self tail call (frame reuse), giving `3210`
      where a plain recursion gives `0123` — TCO was not
      semantics-preserving. A self tail call is now TCO'd only when
      no scope has a pending defer (defer wins; the call runs on its
      own frame and the defers unwind after it), so a deep
      defer-bearing tail recursion reaches the spec'd stack-overflow
      panic instead of looping. Tests: lang/expr (scalar/aggregate/
      generic/string/unit tails + tail self-call), lang/defer
      (unwind-order parity); suite 96/96. Found while widening the
      F1.4 suite.

- 2026-09-30: **B7.5 DONE** in six commits (1a the comparison
  layer — tag-dispatched enum ==, the eq/hash engines with sentinel
  black-marking, sbase-relative run bottoms, the memo-grow skip bug;
  1b the .hash() surface with byte-law goldens; 2 generic fns via
  check-time clone+recheck monomorphization — plus the scope-stack
  aliasing fix the clones exposed; 3 implicit owner-generics and
  value receivers, the prelude accessors as ordinary source,
  instance-keyed generic structs (layouts/walkers/steps); 4
  operator-trait dispatch (impl Eq/Ord/Hash, Show {} routing,
  instantiation-site contexts); 5a weak views (masked death, wrc
  counting); 5b managed slice elements over a per-kind walker
  family). Enum == with mixed slots, float/int-mixed slots, and
  managed enum payloads are all legal now (tag dispatch on the live
  variant); bare payload ctors infer free; Option[args] check the
  arg graph. Selftest 1406; wasm-validate + wasmtime legs over
  every battery. Known gaps parked: enum-element slicing/fills
  (per-variant retain walks), the WAT serializer truncates user
  fns, spaced struct literals inside slice literals hit the label
  ambiguity silently.

- 2026-09-30: **B7.6 DONE** — statics as mutable wasm globals
  (scalars one lane, strings a ptr/len pair; the writer's global
  initializers gained their const opcodes), reads/writes through
  global.get/set with the string-overwrite release, comptime-folded
  inits (the comptime law refuses the rest), consts fold inline at
  their reads (a gap dead-branch pruning had hidden), root-const
  fallback excludes statics (module privacy). Selftest 1411.

- 2026-09-30: **PHASE F DONE — v0.1.0 TAGGED. THE LANGUAGE IS
  FROZEN.** The freeze hardening probed the audit's candidate gaps
  into existence: bare unit-variant patterns (syntax §7 — the enum
  wins over like-named binders; the prelude None/Some idiom now
  parses) and enum elements in slices (fills share per-cell +1s
  through the variant-dispatched emit_enum_row_retain, literals,
  slicing, and stores all land; emit_elem_addr now scales arbitrary
  row widths — enum rows past a power of two multiplied nothing and
  cells overlapped). The canary refreshed with the deliberate
  emission change. docs/freeze-audit.md records the full pass: 43
  landed laws, five listed 0.2.0 items, no silent deferrals. Gate
  green at tag time: 1511 selftest checks, 92/92 suite file tests,
  78 wasm-validated binaries, wasmtime 36/36, no empty conformance
  rows. Next: Phase S (the standard library, additive only).

- 2026-09-30: **B9.3 DONE — THE GATE IS GREEN; BOOT IS DONE**
  (F1.1). tools/gate.sh runs seven capped legs: the pure-source
  rebuild + selftest (1511 checks), `rho test tests` (90/90), the
  determinism canary (rebuild twice + byte-compare against the
  committed seed.wasm + the sha256 pin), the fmt fixpoint over
  every parseable tree fixture, wasm-validate over every emitted
  binary (76 binaries: all nine suites + the canary), a wasmtime
  run of the corpus (36/36 agree on stdout + exit; the // set:
  cases rebuilt with their headers; stack overflow exempt — it is
  detected by the executing rho runtime's own cap, spec §3), and
  the §11 conformance map (no empty rows). `make test` IS the
  gate. The wasmtime leg runs through tools/wasmtime_leg.py.

- 2026-09-30: **B9.2 DONE** — the suites: 90 file tests over
  tests/{lang,modsys,eq,print,params,strops,multiline,diag,robust}
  (the corpus's 37 ride inside the same 90 under `rho test tests`),
  every rule anchored `// spec: <doc> §<n>`; tools/conformance.py
  generates the §11 map from the anchors and refuses empty rows
  (28/28 areas covered). diag carries 15 must-fail fixtures
  (`// expect:` substrings); robust holds hostile nesting, a
  2000-piece string chain, deep call towers, and wide slices under
  the runner's time caps. Two more checker gaps surfaced and
  fixed: all-diverging match arms skipped the exhaustiveness check
  (a statement match over a partial variant set compiled), and
  explicit struct-literal type args with wrong arity were silently
  ignored (Pair[i32] against Pair[T, U]). gen_corpus.py no longer
  drops `// set:` lines when stamping (the params corpus golden had
  stamped the UNSET behavior — self-consistent, testing nothing).
  The battery runs the whole tree: suites green (90/90), every
  parseable fixture fmt-fixpoint-clean, the conformance map full.
  Selftest 1511.

- 2026-09-30: **B9.1 DONE** — the corpus: 37 behavioral programs
  under tests/corpus/ (file tests through the B8.2 verb, `rho test
  tests/corpus` = 37/37), goldens stamped by tools/gen_corpus.py
  (always regenerated by the seed, never hand-written) covering the
  conformance checklist: literals/wrap/float-text, control+labels,
  match+enum-eq, Option/Result+accessors, structs/rc/reclaim-at-
  scale, weak, DAG-sharing eq, the structural hash, slices both
  make forms, strings/append/format compose, defer LIFO, closures,
  variadics, 100k TCO, generics (fn+struct+enum+methods), traits
  (Eq/Ord/Show, default bodies, generic impls with Eq bounds),
  statics, comptime folding, the --set face (4 types), six panic
  programs (OOB, unwrap, div0, stack overflow with the spec's exact
  panic line, eq/hash cycles), packages via lib.rho facades + pub
  use re-exports through qualified calls, verbatim triple quotes,
  and a composed whole-surface program. Every binary wasm-validates
  (37/0). The corpus probe flushed out and fixed nine real gaps:
  fmt printed loop labels after the keyword, mangled impl members
  with owner prefixes (a meaning-changing "fixpoint"), and dropped
  pub use stars; the checker never materialized default-body trait
  members for omitted impls (spec §4), typed generic impl receivers
  as the bare target (Cell[] not Cell[T]), missed impl-level Eq
  bounds in tvar comparison, mis-resolved explicit struct-lit type
  args in generic fns, and had no module-qualified calls/fields
  through facade re-exports; the emitter's format() lacked the
  Show routing printf had, variadic rests were string-only (now
  per-kind packing + the empty rest pair + the fn-type retype),
  and f64 struct fields stored raw through i64.store (invalid
  wasm the lenient interpreter hid — the validate leg caught it;
  now i64.reinterpret_f64). Selftest 1510.

- 2026-09-30: **B8.3 DONE** — determinism + symbols. The symbol
  policy (spec §7) lands as the wasm name custom section: cli/app
  artifacts carry none, lib artifacts (main-less entries) keep pub
  top-level fn names and minify internals, `-g` keeps every name;
  the loader skips custom sections (id 0) so run/test reload their
  own output. The determinism canary: tests/canary/seed.rho (a
  program over the whole emission surface) with its committed
  seed.wasm + sha256 — the sym battery rebuilds and byte-compares
  both; a deliberate emission change refreshes the canary in the
  same commit. The WAT serializer was rewritten (it truncated at a
  fixed 64 KiB — the parked bug): arena-grown, every binary section
  represented (tables, element segments, globals, call_indirect
  types, br_table vectors), sanitized unique fn ids. Three real
  emitter bugs the lib-artifact probe exposed, all fixed and
  pinned: forward calls between free fns and generic calls from
  any non-main fn failed "callee was not emitted" (fixed by an
  fn-index pre-pass reserving indexes in emission order before any
  body emits), `defer f(...)` (a raw-expression defer) hit the
  statement-form refusal (the battery only ever deferred
  assignments), and make-fill with managed elements stored only
  the ptr half — the (ptr,len) cell's len stayed zero (now lane-
  stored with kind-aware per-cell +1s: retain/sretain/box-retain/
  wretain). Build-only flags (-g, --emit-wat, -o) now refuse with
  exit 2 under other verbs. Selftest 1507.

- 2026-09-30: **B8.2 DONE** — the test runner (testrun.c): file
  tests judged by exit + byte-exact `// out:`/`// err:` goldens with
  `// set:` build params and `// expect:` must-fail substrings
  (rendered diagnostics, anchored through the diag sink); test
  blocks run through the checker's new synthesized wrapper fn
  (ck_test_wrapper — a real FnNode, so no consumer union-puns the
  ND_TEST arm; the latent generic-context pun this fixed) and the
  emitter's emit_program_with_entry (_start calls the wrapper;
  main still emits; closures/statics/comparison demand all prime
  through the normal check pass). Every case runs in its own forked
  child (fresh compile + program instance; fds 1/2 captured by the
  interpreter's capture mode, so stdout and the panic line compare
  instead of leaking) under a 20s wall watchdog plus the 2^31-step
  fuel budget — a trap (fuel, unreachable) is never a clean return,
  it fails the case. Collection: name-sorted, directories recurse
  (`*_test.rho` files + block-carrying files), the trailing
  non-path word is the substring filter, zero matches exit 1
  honestly; `--set` under test refuses with exit 2 (the headers own
  the params). RHO_TEST_DUMP_WASM exposes the entry binary (no
  build verb for it) and the battery's wasm-validate leg pins it.
  Selftest 1468.

- 2026-09-30: **B8.1 DONE** — the canonical printer (fmt.c):
  2-space indent, one stmt/line, trailing aggregate commas, the
  block-tail law (match/if tails multi-line, bare), precedence-aware
  parens with the struct-literal-in-condition parenthesis law (the
  label ambiguity), comment replay from the side-table (leading
  blocks, exact-line trailing, field claims capped at the decl's
  end_line, EOF tail), Self/ty printing, and the fixpoint enforced
  IN the verb (re-parse + re-fmt must match or exit 1). Battery:
  fmt over every session fixture (105/105), behavioral round-trips
  (fmt'd programs compile and behave identically), the prelude at a
  fixed point, fmttest (fixpoint/comment/canonical/tail/paren laws).
  Selftest 1426.

## Phase F — freeze and 0.1.0 (after B9.3; before Phase S)

- [x] **F1.1** The gate (B9.3) green with no empty conformance rows —
      boot is done.
- [x] **F1.2** Tag `v0.1.0` — the boot-era language, complete and
      frozen: grammar, type system, prelude, and panic catalog never
      change on boot's side again (spec §10).
- [x] **F1.3** Freeze audit: a written pass of the four spec documents
      against the implementation — every law lands in 0.1.0 or is
      listed as 0.2.0 work on the self-hosted side; nothing is
      silently deferred (docs/freeze-audit.md).
- [x] **F1.4** (re-opened surface, before the tag is re-cut) Bare
      variant constructors in expression position (`Ok(1)`,
      `Some(v)`, `None`, user-enum `Red(..)`): consumer-directed
      resolution per `syntax.md` §6.2 / `type-system.md` §18,
      reusing the B7.5 want-threading — the name is tried as a
      variant of the consumer's enum after ordinary name/function
      resolution, and a bare name with no determining consumer is
      refused. spec §6.2/§7/§18 + the §11 map; tests
      lang/bare_variants + diag/bare_ctor_infer. `v0.1.0` is re-cut
      on this commit (spec §10: 0.1.0 freezes the surface).
- [x] **F1.5** (re-opened surface, before the tag is re-cut) The
      format-placeholder directive grammar — `printf`/`eprintf`/
      `format` grow `{:spec}` on top of bare `{}`: alignment
      `<`/`>`/`^` (numbers right, text left, center floors left),
      `'0'`+width zero-fill (sign first), width 1..=1024
      (space, never truncates), `.prec` 0..=99 (floats: fixed
      notation, half-even on the exact value, `.0` no point),
      bases `x`/`X`/`o`/`b` (integers: the declared width's
      two's-complement bits, unsigned, no prefix), and the
      `{{`/`}}` escapes with stray braces as compile errors —
      every directive type-checked against its argument (§16).
      WHY NOW: the self-hosted compiler (Phase H) is written in
      strictly-0.1.0 rho and its whole diagnostic/dump layer is
      print-dense (wasm byte dumps, LEB128 text, column carets —
      std/wasm's tests already hand-forged to_hex); after Phase H
      starts, boot-side surface changes would rewrite compiler
      source instead of one wave. Mechanism: the shared scan law
      in boot fmtdir.c/h (one law, checker and emitter); kernel
      grows four render tails (k.sprint_bits, k.sprint_f64_fix,
      k.sb_fill, k.sb_zfill) + the append fill twin k.append_ch —
      audited in the same commit; printf becomes the builder walk
      + ONE fd_write (the B6.3 accumulation promise); format()
      rides the same walk. RIDERS (both latent, both caught by
      F1.5 probes): print_f64's 17-digit round-up carry walked
      with wrong br depths (if-frames count) — a 9-chain rounded
      through one digit and exited (0.000101432204246521 printed
      ...5209); sb_cat's move-retire compared r to itself after a
      tee — every builder growth leaked its old block. spec §5
      (grammar) + §9 (kernel growth) + type-system §16 (type
      agreements); tests print/directives, print/format_directives,
      diag/fmt_dir_base, diag/fmt_dir_prec, diag/fmt_dir_zero,
      diag/fmt_stray_brace, diag/fmt_dir_syntax, diag/fmt_dir_count;
      std/wasm's to_hex re-forged on {:02x} (the first consumer);
      canary re-stamped (printf emission changed). `v0.1.0` re-cut
      on the merge of f1.5-format-directives.

## Phase S — the standard library (0.1.x; after the 0.1.0 freeze; basics first)

Addition law (spec §10): std grows additively — no grammar,
type-system, or prelude change, and no addition may capture a call
that already resolves; the conformance suites are the guard. std
designs within 0.1.0 traits: trait type parameters are future work
(syntax §4.2), so collections expose per-collection traversal
methods rather than an `Iterator` trait — Iterator-class
abstraction is 0.2 language work on the self-hosted side.

- [x] **S1.1** `std.io`: read_line, file read/write wrappers over the
      raw syscall tails (fd_read/path_open grow with it); kernel
      grows **only** when a mechanism grows (audit test). Landed
      2026-09-30: prelude anchors (io_read/io_write/io_open/
      io_close, str_ptr/slice_ptr/str_from_bytes) desugar at the
      call site — never emitted as fns; the kernel tails
      k.io_read/k.io_write/k.io_open/k.io_close over the preview1
      imports; `use std…` resolves against the repo's std/ base
      (a user module named std still refuses); the kernel-exact-set
      audit test pins the installed surface. The wasmtime-40
      preview1 linkage was pinned empirically: path_open carries
      NINE lanes (fd, dirflags, path, len, oflags, rights_base:i64,
      rights_inh:i64, fdflags:i32, fd_out:i32) — an 8-lane import
      is refused at instantiation; rights must be a legal bit set
      (0x26 read / 0x66 write) and fdflags plain 0. The in-process
      host maps any dirfd to the host cwd (raw paths); strict
      preview1 hosts resolve against the preopen — the cross-leg
      (tools/io_crossrt.sh, gate 6b) runs the same program under
      `rho run` and `wasmtime run --dir .` with piped stdin and
      demands byte-identical stdout + exit + file content (the
      only read_line coverage — the suite runner never redirects
      stdin). Tests: std/io (write/read round-trip, missing file),
      mod/std_reserved re-lawed (std resolves; local std still
      refused); canary re-stamped in the same commit (the prelude
      anchors are a deliberate emission change). selftest 1514,
      suites 97/97.
- [x] **S1.2** `std.collections`: Vec[T], Map[K: Eq+Hash] — real
      packages; deterministic, documented iteration order. No
      dedicated builder type: incremental assembly is `Vec[u8]`
      (growing accumulator) plus one O(n) `[]u8 → string`
      conversion; the loop idiom is owned by the amortized `+`
      (B7.3). Vec growth **tapers at large sizes** (same
      reclaimed-arena economics as the kernel growth tails).
      Landed 2026-09-30 (part 1): Vec[T] full surface (push with
      4→…→8192 doubling then +50% taper, len/get/set/each/items,
      impl[T: Eq] Eq, impl[T: Show] Show via format — the {} walk
      IS the Show operator); Map[V, K: Eq, Hash] (VALUE-FIRST
      parameter order: the 0.1.0 bounds grammar places unbounded
      parameters before bounded ones, so `Map[i32, string]` is
      V=i32, K=string) — open-addressed linear probing, power-of-two
      capacity, load ≤ 1/2, tombstoned removal, slot-order iteration
      (a documented deterministic function of the operation
      sequence); put/get/has/remove/len/each(f: fn(K, V)).
      Map == and Map Show are listed as 0.2 follow-ups in the
      package header: an impl may carry only one bounded parameter
      under the frozen grammar, which cannot express
      [V: Eq, K: Eq, Hash] at once. Writing std forced NINE
      spec-conformance bug fixes in boot (see the status log);
      corpus/091's golden moved words=9 → words=8 (the 9 was the
      len-lane bug's artifact). selftest 1514, suites 98/98.
- [x] **S1.3** `std.utf8`: code-point iteration and friends (a
      package, never the kernel). Landed 2026-09-30: step (decode
      one scalar at a byte offset into a ?Step { cp, width },
      refusing malformed sequences byte-exactly — surrogates,
      overlongs, >U+10FFFF, lone continuations, truncated tails),
      cp_count, cp_to_str (1..4-byte encode; U+FFFD for
      non-scalars), chars (a Vec[i32] walk substituting U+FFFD per
      malformed byte), valid. Two more conformance fixes rode in:
      monomorphized clones now resolve TYPES through the generic's
      home module as well (the emitter mirrors the checker's
      alt_home — a Vec[i32] clone's self.buf field died as "not a
      struct type" at a site that never imported Vec), and the
      match scrutinee release no longer fires for enum values:
      enums ride borrows in 0.1.0 (payload ownership is the parked
      walker-engine work), and releasing a borrowed struct payload
      corrupted the next allocation — chained .get() over an
      Option[Step] trapped exactly there. selftest 1514, suites
      99/99.
- [x] **S1.4** `std.json`: encoder + decoder over std.collections.
      Part 1 landed 2026-09-30: the recursive `Json` enum (Null,
      Bool, Num, Str, Arr([]Json), Obj(Map[Json, string]) —
      value-first parameter order), a deterministic encoder
      (object members in the map's slot order; strings escape
      " \\ \n \t \r and control bytes as \uXXXX), and a
      recursive-descent parser (literals, strings with \/ \b \f
      escapes and \uXXXX incl. surrogate pairs, numbers with
      sign/fraction/exponent, flat arrays; trailing garbage
      refuses). Part 2 landed 2026-09-30 (fix 14): the two filed
      defects (an Arr-typed value scrambled through a Map value
      slot, jo2; the parse+encode pair trapping under one printf
      argument, jq4) shared one root — the emitter released enum
      payload slots at sites where no +1 was ever taken (param
      exits, scope exits, discards, element-store release-old,
      container/struct walkers, make-fill's mirror retain), while
      0.1.0's law (S1.3, fix 11) makes enum rows borrows. All
      unowned retains/releases are gone: enum rows now never
      participate in the counting law — the ctor-absorbed payload
      +1s leak by design until the 0.2 walker engine owns them;
      enum-element slices register no family walker and free
      directly. Two more conformance fixes rode in (12, 13 — see
      the status log); tests/lang/enum_elements' golden moved
      false→true (the old expected value enshrined the
      reversed-lane reader bug). selftest 1516, suites 100/100.
- [x] **S1.5** `std.wasm`: the wasm binary format package, landed
      2026-09-30: LEB128 (uleb/sleb with exact 64-bit edge handling
      — the tenth byte's sign fill), module encode/decode byte-
      faithful to boot's serializer (all sections boot emits plus
      the name custom section; code bodies stay opaque length-
      delimited streams, re-emitted verbatim), exact float bit
      patterns (f64_bits/f32_bits by normalization arithmetic —
      no intrinsic), and the boot fixture: decode(re-encode) ==
      the boot bytes, byte-compared over a committed -g module.
      Writing it forced three more conformance fixes (15-17 — see
      the status log). selftest 1530, suites 103/103.

## Phase H — the self-hosted compiler (0.2.0; rewrite; boot as the oracle)

Strategy: the self-hosted side is a **complete compiler**: front-end
packages (lex, parse, check, comptime) → **SSA IR with a pass
pipeline** (fold, TCO, …) → **pluggable backends, one subdirectory
each**. wasm32-wasi is the first backend, not the shape of the
compiler. boot keeps its flat C layout — the restructure is self-side
only. boot retires to reference/trust-root when H is done.

Two 0.2.0 laws up front:

- **Strictly 0.1.0 rho.** The self-hosted compiler is written in the
  frozen dialect — rho-boot must compile it. Language growth (0.2
  surface) happens only after self can compile itself, and only in
  self.
- **One artifact, and it is wasm.** boot compiles the self-hosted
  compiler to a single wasm module (`rho.wasm`); no native backend
  is built for self-hosting. The module runs under rho-boot's
  in-process interpreter — the gate's default leg stays
  external-runtime-free — and under any wasm runtime.

- **Port the tests, not the code.** Every case in boot's suites
  (lextest, parsetest, checktest, modtest) gets exactly one rho
  counterpart — white-box `test` blocks and `*_test.rho` fixtures —
  expectations transcribed verbatim. Porting is selective, driven by
  the port map: boot-internal assertions do not transfer; cases the
  corpus already covers are marked and skipped.
- **Parity ladder.** Byte-parity to the checked AST (`--dump-tokens`,
  `--dump-ast`, `--dump-types`); below that the IR's own goldens;
  across compilers and across backends, §8's law only: bytes differ,
  behavior must match.
- **The corpus floor.** The differential runner (H0.2) runs every
  floor program through boot and through self: identical stdout +
  exit, same `// expect:` substrings. The floor starts when the
  pipeline closes (H1.15) and only grows; no regression ships.
- **The pass-envelope law.** Every IR pass preserves observable
  behavior exactly — **including defined panics**. A pass may never
  delete a trap (div/0, MIN/-1, shift-mask, OOB): it folds to an
  explicit trap op or does not fold. TCO keeps boot's exact scope
  (direct self tail calls → loops): stack-overflow panic is spec'd
  observable behavior, so generalizing TCO is a post-0.1.0 language
  change, not a compiler change.
- **Targets & deliverables.** A target = OS × arch, or wasm. The
  0.1.0 language has exactly one backend (spec §7); the self-hosted
  compiler still ships the whole architecture: backend interface,
  per-target run/test story, target-parameterized differential
  (`--target` from day one).
  Queue after H: darwin/arm64, linux/amd64, linux/arm64 — and
  windows/* (PE + DLL-import kernel tails, no raw-syscall story; its
  mechanism is its own Phase-N design task). Deliverables differ per
  target: wasm → module; native → executable; run/test is the
  in-process interpreter for wasm, a spawned binary for native
  (defined in Phase N). Backend internals split n+m: per-arch
  (instruction selection + encoding: `arm64/`, `amd64/`), per-OS
  (object format, launch + syscall tails: `darwin/`, `linux/`,
  `windows/`), shared machinery (linear-scan regalloc over a
  target-described register file, calling convention as data tables,
  frame policy, fixup/label/asm emission infra). Do not generalize
  beyond the two live targets — except the ABI tables, which are
  data from day one (win64 is structurally different: shadow space,
  rcx/rdx/r8/r9 args).
- **String-building law.** The self-hosted compiler assembles
  diagnostics and dumps through `format()` or a `Vec[u8]`
  accumulator; plain `+` is reserved for the single-tail accumulate
  idiom and flattened chains (both O(total) by B7.3) — an
  interpreter-run compiler lives on this budget. The floor carries
  an O(n) string-building battery, time-capped, graded through both
  compilers.
- **Disciplines ride over:** determinism canary from the first stage
  that emits byte-comparable output; every suite time-capped; the
  2000-line file law in rho too.

### H0 — enablers (boot side, small, may land during Phase B)

- [x] **H0.1** Dump verbs, landed 2026-09-30: `--dump-tokens`
      (one token per line over the parse: VALUES not spellings —
      0x10 prints as 16, floats as exact hex bit patterns, strings
      escaped with lengths; the stream ends at eof) and
      `--dump-types` (the post-check type map over the module
      graph in BFS order: resolved signatures, aggregate shapes,
      impl targets, and every param/let binder in source order).
      dumptest pins determinism + content; gate leg 8 runs both
      over every suite fixture twice, byte-compared.
- [x] **H0.2** Differential runner `tools/diffself.sh`, landed
      2026-09-30: floor manifest tests/self/floor.txt (seeded with
      six corpus programs), stdout+exit comparison through boot
      and the self binary, `// expect:` substring checks, `--target`
      parameter (wasm only until Phase N), every leg time-capped,
      exit 1 on divergence, exit 2 while the self compiler does
      not exist (pre-H1.15, so the gate can grow the leg in).
      Both the green path (boot as self: 6/6 agree) and the
      divergence report path are exercised.
- [x] **H0.3** Port-map tool `tools/portmap.py`, landed 2026-09-30:
      counts every boot selftest case (161 rows over 15 suites),
      emits tests/self/portmap.md deterministically; gate leg 9
      refuses count drift, and once a suite's porting wave lands
      (LANDED table) it refuses empty counterpart rows for that
      suite. Counterpart marks land with the H1.x waves.

### H1 — the rewrite, package by package

- [x] **H1.1** Skeleton & layout: `libs/compiler/{lex,parse,check,
      comptime,ir,backends,driver,fmt,test}` as rho packages; backend
      interface trait + pass-pipeline skeleton declared up front;
      verb dispatch (build/check/fmt/run/test), exit codes 1/2
      exactly as boot; diag catalog with spans, deterministic order;
      value model (Ty, AST kinds) documented; first white-box test
      blocks green under the boot-built binary.
      Landed 2026-09-30 (commit 7a5c5d0): nine packages behind the
      facade, 18 white-box blocks green; rider fix 19 (the enum
      recursion law — see the status log).
- [x] **H1.2** `lex` (B1.1/B1.2 behavior scope): ported token-fixture
      + diag batteries; `--dump-tokens` byte-parity vs boot.
      SLICE 1 landed 2026-09-30 (commit 255867b): the scanner over
      the frozen model — keyword table + identifiers, every
      punctuation lexeme longest-match-first, integer literals
      with hex/bin/underscore placement/u64 ceiling, comments and
      whitespace skipping, named refusals. SLICE 2 landed
      2026-09-30 (commit 1afb639): float literals end to end —
      trigger shapes, underscores across int/frac/exp, the
      saturated exponent, the 127-byte cap, boot's refusal
      precedence, and f64_of_decimal: correctly-rounded
      decimal→f64 in pure 0.1.0 rho (bignum rational → one
      half-even rounding; subnormals straight into the 2^-1074
      grid), anchored bit-for-bit against strtod at every
      boundary. Riders: boot's zero-mantissa underflow bug
      ('0e1' refused — exponent digits fed the check) and the
      silent >127-char truncation, both fixed and pinned; slice-1
      divergences closed (bare '0x' message name, adjacency
      outranks range). SLICE 3 (commit bb39d99): strings — the
      escape set, \u scalars with the full validation law,
      verbatim triples (Token.triple), every refusal named as
      boot names it. SLICE 4 (commit c2e9503): the comment
      side-table {line, off, len} behind scan_full, and the
      stream law closed — Eof-terminated, embedded NUL ends
      early, lone \r is stray, stray diagnostics in boot's
      three forms. SLICE 5: the --dump-tokens byte-parity
      harness (tools/tokparity.sh, gate leg 10) — driver renders
      boot's exact dump format (kind names, decimal ints, hex
      float bits via std.wasm, escaped length-prefixed strings)
      and the two compilers' dumps are byte-compared over the
      77-fixture sweep: 77/77 identical. 30 white-box blocks
      green; H1.2 COMPLETE.
- [x] **H1.3** `parse` — declarations (B2.1 scope), ported battery,
      `--dump-ast` byte-parity.
      Landed 2026-10-01, two slices. Slice 1 (bf2b5f9): the AST
      model (one kind-tagged Node, zero-safe optional payloads) and
      the full declaration surface — fn/struct/enum/trait/impl/
      const/static/extern/use (all forms; brace sugar expands)/test,
      the type grammar riding check.Ty grown to carry Weak and
      full fn signatures (both behind the fix-19 slice
      indirection), generics with the §4.1 bounds law, params with
      mut/variadic/bare-self. Bodies parse the minimal statement
      floor the battery exercises; every other form refuses BY NAME
      with the owning wave. Two boot bugs found and fixed on the
      way: fix 20 (fmt drifted member comments — fields/variants
      now stamp real spans) and fix 21 (statement-position branch
      blocks leaked their value tails — invalid wasm that still
      ran; emit_block_void). Slice 2: driver.g17 — C's %.17g from
      scratch (exact N*2^p*5^q decimal, half-even at 17 digits, the
      %g shaping law), pinned against clang over the boundary zoo —
      and driver.dump_ast, byte-identical to boot's dump_file.
      tools/astparity.sh (gate leg 11) byte-compares the two
      compilers' --dump-ast over tests/self/astparity: 5/5. The
      corpus-wide sweep joins when H1.4's expression floor closes.
      White-box 44/44.
- [x] **H1.4** `parse` — statements & expressions (B2.2 scope),
      ported battery, parity; comment/end-line stamping for fmt
      (B2.3 law).
      Landed 2026-10-01: the full §6.1 precedence ladder as a
      table-driven rung climb (bin_level_of maps each operator to
      its rung; `as` chains between mul and unary exactly as
      boot's parse_as_chain), postfix (call/method/field/index/
      slice with open ends/?), unary, every primary (panic, make,
      weak.from, closures, parens, slice literals, blocks,
      if/match-as-expression, struct literals with explicit
      generics and the no_struct_lit condition law), the complete
      statement set (let, if/else-if chains, while/loop + labels,
      match with or-patterns/guards/variant/struct patterns,
      return, defer both forms, break/continue + labels, block
      statements, assignments, tail expressions), and the B2.3
      stamps — every construct carries its end_line and the
      comment side-table rides ParsedFile. The astparity leg
      widened to the full corpus: 84/84 fixtures byte-identical
      through --dump-ast (first run). White-box 51/51; portmap
      parse rows landed.
- [x] **H1.5** Module loader (B3.1/B3.2 scope: two bases, std
      segment, lib.rho facades, privacy, ambiguity naming, prelude,
      four pub-use forms), ported mod suites.
      Landed 2026-10-01: the modsys package (libs/compiler/modsys)
      — Module/Binding/Graph over read_file readability probes
      (intermediate segments descend virtually, in boot's priority
      order; a directory reads as empty since fix 24 — the one
      documented divergence from boot's stat-ordered walk: a
      same-named dir+file at an intermediate segment where the
      directory branch binds nothing). The \r\n normalizer landed
      as lex.normalize (UTF-8 byte-exact + CRLF fold) and now
      fronts the loader AND driver.dump_tokens/dump_ast (boot's
      dump paths normalize; parity sweeps stay \n-only by law).
      The reserved std/ base = the nearest cwd ancestor carrying
      std/io/lib.rho (self has no argv). All ten mod battery cases
      ported as white-box blocks over committed fixture trees
      (tests/self/modfix, 45 files — static trees, no test-time
      writes; run from the repo root), 62/62 blocks green first
      run; portmap mod rows landed + the lex crlf row filled.
      Riders on the way: fix 24 (fd_read host trap).
- [x] **H1.6** `check` I — symbols (B4.1 scope), ported cases.
      Landed 2026-10-01: the check package's symbol layer — per-
      module tables (overload sets by name, types, consts), the
      prelude installed from check/prelude_text.rho (the embed tool
      now writes both embeddings from one source), the module-level
      resolution ladder (module fns → consts → item imports → root
      consts → prelude fns/consts), qualified paths through import
      bindings and facade re-exports, and method candidate sets
      (owner-named fns across the use closure + prelude). The Ty
      model lifted into the new ty package (boot's ty.c precedent)
      so parse and check never import each other. Six B4.1 rows
      ported as white-box blocks over tests/self/checkfix fixtures
      (68/68 first run); portmap marks filled (the check suite
      flips LANDED when H1.6-H1.9 all land). Scope note: scopes/
      locals and the call-typing overload law are H1.7's expression
      checker — the ladder here resolves module-level names.
- [x] **H1.7** `check` II — types (B4.2 scope), ported cases,
      `--dump-types` parity.
      Slices 1-3 landed 2026-10-01 (the B4.2 battery ports whole —
      literals/fit, same-type, as, §17 value laws, calls, methods/
      fields, variant ctors, the Eq/hash walks, make/Q-channel —
      86/86 with the B4.3/B4.4 waves). Closed 2026-10-01 by the
      parity leg: driver.dump_types (whole-graph check_all + the
      node-pinned type map) is byte-identical with boot over the
      std-free fixture sweep — tools/typarity.sh, gate leg 13
      (77/77). The leg surfaced and fixed seven checker holes:
      generic free-fn calls substituted their vars before unifying
      (Pair[T,U] params erased to Err), impl methods never entered
      the module fn tables (they only "resolved" inside unchecked
      variadic args), trait-default members did not materialize
      (clone with Self bound, appended to the impl's list, boot's
      §4 law — clone_subst_node + ty_self_subst in check), method
      receivers bound Ty.Err instead of the owner instance (fields
      on self poisoned lets), bare pattern names never refined
      against the scrutinee enum (Red|Blue read as binders), pattern
      payloads rode the enum's raw T instead of the scrutinee's
      instance, and module-qualified calls (m.f(args)) had no
      resolution path. Plus the bare-ctor CALL fallback by consumer
      with boot's "cannot infer the enum" diagnostic, and
      pub use re-exports of parse.node/gparam (plain use kept for
      the facade's own calls — pub use does not bind locally).
- [x] **H1.8** `check` III — mut view, captures, `?`, match laws
      (B4.3 scope), ported cases.
      Landed 2026-10-01, two slices: (1) match/patterns/binders/
      exhaustiveness — patterns type against the scrutinee (variant
      paths name the enum, tuple/struct subpats recurse, or-patterns
      share one binder set), exhaustiveness closes by scrutinee kind
      with named missing-pieces and guards never close; the scope law
      corrected en route (nested shadowing LEGAL — same-scope dups
      refuse; scope_floor on Ck); (2) the mut view law — stores root
      at a mut binding, mut receivers, handles-only mut params, no
      mut self on enum owners, marker pairing inside overload
      selection, closure capture scan (mut value locals refuse;
      managed locals share).
- [x] **H1.9** `check` IV — traits (B4.4 scope), ported cases.
      Landed 2026-10-01: satisfaction is the impl block (missing
      members refuse, defaults fill, (trait,target) unique per
      module, non-traits refuse, operator shapes sealed to the
      prelude); impl Eq replaces the disabled default ==, impl Ord
      requires impl Eq, impl Eq retires the default hash (impl
      Hash restores), the home-module law over the graph (the
      checkfix/oth fixture); generics — call-site inference (T :=
      the arg's type, substitution into params and ret), struct-
      literal instance inference from field values, explicit-type-
      arg arity checks on annotations and literals, bounds verified
      at the site, bounded-tvar methods dispatch through the bound
      trait's members (§8). check_all runs the whole-graph pass.
      Parser rider: trailing commas after impl members (boot's
      grammar; self refused them). White-box 86/86; portmap check
      rows filled through B4.4 (LANDED flips when H1.10's comptime
      rows land).
- [x] **H1.10** `comptime` (B5.1 scope: folding fixpoint, `--set`,
      dead-branch pruning), ported folding + params cases.
      Landed 2026-10-01 in the check package: CVal-typed const
      evaluation (literals, cross-const references with the
      visiting-set cycle refusal, wrapping arithmetic at the
      consumer width, as-truncations, string content ==, named
      div-by-zero refusal), --set through check_src_set (root-const
      name law, per-width range checks, bool/int/float/string
      parsing), and comptime-bool pruning in BOTH the expression
      and statement if paths (the dead branch parses but never
      checks). White-box 89/89; the check suite flips LANDED in
      the port map (H1.6-H1.10 complete).
- [x] **H1.11** `backends/wasm` — binary writer + in-process
      interpreter (B6.1 scope); hand-written module round-trips
      writer → interpreter; ported round-trip cases.
      Landed 2026-10-01: the package interiors are ops.rho (the
      opcode enum + spec-byte tables both directions, 51-row pin
      table in the battery), model.rho (the semantic module model),
      code.rho (instruction encode/decode + load-time control-
      target resolution + the exact-arithmetic f64/f32 bit
      reinterpretation — pow2 stepping, no intrinsic), run.rho
      (the loader + the flat-frame executor: never host recursion
      per frame, depth cap 2048 trips as `panic: stack overflow`
      exit 101 on captured fd 2, fuel cap, wasi fd_write (captured
      fds 1/2) + proc_exit), and the facade writer (semantic module
      → std.wasm's byte skeleton, deterministic; locals as runs).
      All seven boot wasm rows ported to the white-box battery
      (102/102): roundtrip_add, loop_factorial, wasi_hello (fd
      capture asserted, stronger than boot's row), depth_cap,
      malformed_refused, indirect_call, opcode_pins (boot's 53-row
      table incl. its harmless dup, name-keyed to 52). portmap
      LANDED["wasm"] flips. Found and fixed red-first along the
      way: defect 26 (boot's 16-bit memory ops omitted their memop
      immediates in writer AND loader — spec-invalid binaries only
      external validators caught; tests/lang/u16_slice_test.rho
      pins it) and defect 27 (boot's module-qualified calls
      m.f(args) checked only arity, so a mismatched argument — f64
      into an f32 param — emitted invalid wasm;
      tests/diag/module_call_arg_type_test.rho pins the law; the
      self checker's own module-qualified path was already strict
      through unify_assign).
- [x] **H1.12** Kernel runtime (B6.2 scope) emitted into every
      program: the reclaiming allocator, rc/weak glue, panic,
      printers, string primitives, accumulation tails, syscall
      tails; same embedded prelude source (so `format`/`to_str`
      accumulation parity is inherited, not re-implemented).
      [landed as the kernel library in four slices — every named
      family emitted and tested through kernel_install; the
      install-into-the-compile-path clause closes with H1.15's
      lowering, the first compile path that builds user programs
      over the kernel; sprint_bits/sprint_f64_fix defer to their
      format-era consumers (H1.18)]
- [x] **H1.13** `ir` core: op set, **SSA via block parameters**
      (structured control flow lowers directly; no phi/dominance
      machinery), virtual registers, deterministic text printer with
      goldens. Lowering from checked AST decides rc insertion, defer
      LIFO, match lowering, closure boxes, monomorphization — here,
      once. [landed with the H1.14–H1.20 waves, marking rides this
      commit: ir/model.rho (the op set, block-param SSA, typed
      vregs), ir/print.rho (the deterministic text printer; the
      driver's --dump-ir/--dump-ir-after=<pass> verbs with the
      white-box golden block in libs/compiler/lib.rho), ir/lower.rho
      (the one lowering door: the rc counting law, defer LIFO,
      match, closure boxes, the monomorphization registry)]
- [x] **H1.14** `ir/passes`: pipeline framework + constant folding
      (under the pass-envelope law) + TCO as an IR pass (boot's
      scope) + concat-chain flattening as a named pass (envelope-law
      clean: no traps, rc-order unobservable); `--dump-ir` /
      `--dump-ir-after=<pass>` debug verbs with own goldens.
- [x] **H1.15** wasm backend, lowering half — IR → wasm (B6.3
      behavior scope: main/_start, calls/ABI, literals, arithmetic
      with panic checks, comparisons, control flow, format
      desugaring). **The pipeline closes:** hello world through self
      (compile → own interpreter → run) behaves identically to boot;
      the floor starts and enters the gate.
- [x] **H1.16** Emitter II — references, rc, defer (B7.1 scope),
      through the IR; construct battery graded through both
      compilers; floor growth.
      Landed 2026-10-02: struct references end to end through the
      self pipeline. The layout pre-pass (ir/lay.rho — the file
      renamed away from "Layout" so the module-vs-item ladder
      can't shadow the type): header = the kernel's 16 bytes (the
      battery pins LHDR == K_HDR_BYTES), 8-byte lanes align at 8,
      struct-typed fields are 4-byte references (embedding never
      inlines), size rounds to 8, walker ids assign prelude-then-
      BFS decl order (id 0 = the table's dummy). The IR's Load/
      Store carry static byte offsets (field access bakes the
      layout offset); Retain/Release lower to the kernel rc glue;
      k.release grew its walker dispatch (call_indirect on table
      0, nwalkers-gated) and irgen emits the walker fns + the
      dummy-headed elem segment. THE COUNTING LAW in the lowering:
      every rc-typed expression owns exactly one count (a path/
      field read retains; a literal's alloc self-retains; a call
      result arrives with the callee's moved +1); consumers move
      it (let slot, call argument, field store, return transfer)
      or release it (discard); scope death runs defers LIFO then
      the owned slots in reverse bind order; return/break/
      continue EMIT the unwound scopes' effects without
      destroying the emit-time binding state (boot's saved-
      nscopes law — the paths that flow on still resolve through
      the same binds); rebinds release the old +1 first; field
      stores release-old-then-store-new with the receiver's read
      as a temporary borrow. Methods lower as owner-qualified
      plain calls (self binds the owner instance; T.f associated
      calls take the args directly); ir_fn_name rides the owner.
      The tco pass keeps the epilogue release run between the
      self call and the ret and refuses any_defer fns (boot's
      frame-reuse law). printf grew the minimal directive floor:
      literal pieces through the builder tail, each bare {} slot
      with an integer argument one k.print_i64/print_u64 call
      (the directive grammar beyond {} rides H1.18). Foreign
      field kinds refuse BY NAME: enums H1.17, strings/slices
      H1.18, fn values H1.19, weak + generic instances H1.20.
      Defect 30 found red-first (an interpreter bug boot's own
      corpus could never hit): the fn-return and branch-value
      transfers capped their keep buffers at 8 lanes — any enum
      whose uniform slot row exceeded 8 (IrOp's widened Store row
      = 9) silently dropped lanes and the caller parked garbage;
      the buffers now size to the arity (tests/lang/
      wide_enum_row_test.rho pins an 11-lane row; suites 122/122
      in the three count places). Rider: the test runner shares
      the load+check per block file (landed with H1.15's commit).
      Floor: tests/ir/structs.rho — literals, field read/write,
      methods, associated fns, 1000-iteration live-and-die churn
      (the allocator reclaims), nested struct fields, defer LIFO
      — byte-identical stdout through boot and self. White-box
      133/133; selftest 1654; gate green.
- [x] **H1.17** Emitter III — enums & match (B7.2 scope), same
      laws.
      Landed 2026-10-02: enums end to end through the self
      pipeline. An enum value is a uniform slot row [tag: i32,
      payload slots...] shaped by the widest variant (ir/lay.rho's
      ELay table; lane unify i64 > f64 > i32 > f32 with bit-exact
      parking both directions — boot's exact conversion pairing).
      The row travels as ONE value: the base register spans nslots
      adjacent vregs whose backend locals carry each slot's
      unified lane (IrFunc.reg_lanes + ret_lanes; params, rets,
      block params, and call args/Results all expand rows
      slot-by-slot — wasm multi-value). Lowering: variant ctors
      through every call shape (Enum.V(args), bare Variant(args)
      by consumer want, named struct-form args, nested enum
      sub-rows copied slot-by-slot, zeroed tails); match with
      binders/wild/literal/nested-variant subpatterns, or-patterns
      (one ok join param set, each alternative feeding its own
      registers — the checker's same-names law), guards that
      never close the dispatch, match as expression (row join
      params), scalar scrutinees by literal patterns, and the
      refutable last-arm fallthrough trapped (boot's
      OP_UNREACHABLE). Enum ==/!= by the span law: tags first,
      then the LIVE variant's payload slots in that variant's own
      lanes (never the unified row); nested enum payloads recurse;
      struct-ref payloads ride H1.20, strings H1.18. `e as i32`
      reads the tag (the checker's as-matrix grew the enum row).
      '?' through non-generic channels converts rows lane-exact
      (generic Option/Result ride H1.20's monomorphization).
      Rows are borrows in 0.1.0 — no counts move (boot's law).
      THREE LATENT DEFECTS found red-first and fixed: (31) the
      fold pass substituted per-block, deleting Consts whose
      registers later blocks still read — now a def-block/
      ext-used pre-pass keeps them materialized; (32) irgen's
      tower put the trailing unreachable INSIDE the loop —
      invalid wasm (the loop's fallthrough edge stays reachable;
      lenient interpreters then misrun towers of 11+ blocks) —
      it now sits after the loop and self-built modules validate
      past the kernel templates; (33) statement if/match with
      assignments inside arms lost the rebound register (boot
      writes locals; the IR now carries assigned names through
      the join as params, each arm snapshotting the entry state
      so later arms never read earlier arms' rebinds). Defect
      30's rho-side twin: run.rho's in-process interpreter still
      kept branch/return transfers in fixed keep[8] buffers —
      sized to the arity now (12-lane rows through fn returns
      pinned in the floor). Floor: tests/ir/enums.rho — ctors,
      guards, or-patterns, literal patterns, struct-form,
      nested enums, mixed-lane bit-parking (f64-in-i64,
      u8-in-i64), 12-lane rows, enum ==/!=, as i32, match as
      expression, loop-carried reassignment — byte-identical
      stdout through boot and self. White-box 137/137; suites
      122/122; selftest 1654; gate green.
- [x] **H1.18** Emitter IV — slices & strings (B7.3 scope), same
      laws; format/accumulator battery in the floor, including the
      loop-accumulate idiom `s = s + piece` at scale. DONE
      2026-10-02: the Buf2 row model (data ptr, len as two
      adjacent i32 vregs, sretain/srelease managed) — literals in
      the pool, params/rets/call args as multi-value rows,
      len/index (bounds panic)/open-end slicing, `+` concat
      (left-spine flattening, all-literal pool folding, the
      pairwise k.strcat2 shape), content ==/!=, `[]T` make both
      forms + slice literals + element stores, string struct
      fields through the walker; the format directive walk
      (widths, aligns, zero-pad, x/X/o/b bases, float precision,
      {{ }} escapes, format() as a value) in kernel_flt
      (sprint_bits/sprint_f64_fix). BOTH append shapes — `s = s +
      piece` and `s += piece` — route through k.append (in-place
      when heap-resident rc==1 with slack; the O(total) law
      pinned at 60- and 40-iteration scale in the floor). Numeric
      compound assignment (the S5 family) refuses with H1.19's
      name. Floor: tests/ir/strings.rho (boot-identical; the
      floor manifest grew). White-box 139/139; selftest 1654;
      gate green.
- [x] **H1.19** Emitter V — closures, variadics, labels, TCO,
      if/match as expressions (B7.4 scope), same laws; plus the
      S5 numeric compound-assign family (`+=` beyond buffers,
      `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=` on
      every lvalue shape — boot's load/op/store ladder with the
      shift-amount mask; tests/lang/compound_test.rho +
      tests/lang/labels_test.rho join the differential floor).
      Slices: (1) S5 + value-position if/match/block + named fn
      values [landed 2026-10-02, b7b1fc1]; (2) closure literals
      — the counted capture box: scoped capture scan at the
      lowering door (first-use order, shadowing-exact), box
      alloc + width-aware lane stores (managed captures retain),
      one synthetic walker Layout per managed box (rides
      ls.walkers; gen_walker_fn loops ftys), the closure body as
      an IrFunc with box param 0 and capture reads as box loads
      (+1 per read — the counting law), IrOp.CloRef(name, box),
      table entries direct for box-carrying targets (no
      trampoline), 051_closures_test.rho boot-identical through
      self [landed 2026-10-02 — see the status log: defects
      34-38, the nested-capture chain, tests/ir/closures.rho];
      (3) variadic packing + the labels floor row
      (tests/lang/labels_test.rho in, tests/ir/labels.rho
      pinned) [landed 2026-10-02 — value-element rest slices;
      managed ELEMENT kinds ride H1.20's walker family]. DONE.
- [x] **H1.20** Emitter VI–VII — generics, trait dispatch, weak,
      statics, intrinsics (B7.5/B7.6 scope), same laws. Slice 1
      (generic free fns) DONE: the checker instantiates at the
      call site (first-use order, targs-keyed clone names, dedupe
      by decl+args), the driver lowers the registry after the
      module walk (nested instantiations grow it mid-walk), the
      lowering replays the inference to route calls to clones,
      and gen_module pre-reserves every fn index + result count
      (forward calls — the registry trails its callers). Slices
      2-3 (generic structs/enums at use + generic-owner methods)
      DONE: field projection substitutes the receiver's instance,
      enum ctors route per-instance at every ctor shape (call,
      method, field, path — the instance from the checker's
      want-driven type), low_variant_ctor reads payloads off the
      instance clone, and a generic-owner method (the prelude's
      Option.get family) instantiates per receiver into the same
      registry (the bare self binds at the owner instance); the
      driver skips generic-owner decls. Slice 4 (weak views)
      DONE: weak.from, exact wrc counting, w.get() through the
      Option instance row, masked death (the 032 row's row-
      equality compare rides the comparison slice). Slice 6
      (statics + intrinsics) DONE: static mut as mutable globals
      with comptime inits, module-private; the intrinsics window
      gated (both checkers). Slice 5c (operator-trait dispatch)
      DONE: a visible impl Eq replaces the default entirely
      (a == b is a.eq(b), the operands' +1s moving into the call;
      enum receivers pass raw row operands), != negates, and a
      visible impl Ord carries < with its three derivations —
      only plain impls dispatch (ImplSym.generic skips the generic
      family until the registry waves cover it). Slice 7a (managed
      payloads in enum rows) DONE: string/slice payloads park as
      lane pairs under the borrow law (rows carry no +1; boot's
      ty_is_pair), the ctor/binder pair branches copy two lanes,
      == compares content in the live variant's own lanes through
      k.strequal, .hash() folds through k.fnv_str, the engine plans
      grew two-offset CStr slots, and generic instances carry
      managed payloads (Opt[string] through the GInst row). Slice 7b
      (managed slice ELEMENT kinds) DONE: []string literals park
      (ptr, len) pairs in 8-byte cells (the borrow law — no walker,
      the counts leak until 0.2, boot's law), rc struct-reference
      elements stamp the per-kind walker (a new WalkStamp IR op —
      the table id assigns at gen, EqStep's law; the walker releases
      each cell at the block's death), managed slicing retains per
      copied cell, managed fills retain beyond cell 0, string rest
      packs ride the packer, index reads own their +1 (rc retain /
      string sretain), and index stores retire the old cell (rc) or
      the old pair (string) before writing both lanes. Slice/fn
      ELEMENT kinds still refuse (nested managed pairs ride later).
- [x] **H1.21** `fmt` (B8.1 scope): canonical printer, comment law,
      fixpoint, round-trip identity; the mirror formats its own
      source. DONE: fmt/lib.rho mirrors boot's fmt.c law-for-law
      (2-space indent, one stmt/line, trailing aggregate commas,
      the block-tail law, precedence-aware parens with the
      struct-lit-in-condition and as-receiver laws, the comment
      side-table replay with per-field/variant line stamps, the
      exact runtime float text — the digit core moved from the
      driver and g17 rides it back through a re-export). The verb
      (driver.fmt_source) enforces re-parse + fixpoint as hard
      errors; fmt_file_out splits the two rounds across processes
      for files beyond one instruction budget (the 5.2k-line
      facade). The gate's leg 2e formats every compiler/std source
      twice and byte-compares (the mirror formats its own source);
      boot fmt gained defects 52-55 fixes on the way (an unfoldable
      block expression doubled its `;`, the variant binder
      shorthand dropped every binding, an `as` receiver lost its
      parens, and the mirror's impl body accepted a trailing comma
      spec §4.2 refuses), the fmt battery grew tests/ir, and the
      mirror's NUL/invalid-UTF-8 string bytes escape as \xNN
      (content survives; boot's C strings drop NULs silently).
      White-box 171/171 (8 new: canonical goldens captured from
      boot, the comment law, float text, fixpoint, NUL, UTF-8).
- [x] **H1.22** `test` package (B8.2 scope): file tests + white-box
      blocks, isolation, name-sorted collection, filter, honest
      zero-match exit 1; self re-hosts its own suites under its own
      runner.
- [x] **H1.23** Determinism + symbols (B8.3 scope): byte-identical
      rebuild canary, symbol policy, `--emit-wat`.

### H2 — exit gates

- [x] **H2.1** Full floor: the differential runner over every suite —
      lang, modsys, eq, print, params, strops, multiline, diag,
      robust — plus the corpus; identical stdout + exit everywhere;
      the conformance map covered by both compilers, no empty rows.
      (DONE 2026-10-04: floor.txt 26/26 + floor-full 130/130 green;
      031 and std.wasm cut to Phase N as interpreter-throughput
      rows — their loops need >2^36 outer fuel under double
      interpretation, the inner program budget never moved. Waves:
      the // set: overrides, the fmt anchor law, Show routing,
      slice fields, the generics emit ladder, impl-Eq dispatch,
      the RHO_FUEL knob, the six-defect set — see the status log)
- [x] **H2.2** Self chain: mirror → child → grandchild, graded
      behaviorally; the ring (boot → self → hello → run) pinned and
      time-capped; boot retires to reference/trust root.
      (DONE 2026-10-05/06: both roads green and byte-identical —
      the wasmtime road (tools/ring.sh: boot == mirror ==
      child/grandchild on hello bytes + the defect-80 500k
      eq-abort row + the closure-lanes native row, all capped) and
      the interpreter road (the in-process child completes in
      ~35 CPU-min post-d78/d80 — the >6h deaths were the defect-80
      memo leak amplified inside the interpreter's own kernel;
      the interp-built child is BYTE-IDENTICAL to the wasmtime
      child, 1980861 bytes, verified on the final post-defect-83
      tree). boot now serves as the reference/trust root; the
      self compiler carries the language forward.)
- [x] **H2.3** The 0.2.0 release: prebuilt `rho-boot` binaries for
      **darwin/aarch64** (Apple Silicon — macOS is aarch64-only; no
      darwin/amd64 artifact), **linux/arm64**, and **linux/amd64**,
      plus the compiler as one wasm module. Release gate: the full
      suite green on every platform and the determinism canary
      byte-compared across all three; SHA256SUMS; English
      RELEASE.md.

      (DONE 2026-10-05/06: dist/ carries rho-boot-0.2.0-{darwin-aarch64,
      linux-arm64, linux-amd64} + rho-0.2.0.wasm + SHA256SUMS, built by
      tools/release.sh. The amd64 artifact builds inside alpine's
      native musl gcc under qemu (the host musl cross is a broken
      install); the arm64 through the messense cross; the wasm
      determinism double-built byte-identical + wasm-validates.
      VERIFICATION on every platform: hello smoke + the FULL suites
      (154/154 under docker linux/amd64-qemu AND linux/arm64-native,
      canary byte-compared against the committed pin on all three
      builds). Getting there forced the portability set (musl GCC's
      stricter analysis: format-truncation math, the negative-left-
      shift UB in the sleb decoder, POSIX symbol visibility) and the
      distributed-layout std/ fix (mods_std_dir probes beside-then-
      parent). RELEASE.md documents the artifacts + the ring.)

## Phase P — rho-pkg (0.2.x; nothing starts before Phase H is green — 0.1.x is standard-library completion only)

- [x] **P1.1** `rho pkg` verbs: `init` (create rho.toml manifest),
      `add <path|git-url>` (record dep), `install` (materialize),
      `lock` (resolve + write deterministic lockfile), `vendor`
      (in-tree layout under `vendor/`), `build` (compile through the
      existing module system — the verb fetches and pins, `rho
      build` consumes). Packages are directories behind `lib.rho`
      facades; `std` stays reserved; the tree never touches the
      network during a gate run (vendored sources only).
      [landed 2026-10-04: boot/src/pkg.c + sha256.c (the FIPS digest
      for lockfiles) + the CLI (main.c: `rho pkg …`, the rho-pkg
      argv[0] alias); rho.toml is a tiny strict grammar (the writer's
      exact shape, every refusal names its line); installed packages
      materialize FLAT under vendor/ so vendored `..`-relative refs
      stay sibling-exact, and the module loader grows vendor/ as a
      first-segment use base after the root's dir (mods.c — plain
      `rho build` consumes the layout, no pkg verb needed); the
      lockfile (rho.lock v1) is a pure function of the vendored
      tree — sorted names, via-provenance, sha256 over
      (relpath, len, content) in sorted relpath order with
      .git/vendor/rho.lock/.DS_Store excluded; refusals all exit 2
      by name: unknown dep, no lib.rho facade, escape from the
      vendor tree, duplicate package name from two sources,
      dependency cycles (the full chain printed), std collision,
      unmaterialized git deps; `pkg build` enforces the lock
      discipline (every locked package vendored) then runs the
      normal build path; `vendor` rebuilds the tree from the
      manifest deterministically. git deps fetch via `git clone`
      ONLY under install (the one network window; gate fixtures are
      path-deps only). White-box suite pkgtest.c: sha256 known
      vectors (abc/empty/1M-a), manifest round-trip + 9 refusal
      rows, init/add sorted law, install+lock determinism (double
      lock byte-identical, digest moves with content, vendor
      rebuild restores), the refusal catalog (cycle/escape/dup/
      unfetched-git), the build discipline, and the loader vendor
      base end-to-end (run + determinism + package-private
      interiors + pkg build exit-2 law + the alias).]
- [x] **P1.2** rho-pkg acceptance: add/install/lock/vendor round-trip
      on a two-package fixture tree; lockfile determinism (same
      input → byte-identical lock); refusal paths (unknown dep,
      cycle, std collision) are named diagnostics with exit 2.
      [covered by the pkgtest suite above — the round-trip rides
      install_and_lock (a → transitive c, junk exclusion, double-
      lock byte-identity) and refusal_catalog (cycle, escape, dup
      name, std via add, unfetched git); exits pinned at 2 in the
      e2e row]

## Phase E — LSP and plugins (0.2.x+; after Phase P, BEFORE the native backends — priority order set 2026-10-01; on the frozen grammar — 0.1.x is standard-library completion only)

- [x] **E1.1** Language server wrapping the compiler's check layer:
      diagnostics, hover, go-to-definition, completion, format —
      byte-identical diagnostics with `rho check`; time-capped
      requests; a hung server degrades to no-LSP, never wrong
      answers. Style hints (never-written `mut`) are hints, never
      errors.
      [landed 2026-10-04: `rho lsp` (boot/src/lsp.c) — stdio
      JSON-RPC with full-sync documents. Diagnostics run the REAL
      pipeline (mods_load + check_graph) over an in-memory overlay
      (mods_overlay_set: unsaved buffers check identically; the
      loader's entry gate honors it) in a forked worker with a 4s
      wall cap — a timeout publishes nothing and notes the
      degradation, never wrong answers; the rendered lines ARE
      `rho check`'s bytes (same diag sink), converted to ranges.
      hover reports the source signature of the named decl (what
      the declaration literally says — params/ret from the parse
      tree, never inferred); go-to-definition walks the document's
      own decls first, then the green-check import bindings
      (forked worker: home item spans across the module graph);
      completion offers the document's decl names + the keyword
      set; formatting is one whole-document edit through the fmt
      law (byte-identical with `rho fmt`). Unknown requests answer
      MethodNotFound; unknown notifications are ignored. White-box
      lsptest.c: the JSON law (round-trip + escapes + surrogate
      pairs + refusals), framing (two frames + EOF), and the
      scripted session (tools/lsp_e2e.py: diagnostics
      byte-identity vs `rho check` incl. the line, hover, def,
      completion, fmt byte-identity vs `rho fmt`, MethodNotFound,
      shutdown/exit codes).]
- [x] **E1.2** Editor/site plugins per docs/ecosystem.md (prettier
      plugin embedding the fmt wasm; vite plugin for .rho → wasm),
      each pinned byte-identical to the CLI.
      [landed 2026-10-04: packages/prettier-plugin-rho +
      packages/vite-plugin-rho over ONE shared embedding
      (rhowasm.js — the self compiler module `rho.wasm`, boot-built
      by the Makefile target, run under Node's WASI preview1 with
      staged trees; fmt came to the self CLI with it: zz_selfcli's
      fmt verb prints the canonical text, boot's fmt law). The
      prettier plugin formats whole-document (rho's printer IS
      canonical — no prettier-side decisions) through async
      preprocess; the vite plugin emits each .rho module's compiled
      artifact as an asset (default export = the asset URL).
      Acceptance (both test.js, gate leg 2h): fmt output
      byte-identical to `rho fmt`; compiled artifacts byte-identical
      to the SAME compiler generation through rho-self (cross-
      compiler bytes are not the law — behavior parity is); the
      fixpoint through the wasm; refusals refuse loudly.]

## Phase N — native backends (0.3.0; after Phase E; self-hosted side only; the language never changes)

Scheduled as the 0.3.0 release on 2026-10-07 (plan §2.4, D35); until
then this phase carried only the "0.2.x+" label and no date, which is
why it sits ABOVE Phase W in this file — the position is historical
(2026-10-01 directive, logged below), the version is 0.3.0. Two surface
moves ride the wave (plan §2.2 step 4, §2.4): the index **tightening**
to `usize`-exactly — the single breaking window of the 0.2.x line —
and `intrinsics.native` (D6).

- [ ] **N1.0** Backend internals land per the H1.1 interface: shared
      regalloc + ABI tables + asm infra extracted from the wasm
      backend's shape; darwin/arm64 = arm64 codegen + darwin tails;
      linux/amd64 = amd64 codegen + linux tails; linux/arm64 is then
      the matrix combination, nearly free. The differential runner
      grows a native leg: same corpus → same stdout + exit, binary
      spawned instead of interpreted.
      [slice 1 landed 2026-10-04: libs/compiler/backends/native —
      the target descriptors with the ABI tables as data (aapcs64,
      sysv, win64's structurally different row, linux-arm64 as the
      matrix combination; the register files in canonical allocation
      order with reserved/callee-saved roles), the linear-scan
      register allocator (deterministic: intervals by start+vreg,
      first-free in canonical order, pressure spills the furthest
      end), and the asm emission infra (a Vec[u8] builder with
      labels and rel32 fixups, patched deterministically, unknown
      labels refuse by name). 8 white-box rows: the table laws, the
      scan (canonical order, expiry reuse, the float class, the
      spill law), the fixup math. [slice 3 landed 2026-10-07
      (e7f734d): the amd64 integer ISel — isel_amd64 lowers
      Const (mov/movabs), Bin (add/sub/imul/and/or/xor and the
      rcx-counted shifts), Cmp (FUSED into a following BrIf when
      its dst feeds nothing else — no setcc; else xor+setcc),
      and the empty-arg control flow over GLOBAL live intervals
      through linear_scan on a REDUCED file (rcx/r10/r11 never
      reach vregs — the shift count and the spill scratchs);
      spills ride [rbp-8k] behind a 16-aligned sub rsp; params
      land from the SysV argregs; everything else refuses BY
      NAME (floats, i32 lanes, calls, loads/stores, block args,
      >6 params). Pins: battery_native's five isel rows (the
      add's 21 exact bytes, movabs+sub, the 48-byte fused
      branch where a materialized cmp would run 52, the refusal
      family, the 13-live pressure row growing sub rsp) + the
      zz_native_demo =amd64isel (exit 43, hand-decoded) and
      =amd64iselbr (exit 7) images; native_smoke.sh execs both
      under docker amd64 (a DOWN daemon SKIPs leg 2 — the
      execution proof rides the next docker-up run; leg 1's
      byte images are already green). STRUCTURE LAW: a module
      importing package-absolute names (use ir.*) cannot host
      block cases (the as-root load fails) — its inline rows
      moved to battery_native.rho; reg_of went pub.]
      [slice 4 landed 2026-10-07: the arm64 integer ISel —
      isel_arm64, the amd64 twin over aapcs64: Const rides
      MOVZ/MOVN + MOVK 16-bit slice ladders, Bin covers
      add/sub/madd(and-xzr)/and/orr/eor + LSLV/LSRV/ASRV, Cmp is
      SUBS XZR (fused into the BrIf, else CSET via CSINC with
      the inverted cond), the empty-arg control flow is B/B.cond
      patched through the builder's new note_branch/
      finish_branches (rel26 for B, imm19<<5 for B.cond/CBNZ —
      the patch must hand back the POST-patch view, items()
      snapshots); the reduced file keeps caller-saved x0..x15
      (x16/x17 the intra-call scratch, x18 the platform
      register); spills ride [sp,#8k] behind a 16-aligned sub
      sp with no FP/LR save (leaf fns only); params stay in
      x0..x7. Pins: battery_native's four arm64 rows (the
      two-param add's three exact words, the MOVZ+sub shape,
      the fused-branch with PATCHED displacements +2/+3
      verified byte-exact, the refusal family) + the
      zz_native_demo =arm64isel image (11 words, hand-decoded:
      MOVZ/MOVZ/MADD/MOVZ/ADD/MOVZ/ADD/MOV/RET/MOVZ X8,#93/
      SVC #0 = exit 43) exec'd by native_smoke under
      linux/arm64 (docker daemon down at landing — leg 2
      SKIPs, the byte images pin green, the execution proof
      rides the next docker-up run). RHO TYPING: every arm64
      instruction word >= 0x80000000 must ride an i64 let
      (int literals default i32 and refuse), and every
      shift-composed operand needs its own (expr as i64). TAIL
      (ef5b21a): the wide-constant MOVZ+MOVK ladder byte-pinned
      (0x0123456789ABCDEF -> four exact words, the hw bits 1/2/3
      verified), the arm64 branch demo image =arm64iselbr
      (SUBS/B.GT+2/B+3/RET arms, exit 7), and smoke legs for all
      four ISel images (amd64+arm64 × straight+branch; docker
      daemon down at landing — leg 2 SKIPs, byte images green).]
      [slice 5a landed 2026-10-07 (f9738e3): ISel Load/Store on
      BOTH ISAs — amd64 disp8/disp32 with the SIB law (rsp/r12
      bases), arm64 8-aligned imm12 LDR/STR (misaligned or huge
      refuses by name); a Store DEFINES NOTHING (its dst field
      is unused — the interval filler skips it); byte-pinned
      store/load round-trips on both. slice 5b (09b6a91): Br
      block args — the parallel-move resolver (independent-pair
      sweep, cycles broken through the r11 scratch — amd64 side;
      arm64's twin still refuses Br args, x16 breaker pending),
      block params def at the block base, term args use at the
      term position, the per-edge arity law; CONDITIONAL edges
      still refuse args (the landing pads are the next slice —
      the then-moves cannot run before the branch). Rho gotchas
      added to the pile: Result[[], string] does not exist (use
      i32); `a.emit8((0xNN | expr) as u8)` types the literal AS
      u8 in context — park in a let.]
      [SLICE 5+ DESIGN NOTES (written 2026-10-07 morning, for
      the next session — zero code, planning only): (a) ISel
      widening, the order that pays: 1. Load/Store over the
      EXISTING spill helpers (amd64: 48 8B/[basereg+disp8/32]
      with the SIB discipline for rsp bases; arm64: LDR/STR
      Xd,[Xn,#imm12<<3] — the imm12 cap forces a MOVZ scratch
      past 504 bytes, refuse-by-name first) — this unlocks demo
      shapes over a static .data region without any heap;
      2. block ARGS via parallel-move resolution (the arm64
      cycle-breaker is MOV X16; amd64 leans on r10/r11 — both
      already excluded from allocation, by design); 3. Call —
      the wasm kernel fns are NOT native fns; the native runtime
      needs its own tiny lib (exit+write first, syscalls
      direct: amd64 write=1/exit=60, arm64 x8=64/93; printf
      later); 4. floats (SSE2/NEON lane-table driven off
      CLS_FPR — the allocator already carries the class).
      (b) Mach-O (arm64-darwin): the ad-hoc codesign makes it
      the HARDEST slice (LC_CODE_SIGNATURE = a SHA-256 over the
      linkedit) — do ELF linux-arm64 end-to-end FIRST (the
      writer exists, the docker leg exists), Mach-O after.
      (c) Driver wiring: build --target native-amd64|native-
      arm64 behind the SAME request protocol; the differential
      native leg extends superdiff.sh with a native column once
      Call lands.]
      [slice 2 landed 2026-10-05: the static ELF64 writer
      (backends/native/elf.rho) — one PT_LOAD carries
      ehdr+phdr+code, entry 0x400078, file offset 120;
      machine-conditional bytes are e_machine only. 4 battery rows
      + tools/native_smoke.sh, which execs two demo images under
      docker alpine (amd64 under qemu, arm64 native) and requires
      exit 42. THE DEMO BYTES ARE HAND-WRITTEN, not compiler output
      — no real rho program has been compiled natively yet, and
      native_smoke is NOT a gate leg (it SKIPs without docker), so
      nothing guards slices 1-2 automatically.]
      [DOCKER-UP EXECUTION PROOFS landed 2026-10-09 session 23
      (645e029): docker came up and native_smoke leg 2 ran for the
      first time since the ISel slices — TWO LATENT DEFECTS fell
      out, both the byte-pinned-never-executed class. (1) the
      four ISel demo images appended the exit tail AFTER the fn's
      leave/ret — a bare ret at the ELF entry pops argc as its
      target, SIGSEGV; the demos now wrap ISel output in a CALL
      STUB (amd64 call rel32 + tail, the fn after the whole
      17-byte stub so rel32 = 12; arm64 bl +3 with x30 landing on
      the MOV X8,#93; SVC tail) — the prologue/epilogue now run
      as a real call frame. (2) isel_amd64's Mul encoded 0F AF /r
      with the destination in r/m — the 0F form carries the DST
      in reg, so the product landed in the source's home (the
      2*3+2+35 demo exited 39); pinned by battery_native's mul
      row (the 0F AF F2 byte law). All six images exec: PASS.]
      [slice 5c landed 2026-10-09 session 23 (523d620): Br block
      args on arm64 — pm_arm64 (the pm_amd64 twin; MOV Xd,Xs as
      ORR Xd,XZR,Xs, cycles parked in x16, excluded from
      allocation beside x17/x18). The slice-5b surface is now
      symmetric; CONDITIONAL edges still refuse args on both
      (the landing pads are the next slice). Pin: the nine-word
      byte law (MOVZ/MOVZ, park 0xAA0103F0, chain 0xAA0003E1
      then 0xAA1003E0, B +1, SUB, ret tail). Exec proof: the two
      swap images ((v0,v1) crossing into (p2,p3), exit 255)
      under linux/amd64 + linux/arm64.]
      [slice 6a landed 2026-10-09 session 23 (c1db3ee): in-module
      Call on both ISAs — isel_amd64/isel_arm64 refactor into
      isel_one_*(shared Asm, fn, known-fns, label-prefix) +
      isel_module_amd64/arm64 (fns sequential, stamped fn_<name>,
      first fn = entry, duplicates refuse). The Call lowering:
      args <= argregs (6 SysV / 8 aapcs64), Reg-only, the
      THROUGH-MEMORY discipline — args and live-across values
      park in pre-assigned frame slots (before the prologue sizes
      the frame), argregs load from memory (no source/target
      collisions), call rel32 / BL, dst seats from rax/x0,
      live-across reload. Calls outside the module refuse by
      name. arm64's NON-LEAF LAW: a calling fn parks x30 at
      [sp,#fs] and restores it (its own bl else eats the caller
      return — infinite loop at exit, caught by hand-trace).
      THIRD latent defect (slice-4 vintage): arm64 ADD/SUB
      immediates are RAW bytes — the spill prologue encoded
      fsz/8 (sub sp,sp,#4 for a 32-byte frame) misaligning every
      spill access (SIGBUS at the first frame execution); fixed
      with the 4095 raw cap; STR/LDR imm12 is the scaled one.
      Exec: four module images (h(20,22)=42; the live-across
      chain t=h1(2,3); u=h1(t,4); t+u=14) both ISAs.]
      [slice 5d landed 2026-10-09 session 23 (0a89474):
      conditional-edge block args via LANDING PADS on both ISAs —
      the conditional targets the true pad (a patched label); the
      false pad falls through with its parallel move then jumps;
      the true pad runs its move then jumps (amd64 jcc/jmp, arm64
      B.cond/CBNZ + B through the pm resolvers). FOURTH latent
      defect of the session (slice-4 vintage): arm64 B.cond
      carried cond at bits 15:12 — the encoding wants bits 3:0
      (imm19 owns 23:5); the slice-4 pin's 7>9 operand choice
      masked it (false condition == mis-encoded EQ), 5d's 1<2
      exposed it (true pad never ran, exit 1). Fixed at both
      sites; the slice-4 pin re-pinned (0x5400004C). Pins: two 5d
      battery rows (the 74-byte amd64 law, the 15-word arm64 law);
      exec: =amd64cswap/=arm64cswap exit 255 under real kernels.
      battery_native 34/34; native_smoke SIXTEEN images PASS.]
      [slice 6b landed 2026-10-09 session 23 (d484fd8): the tiny
      native runtime — rt_fn_bytes_amd64/arm64 (nwrite: mov eax,1
      / movz x8,#64 + svc + ret; nexit: 60 / 93, never returns)
      + isel_module_rt_* appending declared rt fns after the user
      fns and opening the Call surface to them. The write demos:
      main calls nwrite(1, msg, 3) then returns 42; the message
      rides the image tail (two-pass emission — movabs fixed
      width on amd64; the arm64 probe keeps the MOVZ+MOVK ladder
      shape so both passes emit equal lengths). FIRST STDOUT-
      PRODUCING native images ('Hi' + exit 42, both ISAs, real
      kernels). native_smoke: fourteen images exec, PASS.
      DEFECT OBSERVED (filed, unfixed): a struct-returning
      CLOSURE at the tail of a very large main traps OOB under
      boot's interpreter (zz_native_demo at ~420 lines); hoisting
      the fn to top level sidesteps it — size-dependent, not yet
      minimized; the self runner untested for the same shape.
      CLOSED AS UNREPRODUCIBLE 2026-10-10 session 31: the tree
      moved under it. The demo itself grew to 1382 lines (9b
      cuts 3+ kept appending legs) and runs GREEN end to end;
      a synthetic ladder — capturing closures returning
      structs with managed lanes, at the tail of mains sized
      50 to 16000 locals, plus 40-deep nested-match tails —
      holds green under `rho run` (boot's interpreter), the
      self runner, and wasmtime; interp.c/emit.c/kernel.c
      carry ZERO diffs since the filing, so the fix rode the
      checker generation between (slice 10's index rewrite is
      the candidate — the filed repro no longer checks). The
      shape class stays pinned: tests/lang/
      closure_big_tail_test.rho (1500 filler locals in the
      checksum, the capturing string-lane closure called
      through the fn-value path in a loop, exit + golden).]
      [slice 7a landed 2026-10-09 session 24: the F64 lane on
      amd64 — SSE2 ISel driven off the reg_lanes row (1 = i64, 3
      = f64). Const bridges movabs r10 + movq; Bin rides
      movapd-seat + F2 0F scalar ops (add/sub/mul/div); the
      ordered compares SWAP the ucomisd operands (a<b as b>a) so
      ja/jae carry the NaN law and FUSE into brifs; eq/ne never
      fuse and ride THE ARITHMETIC LAW (subsd, movq rcx, shl 1,
      setcc over INTEGER flags — NaN never lands ±0, -0.0-+0.0
      loses its sign to the shift); params/args seat per class
      (each class counts its own argregs); spills/reloads/parks
      ride movsd through the xmm14/xmm15 scratch pair (the
      r10/r11 twins); pm resolves float pairs through movapd
      with the xmm14 cycle park; ret seats xmm0. The
      both-spilled-operand law: the SECOND operand rides its own
      slot in memory (cmp [rbp-8k], r10 / ucomisd xmm14, [slot])
      — the old load-load-op shape silently clobbered the first
      reload through the shared scratch. The load-at-use law:
      x seats in dst BEFORE y's reload (Bin, both classes). The
      >15-slot frame refuses (the spill disp8 ceiling). FOUR
      LATENT DEFECTS the landing caught: (1) the int setcc path
      wrote NO REX for a spilled dst parked in r11 — the xor
      zeroed ebx and the setcc wrote bl, clobbering a callee-
      saved register into the bargain; (2) emit_spill_store/load
      set REX.B for a REG-field operand (r13's slot store
      addressed [r13-8] through the wrong rex leg); (3)
      amd64_regcode's naked default returned Ok(15) for ANY
      unknown name — every xmm name silently decoded as r15; (4)
      the draft's emit_movapd preset the REX.R bit (a low-dst/
      high-src move landed in xmm8). TWO EMULATOR DEFECTS the
      exec proofs surfaced (both recorded here for the later
      slices): docker's amd64 layer on arm64 hosts (Rosetta)
      mis-executes AND/OR over REX-extended BYTE registers
      (or(0,0) computed 1) and translates ucomisd's unordered
      PF/CF position-dependently; qemu-user clears CF on the
      unordered ucomisd — hence the integer-flags arithmetic law
      for eq/ne (real-silicon-exact, emulator-clean). Pins:
      battery_native 43/43 (the nine 7a rows: params/consts, the
      eq/ne law, the swapped fused compare, movsd spills, the
      r11-REX cmp dst, both-spilled int and float forms, the
      float pm cycle). Exec: THREE new images under real
      kernels — =amd64fadd (hf(2.5,1.5)*call path + addsd +
      eq, exit 42), =amd64flt (the fused swapped ja, exit 42),
      =amd64fnan (FNe(NaN,4)=true AND FEq(NaN,NaN)=false, exit
      42 — the NaN law at runtime). native_smoke SEVENTEEN
      images PASS.]
      [slice 7b landed 2026-10-09 session 24: the F64 lane on
      arm64 — the 7a twin over NEON/aapcs64. The V file
      allocates v0..v7 + v16..v29 (v8..v15 the callee-saved low
      halves, never touched); v30 the reload scratch, v31 the
      def park. Consts ladder into x17 then FMOV Dd, X17; Bin
      seats FMOV + the scalar D-ops; spills ride the D-width
      STR/LDR over the same [sp,#8k] slots; params/args seat per
      class (v0..v7 counted apart from x0..x7); ret seats v0;
      the pm resolver moves float pairs through FMOV with the
      v30 cycle park. THE NaN LAW IS NATIVE on arm64: unordered
      FCMP sets N=0 Z=0 C=1 V=1, so EVERY condition (eq reads
      Z, ne reads Z, gt/ge read N==V) is the IEEE verdict
      directly — no swap fixups, no arithmetic law; the lt/le
      SWAP keeps encoding symmetry with 7a; all six kinds may
      fuse into brifs. Two UNDEFINED-encoding defects the FIRST
      NATIVE exec caught: FMOV Dd, Xn's base is 0x9E670000 (the
      drafted 0x9E6704xx bit-10 form SIGILLs on real silicon),
      and FCMP's REGISTER form carries ZERO low bits (the 31
      pattern belongs to the #0.0 form — 0x1E6020xx1F is
      undefined; a truncation/NOP bisect over the running image
      isolated both). Pins: battery_native 49/49 (the six 7b
      rows). Exec: =arm64fadd/=arm64flt/=arm64fnan under
      linux/arm64 NATIVE on this host — the NaN law verified on
      REAL HARDWARE. native_smoke TWENTY images PASS.]
      [slice 8 landed 2026-10-09 session 24: the driver seam —
      the first REAL rho source compiled natively.
      driver.build_native(path, arch): load + check + the
      default pass pipeline, then the native-side fixups — const
      call args materialize as Const insts (the isel's
      args-are-registers law), the reachability filter from the
      entry (the prelude's plain fns lower into every program;
      only what main reaches rides the image), the entry orders
      first, the entry stub (moved into backends.native as a pub
      fn — the demo driver dedupes onto it) wraps, and
      isel_module_rt + elf_static emit the executable. Anything
      richer than the isel's op surface refuses BY NAME (the
      honest gate while the surface grows: a string-using main
      refuses "the slice is i64/f64-only"). Fixtures:
      tests/ir/native1.rho (fn add + fn main -> add(20,22) = 42
      — the IR prints as pure bin/call/ret, fully in-surface)
      and native2.rho (the refusal). Pin: battery_native's seam
      row (the ELF magics, both machines, the stub's first
      bytes, the two refusals). Exec: =rhosrc-amd64 and
      =rhosrc-arm64 under real kernels, exit 42 — the milestone
      the slice-2 note dreamed about ("no real rho program has
      been compiled natively yet"). native_smoke TWENTY-TWO
      images PASS.]
      [slice 8b landed 2026-10-09 session 24: the f64 memory
      tails — Load/Store over the float lane on BOTH ISAs
      (amd64: movsd [base+disp] with the SIB law and the
      conditional REX; arm64: the D-width LDR/STR over a GPR
      base; the Load's dst lane and the Store's VAL lane govern
      the class). battery_native 51/51.]
      [slice 8c landed 2026-10-09 session 24: the literal
      surface + the float lane through REAL source. The lane law
      accepts 0 (bools — they seat whole GPRs); literal operands
      (I64/F64v) materialize into the class's scratch AT THEIR
      USE on both ISAs (the real lowering inlines consts into
      Bin/Cmp operands — the hand-built battery IR always
      pre-materialized them); const RETs materialize into
      rax/x0 (and xmm0/v0 via the bits bridge) instead of
      silently returning garbage. The FIRST FLOAT PROGRAM from
      real source: tests/ir/native3.rho (scale(2.5,1.5)+2.5 ==
      6.25 -> 42 — f64 params, fmul/fadd over literals, the eq
      law, const rets, bools in brifs) execs exit 42 under real
      kernels on BOTH arches (=rhoflt-amd64/=rhoflt-arm64).
      battery_native 52/52; native_smoke TWENTY-FOUR images
      PASS.]
      [slice 8d landed 2026-10-09 session 24: loops through
      REAL source. The seam's literal materialization extends
      to the TERM args (Br/BrIf — the while-header's entry edge
      carries the initial counter values as const block args);
      native_fixup_calls grew the term walk. tests/ir/
      native4.rho: while i <= 10 { sum += i } -> sum(1..10) = 55
      — the back edge, the loop-header param cycles (the pm
      resolvers), and the fused le compare all reached from
      rho source; exit 55 under real kernels on BOTH arches
      (=rholoop-amd64/=rholoop-arm64). battery_native 53/53;
      native_smoke TWENTY-SIX images PASS.]
      [slice 8e landed 2026-10-09 session 25: the integer
      divide family — DivS/DivU/RemS/RemU on BOTH ISAs. amd64:
      cqo|xor edx + F7 /7 idiv (or /6 div), mov dr,rax|rdx; a fn
      that divides excludes rax/rdx from allocation (fn_has_div
      — the rcx/r10/r11 discipline's cousins). arm64: SDIV/UDIV
      three-register (no fixed file) + the MSUB rem tail (q
      seats x16, free mid-block; MSUB Xd,Xq,Xm,Xn = n - q*m,
      reads before the write so q==d is fine). FOUR DEFECTS the
      review+first-exec caught (the draft sat uncommitted and
      byte-verified but never run): (1) amd64 read the dividend
      from xr — STALE through r10 when both operands share the
      literal/reload scratch (the both-literal `17/5` shape
      computes y/y); the dividend now reads the dst SEAT
      (emit_amd64_divrem's mov rax,dr); (2) arm64 int
      both-literal collision — x17 is BOTH literals' scratch,
      y's ladder clobbers x's copy; the int else-branch seats x
      in dst first (ORR Xd,XZR,X17 — the float path's fmov law,
      latent since 8c, every prior fixture had a register x);
      (3) arm64 x10/x11 (the reload scratch + def park) were
      ALLOCATABLE homes — excluded from the reduced file (the
      float side already excluded v30/v31 at 7b; the int twin
      was missed — a spill reload would clobber an x10 home
      under 11+ pressure); (4) a div fn's param LANDING
      collision: rax/rdx leaving the file shifts the homes ONTO
      the argregs (v0->rsi while rsi still holds v1's incoming
      value — the landings destroyed args before seating them);
      the register landings now ride the pm resolver with the
      spill stores FIRST (a store only reads its argreg);
      identity pairs emit nothing (the two idempotent-movapd
      pins refreshed — dead bytes gone). Fixture:
      tests/ir/native5.rho — idiv/irem/udiv/urem fns called
      from main (the checker const-folds literal-literal bins,
      so a brif on `17/5==3` sees a const condition and the
      isel refuses "brif needs a register condition" — the divs
      route through fns, which also exercises the const-call-arg
      materialization and the div-fn landings); signed trunc
      (17/5=3, 17%5=2, -17/5=-3, -17%5=-2) AND the unsigned
      view over 2^63+1 ((2^63+1)/5 = 1844674407370955161 rem 4
      — idiv would read the dividend negative). Pins:
      battery_native 57/57 (the four 8e rows: the three amd64
      byte laws incl. the pm-broken landing (mov r11,rdi park),
      the three arm64 word laws incl. the both-literal ORR seat
      word, the 11-live pressure row (the 11th home pins X12,
      0xD280016C — never x10/x11), the seam row (ELF law + the
      cqo|idiv and xor|div byte pairs present in the amd64
      image, the SDIV/UDIV words in the arm64 one). Exec:
      =rhodiv-amd64/=rhodiv-arm64 exit 42 under real kernels on
      BOTH arches. native_smoke TWENTY-EIGHT images PASS.
      Honest boundary, filed: /0 and MIN/-1 SIGFPE natively
      (the wasm side maps the trap to a panic; the trap->panic
      runtime mapping rides a later slice), and the u32-lane
      div question (wasm's u32 word vs the 64-bit div over a
      whole GPR) rides the i32 cut. FIFTH DEFECT — BOOT-side,
      caught by the plugin leg's WebAssembly.compile (the
      lenient interpreter and every validation leg missed it):
      fn_has_div's NESTED ENUM-CONSTANT patterns (IrOp.Bin(
      BinKind.DivS, _, _) — the first use of the shape in the
      tree) emitted INVALID wasm: the nested tag's parent slot
      is UNIFIED (a sibling variant's i64 payload owns the
      lane — rank promotion), the ctor seats the tag WIDENED
      (emit_slot_load_conv, bit-exact), but the pattern test
      read the slot RAW into a fixed i32.eq ([i64, i32] for
      i32.eq). Fix: emit_enum.c's ND_PAT_VARIANT converts the
      slot back (emit_slot_load_conv(sb, row[0], VT_I32) — the
      ctor's inverse; ND_PAT_LIT already adapted to the lane,
      the variant test now does too). The SELF compiler is
      clean (its IR lowering converts lanes before wasm
      emission — the minimal repro built+validated through
      rho-self). Pin: tests/lang/nested_enum_pat_test.rho —
      i64- and f64-unified slots, all nested arms, exit 0
      through run + wasm-validate + wasmtime.]
      [slice 8f landed 2026-10-09 session 25: the CLI target
      seam — `rho-self build x.rho --target=native-amd64|
      native-arm64`. The request protocol grew a TARGET: line
      (the Makefile wrapper translates --target=; the wasm
      default and --target=wasm keep the old lane byte-for-
      byte); zz_selfcli's build verb routes TARGET:native-<arch>
      to driver.build_native, the artifact <stem>.<arch> (a
      static ELF; the exec bit is the runner's chmod — the io
      surface has no mode call), g/w/export ride the wasm lane
      only, unknown targets refuse BY NAME. The FIRST native
      images built through the real CLI verb (not a zz driver).
      Proof: native_smoke's new leg 3 — native5 through
      rho-self --target on BOTH arches, exit 42 under real
      kernels; the riscv refusal names its target. Pre-existing
      boundary observed, not caused: the self WASM backend
      refuses main->i64 ("gen: irgen: main returns a non-i32")
      — native1's shape builds natively but not as wasm through
      self; boot's wasm lane is unaffected.]
      [slice 8g landed 2026-10-09 session 25: the differential
      native leg — tools/native_diff.sh, N1.0's own definition
      made executable ("same corpus -> same stdout + exit,
      binary spawned instead of interpreted"): the in-surface
      corpus (native1/3/4/5), the wasm lane (boot build +
      wasmtime) vs the native lane (rho-self --target + docker
      exec), exit codes compared per arch — EIGHT parity rows
      green (42/42/55/42 on both arches), plus native2's honest
      gate (the wasm lane RUNS the string program, the native
      build REFUSES with the surface substring). LANDING FIX:
      the fixtures native1/3/4 carried i64 mains — BOTH wasm
      backends' entry law refuses those ("main returns a
      non-i32"), so the differential premise forced the i32
      conversion; native1/4 went all-i32 (the first lane-0
      params/bins/rets through REAL native source — the 8c
      bool-class law now covers i32 locals too), native3 just
      the main signature; the seam pins are header/stub-level
      and held unchanged (battery 57/57). The stdout column
      activates when the native print runtime lands;
      wasmtime/docker/rho-self absent = SKIP (the smoke law).]
      [slice 8h landed 2026-10-09 session 25: the cross-module
      fixture + the CLI target's negative edges. tests/ir/
      native6.rho + native6lib.rho: a `use`d module's pub fn
      (twice), an UNREACHED pub fn (thrice — the reachability
      filter drops it), and a same-module helper — OBSERVED: the
      seam ALREADY lowers every module's plain fns into the one
      image and the isel's "in-module" Call surface is per-IMAGE,
      not per-source-module (the remaining-rows note's
      "cross-module Call" was about the hand-built isel demos);
      native_diff grew the corpus row (12/12 — the runner copies
      the fixture's module siblings beside the importer, a `use`
      resolves beside the file) and battery_native the seam row
      (58/58). The request protocol's TARGET: law tightened: a
      bare TARGET: (the wrapper's --target= typo) refuses "target
      needs a value", and a TARGET line with run/test/fmt refuses
      "the target rides the build verb only" (both were silent
      ignores before — the wrapper translates --target= for every
      verb).]

      [slice 8i landed 2026-10-09 session 26: the spill
      slots under real source — the edge pm's frame law + FOUR
      defects the first execs caught (the 8h tail left the seam
      one Br wiring short of honest). THE EDGE PM: pm_edge_amd64/
      arm64 now ride ALL FOUR arg-carrying sites (Br terms + both
      BrIf landing pads, both ISAs — the draft had wired amd64's
      Br only; arm64's Br and every pad still fed the register pm
      EMPTY names: a both-empty pair hit the identity skip — the
      move SILENTLY never happened — a one-sided empty name
      refused "not a gpr/an xmm: ''"). The law: spilled DSTs
      store first (slots are per-vreg unique — a store never
      clobbers a source), the register pm rides between, spilled
      SRCs load into their homed dsts LAST (loads overwrite homes
      the pm already consumed); slot-slot bridges ride r10/x10
      (gpr) and xmm14/v30 (f64) — all excluded from allocation.
      THE FOUR DEFECTS: (1) arm64 Bin both-spilled — the branch
      read (x10, x17) but y's x17 LOAD WAS MISSING: every
      both-spilled int op read x17 STALE (the loop compare's
      literal ladder); fixed with the explicit LDR (the arm64
      exec went 7 -> 42). (2) amd64 Cmp's literal shapes — a
      spilled reload and a literal bridge BOTH seat r10, the cmp
      compared r10 with ITSELF (always equal): the loop compare
      `i <= 4` with i spilled SPUN FOREVER (the first amd64 exec
      wedged its container; killed at 7min). Fixed: x rides its
      slot in memory (cmp [rbp-d8], r10 — the existing 0x39 mem
      form), the literal-x mirror through the NEW 0x3B form
      (emit_cmp_rmem), the both-literal shape seats y in r11 (the
      park). (3) FEq/FNe y-literal — the literal bridged through
      xmm14, the SAME register holding x's seat: subsd y-y, eq
      ALWAYS TRUE (native3 passed by luck — both sides were
      6.25); the literal now bridges through xmm15. (4) the
      ucomisd mixed shapes (spill-or-literal on EITHER side —
      both seat xmm14): ucomisd xmm14,xmm14; now x seats xmm14,
      y xmm15 whenever either side is spill-or-literal (the
      both-homed shape keeps its exact old bytes — native3's
      pins held). FIXTURES: tests/ir/native7.rho (SIXTEEN
      loop-carried lives — every header param spills on arm64's
      fourteen homes; the entry edge's sixteen consts hold the
      file, the exit pairs and body temps take it back) and
      native7b.rho (nine lives over amd64's NINE div-free homes
      — the furthest-end law parks the div's operands sum/g in
      their slots; the closing div reads BOTH from spill slots);
      the interpreter agrees 42 on both. Exec: =rhospill-amd64/
      arm64 exit 42 under real kernels (native_smoke THIRTY-TWO
      images PASS); native_diff 15/15 (native7b both arches,
      native7 arm64); battery_native 59/59 (the 8i row: the
      frame, the entry-edge pm store, the mem-cmp bytes 4C 39 55
      B8, the slot-bridge word pair F9405BEA+F9004BEA, the
      both-spilled SDIV word 9AD10D40 = sdiv x0,x10,x17 — NOT
      native5's homed-operand word — and the ceiling refusal).
      HONEST BOUNDARY, pinned: native7's sixteen lives exceed
      amd64's 15-slot disp8 frame ceiling — the build REFUSES BY
      NAME ("frame over 15 slots", the disp32 frame rides a
      later slice); the arm64 twin carries that pressure.]
            [slice 9 REGISTERED 2026-10-09 session 26 (docs-only — the
      plan's "own assemblers" row (docs/production-plan.md §2.4,
      TODO.md N1.x) carried NO numbered slice, the same gap
      W.0.2.3c closed for arrays: a delivery named by the plan and
      reachable by nobody. Zero code landed with this
      registration.]: THE ASSEMBLER. Slice 1's byte-level encoder
      emits bytes; slice 6b's runtime fns are HAND-AUTHORED BYTE
      ARRAYS (`v.push(0xB8); v.push(1); …` — lib.rho's
      rt_fn_bytes_amd64/arm64, the entry stubs). That is viable for
      two syscalls and dies at the third: the allocator (native
      code has NO linear memory — there is nothing to malloc over),
      memcpy/memset (a memcpy fold in the compiler will want one),
      printf, abort/panic (spec §7's defined-panic law needs real
      code), the FPU helpers, the h4 wasi-threads primitives.
      CUTS: **9a** = the mnemonic layer — per-ISA opcode tables
      over slice 1's labels/rel32/rel26 fixups, NO new relocation
      kinds (the assembler is a FRONT end; the ISel stays the back
      end). Its FIRST acceptance is the ZERO-BEHAVIOR REWRITE:
      nwrite/nexit/the entry stubs re-authored as mnemonics with a
      BYTE-IDENTICAL ELF on both arches — both canaries unmoved
      (the re-pin law's condition does not fire), so "is the
      assembler right" never shares a commit with "is the backend
      right". **9b** = the runtime lib proper — the allocator over
      mmap/brk, memcpy/memset, printf, abort — each refusal BY
      NAME until its own cut lands. **9c** = `std.native…` as
      std-library components through rho-pkg (plan §2.4's own
      wording), WHICH HAS A HARD PREREQUISITE NOBODY HAS
      REGISTERED: slice 6a is IN-MODULE Call and the backend
      carries no import handling today (slice 8's reachability
      filter walks one module's fns) — a component consumed through
      rho-pkg is a SECOND module, so cross-module Call lands before
      9c or 9c has nothing to consume. Self-hosted side only.]
      [slice 9a landed 2026-10-09 session 26: the mnemonic
      layer — the assembler FRONT end's first cut, per-ISA opcode
      spellings over slice 1's Asm builder (labels + rel32/rel26
      fixups, NO new relocation kinds; the ISel stays the back
      end): mn_mov_r32_imm/mov_r64_r64/mov_r64_imm32/call/syscall/
      ret (amd64) and mn_bl/movz/svc/ret64 (arm64). THE
      ZERO-BEHAVIOR REWRITE, its first acceptance: nwrite/nexit
      (rt_fn_bytes_*) and BOTH entry stubs re-authored through
      the mnemonics — the stubs' call/bl now target a TAIL LABEL
      (where the wrapped fn bytes begin) and ride REAL fixups
      (rel32 patches to +12, bl's imm26 to +3 — the exact
      positional constants the hand-pushed bytes carried); the
      stubs return Result (the Asm finish can refuse — the demo
      legs grew dump_r, the driver's seam matches the Err). Proof
      of byte-identity: the demo driver's full output
      (thirty-two sections) diffed EMPTY against the pre-rewrite
      tree; battery_native 60/60 (the 9a row pins the WHOLE stub
      bytes — 17 amd64 / 12 arm64, the patched fixup constants
      included — plus the existing "rt bytes pin exactly" row now
      verifying the rewrite); native_smoke re-execs every image
      (32 PASS — behavior unmoved). The layer grows per-need from
      here (9b's allocator/memcpy/printf author against it).]
      [slice 9b cut 1 landed 2026-10-09 session 26: the runtime
      lib's first fns — nmemcpy/nmemset/nabort on BOTH ISAs,
      authored through 9a's mnemonic layer (which grew the
      authoring set: movabs, lea[rsp+disp8] — the stack scratch,
      the byte-lane mov, rep movsb/stosb, and arm64's cmp/
      b.cond/b/ldrb[strb]-indexed/add-imm/sub-imm/movk16).
      nmemcpy: amd64 rep movsb (rax=dst contract, rcx=len);
      arm64 the byte-index loop (x3 counts, cmp/b.hs, the
      indexed ldrb/strb). nmemset: amd64 rep stosb (r8 parks
      dst, al=sil); arm64 the store-only loop (w1 stores
      direct). nabort: exit(101) — spec §7's panic code, no
      message yet (the message rides the print/strings cut;
      the shape mirrors nexit's proven bytes, only the
      immediate differs — white-box pinned). EXEC PROOF: the
      demo driver's new =amd64rt/=arm64rt legs — a PURE-MNEMONIC
      caller (no isel) driving copy→write→memset→write→exit
      over a stack scratch (the segment is R+X; [rsp-24]/[sp-32]
      is the writable window), two-pass msg addressing: stdout
      "ABC\nZZZ\n" + rc 42 under real kernels on BOTH arches;
      the smoke grew the legs — AND A LATENT SMOKE DEFECT
      CLOSED: the exec loop carried its OWN section list (the
      extraction list was the only one edited) — the 8i
      rhospill legs had been EXTRACTED but never EXEC'd by the
      smoke (their proof was the manual docker runs; the smoke's
      "PASS" was vacuous for them). Both lists now carry the
      legs (34 images EXEC, the rt legs asserting stdout
      line1=ABC line2=ZZZ — the newline survives the 3-byte
      memset). battery_native 61/61
      (the 9b row pins every fn's bytes; the arm64 words include
      the loop's fixed instructions — the branch immediates ride
      their labels). The fns await their compiler consumers (the
      memcpy fold, the panic mapping) — the seam's rt list still
      carries nwrite/nexit only.]
      [slice 9b cut 2 landed 2026-10-09 session 27: the bump
      allocator + the RW bss segment. nalloc(size) on BOTH ISAs
      over elf_static_rw's second PT_LOAD (R|W at BSS_BASE
      0x600000, memsz only, kernel zero-filled; bsssz==0 keeps
      the historical one-segment shape byte-identical; a 64MiB
      sanity cap refuses by name): the bss cell's first qword IS
      the next-free offset, zero means uninitialized (lazy-init
      to 8, past the cell itself), the block = base+offset, the
      new offset = align8(offset+size), returned in rax/x0.
      THREE DEFECTS the review+first-exec caught (the draft sat
      byte-verified but with a single-call aligned-size demo
      that masked every one): (1) amd64's align mask ran
      (offset+size)&-8 — DOWN, not up: an unaligned size walked
      next-free BACKWARD onto the block it just returned (size=4:
      two calls give the same address); the fix adds rdi,7 (the
      new mn_add_r_imm8) before the lea+and. (2) mn_cbnz's
      encoding: base 0xB4 is CBZ (the INVERTED test; CBNZ is
      0xB5) AND rt rode <<5 — smeared into imm19, the word read
      CBZ x0 with a garbage displacement; the law is Rt RAW at
      bits 4:0. (3) the SAME 0xB4|hr<<5 shape in isel_arm64's
      TWO unfused-brif sites (slice-4 vintage, latent since —
      every exec'd brif was cmp-fused onto B.cond): fixed at
      both, pinned by a new battery row (Const + BrIf(Reg) ->
      0xB5000040), the exact defect class 5d closed for B.cond.
      THE DIFFERENTIAL DEMO (rt9c): a THREE-block caller —
      p1=alloc(16) 'Q'*8, p2=alloc(12) 'Z'*12 (UNALIGNED), p3=
      alloc(8) 'W'*8, all writes AFTER all memsets so a clobber
      shows in the bytes — defect 1 would print line2
      ZZZZZZZZWWWW, defect 2/3 would re-serve p1 and print
      line1 ZZZZZZZZ; the smoke asserts all three lines
      (QQQQQQQQ/ZZZZZZZZZZZZ/WWWWWWWW) on BOTH arches under
      real kernels. The mnemonic layer grew: mn_mov_r_mr/
      mov_mr_r/test_rr/jne/lea_rr/and_r_imm/add_r_imm8 (amd64),
      mn_ldr_x/str_x/cbnz/strb_imm/bic/add_rr (arm64), and
      mn_movb_mr_imm8 (the planted newline, the SIB law for
      the r12/r13/r14 demo parks). battery_native 63/63 (the
      9b-cut-2 row: both fns' exact bytes, the RW phdr law —
      phnum 2, entry +176, p_flags 6, BSS_BASE, memsz 4096 —
      the bsssz-0 byte-identity, the cap refusal); native_smoke
      THIRTY-SIX images EXEC, PASS. The allocator awaits its
      compiler consumer (the seam's rt list still nwrite/nexit;
      the rho heap over the bss window rides a later cut). + the
      native8 TAIL: the unfused-brif fixture (a bool-local while
      condition — the CBNZ path through REAL source; wasm=5
      native=5 both arches, native_diff 18 rows).]
      [slice 9b cut 3 landed 2026-10-09 session 27: nprint_i64 —
      the decimal i64 formatter on BOTH ISAs, authored through
      the mnemonic layer. THE ALGORITHM: reverse-fill over the
      caller's [rsp-1]/[sp-1] DOWNWARD (leaf fns, no calls; the
      21-byte worst case sits inside the red zone), do-while
      digit loop (amd64 mov edx,0/div rcx — the 32-bit mov
      zero-extends, perfect for div's rdx=0 law; arm64 UDIV +
      MSUB, the 8e words), '-' plant when the sign flag set,
      MSB = cursor+1, len = sp-cursor, one write(1,..). MIN64
      PRINTS RIGHT BY THE NEG-WRAP LAW: 0-MIN64 wraps back to
      2^63 and the UNSIGNED div loop prints the true magnitude
      with the '-' (the demo pins -9223372036854775808). The
      mnemonic layer grew again: amd64 je/jns/neg/div_r64/
      add_r8_imm8/movb_mr_r8/dec_r64/lea_r_disp8/sub_r64_r64,
      arm64 sub_x (rn=31 is NEG in the shifted-register form —
      the SP/ZR split: SP only in immediate+extended forms and
      load/store bases)/udiv/msub/cbz (the CBNZ twin)/movk_hw
      (the ladder rung at any of the four halfwords).
      THE DEFECT HARVEST — six, all caught before landing by
      the review + first exec + a qemu -strace bisect (the
      byte pins alone blessed three of them; the lesson re-
      learned: DECODE THE PINS AGAINST THE ISA TABLE, and an
      exec proof is the only proof): (1) mn_lea_rsp_off's REX
      law — the destination rode REX.B, which extends the SIB
      BASE: lea r10,[rsp-1] emitted lea rdx,[r12-1], a garbage
      cursor that trapped at the first store (latent since 9b
      cut 1 — every prior call site used r<8, byte-identical
      before and after the fix); the destination rides REX.R.
      (2) rsi is register 6 — the draft seated the buffer
      pointer in rdi (7), which the fd load clobbered one
      instruction later; the first write went out with rsi=0
      (EFAULT). (3) mn_neg emitted F7 /4 — that is MUL; NEG is
      /3: -12345 printed its own SQUARE (152399025 = 12345²,
      the qemu trace's smoking gun), MIN64 printed "-0" (MUL's
      low word = 0); positive values survived — the jns skips
      the sign block. (4) arm64's newline cell sat at [sp-1]
      INSIDE print's digit window — arm64's bl pushes NOTHING
      (x30), so print's sp IS the caller's sp; the newlines
      printed the LAST DIGIT of each number. (5) amd64's twin:
      the cell at [rsp-1] is the HIGH ZERO BYTE of every call's
      pushed return address — each newline printed 0x00. Both
      demo cells moved BELOW every callee footprint (arm64
      sp-32, amd64 sp-48 — print's digits reach sp-37).
      (6) native_smoke's TWO-LIST defect AGAIN (the extraction
      list grew the print legs, the exec list did not — the
      9b-cut-1 class repeating; the lists must become one).
      EXEC PROOF: =amd64print/=arm64print — the five shapes 0
      (single-digit do-while), 42, -12345 (the sign), MAX64,
      MIN64, newline writes between, exit 42 — under Rosetta
      AND qemu AND real arm64 hardware. battery_native 64/64
      (both fns' exact bytes, the loop back edges' patched
      displacements — jne -26 / CBNZ -6 — and the /3 NEG byte).
      native_diff's stdout column still waits for the string/
      data surface (real-source print); the panic-message
      nabort consumer rides the next cut.]
      [slice 9b cut 4 landed 2026-10-09 session 27: Term.Trap
      lowers INLINE on both ISAs — spec §7's defined-panic law
      reaches native code. The message "panic: " + msg + "\n"
      rides the image inline behind a jmp/B-over (arm64 pads to
      the 4-alignment B demands; the padding never prints — the
      write's len covers the real bytes); the address rides the
      one PC-relative form that needs NO image-offset
      knowledge: amd64 lea rsi,[rip+disp32] over the SAME rel32
      fixups the branches ride; arm64 ADR Xd,label — the Asm
      builder's new width-21 patch (byte-granular to-at, immlo
      at 30:29, immhi at 23:5, +-1MiB). Then write(2, msg, len)
      + exit(101) inline — the wasm lane's EXACT bytes (the
      passes' envelope law turns a named const-zero divisor
      into Term.Trap; runtime-zero divisors still SIGFPE on
      both roads — the signal-handler mapping stays open).
      ONE defect the first exec caught (arm64, strace showed
      write(24,"",0)=EBADF): the len movz never OR'd its Rd —
      both movz wrote w0; the Rd rides bits 4:0 (the session's
      register-numbering lesson a THIRD time). Fixtures:
      tests/ir/native9.rho (the const-zero divisor) — native
      rc=101 + the byte-identical stderr line on BOTH arches;
      native_diff grew the panic row (21 pass: rc AND stderr
      compared across lanes); native_smoke leg 3 builds+execs
      native9 through the CLI seam on both arches. battery_native
      65/65 (the cut-4 row: both fns' exact bytes — the jmp +24,
      the rip-disp -0x1f, the ADR 0x10FFFF41, the two movz with
      their Rd fields, both exit sequences).]
      [slice 9b cut 5 REGISTERED 2026-10-10 session 28: the
      RUNTIME-ZERO divisor — cut 4's own open tail ("runtime-zero
      divisors still SIGFPE on both roads"). The wasm lane checks
      inline before every div/rem (emit.c: "division by zero",
      rc 101); the native lane SIGFPEs. THE CUT: the native
      DivS/DivU/RemS/RemU sites gain the wasm lane's twin —
      cmp/cbz the divisor, branch around cut 4's INLINE TRAP
      SEQUENCE (factored into a shared helper; Term.Trap's
      emission is the extraction's first caller and must stay
      byte-identical), then the division. One check per SITE
      (labels bi+ii-keyed — a block may carry several divs);
      division-free images byte-identical (both canaries
      unmoved). The signal-handler route is SUPERSEDED by this
      — the inline check is the wasm lane's own shape, no
      kernel-dependent semantics. Acceptance: a real-source
      runtime-zero fixture (tests/ir/native10.rho — the divisor
      rides a loop-carried value, invisible to the const
      envelope) execs rc 101 + the byte-identical stderr line
      on BOTH arches under the smoke; native_diff grows the row;
      battery_native pins the check+trap bytes on both ISAs.]
      [slice 9b cut 5 LANDED 2026-10-10 session 28: the runtime-
      zero divisor panics definedly on BOTH roads — cut 4's own
      open tail closed. Cut 4's inline trap sequence factored
      into shared helpers (emit_amd64_trap_seq /
      emit_arm64_trap_seq; Term.Trap's emission is the first
      caller and stayed byte-identical — the trap-row pins held
      untouched), and every DivS/DivU/RemS/RemU site in both
      isels gains the wasm lane's inline-check twin: cmp the
      divisor / jnz-or-CBNZ around the trap, then divide
      (labels bi+ii-keyed — several divs per block sit clean);
      amd64's one emit_amd64_divrem covers every seating, the
      arm64 twin rides three sites through the shared
      emit_arm64_divcheck. Division-free images byte-identical
      (both canaries unmoved). Fixtures: tests/ir/native10.rho
      (the loop-carried divisor — invisible to the const
      envelope) execs rc=101 + the byte-identical stderr line on
      BOTH arches; native_diff's row tripled (24 pass); smoke
      leg 3 covers both panic probes; battery_native 66/66 (the
      8e div rows re-pinned — the check rides inside every
      pinned shape; the new cut-5 row pins the dz image: the
      check, the message, the write/exit tail, the division
      after). THE CUT'S DEFECT HARVEST (defect 108, found at
      the FIRST exec of the fixture): arm64_cond's LtU and GeU
      rows were SWAPPED — LtU carried 2 (HS = unsigned ≥) and
      GeU carried 3 (LO = unsigned <), so EVERY unsigned
      brif-able compare branched inverted on arm64: a usize
      loop (`while i < 3`) never entered its body (v6 probe:
      a body-written flag never landed; the wasm road and the
      i32-counter arm64 road both right — every prior fixture's
      condition was signed or a bool local, the exact blind
      spot), and the lower's own bounds checks (Cmp GeU) would
      have trapped IN-bounds reads. One-line swap to the true
      codes (LtU=3/LO, GeU=2/HS; LeU=9/LS and GtU=8/HI were
      already right). The amd64 cmp_cc table was correct
      throughout. THE LESSON (the third encoding-law catch of
      the native wave): a condition-code TABLE is law — the
      re-pinned rows now carry CBNZ over the divisor seat; a
      dedicated unsigned-brif battery row rides the next cut.]
      [slice 9b cut 6 REGISTERED 2026-10-10 session 28: the
      INTEGER CAST surface — the native isels refused every
      IrOp.Cast ("op not in the integer slice"; any native
      program writing `i as i32` or accumulating `x as i64`
      died at the build). THE CUT: both isels lower the integer
      casts — same-lane a plain move; lane 1 → lane 0 a 32-bit
      move (the truncation); lane 0 → lane 1 extends by the
      SOURCE's recorded IrTy sign (i-class sign-extends:
      amd64 movsxd / arm64 SXTW; u-class zero-extends: amd64
      32-bit mov / arm64 the W-form ORR whose write zeroes the
      top). Float/vector casts and the sub-32 TRUNCATION targets
      (I8/I16/U8/U16 — the wasm lane truncates there, the native
      reg class does not exist yet) refuse BY NAME. Acceptance:
      tests/ir/native11.rho exercises all four shapes through
      real source and execs on both arches (wasm road compared);
      battery_native pins the cast bytes on both ISAs; the
      defect-108 unsigned-brif regression row rides this cut
      (the cut-5 landing's promise).]
      [slice 9b cut 6 LANDED 2026-10-10 session 28: the INTEGER
      CAST surface on both isels. The law: a same-lane cast is a
      plain move (amd64 mov / arm64 MOV); a lane-1 target from
      lane 0 extends by the SOURCE's recorded IrTy sign — the
      i-class through amd64 movsxd / arm64 SXTW (SBFM #0,#31),
      the u-class through the top-zeroing 32-bit move (amd64
      mov r32 / arm64 the W-form ORR whose write zeroes Xd's
      top); a lane-0 target truncates through the same 32-bit
      forms. Float/vector targets and the sub-32 truncation
      classes refuse BY NAME ("...ride later cuts" — the wasm
      lane truncates there, the native reg class does not
      exist). Fixtures: tests/ir/native11.rho — the branches are
      TUNED to make the encodings observable ((n as i64) < 0
      fires only under a true sign-extend; (u as u64) > 4e9 only
      under a top-zero) and the constants land got=84 inside the
      wasm proc_exit law's [0..126] window (the draft's 67416
      wasmtime-errored outside it — the wasm roads mask, the
      external engine refuses); rc 84 on all three roads,
      native_diff 27/27, smoke leg 3 tripled. battery_native
      68/68: the cut-6 row pins movsxd 48 63 /r, SXTW 0x93407C00,
      the W-ORR 0x2A0003E0, and both by-name refusals; the
      defect-108 unsigned-brif regression row (cut 5's promise)
      rides here too — B.LO/B.HS masked-pin over the fused brif.
      ONE first-exec catch: the hand-built battery fns carry
      empty reg_tys — the emit path now guards ty_of by the
      vec's own length (the lower always records; the literal
      constructor does not).]
      [session-28 audit row (same day): the coverage audit's
      catch — cut 5's check had NO row forcing SPILLED div
      operands (the 8i reload law's div shape); a 20-live
      mid-body div row now pins the behavioral property (the
      CBNZ exists on the path whatever the seat, the trap
      message pools). battery_native 69/69.]
      [slice 8j landed 2026-10-09 session 26: the disp32 frame
      — amd64's 15-slot disp8 ceiling LIFTED. Every slot-addressing
      helper (spill load/store, f64 load/store, ucomisd/subsd
      mem forms, cmp mem/reg-mem) now rides ONE shared tail
      (emit_slot_modrm): mod=01 disp8 while -8(slot)-8 >= -128
      (the bytes IDENTICAL to the old emission — every existing
      pin held untouched), mod=10 disp32 beyond; the refusal
      moved to a 4096-slot sanity cap (32KB — far past anything
      the surface builds). The unlock: native7 (sixteen lives)
      now BUILDS and EXECS on amd64 too — it was the arm64-only
      spill fixture (its slots ride past 15 through the mod=10
      tail: 4C 89 9D D0 FE FF FF = mov [rbp-0x130], r11, pinned
      in the battery row that used to pin the refusal); the
      demo/smoke grew =rhospillw-amd64 (35 images EXEC);
      native_diff unskipped native7/amd64 (17 rows). arm64
      needed nothing — its sp-relative imm12 scaling never had
      the ceiling.]

      [slice 10 REGISTERED 2026-10-09 session 26 (docs-only — the
      same unregistered-row gap as slice 9: the plan names it, no
      slice claimed it. Zero code landed.):] the index TIGHTENING
      (plan §2.2 step 4 / §2.4 / D35) — the SINGLE BREAKING
      WINDOW of the 0.2.x line. W.R16's ADDITIVE half is CLOSED
      (steps 1+3 landed both compilers: §20's `usize`-currency law,
      the checker's `usize` index wants on BOTH sides, defect 93's
      i64-domain check, and 172 casts spent across the corpus); step
      4 was never taken ("never this wave's to take"). It removes
      BOTH transitional acceptances (§20's second bullet, both
      defined-behaviour today, both 0.3.0-expiring): a string
      receiver's any-lane index (a float saturating onto the i32
      lane) and unchecked slice bounds saturating the same way.
      Index AND bounds alike demand `usize` exactly, one refusal
      text, both compilers; the corpus migration rides the same
      cast-spend ledger W.R16 used. It rides WITH the native wave
      because that is the only moment the breaking cost is already
      being paid (D35's own reason). Both compilers land it in one
      commit — a one-sided breaking window is not a window, it is a
      bug report.]

      [slice 10 LANDED 2026-10-10 session 28: index AND bounds
      alike demand `usize` exactly — §20 rewritten to the tightened
      law, both compilers in the one commit. The checker halves:
      boot's ND_INDEX/ND_SLICE sites take `i->kind != TY_USIZE`
      (the want still adapts literals), self's Index/Slice rows
      the `same(it, Ty.Usize)` twin; the refusal texts — `index
      needs usize, got '<t>'` / `slice bound needs usize, got
      '<t>'` — byte-identical on both sides. The corpus migration
      spent ~380 `as usize` casts across std/, libs/compiler
      (every battery and zz_ root included), tests/ (the
      cast-spend ledger W.R16 used); the trap twins moved to
      the `usize` edge itself: 4294967295 traps
      under the UNSIGNED lane check, never wraps to -1
      (index_lanes_trap / slice_lanes_trap; the 2³²+k class no
      longer compiles), and a NEW lang trap row pins the
      explicit-cast wrap — a negative i32 through `as usize`
      becomes the huge lane value and traps under the same
      unsigned check (the cast is the programmer's, the trap is
      the law's; index_cast_wrap_trap, verified through both
      roads). Four new diag rows pin the window's
      refusals (i64 index, f64 string index, i64 slice bound,
      f64 slice bounds). THE W.R5 SIGN-INDUCTION FAMILY RETIRED
      WITH THE IDIOM IT POLICED: cuts 3/5's signed `as i32`
      guard forms can no longer reach a proof (a signed counter
      cannot sit at an index site), so the migrated fixture
      matrix re-pins the guard law's ORDER rule over the retyped
      usize shapes — the negative-init class became refusal rows
      (the type law subsumes it), the +2-step/defer/pre-loop-
      write shapes FLIPPED to check-free (their old keeps were
      the sign induction's stricter write discipline, not the
      guard's), the nested-write/body-shadow/write-first shapes
      keep their checks, and the cut-5 param/region/+2/nested
      shapes moved to the frees (none falls between a guard and
      its access; the if-guard is its own one-shot proof point).
      The unreachable machinery itself (guard_pair_of's signed
      branch, the block-pass sign scans, cut 5's sign sources —
      both compilers) stays as inert defense-in-depth, REGISTERED
      BELOW as the wave's N1.x hygiene row. if_guard_fuzz's
      generator rides the usize forms (`len(p)` vs `len(p) + 0`
      twins — it had been passing VACUOUSLY, two refusals
      comparing equal). battery_selfrun's cut-2/3/5 rows mirror
      the C migration (the signed probes now assert the refusal
      text through build_full; the usize canonical still runs
      `6\n`/exit 0 through self_run — the migration's own
      behavior-preservation proof). selftest 2095/2095; suites
      304/304 (the cast-wrap trap row included).]

      [REMAINING UNREGISTERED ROWS of this wave, named here so the
      gap is deliberate rather than invisible (each still rides
      N1.0/N1.x prose until it is registered like slices 9/10): the
      FULL-CORPUS differential column (superdiff's native lane over
      the whole suite — the in-surface parity images are a separate,
      smaller thing), the ring CI step (N1.x's "self build → native
      hello → ring child rebuilds corpus"), cross-module Call
      (slice 9c's prerequisite — OBSERVED WORKING 2026-10-09: the
      seam lowers every module's plain fns into the one image and
      reachability filters from main, so a `use`d module's pub fn
      calls exec (rc=42 under linux/arm64); the row is about the
      hand-built isel's `known` surface, not the seam), `intrin-
      sics.native` (D6 — still consumerless), and Mach-O + ad-hoc
      codesign (N1.x's head, the LC_CODE_SIGNATURE SHA-256 over
      linkedit, the hardest slice by its own design note), and
      the slice-10 HYGIENE row: the W.R5 sign-induction machinery
      both compilers still carry (guard_pair_of's signed branch,
      the block-pass sign scans, cut 5's sign sources) is now
      unreachable by type — a signed counter cannot sit at an
      index site — kept as inert defense-in-depth by slice 10's
      own landing; its removal (or its re-arming behind an
      explicit register opt-in) is N1.x cleanup, NOT language law.
      [cross-module Call CLOSED 2026-10-10 session 32, as the
      pin the row asked for: the isel's module surface builds its
      `known` list over the WHOLE concatenated fn list by con-
      struction (the seam's own observation), so the property to
      hold is GROUPING-INDEPENDENCE — two source modules' lists
      concatenated emit BYTE-IDENTICAL bytes to the single-list
      build of the same fns in the same order (grouping carries
      no information), both ISAs, plus the duplicate-across-
      modules refusal by the image's own law. Pin: battery_
      native's grouping row (70/70).]
      [NATIVE HEAP REGISTERED 2026-10-10 session 32 (docs-only —
      the wave's own "the rho heap over the bss window rides a
      later cut", now with an owner and slices; zero code.): the
      managed object over nalloc — the unlock for the FULL-CORPUS
      differential column, ring CI, 9c's std.native consumers,
      and every real rho program natively (strings, slices,
      rc-structs all ride it). THE SURFACE TODAY: the isel takes
      in-module Calls + the declared rt list (nwrite/nexit +
      9b's nmemcpy/nmemset/nabort/nalloc/nprint_i64); the seam
      refuses anything richer BY NAME ("the slice is i64/f64-
      only" — a string-using main dies at build). WHAT THE HEAP
      NEEDS, in dependency order: **H1** = the kernel block ops
      natively — k.alloc/k.free/retain over nalloc with the
      counted-block HEADER law (rc/wrc/walker/size) laid in the
      bss window by the runtime, the walker PTR read from the
      header, and release's walker CALL as an INDIRECT call —
      the first indirect call the native side ever needs (T1's
      "no call_indirect outside the kernel" holds: this IS the
      kernel, natively); a real-source fixture allocating one
      block (make([]i64, n) + a sum loop) execs 42 on both
      arches. **H2** = the walker discipline — drop/defer/weak
      release paths through the same indirect walker, fixtures
      with structs carrying structs (the walker-of-walkers
      shape), rc assertions through refcount probes (a debug
      intrinsic reading the header). **H3** = strings + print:
      the str block (ptr,len) pair, nprint_str over nprint_i64's
      shape, printf's {} format walk calling it — THE STDOUT
      COLUMN of native_diff activates (same corpus, same stdout
      + exit, three roads). **H4** = the corpus differential:
      superdiff's native lane over the whole suite (SKIP-able
      per-leg like every external), the ring CI step, and 9c's
      std.native through rho-pkg on top. SIZING: H1 is the hard
      one (the indirect call + the header ABI table); H3 is
      mostly wiring; H4 is legs, not law.]
      [slice H1a REGISTERED+LANDED 2026-10-11 session 33: the buf
      pair — H1's own substrate, split out because the header
      ops need it whole. A Buf2 VALUE occupies two adjacent
      Buf2-typed vregs (r, r+1), the shape every two-word object
      rides (the slice's (ptr,len), later the header's fields).
      THE SURFACE, both ISAs: SlotGet/SlotSet over the pair
      (slot_pair_ok — base and tail both Buf2, idx <= 1, the
      enum-row slot ops with their parking conversions refuse BY
      NAME); a Buf2 PARAM consumes TWO adjacent argregs and
      lands both lanes (arm64's register landings now ride the
      PM RESOLVER with the spill stores first — the amd64 law
      since 8e's landing-collision defect; a pair's lane-0
      landing must never clobber the argreg lane-1 still reads,
      and the pre-existing single-lane hazard closed with it —
      byte-stable for every non-colliding shape, all 70 pins
      held); a Buf2 ARG parks BOTH lanes for the argreg load
      (the needs-scan assigns the tail's slot, the park scan
      stores it); a Buf2 CALL RESULT seats BOTH lanes off
      (rax,rdx)/(x0,x1) — and its tail lane is NEVER parked or
      reloaded (the reload scan would otherwise restore the
      pre-call garbage OVER the just-seated rdx/x1 — the defect
      the review caught before any exec); a Buf2 RETURN rides
      the same pair. THE HONEST GATES: a buf2 pair cannot cross
      a block edge in this slice (the edge pm moves one lane —
      pair-shaped edges ride the cut that needs them), a buf2
      call result/return without its adjacent tail lane vreg
      refuses, a slot_set value must be a register. PINS:
      battery_native 74/74 (the H1a module — mkpair(111,222)
      builds the pair through two slot_sets and RETURNS it,
      pairsum's buf2 param lands both argregs and slot_gets —
      hand-decoded against the ISA tables, 147/132 bytes with
      the seat/park/load/ret bytes asserted on both ISAs; the
      four refusal rows). EXEC PROOF: the demo driver's
      =h1apair-amd64/=h1apair-arm64 legs — main = pairsum(
      mkpair(111,222)) = 333 -> exit 77 under real kernels,
      BOTH arches (amd64 under Rosetta, arm64 native); the
      smoke grew the legs (FORTY-ONE images); every pre-existing
      demo section byte-stable (the canary law, all 39 sections
      diffed EMPTY). NOTE: amd64's i64 Term.Ret seat emits a
      dead identity `mov rax, rax` when the home is already rax
      (3 bytes, pre-existing since slice 3 — visible in the H1a
      image's hand-decode; the identity guard ride the next
      cut's cleanup, not this one).]
      [slice H1b LANDED 2026-10-11 session 33: the kernel block
      ops — H1's registered acceptance MET ("a real-source
      fixture allocating one block (make([]i64, n) + a sum loop)
      execs 42 on both arches"). THE NATIVE KERNEL, kernel-named
      (the lower's own call targets — k.alloc/k.free/k.retain/
      k.release/k.buf_alloc/k.sretain/k.srelease), authored
      through 9a's mnemonic layer: the counted-block header law
      [rc][wrc][walker FN PTR][size] (32 bytes) then payload —
      buffers add [len@32][cap@40], data at +48; k.alloc wraps
      nalloc (total = align8(size+32), stamps rc=1/walker=0),
      k.release's WALKER DISPATCH is the first INDIRECT call the
      native side ever emits (amd64 CALL RSI behind a sub/add
      rsp,8 alignment pair; arm64 BLR X10 with the x30 pre/post
      park — both byte-pinned), the wrc check pins dead blocks
      for weak views, and k.free is the honest no-op (the bump
      never reuses; a free list rides the cut that needs one).
      The sretain/srelease pool guards carry the 0 bound (dead
      compare today; H3's string pool swaps the imm for the real
      pool top — the byte site is pinned so the swap is a LAW
      change, not a rewrite). THE RT LAYER REFACTOR: rt_fn_bytes
      split into rt_emit (into a SHARED builder — the kernel
      fns call each other through fn_<name> labels, resolvable
      only when the whole rt list sits in one Asm) + the solo
      wrapper + the rt_fns_bytes LIST form (the battery's pin
      path); isel_module_rt_* emits through rt_emit (byte-
      identical for every existing rt fn — the solo pins and
      all 41 smoke sections held). THE SEAM: native_lower_rc
      rewrites Retain/Release onto the surface the isel already
      owns BEFORE the const fixup — Ref operands become plain
      k.retain/k.release calls; a buf2 pair's data pointer
      extracts through slot_get, k.sretain returns it, and the
      retained pair REBUILDS through two slot_sets over the
      original dst pair (low_make's own shape — zero new isel
      ops for refcounting); fn-value/weak refusals by name
      (H2's rows). The fixup also materializes literal slot_set
      VALUES (the pipeline folds make's count into the pair's
      len lane). THE CONDITIONAL LINK LAW: the k.* set + nalloc
      join the rt list ONLY when a k.* call rides the final fn
      list, and then the image grows the RW bss window
      (elf_static_rw, 64MiB memsz at 0x600000, entry +176) —
      kernel-free programs (native1..11) keep the historical
      one-segment image BYTE-IDENTICAL. TWO LATENT DEFECTS the
      first execs caught, both pre-existing: (1) THE CAST USE
      GAP (9b-cut-6 vintage) — the interval walk had no Cast
      arm, so an operand whose ONLY use was the cast died at
      birth and its home was reused under the value (native13's
      `xs[0] as i32` returned the data pointer; every prior
      fixture's cast operand had other uses); the arm exists on
      both ISAs now and the four cut-6 byte pins re-pinned (the
      cast result now seats a SECOND register — rdx/x1 — since
      the param stays live). (2) THE BACK-EDGE KEEP-ALIVE
      (slice-4 vintage) — position-linear intervals died a
      loop-invariant vreg at its first in-loop use, so the body
      reused its home under the value (native12's sum read the
      loop counter as the slice pointer on iteration 2 and
      trapped; every prior loop fixture threaded cross-
      iteration values through block params, so no pre-loop
      vreg was ever used inside a loop); a vreg live at a loop
      header's entry per the linear walk now extends to the
      back edge — every Br to an earlier-or-equal block, both
      ISAs. Fixtures: tests/ir/native12.rho (make + store +
      store + a sum loop through a fn arg — the whole rc
      surface) and native13.rho (the alloc/store/load round-
      trip); rc 42/40 on all three roads. Pins: battery_native
      73/73 (the kernel byte row — 297/284 group bytes, every
      stamp sequence and both indirect-call encodings; the seam
      row's H1b half — phnum 2, the RW phdr's flags/vaddr, and
      native1's phnum 1). native_smoke leg 3 grew native12/13
      (FORTY-THREE exec legs); native_diff grew native12 (30
      rows). The remaining H1 tails (real walkers through the
      indirect call, rc probes) are H2's own rows.]
      [slice H2a LANDED 2026-10-11 session 34: the walker
      discipline's first half — REAL WALKERS through the indirect
      call, H2's registered acceptance opening. THE HEADER LAW
      REVISION: the native counted block mirrors the WASM-SHAPE
      header exactly (the layout offsets bake LHDR=16 into every
      struct field, so a 32-byte native header would force an
      offset translation layer at every field access): [rc:i32@0]
      [wrc:i32@4][walker id:i32@8][size:i32@12], payload@16;
      buffers add [len@16][cap@20], data@24. THE TABLE: the bss
      window's head becomes the WALKER TABLE (1024 slots at
      BSS_BASE, fn ptrs), nalloc's cell moved to +8192 — the
      dispatch reads the id at [p+8], hops [BSS+id*8], and calls
      (amd64: movsxd rsi / movabs rax,BSS / mov rsi,[rax+rsi*8] /
      the aligned CALL RSI; arm64: LDRSW X10 / the BSS ladder /
      LDR X10,[X9,X10,LSL #3] / BLR X10). THE SYNTHESIS: the
      driver's native_synth_walkers collects every stamped
      WalkStampId across the fn list, resolves each id's layout,
      and appends the walker as a plain IrFn over the surface
      the isel already owns — §24's death hook first (rc parked
      at -2 while the body runs, the restore rewrites rc to
      exactly 0), then each managed field through k.release /
      k.srelease / the fn-capture box — BEFORE the reachability
      walk so the drop hooks pull their user fns into the image;
      the walkers seed the reachability queue themselves (no
      Call edge ever names them — they ride the table). THE
      FILL: isel_module_rt_w_* emits the table fill at the image
      HEAD (lea rax,[rip+fn] / ADR X9 + the bss store per
      walker, then a jump to the entry fn — the entry stub's
      call lands on the fill); the walkers ride the image's
      INDIRECT-call surface by construction. THREE FIRST-EXEC
      DEFECTS, all in the hand-authored kernel asm, all now
      byte-pinned: (1) amd64's mov r64,[base+idx*8] modrm hard-
      coded reg=000 — the fn ptr landed in RAX while CALL RSI
      dispatched the RAW ID (segv at address 1); (2) arm64's
      table-hop LDR carried S=0 — the unshifted [X9+X10] read
      the wrong slot; (3) THE CALLEE-SAVED LAW: the walker is an
      ordinary fn and returns with the caller-saved regs
      clobbered (rax/x0 = its return value) — k.release's wrc
      read after the dispatch must see p, so p parks in
      RBX/X19 across the call (callee-saved, never in the
      isel's reduced file — k.alloc's own parking law; the
      amd64 twin of this defect read the WRONG BLOCK's wrc and
      happened not to fault), and arm64's k.alloc parks its
      total in X19 too (nalloc scratches x9/x10/x11 with its
      bump math — the draft's x11 stamp wrote the NEXT-FREE
      offset as the size). Fixtures: tests/ir/native14.rho
      (structs carrying structs — Outer{Inner,i64} shared by two
      outers, a Drop hook whose body reads a field through the
      raw block; rc 43 = 20+1+20+2 on all three roads) — the
      walker-of-walkers shape walks Outer's hook then releases
      the shared Inner once. The demo driver's =wtprobe legs
      (BOTH ISAs — the fill lands and reads back inside the
      text segment's bounds, exit 43; the layout-invariant
      range-check shape so the smoke pins the exit). Pins:
      battery_native 73/73 (the H2a kernel row — 284/288 group
      bytes, the park + hop + parked-wrc byte lanes on both
      ISAs; the seam row's phnum-2 half; 9b-cut-2's bump rows
      re-pinned for the cell's +8192 move). native_smoke grew
      wtprobe-amd64/arm64 + native14 (FORTY-FIVE exec legs);
      native_diff grew native14 (33 rows). H2's remaining tails
      (weak views through WalkStamp, defer paths, the rc probe
      intrinsic) ride H2b.]
      MACH-O RESEARCH (2026-10-09 session 25, python-prototyped
      on darwin 25.2 arm64 — recorded here for the slice, ZERO
      rho code): (a) STATIC binaries are DEAD on arm64-mac — ld's
      own -static LC_UNIXTHREAD output is SIGKILLed even after a
      codesign(1) ad-hoc signature; the dyld route is mandatory.
      (b) dyld's hard laws (each isolated by bisecting a reduced
      clang image): LC_LOAD_DYLINKER required (name.offset = 12
      — the string starts AFTER the 3-u32 command head), at
      least one LC_LOAD_DYLIB (libSystem), LC_SYMTAB with a real
      string table, LC_UUID, __LINKEDIT, __TEXT with nsects
      consistent with its section structs, flags 0x200085
      (PIE|NOUNDEFS|DYLDLINK|TWOLEVEL); droppable: BUILD_VERSION,
      SOURCE_VERSION, FUNCTION_STARTS, DATA_IN_CODE, DYSYMTAB,
      DYLD_CHAINED_FIXUPS, DYLD_EXPORTS_TRIE. (c) THE AD-HOC CODE
      SIGNATURE, fully reverse-engineered and VERIFIED (codesign
      -v green over a self-written blob): the CS blobs are
      BIG-ENDIAN; SuperBlob count=3 (CodeDirectory, requirements
      [the 12-byte empty set fade0c01..], info [the 8-byte empty
      fade0b01..]) with the CD AFTER the 12+8*count index; CD
      v0x20400, flags=2 (CS_ADHOC), identOffset=88, nSpecial=2
      (slot -1 = sha256(empty-requirements), slot -2 = 32 zero
      bytes); the hashSize/hashType/platform/pageSize byte-quad
      packs hashSize in the HIGH byte (32<<24|2<<16|0<<8|14 —
      getting this backwards reads as "digest algorithm not
      supported"); execSegBase=0, execSegLimit=__TEXT vmsize,
      execSegFlags=1 (CS_EXECSEG_MAIN) — the kernel rejects zeros
      here; pages are 16K (pageSize log2=14), each SHA256'd, the
      LAST page hashed RAW at codeLimit with NO zero padding;
      codeLimit=dataoff (the blob, 16-aligned in linkedit).
      (d) THE REMAINING BLOCKER: even codesign-signed, the
      hand-built container WEDGES THE KERNEL — the exec leaves an
      unkillable UNE-state zombie (stuck in the kernel's exit
      path), so the last container delta vs the known-good
      reduced-clang image (symtab entry count, section set) needs
      isolation under a VM/kernel trace — NOT on a dev host; each
      wedged process leaks kernel state. The raw darwin syscalls
      themselves are fine (exit=0x2000001/write=0x2000004 via x16
      + svc #0x80 execs 42 from a C test).]
      [slice 11 REGISTERED 2026-10-10 (docs-only — nothing here
      is A2-classified yet; cut 11a below is. Zero code.): the
      COUNT TYPE + the INDEX-CURSOR AUTOMATION, the two rows §20
      names and no slice claimed. §20's law covers the BUILTIN
      `len()` only; the USER half has no owner to this day:
      `Vec.n: i32` / `Vec.len -> i32` / `Vec.get/set(i: i32)` /
      `Map.len -> i32`, plus the library cursors (std.utf8.at,
      std.json.at, std.wasm.pos …). A non-negative quantity typed
      signed is why slice 10's migration had to SPEND ~380 casts
      rather than delete them — the corpus now carries 440 (libs)
      + 103 (std) + 34 (tests) `as usize` (libs+tests move with the
      in-flight 11a; std has not moved), and the RATIO is the
      finding: they come from a few cursor DECLARATIONS, not from
      use sites — `i` alone accounts for 92, then `z` 24 / `k` 23 /
      `at` 16 / `r` 15. On the declaration side libs holds 18
      explicit `let …: i32` bindings AND 1,210 bare
      `let mut x = <integer>;` bindings, every one of which infers
      i32 under §2.2's default (not all of them are cursors — but
      the suffix targets exactly that shape). So the real cost is
      ONE character per cursor, paid once at the declaration instead
      of at every use. Measured 2026-10-10:
      `let mut i: usize = 0` then `xs[i]` compiles with ZERO
      casts (verified).]

      CUT 11a — **A2, 0.2.x** (11c is cheaper and independent; either may
      go first — 11a unbreaks `for i in 0..n`, 11c unbreaks the
      bare `let mut i = 0` cursor): the range/for-in index
      idiom is BROKEN as slice 10 left it. `for i in 0..len(xs)`
      and `for i in 0..n` (n: usize) both refuse with FOUR
      errors — "a range's bounds must have the same type ('i32'
      vs 'usize')", then `i` lands i32, then "index needs usize,
      got 'i32'". The canonical index loop needs a cast. FIX (one
      sentence of law, no new conversion): a BARE LITERAL range
      bound adapts to the other bound's type — the want-adaptation
      §20 already grants at index sites, extended to the range
      position; `0..n` then types 0 as usize, `i` is usize, and
      `xs[i]` compiles. TWO REFINEMENTS the in-flight 11a
      implementation showed the registration missed, recorded here
      so the landing note does not have to rediscover them:
      **(a) ADAPTATION IS SUBJECT TO §2.2's FIT RULE, in the
      ADAPTED type** — a literal that does not fit its consumer is a
      compile error, so `0..255u8` refuses rather than wrapping (the
      `for_range_lit_too_big` row). **(b) THE NEGATED FORM IS ALSO
      A LITERAL** — `-1..n` must adapt as a unit, so the literal test
      covers `ND_UNARY`/`UN_NEG` over an `ND_INT`, not just a bare
      `ND_INT`. And note the fix reaches the DESUGAR, not only the
      checker: `desugar_for` must thread the bound's annotated type
      into the synthetic `let` it emits for the loop variable, or
      the retype never reaches `i`.
      PURELY ADDITIVE under plan §0.2 (programs
      refused today start compiling; nothing that compiles
      changes meaning) — so it is 0.2.x-legal, unlike 11b. Do NOT
      widen the accept to i32 AT the index site: `xs[i]` with
      i: i32 is what slice 10 removed on purpose, and re-admitting
      it would un-retire the W.R5 sign-induction family that
      slice 10's landing note retired WITH the idiom it policed.
      The automation the corpus wants is the RANGE FORM, not a
      second index width.

      CUT 11a LANDED 2026-10-10 session 29: the bare-literal range
      bound adapts to the other bound's type — both compilers, one
      law, both registered refinements included. The shape: when
      exactly ONE bound is bare-literal (the integer literal or its
      negated UN_NEG form — refinement (b)) and the OTHER bound's
      probed type is an integer type, the literal's desugared temp
      let carries the other bound's type as its annotation — the
      want flows into the literal exactly as at index sites, the
      re-check through the temps types lo/hi/i identically, and §
      2.2's fit rule rides the ADAPTED type (refinement (a):
      `300..k` with k: u8 refuses "integer literal 300 does not
      fit 'u8'"). boot (check_stmt.c): the annotation computes via
      a HELD probe of the non-literal bound (the iter-mode probe's
      own idempotence law) and rides desugar_for's two new Ty*
      params — the desugar threading the registration's own note
      demands; self (check/lib.rho): the For handler pre-types the
      non-literal bound (the slice-mode st0 probe's own pattern)
      and passes the Ty through mk_let_1's ty_ann — the same
      annotation shape the slice-mode counter temp already carries.
      BOTH directions open (`0..n` AND `n..5` with n: usize — the
      self side's pre-rewrite Some(lt) want on the hi bound was
      cosmetic: the desugared temp re-typed the literal to the i32
      default, so both compilers refused both directions before);
      both-literal ranges keep the i32 default (11a-r2's window);
      a negated literal under an unsigned other bound follows §3's
      wrap (`-1..n` is the empty range — the `let x: usize = -1`
      law, unchanged, verified). Spec: syntax §5's one-type
      sentence + type-system §20's range-position paragraph.
      Fixtures: tests/lang/for_range_adapt_test.rho (EIGHT rows —
      the len idiom, the usize binding, the mirror direction, the
      empty range, the i64 lane, the negated literal, the §3 wrap,
      u8 — exit 0 through all three roads: boot's interpreter,
      wasmtime over the built module, self's build+run),
      tests/diag/for_range_mixed_test.rho RE-AUTHORED (its old
      shape `0..n as u64` is the additive window working as
      designed — that program now compiles; the row re-pins the
      SURVIVING law: two computed bounds of different widths),
      tests/diag/for_range_lit_too_big_test.rho (the fit rule's
      text, both compilers byte-agreed), battery_selfrun's CUT 11a
      row (self build+run "6\n2\n" + both refusal texts through
      build_full). dump-types parity hand-verified on the new
      fixture BEFORE the gate (the annotated temps render
      byte-identically — `__for841_lo: usize` on both sides);
      gate green: selftest 2095/2095, suites 306/306 at the gate's
      run (307/307 re-verified after the companion row below
      landed), self batteries 265/265, 195 validated binaries,
      typarity 133/133 — the full 17-leg run, zero drift anywhere.

      [WHY LITERALS CANNOT DISAMBIGUATE OVERLOADS — measured
      2026-10-10, and the reason no i32 overload exists above.
      With `fn g(x: usize)` + `fn g(x: i32)`: `g(0)` is
      `ambiguous call to 'g' — 2 overloads match`, while
      `g(0 as usize)`, `g(0 as i32)`, `g(v)` with v: usize, and
      `g(v)` with `let v = 0` all resolve. §5 applies literal
      adaptation PER CANDIDATE ("against each candidate … two
      distinct signatures both exact-match after literal adaptation
      ⇒ ambiguous"), so adaptation can only CREATE ambiguity, never
      break it — the only disambiguator is a NON-LITERAL argument's
      exact type. That is a deliberate safety property (no silent
      candidate picking), and it is why overload sets and literal
      calls cannot coexist: every literal call to an overloaded fn
      is ambiguous by construction.]

      [RANGE DEFAULT, two cuts — 11a as registered does NOT cover
      the both-literals case, and that gap was found by asking what
      `1..10` means (measured: `for i in 1..10 { s += i }` with
      s: i32 COMPILES today; `for i in 1..2 { … xs[i] … }` REFUSES
      with "index needs usize, got 'i32'"). **11a (A2, 0.2.x)**
      covers ONE bare literal against a typed bound (`0..n`, n:
      usize ⇒ 0 becomes usize). It cannot cover `1..10`: both
      bounds are bare, there is no typed bound to adapt to, and both
      fall to §2.2's `i32` default. **11a-r2 (BREAKING, 0.3.0,
      needs its own landing note)**: when BOTH bounds are bare
      literals the range defaults to `usize`, not `i32` — breaking
      because every `for i in 1..10 { s += i }` with an i32
      accumulator stops compiling, which is the same A2-break the
      rest of 11b pays. Escape hatch, and the reason the suffix is
      worth its cut: `1..10i32` stays available. FINAL RANGE
      SURFACE under 11c + 11a + 11a-r2: `1..10usize` ✓ usize range
      (the zero-ceremony index loop, works on 11c alone); `1..10` ✓
      usize range once 11a-r2 lands, i32 range before; `1..10i32` ✓
      explicit i32; `1..10u8` ✓ u8 range — and `xs[i]` correctly
      REFUSES (u8 is not an index type; widths never mix).]

      CUT 11c — **A1, 0.2.x, the cheapest lever, ONE CHARACTER.**
      The root cause is one sentence of §2.2: "with no consumer an
      integer defaults to **`i32`** (and must fit `i32`)". So
      `let mut i = 0` types the cursor `i32` and EVERY index use
      pays `as usize` — 440 cast sites in libs from a few cursor
      declarations, i.e. the tax is entirely a DECLARATION-side
      default, never a use-site problem. Fix: an explicit width
      SUFFIX on integer literals (`0usize`, `0i64`, `0u64`). The
      grammar today is `int_lit := dec | hex | bin` — no suffix,
      and `1usize` is currently `malformed number literal`, so the
      token sequence is IMPOSSIBLE today: §0.1's A1 test passes on
      its own terms ("new syntax may only consist of token sequences
      that are impossible today"), no identifier is reserved
      (`usize` is already a builtin type name), and nothing that
      compiles today changes meaning. `let mut i = 0usize;` then
      deletes every `i as usize` on that cursor.
      **WHY NOT A TRAIT, recorded so it is not re-litigated**: traits
      dispatch on the RECEIVER, never on an argument's width.
      `trait Indexable[T] { fn at(self, i: i32) -> T }` is today's
      `Vec.get` renamed — it removes no cast, it only moves the
      same i32 parameter behind a nicer name. The one trait-shaped
      mechanism that WOULD work — making the index operation
      GENERIC over the index width (`fn index[I]` bounded to the
      integer widths) — fails three ways: rho has no integer-width
      trait (the widths are builtin types, not impls), every index
      site would monomorphize an instance per width, and it KEEPS the
      i32 index alive — which is exactly what slice 10 removed on
      purpose, reviving the `if at < 0` runtime checks and the
      sign-induction family its landing note retired. No trait. The
      cast is a symptom of the DECLARATION; fix it there.

      CUT 11c LANDED 2026-10-10 session 29: the width suffix, both
      compilers, syntax §2.2's nine laws whole. THE LEXER: the run
      after the digits must be empty or one of the nine names —
      anything else refuses BY NAME (law 8:
      `unknown integer suffix 'i33'` — the float tail keeps the
      malformed text; the run scan rides BOTH int paths and runs
      BEFORE the overflow check on both sides, the adjacency order
      the `999…z` row pins). The suffix rides t->ident (boot) /
      t.text (self) — INT tokens have no other use for the field;
      the AST node carries it (boot LitNode.isuff / self Node.name
      on Int kinds) and the parse plumbs it through. THE CHECKER:
      the suffix IS the type (law 1 — no default, NO want-adaptation;
      `f(0usize)` at an i32 site is a width refusal; law 4's
      unique-overload property falls out — a typed expr exact-matches
      one candidate), fit rides the suffix as its own consumer (law
      2, the annotated-let text verbatim), and law 3: an unsigned
      suffix has no negative value to name — `-1usize` refuses
      (`a negated literal cannot be 'usize'`), and the ADAPTIVE arm
      refuses the negated BARE literal adopting an unsigned type at
      the RANGE position — 11a's own `-1..n` window, hours old and
      corpus-empty, closes here (the negwrap row in
      for_range_adapt_test FLIPPED to the refusal row
      for_range_neg_unsigned_test; make's count arm rides 0.3.0 with
      11b per the production-plan note — `let x: usize = -1` keeps
      §3's wrap until then). THE FOLD: a suffixed literal carries
      its BIRTH WIDTH (boot: CVal.vt from the literal + the arith
      eff law already in place; the missing piece was the CONST
      INFERENCE — ck_const_ty mapped every CV_INT to i32, so
      `const K = 1usize + 2usize` typed K i32; now the folded
      value's birth type infers, boot via ck_const_val_ty_public
      and self via suffix_ty_of — the left-chain walk mirroring
      fold_eff_ty's operand-first law, threaded into eval_ibin's
      want so `4294967295u32 + 1u32` folds 0 on both sides). THE
      RENDERERS: dump-tokens/dump-ast print `int 3 usize`; fmt
      round-trips the suffix at every int site (the expr printer,
      the array-type length, the tuple index); hex/bin still
      normalize to decimal (the pre-existing bytes-not-spellings
      law — the fixture writes 255u64 and the lexer battery holds
      the 0xFFu64 shapes). PINS: battery_front's 11c row (values,
      suffix spellings, spans covering digits+suffix, the three
      refusal texts) + the four existing refusal pins re-texted
      (0b12 → '2', 5x → 'x', 999…z → 'z', 1e → 'e' — law 8's
      mechanics, boot's lextest twins re-pinned); battery_selfrun's
      11c row (the zero-cast cursor + const inference + u32 wrap
      through self build+run "6\n42\n0\n", the range-mixed and
      negated-suffix and fit refusals); tests/lang/
      int_suffix_test.rho (the headline cursor idiom, K, hex/bin
      decimal forms, the u32 fold wrap, -3i64, the suffixed range
      lo, xs[2usize] — three roads); three diag rows (the law-8
      text, the law-3 suffixed text, the law-3 range arm — all
      byte-agreed). The selftest's embedded suites row grew its
      output buffer past 16k (the suites count crossed 300; the
      truncation read as 6 failures — harness, not law). Gate
      green: selftest 2095/2095, suites 313/313, batteries 267/267
      — the full 17 legs, zero drift.

      [OVERLOADING, decided 2026-10-10 — NO i32 overloads on any
      count-shaped signature, for a MECHANICAL reason, not taste.
      rho has function overloading (§5 exact-match-unique), so the
      question is real; measured: `fn g(x: usize)` + `fn g(x: i32)`
      then `g(0)` is `ambiguous call to 'g' — 2 overloads match`,
      because a bare literal EXACT-matches every integer width and
      §5 says two exact matches after literal adaptation are
      ambiguous. Adding an i32 overload therefore makes EVERY
      literal call ambiguous — `v.get(0)`, `v.set(0, x)`,
      `make([]i32, 4)` — while the single-signature form resolves
      today by the consumer rule (verified). Two more reasons line
      up: it re-opens the negative hole (`v.get(-1)` compiles again,
      caught at runtime by `if i < 0` — the exact thing 11b
      deletes), and a count's whole meaning is that a negative is
      UNREPRESENTABLE; an overload hands that back to a runtime
      check. FINAL SURFACE, all six faces:
      (1) integer literal — `int_lit := dec suffix? | hex suffix? |
      bin suffix?`, `suffix := i8|i16|i32|i64|u8|u16|u32|u64|usize`
      (A1, 0.2.x — 11c); (2) range bounds — a bare literal bound
      adapts to the other bound's type, so `0..n` types 0 as n's
      (A2, 0.2.x — 11a); (3) index + slice-bound SITES — `usize`
      exactly, no overload (slice 10, landed); (4) `make`'s count — want
      `usize` as PRIMARY with the `i32` compat LANE kept (§20), a
      negative count a §7 runtime panic in either lane, message
      `the make count needs usize, got '<t>'` for a type that is
      neither (corrected 2026-10-10: an earlier version of this line
      said the i32 acceptance was STRUCK — the lane decision came
      after it, and a want-set costs no §5 change);
      (5) std's eight count surfaces — `usize`; (6) NOT counts —
      `fs.seek/tell(fd: i32, pos: i64)`, `process.exit(code: i32)`,
      `utf8.cp_to_str(cp: i32)`, `wasi.fd_*(fd: i32)`, errno,
      read/write ssize_t counts — untouched.]

      CUT 11b — **A2-BREAKING BUT IT LANDS IN 0.2.x, under the DEFECT
      CARVE-OUT** (plan §0.2, amended 2026-10-10; spec.md §10
      promise 2a). Scheduled as 0.3.0 first, then moved: it IS a
      defect fix, and the carve-out's test — "was this value ever
      legal?" — answers no. The never-legal value is a negative
      count. The argument is NOT ergonomics; it is that the type
      law should SUBSUME a runtime check. `Vec.get(self, i: i32)`
      compiles for `v.get(-1)` — the negative case is caught by a
      RUNTIME `if i < 0` in the body (lib.rho:122-126), because a
      length typed SIGNED admits a value no length can have. This
      is the SAME class slice 10 closed two days ago: its landing
      note records the negative-init guard family "became refusal
      rows (**the type law subsumes it**)". A signed length is the
      identical argument — prohibitions live in types and refuse-by-
      name in this project, and `n: usize` turns a runtime check
      into an UNREPRESENTABLE value. (Secondary: `self.buf[self.n
      as usize]` becomes `self.buf[self.n]` — 34 of collections'
      casts go, and `next_cap(self.n)` stops straddling a width.)
      `Vec.n: i32` types a length signed, and the sign propagates
      through EVERY count-shaped surface in std — not just Vec.
      FULL INVENTORY, measured 2026-10-10 (`^pub fn .*\(.*: i32`
      over std/*/lib.rho, 15 hits, classified):
      **COUNTS (→ usize, all ELEVEN)** —
      std.collections, eight: `Vec.n` (the field), `Vec.len -> i32`,
      `Vec.get(i: i32)`, `Vec.set(i: i32, v)`,
      `Vec.insert(at: i32, v) -> bool`, `Vec.remove_at(at: i32)`,
      `Map.len -> i32`, `Map.reserve(want: i32)`; plus three outside
      it: `rand.fill(r, n: i32) -> []u64` (a pure count of values to
      produce); `utf8.step(s: string, at: i32)` (a byte OFFSET into a
      string — §20's index law in spirit, just not at an index site);
      `wasm.Rd.take(n: i32)` (how many bytes to read).
      **THE LANGUAGE-LEVEL SITE, `make`, IS THE TWELFTH AND THE
      LOUDEST**
      (measured 2026-10-10, both compilers agree): `make([]T, n)`
      takes an **i32 want that additionally accepts `usize`** —
      `i32` compiles, `usize` compiles, `i64`/`u32` refuse — and the
      refusal text names the WRONG type: `the make count needs i32,
      got 'i64'`. Four of each string on each side (index needs usize
      ×4, slice bound needs usize ×4, the make count needs i32 ×4) —
      so after slice 10 tightened the two SITES to `usize`, `make`
      is the one count position still TYPED i32, and its diagnostic
      actively teaches the type the law rejects. Under the positional
      law above there is nothing to narrow: the want becomes `usize`
      exactly, and the 2026-10-05 i32 acceptance is struck from §20.
      The TEXT rides the TYPE — a message saying `needs usize` while
      the i32 acceptance still lived would be wrong the other way, so
      neither half lands without the other. **AND IT MAKES 11a
      MANDATORY, NOT OPTIONAL**: range bounds are counts, so both are
      `usize`, so `0..n` REQUIRES the bare-literal adaptation 11a
      registers — the two cuts are one change seen from two ends.
      **A COMPAT LANE IS AVAILABLE HERE, AND IT IS THE ONLY ONE IN
      THE SET** (measured 2026-10-10): `make`'s count is already a
      dual-accept WANT-SET, not an overload set — `i32` and `usize`
      both compile today — so flipping the PRIMARY to `usize` and
      keeping `i32` accepted costs no §5 change and introduces no
      literal ambiguity (a want-set adapts a bare literal to its
      primary; only overload SETS make `0` ambiguous). It needs one
      addition, though, and that addition is a REFUSAL: measured, a
      negative count is silent today — `make([]i32, -1)` compiles,
      runs instantly and yields a slice whose `len()` is **0**. An
      i32 lane that keeps that behavior hands a caller who passes a
      computed negative an empty buffer and no diagnostic, so the
      lane must refuse negatives by name. Adding a refusal IS breaking
      under §0.2 as written — and lands in 0.2.x anyway, under the
      defect carve-out, because a slice of length 0 returned for a
      count of -1 is not a program anyone was RIGHT about. The
      SURFACE compat the lane buys is still free.
      **DECIDED 2026-10-10, in the same thread: the count's minimum is
      0, and a NEGATIVE count is §7's runtime panic.** The first
      draft of this row said `>= 1`, on the theory that the `[]`
      literal "owns" the empty slice; that reading is REFUTED by the
      tree — `make([]i32, 0)` compiles and runs today, and
      `Rd.take(0)`'s own guard admits 0 and hands back an empty slice.
      A zero-length slice is a real value here, so `make([]T, 0)` is
      a second CONSTRUCTION of it, not a different request. Negative
      stays a runtime panic and is deliberately NOT a compile error,
      because the language settled the sibling case that way already:
      `1/0` panics at exit 101 rather than refusing to compile, so one
      runtime check covers the `usize` lane, the `i32` lane, and the
      comptime-known case alike. The hole this closes is measured:
      `make([]i32, -1)` used to compile, return instantly and hand back
      a slice whose `len()` was 0 — silent, no diagnostic, no panic.
      **NOT COUNTS (stay as they are, for the reasons recorded)** —
      `fs.seek(fd, pos: i64) -> i64` / `fs.tell(fd) -> i64` (fd is a
      handle, pos an OFFSET), `process.exit(code: i32)`,
      `utf8.cp_to_str(cp: i32)` (a code POINT, not a count),
      `wasi.fd_stat/fd_size/poll_read(fd: i32, …)` (fd handles).
      THREE of the eight are TOTAL functions whose negative branch
      becomes DEAD CODE under `usize` — `get`/`insert`/`remove_at`
      each open with `if at < 0 || at >= self.n`, and the `< 0`
      half is unrepresentable once the parameter is usize. That is
      the literal form of "the type law subsumes it": the branch is
      deleted from the source, and `Option.None` / `false` then
      means exactly ONE thing (index >= len). Name that in the
      landing note — it is the cleanest evidence the cut is right.
      PRE-EXISTING ASYMMETRY, surfaced not fixed: `Vec.set(i, v)`
      is PARTIAL (no check — `self.buf[i as usize] = v` traps
      through the slice bounds check) while `get`/`insert`/
      `remove_at` are TOTAL. The type change does not decide that;
      a landing note must say whether `set` stays partial.
      LAW, proposed with the cut (the point is to stop the NEXT
      `n: i32` from appearing, not only to fix this one): type-
      system §20 grows "**a count OF things is `usize`**" beside
      the existing index-currency law, carrying the inventory table
      above — index site, slice bound, `make` count, `len`, and
      every length/capacity/byte-count a library hands back. §20 is
      already three-quarters implemented (index sites, bounds,
      `make`, `len`); std is the holdout, and the two rows that
      keep i32 are exactly the two rows §20 must name as NOT
      counts. SURFACE SIZING, measured: rho has NO field visibility
      — the grammar is `field := ident ':' type` (syntax.md §struct)
      and module-system.md's two tiers cover ITEMS (fn/struct/enum/
      trait/const/impl) plus always-private statics, not fields — so
      every struct field is PUBLIC and frozen. `Vec.n` is readable
      from any importer, and every USER struct following the `n:
      i32` idiom is in the same window. Hence §0.2's bar and the
      0.3.0 slot. PERMANENTLY EXCLUDED (POSIX contracts, never
      usize): fd, errno, exit code, read/write ssize_t counts — a
      negative write count is an error and `usize` cannot hold it.

      [companion to 11b, decidable now (docs-only either way): §3
      gives `as` between integers wrap/truncate, and §20's third
      bullet traps the huge lane value — so the NEGATIVE-i32
      through-`as usize` shape slice 10 pinned is covered. The
      uncovered sibling is the IN-BOUNDS wrap: `let n: i64 =
      4294967297; xs[n as usize]` reads `xs[1]` and returns 20
      (verified, this tree). It is documented by §3, not UB — but
      it is the one shape where a cast, no trap, and a wrong
      element coincide. Either widen slice 10's
      `index_cast_wrap_trap` to it, or record it as a named sharp
      edge. DECIDED 2026-10-10 (session 29, with cut 11a): widened
      — pinned as its own row, tests/lang/
      index_cast_wrap_inbounds_test.rho (exit 20 through boot,
      self, and wasmtime; fmt-stable): a pinned §3 behavior beats
      a named edge — the row holds the law the day someone makes
      casts trapping.]

      CUT 11b-1 LANDED 2026-10-10 session 30: the make lane
      completes — the negative-count panic + the text flip, both
      compilers, byte-agreed. THE PANIC (§7's catalog row, which
      the docs commit had already pinned): the i32 lane emits the
      sign check at the make site — `cnt < 0` branches to the
      "make count negative" trap (boot: emit_make, the
      emit_panic idiom; self: low_make, the oob_trap/BrIf idiom);
      the usize lane cannot name a negative and carries no check,
      and a comptime-known negative still PANICS at runtime (the
      1/0 law — never a compile refusal). THE LANE RULE the
      landing had to add, found by probing the tree: a NEGATED
      bare literal at the count KEEPS i32 — the usize adoption
      would §3-wrap it into a giant count (measured pre-landing:
      `make([]i32, -1)` ran silently with `len()` reading
      4294967295, worse than the len-0 the registration had
      recorded), and §7's sentence demands the panic, so the
      check-side want threads i32 for exactly that shape (both
      compilers, the range_bound_is_literal twin inline at the
      make handler); a negative too large for i32 then has no
      lane and refuses by §2.2's fit rule ("integer literal
      -3000000000 does not fit 'i32'", the annotated-let text).
      THE TEXT: the count refusal names the PRIMARY — "the make
      count needs usize, got '<t>'" (boot check_expr + self check,
      byte-agreed; the i32 acceptance itself is untouched — the
      lane is §20's and stays). CANARIES BYTE-STABLE (both): the
      emission change rides only i32-typed counts, and both
      seeds' counts are bare literals (usize). PINS: tests/lang/
      make_negative_test.rho (the comptime lane: exit 101 + the
      stderr pin, with zero/literal/usize legal rows before it),
      make_negative_var_test.rho (the computed i32 lane, the
      len-4294967295 hole it closes), tests/diag/
      make_count_type_test.rho + make_neg_unfit_test.rho (the new
      text and the fit refusal), checktest's two re-texted rows,
      battery_selfrun's 11b row (self_run both lanes → exit 101 +
      stderr, build_full both refusals).

      CUT 11b LANDED 2026-10-10 session 32: the eleven count
      surfaces are `usize`, both the std signatures and the whole
      corpus, and the dead `< 0` branches are DELETED — the type
      law subsumes them, the registration's own cleanest evidence:
      `Vec.get/insert/remove_at` lose their `if at < 0 ||` half
      (`Option.None`/`false` now means exactly ONE thing, index ≥
      length), `utf8.step` its `at < 0`, `Rd.take` its `n < 0`,
      `Map.reserve` its `want <= 0` → `want == 0`, and Vec's
      `pop/first/last` their `self.n <= 0` → `self.n == 0`. THE
      SURFACES (the registration's eleven, all landed):
      collections' `Vec.n`/`len`/`get`/`set`/`insert`/`remove_at`
      + `Map.count`/`len`/`reserve(want: usize)`, `rand.fill(n)`,
      `utf8.step(s, at: usize)`, `wasm.Rd.take(n: usize)`. TWO
      ROWS THE INVENTORY'S REGEX MISSED (`^pub fn .*\(.*: i32`
      catches parameters, not returns) and §20's own sentence
      caught at spec-writing time: `utf8.cp_count -> usize` and
      `utf8.Step.width: usize` (`Step.cp` stays i32 — a code point
      is a VALUE, not a count); both landed with the eleven. THE
      CORPUS MOVE, cursor-native the way the in-flight worktree
      had already taken libs: json's `Parser.at` and `esc_into`'s
      cursor go usize (`self.src[self.at]` — the `as usize` casts
      delete), Map's probe indices go usize with `cap` itself as
      the unset-hole sentinel (probe indices stay below cap — no
      negative sentinel exists to keep), `Rd.pos` and the decode
      path's section/body sizes (`size`/`esize`/`csize`) go usize
      with `take`'s check rewritten to the underflow-free form
      `n > len(self.b) - self.pos` (pos ≤ len is Rd's invariant,
      both operands real lengths, no wrap window; a malformed
      uleb's huge count — the old negative-i32 path — refuses with
      the SAME "slice out of range", and `uleb as usize` truncates
      bit-identically to the old `as i32` reinterpreted). SET
      STAYS PARTIAL, named per the registration's demand: `set`
      keeps no check (the slice bounds check traps) — the type
      change does not decide the asymmetry. FIXTURES: tests/std/
      usize_counts_test.rho (all surfaces, len() in usize
      arithmetic with ZERO casts, take's over-read still the
      defined Err), tests/diag/count_vec_i32_test.rho +
      count_utf8_step_i32_test.rho (the negative i32 argument is
      now a compile refusal — "no overload … matches", the dead
      branch's type-law proof); TEN test files adapted cursor-
      native (q_pair_payload's take2 keeps its i32 param and
      widens the guard; walker_word_zero casts at the i32 return;
      the `has`/find cursors go usize; props' descending i32
      counter KEEPS its width — `i >= 0` guards it — and casts at
      the one len compare; props2's count delta rides an
      annotated usize temp). §20 GREW THE SENTENCE: "a count OF
      things is usize", the inventory table beside it, and the
      NOT-counts rows named (fd handles, offsets, exit codes,
      errno, ssize_t, code points).
      THE DEFECT HARVEST — THIRTEEN malformations of TWO classes
      the in-flight tree carried, all in the SELF compiler's
      libs, all caught by leg 2b's batteries or the probes they
      forced (the worktree adapted the call sites but never
      re-ran them). CLASS A (nine sites), the descending WRAP:
      a len()-derived walk written `let mut i = x.len() - 1;
      while i >= 0 { …x.get(i)…; i = i - 1; }` silently becomes
      an unbounded walk the moment `len()` flips to usize —
      `i >= 0` is ALWAYS true, i underflows to 2³²-1, and the
      access panics (probed: 0usize - 1 renders 4294967295; the
      wrap is defined, the panic is the trap). The eight: lex's
      big_as_u64 + big_cmp (EVERY float literal panicked at
      scan — f64_of_decimal never returned), lower_state's
      lookup_bind + rebind (a miss walked past zero), fmt's two
      bignum renders + the chunk join (self-fmt's integer
      printer), run.rho do_call's IMPORT-LANES fill — the
      loudest: EVERY self_run row died "index out of bounds"
      (the lanes slice, not a Vec .get), while the self-built
      module ran CLEAN under wasmtime — the codegen was right,
      the runner was the defect — and check/clone's capture_scan
      SECOND loop (the carried index, not a len()-1 init: the
      first loop was already lawful, the tail loop still read
      `while i >= 0` — the sweep lesson: carried indexes need
      the eye, not just len()-1 inits). CLASS B (four sites), the
      DOUBLE DECREMENT: the migration inserted the lawful head
      decrement but left the original tail one, so the walk
      SKIPS every other slot — check/clone's capture_scan (a
      mut value binding on an odd slot slipped the capture
      refusal), ir/lower's scope-release walk (an unreleased
      managed bind on odd slots — a silent RC leak), loop_target
      (a labeled break's target one slot off from the top fell
      invisible), and lower's cs_pop_scope — the capture scan's
      own decl-blanking walk (a popped scope kept every OTHER
      name live, the scan misread shadows, the capture table
      mislaid its slots: EVERY self-compiled closure with a
      nested scope trapped OOB under wasmtime itself — the
      codegen proof, not the runner). ALL re-authored to the one
      lawful form `let mut i: usize = x.len(); while i > 0 {
      i = i - 1; …x.get(i)… }` — the decrement LEADS, and a
      loop body carries exactly one. THE LAW, for every future
      migration: a usize walk may never compare `>= 0` — that
      shape is a bug report about its own width — and a sweep
      for both classes (len()-1-init + `>= 0`; two decrements
      of one variable inside one loop body) now rides the
      landing's review, mechanical and cheap. (The descen-
      ding i32 counters KEEP their width — the sign is their
      sentinel, `i >= 0` on a SIGNED i is the legal form.) ALSO SWEPT: the batteries' own cursors
      (battery_native/front/stmt/wasm/ir/selfrun, kernel_battery
      — the worktree never finished them; ten sites cursor-
      native), backends/wasm/run.rho's interpreter indexes
      (GlobalSet, do_call's target/idx seats, the entry-frame
      locals, the return path's keep row, str_from_bytes's i32
      count anchor), Diags.len -> usize (§20's sentence reaches
      the compiler's own facade), and fmt's canonical form re-
      applied where the hand edits had drifted (battery_front,
      run.rho — the fmt law is the tree's, not the editor's).]
      THE PARITY LEGS' OWN HALF of the tail: the four tools that
      GENERATE rho drivers (tok/ast/typarity, fuzzleg) carried
      the old `let mut i = 0` idiom — the drivers refused to
      compile against the new std — and the self legs' whole-
      fixture sweeps now ride the H2.1 fuel law (RHO_FUEL=2^36,
      diffself/ring's own precedent): the count migration grew
      the interpreted sweep past boot's default 2^32 budget,
      first tripped by tokparity's 176-fixture dump.
      Gate: selftest 2139/2139, suites 325/325, self batteries
      271/271, 200 validated binaries, tokparity 176/176
      + astparity 181/181 + typarity 137/137 byte-identical,
      fuzzleg 407/407, the 22-leg gate GREEN.]
- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign — the object
      format does not exist yet; ELF64 covers linux only), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg
      (registered as **N1.0 slice 9**, whose 9c carries this row's
      wording; the cross-module Call it needs is not registered yet).
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step. `std.regex`/`std.net`/`std.term` wait
      for this wave and are then the 0.4.0 register's last row.

## Phase W — the production line (0.2.1; docs/production-plan.md is the law; after Phase H exit — status merged into this file 2026-10-06)

The plan's own §2.1 table is the scope; this section is its TODO
mirror. Every item below lands on **both compilers** unless the
plan's §0.4 says otherwise (A4 optimizations may go self-side
first). The additive law (plan §0) governs everything.

### W.0 — hygiene and docs rows (plan §1.3, §12)

- [x] **W.FMT-BASE** `spec/formatting.md` §4.1's integer law —
      **DECIDED 2026-10-10: the BASE and the `_` separators RIDE,
      only the prefix case and the hex-digit case are canonicalized**
      (so `0Xdead_beef` prints `0xDEAD_BEEF`, `1_000_000` prints
      `1_000_000`, `0xFFu8` prints `0xFFu8`). §4's header is
      rewritten to the principle the decision follows from — *fmt
      canonicalizes a literal only where its spelling carries
      nothing* — which is why floats and strings still collapse to one
      spelling and integers no longer do.
      The earlier reading ("decimal digits, always") is REFUTED by the
      section's own argument: round-trip-to-runtime carries for FLOATS
      (many spellings, one value, 17 digits is safest) and does not
      reach a base or a grouping, which are things the author said.
      `flags & 0x0F` must not become `flags & 15` in review, and the
      corpus has that case today (`tests/lang/v128_test.rho`,
      `tests/std/rand_os_test.rho`).
      **IMPLEMENTATION CONSEQUENCE for the in-flight 11c: `LitNode`
      must carry the literal's BASE (three values), not just `ival`
      and `isuff`** — the printer cannot recover the base from the
      value, and the token dump must print it, so both parity legs see
      it. That is a live requirement while boot's `LitNode` is being
      touched for the suffix, not a follow-up. No suite row pinned
      hex→decimal, so nothing has to be un-pinned; the corpus
      migration is the fmt fixpoint over the tree.
      [LANDED 2026-10-10, both compilers, byte-identical output
      verified live over the eight-shape probe. IMPLEMENTATION
      ROUTE, one deviation from the consequence note above, for a
      reason the note missed: the printer reprints the literal's
      OWN SOURCE SLICE via the node's span — which 11c had already
      widened to cover digits + separators + suffix — instead of
      adding a base enum to LitNode. A base field alone could not
      carry the `_` groupings (the second riding dimension this
      very row names), so it would have needed a digits-text field
      too — i.e. a copy of the slice; the slice IS the data. The
      token dump keeps printing value + suffix (no base column):
      the dump's law is values-not-spellings (the self lexer's own
      header note), and the base is pinned where it is observable —
      fmt — on both sides. The route also closed a standing parity
      gap in passing: boot's lexer refused 0X/0B (self's always
      took the pair); both accept now, since fmt canonicalizes the
      prefix case it is safe to accept both spellings. PINS:
      boot fmttest's literal_base_law (eight spellings + the six
      negatives + the fixpoint), boot lextest's 0X/0B row (values,
      suffixes, the grouped 0B1_0i16), battery_front's 0X/0B scan
      row (the self twin, spans covering the suffix), battery_
      selfrun's §4.1 golden row (boot's byte output as the golden,
      negatives + fixpoint), and int_suffix_test's hex/bin rows
      flipped back to the literal spellings (0xFFu64 / 0b101u8 —
      fmt-stable now that the base rides). CORPUS MIGRATION:
      exactly two literals tree-wide (pexpr.rho's 0xffffffff ×2 →
      0xFFFFFFFF — hand-migrated; an in-place fmt would have also
      reflowed that file's pre-existing string-concat wrapping,
      and the tree keeps its formatting freedom: 25 files sit off
      the byte fixpoint on wrapping alone, untouched, as they were
      before this law).]

- [x] **W.R1** Fix B1–B4 with their pins. [landed cf75fa1: B1
      run_paths' insertion-sort off-by-one + the new
      order-asserting fixture; B2 the strict `// exit:` pin law on
      both runners (strtol clamped, i32 wrapped — now identical
      refusals); B3 eprintf coverage + the freeze-audit post-tag
      section; B4 README 0.2.0 + audit counts. Also the §9 leg-2
      edit: suite counts discovered, not hardcoded]
- [x] **spec rows that rode the language waves** — syntax.md §5
      `for` + §7 arm_stmt + §2 block comments (W.R6/R7/R8);
      syntax.md §4.3 two-segment extern + target-neutral law
      (W.R10); type-system.md §12 `?` same-channel + ok_or law
      (W.R9); freeze-audit rows per landing (ok_or, eprintf,
      formatting.md); spec/formatting.md itself (8d61cd7).
- [x] **W.SPEC** The remaining plan-§12 law text: spec.md §10 the
      0.2.x additive clause (three promises + landing rule);
      spec.md §8 the environmental-nondeterminism law (the
      `--set`/`seed_from_os` entrances); spec.md §9 the kernel-
      growth arguments for ok_or, the intrinsics split, the
      clock/random anchors; spec.md §7 exported-symbols-never-
      minified. Each lands with the wave that needs it, not before.
      [landed 2026-10-07, session 12: all four sections written
      AFTER the W.R12/R13 anchor tails closed, so the law text
      describes the shipped surface — §7's never-minified exports
      + the ABI artifact list; §8's system-toolchain clause + the
      new §8.x (the two entrances, the fake-clock idiom, the
      interpreted-shim contract); §9's argued 0.2.1 growth
      (ok_or = no growth, the raw-memory four, the two anchors);
      §10's additive-era clause (the three promises + the landing
      rule). Two §11 map rows added (fold width + §8.x), no empty
      rows — conformance.py green]

### W.1 — the 0.2.1 release scope (plan §2.1)

- [x] **W.R2** `fmt` short-block single-line law — landed 4756244
      (with defect 85, the tree re-fmt'd), **then withdrawn by
      R14** (8d61cd7): the 60-column fold is superseded, not
      extended. Recorded for history; the live law is R14.
- [x] **W.R6** `for i in a..b` / `for x in slice`, labels, both
      compilers; checker desugars to the handwritten index loop;
      leg 2f (for vs while byte-identical) proven. [landed 47b51b7]
- [x] **W.R7** Statements in match arms (`=> return e,` — the
      comma is the terminator, no `;`), both compilers, all fmt
      shapes. [landed 5770026]
- [x] **W.R8** Nested block comments wired to the comment side
      table, both lexers. [landed 5770026]
- [x] **W.R9** `Option.ok_or`/`ok_or_else` (E = string first cut —
      method-level type parameters do not exist; generic-E rides
      the 0.2.3 method-gparams wave, flagged in freeze-audit).
      [landed 5770026]
- [x] **W.T1** Static-dispatch law pinned on both sides (no
      non-kernel fn holds a `call_indirect`). [landed 84ebf23]
- [x] **W.R12** `std.time` — clock anchor + fake_clock_nanos pin +
      pure-integer Hinnant calendar + RFC3339 UTC format/parse;
      M11 byte-identical across compilers. [landed 1b76e42]
- [x] **W.R13** `std.rand` — SplitMix64 pinned byte for byte,
      explicit seed, no ambient entropy (seed_from_os rides the
      R10 anchor); M11. [landed 1b76e42]
- [x] **W.R10** Host FFI. Two-segment `extern` as a real wasm
      import (boot 5793677, self ad76640 — extern key through the
      IR, base-relative kernel indices on both sides); `--export`
      (repeatable, boot CLI; wasmtime --invoke verified);
      `--no-entry` + `--initial-memory` (00fc594, wasm-objdump-
      verified); deterministic interpreter host shims
      (clock_time_get ts=1, random_get 0xA5); extern_ffi_test
      green under both runners; syntax.md §4.3 grammar row.
      TAIL CLOSED 2026-10-06: `--import-memory` + `--import-module`
      on boot (the memory rides the import section under the named
      module, default "env"; wasm-objdump-verified initial=2 under
      myhost.memory, memory section absent, wasm-validate green;
      the pairing without --import-memory refuses at parse time;
      `rho run`'s interpreter stands in as the host — memory
      instantiates, data applies) and the WRITER surface on the
      self side (std.wasm Module.import_mem_mod: the import entry,
      the skipped memory section, the loader playing host, the
      "two memories" refusal; backends wasm model/writer/wat/load
      mirror; battery row "the imported memory rides the import
      section" asserts the same invariants as boot's wasmtest row);
      self-CLI `--export` rides EXPORT:name request lines +
      build_full_exports (the decl-walk name match; wasmtime
      --invoke add 3 4 → 7 on the SELF-built artifact).
- [x] **W.R11** (landed 2026-10-06, both compilers): contextual
      `unsafe { … }` (statement position; the word stays a legal
      identifier), `ptr[T]` (born only from intrinsics — the
      "constructible only inside unsafe" law holds by
      construction; never comparable/printable; slots retire the
      slotwise Eq/Hash defaults), the closed intrinsic table
      (core: alloc/free/realloc/memcpy/memmove/memset/size_of/
      align_of/load/store/ptr_add/reinterpret; wasm: memory_size/
      memory_grow). table_size DEFERRED with a named refusal (the
      0xFC-prefixed opcode the writers lack; the table is
      kernel-internal — THIS is the remaining tail). Kernel grew
      k.memcpy/k.memmove/k.memset/k.realloc (§9 audit row; the
      boot audit list +4, both canaries re-pinned). The parse
      shape note: `intrinsics.core.alloc(x)` arrives as
      METHOD(alloc, recv = FIELD(core, PATH[intrinsics])) on both
      parsers — the interception normalizes. The self side rides
      Node.intr (checker sets, lower reads) + IrOp.MemSize/
      MemGrow; the lowering re-check must see the gate open
      (in_unsafe threads through Lower.ck). size_of over struct
      instances folds 8 on the self side first cut (the layouts
      registry read rides a later pass); scalars/ptr/pairs exact.
      type-system §19 (the table's law) + spec.md §2 (the window
      law) + §9 (the kernel growth row) landed with the surface.
      Pins: tests/lang/unsafe_test through BOTH runners (arena/
      memops/realloc/sizes/grow, wasmtime-verified), four diag
      fixtures (window, table, arity, ptr-eq) through both.
- [x] **W.R14** `fmt` layout law: braces always break, no width
      budget, no exceptions (spec/formatting.md §3). Both printers
      in one wave; the tree mass re-fmt'd (296 tracked files, 147
      re-flowed, every file at the fixpoint); fmttest's W.R2 fold
      row became braces_always_break; the battery's canonical-shape
      and if-expression rows re-pinned; the expression-position
      if/match/block gained the enclosing statement's depth (the
      sdepth field) so a breaking if-expression indents where it
      sits. LANDING EXPOSED A LATENT FIXPOINT BREAK THAT PREDATES
      R14: a comment stamped on the last line of a multi-line
      source statement trailed the joined one-line output, then
      moved on the re-parse — battery_native.rho had never been
      fmt-clean since it landed (outside gate leg 4's file set).
      The statement/tail/arm trailing drains are GONE on both
      printers: such a comment now leads the next statement,
      stable and consistent with the pinned comment law (a
      statement's comment leads; a field's may trail — the field
      and decl paths keep their drains). Canary byte-stable both
      sides (printer changes do not touch codegen). Conformance
      row FM-§3 + the // spec: formatting §3 anchor on
      tests/lang/match_test.
- [x] **W.R15** `fmt` closure path — §3.1 made exception-free.
      [landed 2026-10-06, both printers in one wave] The inline
      branch is DELETED: `block_inline_ok` / `ctrl_inline_ok` /
      `f_block_inline` lost their last caller on both `boot/src/
      fmt.c` and `libs/compiler/fmt/lib.rho` (net −53 lines of
      printer), and the closure body now prints through the R14
      block discipline — `sdepth`-carried, statements at the
      carrying statement's depth + 1, closing `}` at its depth,
      f_on_line comment drain on the header. ORDER followed as
      written: the goldens were hand-written FIRST and watched red
      on BOTH printers before any printer change (boot fmttest
      `closure_bodies_break (W.R15)` — 3 red rows incl. the
      depth-2 mis-indent proof; the self battery's canonical-shape
      + statement-shape rows — 2 red), then boot, then the mirror,
      then the tree re-fmt. THREE output-derived goldens were
      re-pinned from the law (battery_selfrun want / want3 / the
      verb-fixpoint row's canonical text — the TODO's own warning
      about stdout-captured goldens, one more than expected) plus
      the negative assertions: no one-line closure body, no `let`
      inline, no column-0 closing. Tree: 7 tracked files re-flowed
      (31 closure literals), both canaries byte-stable — the
      re-fmt'd canary SOURCE still builds to the pinned seed.wasm
      bytes (codegen is layout-independent, verified by building
      the fmt'd source and cmp'ing). Doc rows: formatting.md §3
      status + §3.1 closure sentence + §3.3 sentence dropped +
      §3.5 paragraph reduced to literals + §7.1 closed with the
      landing record; freeze-audit formatting.md §3 row; plan §6.1
      text; the `// spec: formatting §3` anchor on
      tests/lang/closure_lanes_test.rho (conformance map clean).
      Full verification: selftest 1917/0, suites 174/174, battery
      194/194, superdiff green, tok/ast/typarity green, gate legs
      2e + 4 green, whole-tree fixpoint sweep green.]
- [x] **W.D7** (landed 2026-10-06, D7a + D7b; the `never`
      keyword deferred to 0.2.3 with the A1 analysis recorded
      below). **D7a — the advisory channel**: boot gains
      diag_warn (rendered `<file>:<line>:<col>: warning: <msg>`,
      never counted, never an exit code; diag_set_warnings +
      `--no-warn` mutes); the self checker gains ck.warns +
      advise() (the bail twin that never refuses), BuildOut
      carries the lines, the request protocol's FLAGS:q mutes
      and the selfcli build verb prints
      `<path>: warning: <msg>` to stderr. Spec.md §2 gains the
      advisory law (the §10 diagnostic exemption covers them).
      **D7b — the two lints** (defined where the plan's
      parenthetical met the floor: both shapes COMPILE today, so
      both are advisories): string `'+='` (each append allocates
      — quadratic growth; the buffer accumulator advice) and a
      `let` binding named like a prelude variant
      (None/Some/Ok/Err — the bare name reads as a constructor
      to pattern readers; the payload-less match arm reading is
      already a hard error and cannot be a lint). Pins: boot
      diagtest warn_not_an_error + checktest
      advisories_warn_not_refuse; tests/lang/lints_test runs
      through BOTH runners with unchanged stdout/exit (the
      floor's proof that advisories refuse nothing).
      **`never` — deferred, not dropped**: the 0.1.0 divergence
      set is closed and panic-only (type-system §17); the only
      power a `never` keyword adds is the annotated diverging
      helper (`fn die() -> never` whose call unifies with
      anything) — a type-system unification change, and `-> never`
      parses today as a user type named `never`, so the A1
      additive law cannot guarantee it breaks nothing. It rides
      0.2.3's traits wave, which touches §17 anyway.
- [x] **W.R3** Escape analysis / frame-slot allocation (A4, M9:
      0 heap allocations for a non-escaping aggregate). Self-side
      first, floor as judge, then synchronize boot (plan §10).
      CUT 1 LANDED 2026-10-06 (self-side): the `escape` IR pass
      (pipeline position: after concat) scalar-replaces same-block
      never-escaping scalar aggregates. A candidate is the dst of
      a k.alloc of at most 64 bytes whose EVERY use sits in its
      defining block and is one of Load(base), Store(base, clean
      value), Release, or Retain (the scope's +1 alias copies,
      resolved to a fixpoint — they are the same block of memory).
      The rewrite drops the alloc, its stores, its loads, and
      every retain/release of the aggregate; each load is
      substituted by the value its lane's most recent store
      parked (or the zero a zero-fresh block would have read).
      Everything else is sound by rejection: a use in another
      block (terminators included), a call/CallFn argument, a
      load whose dst feeds a CallFn arg (the emission types those
      lanes off the register — defect 82's law), managed fields
      (a store at offset 8 is the walker stamp), an F32 zero-
      fresh load (no honest immediate shape), a store INTO
      another block, aggregates over 64 bytes. Pin: the battery
      row on driver.dump_ir(path, "escape") — the probe's dump
      carries `bin add 1, 2` and no k.alloc (the bin-add row is
      the vacuous-pass guard: a loaderror dump matches neither);
      the escaping twin keeps `call @k.alloc(24)`. 12 edge probes
      verified under wasm-validate + wasmtime: loop-carried,
      returned, closure-captured, stored-into-aggregate, 68-byte,
      managed-field, CallFn-arg-fed, and if-block uses all keep
      their blocks and behavior; the alias (let q = p) and
      mutation-then-read shapes eliminate and behave (exit 3/82).
      PIN LESSON: the WAT renders kernel CALL SITES by index
      (`call 7`) — names appear only on fn definitions, so a
      WAT-substring pin on "k.alloc" matches the installed
      kernel fn, never the call; the IR dump is the judge (the
      first-draft WAT pin failed exactly there). CUT 2 LANDED
      2026-10-06 (self-side, cross-block store-to-load
      forwarding): a load in ANOTHER block substitutes when
      every store that may be its last parked the SAME value —
      the IR is SSA, so a store in a load's singleton may-set
      ran on every path to the load and its value reg is
      defined there. A forward may-set dataflow over the CFG
      (sparse state: only stored lanes carry entries; a strong
      update at each store; an unset predecessor contributes
      the -1 zero-fresh sentinel; sets grow monotonically so
      the sweeps terminate) answers every load site; the
      decision substitutes a singleton's parked Val (or 0 for
      the all-zero answer) and rejects the candidate on any
      mixed set (a loop-carried store, a branch phi, a
      zero-read mixed with stores). Loads/stores/releases may
      now sit in ANY block, and the alias fixpoint accepts a
      retain in ANY block (the generator borrows per use-block:
      every cross-block read rides a fresh retain alias — the
      whole retain/release bracket family drops together,
      RC-neutral). The rewrite substitutes function-wide
      (UNCONDITIONALLY per block: a consumer of a forwarded
      load may sit in a block that drops nothing), and load
      chains resolve to a fixpoint before the walk. Pins: the
      battery's two cut-2 rows (frees: loop-invariant,
      if-branch, nested-loop shapes drop every k.alloc + a
      self_run value check; keeps: loop-carried store,
      branch-phi stores, the call-argument escape keep their
      blocks + a self_run value check) — probe-verified under
      wasm-validate + wasmtime first (7 probes, exits 5/7/29/4/
      10/9/1). Corpus: suites 174/174, superdiff 172/0/2,
      battery 203/203 + the two rows, selftest 2052/0; the
      self canary BYTE-STABLE (no cross-block shape in it);
      the self-hosted module +9.8KiB (the pass's own code
      outweighs the corpus's eliminations — the analysis is
      compile-time only). PERF LAW LEARNED: the first dense
      draft (cands×128 keys per block per sweep) exhausted the
      interpreter's per-row budget on the eq/hash battery rows
      (4 rows "instruction budget exhausted") — the sparse
      state is not an optimization but a CORRECTNESS-OF-LANDING
      requirement; also `Option[u32] as i32` silently yields
      the enum TAG (Some=1) — every successor resolved to
      block 1 and the dataflow looked dead; `.get(i).get()` is
      the law. BOOT SYNC LANDED 2026-10-06 (W.R3 cut 3, the
      frame-slot emitter): a let of an all-single-slot-scalar
      struct literal (1..8 fields, no generics — a tyvar field
      rejects) whose name is declared EXACTLY ONCE fn-wide
      (params, lets, patterns, closure params, for-binders — no
      rebind, no shadow) and whose every later mention is a
      field read or a field store gets Node.no_alloc; the
      emitter parks each field in its own wasm local (the
      literal's omitted fields read 0 — locals zero-init),
      reads are local.get, stores local.set, and the ref slot
      stays unused (an all-scalar struct is not rc — no retain/
      release traffic anywhere). BOOT IS STRONGER THAN SELF
      HERE BY CONSTRUCTION: wasm locals are fn-scoped and
      MUTABLE, so the loop-carried read-modify-write and the
      branch-phi pair eliminate too (self's SSA pass needs a
      phi and rejects them) — the free set differs by design,
      behavior is identical. CLOSURES: every mention inside a
      closure body rejects (a capture copies the reference; a
      temp has nothing to copy — the field form inside a
      closure is a read of the CAPTURED copy, so the walk
      carries a closure depth and fs_field_of_cand refuses
      inside it); a closure's own lets run their own pass.
      Pins: checktest frame_slot_check_free (4 frees incl. the
      loop-RMW + branch-phi shapes, exits 5/7/4/10; 5 keeps —
      call argument, closure capture, shadowing let,
      string-field, whole-value Eq — alloc call sites stay,
      exits 9/5/7/3/1; the detector counts `call <alloc-idx>'
      inside main's WAT body via --emit-wat, the awk's substr
      offset law: `(func ` is SIX chars). DEBUG LESSONS: the
      struct-lit decl rides Sem.item (ty.app.decl is
      annotation-only — the emitter's own law); pattern nodes
      are a SEPARATE union family (u.pat_var.pats/fpats,
      u.pat_struct.fpats, u.name — walking them as u.elems
      SIGBUSes); APUSH arrays carry their length in a header —
      a parallel manual count must be set to ALEN after each
      push. Corpus: suites 174/174, battery 205/205,
      superdiff 172/0/2, selftest 2079/0; canaries byte-stable
      both sides. W.R3 CLOSED on both compilers (M9: 0 heap
      allocations for a non-escaping aggregate — same-block,
      cross-block, and on boot loop-carried/phi shapes).
- [x] **W.R4** On-demand emission (M4). CUT 1 LANDED 2026-10-06
      (both compilers): the kernel's f64 TEXT family installs only
      when a float flowed — the bn_* bignum six, k.fmt_f64_digits
      (+ its sprint twin), k.print_f64/k.sprint_f64, k.sprint_bits,
      k.sprint_f64_fix, and the k.fnv_f32/f64 hash lanes: 14 fns.
      The pre-passes differ by side honestly: boot records
      float-ness at sem_set (every float-typed VALUE flows through
      it) + a decl-surface scan (const/static/fn-signature/field/
      payload types — the paths a table resolution reaches without
      sem_set); self scans the IR (float lanes on params/locals/
      ret/regs, float-typed Cast/Load/Store, F64v immediates —
      exact over what the kernel serves). Measured: the §14 float-
      free probe drops 6195 -> 3440 wat lines, f64-family 1946 ->
      3 (~0.09%, M4's <2% met). kerneltest row
      f64_family_on_demand pins the count (14) + the absence; boot
      canary re-pinned (the kernel shrank). CUT 2 LANDED 2026-10-06
      (T2, the user-type walker half, boot-only — the mirror was
      already lazy: it registers cmp steps at its == lowering
      sites): the == admission records struct operands in
      cmp_demand (the one path that never marked — Option args,
      enum payload graphs, and hash receivers always did), and the
      step prescan seeds demand-ONLY (struct_has_nonscalar
      deleted; the fixpoint closure for demanded children stays).
      A never-compared, never-hashed struct emits NO k.cmp/k.hash
      walkers — measured on the probe: 2 fns / 105 wat lines /
      217 bytes gone; a scalar-only compared struct may carry an
      unreferenced step (decl-level demand is instance-blind —
      bounded by actual == use, the same shape as the mirror's
      lowering-site registration). Pin: checktest
      cmp_steps_on_demand (absent unused / present compared /
      present hashed, via -g names). Canary re-pinned (emission
      change). R4 CLOSED — M4's surface is on-demand end to end.
- [x] **W.R5** Bounds-check elimination on checker-proven cases
      (A4, M3; unproven ⇒ check stays; dedicated fuzz row).
      CUT 1 LANDED 2026-10-06 (both compilers): the for-desugar's
      OWN generated `seq[i]` access drops its check — the proof is
      by construction (the loop guard i < hi, the snapshot
      hi = len(seq), and rho slices being fixed-length make the
      access safe for the whole loop; the sequence rides an
      immutable temp, so rebinding the name cannot shrink it).
      Node.no_bcheck (boot ast.h + self parse Node) is set only by
      the desugar; the emitters skip exactly that check. Pins: boot
      checktest for_access_check_free (grep the MODULE BYTES —
      the trap message pools into the data segment iff a check
      exists; the WAT renders data as a note) + the self battery
      twin; for_test green under both runners; superdiff green.
      CUT 2 LANDED 2026-10-06 (both compilers, the `while i <
      len(s)` dataflow): a guard of exactly `i < len(s)` — the
      CALL form of len over a single-segment binding — proves
      `s[i]` for the iteration prefix before any write to i or
      rebinding of s; the checker marks Node.no_bcheck and the
      emitters skip exactly that check. The proof's soundness
      shape: the same-type law forces i to usize (non-negative by
      the type), slices/strings are fixed-length values, only a
      let/assign rebinds a local, and writes AFTER an access are
      fine (the guard re-proves before every iteration). A
      shadowing `let` counts as a write; exclusive branches union
      their writes; closure and defer bodies never execute under
      the guard and are not descended into; the signed idiom
      (`i < len(s) as i32`) is deliberately NOT provable (a
      negative i slips that guard) and the METHOD form `s.len()`
      proves nothing (it may be a user len with a signed count)
      — both keep their checks on both compilers. Pins: boot
      checktest while_guard_check_free (drop/keep × write-order,
      if-branch, shadow, signed idiom; red-first honored — 9 red
      rows on the pre-change binary) + while_guard_fuzz (the
      dedicated fuzz row: 120 random guard-loop programs built as
      semantic twins — `len(s)` vs `len(s) + 0`, the +0 defeating
      the syntactic matcher so its build keeps every check —
      stdout+exit must match; an unsound elimination diverges);
      the self battery's cut-2 row (5 probes through the self
      compiler's own build_full). Canary byte-stable (the canary
      has no guarded manual access). CUT 3 LANDED 2026-10-06
      (both compilers, the signed idiom): a guard of exactly
      `i < len(s) as <signed int>` proves `s[i]` for the
      iteration prefix when the sign of i is an inductive
      property of the binding — the anchor is the nearest
      preceding `let i = <non-negative literal>` in the same
      block, writes between anchor and while may only reset to
      non-negative literals, and the body writes i at most once
      per iteration as exactly `i = i + 1` / `i += 1`, never
      from inside a nested loop or a defer. THE WRAP LAW is why
      the discipline is this tight: integers are two's
      complement and WRAP, so `i = i + C` preserves i >= 0 only
      when it cannot wrap — the guard pins i <= MAX-1 before
      each iteration, so one +1 is wrap-free (a +C with C > 1,
      or an unbounded-multiplicity write, could wrap negative
      and slip the next guard). The range side is modular:
      len(s) as <W-bit signed> >= 0 implies i < (len mod 2^W)
      <= len, so the proof holds for every signed width. The
      proof runs as a block-level pass at the end of the
      block's check (boot ck_block; self check_block_scope +
      block_ty — the only two funnels) because the anchor and
      the write region belong to the enclosing block; writes
      are tracked BY NAME (closures capture by value — never
      descended into; name confusion only refuses, never
      forges). Cut 2's p5 pin and the battery twin FLIPPED free
      with this cut (their "signed keeps its check" rows were
      pinning cut 2's own limitation). Pins: checktest
      while_signed_check_free (3 free rows incl. the pre-loop
      const reset and the if-branch access; 7 keep rows:
      negative init, +2 step, nested-loop write, deferred
      write, body shadow, accumulating pre-loop write,
      write-first order) + while_signed_guard_fuzz (120 signed
      twins: `len(s) as i32` vs `len(s) as i32 + 0` — the +0
      makes the rhs a binop so the matcher refuses; stdout+exit
      must match); the self battery's cut-3 row (10 probes
      through build_full + a self_run behavior check). Corpus
      impact: the 98 signed sites across tests/std/libs all
      drop their checks; suites 174/174, superdiff 172/0/2,
      battery 197/197, selftest 1957/0. CUT 4 LANDED 2026-10-06
      (both compilers, the snapshot form): `let n = len(s); ...
      while i < n { s[i] }` proves exactly what the call form
      proves when (a) the snapshot is an IMMUTABLE let whose
      init is the builtin len call form over a single-segment
      binding (the shape IS the usize proof — no sign induction
      rides this form; the same-type law forces i to usize),
      (b) nothing between the snapshot and the while rebinds
      the measured binding or shadows the snapshot name (a
      region scan — content writes `s[i] = x` and field writes
      never rebind a local; defers conservatively included;
      closures never descended into), and (c) inside the body
      the cut-2 order rule holds with the snapshot name added
      to the poison set (a shadow of n stops the name from
      naming the snapshot). The resolution runs in the same
      block-level pass as cut 3 (the nearest preceding let of n
      in the block). Pins: checktest while_snapshot_check_free
      (2 free rows incl. intervening harmless lets; 6 keep
      rows: mut snapshot, len+0 init, base shadow between, base
      reassign, body shadow of n, write-first order) +
      while_snapshot_guard_fuzz (120 snapshot twins: `let n =
      len(s)` vs `let n = len(s) + 0` — the binop init defeats
      the matcher); the self battery's cut-4 row (8 probes + a
      self_run behavior check). Corpus impact: the 33 snapshot
      sites drop their checks. Selftest 1975/0. CUT 5 LANDED
      2026-10-06 (both compilers, the if-guard form): `if i <
      len(t) [as <signed>]` proves t[i] in the condition's
      REMAINING conjuncts and the then-branch. The usize call
      form needs no induction (the same-type law makes the type
      the sign proof) and proves at every block's own top-level
      ifs; the signed cast form rides a validated sign induction
      of an enclosing while on the same name — and the sign
      source GENERALIZED: entering ANY strict `<` body pins a
      signed lhs <= MAX-1 whatever the rhs evaluates to (a
      signed strict less-than always does), so the method form
      `while i < v.len()` validates the same anchor/region/body
      discipline (the corpus shape: `let mut i = 0; while i <
      v.len() { if i < len(ps) as i32 { ps[i] } i = i + 1; }`).
      An && chain admits the len guard as its FIRST conjunct
      (short-circuit proves the rest); else branches prove
      nothing (else-if chains test their own guards); the
      then-branch marking rides the shared order-rule walk with
      defect 86's pattern-poison law. The mirror reads the
      comparison's domain off the anchor let (ty_ann, else the
      literal's i32 default) — the same-type law pins the
      guard's operands together and the region scan refuses
      every shadow between. Pins: checktest if_guard_check_free
      (4 free rows: corpus shape, conjunct, usize direct,
      else-if chain; 8 keep rows: no anchor, region write, +2
      step, write-first in the branch, base rebind, second
      conjunct, nested-loop write, else-branch access) +
      if_guard_fuzz (120 twins: `if i < len(p) as i32` vs `... +
      0`, p often SHORTER than s so the guard genuinely guards);
      the self battery's two cut-5 rows (the frees + run check;
      the keep family — split after the one-row budget trap: 14
      in-process builds exhausted a single block's interpreter
      budget). Corpus impact: the 7 if-guard sites (tyutil ×3,
      check/lib ×3, ir/lower ×1) drop their checks; the
      self-hosted module shrank 70 bytes. Selftest 2015/0,
      battery 201/201. CUT 6 LANDED 2026-10-06 (both compilers,
      M3's closer — the const-width window): a binding whose
      slice/string value has a CHECKER-KNOWN length —
      make(T, N-literal, fill), a slice literal, a string
      literal (cooked length; self reads len(sval), boot slen)
      — proves every CONSTANT-index access x[C] with C < N for
      as long as the name points at that value. Slices/strings
      are fixed-length values (content writes never resize),
      only a let/assign/pattern-bind rebinds a name (defect
      86's law), and the index literal is non-negative by
      construction (`-` is unary). One forward sweep per block
      (ck_block / check_block_scope + block_ty) registers the
      block's own top-level lets in declaration order and marks
      accesses until each name is rebound; a rebind of an
      already-tracked name only poisons (the by-name walk
      cannot tell generations apart — a same-scope rebind is
      illegal rho anyway, a nested-block shadow keeps its
      checks); closures are never descended into; STORES share
      the load path's law (emit_index_store_target /
      low_index_store skip exactly the proved check); the arm
      pattern poisons via the defect-86 binder walk (a pattern
      binding the tracked name with a SHORTER value keeps the
      check and genuinely traps). Pins: checktest
      const_width_check_free (7 free rows: make load,
      slice-literal, string-literal byte access, store,
      intervening harmless lets, nested if/while, content
      write; 7 keep rows: index==width, assign rebind,
      nested-block shadow, variable index, dynamic count, param
      access, pattern-bind of the tracked name) +
      const_width_fuzz (120 twin rounds: make([]i32, W, F) vs
      make([]i32, W+0, F) — the binop count defeats the matcher,
      indices sometimes OOB so an unsound window diverges); the
      self battery's two cut-6 rows (frees + a run check;
      keeps + the pattern-shadow trap through self_run:
      proc_exit 101, message on stderr — the panic helper
      COMPLETES a run, never a wasm trap). Corpus impact: the
      canary's three buf[C] sites drop their checks (seed.wasm
      17953→17876B, refreshed per the 2f law); the self-hosted
      module grew ~8.2KiB (the sweep's own code outweighs the
      corpus's eliminated checks). Selftest 2052/0, suites
      174/174, superdiff 172/0/2, battery 68/68 in
      battery_selfrun. M3 COMPLETE — W.R5 CLOSES: cuts 1–6
      (for-desugar, while len-guard, signed idiom, snapshot,
      if-guard, const-width window) all landed on both
      compilers with dedicated fuzz rows; the unproven-access
      law held throughout (every keep row still checks).

### W.2 — registered, later releases (not 0.2.1; mirrors plan §2.2–§2.5)

- [x] **W.R16** THE INDEX/`LEN` UNIFICATION TO `usize` — the first
      item of the 0.2.x line (recorded 2026-10-07, plan §2.2, D35:
      the one gap whose cost grows with every wave that touches an
      index). The tree is already ~80% there, so this is three
      A2-safe steps plus one breaking step that does NOT belong here:
      (1) THE LAW — `spec/type-system.md` gains a section: `len`
      returns `usize`, an index / slice bound / `make` count is
      `usize`, integer widths never mix implicitly (§1 and §3 already
      imply it; today type-system.md says neither — it has zero
      `usize` and zero `index`). (2) SPEND THE CASTS — the ~1007
      `as i32` (71 files, almost all `len(x) as i32`) go away and
      counters become `usize`; behavior-neutral (`len` is already
      `usize`, the cast only re-widened), bytes move, both canaries
      re-pin. (3) ALIGN THE COMPILERS — boot's `ty_is_int` accepts
      every integer width, self accepts `i32|usize` (a real parity
      gap: `xs[i64var]` compiles on boot, is refused by self — no
      portmap skip covers it), and slice bounds carry NO check on
      either (`xs[true..false]` compiles). Boot is not wired to the
      driver here and self is not run in the same tree as an active
      gate (the one-tree-one-writer law), so the gap is read from
      source, not probed. (4) TIGHTENING — index demands `usize`
      exactly, slice bounds included — IS FORBIDDEN inside 0.2.x: it
      adds a refusal, which §0.2 bans (A1 admits new token sequences,
      A2 admits new compiling programs, neither admits "this used to
      compile"). It is the single breaking window of the 0.3.0 native
      wave, where `xs[i64var]` is an out-of-bounds read. Until then
      every non-`usize` index keeps its runtime check (bounds-check
      elision only covers the proven forms), so no step here is a
      soundness hole — step 4 buys compile-time diagnostics.
      [steps 1+3 landed 2026-10-07, session 14: §20 is the law
      section (the usize currency, the every-width transitional
      ride, the i64-checks-in-its-own-lane rule, the two
      historical acceptances with their 0.3.0 removal clause) +
      the §11 map row T20. Step 3 probed BEFORE writing (the
      register's read-from-source account understated it): the
      gap was worse than a diagnostic divergence — DEFECT 93,
      boot's checker accepted i64/u64 indices (and float string
      indices / float slice bounds) that the EMITTER fed into an
      i32 local: the build succeeded and produced an INVALID
      module (local.set type mismatch), `rho run` exited 20 with
      nothing; self emitted the same invalid module for the
      unchecked float bounds. Fix, both compilers: the index
      site materializes onto the i32 lane WITH the check in the
      value's own domain — the i64 lane checks idx >= zext(len)
      in i64 FIRST, then wraps (2^32+k traps, never silently
      reads xs[k]); floats saturate (trunc_sat, defect 57's
      law); narrow lanes pass their bits. Slice bounds: either
      bound on the i64 lane takes the whole window into the i64
      domain (both bounds zext'd, the two unsigned guards in
      i64, then wrap for slice_copy) — the all-i32 fast path is
      BYTE-IDENTICAL (allocation order preserved: idx, then
      len), both canaries stable, no re-pin needed. Self's
      checker widens to every integer width on a slice receiver
      (`index needs usize, got '<t>'` — the aligned text; was
      "an index needs i32"), keeps boot's string-receiver
      acceptance (any lane; the 0.3.0 tightening removes it on
      both), and the site wants are now usize on BOTH (self's
      was i32 — `xs[3000000000]` and `make([]u8, 3000000000)`
      compiled on boot and refused on self; make's count want
      aligned the same way, the i32|usize acceptance itself was
      already the 2026-10-05 law). Pins: lang/index_lanes (the
      width matrix + i64 store + float bounds + the string
      float, goldens hand-verified under wasmtime BOTH sides),
      lang/index_lanes_trap (THE 2^32+1 trap), lang/
      index_usize_lit (the usize-literal want), lang/slice_lanes
      + slice_lanes_trap (i64/u64 windows + the huge-hi trap),
      diag/index_bool (the aligned refusal). Verified:
      selftest 2096/0, suites 188/188, superdiff 184/0/4, both
      canaries byte-stable, conformance no-empty-rows. FOUND,
      NOT FIXED HERE (defect 94, OPEN): the negated literal
      under an UNSIGNED want — boot wraps-accepts (`xs[-1]`
      compiles, traps 101; `let x: u8 = -1` gives 255) while
      self refuses ("does not fit 'usize'") — ck_int_fits's
      unsigned arm ignores the negated flag; a literal-law
      divergence that predates and exceeds the index site (the
      comptime_width fuzz never generates it). Step 2 (spend
      the casts) remains OPEN.]
      [defect 94 CLOSED 2026-10-10, in two halves. THE LET HALF
      closed first, unmarked: params/neg_unsigned_test pins the
      wrap-accept on BOTH compilers (255/65534/4294967293/
      18446744073709551615, the fold and the runtime let reading
      the same lane value) — the divergence the defect filed no
      longer exists; the wrap IS the law there (the annotated let
      is the unary-minus OPERATOR over an adapted literal, §4's
      wrap, and syntax §2.2 law 3 names it). THE SITE HALF closed
      by the session-31 slice: the index and slice-bound
      positions REFUSE the negated bare literal — "a negated
      literal cannot be 'usize'" at ND_INDEX/ND_SLICE's head,
      both compilers, byte-agreed (the shapes had converged on
      wrap-accept + runtime OOB, worse than either filed side:
      xs[-1] read/wrote at 4294967295, xs[0..-1] sliced to a
      wrapped-hi trap). Pins: diag/index_neg_unsigned +
      string_index_neg_unsigned + array_index_neg_unsigned +
      slice_bound_neg_unsigned (the array lane's message moved
      off the comptime text to law 3's), checktest's six white-
      box rows (incl. the suffixed -1i32 keeping law 1's lane),
      battery_selfrun's law-3 row (five lanes + the suffixed
      twin through build_full). Spec: syntax §2.2 law 3's site
      list corrected (a range's bound, an index, a slice bound;
      make's count keeps §20's i32 lane and never refuses),
      type-system §20 names the refusal.]
      [step 2 landed 2026-10-07, session 14 (same day): the
      honest inventory first — 303 true len-casts in the tree
      (the register's ~1007 was ALL as-i32 including 1062 real
      truncations that STAY); 172 spent across tests/std/
      libs/compiler-minus-native (41+29+102), 111 kept as
      documented boundary domains + ~20 in native/ for the
      native session. THE DOMAIN LAW the landing taught: a
      len-cast is spendable ONLY when every consumer of the
      value goes usize with it — forward-walk counters (the
      `let mut i = 0; while i < len(` idiom) annotate clean,
      but (a) BACKWARD-SCAN SENTINELS are i32-correct and the
      strip alone BREAKS them: modsys dir_of's `i = n - 1;
      while i >= 0` under usize is `0 >= 0` always-true and
      wraps to a huge index — every self-compile panicked
      until read back (restored, with stem_of's twin); (b) the
      additive law pins the STD/PRELUDE APIs at i32 — utf8.
      step's `at`, Vec's `n` field + `get(i32)`/`set(i32)`,
      Map's `count`, json Parser's `at`, Rd's `pos`, and the
      kernel calls (str_from_bytes, io_write) — so their
      feeding casts STAY until the 0.3.0 window; (c) fmt/
      fmtd's digit engine is i32-dense (take/drop params,
      9-pad arithmetic) — kept wholesale; (d) lex's cursor/
      span plumbing rides the i32 at-domain (punct_kind,
      scan_escape, NumEat) except the self-contained float
      digit walk. Internals that DID go usize: runner's
      take/drop/sorted_names/str_contains/scan_test_blocks/
      pin_i32/find_ch + the -1 sentinels restructured to
      seen-flags, lower's sub_str + the fmt-string walk,
      selfcli's request parse + drop_ext, driver's arg walk +
      dump escapes + fmt_file_out (Result[usize]), comptime's
      --set walks, irgen's push_b/ext_import_of, modsys's
      forward walks, pexpr's line_starts walk, Map.rehash +
      the keys/each loops, time's parse_rfc3339 cursor,
      wasm's put_name/hex walks. TOOLING LAW (twice bitten):
      the strip pass had NO string-literal awareness — 37
      casts inside battery/fixture EMBEDDED SOURCES were
      stripped (the embedded programs then refused to compile
      at battery runtime); every one restored. A tree-wide
      text edit in rho needs a lexer-aware rewriter, not
      find/replace. OUTPUT-NEUTRAL BY CONSTRUCTION: both
      canaries byte-STABLE through the whole landing (the
      register's "bytes move, both canaries re-pin" was the
      prediction — the self compiler's emitted bytes for the
      seed are algorithm-determined, and the cast spend
      changes the compiler's own source, not its emission
      rules; no re-pin was needed). Verified: selftest 2096/0,
      suites 188/188, battery + superdiff green, fmt fixpoint
      on every touched file.]
- [x] **W.next (0.2.2)** std productivity wave (Vec/Map API +
      private fields, ByteBuf, sort/binary_search/parse/to_text,
      fold/map/filter, std.fs/process/encoding/hash, std.wasi
      completion) — plan §2.2 governs. **W.R16 rides FIRST**, ahead of
      every std item: the std packages are where the casts and the
      counters live. [CLOSED 2026-10-07 evening, session 15: the
      KERNEL wave lands as slices H/I/J over the EXTERN route
      (R10's surface — no new kernel tails, canaries never moved):
      std.fs (metadata/exists/is_dir/is_file/size, mkdir/rename/
      remove_file/remove_dir/remove, read_dir with the cookie
      pagination loop, append_file, seek/tell), std.process
      (args/environ/getenv/exit/stdio consts; the deterministic
      EMPTY shims interpreted, real under external runtimes),
      std.wasi (fd_stat/fd_size/poll_read over fdstat/filestat/
      poll_oneoff; ONE extern owner per syscall name — time owns
      the clock, rand owns entropy, process owns argv/env, fs owns
      the path set). Both interpreted hosts grew the syscall
      shims: boot's interp.c (wasmtime-layout tight-packed dirents,
      the rewind law — fdopendir inherits the dirfd's read-ahead
      position and the cookie skip compounds without it, caught by
      fs3's 200-file pagination pin) and the self runner's VFS
      (directories with fd-stable node indices, subtree rename,
      implicit top-down ancestors). New laws the wave taught: the
      errno folds use WASI's own table (Err texts agree across
      runtimes), the host-out ALIGNMENT law (u64 out-pointers
      round to 8 — wasmtime refuses unaligned), the portable
      append idiom (seek END precedes the write; fdflags APPEND is
      not honored uniformly — wasmtime writes at 0). Defects 101
      ('{:x}' in a float-free module emitted an invalid module —
      sprint_bits wrongly parked behind the float gate) and 102
      (walkers hardcoded tyidx 2 under extern-shifted type tables
      — invalid modules, KIds.walker_type) filed and closed
      same-session. Pins: tests/std/{fs,fs2,fs3,process,
      process_exit,wasi} + tests/print/fmt_base_nofloat; every
      std file verified IDENTICAL under the self compiler's own
      binary (fs/process/wasi rows ride RHO_FUEL above the self
      interpreter's per-run instruction ceiling — the known
      self-infra limit, the props/props2 law); tools/fs_crossrt.sh
      pins boot-vs-wasmtime agreement as the gate's 6c leg.
      0.2.2 is COMPLETE per plan §2.2 — the release tag rides the
      next session's hygiene pass.]
- [ ] **W.next (0.2.3)** the big three: fixed ABI (§3, D29–D34),
      threads + capability gating (§4), traits/resources/Drop/
      Default/marker traits/derive (§5), `Clone` (moved here from the
      register: §3.4 keeps the ABI free of a generic deep copy and
      D11's vtable pointer is user-registered, so `Clone` is not an
      ABI dependency — but shipping `Drop` without it leaves every
      copy site hand-written), method-level type parameters (already
      promised by freeze-audit.md for the generic-`E` tail of
      `ok_or`; associated types sit on it), `become` + Iterator,
      intrinsics.v128 (intrinsics.native moved to 0.3.0, D6) —
      plan §2.3 governs. Expanded into slices 2026-10-07 evening
      (the working protocol's expand-before-start law); order is
      smallest-unblock-first. The ladder is `W.0.2.3a`–`j`, and its
      second slot is **tuples** — the 0.4.0 register's item 1, pulled
      forward (plan §2.3, D35):
- [x] **W.0.2.3a** method-level type parameters, both compilers.
      [landed 2026-10-07 night: boot's graft law prepends the
      owner's parameters before the method's own (shadowing
      refused, targeted text both compilers); the method-call
      unify law mirrors the free-fn path (arg_matches types, unify
      decides — a tvar want binds instead of rejecting); self's
      method-call loop gained the free-fn inference (pt_is_var
      bind + unify_into) with receiver-first owner binding and
      BOUND-only ret substitution, instantiate_with slices the
      bare receiver to the OWNER's count, and the lowering's
      registry key grew the method's own args (rebuilt by the
      same inference — the checker/lowering drift the first cut
      hit). The impl-method dedup: an impl method's f.gparams
      carry the IMPL's graft — own-parameter counting excludes
      owner names or the registry key doubles and every impl
      method's instance goes missing (superdiff caught it live:
      collections_test's Vec.to_str). The unbound refusal fires
      only in the CHECK phase (emit_ladder gate — the lowering's
      re-walk re-resolves with an empty cur_gps and must not
      refuse). Prelude ok_or/ok_or_else grew [E]; both canaries
      re-pinned same-commit. Pins: method_gparams_test (incl. the
      template-body E=T pass-through) + diag shadow/unbound, all
      green under BOTH runners; superdiff 206 pass with the three
      PRE-EXISTING kernel-wave native failures (see the open
      superdiff tail below) — zero new. Spec: type-system §21,
      syntax's method paragraph, freeze-audit entry.]
      The grafting law change: an owner method's own `[E]` rides
      BESIDE the owner's grafted params (owner's first, own
      appended; a method param may not shadow the owner's —
      refusal), the bare receiver still defaults to the owner
      instance over the owner's vars only, call sites infer E from
      the arguments (boot's unify path already threads it once
      gparams carry both; self's method-call loop gains the
      unify_into treatment the free-fn path has, and
      instantiate_with must slice self's instance to the owner's
      count). Impl-methods keep today's refusal (own gparams on
      an impl method — separate slice if a consumer appears).
      Prelude: `ok_or`/`ok_or_else` grow the generic E (the
      freeze-audit promise); prelude growth re-pins BOTH canaries
      in the same commit. Spec: type-system §12's parenthetical
      becomes the landed law + a §21 method-gparams section;
      syntax.md's method paragraph gains the `[E]` form. Pins:
      tests/lang/method_gparams_test (owner+own mix over Option
      and a struct owner, E from arg, E in ret) + diag rows
      (shadow refusal, cannot-infer refusal).
- [x] **W.0.2.3b** TUPLES — the register's item 1, PULLED FORWARD
      (2026-10-07 evening, plan §2.3 + D35; §2.5 #1 now points here).
      **WHY IT SITS HERE AND NOT IN 0.4.0**: (a) it has NO
      prerequisite and needs no pin reopened — it is pure **A2**, so
      zero existing program changes, which means it can land BEFORE
      the two migration-heavy slices below (the ABI header layout and
      the counting-law amendment) instead of after them; (b) it is the
      HEAD of the 0.4.0 chain — tuples → `#[repr(C)]` by-value →
      `dyn` — so delaying it delays the item that needs a T1
      revision; (c) the friction is DAILY and is already visible in
      the landed 0.2.2 API: `Map` has `keys()` and **no `entries()`**,
      because an entry IS a `(K, V)` pair, and (d) `W.0.2.3i`'s
      Iterator protocol is pair-shaped throughout (`next() ->
      Option[(K, V)]`, `zip`/`enumerate` yielding `(i, T)`) — an
      Iterator without tuples is a protocol bolted onto parallel
      iteration.
      NOT a value-model change: multi-field inline values already
      exist as enum payload slots (`type-system.md §15`: "tag, then
      payload slots"), so this needs a TYPE IDENTITY (Eq/Hash/Show
      slotwise defaults ride §15 unchanged; `Ord` stays
      non-derived on D27), generics, walker demand (R4/T2's registry
      already carries user-type walkers), and the tuple literal as a
      new expression kind.
      **DECISIONS — SETTLED 2026-10-08 night (session 18), spec
      written before the first line of code** (each was a spec
      question, not an implementation detail):
      1. ELEMENT ACCESS: **`t.0`** — a non-negative integer after
         the dot, a new postfix grammar form (an identifier stays
         the only field/method name form, so `x.0` on a non-tuple
         is a compile error, never a field lookup; `t[0]` was
         rejected — it collides with slice indexing).
      2. DESTRUCTURING + PATTERNS: **both** — `let (a, b) = t;`
         (irrefutable pattern required; per-binder `mut`, whole-head
         `let mut (…)` does not parse; annotation form legal) and
         tuple patterns in match arms, nesting inside variant
         payloads and struct-pattern fields; exhaustiveness for a
         tuple scrutinee = `_` or one irrefutable tuple-pattern arm
         (the struct law).
      3. `(e)` DISAMBIGUATION: `(T,)` / `(e,)` trailing comma is
         the 1-tuple; `()` never parses (the unit is unnameable);
         `(T)`/`(e)` without a comma is the parenthesized form (a
         bare type is written alone — there is no parenthesized
         type).
      4. COMPTIME: **refuses BY NAME** — `a tuple literal is not a
         comptime value` (the fold pass substitutes Const nodes
         only; folding may arrive later as an additive change).
      5. FMT/DUMP: one-line literal law (formatting §5.1b) —
         `(a, b)` no trailing comma, EXCEPT the 1-tuple keeps
         `(a,)`; same law in patterns and type printing; both
         printers byte-identical.
      6. WHERE THE CODE LIVES: boot's row engine (emit_enum.c —
         the payload-lane layer IS the tag-less tuple row); the
         SELF side in NEW files `parse/tuple.rho` + `check/
         tuple.rho` (the file-size law — check/lib.rho and
         ir/lower.rho stay unwed).
      Spec: type-system §22 + syntax §3/§5/§6.2/§7 + formatting
      §5.1b + freeze-audit entry (landed docs-first, the decisions
      commit).
      PINS (both compilers, mandatory before the checkbox flips):
      parse/print/dump/type round-trips for every shape above, the
      four operator-trait defaults (`==`/`hash`/`{}`/no `Ord`),
      walker-on-demand (a tuple in a float-free, never-compared module
      emits no k.walk), a comptime row, the refusal rows, and
      `portmap` registration. **BOTH canaries re-pin in the landing
      commit** (emission changes).
- [x] **W.0.2.3c** ARRAY TYPES `[N]T` — a language gap found by
      the 2026-10-07 review, **NOT a register item** (no version ever
      carried it) and, on the evidence, the most load-bearing
      aggregate feature still missing. [landed 2026-10-08 (session
      19), docs-first then both compilers in one commit: the type
      `[T; N]` (N a comptime integer literal, u32, >=1; named
      lengths and `[T; 0]` refuse by name), the list literal typed
      by context, the repeat `[v; N]` (fill evaluates once),
      COMPTIME indexing (literal k; OOB is a compile error naming
      the bound; computed k refuses pointing at .as_slice(), the
      builtin heap-copy view), the 512-byte/128-lane inline cap
      (refusal names both + the heap path), the §22 operator
      defaults applied positionwise (slotwise == never rescued,
      congruent FNV hash with floats in their own kind, the
      '[e0, e1, …]' {} rendering, no Ord, never-list inheritance),
      the enum-value borrow law on copies, and every aggregate
      seat a tuple sits in (struct fields with engine flattening,
      enum payloads, generics Vec[[i32; 4]], slice cells, tuple
      elements; element STORES target local bindings only — the
      copy-vanish law). Boot rides the row engine (payload_lanes
      N-repeats + the array emitters in emit_enum/emit_eq/
      emit_str); self mirrors across ty/parse/check/ir/fmt/dumps
      (NodeKind.ArrayRep; row_lanes_of repeats element lanes in
      their OWN kinds — the i64-lane fallback was the hash-parity
      catch; lay's elem_lane_row/payload_slots/payload_lane;
      lower's lit/rep/ix/ix-store/eq/hash/show/as_slice + field
      and ctor seats + the cmp flatten through the synthetic
      1-tuple wrap). Pins: tests/lang/array_test (25 out-rows) +
      7 diag rows, both runners byte-identical; astparity 159/159,
      typarity 117/117, suites 239/239, self battery 220/220;
      NEITHER canary moved (no existing construct's emission
      changed — the re-pin law's condition did not fire). Element
      access is `a[k]` comptime + `.as_slice()` dynamic; dynamic
      lane-index ladders and named lengths ride later waves.] The spec has **zero** array
      types: no `[N]T`, and `make(T, n, fill)` is the only
      fixed-size allocation **and it lives on the heap** — so there is
      no way to put a buffer in a frame slot by type, and every
      fixed-size thing pays a heap allocation plus a bounds-checked
      access. For a language that calls itself systems-level, "data
      on the stack" is the capability, not a nicety.
      **Same placement reasoning as tuples** (`W.0.2.3b`, one slot
      earlier): pure **A2** (no existing program changes), a value-
      aggregate identity change, and it must land BEFORE the two
      migration-heavy slices (`W.0.2.3g` ABI header layout,
      `W.0.2.3h` counting-law amendment) rather than after them. It
      also shares their implementation surface, so the two waves are
      cheaper together than apart.
      **FREE SYNERGY WORTH NAMING**: W.R5's cut-6 const-width pass
      already proves constant-index accesses on a literal-backed
      value; a `let buf = [0; 4]` is exactly that shape, so `buf[0]`
      elides its check the day arrays exist.
      **OPEN DECISIONS — SETTLED 2026-10-08 (session 19), spec
      written before the first line of code** (each was a spec
      question, not an implementation detail):
      1. WHERE DOES AN ARRAY LIVE? **inline lane rows** — the
         enum-payload law applied to N identical elements: the
         value IS its lane row (locals in boot, vreg rows in
         self), exactly a tuple whose elements all have one type.
         On wasm that IS the frame (locals are the only frame
         there is); `let mut b: [16]u8` is stack data with zero
         allocs. The CAP: N × element width ≤ 512 bytes AND total
         lanes ≤ 128 — beyond it the TYPE refuses by name, naming
         both caps and the heap path (`make`/slices stay the
         large-buffer story; a compiler-managed memory frame
         rides the ABI wave W.0.2.3g, which owns the revisit).
      2. REPEAT LITERAL + comptime N: `[0; 4]` — **N is an
         integer literal** (a named const length refuses BY NAME
         in 0.2.x — no const-generic surface yet); the lowering
         fills the lanes (a lowering-time fill, NOT a comptime
         value: comptime refuses array literals with the tuple's
         text shape).
      3. SYNTAX: the TYPE is `[T; N]`; the LIST literal rides the
         slice-literal node typed by context (an array-typed want
         makes it an array — the Rust comma law, no parser change
         for the list form); `[v; N]` parses as the repeat form
         (the semicolon disambiguates). `[T; 0]` refuses — no
         empty array (the unit-stays-unnameable twin).
      4. N's DOMAIN: u32 integer literal, 1 ≤ N, cap per 1.
      5. COPY OR REFERENCE: **the enum-value row law** —
         assignment and argument passing copy the lanes; managed
         elements ride borrows (exactly the tuple law of §22-6).
      6. EQUALITY/HASH/SHOW: slotwise recursive in element order
         (§15's law elementwise — the tuple law); float elements
         compare FEq; **no Ord** (D27); a never-X element disables
         X for the array (the inheritance law). `{}` prints
         `[e0, e1, …]` — the slice-literal rendering law.
      7. WHERE THE CODE LIVES: boot rides the row engine
         (emit_enum.c's payload-lane layer IS the array row);
         self lands `parse/array.rho` + `check/array.rho` (the
         file-size law) with the IR additions kept inside the
         existing row engine files (lay/lower own the lane
         helpers; a third file would fragment them).
      8. INDEXING IS COMPTIME in 0.2.x: `a[k]` requires an
         integer-literal k; OOB refuses AT COMPILE TIME naming
         the bound N (better than a runtime panic — there is no
         runtime check to elide, which is W.R5 cut-6's synergy
         realized); a dynamic k refuses BY NAME pointing at
         `.as_slice()` — the builtin array method producing a
         heap slice COPY (the slice literal's +1 ownership law).
         Iteration rides `as_slice()` + `len` + the existing
         while forms; `for x in arr` arrives with W.0.2.3i's
         protocol (it does not exist today for any type).
      PINS (both compilers, mandatory before the checkbox flips):
      construction (list + repeat), the lane-row copy on
      assignment/passing/return, const-index reads + stores, the
      OOB compile refusal, the dynamic-index refusal, the cap
      refusal, Eq/Hash/Show round-trips, no `Ord`, struct fields
      of array type (layout + engine flattening), enum payloads
      of array type, generic instantiation (Vec[[4]i32]),
      as_slice round-trip, comptime refusal, the fmt one-line
      law, and dump rows; `portmap` registration; BOTH canaries
      re-pin in the landing commit (emission changes).

- [x] **W.0.2.3d** traits/resources I: `Drop` (plan §5.1 — the RAII
      gap). [docs-first settled 2026-10-08; type-system §24 is the
      law: ten laws — the hook seats in the WALKER before the field
      releases (hook-not-replacement, the deliberate opposite of
      Eq), exactly-once at the DEATH CHECK (never at a non-final
      owner's scope exit; overwrite/container/closure deaths all
      route through it), scope-exit order = defers LIFO then
      binding deaths LIFO inner-scopes-first, panic paths SKIP it
      (the defer law), NO-RESURRECT enforced syntactically (self
      appears only as field-access base or method receiver inside
      the body) + the negative-rc SENTINEL while the body runs
      (transient retains never re-fire the walker; weak views read
      the dying block as dead — aliveness becomes `rc > 0`, the
      one kernel byte change, weak_get's test) + transitive escapes
      are the contract's business (Eq's stance), targets = user
      structs in the home module (the §15 twin; enums/builtins/
      slices refuse by name), the SHAPE is sealed (`drop(mut
      self)` only in the prelude trait and Drop impls), `drop`
      CANNOT be called (explicit x.drop() refuses by name — write
      a second ordinary method for explicit close), a panicking
      drop body traps mid-hook, and death recursion rides the call
      stack (the iterative walker stays with the ABI wave). CUTS:
      d1 = concrete targets on both compilers (the prelude trait,
      the checker laws, the walker sentinel hook, the weak_get
      aliveness widening re-pinning BOTH canaries — a kernel byte
      change fires the re-pin law); d2 (registered follow-up, same
      wave) = GENERIC targets (impl[T] Drop for Box[T] — forces
      drop-method instantiation off struct instances, not calls:
      boot's ck_inst recording + self's decl cloning). Pins:
      tests/lang/drop_test (order: LIFO deaths, parent-before-
      child fields, exactly-once under shared owners, overwrite
      deaths, container deaths, defer interleave, the panic skip,
      weak-reads-dead-during-drop) + diag rows (enum target,
      builtin/slice target, non-home module, generic target→d2,
      the sealed shape on a user trait, explicit call, the
      no-resurrect positions, missing member) — green under BOTH
      runners byte-identically.] [d1 landed 2026-10-08 session 20:
      the prelude trait, the checker laws on both compilers
      (targets/home/concrete/shape/call-refusal — owner-keyed so
      a same-named owner-method refuses too, convergently on
      both — the seal on trait declarations, the no-resurrect
      syntactic walk), the walker hook with the rc=-2 SENTINEL
      (boot: the walker body prepends sentinel/call/restore with
      the fn_idx lookup; self: gen_walker_fn pushes a DropHook
      patch task whose Call immediate resolves after the user
      fns register — walkers generate BEFORE user fns on self,
      and the patch indexes m.funcs by wfn MINUS imports), the
      weak_get aliveness widening (rc == 0 → rc <= 0; the one
      kernel byte change — both canaries re-pinned same-commit),
      and the W.R3 frame-slot exclusion (a Drop struct never
      parks in frame slots — the death check needs the block).
      TWO PARITY-GAP fixes rode along: DEFECT 106 (boot's
      concrete owner-method receivers leaked +1 — emit_fn now
      falls back to the param LOCAL's resolved type; the seed's
      stdout verified identical pre/post) and self's node_
      diverges missing the ExprStmt case (a trailing `panic(..);`
      statement now diverges like boot's law). Pins:
      tests/lang/drop_test (25 out-rows: LIFO deaths incl. the
      main-exit reverse tail, parent-hook-before-field-release,
      exactly-once under shared owners, overwrite deaths, defer
      interleave, closure-capture deaths, weak post-death) +
      drop_panic_test (the panic skip, exit 101) + 9 diag rows
      (enum target, escape-arg, escape-let, explicit call,
      sealed shape, missing member, generic target→d2, bad impl
      shape, foreign home) — ALL green under BOTH runners
      byte-identically, and drop_test agrees under wasmtime. The
      weak-reads-dead-DURING-drop law pins white-box (kerneltest
      weak_sentinel: rc=1 alive / rc=-2 dead / rc=0 dead) — the
      language surface cannot build a weak-to-self field (the
      bootstrap hole: a weak[W] field of W needs a W to exist
      first), recorded here so the d2 review remembers why.
      Slice/Vec CELL deaths pin nowhere (defect 107, open).]
      [d2 landed 2026-10-08 session 20: GENERIC targets. Boot:
      the refusal removed; ck_drop_method_of takes the INSTANCE
      (a generic impl instantiates through the idempotent
      ck_instantiate; the bare template decl keeps no hook); the
      check side pre-records the instantiation when a struct
      instance is recorded (ck_drop_inst_for at ck_record_
      struct_inst — the walker's demand is the instance, not a
      call, so nothing else would trigger the clone, and the
      emitter reserves instances before bodies emit); the
      frame-slot exclusion passes the literal's own instance.
      Self: mint_generic_drop (the mint_generic_show precedent)
      fires at the generic struct literal's typing when every
      targ is concrete; find_drop_clone resolves the minted
      clone in the ginsts registry (name+owner+home+targs — no
      node identity: Node carries slices and never == compares);
      layout_of_inst sets drop_m + the walker flag on the
      instance layout (the suffixed decl clone hides the name,
      so the lookup is explicit). Pins: tests/lang/
      drop_generic_test (two instances of one impl, the bounded
      impl[T: Show], the nested generic owner with the
      field-release order, the multi-field count) — green under
      BOTH runners byte-identically and under wasmtime; the d2
      diag row (generic-target refusal) REMOVED with the refusal.
      Both canaries unmoved (no existing fixture rides a generic
      Drop impl). Defect 107 closed before d2 landed — the
      container-death rows re-joined drop_test in the same
      session, so the wave closes complete.]
      The walker-engine sketch under wip/ remains the design
      input for the RELEASE-walker side (iterative, per-variant
      enum walkers — §24 law 10 parks it with the ABI wave).
- [x] **W.0.2.3e** traits/resources II: `Default` (§5.4), the
      `derive Eq, Hash` opt-in (§5.3 — changes no default; Ord
      stays non-derived), marker traits (§5.2, compile-time only).
      [docs-first settled 2026-10-08 session 20; type-system §25:
      Default is the SELF-LESS associated constructor
      (`trait Default { fn default() -> Self }`, called as
      `T.default()`, shape sealed like the operator shapes,
      targets = user aggregates in the home module, and NOTHING
      runs it implicitly — no walker, no zero-init change);
      derive Eq, Hash is the EXPLICIT DEFAULT (a `derive Eq,
      Hash for T;` declaration materializing the §15 defaults as
      §4 satisfactions while the operators keep the native
      slotwise emission — a derived impl has no body to call;
      refuses by name on any never-listed/disabling slot, derive
      Ord never parses, and a derived trait may not also be
      hand-implemented in the module); markers are member-less
      traits whose empty impl blocks satisfy §8 bounds and
      generate NOTHING (no vtable, no emission — the prelude
      declares none until W.0.2.3h's thread family). Pins:
      tests/lang/default_test (T.default() shapes, generic
      owners, Self binding, the sealed-shape and non-home
      refusals) + derive_test (a derived type satisfies [T: Eq]
      bounds and ==/hash stay byte-identical to the underived
      default; the never-slot refusal; the Ord never-parse; the
      duplicate-impl refusal) + marker_test (an empty trait
      bound-checks, an empty impl satisfies it, the emission
      carries nothing new — canaries unmoved) + diag rows.]
      [landed 2026-10-08 session 20: all three surfaces, both
      compilers. Default: the prelude trait + the shape seal +
      aggregate/home targets; the LATENT SELF-SUBSTITUTION GAP
      fixed under it (declared impl methods never substituted
      Self — params/rets stayed TY_SELF into call sites and the
      emitter; the pin-the-node stamp now lands in
      check_impl_bodies/check_impl_decl on BOTH compilers, and
      sig_matches accepts Self-on-both-sides). derive: the
      contextual-keyword parse (desugars to one derived impl node
      per trait — fmt re-prints them as N one-line derives, the
      fixpoint holds), the admission laws (Eq/Hash only,
      aggregate+home, default-safe slots via the byte-law walks,
      derive-Hash-beside-hand-Eq refuses),
      ck_impl_visible_hand/has_visible_impl_hand (the retire law
      and the .hash() routing look THROUGH derived impls —
      satisfaction keeps the plain predicate so bounds see them),
      and no dispatch changes for == (a derived impl has no
      method to find). Markers: the §4 machinery already carried
      them — pins only. DEFECT 108 CLOSED (pre-existing, surfaced
      by the wave): self refused x.hash() on a hand-impl'd type
      ("never-hashable slot") and its LOWERING routed every
      no-arg .hash() through the engine fold — the hand-written
      hash method was never called (h=engine-FNV under self vs
      (self.a*10) as u64 under boot); the checker's intercept now
      routes HAND-written impl Hash to method resolution and the
      lowering consults impl_method_for("Hash","hash") first;
      plus low_method's enum-receiver path unconditionally took
      the variant-ctor lane (Mode.default() errored "has no
      variant 'default'") — gated on variant_index_of now; and
      self's duplicate-impl message aligned to boot's "duplicates
      every method" wording. Generic Default impls registered as
      the wave's open follow-up (needs assoc-fn bound dispatch on
      tvars — T.default() with [T: Default]); nothing in §25's
      law depends on them. Pins: default_test (struct+enum
      targets, Self binding) + derive_test (bounds satisfied,
      byte-identical defaults, enum derive) + marker_test (the
      gating composition) + 6 diag rows — green under BOTH
      runners byte-identically, wasmtime agrees; suites 259/259;
      battery 220/220; tokparity 160/160, astparity 165/165,
      typarity 122/122; superdiff 254/0/5; BOTH canaries unmoved
      (the Default trait DECL emits nothing). Spec: type-system
      §25.]
- [x] **W.0.2.3f** `Clone` (A2 rider on the traits wave).
      [docs-first settled 2026-10-08 session 20; type-system §26
      (five laws): the sealed shape `fn clone(self) -> Self` (no
      mut — a copy does not mutate its source), user-aggregate
      targets in the home module (builtins refuse by name), no
      derive and no compiler default (the impl body IS the copy),
      no operator/walker interaction, and generic impls ride §4.
      LANDED 2026-10-08 session 21 on both compilers: the prelude
      declares `trait Clone { fn clone(self) -> Self }` (one
      source of truth, both embeddings regenerated); boot's
      check2 carries is_clone_shape/is_clone_trait with the
      trait-decl seal, the aggregate+home target laws, and the
      member-shape seal; self's check/lib.rho mirrors all three
      (the home law rides its generic trait-impl law). NO
      dispatch or lowering work: the §25 pin-the-node stamp and
      the defect-108 method-resolution intercept already carry
      `x.clone()` (struct and enum receivers), the bound call
      `self.a.clone()` inside `impl[T: Clone]` rides §4's bounds,
      and the copy's death rides the existing walker counting.
      Pins: tests/lang/clone_test (managed-field deep copy with
      the shallow-share CONTRAST row, enum target, the generic
      bound, Clone-beside-Drop independence, the recursive list
      with mutation isolation) + 4 diag rows (sealed shape on a
      user trait, bad member shape, builtin target — the parse
      door, non-home module). Green under BOTH runners
      byte-identically and wasmtime; suites 264/264; battery
      220/220; tokparity 161/161, astparity 166/166, typarity
      123/123; superdiff 259/0/5; BOTH canaries unmoved (the
      Clone trait DECL emits nothing — no existing fixture rides
      a Clone impl, the re-pin law's condition did not fire).
      Spec: type-system §26.]
- [x] **W.0.2.3g** the fixed ABI (§3): rho_obj header first-field
      law, the 7-entry vtable (walker table widened), the exported
      runtime surface, `--emit-header`, the FFI whitelist refusals.
      [docs-first settled 2026-10-08 session 21: spec.md §1.1's
      header-layout sentence is now LAW (rc@0, wrc@4, vt@8 —
      everything after is implementation); spec.md §1.6 "the
      object ABI" holds the rho_obj/rho_str/vtable C shapes, the
      wasm repr (vt = 4-byte data-section offset; entries = u32
      table indices, 0 = absent; the stride seat carries the
      payload size directly — no per-type thunk), the 8-entry
      record (7 runtime-owned seats + the user-registered clone
      seat, which W.0.2.3f's Clone impls fill; 0 when none), the
      exported runtime names (rho_abi_version/rho_alloc/
      rho_retain/rho_release/rho_size_of/rho_pin/rho_panic), the
      borrow-until-next-allocate law (rho_pin), and C-never-frees;
      syntax.md §4.3 carries the FFI whitelist — params: scalars,
      enums, ptr[T], string, []T, struct refs; REFUSED: variadics
      (parse-level, standing), tuple params/results (rho's
      by-value aggregate), multi-lane results, fn/weak either
      side. Session 21's probes found the standing divergence
      the whitelist closes: the checker accepted tuple-returning,
      fn-param'd, weak-param'd externs silently. SLICES: g1 =
      docs-first (this); g2 = the whitelist refusals + the
      variadic pin + --emit-header (rho/abi.h text; NO emission
      change, canaries unmoved); g3 = the header law in emission
      on BOTH compilers (walker id@8 → vt data offset, the vtable
      records in the data section, k_release routing through the
      record's drop seat; canaries REFRESH in the same commit by
      the re-pin law) + the wasm-side structural conformance leg
      (header offsets + record shape asserted on an emitted
      binary; the C gate leg waits for native 0.3.0).
      [g2 LANDED 2026-10-08 session 21 on both compilers: the
      kind refusals (tuple/fn/weak, param and result sides) in
      boot's check_module_annotations ND_EXTERN arm and self's
      check_all mirror (byte-identical messages); the LANE
      BACKSTOP — one lane per boundary seat, string/[]T crossing
      as the block pointer — in boot's emit_stmt import walk and
      self's ffi_seat/ffi_lanes checker counter (self's message
      names the same N); the probes' finds recorded: the old
      import walk mapped EVERY param to one ValType so a tuple
      or payload-enum seat SILENTLY DROPPED its tail lanes, and
      string/slice seats lowered to the pointer alone (now law).
      --emit-header on boot: rho_abi_header() writes <stem>.abi.h
      beside the artifact (temp+rename, the wat law); the emitted
      header compiles under clang -std=c11 -Wall -Wextra -Werror
      and carries the plan §3.7 static asserts (rc@0, wrc@4,
      vt@8, rho_str = 2 ptrs) — verified green. Pins:
      tests/lang/extern_whitelist_test (the accepted surface on
      REAL preview1 signatures, declare-only, green under the
      interpreter AND wasmtime instantiation) + 6 diag rows
      (tuple param, tuple result, fn param, weak param, the
      payload-enum lane law, the variadic parse refusal). The
      first cut of the positive pin (env.* declare-only) broke
      superdiff — wasmtime refuses unsatisfied imports; the wasi-
      signature reshape fixed it. Verification: selftest 2099/0;
      suites 271/271; battery 220/220; tokparity 162/162,
      astparity 167/167, typarity 124/124; superdiff 266/0/5;
      conformance + portmap clean; fmt fixpoint both printers;
      BOTH canaries unmoved (the whitelist adds refusals only,
      the emission path is byte-identical).
      [g3-boot LANDED 2026-10-08 session 21 (the self mirror is
      g4, still open): the header law in emission — word 2 of
      every block header is now the VTABLE RECORD's data offset
      (K_VT_BASE 8192 + 32*walker_id; the all-zero record 0 for
      walker-less blocks), the records segment emitted by
      kernel_install_f (1+nwalkers records, drop seat = the
      record's own walker id — the identity the old header word
      held; the other seats read 0 this cut, stride/clone fill is
      the emitter follow-up), k_release dispatching through the
      record's drop seat (one extra load on the death path), the
      k.alloc/buf_alloc fresh+recycle paths stamping vt=8192 so
      no block ever carries an invalid 0 record pointer, the
      three stamp sites (struct literal, slice buffer, closure
      box) writing record offsets, POOL_BASE dynamic
      (K_POOL_BASE_OF; the statics walk MOVED after the prescan —
      the walker count is final there and statics pool
      constants). The boot
      canary REFRESHED per the re-pin law (seed.wasm + sha256);
      the SELF canary unmoved (the self compiler's emission is
      g4). tools/abicheck.py + gate leg 9b: the records law
      asserted on emitted binaries (records at 8192, drop seats
      hold ids, pool shifted past) — the wasm cut of plan §3.7;
      the C leg waits for native. Verification: selftest 2099/0
      (post-refresh); suites 271/271; battery 220/220; superdiff
      266/0/5; wasm-validate + wasmtime green on the walker-heavy
      set; boot-built behavior byte-identical to pre-change.
      [g4 LANDED 2026-10-08 session 21 (the self mirror — W.0.2.3g
      COMPLETE): the self kernel templates (kernel_core/buf)
      carry the same three stamps + the record-mediated dispatch;
      the records segment in kernel_install_f sized 1 + the
      struct/closure walkers + the slice-elem family (the TOTAL
      the codegen assigns — the first cut counted only
      ls.walkers, the slice stamps wrote past the region into
      the pool, trapping on garbage table indices); the pool
      base dynamic on Gen; the IR gains WalkStampId(Val, u32) —
      an EXPLICIT walker id for the struct-literal and
      closure-box stamps (final at lower time), so every header
      stamp flows through a dedicated op the codegens own —
      model/print/passes/irgen_base all carry the case; the
      slice codegen and WalkStampId write K_VT_BASE + 32*id. The
      SELF canary REFRESHED (rebuild deterministic); abicheck
      green on self-built artifacts + wasmtime runs them — the
      records law holds on BOTH compilers' output. Verification:
      battery 220/220; superdiff 266/0/5; selftest 2099/0;
      suites 271/271; typarity 124/124; astparity 167/167; self
      fmt fixpoint over every edited file. OPEN follow-ups: the
      records' stride/clone seats read 0 this cut (the
      emitter-side fill); the exported rho_* runtime surface
      (module exports) + the C gate leg wait for native 0.3.0.]
- [ ] **W.0.2.3h** threads + capability gating (§4): Shared[T]/
      Atomic[T], weak thread-affinity, `// concurrent: true`
      protocol, capability consts + the named host refusal.
      [docs-first settled 2026-10-08 session 21: type-system §27
      (eight laws — Shared[T] the atomic-counting wrapper over
      struct refs with Shared.from/get, Atomic[T] the scalar slot
      with new/load/store/fetch_add/fetch_sub/cas, weak's
      thread affinity as a COMPILE error at spawn boundaries,
      the never-list seat + zero-safety split, the have_threads
      capability const with dead-branch pruning + the
      'thread: spawn refused by host' named panic, the
      thread_spawn PRELUDE ANCHOR (inert on wasm32-wasi where
      atomics fail validation — the surface desugars per
      target), the D19 profile table, and the
      outside-the-deterministic-floor law); spec.md amended in
      FIVE places (§1.4 the shared amendment — atomic RMW at
      shared points, counts stay exact; §3 the panic row; §6
      the capability const; §8 the concurrent exclusion; §12 the
      // concurrent: true + // final: repeat-run protocol);
      §1.6/syntax §4.3 whitelist gains Shared/Atomic refusals.
      SLICES: h1 = docs-first (this); h2 = the checker surface
      (Shared/Atomic type formers + their never-list seats +
      the spawn-boundary weak refusal + capability const) with
      NO emission (the types refuse to emit on wasm32-wasi by
      the profile law — a clean named diagnostic, not a
      validation failure); h3 = the concurrent test-protocol
      runner leg (// concurrent: true + // final: repeats);
      h4 = the wasi-threads profile (shared memory + the atomic
      lanes) — may ride native 0.3.0's timeline.
      [h2 LANDED 2026-10-08 session 21 on both compilers (95f174a):
      the contextual type formers parse on both; the ELEMENT LAWS
      (Atomic one integer/bool; Shared a struct reference); the
      §27 never-list seats with their own messages; zero-safety
      (Atomic iff its scalar, Shared never); the FFI whitelist
      refusals; the EMISSION GUARD in payload_lanes (unreachable
      today — no constructor expression — the h4 backstop); the
      fmt printers render both. THE SELF SIDE GAINED A
      DECL-ANNOTATION WALK (struct fields, enum payloads, fn
      sigs under the decl's OWN gparams + the owner-generics
      graft) — closing a PRE-EXISTING gap: self silently
      accepted unknown field types where boot refuses. Pins:
      shared_atomic_decl_test + 4 diag rows. Verification:
      selftest 2099/0; suites 278/278; battery 220/220 (after
      the owner-generics graft fix); superdiff 273/0/5; typarity
      125/125; astparity 168/168; BOTH canaries unmoved; fmt
      fixpoint both printers. h3 DEFERRED with rationale: the
      // concurrent: true runner has nothing to run until h4's
      spawn surface exists; the protocol text is law (§12).]
- [x] **W.0.2.3i** `become` + the Iterator protocol with for-in.
      [docs-first settled 2026-10-08 session 21: type-system §28
      (become's six laws — self-recursion reuses the frame via the
      tco loop, cross-fn refuses at emission in this cut riding
      the wasm tail-call proposal follow-up, the scope's death
      path runs first, tail-position-only, no value, §17 counts
      it a definite exit; the Iterator protocol — trait
      Iterator[T] { fn next(mut self) -> Option[T] }, the shape
      sealed, for-in desugars to the next() loop, the iterator
      moved into the loop, T rides §4's ordinary machinery, no
      default/derive, no next-after-None) + syntax.md's become/
      for-in rows. THE DISCOVERY: GENERIC TRAITS did not exist —
      the prerequisite surface.
      i1 LANDED 2026-10-08 session 21 on both compilers: generic
      trait DECLS parse (trait Feed[T] — the trait's own
      gparams), impls bind them (impl Feed[i32] for C; the trait
      targs as TYPES, an impl-level tvar legal), member sigs
      validate under the trait's tvar context (boot's annotation
      walk gained the ND_TRAIT arm — members were never walked;
      in_decl_self finally SET, it was a dead flag), boot's
      satisfaction substitutes the trait's targs in the shape
      compare (sig_matches carries the subs), self's arity
      checks both ways (missing args, args on a parameter-less
      trait), both fmt printers round-trip the new forms.
      Pins: generic_trait_test (concrete targ, the generic
      impl[T] Feed[T] for Wrap[T], dispatch through both, the
      exhausted None) + 2 diag rows. Verification: selftest
      2099/0; suites 281/281; battery 220/220; superdiff 276/0/5;
      typarity 126/126; astparity 169/169; BOTH canaries unmoved;
      fmt fixpoint both printers. OPEN: trait
      DEFAULT members referencing T (the materialization
      substitutes Self only — boot side); bounds carrying trait
      targs ([T: Iterator[i32]]) — deferred with the associated-
      types wave.
      i2 LANDED 2026-10-08 session 22 (the for-in desugar): the
      prelude's `trait Iterator[T] { fn next(mut self) ->
      Option[T] }` (one source of truth, both embeddings); a
      visible Iterator impl takes the protocol desugar
      (`loop { match it.next() { Some(x) => body, None => break
      } }`) — boot probes the operand's type with diagnostics
      HELD (diag_hold_begin/end, the new probe channel; the real
      check through the temp reports each error exactly once),
      self's pre-type IS the probe (bail short-circuits); the
      advancement SHAPE seals to the prelude's trait (§26's twin
      — generic_trait_test's Feed renamed next->take, the law's
      own consequence); the operand MOVE law (§28.2-2): Local
      gains 'consumed' — reads after the for refuse, a store
      rebinds and clears, an alias taken before the for still
      reads the shared object. Pins: for_in_iterator_test +
      2 diag rows, both runners byte-identical.
      i3 LANDED 2026-10-08 session 22 (become, §28.1's six laws):
      the parser grows T_BECOME (a RETURN carrying is_become —
      every existing walk treats it as the return it desugars
      into); the operand-is-a-call law + the TAIL-POSITION law
      (the tail-set walk: the body's last statement, through
      if/else blocks, match arms, blocks, unsafe windows, and an
      if/match tail EXPRESSION's branches — a become-ending
      branch never yields); self-recursion lowers through the
      TCO machinery — boot: the become path takes the
      park/cleanup/rebind/branch sequence WITHOUT the defer
      guard (§28.1-4 makes the death path first the law's own
      order); self: the lowering rewrites the trailing self-Call
      to Term.Br(0, args) DIRECTLY (the block law — the call
      dropped by its dst register AFTER the unwind appended the
      defer replays; the first cut dropped the last instruction
      and the defer pin caught it); cross-fn refuses at
      emission/lowering with the named cut (the tail-call
      proposal follow-up) — the checker accepts the shape so
      libraries can carry it. fmt round-trips become (statement
      + arm forms), the ast dump names it, tokparity carries the
      keyword. Pins: become_test (the M5 10^6 depth verified
      under boot AND wasmtime; the suite pins 2*10^4 — a depth
      every runner completes, far past the stack-overflow line;
      the self interpreter's per-instruction overhead is the
      known self-infra limit, the fs/process props law) + 3 diag
      rows (cross-fn, not-tail, not-call), both runners
      byte-identical. **W.0.2.3i is COMPLETE** (the generic-trait
      prerequisite, i1, landed session 21).]
- [x] **W.0.2.3j** intrinsics.v128 (the SIMD minimal set).
      [docs-first settled: type-system §19.1 — v128 is a builtin
      REGISTER VALUE (the lane arrangement is the operator's,
      never the type's), born only from the intrinsics.v128
      table inside unsafe, zero-safe, bitwise-copying, never
      printable/hashable/Eq, refused by the FFI whitelist; in
      this cut it lives only in bindings, params, results —
      struct fields, array rows, tuple lanes, slice elements
      refuse with a named diagnostic (16-byte alignment rides the
      layout wave). The table: splat/extract/replace over four
      lane widths (i32x4, i64x2, f32x4, f64x2 — the narrow
      i8x16/i16x8 lanes ride the follow-up wave), lane-wise
      add/sub/mul (integer wraps, float IEEE), shape-free
      bitand/bitor/bitxor, load/store of 16 bytes through a raw
      ptr (the §1.2 panic law); the lane index is a comptime
      literal; the set is closed (no comparisons, no any_true,
      no shuffle, no conversions — lanes come out as scalars and
      compare there).
      LANDED 2026-10-09 session 23 on both compilers: boot — the
      T_V128TY keyword, TY_V128, the INTR_V128_* id block
      (append-only, ids 16..44), the §19.1 typing walks (splat
      wants its lane type, extract/replace want v128 + a literal
      lane in range, arith/bitwise want (v128,v128), load wants a
      ptr, store (ptr,v128)->unit), the placement refusals
      (annotation walk: slice/array/tuple/struct-field; the FFI
      whitelist rows), never-comparable/never-printable, the
      OP_SIMD emission family (0xFD + LEB subopcode, the lane
      immediate rides t1, 0xFFFFFFFF = none) and the interpreter
      mirror (a v128 rides the u64 stack as an index into Exe's
      pair pool — every arity walk stays width-1); self — the
      Ty.V128/TokKind.V128Ty rows, the same typing/placement
      walks, IrTy.V128 + IrOp.Simd(sub, lane, ops)/
      SimdV128Load/SimdV128Store, the v128_subop table (boot's
      calibrated numbers), the WOp family with the 0xFD
      encode/decode paths, run.rho's step_simd mirror.
      DEFECT FOUND + FIXED AT LANDING (the session's own catch):
      self's lane_k domain (the row-lane int 0 i32/1 i64/2 f32/
      3 f64) had no v128 arm — every v128 register's reg_lanes
      recorded 0, so the emitted wasm seated v128 locals as i32
      and the module FAILED wasm-validate (~60 type mismatches);
      the lenient self interpreter (u64 stack) ran it happily,
      and gate leg 2c only validated eqengine — the bug class
      "self emission invalid, interpreter green" had no leg. Fix:
      lane_k 4 = v128 threaded through vt_of_k/ty_of_k/ty_of_lane
      + emit_lane_conv_w's V128 no-op (boot's emit_lane_conv
      mirror); gate leg 2c now parameterizes its driver (--set
      path) and validates the self-built v128 module too.
      Pins: v128_test (all four widths through splat/extract/
      replace/add/sub/mul/bitand/bitor/xor, fn params +
      results, load/store round-trip through a raw block; green
      under boot + self runners BYTE-IDENTICALLY, and under
      wasmtime on BOTH builds) + 9 diag rows (gated, lane range,
      never-compare, placement x4, ffi, never-print), the
      differential floor grows the v128 row, suites 298/298.]

- [ ] **N1.0/N1.x (0.3.0)** the native backends become a scheduled
      release (plan §2.4) — see Phase N above.
- [ ] **W.register (0.4.0)** the breaking register, now ordered and
      scheduled after native (plan §2.5, D35; promoted from the old
      unscheduled 0.3.0 register). **Item (1) tuples was PULLED
      FORWARD into 0.2.3 on 2026-10-07 evening — it is now
      `W.0.2.3b`** (pure A2, chain head, `Map` has no `entries()`
      without it, and the Iterator protocol is pair-shaped); it is
      still the chain's first link, so the items below keep waiting on
      it. In dependency order: (2) associated types (on
      the 0.2.3 gparams wave), A2; (3) `#[repr(C)]` by-value
      aggregates — needs #1 plus a D30/D34 opening (pointers-only
      today), A2 + D34 revision, and **recommended to move into
      0.2.x too** (2026-10-07 night: it is additive, its prerequisite
      is landing, the ABI is pointer-based by design so nothing waits
      on it, and it unlocks the most common C-interop shape after
      strings — pending an explicit D30/D34 revision);
      (4) `dyn`/trait objects — needs #3
      plus a **T1 revision** (T1 pins "no `call_indirect` outside the
      kernel", landed 84ebf23; §5.5 records static dispatch as an
      asset), A2 + T1 revision, and it **stays after native**: the
      T1 story is easier to argue once a second backend constrains
      indirect calls by a real ABI, and nothing in 0.3.0's remaining
      path needs `dyn`; (5) `std.regex`/`std.net`/`std.term`
      — after native, A3. NOT SCHEDULED: automatic `Ord` derivation
      (D27 keeps `Ord` non-derived, type-system.md §15 states "no
      lexicographic auto-derive"; a reconsideration item).

## Phase W.0.2.4 — the inference & preservation ladder (0.2.x; registered 2026-10-11 session 34, docs-first)

The user-law trio, registered as the 0.2.4 ladder: type
inference driven by context, fmt's preservation of what the user
wrote, and the LSP surfacing the same inference. All three are
ADDITIVE on the 0.2.x line (plan §0.2): programs refused today
start compiling; nothing that compiles changes meaning; what fmt
already preserves stays byte-identical.

- [x] **W.0.2.4a CONTEXTUAL INTEGER INFERENCE for bare-literal
      lets — the cursor idiom closes.** `let mut i = 0; while
      i < v.len()` refuses today with "operator '<' needs both
      sides the same type ('i32' vs 'usize')" — §2.2's no-consumer
      default fires at the DECLARATION, before any use is seen,
      and 11a/11c only automated the RANGE form and the SUFFIX.
      THE LAW (one sentence): a `let` whose initializer is a BARE
      integer literal (the literal or its negated form — 11a's
      own refinement (b), no suffix, no annotation) starts the
      binding OPEN; the scope's uses may each DEMAND one integer
      width (the bin-operator unification arm, the index site,
      a call argument, an assignment's RHS literal, a `return`
      under a typed ret, a match/if arm join); the binding
      freezes to the demanded type when the demands AGREE (no
      demand → the i32 default, unchanged), §2.2's fit rule rides
      the frozen type (a literal that does not fit is an error,
      never a wrap), and conflicting demands refuse with the
      existing same-type texts naming BOTH demand sites. The
      freeze is a SCOPE-TAIL re-check: after the scope's pass,
      each open binding that froze ≠ i32 re-types the scope once
      (the idempotent-probe law 11a already established — the
      re-check sees the frozen annotation exactly as if the user
      had written it); one re-check per scope, only when an open
      binding froze. NOT IN THIS CUT (recorded so it is not
      re-litigated): floats (the f64 default stays — float
      widths ride an explicit annotation or a later ladder row
      if a corpus need appears); non-literal initializers (a
      call's result, a field read — their type is determined by
      the expression, there is nothing to infer); cross-scope
      flow (globals, params — a param has a declared type or the
      fn has none); the SUFFIX and the ANNOTATION both pin
      immediately (11c's law 1 unchanged). BOTH compilers + spec
      §2.2's one-paragraph amendment + the corpus cursor sweep
      (the `as usize` casts the migration left at 92 `i`
      declarations become deletable — measured, not estimated).
- [x] **W.0.2.4b FMT PRESERVES THE USER'S SPELLINGS — the float
      defect closes.** fmt re-renders float literals by VALUE
      today (measured 2026-10-11: `1.5e3` → `1500.0`,
      `1.5E-3` → `0.0015` — the exponent spelling the user wrote
      is DELETED), while ints already keep their hex/bin/suffix
      spellings verbatim (0xFF, 0b1010, 0xFFu8 round-trip).
      THE LAW: a float literal renders from its SOURCE TEXT
      (digits, exponent letter, sign) — the token is preserved,
      never re-canonicalized; the canonical float text
      (f_float_text) remains the runtime/fold/print law, fmt
      just stops using it for literal rendering. THE PRESERVATION
      PINS (already true, now pinned so they cannot regress):
      an explicit type annotation is never deleted and never
      added (`let x: i64 = 4` stays; `let x = 4` gains nothing);
      a qualified enum path stays qualified (`Result.Ok(v)` is
      never rewritten to `Ok(v)` — and the bare form stays bare);
      number spellings (hex/bin/underscores/suffixes) stay; a
      `mut` the user wrote stays (the style hint is a hint, not
      an edit). Fixtures: fmt round-trips over every spelling ×
      both printers + the fixpoint law.
- [x] **W.0.2.4c LSP HOVER REPORTS THE INFERRED TYPE — the same
      inference, surfaced.** E1.1's hover reports the source
      signature only ("what the declaration literally says —
      never inferred"). With 4a's freeze the checker KNOWS the
      binding's final type; hover over a `let` binding (or a use
      of it) reports the inferred type after the check pass —
      `let mut i = 0` hovers i32 standalone, usize under
      `i < v.len()` — through the CHECKER'S OWN TABLE (the
      dump-types surface the parity legs already hold), never a
      second inference implementation (the code-reuse law: one
      inference, three consumers — check, dump-types, LSP). A
      degraded/timeout hover keeps the source-signature answer
      (never wrong, sometimes less).]
      [0.2.4 LANDED 2026-10-11 session 34, all three rows, both
      compilers where they apply. 4a — THE USE-SITE FREEZE: the
      registered scope-tail design was REPLACED at implementation
      by its own forward-reference wall (a probe cannot see a
      binding declared after the open let but before the use —
      `let mut i = 0; let v = ...; while i < v.len()`), and the
      probe-based scan measured two harder defects first: the
      desugar's ALIASED subexpressions make the walked graph a
      DAG-with-cycles (a full-expression probe walk spun), and
      probes re-enter checking (method resolution, generic
      clones) multiplicatively. THE LANDED LAW: an unannotated
      bare-literal `let` starts OPEN (the local carries the
      marking; boot a Local flag, self the let's span.off); at a
      DEMAND SITE — the bin operator's same-type refusal, the
      index/slice-bound width refusal, the assignment mismatch —
      an open binding on one side freezes to the other's integer
      type IN PLACE (the local retypes; self also rewrites the
      let's pinned ty_ann — the lowering's re-walk reads the
      pin), the one refusal is swallowed, and the whole demand
      expression re-checks (idempotent; the open mark is
      consumed — one freeze per binding, no loop). A PRIOR
      mention (strictly between the let and the demanding
      statement, same block) blocks the freeze — that site
      already typed the binding at the default width and the
      binding must never emit at two widths; the TAIL position
      (a unit body's trailing while) counts as one-past-the-end
      (the first landing missed it — `fn main() { ... }` refused
      while `-> i32` compiled). A negated literal adopts no
      unsigned width and the literal must fit (both refusals
      name the type; the follow-on mismatch text is suppressed —
      both compilers show exactly the one refusal). Zero cost on
      clean code (the freeze sits on refusal paths only); zero
      behavior change on previously-green programs (a freeze
      needs a mismatch; green code has none — the additive
      window holds by construction). Spec: type-system §2.2's
      context-driven-freezing paragraph. Fixtures:
      tests/lang/let_infer_test.rho (FIVE rows — the len-call
      idiom, the index site, the assignment RHS, the i32
      default, the shadow — exit 0, the same stdout through all
      three roads), three diag rows (conflict/frozen-second-
      site, negated-unsigned, fit — byte-agreed both compilers).
      4b — the float literal's verbatim spelling rides the TOKEN
      (boot: LitNode.ftext, the arena slice at parse; self: the
      token's text field, the int-suffix reuse law) and fmt
      replays it (1.5e3 stays 1.5e3; float_text remains the
      runtime/print VALUE law only); the preservation pins
      (annotation stays, bare lets gain nothing, qualified enum
      paths stay) are now TESTED rows on both printers (boot
      fmttest's re-authored rows + battery_selfrun's 4b row);
      spec formatting §4.2 re-written to the verbatim law.
      4c — hover over a local binding reports the INFERRED type
      through a forked, wall-capped worker that runs the REAL
      check and prints the let table (one inference, three
      consumers: check, dump-types, hover — no second inferencer);
      the most-recent binding at-or-before the position wins
      (shadowing's nearest declaration); a timeout degrades to
      the bare name (never wrong). tools/lsp_e2e.py grew the
      inferred-hover rows (usize frozen + the i32 default).
      Gate: selftest 2146/2146; suites 329/329 (the new lang +
      diag rows); batteries 276/276; lsp_e2e green.]

---

## Status log

### 2026-10-10 (session 31, latest — 11b verified+committed; defect 94's site half closed; 80/82 convergence probes)

- Session 30's uncommitted 11b-1 tree was re-verified leg by leg
  before committing: rebuild clean, selftest 2121/0 (one
  environment-flake rerun: the wasm-validate spawn's 256), file
  suites 317/317, the self battery 270/270, typarity 136/136,
  both canaries byte-stable, the four new files fmt-stable —
  commit 48b9cc9.
- DEFECT 94'S SITE HALF (the slice's own work): the index and
  slice-bound positions accepted a negated bare literal on BOTH
  compilers (converged on wrap-accept post-11c) and trapped OOB
  at runtime — `xs[-1]` read/wrote at the wrapped 4294967295,
  `xs[0..-1]` sliced to a wrapped-hi trap, `s[-1]` and `a[-1]`
  the same law. Syntax §2.2 law 3's adaptive arm now rides those
  sites: ND_INDEX and ND_SLICE refuse "a negated literal cannot
  be 'usize'" at the handler head (a shared is_neg_bare_lit/
  neg_bare_lit predicate — the suffixed -1i32 keeps law 1's own
  lane; make's count keeps §20's i32 lane; the annotated-let wrap
  stays §4's, pinned by params/neg_unsigned_test), both
  compilers, byte-agreed. The array lane's refusal message moved
  off the comptime "must be an integer literal" text to law 3's —
  a negative index is never valid comptime or not. Pins: four
  diag rows (index/string/array lanes + the slice bound),
  checktest's six white-box rows, battery_selfrun's law-3 row
  (five lanes + the suffixed twin through build_full); suites
  321/321. Spec: syntax §2.2 law 3's site list corrected (a
  range's bound, an index, a slice bound — make's count keeps
  the lane and never refuses), type-system §20 names the refusal.
- DEFECTS 80 AND 82, convergence probes: 82's exact filed
  protocol (rho-self build on corpus/091, exec under wasmtime)
  runs GREEN — closed by the closure-lane work that named
  "defect 82's law"; the marker now sits at the filed entry. 80
  was already fixed the night it was filed (the ring_eqabort
  pin); re-probed green. The coverage hole both exposed — no
  gate leg runs SELF-BUILT binaries under wasmtime — remains the
  registered superdiff row.
- TODO hygiene: defect 94's OPEN marker at the slice-10 landing
  now carries the closure note (both halves: the let half closed
  earlier by params/neg_unsigned_test's alignment pin, the site
  half by this session).
- THE 6b INTERPRETER DEFECT (struct-returning closure at a large
  main's tail, OOB under `rho run`) CLOSED AS UNREPRODUCIBLE:
  unreproducible is not unverified — the grown 1382-line demo
  runs green, a synthetic ladder to 16000 locals holds green
  under boot's interpreter, the self runner, and wasmtime, and
  interp.c/emit.c/kernel.c carry zero diffs since the filing
  (slice 10's checker rewrite is the fix candidate). The shape
  class stays pinned: tests/lang/closure_big_tail_test.rho
  (1500-local checksum, capturing string-lane closure, fn-value
  loop); suites 322/322.

### 2026-10-10 (session 28 — cut 6 + the audits: a coverage gap closed, a build-time quadratic removed)

- The session-28 audits, per the working protocol's coverage/
  optimization sweep: (1) COVERAGE — cut 5's runtime-zero check
  had no row forcing SPILLED div operands; a 20-live mid-body
  div row now pins the behavioral property (battery 69/69).
  (2) OPTIMIZATION — the isel's BrIf-fusion single-use test
  scanned the WHOLE function PER BrIf (O(k·n); isel_count_uses
  at four sites); a one-pass use-count row now rides Sel and the
  four lookups are O(1) — the counts' semantics byte-match the
  scanner's (the same use sites counted), and the proof is the
  usual one: every battery byte pin held, the self canary
  stayed byte-identical, native_smoke execs green. The dead
  scanner was removed (one counting law, one implementation).
  (3) FILE-SIZE census re-read: battery_selfrun 2136,
  battery_native 3179, check/lib.rho 7653, boot/checktest.c
  3196 — the standing registered debt (session 2's map), now
  grown by this wave's rows; the split candidates are named in
  the debt row below and ride N1.x hygiene, not this session.

### 2026-10-10 (session 28 — N1.0 9b cut 6: the integer cast surface lands on both isels)

- Cut 6: IrOp.Cast lowers natively — the lane law (same-lane
  move; sign-extend movsxd/SXTW by the source's recorded IrTy;
  zero-extend and truncate through the 32-bit forms) with
  float/sub-32 refusals by name. native11's branches are tuned
  to make each encoding observable (rc 84 on all three roads —
  the wasm proc_exit [0..126] window is part of the fixture's
  own law); native_diff 27/27; battery 68/68 with the cut-6 pin
  row AND the defect-108 unsigned-brif regression row (cut 5's
  promise, delivered).
- One first-exec catch: hand-built battery fns carry empty
  reg_tys — the emit path guards ty_of by the vec's length.

### 2026-10-10 (session 28, later — N1.0 9b cut 5: the runtime-zero divisor panics definedly; DEFECT 108 closed same-session)

- Cut 5: every native division site (DivS/DivU/RemS/RemU, both
  isels) gains the wasm lane's inline-check twin — cmp/cbnz the
  divisor around cut 4's inline trap sequence (factored into
  shared helpers, Term.Trap byte-identical as the first caller),
  then divide. tests/ir/native10.rho (loop-carried zero —
  invisible to the const envelope) execs rc 101 + the wasm
  lane's exact stderr line on BOTH arches; native_diff 24 pass;
  smoke leg 3 doubled; battery_native 66/66 with the 8e rows
  re-pinned.
- DEFECT 108 (found at the fixture's first exec, closed in the
  same commit): arm64_cond's LtU/GeU rows were swapped — every
  unsigned brif-able compare branched inverted on arm64. A
  usize loop never entered its body (the wasm road and every
  signed-condition fixture were right — the exact blind spot);
  the lower's GeU bounds checks would have trapped in-bounds
  reads. One-line swap (LtU=3/LO, GeU=2/HS); amd64's table was
  correct throughout. Third condition-code-law catch of the
  native wave: a cc TABLE is law; a dedicated unsigned-brif
  battery row rides the next cut.
- Session tally: slice 10 (the index tightening — the 0.2.x
  line's single breaking window) landed earlier this session
  with its own four-defect harvest; see its entry above.

### 2026-10-10 (session 28 — N1.0 slice 10: the index tightening — the 0.2.x line's single breaking window, taken)

- Slice 10 lands complete on BOTH compilers in one commit:
  index AND slice bounds alike demand `usize` exactly (the
  site's want still adapts literals), one refusal text per site
  (`index needs usize, got '<t>'` / `slice bound needs usize,
  got '<t>'`), §20 rewritten from the transitional law to the
  tightened one. The 0.2.x any-width acceptance and both
  saturating forms (a string receiver's float index, float
  slice bounds) are gone; the trap twins moved to the `usize`
  edge (4294967295 traps under the unsigned lane check), and
  four new diag rows pin the refusals.
- The corpus migration spent ~380 `as usize` casts (std/,
  libs/compiler — every battery and zz_ root included — and
  tests/) on W.R16's ledger; the self canary stayed
  BYTE-IDENTICAL through all of it (the casts are
  emission-neutral).
- The session's own defect harvest — the review before the
  commit caught FOUR latent problems in the working tree:
  (1) the C fixture matrix (checktest.c, six W.R5 families)
  still rode the signed idiom — 53 selftest rows red; every
  family migrated to the usize law with the sign-induction
  rows converted to refusal pins. (2) battery_selfrun's
  W.R5 cut-2/3/5 probes rode it too (would have redden leg 2b)
  — mirrored the C migration, and the cut-5 duplicate keep
  row deleted outright. (3) if_guard_fuzz had been passing
  VACUOUSLY since the checker change (two refusals comparing
  equal — 120 rounds of nothing); its generator now rides the
  usize forms (`len(p)` vs `len(p) + 0`). (4) the corpus
  migration itself was INCOMPLETE — a full-root sweep (every
  battery and zz_ driver through the checker) surfaced 300+
  un-migrated index/bound sites across battery_front, lex,
  wasm/run, fmt, fmtd, modsys, runner, ir/lower, and the
  native backends; native_smoke caught zz_native_demo (the
  demo driver would not run). All spent on the cast ledger;
  the self canary byte-identical throughout.
- The migrated matrix re-derived every expectation from the
  guard law's ORDER rule (empirically classified, each verdict
  checked against the law before pinning): the +2-step, defer,
  and pre-loop-write shapes FLIPPED to check-free (their old
  keeps were the sign induction's write discipline, not the
  guard's); the param, region-write, and nested-write if-guard
  shapes moved to the frees (the if-guard is its own one-shot
  proof point — writes before it never defeat it); the
  nested-write/body-shadow/write-first keeps stand.
- The sign-induction machinery itself stays as inert
  defense-in-depth (unreachable by type, both compilers) —
  REGISTERED as the wave's N1.x hygiene row, removal-or-re-arm
  deferred there by name.
- selftest 2095/2095; suites 304/304; battery 260/260;
  typarity 130/130; both canaries byte-identical; native_smoke
  PASS; the full gate in the commit.

### 2026-10-09 (session 24 — N1.0 7a: the amd64 F64 lane lands; four latent slice-3 defects + two emulator defects caught at the first exec)

- 7a (amd64 F64/SSE2): the lane law over reg_lanes (1/3), the
  per-class register files and argregs, movsd spill/park
  discipline, the both-spilled memory-operand law, load-at-use
  operand seating, the swapped-operand fused ordered compares,
  and the ARITHMETIC eq/ne law. battery_native 43/43; three new
  exec images (fadd/flt/fnan — the NaN law verified at runtime);
  native_smoke SEVENTEEN images PASS.
- The landing's defect harvest (the byte-pinned-never-executed
  class again): the int setcc REX.B omission (r11 dsts wrote
  bl), the spill-store/load REX.B-for-reg-field leg, the
  amd64_regcode naked Ok(15) default (every xmm silently r15),
  and the draft movapd's preset REX.R.
- The emulator findings (documented for the later native
  slices): Rosetta byte-AND/OR over REX byte registers computes
  garbage (or(0,0)=1); Rosetta's ucomisd unordered PF/CF is
  position-dependent; qemu-user clears CF on the unordered
  ucomisd. eq/ne therefore ride integer flags through the
  subsd/movq/shl law — exact on real silicon AND under both
  layers.
- The exec-proof discipline held: every one of these was caught
  by an image that RUNS, pinned the same day, and the battery
  grew a row per law.
- 7b (arm64 F64): the NEON twin of 7a, landed the same session.
  The NaN law needs no fixups on arm64 (the plain conditions
  are the IEEE verdicts over FCMP's unordered flags) — the
  whole slice mirrors 7a's machinery over the V file. TWO more
  encoding defects caught by the FIRST native exec: the FMOV
  Dd,Xn bit-10 form and the FCMP register-form's low bits (both
  undefined on real silicon, both isolated by truncation/NOP
  bisects over the running image). battery_native 49/49;
  native_smoke TWENTY images PASS — the three arm64 float
  images run NATIVE on this host (real hardware).
- 8 (the driver seam): driver.build_native — a REAL rho source
  (tests/ir/native1.rho) compiles check->lower->reachability->
  isel->ELF and exits 42 under real kernels on BOTH arches. The
  native backends are now reachable from rho source, not just
  hand-built IR; out-of-surface programs refuse by name. The
  entry stubs moved into backends.native (one home). native_smoke
  TWENTY-TWO images PASS; battery_native 50/50.
- 8b: the f64 memory tails — float Load/Store on both ISAs
  (movsd / the D-width LDR-STR), closing the 7a/7b memory
  surface symmetrically. battery_native 51/51.
- 8c: the literal surface — lane 0 (bools) seats the GPR file;
  literal operands materialize at their use; const rets
  materialize instead of returning garbage. The first FLOAT
  program from real rho source execs 42 on both arches.
  battery_native 52/52; native_smoke TWENTY-FOUR images PASS.
- 8d: loops from real source — the term-arg materialization
  (while headers' const block args) lands; sum(1..10)=55 execs
  on both arches. battery_native 53/53; native_smoke TWENTY-SIX
  images PASS.

### 2026-10-09 (session 23 — W.0.2.3j: intrinsics.v128 lands COMPLETE on both compilers; the lane_k defect caught at landing; N1.0 native: the docker-up proofs, 5c/6a/6b)

- The SIMD minimal set per type-system §19.1: v128 the register
  value (bindings/params/results only; the placement refusals),
  the splat/extract/replace/add/sub/mul/bitand/bitor/bitxor/
  load/store table over four lane widths, both compilers, both
  interpreters, 1 lang test + 9 diag rows, suites 298/298.
- The defect the landing itself caught: self's lane_k row-lane
  domain had no v128 arm — every v128 wasm local was seated i32
  and the self-built module FAILED wasm-validate while the
  lenient self interpreter ran it green. Fixed in the same
  landing (lane_k 4 = v128 through vt_of_k/ty_of_k/ty_of_lane,
  emit_lane_conv_w's V128 no-op) and the gate grew the teeth:
  leg 2c's driver is now --set-parameterized and validates the
  self-built v128 module; the differential floor grows the v128
  row.
- The v128 lane follow-up (i8x16/i16x8, the closed-set rest:
  comparisons/any_true/shuffle/conversions) rides this table's
  template as a later 0.2.x cut.
- 5d (conditional-edge args): the landing pads on both ISAs, and
  the FOURTH latent defect — arm64 B.cond's cond field rode bits
  15:12 (the encoding wants 3:0); slice-4's 7>9 operand choice
  had masked it, 5d's 1<2 exposed it.
- N1.0 native (docker UP this session — the standing execution-
  proof debt repaid): the proofs caught TWO latent slice-3/4
  defects (the ISel demo entry stub's bare ret → SIGSEGV; the
  imul reg/rm swap — exit 39 for a 43 program), then 5c (arm64
  Br args through the x16-broken pm resolver), 6a (in-module
  Call both ISAs — the through-memory discipline, arm64's
  non-leaf LR law, and the arm64 ADD/SUB-units defect: the
  spill prologue encoded fsz/8, misaligning every frame access),
  6b (the tiny native runtime nwrite/nexit; the first
  stdout-producing native images: 'Hi' + exit 42 on both ISAs
  under real kernels). battery_native 32/32; native_smoke
  fourteen images PASS. DEFECT FILED: struct-returning closure
  at a large main's tail traps OOB under boot's interpreter
  (size-dependent, hoisting sidesteps; unfixed). [CLOSED AS
  UNREPRODUCIBLE 2026-10-10 session 31 — the 6b landing note
  carries the evidence; the shape class is pinned by tests/
  lang/closure_big_tail_test.rho.]

### 2026-10-08 (session 22 — W.0.2.3i COMPLETE: i2 for-in over an Iterator + i3 become land on both compilers)

- i2 (for-in + the protocol desugar): the prelude Iterator[T]
  declaration, the diagnostics-held mode probe on boot (the new
  diag_hold channel — probes re-check an expression the real walk
  checks again; exactly-once reporting), self's validate-before-
  rewrite as the probe, the advancement-shape seal, the operand
  move law (consumed/clear-on-store/rebind-escape), 1 test + 2
  diag rows, Feed renamed next->take (the seal's consequence).
- i3 (become): T_BECOME + is_become on ND_RETURN, the tail-set
  walk (if/match tail EXPRESSIONS included), boot's TCO path
  minus the defer guard (the death-path-first law), self's
  direct Br(0, args) rewrite (dst-register call drop — the
  positional drop lost the race to the unwind's defer replays,
  caught by the LIFO pin), the cross-fn named refusal at
  emission, M5 10^6 verified boot+wasmtime.
- Verification (both landings): FULL GATE GREEN (22 legs;
  selftest 2099/0; suites 284/284 then 288/288; self battery
  220/220; both canaries unmoved; fmt fixpoint both printers;
  tokparity 166/166, astparity 171/171, typarity 128/128;
  wasmtime corpus; portmap regenerated). All new tests green
  under BOTH runners byte-identically.

### 2026-10-08 (session 21, evening — W.0.2.3g: the fixed ABI lands COMPLETE in four slices)

- g1 docs-first (7c56be9): spec.md §1.1's header amendment + §1.6
  (the object ABI) + syntax.md §4.3's FFI whitelist.
- g2 (5138ef6): the whitelist refusals (kind-level tuple/fn/weak
  in both checkers + the one-lane-per-seat emitter backstop) and
  --emit-header (the published header compiles under clang
  -Werror with the §3.7 static asserts). NO emission change.
- g3-boot (fd718b1): the header law in emission — the records
  segment at 8192, k_release dispatching through the drop seat,
  the vt stamps, POOL_BASE dynamic, the statics walk moved past
  the prescan; the BOOT canary refreshed; abicheck.py + gate leg
  9b assert the records law on emitted binaries.
- g4 (19b587a): the self mirror — kernel templates, the IR's
  WalkStampId op, the records total including the slice-elem
  family; the SELF canary refreshed. The records law holds on
  BOTH compilers' output.
- Open follow-ups recorded in the wave's entry: the stride/clone
  seat fill, the exported rho_* module surface, the C gate leg
  (all native-0.3.0 riders).

### 2026-10-08 (session 21 — W.0.2.3f: `Clone` lands on both compilers)

- The wave closes COMPLETE with no checker-machinery gaps: the
  traits-II waves' accumulated surface (the §25 pin-the-node
  Self stamp, defect 108's hand-impl method-resolution routing,
  §4's bound dispatch, §24's walker counting) already carries
  every Clone call shape — the landing is the prelude decl (both
  embeddings), boot's three laws in check2.c, self's mirror in
  check/lib.rho, five behavioral pins, four diag rows.
- The shallow-share CONTRAST row (a plain `let` copies the ref
  and shares the Inner object — `shared=9` beside `orig=1`) pins
  §26's reason to exist in one output block.

### 2026-10-08 (session 20 — W.0.2.3d1: `Drop` lands on both compilers; defects 103 and 106 closed, 107 filed)

- **DEFECT 103 CLOSED first** (the uncommitted session-19 tail,
  committed 99b7808): the suite flake's writer was the LEXER's
  unterminated string decodes — see the defect-103 entry.
- **W.0.2.3d docs-first** (865cb69): type-system §24 (ten laws)
  + spec.md §1.1's death-check amendment; the settlements beyond
  plan §5.1's three: walker-seated at the DEATH CHECK (never a
  non-final owner's scope exit), the two-sided no-resurrect
  (syntactic refusal + the rc=-2 sentinel with weak-aliveness
  widened to `rc > 0`), `drop` cannot be called, the shape is
  sealed, concrete targets in d1 with d2 = generic targets
  registered inside the wave.
- **W.0.2.3d1 landed**: both compilers, byte-identical pins.
  Boot: the prelude trait, check2.c's laws + the noresurrect
  walk, the walker's sentinel/call/restore, layout_of's
  drop_fn, the frame-slot exclusion, weak_get's LE_S. Self:
  impls.rho's drop_method_of/drop_impl_exists/is_drop_method,
  lib.rho's impl laws + seal + the walk + three call-refusal
  sites, lay.rho's Layout.drop_m, irgen's DropHook patch (the
  walkers-generate-first ordering — patch after registration,
  indexing m.funcs by wfn - imports; the first cut's
  last-hook-wfn overwrite corrupted innocent walkers: the
  t10/t11 stack underflow), kernel_core's weak_get twin.
  Parity-gap fixes riding the wave: defect 106 (boot's owner-
  method receiver leak — the param LOCAL fallback in emit_fn +
  TCO rebind) and self's node_diverges ExprStmt case.
- **Verification**: selftest 2099/0 (the weak_sentinel kerneltest
  row); suites 250/250; self battery 220/220; tokparity 156/156;
  astparity 161/161; typarity 119/119; fuzzleg 407/407;
  superdiff 245/0/5; conformance + portmap (re-run after the
  selftest count grew) + io/fs cross-runtime; fmt fixpoint both
  printers; drop_test byte-agrees boot/self/wasmtime; BOTH
  canaries re-pinned (weak_get is a kernel byte change; the
  seed's stdout identical pre/post). Full gate GREEN (see the
  landing commit).
- **W.0.2.3e landed** (same session): Default + derive Eq,Hash +
  markers — plus the latent Self-substitution gap fixed under it
  (declared impl methods never substituted Self; the stamp now
  lands on both compilers) and DEFECT 108 closed (self's .hash()
  never dispatched hand impls — the checker routes them to
  method resolution and the lowering consults impl_method_for
  first; the enum assoc-call lane gated on variant_index_of).
  Generic Default impls registered as the follow-up (assoc-fn
  bound dispatch on tvars). Suites 259/259; canaries unmoved.
- **W.0.2.3d2 landed** (same session): generic Drop targets —
  boot pre-instantiates the drop clone when the struct instance
  is recorded (the walker's demand is the instance, not a
  call); self mints at the struct literal's typing (the
  mint_generic_show precedent) and lay's layout_of_inst resolves
  the clone by name+owner+home+targs. Pin: drop_generic_test,
  both runners + wasmtime. Both canaries unmoved. **W.0.2.3d is
  now CLOSED complete** (d1 concrete + d2 generic).
- **DEFECT 107 CLOSED (post-d1)**: the "leak" was BOOT'S
  INTERPRETER — non-param locals read stale lpool bytes at
  frame entry (wasm zeroed-locals law missed on both call
  paths); the emitter-built slice walkers loop on an
  un-initialized counter, so the recycled garbage skipped the
  whole loop. Wasmtime always agreed (the emission was right);
  self's interp zero-init'd properly. Fix = zero the locals on
  entry; drop_test's container rows re-joined (reverse cell
  order, pinned across all three runners).

### 2026-10-07 night (session 17 — the aggregate-value directive: array types join 0.2.x beside tuples; and the "is `dyn` a 0.3.0 foundation?" question, answered NO)

DOCS-ONLY (the review thread; zero code touched).
- **ARRAY TYPES `[N]T` ENTER 0.2.x** as `W.0.2.3c` — third in the
  0.2.3 ladder, immediately after tuples (`W.0.2.3b`); the old c–i
  ladder shifts to d–j and every in-text id reference was updated
  (two in the tuple entry and the session-16 log pointed at the
  Iterator slice, the ABI/counting reference at the old f/g). **This
  gap was on NO register at any version** — no version ever carried
  it — and it is the most load-bearing aggregate feature still
  missing: the spec has zero array types, `make` is the only
  fixed-size allocation and it is on the heap, so **there is no way
  to put a buffer in a frame slot by type**. Same placement reasoning
  as tuples (pure A2, zero migration surface, aggregate-value
  identity) plus one extra reason: they share the same implementation
  surface, so two waves are cheaper together than apart. And a free
  synergy worth recording: W.R5 cut 6's const-width pass already
  proves constant indices on a literal-backed value, which is exactly
  `let buf = [0; 4]`.
- **THE FIRST OPEN DECISION IS THE ONE THAT DECIDES THE FEATURE**:
  where an array lives. wasm has no vector locals, so the options are
  a frame-slot block (generalizing W.R3's frame-slot emitter),
  always heap (today's only path), or scalarized when small. If it
  turns out to be heap either way, arrays buy ergonomics but not
  "data on the stack", and that should be said out loud before the
  wave is scoped.
- **QUESTION ASKED: are `dyn` and `repr(C)` by-value a FOUNDATION for
  0.3.0? ANSWER: no — on the evidence, and not as a matter of taste.**
  Checked against the plan rather than assumed:
  - The §3 ABI is **pointer-based by design** — `rho_obj` must be
    the FIRST field of every user object "so the conversion is a cast
    and not an offset lookup", and D30's whitelist carries pointers,
    scalars, `string` and enums. So `repr(C)` by-value is not a
    prerequisite of the ABI wave, and the ABI needs it no more than
    the native backend does.
  - 0.3.0's remaining path is **Call** (the wasm kernel fns are not
    native fns — the native runtime needs its own tiny library),
    floats, the object formats' second half (Mach-O), driver wiring
    and the differential leg. None of that needs runtime
    polymorphism.
  - The one place a collision looked likely — the native runtime's
    "printf later", against D30's no-variadics rule — is already
    solved by the existing design: the wasm kernel prints through
    FIXED-ARITY tails (`k.print_i64/u64/f64`, `k.sprint_bits`,
    `k.sprint_i64/u64`), not variadics. A native formatter rides the
    same shape.
  - `dyn`'s real blocker is a **T1 revision** (reversing "no
    `call_indirect` outside the kernel"), which is a compiler
    invariant, not a backend question — and the story for relaxing it
    is stronger once a second backend constrains indirect calls by a
    real ABI.
  **DECIDED**: `#[repr(C)]` by-value is **recommended into 0.2.x**,
  pending an explicit D30/D34 revision (additive, its prerequisite is
  landing, and it unlocks the most common real C-interop shape after
  strings). `dyn` **stays in 0.4.0**. Neither is grouped with 0.3.0:
  grouping them there would make the long-pole release wait on the T1
  decision for no gain.

### 2026-10-07 evening (session 16 — the tuple directive: `tuples` pulled forward into 0.2.3 as `W.0.2.3b`)

DOCS-ONLY (the review thread; zero code touched, tree left as found).
- **`tuples` LEAVES the 0.4.0 register** (plan §2.5 #1) and becomes
  the **second slice of the 0.2.3 ladder**, `W.0.2.3b` — which
  renumbered the old b–h ladder to c–i at the time. (Session 17
  inserted array types at c and shifted it again to d–j; the in-text
  ids below are the post-shift ones.) Nothing outside the ladder
  referenced those ids (checked before renumbering), so the shift
  broke no reference; the `Drop` entry is byte-identical
  after the shift.
- **WHY, in one line: it is the only register item that is pure A2,
  so it can land BEFORE the migration-heavy slices instead of after
  them.** The 0.2.3 ladder's own ordering principle is
  smallest-unblock-first; this is the biggest unblock in the tree.
  Four supports, in the order they decided it:
  1. **Zero migration surface.** The counting-law amendment (§4) and
     the ABI header layout (W.0.2.3g/h) both MOVE existing code. A
     pure-addition wave before them keeps their regression surfaces
     attributable — the alternative is finding out which of nine
     slices broke a fixture.
  2. **Chain head.** `tuples → #[repr(C)] by-value → dyn`, and `dyn`
     is the item that needs a **T1 revision** (reversing "no
     `call_indirect` outside the kernel", landed 84ebf23). Delaying
     the head delays the most expensive design conversation.
  3. **Daily friction, visible in the shipped API.** `Map` today has
     `keys()` and **no `entries()`** — an entry IS a `(K, V)` pair, so
     the landed 0.2.2 collection API is visibly routing around the
     missing tuple.
  4. **The Iterator protocol needs pairs.** W.0.2.3i's `for`-in is
     pair-shaped throughout (`next() -> Option[(K, V)]`, `zip` /
     `enumerate` yielding `(i, T)`); without tuples the protocol
     degrades into parallel iteration.
- **COST CORRECTION, recorded because the review got it wrong
  first**: this is NOT a one-commit cut. It is a new expression kind
  across both compilers (parse / check / fmt / dump / emit / comptime
  / walkers) — W.R6/W.R7 class, not a slice-class change. Six
  decisions are open and are listed as an explicit pre-code checklist
  in the entry; the two that are genuinely spec questions: **element
  access form** (the language has NO positional access today — zero
  `x.0` sites in the tree, every field read is named; `t.0` is
  A1-legal because it cannot parse today, but it is a new field
  grammar, and `t[0]` collides with indexing) and **tuple patterns**
  in the pattern grammar (today's variant patterns bind by name).
- **FILE-SIZE LAW, decided in advance rather than after**: this wave
  must touch `check/lib.rho` (5,767 lines) and `ir/lower.rho`
  (8,339) — both already over the project's own 2,000-line law, and
  `ir/lower.rho` is the single largest source in the tree at 4.2x.
  The tuple code lands in **NEW files** (`check/tuple.rho` and its
  lowering sibling), so the one wave that must edit those files
  repays part of the debt instead of deepening it. The wider
  2,000-line debt (10 files over the law) is still unmapped by any
  slice and is the review's top-but-one risk.

### 2026-10-07 night (session 16 — 0.2.2 RELEASED: the hygiene pass as bug-catcher; the property tail lands first)

- **props_fs** (session 15's last work) committed: the fs property
  families (tree round-trip 40 / append 60 / rename 40 / seek 60)
  over the deterministic LCG — suites 210/210.
- **THE RELEASE CUT, v0.2.2** (tag on this commit): gate green →
  ring green → release.sh green → dist/ staged (three rho-boot
  binaries + rho-0.2.2.wasm + SHA256SUMS, all verified per
  platform: hello + full suites + canary byte-compare, linux
  under docker arm64-native/amd64-qemu). The cut CAUGHT THREE
  REAL HOLES, which is the hygiene pass doing its job: (1) the
  R5 wave's musl portability set — ssize_t in an AST-only
  translation unit, checktest's missing _DEFAULT_SOURCE, the
  W.R5c6 fuzz round's copy-back growth buffers (rewritten as
  generational; musl-GCC's format-truncation math cannot be
  sized shut) — no cross build had run since 0.2.0 because no
  release had; (2) ring.sh never created build/ring/ (a gate
  make-clean wipes it; the grandchild staging died with the
  child already built — mkdir -p now); (3) the stdio-poll
  host-shape dependency — docker's /dev/null stdin flipped
  wasi_test's 'poll stdin 0' golden to 1 inside the container;
  boot's poll shim now answers the self VFS's documented
  never-ready law for fd 0/1/2 (machine-independent goldens,
  the clock's never-pin family). release.sh's stale hardcoded
  154/154 became the discovered N/M law (gate leg 2's edit
  finally mirrored). RELEASE.md rewritten for the production
  line; README's status + layout current.
- **DEFECT 103 (CLOSED, session 19) — the suite flake's arena
  corruption**: intermittent 'unknown host import <garbage>'
  traps under full-suite load (~55% of runs; never standalone;
  fork-per-case). The garbage was STRING-LITERAL CONTENT ('d'
  runs, multibyte halves) painted over the arena-allocated
  import-name strings; MallocScribble changed the garbage
  (heap-layout sensitivity). MITIGATION (kept): import names load
  into private malloc copies (one-shot processes only —
  driver/testrun; the LSP never interprets). THE WRITER, CAUGHT
  RED-HANDED 2026-10-08: the LEXER's decoded string-literal bytes
  carried NO NUL TERMINATOR — emit_string parked the raw decode
  array as t.sval, and every C-string consumer (extern module
  names -> the wasm import table, wbuf_str's strlen) read PAST
  the content into the arena block's uninitialized tail. Standalone
  runs read fresh malloc pages (zeroed) and stopped exactly at
  the content; forked suite children inherit the parent's
  recycled free chunks (literal bytes in them) and strlen ran on
  into the garbage — hence never-standalone, load-timing
  sensitive, and MallocScribble-sensitive all at once (the
  recurrence under the heavier W.0.2.3c suite failed ~2/3 of
  lang+std runs — enough signal to corner it). THE FIX: the
  decode array closes with an explicit NUL (slen unchanged —
  length-aware readers untouched); a rewind guard also stays in
  arena_grow's in-place branch (the fast path must only move
  `used` FORWARD — it never fired falsely, kept as the
  invariant). Post-fix: 8/8 lang+std rounds and 4/4 full-suite
  runs clean where ~half failed before; selftest 2096/0; both
  canaries unmoved (the terminator is invisible to emission).
  The "candidates" paragraph above was wrong in every entry —
  the emit buffer, the pool staging, and arena_grow were all
  innocent.

- **DEFECT 104 (CLOSED, the W.0.2.3b session) — self's
  --dump-types dropped the owner graft on owner-method rows**:
  `fn Option.or_wrap[E]` printed `[E]` (not boot's grafted
  `[T, E]`) and `self: <inferred>` (not `self: Option[T]`) — the
  typarity leg had been RED since c9c348e shipped W.0.2.3a (its
  gate note claimed green; single-fixture repro confirms the
  drift existed at that commit). FIRST FIX ATTEMPT (reverted):
  grafting onto the METHOD NODE in the checker broke the
  monomorphization (the lowering's own-parameter counting read
  the mutated gparams; Result$i32,E's Err payload kept a raw
  Var). THE FIX: the dump renders the grafted VIEW without
  mutating (driver's dump_types_decl_ck prepends the owner's
  non-clash names and resolves a GENERIC owner's bare self to
  Ty.App[Vars]; a plain owner's bare self keeps printing
  'self' — boot's dump law). typarity 116/116 green.

- **DEFECT 103 recurrence note (the W.0.2.3b session)**: the
  suite flake fired once under CONCURRENT battery+suite runs
  (the fork-under-load law the session notes already pin — never
  run two boot-suite processes together); serial reruns green.
  The writer remains unidentified. [CLOSED 2026-10-08 (session
  19), see the defect-103 entry below — the recurrence under the
  heavier W.0.2.3c suite (8 more fixtures, ~2/3 of lang+std runs
  failing) is what made the writer reproducible on demand.]

- **DEFECT 105 (CLOSED, session 19 — the W.0.2.3b tail: tuples
  as struct fields/enum payloads in the comparison engines)**:
  a struct field of tuple type, or a single tuple-typed enum
  payload, compared and hashed as ONE i32 (the first 4 bytes of
  the row) on BOTH compilers — `S { t: (1, Pt{y:3}) } == S { t:
  (1, Pt{y:4}) }` judged TRUE and their hashes collided; the
  same for `E.Tup((1, 2))` vs `E.Tup((1, 99))` through a struct
  field's engine. Root cause: the comparison engines never
  learned the row — boot's cmp_slots_of/emit_mem_field_fail/
  emit_mem_field_fold fell through to the scalar arm, self's
  cmp_plan_of and cmp_enum_plan payload loop did the same (the
  span path emit_field_eq_v HAD learned tuples, so top-level
  tuple VALUES were fine — only the field/payload faces broke).
  THE FIX is flattening, no new slot kinds: a tuple's steps are
  its ELEMENTS' steps at their packed lane offsets (strings
  their adjacent pair, enums their row, struct refs the child
  step, nested tuples recurse) — boot flattens in cmp_slots_of
  (cmp_slots_push_ty) + emit_mem_field_fail + emit_mem_field_fold,
  and the demand closure learned to walk through tuple nesting
  (record_cmp_refs recurses elements; the prescan's collect_
  leaf_tys walks tuple fields and tuple-typed enum payloads);
  self flattens in cmp_plan_of + cmp_enum_plan (cmp_tuple_
  steps). Also landed in the same commit — the tail the
  uncommitted tree carried: struct tuple fields on self
  (lay.rho's elem_lane_row now resolves enum elements through
  their ELay — the layout mirror of row_lanes_of; low_struct_
  lit + low_field_store write the row lane by lane; low_field
  loads it), enum tuple payloads in self's hash_fold_row/
  enum_row_eq, and tuple_row_eq comparing float elements in
  their own kind (FEq, not integer Eq). Pin: tests/lang/
  tuple_field_test (23 out-rows: layout/store/load, enum
  elements, nesting, assignment, generic instances, both defect
  faces eq+hash, float fields) green under BOTH runners
  byte-identically.
- **DEFECT 108 (CLOSED, session 20 — the W.0.2.3e wave): self
  refused `x.hash()` on a hand-impl'd type** ("never-hashable
  slot") where boot dispatched the method — and its LOWERING
  routed EVERY no-arg .hash() through the engine fold, so even
  where the checker passed, the hand-written hash method was
  never called (a struct with []i32 slots + impl Eq + impl Hash
  hashed to the slotwise FNV under self, (self.a*10) as u64
  under boot). Never caught because no fixture called .hash()
  directly on a hand-impl'd disabling-slot type. THE FIX: the
  checker's hash intercept routes HAND-written impl Hash to
  method resolution (has_visible_impl_hand looks through the new
  derived impls at the same time), and the lowering consults
  impl_method_for("Hash","hash") before the engine fold. The
  same wave gated low_method's enum-receiver variant-ctor lane
  on variant_index_of (Mode.default() previously errored "has
  no variant 'default'").
- **DEFECT 106 (CLOSED, session 20 — the W.0.2.3d1 session:
  owner-method receivers leaked their +1)**: every call of a
  NON-generic struct owner-method (`fn T.bump(mut self)`) leaked
  one retain — the callee released its receiver at NO exit,
  because emit_fn read the receiver's type off the PARAM NODE
  (bare `self` keeps ty NULL there; the checker resolves it into
  the param LOCAL, never onto the node — only GENERIC owner
  methods and impl methods get node stamps) and scope_track keyed
  on that NULL. Provable with weak: a T whose method was called
  read ALIVE after its last owner died (t8 pattern); with Drop it
  surfaced as a missing death (the walker never fired). std's
  Vec.push et al. ride the GENERIC path (stamped, correct); the
  leak was the concrete-owner lane. THE FIX: emit_fn (both the
  signature loop and the param-scope loop) and the TCO rebind
  fall back to the param LOCAL's resolved type when the node
  carries none — variadic rest locals already ride their slice
  type (the fallback must not double-slice). Emission changed for
  every concrete owner-method (the param release now emits) →
  both canaries re-pinned in the same commit; the seed's stdout
  verified IDENTICAL pre/post (leaks were never observable
  output). Self never had the bug (its impl/owner methods stamp
  the receiver type at check time — defect 48's law applied
  there), so the fix is boot-only; the differential floor
  (superdiff 245/0) holds the agreement.

- **DEFECT 107 (CLOSED, session 20 — an INTERP bug, not an
  emission bug)**: slice/Vec CELL releases never fired UNDER
  BOOT'S INTERPRETER — `make([]C, 1, fill)` kept `fill` alive
  after every owner died, on any cell-bearing buffer with no
  struct/closure walkers in the module. The emitted code was
  ALWAYS CORRECT (wasmtime released the cells; the walkers were
  stamped and dispatched). ROOT CAUSE: the interp's OP_CALL and
  OP_CALL_INDIRECT frame entry copied the params into the lpool
  frame but left the NON-PARAM LOCALS reading the pool's stale
  bytes — wasm guarantees locals start at ZERO, and the
  emitter-built k.walk.slice.* walkers (unlike the kernel's own
  hand-initialized fns) loop on an UN-INITIALIZED counter
  (`local.get 1` before any set), so the recycled garbage
  (65632 in the trace) sat above the cell count and the loop
  body never ran. THE FIX: zero the non-param locals at frame
  entry on both call paths (one loop each). Self's interpreter
  was never exposed (it builds a fresh zeroed locals Vec per
  frame). Probes: weak-after-death on make/literal/Vec cells now
  read dead under the interp, agreeing with wasmtime byte-for-
  byte; drop_test's container rows re-joined the pin (the cell
  deaths are observable — and deterministically REVERSE order,
  pinned across boot/self/wasmtime). The walker-engine sketch's
  layer-2 work (enum payload death) remains its own wave.
- **RESOLVED (session 20, verified)**: the kernel wave's
  superdiff tail — process_exit and props_fs now PASS the native
  differential (superdiff 245/0/5 on this tree; the later
  kernel-wave fixes — defect 102's errno folding and the aligned
  host-out paths — healed both faces), and the third face
  (process_test) is the documented by-construction argv[0] skip
  (the harness note in tools/superdiff.sh: wasmtime injects the
  artifact path as argv[0]; the lanes differ by construction,
  probe-verified 2026-10-07). Nothing owed.
- **DONE (session 16's gaps_test, verified session 20)**: the
  coverage audit's three zero-pin pub fns — fs.is_file,
  io.read_line (the EOF contract under the harness), and
  time.from_unix_millis — all pin in tests/std/gaps_test,
  green.
- W.next expanded into the 0.2.3 slice ladder (a–h,
  smallest-unblock-first); 0.2.3a (method-level type
  parameters) fully designed, probes drafted.

### 2026-10-07 evening (session 15 — the KERNEL wave closes 0.2.2: std.fs/process/wasi over the extern route; defects 101/102 filed and closed)

- opened 18:15. The uncommitted tree at open was CLEAN (both
  parallel sessions had settled; the native session's last commit
  was 09b6a91 at 07:11 — the one-tree-one-writer wait for the
  syscall-floor design was over: slice 5+'s notes had landed as
  47c2428, exit+write direct syscalls for the NATIVE runtime,
  orthogonal to the wasm kernel's extern surface).
- **THE ROUTE DECISION**: the kernel wave rode R10's two-segment
  EXTERN surface, not new k.* tails — the same route std.time/
  std.rand already take. No prelude growth, no kernel-template
  changes, both canaries byte-stable throughout. Probe-verified
  FIRST: a module declaring extern path_open alongside the
  kernel's own import (the duplicate name) links and runs under
  BOTH runtimes.
- **DEFECT 101 (boot, found by the wave's first probe)**: printf
  '{:x}' kin in a FLOAT-FREE module emitted the sprint_bits call
  through k_ids.sprint_bits = 0 — an INVALID module
  (wasm-validate: expected [i32 x4] got [i64,...]; the interp
  died 'stack underflow'). sprint_bits is an INTEGER render tail
  wrongly parked behind the float gate (F1.5 lumped it in). Fix:
  the kernel emits it when a base directive was seen
  (ck_note_base_directive; W.R4's saw_float flag gains a sibling).
  Self never had the bug. Pin: tests/print/fmt_base_nofloat.
- **DEFECT 102 (self, found by fs_test under rho-self)**: a
  module combining EXTERNS + WALKERS (a Vec[string] local and an
  fd_readdir call) emitted k.walk.* fns with HARDCODED tyidx 2 —
  but extern types occupy the type table's head, shifting the
  kernel's walker type off 2 — an invalid module ("implicit
  return, expected [i32] but got []") that the lenient interp
  ran into 'panic: unwrap on empty'. kernel_install_f was
  W.R10-aware (dynamic bases); the three walker generators in
  irgen.rho were not. Fix: KIds carries walker_type from the live
  base. Minimized over a dozen probes (m8/sp-series); the self
  canary stays byte-stable (ty_base=0 without externs).
- **SLICE H (std.fs)**: metadata/exists/is_dir/is_file/size,
  mkdir/rename/remove_file/remove_dir/remove, read_dir (Vec of
  names, . and .. never surface, the cookie pagination loop),
  append_file, seek/tell. The errno folds use WASI's own table
  (44/20/55/54/31/2/63/29) so Err texts agree across runtimes.
  Two portability laws the landing taught: the host-out
  ALIGNMENT law (wasmtime refuses unaligned u64 out-pointers —
  every buffer rounds up to 8 with slack) and the portable
  append idiom (fdflags APPEND is not honored uniformly —
  wasmtime writes at position 0 — so seek END precedes the
  write).
- **BOTH HOSTS**: boot's interp.c grew the fs syscall shims
  (fd_seek/tell with the whence law, fdstat/filestat in the
  preview1 layouts, fd_readdir with TIGHT-PACKED dirents —
  wasmtime's own layout, hexdump-verified, no tail padding — and
  the REWIND law: fdopendir inherits the dirfd's read-ahead
  position and the cookie skip compounds without an lseek-to-0
  first; caught by fs3's 200-file pagination pin, which read
  128-of-200 before the fix), path_open honors the full preview1
  bit law (DIRECTORY/EXCL oflags, APPEND fdflags, TRUNC as its
  OWN bit — the kernel tail's 9 keeps its historical bytes),
  args/environ answer DETERMINISTICALLY EMPTY (the clock's
  never-pin law). The self runner's VFS grew DIRECTORIES:
  FileEnt carries kind + deleted (fd indices stay stable through
  removal), children walk by path prefix, rename moves the
  subtree, mkdir grows ancestors implicitly (top-down), the
  virtual cwd "." is a real dir node (defect 24's empty-read law
  preserved).
- **SLICE I (std.process)**: args/environ/getenv/exit + the
  stdio handle consts. The unit-result extern (proc_exit:
  fn(i32)) parses and links on both compilers. Externs are NOT
  first-class values ('static has no storage') — the shared
  raw_list takes a bool selector. exit stops execution at the
  call (exit: 7 pin; wasmtime agrees). Verified under wasmtime
  with REAL argv (argc 3 with trailing words) and --env.
- **SLICE J (std.wasi)**: fd_stat/fd_size/poll_read over
  fd_fdstat_get/fd_filestat_get/poll_oneoff. The ONE-OWNER map:
  time owns clock_time_get, rand owns random_get, process owns
  args/environ/proc_exit, fs owns the path set + seek/tell/
  readdir — wasi owns the fd-descriptor set + poll (no
  re-exports: no cross-package aliasing exists). poll is
  single-threaded by law; the deterministic shims: a 0-timeout
  clock fires, an open file fd reads ready (EOF is readable —
  poll(2)'s law), the stdio pipes never do.
- **THE GATE**: leg 6c (tools/fs_crossrt.sh) pins boot-vs-wasmtime
  agreement on the fs surface (stdout + exit + the on-disk tree)
  beside io_crossrt's 6b. Full gate green (rerun clean after a
  concurrent-run flake — running the suites while a background
  gate leg swaps the binary can fail a fork; the gate is
  exclusive now).
- **THE PROPERTY TAIL**: tests/std/props_fs joins the property
  suite (props2's deterministic-LCG pattern, its own file — the
  budget law): four families — the tree round-trip (40 distinct
  names, read_dir is exactly the set, sizes match, remove-all
  reads empty), append's length law (60 rounds of three random
  pieces, size == the sum), rename's existence invariant (old
  gone, new present, content preserved through the move), and
  seek's suffix law (read-after-seek(p) == content from p, 60
  rounds). Identical output under the self compiler's own binary.
- **The audit pass (post-wave)**: fs4_test pinned the remaining
  refusal/clamp edges and the shake-out FIXED three more real
  holes — the self VFS's rename(a,a) DELETED the node (POSIX says
  a no-op; the tgt==idx guard), both hosts' fd_write left the
  nwritten cell STALE on a failed write (the k.io_write tail reads
  it after dropping the errno — now zeroed first; the pre-existing
  disk-full edge), and the self VFS's seek CLAMPED where boot's
  lseek answers POSIX (negative = EINVAL refusal, beyond-EOF
  positions legal with reads yielding EOF — fd_read guards the
  cursor); std.fs gained the >4K path guard (put_path's -1
  sentinel threaded through every caller — a long path once
  walked OFF the 4096 scratch buffer into a checked-store panic).
  Perf: the fs path buffers size to the PATH (was a fixed 4096
  zero-fill per operation — O(len) now).

### 2026-10-07 (session 14 — W.R16 steps 1+3: the law text + the compiler alignment; defects 93 closed, 94 filed)

- opened 05:10. The uncommitted tree at open was the parallel
  native session's arm64 ISel — it landed as 44d044c five
  seconds later; this session never touched native/ (its slice
  5+ design notes, 47c2428, rode in mid-flight, docs only).
- **STEP 2 LANDED same session** (~06:00, see the W.R16 entry's
  second bracket for the full domain law + the modsys
  backward-scan regression + the string-literal tooling lesson
  + the canary-stability correction to the register's own
  prediction). 172 casts spent, boundary domains documented,
  W.R16's checkbox flips CLOSED — the tightening (step 4) was
  never this wave's to take. Commit f6d0110.
- **W.R16 STEPS 1+3 LANDED (both compilers).** Step 1: §20 (see
  the W.R16 entry). Step 3 PROBED FIRST — and the register's
  read-from-source account was optimistic:
- **DEFECT 93 CLOSED (both compilers)** — the registered
  "parity gap" was a miscompile, not a diagnostic divergence:
  boot accepted `xs[i64var]` (load AND store), `s[1.5]`, and
  `xs[1.5..2]` (self: the float bounds only), and every one of
  them emitted an INVALID module — the idx value fed an i32
  local verbatim (local.set type mismatch; `rho run` exits 20
  silently, wasm-validate names the byte). The fix is the lane
  law now in §20: the index site checks in the VALUE's own
  domain, then lands on the i32 address lane — emit_idx_slot +
  emit_bounds_check64 (boot), low_idx_slot/lane_to_i32/
  lane_to_i64 (self) over all four sites (load, both stores,
  the slice window — an i64-lane bound takes the whole window
  to the i64 domain; zext'd i32 lanes keep every unsigned
  comparison). THE LAW THAT MATTERS: 2^32+k TRAPS, it never
  silently reads xs[k] — pinned as the trap twin. The all-i32
  fast path is byte-identical (the allocation order idx-then-
  len is load-bearing; the first cut swapped it and moved the
  self canary — restored, both canaries stable through the
  whole landing). Self's refusal text aligned to boot's
  ("index needs usize, got '<t>'"); self's site wants were i32
  (the `make` count's too) — now usize on both, so the big
  literal twins compile everywhere.
- **DEFECT 95 FILED then CLOSED same session** — found by
  WRITING the comparator API: self's unify_into had no Ty.Fn
  arm, so a generic whose T appears inside a FN-VALUE parameter
  (`fn sort[T](xs: []T, less: fn(T, T) -> bool)`, or the
  minimal `fn app[T](f: fn(T) -> i32, x: T)`) never bound T —
  the fallthrough `same(param, arg)` refused the overload while
  boot's ck_unify descends TY_FN positionally. Fix: the mirrored
  arm (params pairwise + each return, positional, boot's exact
  law). This unblocks the whole comparator-algorithms family on
  the self compiler.
- **0.2.2 SLICE B LANDED** — std.collections: sort (STABLE
  insertion sort in place over the caller's storage, comparator
  as a fn value — no trait bound, no allocation) + binary_search
  (the same comparator's equivalence: neither side less; usize
  index per §20); std.utf8: bytes_starts_with/bytes_contains
  (raw-byte prefix/substring, no decode). Pin
  tests/std/algorithms (duplicate-key stability rows + the
  four-way binary search + the byte helpers, verified identical
  under both compilers' binaries). The items() copy law rode
  the pin's design: slices are fresh owning copies, so a Vec's
  sort goes through its items() RESULT, never in place through
  the Vec — the privacy sub-wave's constructor story is where
  that friction dies. Verified: selftest 2096/0, suites
  191/191 (+1), self canary byte-stable, fmt fixpoint,
  conformance clean, battery + superdiff green.
- **DEFECT 96 FILED then CLOSED same session (boot)** — found
  by WRITING to_text: ANY operator-trait-bounded generic called
  with a slice literal SEGFAULTED the checker itself — ND_SLICE_
  LIT read `want->u.elem` whenever want was non-NULL, and a
  tvar consumer (the generic's T) put a Sym in that union arm:
  the symbol id dereferenced as a Ty*. `rho check`, `rho run`,
  and the EMITTED module all died (the last under wasmtime —
  the crash was pre-emission, check-phase). Fix: the element
  want flows only from a TY_SLICE consumer (the empty-literal
  branch already guarded; the element branch now does too).
  Self was never vulnerable (its SliceLit matches Ty.Slice(_)
  before reading). Pin: diag/generic_slice_bound (the refusal
  IS the fix's proof; the two compilers phrase bounds refusals
  differently — boot names the bound, self names the
  instantiation — the expect rides the shared []i32).
- **0.2.2 SLICE C LANDED** — std.utf8: parse_i64/parse_u64
  (strict [+-]?digits over the whole string, u64-accumulator
  range law with the i64 MIN literal as the one accepted wrap)
  + to_text[T: Show]. Pin tests/std/parse (18 rows: both signs,
  the MIN, overflow past i64/u64 max, empty/sign-only/non-digit/
  leading-space refusals, the to_text forms — identical output
  under both compilers' binaries).
- **DEFECT 99 FILED then CLOSED (self, pre-existing — the
  property suite's first catch)** — an INLINE slice expression
  as str_from_bytes' argument read ALL ZEROS: the anchor's
  lowering did SlotGet(ptr) → Release(pair) → k.slice_copy —
  the release FREED the block before the borrowing copy read
  it (a let-bound argument survived on its binding's own
  count, which is why the corpus never saw it; boot's anchor
  keeps the pair alive through the call). Twin fixed in
  io_open (the kernel READS the path bytes — same
  release-before-use); slice_ptr/str_ptr keep their documented
  contract (the argument must outlive the call — a binding
  holds the count). Pins: tests/std/props (the deterministic
  LCG property suite that FOUND it — 200 random arrays through
  sort's permutation+monotone laws, 600 binary-search-vs-linear
  probes, the push/pop stack law, insert/remove round-trips,
  parse(to_text(x)) == x over i64/u64, base64 round-trips —
  identical on both compilers post-fix).
- **DEFECT 100 FILED then CLOSED (std.json, both compilers'
  surface, self+boot identical)** — the json property family's
  first run: parse misrounded decimals — 124999.875 parsed to
  124999.87500000001 (the scaled-add loop accumulated two ulps;
  the fixed-corpus pins only used ≤3-digit fractions). Fix: the
  digits accumulate into a u64 MANTISSA while it fits 2^53, one
  final division by the EXACT f64 10^k table (k <= 22, 5^k <
  2^53) — a single rounding, i.e. correctly rounded; exponents
  <= 22 ride the same table; wider mantissas keep the legacy
  path, documented lossy. Pins: props' json family (60 random
  depth-2 trees with escape-heavy strings round-trip
  encode(parse(t)) == t) + the per-case MISMATCH probe's
  124999.875 now clean.
- **SESSION TOTALS (final, 08:05) — 28 commits:** W.R16 CLOSED
  (steps 1+3 as 6482500, step 2 as f6d0110), defects 93/94/95/
  96/97/98 all filed AND closed the same session, 0.2.2 slices
  A-G (Vec/Map receiver family d6adebf; comparator algorithms
  67d68c1; parse/to_text a2dcd60; pipelines 857da92; encoding
  ed1a039; hash 1c0313a; ByteBuf dde4d2d + read_file 27dbb92),
  coverage rows (d8ea540, 5278ca0, 09a8219), the freeze-audit
  entry + read chunk 4096 (622365c), and sort's mergesort
  upgrade (fbd5013). Suites 199/199, selftest 2096/0, battery
  220/220, superdiff green, both canaries byte-stable
  throughout (no re-pin ever needed — the compiler's own source
  changes never move its emission). Plus defects 99 (the
  property suite's UAF catch) and 100 (json's decimal
  misrounding) closed with their property pins, sort's
  mergesort + json/ByteBuf perf rewrites, and the property
  suite itself (props + props2 — 8 families, ~1500 property
  rounds per run, identical under both compilers' binaries; the
  suite SPLIT when the combined compile outgrew the self
  interpreter's instruction budget — a known self-infra ceiling,
  not a language matter). The 0.2.2 line's remaining items are
  the KERNEL wave (std.fs/process/wasi — new syscalls on both
  kernels; deliberately NOT started: the parallel native
  session's slice-5 notes are designing the syscall floor and
  the one-tree-one-writer law says wait).
- **0.2.2 SLICES E+F LANDED** — E (ed1a039): std.encoding,
  to_hex/from_hex + to_base64/from_base64 (RFC 4648, '=' pad,
  five refusal categories), the pin rides the RFC's own
  vectors. F (1c0313a): std.hash, fnv1a64 + the SHA-256 port
  of boot/src/sha256.c (line-faithful per the plan's
  no-fresh-audit law) — streaming + one-shot, the FIPS vectors
  pin the block boundary and two-block padding paths, the FNV
  goldens cross-checked against python. Both identical under
  the two compilers' binaries. NOTE for the pkg wave: boot's
  lockfile digest can now ride std.hash through the self side.
- **DEFECTS 97 + 98 (BOTH CLOSED same session) — the std wave
  keeps shaking the self checker out.** 97: impl_trait_method's
  `!im.generic` excluded GENERIC impls from method resolution —
  `impl[T: Show] Show for Vec[T]` was invisible on self ("'Vec'
  is not printable", even with the module imported) while boot
  resolves it. Fix, three pieces riding the EXISTING
  owner-method instantiation registry: (1) the lookup accepts a
  generic impl when the receiver's App args match the impl's
  targs arities (ImplSym carries targ_names/targ_bounds; the
  impl decl's targs hold names only — the bounds verify at the
  declaration, a non-Show element refuses at the clone's
  lowering); (2) the printf check site MINTS the owner-method
  clone (facade-side mint_generic_show — impls.rho cannot, the
  module-cycle law keeps instantiate_method in the facade);
  (3) the lowering's Show dispatch finds the clone in
  ck.ginsts by template + targs and calls it (the template name
  has no code). Vec[i32], Vec[string], Vec[Vec[i32]] and the
  empty instance all print IDENTICALLY on both compilers — pin
  tests/std/generic_show. THE FIRST `pub mut var` ATTEMPT died
  on the grammar (no such surface); the re-derive-at-caller
  shape is the idiomatic answer. 98: a slice literal meeting a
  []T-typed param at a call site force-ASSIGNED (unify_assign
  T = i32 → refused) where boot lets the literal default and
  the call-site unify BIND T — self's SliceLit now takes the
  free path for a tvar-element want (empty literals keep their
  want unconditionally); `filter([2,3,4,5], odd)` compiles
  everywhere again.
- **0.2.2 SLICE D LANDED** — std.collections: fold[A, T] (pure
  index arithmetic, zero allocation, the accumulator an
  independent generic), map[T, U]/filter[T] (Vec results — the
  push grow needs no zero-safe element, so U may be any type;
  a []U result would need a zeroed make). Pin
  tests/std/pipelines (A≠T via the string join; U=Vec[u8] via
  the nested map→fold; the empty filter; identical output both
  compilers). NOTE the API shape the pin taught: fold takes a
  SLICE — a Vec rides through .items() (slices are fresh
  owning copies; the Vec-method friction dies with the privacy
  sub-wave's constructors).
- **DEFECT 94 FILED then CLOSED same session** — negated
  literals under unsigned wants: boot's ck_int_fits unsigned
  arm ignores the negated flag, so `let x: u8 = -1` gave 255
  and `xs[-1]` compiled (traps 101 via the wrap) while self
  refused "does not fit". §0.2 bans making boot refuse, so the
  alignment is self wrap-accepts: int_fits's negated arm now
  keeps each unsigned width's own max (the signed MIN envelope
  is untouched — defect 90's -200-under-i8 pins stay green),
  and fold_consts stores the LANE READING per the 90/91 law
  (unsigned annotations wrap through wrap_u64 — which gained
  its Usize case — signed keep the sign-extended reading;
  `const N: u8 = -1` folds to 255 on both, the pre-fix self
  fold printed the raw u64 -1). Pins: params/neg_unsigned
  (the four widths' wrapped readings + the fold/let twin +
  the u8 wrap arithmetic + the usize word) + the comptime
  fuzz's new negated-under-unsigned leg (const FOLD vs
  runtime LET, boot-internal 120 rounds). Verified: selftest
  2096/0, suites 189/189 (+1), self canary byte-stable, fmt
  fixpoint, conformance clean, battery + superdiff green.
- Pins: lang/index_lanes{,_trap}, index_usize_lit,
  slice_lanes{,_trap} + diag/index_bool (§11 row T20; goldens
  verified under wasmtime on BOTH compilers' binaries — the
  13-shape probe matrix exited identically everywhere before
  anything was pinned). fmt fixpoint: check/lib.rho and
  lower.rho were ALSO carrying foreign drift (pre-existing,
  lines far from this session's edits) — fmt applied whole-
  file, mechanical. Verified: selftest 2096/0, suites
  188/188 (+6), superdiff 184/0/4, conformance no-empty-rows,
  both canaries byte-stable, fmt fixpoint on every touched
  file. Step 2 (spend the ~1007 casts) is W.R16's open tail —
  the 4 native/ files with casts stay for the native session.

### 2026-10-07 (session 13 — the route directive: 0.2.x finishes the language, 0.3.0 = native, 0.4.0 = register)

DOCS-ONLY COMMIT, no code touched (a concurrent session was mid-slice
on native/, so the tree was left exactly as found).
- **THE ROUTE (plan §2 + §11 D35, recorded 2026-10-07).** The 0.2.x
  line now finishes the BASIC LANGUAGE first; the two later releases
  are scheduled instead of parked:
  - **0.2.x** — the index/`len` unification to `usize` is the
    **FIRST item of the line** (new `W.R16`, ahead of every std item
    in `W.next (0.2.2)`), plus `Clone` and method-level gparams made
    explicit in `W.next (0.2.3)`.
  - **0.3.0** — the native backends (Phase N, previously "0.2.x+"
    by label only: a header tag with no date, which is why it sits
    above Phase W in this file; the position is historical, the
    version is now 0.3.0). Two surface moves ride it:
    `intrinsics.native` (D6, which had no consumer in 0.2.3) and the
    index **tightening** (plan §2.2 step 4).
  - **0.4.0** — the old unscheduled 0.3.0 register, now **ordered by
    dependency and classified** (`W.register`, plan §2.5): tuples →
    associated types → `#[repr(C)]` by-value → `dyn` → the three std
    packages. **Automatic `Ord` derivation is NOT scheduled** — D27
    keeps `Ord` non-derived and `type-system.md §15` states "no
    lexicographic auto-derive"; it is recorded as a reconsideration
    item.
- **WHY THE TIGHTENING CANNOT RIDE 0.2.x** (the load-bearing
  finding): `xs[i64var]` compiling today and being REFUSED tomorrow is
  an added refusal, which §0.2 bans outright — A1 admits new token
  sequences, A2 admits new *compiling* programs, and neither admits
  "this used to compile". It is also the only genuinely valuable part
  left: natively `xs[i64var]` is an out-of-bounds read, so the
  breaking window belongs with the backend that makes it a safety
  matter. Until it lands, nothing is unsound — the runtime check
  stays on every non-`usize` index (bounds-check elision only ever
  covers the *proven* forms), and `xs[-1]` traps 101 today.
- **L4's baseline measurement was wrong in two of three clauses.**
  `std/collections` has no `len` method at all (no `fn len`, no
  `.len()`), and the builtin `len` returns `usize` on BOTH compilers
  — so the mismatch was never in `len`. The casts are 1007 now (869
  at baseline), nearly all `len(x) as i32`. A dated correction block
  sits under the L4 row; the baseline number stays untouched per
  §14.
- **THREE PARITY/CITATION DEFECTS FOUND, all fixed here or recorded:**
  (a) the index rules differ per position AND per compiler — boot
  `ty_is_int` (any integer width), self `i32|usize`, slice bounds
  unchecked on both (`xs[true..false]` compiles); no portmap skip
  covers it. Read from source, NOT probed on the self side: boot was
  not wired to the driver at the time and `rho-self` shares
  `build/selfcli.txt`, which the one-tree-one-writer law forbids
  touching while another session works. (b) `plan` §0.2 said
  "Anything in §4 (the 0.3.0 register)" — §4 is threads, the register
  is §2.5; a reader would have read it as "0.2.x must not contain
  threads". (c) `check_expr.c` carries two contradictory diagnostics
  for one concept: "index needs usize" vs "the make count needs
  i32".
- Phase N's entries also gained **slice 2** (`b7ccb12`, the static
  ELF64 writer + docker exec smoke), never recorded before, with its
  honest limits: the demo bytes are hand-written (no real rho program
  has been compiled natively yet) and `native_smoke.sh` is not a
  gate leg — it SKIPs without docker, so nothing guards slices 1–2.
- session 11's log header was dated 2026-10-06 while both of its
  commits are 2026-10-07 00:31/01:59 (the session crossed midnight);
  corrected to 2026-10-07.

### 2026-10-07 (session 12 — defects 87/88/89 closed; the W.R12/R13 anchor tails land)

- inherited the coverage-hardening tail UNCOMMITTED (session 11's
  last edits): committed as 25b9a51 (checktest edge rows +
  battery R5c3 budget split + the R3c2 in-loop reassign keep —
  the inherited row was defined but never pushed, and a stray
  duplicate rode the R5 family; both repaired before landing).
- **DEFECTS 87 + 88 CLOSED (boot, 727e14e)** — found by probing
  the fake-clock idiom. 87: a comptime-if condition folded with
  a NULL ambient type and every width helper reads NULL as the
  i32 default — an i64/u64 const comparison truncated to 32
  bits (1730000000000000000 > 0 folded FALSE), a --set override
  at 64-bit width silently took the dead branch, and --set on
  unsigned annotations >= 2^63 was strtoll-clamped into refusals.
  The self compiler compared at native width and was CORRECT —
  a pure differential divergence no corpus row exposed. Fix:
  CVal carries its annotated birth type (vt), the binary/unary/
  as folds pick the widest of ambient + operand types
  (signedness follows the winner), arithmetic propagates it.
  88: a VALUE-form if over a comptime-known condition failed at
  emit — emit_expr's ND_IF re-emitted the condition and BOTH
  branches, walking Sem-less nodes ('emit: unresolvable name');
  the value path now honors comptime_live like emit_stmt always
  did (the live block emits as the value, any slot count).
  Pins: tests/params/comptime_width_test.rho (8 rows) +
  comptime_width_set_test.rho — both files run under BOTH
  compilers (legs 2 + 2d), keeping the floor divergence-free
  both ways.
- **DEFECT 89 CLOSED (self, 180707d)** — exposed BY the d87 fix
  (boot went right, self then went wrong on the NEGATIVE side):
  the IR fold compared Cmp immediates wrapped at the
  instruction's dst type — for a comparison that is the RESULT
  type (Bool), and wrap_bits(-1, Bool) zero-extends into a
  positive reading: `const NEG: i64 = -1; if NEG > 0` took the
  then-arm while the checker's own const folds said false. The
  immediates are extension-correct by invariant, so the Cmp fold
  now compares the readings directly. d87 refinement in the same
  landing: fold_expr's literal cases never wrote vt, so a
  caller's UNINITIALIZED CVal leaked a stale Ty* into
  fold_eff_ty — fuzz seed 153's (-51) >= 24 trap resurrected
  (emtest int_width_law went red and caught it); fold_expr now
  zeroes its out at entry.
- **THE W.R12/R13 DEFERRED TAILS LANDED (180707d)** — the part of
  W.R12/W.R13 that 'rode R10' fell through when R10's tail
  closed: std.time.now() over the clock anchor (the extern lives
  in the package, the 16-byte result assembled LE in pure safe
  rho), from_unix_nanos for the FAKE-CLOCK IDIOM (root const +
  comptime-if + --set; the anchor call prunes under the set, so
  goldens hold on every runtime), std.rand.seed_from_os() over
  random_get (the ONE explicit entropy entrance), and the self
  runner's two host shims byte-matched to boot's interpreter
  (ts=1/resolution=1; 0xA5 ^ (i & 0xFF)) — the deterministic
  answers ARE the contract the interpreted floor pins against.
  Pins: tests/std/time_now_test.rho + tests/std/rand_os_test.rho
  (both compilers, M11 style).
- **DEFECTS 90 + 91 CLOSED (both compilers, 998cc25)** — found by
  comptime_width_fuzz's first real run (7/120 twin divergences;
  the fuzz row itself landed db00295 with a generator
  sign-extension bug — u64 >> is logical — whose out-of-range
  rounds manufactured the defect-90 programs that exposed the
  hole; post-fix those rounds pin the REFUSAL parity instead).
  90: a const's initializer was NEVER checked (no ND_CONST
  branch in the module-bodies pass) — a bare out-of-range
  literal under a narrow annotation compiled and EMITTED its raw
  value (52171 under i16) while the fold read the wrapped
  reading: the folded and runtime forms of one program diverged
  (the let form always refused). Fix: the let law's literal fit
  applied to const decls on BOTH compilers — bare literals and
  their negations; non-literal inits keep the wrap law
  (127 + 1 folds to -128 at i8, exactly like the runtime binop).
  91 (boot, pre-existing): wrap_int zero-extended signed narrow
  readings into the stored value and the emitter reads it raw —
  a negative narrow const printed 255 for i8 -1 / 65533 for
  i16 -3 (self and the let form were correct; the shape is rare
  in real code). Signed widths now store the sign-extended lane
  reading. superdiff's skip list gains the two §8.x anchor rows
  (clock/random are REAL under wasmtime — the law itself).
  Pins: tests/diag/const_literal_fit_test.rho + _neg_test.rho.
  selftest 2096/0, suites 180/180, superdiff 176/0/4, both
  canaries byte-stable.
- **DEFECT 92 CLOSED (both compilers, 71c098d)** — found by the
  fuzz's new cast leg (26/120 twin divergences): the comptime-if
  path folded the condition FIRST and never type-checked it, so
  a foldable ill-typed mix compiled in const context on boot
  ((A + 3 as u32) > B as u32 — 'as' binds to the 3, a u64+u32
  mix) while the let/param forms refused AND the self compiler
  refused it at LOWERING ('lowering:' diagnostic) — a pure
  boot-vs-self divergence plus an intra-boot inconsistency. Fix:
  the fold still drives the prune but the condition checks in
  the comptime arm on both compilers (the statement form routes
  through the same ck_expr site on boot; self checks its expr
  and stmt sites). Pin: tests/diag/comptime_cond_type_test.rho.
  selftest 2096/0, suites 181/181, superdiff 178/0/4, both
  canaries byte-stable. The fuzz now carries the cast leg
  permanently (both operands through a second random type).
- Verified per landing: selftest 2095/0, suites 178/178, fmt
  fixpoint on every touched file, canary byte-stable. NOTE: a
  parallel session is in flight on N1.0 slice 3 (amd64 ISel,
  backends/native) — left untouched; its landing (e7f734d)
  raced the battery's W.R5c6 split out of the tree, restored
  and recommitted (f7eb9ba) once verified green standalone.

### 2026-10-07 (session 11 — W.R5 cut 6 lands, W.R5 closes; W.R3 cut 2 lands)

- inherited W.R5 cut 6 UNCOMMITTED from session 10 (the
  const-width window, both compilers, implementation only):
  the self side did not even compile (`Node has no field
  'elems'` — the self parser parks slice-literal elements in
  `pats`, not `elems`; and `mut` is part of a param's type, so
  `wr5_cw_written_has(mut written, ...)` must declare it). The
  probe matrix ran FIRST on both compilers before any pin was
  written (7 frees + 8 keeps each; ugrep false-negatives on
  wasm binaries bit once — the interactive shell's grep must
  be `command grep`).
- **W.R5 CUT 6 LANDED same session** (see the W.R5 entry for
  the full shape). The keep-family battery row taught the
  trap idiom: a bounds panic is the kernel helper's
  proc_exit(101) — the run COMPLETES (ok=true, exit_code=101,
  message on stderr), never a wasm trap; assert on exit_code +
  out2, not on trap.
- **W.R5 CLOSED** (M3 complete): six cuts across two
  compilers, each with drop/keep pins and a dedicated
  semantic-twin fuzz row; portmap rows registered for the two
  new checktest cases. Canary refreshed (seed.wasm
  17953→17876B) per the 2f law. Verified: selftest 2052/0,
  suites 174/174, superdiff 172/0/2, battery_selfrun 68/68,
  gate green. NOTE: the gate's leg 2f guards a SECOND canary —
  seed.self.wasm (the self-built one); an emission change on
  EITHER side refreshes its own artifact in the same commit.
- **W.R3 CUT 2 LANDED same session** (self-side, cross-block
  store-to-load forwarding — see the W.R3 entry). The
  budget-exhaustion failure mode is now on record: a dense
  per-candidate dataflow state blew 4 battery rows; the
  sparse state landed instead. `Option as i32` = the enum tag
  (a silent, maddening wrong-successor bug).

### 2026-10-06 (session 10 — defect 86 closed; W.R5 cut 5 in flight)

- **DEFECT 86 FILED AND CLOSED same session** (a forged proof in
  the W.R5 walks, both compilers): match-arm patterns BIND, and a
  pattern binding a tracked name (`match o { Option.Some(i) =>
  xs[i] }` under `while i < len(xs)`) shadows the counter inside
  the arm — the name-based marker proved the SHADOW's accesses.
  The probe was unambiguous: `Option.Some(999)` inside a cut-2
  loop printed a silent garbage `0` and exited 0 where the
  different-name twin trapped 101. Fix, both sides: a
  pattern-binds walker (pat_binds_name / wr5_pat_binds over
  PAT_BIND, PAT_OR, PAT_VARIANT, PAT_STRUCT — struct patterns
  ride a later wave but the walker already covers them); the
  mark walk poisons every tracked name the arm's pattern binds
  (the arm GUARD still proves — it runs before the bind takes
  effect); the sign and snapshot scans refuse outright. Precise,
  not blanket: a pattern binding a DIFFERENT name still proves
  the counter's accesses. Pins: checktest
  pattern_shadow_keeps_check (variant shadow cut-2 + cut-3 rows
  keep-and-trap, or-pattern shadow row, precision row) + the
  battery's defect-86 row (3 keep probes + the free twin +
  self_run trap/60 checks); portmap registered. Corpus clean:
  suites 174/174, superdiff 172/0/2, battery 198/198 (199 with
  the new row), selftest 1986/0. TOOLING NOTE: the interactive
  shell's grep is ugrep, which false-negatives on wasm binaries
  — byte checks there must use `command grep` or python (the
  checktest harness's own sh() → /bin/sh grep is unaffected).
- inherited W.R5 cut 4 UNCOMMITTED from session 9 (verified
  green, committed as 987ebb3 at the session's open).
- **W.R5 CUT 5 LANDED same session** (the if-guard form, both
  compilers, 7 corpus sites): the sign source generalized to
  ANY lhs-signed strict-`<` while guard — entering the body
  pins a signed lhs <= MAX-1 whatever the rhs evaluates to
  (the method form now validates the same anchor/region/body
  discipline as the len form). DISCIPLINE NOTE: the battery
  row arrived as ONE block and exhausted the harness's
  per-block interpreter budget (14 in-process builds) — split
  frees/keeps into two rows; the budget is per row by design
  (boot's fork-per-case law). The probe matrix ran FIRST on
  both compilers before any pin was written (10 probes each,
  identical verdicts).

### 2026-10-06 (session 9 — W.R3 cut 1 lands)

- inherited the escape pass UNCOMMITTED from session 8's
  follow-on (pass + pipeline wiring + battery row + the zz_ir
  dump tool). The pass itself was already correct on both of its
  own probes — the battery row was what was red: it pinned
  `!str_contains(wat, "k.alloc")`, but the WAT renders kernel
  call sites BY INDEX (`call 7`); the name string only ever
  appears on the fn definition, so the assert matched the
  always-installed kernel fn and failed while the elimination
  had actually happened (the escaping twin's assert passed
  trivially through the same def). Re-pinned on
  driver.dump_ir(path, "escape") with a vacuous-pass guard.
- 12 soundness probes then covered the guard surface end to end
  (loop-carried, returned, closure-captured, stored-into-
  aggregate, 68-byte, managed-field, CallFn-arg-fed, if-block,
  alias, mutation-then-read): classification correct on all,
  behavior byte-checked under wasm-validate + wasmtime. The
  canary seed eliminates nothing (4 k.alloc before and after) —
  both canaries byte-stable, no re-pin.
- DEBUG TOOLING: zz_ir.rho (the --dump-ir wrapper, `after` names
  the pass to stop at) earned its keep twice in one session —
  root-causing the WAT pin took one IR dump, not an emitter
  instrumentation pass.
- **W.R5 CUT 3 LANDED same session** (the signed idiom `i <
  len(s) as i32`, both compilers — the corpus's most common
  loop shape, 98 sites, now check-free): the proof is a sign
  INDUCTION over the binding (anchor + write discipline), not a
  guard reading — the guard alone proves nothing for a signed
  counter. The wrap law drove the discipline: one `+1` per
  iteration is exactly what cannot wrap (the guard pins
  i <= MAX-1); everything looser could wrap negative and slip
  the next guard. Two expectation flips landed WITH the cut
  (checktest p5 + the battery cut-2 twin) — they were pinning
  cut 2's limitation, and watching them go red was the
  red-first evidence for the cut itself. MIRROR BUG worth
  remembering: self's `assign_op` carries the TOKEN name
  (`"+="`), not the operator (`"+"`) — the first mirror
  compiled clean and silently proved nothing until the probe
  matrix caught it (the matrix also caught the battery-file
  `let frees` missing `mut` — 62 cascade failures, one fix).
- **W.R5 CUT 4 LANDED same session** (the snapshot form `let n
  = len(s); while i < n`, both compilers, 33 sites): rides the
  cut-3 block pass with a region scan instead of a sign
  induction — the len-call init shape IS the usize proof. TWO
  mirror bugs caught by the probe matrix before any pin was
  written: (a) a python-rewritten function span silently
  DELETED the snapshot helpers between the pass and its caller
  — the self build failed with stderr swallowed and a STALE
  wasm answered the probe (always check the build rc, never
  trust an artifact you didn't watch get written); (b) the
  self mark walk's access check tested only ivar/base while
  boot had been refactored to a poison-set test — the body-
  shadow-of-n row (neg5) diverged self=free/boot=keep until the
  twin was aligned. The matrix-first discipline (run the
  probes, THEN write the pins from the observed matrix) is what
  caught both.

### 2026-10-06 (session 8 — W.R15 lands; W.R4 T2 + W.R5 cuts in
### flight)

- **W.R15 LANDED** (both printers, one wave): the closure inline
  branch deleted end to end — `block_inline_ok`/`ctrl_inline_ok`/
  `f_block_inline` gone from both fmt.c and the mirror, closure
  bodies print through the R14 sdepth discipline. The ORDER was
  followed as written: goldens hand-written FIRST, watched RED on
  both printers (boot fmttest 3 rows; self battery 2 rows), then
  boot, then the mirror. THREE stdout-derived goldens re-pinned
  from the law (want, want3, AND the verb-fixpoint row — one more
  than the TODO predicted, all the same disease). 7 files
  re-flowed (31 closure literals); both canaries byte-stable —
  the re-fmt'd canary SOURCE builds to the pinned seed.wasm bytes
  (codegen is layout-independent; verified by building the fmt'd
  text and cmp'ing before the re-fmt landed).
- **Concurrency lesson (hit twice): `build/selfcli.txt` is shared
  global state.** A rho-self invocation from another cwd while the
  gate's leg 2d is mid-flight poisons the request file and fails
  the leg spuriously ("probe2.rho: cannot read"). Same class as
  the parallel-session law: one tree, one writer — never touch
  rho-self while a gate/superdiff runs, and re-run a gate that
  fails on a leg you were concurrently probing.
- W.R4's T2 tail (unused eq/hash walkers) root-caused boot-side:
  the step prescan seeded from FIELD SHAPE (`struct_has_nonscalar
  || decl_demanded`) so every managed struct in a module carried
  k.cmp/k.hash walkers regardless of use, while the mirror
  registers at == lowering sites (lazy by construction — T2 is a
  boot-only cut). The plain struct == path never marked
  cmp_demand at all (only Option args, enum payload graphs, and
  the hash admission did). Edits: == admission records the
  operand (check_expr.c), the prescan seeds demand-only
  (emit_eq.c), a checktest row pins absent/present per use. In
  flight at this entry; the canary re-pin rides the landing.
- **T2 LANDED same session**: selftest 1924/0 (the new
  cmp_steps_on_demand row green; the canary row re-pinned
  91298fab→cbc46841), suites 174/174, battery 194/194. Probe
  metric: a never-used managed struct drops its 2 walkers (105
  wat lines, 217 bytes). The accidental diag-text drift ("its
  home module" vs "the home module") was caught reviewing the
  stash diff before it could reach a commit — diag texts are
  parity-pinned; retype nothing.
- **W.R5 CUT 2 LANDED same session** (the `while i < len(s)`
  dataflow, both compilers): guard-proved manual accesses drop
  their bounds check. The soundness shape is worth remembering:
  the same-type law makes the counter usize (non-negative by
  TYPE — no init/step tracking needed), only the CALL form of
  len proves (a user method len may return a signed count), and
  the signed `as i32` idiom is deliberately unprovable — that is
  why the corpus's most common loop shape still carries its
  check (a later cut with init/step tracking widens it). The
  dedicated fuzz row is a TWIN differential: `len(s)` vs
  `len(s) + 0` — semantically identical, syntactically
  unmatched, so one build eliminates and the other keeps every
  check; 120 random programs, stdout+exit must agree. Red-first
  honored on the drop/keep row (9 red rows pre-change).
  Selftest 1936/0, battery 195/195, suites 174/174, superdiff
  172/0/2, canary byte-stable.

### 2026-10-04 (session 2 — Phases P/E land; the 2000-line debt mapped)

- **P1.1+P1.2, E1.1, E1.2 landed** (780d399, dd8107f, 3cd0e28) —
  see their entries above. N1.0 slice 1 landed (8b777a8): the
  native target tables + linear-scan regalloc + asm fixup infra, 8
  white-box rows, not yet driver-wired. Gate green with the new
  plugin leg (2h); selftest 1842/0; suites 140/140.
- **The 2000-line debt, precisely mapped.** Six files over the law:
  ir/lower.rho 8212, compiler/lib.rho 5343 (the facade's white-box
  battery — splittable by suite families), check/lib.rho 3052,
  boot/src/kernel.c 2690, boot/src/emit.c 2579,
  backends/wasm/irgen.rho 2380. The lower.rho split is NOT a
  mechanical carve: the statement/expression/call/closure family is
  one mutual-recursion knot (~3300 lines), rho module imports
  refuse cycles (probed: "module cycle through ..."), and the
  natural break — fn-valued hooks on the Lower struct — needs a
  hook signature mentioning Lower itself, which is EXACTLY defect
  66 (self-referential fn-field signatures fault boot's layout
  walker; guards landed, the layout law rides a later wave). So:
  the leaf layers (state/scopes/bindings ~717; the ops family
  ~1378; strings/data ~1473; enums/match ~1310) extract cleanly and
  SHOULD; the knot waits on defect 66. The F-wave (check/lib.rho →
  expr.rho) is blocked on the same defect.
- Probe law for pkg/lsp work: t_ok never aborts (a NULL rfile into
  t_eq_str segfaults — stdout buffering hides the FAIL line first);
  probe via stderr. system() returns 256*exit. C string needles
  with raw UTF-8 bytes die in text pipelines — write \xNN escapes.

### 2026-10-05 (session 3 — defect 74's guard tail + the emission
### lane family; the child completes; mut-param defect filed)

- **The defect-74 fix needed its saturation guard** (found by the
  gate's 2e fmt leg HANGING on comptime/diag): with fill counting
  occupancy and the abort walk decrementing, the load factor can
  drift low and never fire a grow — a fully-claimed table then
  sends memo_find's probe into an endless loop. Guards: find
  returns a defined miss after cap probes; the grey-insert wraps
  its probe in an outer retry LOOP that grows and re-seeds on
  saturation (a bare k_v(LOOP) with BR_IF 1 is a FUNCTION RETURN —
  block-wrap retry loops). Mirrored both kernels; canaries
  refreshed.
- **The child build now COMPLETES under wasmtime** (~2.7min,
  3.67e12 instructions, peak 1.85GiB — near the 2GiB i32 ceiling;
  shrinking it is the walker debt's work). The first-ever child
  artifact then failed wasm-validate — the emission lane family,
  fixed in three places (irgen): (A) a forward callee (generic
  clones lower after their callers) fell back to i32 lanes for
  u64 args AND immediates — the fn pre-pass now records every
  fn's param SLOT lanes (planes_of) and the fallback consults it;
  (C) emit_cmp hardcoded f64 float ops (f32_bits' NaN self-check
  compared f32s through f64.ne) — the F32/F64 selection now rides
  lane_of(ot); (D) an F64v immediate parks in the callee's f32
  param lane. With (B) — the parallel session's low_q pair-payload
  fix in lower.rho (defect 76: a `?`-unwrapped string/[]T payload
  copied only the ptr slot, rd_new fed one lane of two) — the
  child artifact validates.
- Four lane-family tests land (f32_cmp_lane, imm_lane,
  eq_memo_leak, q_pair_payload); suites 144/144, selftest 1842/0,
  gate green, probe artifacts deterministic.
- **FILED (unfixed): a `mut` non-self param rejects every call**
  — `fn f(mut v: Vec[u8], n: i32)` and `fn f(mut b: []u8, n)`
  both fail overload resolution from any caller (mut self
  receivers are fine; the libs' own mut-param calls compile —
  the discriminating condition is not yet isolated). Repro:
  tests/lang scratch with take_mut_slice.
- The fast diagnostic for child-workload defects: run the same
  boot-built module + request under WASMTIME — it reproduces
  interp-only-looking traps in minutes WITH a full backtrace
  (the ~120min trap was diagnosed this way: k.eq_memo_grow at
  1.97GiB, fault past 0x80000000).

### 2026-10-05 (session 4 — the mut-param filing closed, defect 75
### falsified at three shapes, the irgen split LANDS)

- **The filed mut-param defect does NOT reproduce.** Every shape
  is green through BOTH boot and self: second-position mut, two
  muts, mut string, Vec[T] generic, overload sets, named args,
  method + extra mut, cross-module std (put_uleb(mut out, …)),
  local-module import, field-access argument. tests/lang/
  mut_param_test.rho pins the family (suites 145/145; pins in
  gate.sh/testruntest.c/tests/out.txt); the refusal direction
  was already pinned by checktest's mark-missing/mark-extra rows.
- **Defect 75's "ANY module-set growth hits it" claim is
  FALSIFIED.** Three growth shapes, each running the FULL battery
  in a staged tree copy: (1) two stub modules — green; (2) Gen +
  14 leaf fns/consts carved out — green; (3) plus the emit family
  (emit_bin/cmp/conv, lane-conv, callee_results…) — green. The
  passing battery's RSS is flat (~263MB — no monotonic heap
  climb), and the three originally-broken blocks sit MID-battery
  with later blocks passing (not cumulative exhaustion). The
  original trigger stays unknown; the defect stays OPEN but its
  blocker argument is dead.
- **The irgen 2000-line debt is PAID on that evidence**: the
  carve landed as backends/wasm/irgen_base.rho (566 lines: Gen,
  the lane/wrap primitives, the slot/hash-step leaves, the emit
  family — every edge down); irgen.rho is 1977. A pure move:
  selftest 1842/0, battery 184/184, BOTH canaries byte-identical,
  diffself floor 26/26. A DEEPER carve is verified and staged:
  the knot itself (gen_one/gen_body/gen_inst/gen_call/gen_call_fn
  + set_args/load_row/load_val/pool_str/loop_depth) also moves
  down — irgen 932, irgen_base 1637, battery green, canary
  identical, floor 26/26 — landing with the lib.rho split below.
  Remaining over-2000 after both: check/lib.rho 3052 (defect 66)
  — the last blocked one.
- **The lib.rho battery split is verified and staged** (lands
  after the ring closes): lib.rho 5343 → a 9-line facade (it
  re-exports nothing; consumers import subpackages directly) +
  battery_{front,stmt,wasm,ir,selfrun}.rho (1172/1207/1491/616/
  1170) on the collection law (kernel_battery.rho's precedent);
  the shared helpers go pub where they live (str_contains/
  load_check/vec1 in stmt; ktest_*/wkld/wrun_one in wasm;
  lower_src_fn/lower_pass in ir; self_run/fn_decl_of/
  layout_key_of/fmt_once in selfrun) with two cross-imports.
  Verified: check green, battery 184/184 (same wall time — the
  value is the law and the blast radius, not speed), canary
  byte-identical, floor 26/26, fmt clean, facade validates.
- The interp child leg DIED AT THE 4h ALARM (exit 142, ~226min
  CPU, RSS waves 113–225MB — no leak explosion, the defect-74
  guards hold under interpretation; artifact unwritten: the leg
  needs >4h). Relaunch with a longer cap from the post-split
  tree after the gate; the ring then closes on the split tree.
- Tooling notes: rhowasm.js's staged-tree run() is a
  selfcli.txt-safe harness for self-compiler probes (stage all of
  std/ — the loader wants std/io/lib.rho; verbs build/fmt/run,
  NOT check; stderr is not captured). rho check on a NESTED
  facade (backends/wasm/lib.rho as root) cannot resolve up-level
  uses by design — always check from libs/compiler/lib.rho.

### 2026-10-05/06 (session 7 — PHASE H EXIT: H2.2 + H2.3 DONE; defect
### 83 found+fixed same night; the 0.2.0 release verified on three
### platforms)

- **DEFECT 83 (both compilers, found by the gate's wasm-validate
  leg over the new closure-lanes pin, commit 7d2ebee):** float
  statics and f32 arithmetic were mis-laned end to end. boot parked
  a float static store in the default i32 temp (type-invalid since
  B7.6 — no suite ever WROTE a float static, and the in-process
  interpreter is lane-lenient so everything ran); self's GSet
  immediate arms pushed i32.const into i64 statics and f64.const
  into f32 statics; and self's emit_bin float-kind arms (FAdd/
  FSub/FMul/FDiv) hardcoded the f64 lane — every UNFOLDED f32
  arithmetic in a self-built module was type-invalid (existing f32
  coverage folded, compared, or was f64; defect 75 fixed emit_cmp's
  exact twin and the bin arms were missed). Pins:
  lang/static_floats_test (floor row). Debug lesson: after the
  maps-for-maps reasoning went in circles, a two-line printf in
  gen_inst (enum `as i32` = tag) found the lane disagreement in
  one run — instrument first when two immutable maps disagree.
- **night4's staged kernel_eq.c d80 port carried one extra
  OP_END** — unbalanced blocks; the selftest's bodies_end_cleanly
  row named k.eq and 42 rows cascaded (the C twin of the verified
  rho fix had a miscount; staged-but-never-executed fixes are
  UNVERIFIED fixes). Fixed before any commit landed; the parallel
  session's 294c92d swept it in with night4's staged set.
- **H2.2 CLOSED — both roads, byte-identical:** the ring
  (tools/ring.sh --skip-child on the final tree): boot == mirror
  == child/grandchild on hello bytes, the defect-80 500k eq-abort
  row linear on both compilers natively, closure lanes native on
  both. The interpreter road: the in-process child finished in
  35 wall-minutes (the >6h alarm deaths were defect-80's memo leak
  amplified inside the interpreter's own kernel) and the interp
  child is BYTE-IDENTICAL to the wasmtime child (1980861 bytes) —
  determinism across engines at whole-compiler scale.
- **H2.3 DONE — the 0.2.0 release verified on every platform:**
  dist/ = rho-boot-0.2.0-darwin-aarch64 + linux-arm64 (musl cross)
  + linux-amd64 (built INSIDE alpine's native musl gcc under qemu
  — the host's musl-cross-make x86_64 install is an empty shell)
  + rho-0.2.0.wasm (determinism double-build byte-identical,
  wasm-validates) + SHA256SUMS. Each linux platform verified under
  docker: hello smoke + the FULL suites 154/154 + the canary
  byte-compared against the committed pin; darwin canary identical.
  Design split made explicit: --selftest is a DEV-TREE surface
  (perl/python3/wasmtime legs, ./build/rho paths); the distributed
  binary's verification = suites + canary, fully self-contained.
- **The portability set (musl GCC's stricter analysis; Apple clang
  silent on all of it):** -Wformat-truncation buffer math (two
  127-byte %s pastes vs cmd[256]), -Wparentheses on the (i64)-1
  cast chain, the sleb decoder's negative left shift (real UB),
  %llu/PRIu64, POSIX visibility (musl hides realpath behind
  _POSIX_C_SOURCE; Apple hides mkdtemp behind ANY feature macro —
  the fix is _DEFAULT_SOURCE under #if !defined(__APPLE__)), and
  mods_std_dir now probes the binary's OWN directory for std/
  before ../std (the released layout sits beside std/, and the
  old ../std-only law broke every use-std program in it).
- **DEFECT 84 (found by the whole-surface native superdiff —
  every suite program through BOTH compilers under wasmtime;
  tools/superdiff.sh now carries the methodology): four real
  self-side divergences + one crash, all fixed same night.**
  (a) self's request-protocol build errors printed BARE messages
  (no path) — the diag suites' // expect: substrings match through
  boot's "path:line:col:" rendering (often via the FILENAME), so
  five programs "diverged"; the build verb now prefixes the path
  (full span rendering stays future parity work). (b) three
  message texts aligned to boot's exact wording: the bare-variant
  payload arity ("variant 'Ok' takes...", was the qualified
  'Result.Ok'), the call-arg typing ("argument N of 'f' has type
  X, expected Y", was "the argument wants..."), and the struct
  field init ("field 's' is 'string' but the initializer...", was
  "the field 's' wants..."). (c) the real crash: a self-embedding
  enum (enum T { A, Sl(T) }) drove the self compiler into
  `call stack exhausted` — boot's decl-time ck_enum_cycles law was
  never ported; check_all now runs the identical guard (slice/
  weak/struct = the three legal indirections), boot's exact
  refusal text included. After the fixes: superdiff 152 pass /
  0 fail / 2 skip (io_test + 083 harness artifacts), battery
  184/184, self canary stable, suites 154/154.
- Historical filings swept post-tag: the chained-store checker
  hole (`a.b.c[i] = v` through a mut binding) is STALE — probed
  on both compilers at v0.2.0: boot and self both emit valid wasm
  and store correctly (the d78/d79 emission work fixed it in
  passing); make-count parity and const-string statics were already
  closed; the i64-loop-local filing stays no-repro with its
  standing probe shape. The full f32 lane neighborhood swept with
  10 shape-probes (closures, all static widths, fields, slices,
  enum payloads, generic monomorphization, Vec[f32]) — identical
  across compilers everywhere.
- Network laws recorded for this host: docker hub unreachable —
  docker.m.daocloud.io mirror; alpine's apk CDN hangs — the tuna
  mirror; ~/cross aarch64 works, x86_64 is broken.

### 2026-10-05 (session 6 — DEFECT 79 CLOSED AS SPEC-CORRECT: fresh
### owning slices; the slice-OOB pins; the make-count parity fix)

- **DEFECT 79 IS NOT A BUG — it is spec §5, verbatim:** "Slicing
  yields a **fresh owning slice** (the elements are copied;
  managed elements are retained per §1.4) — **the source is never
  aliased**." `Vec.items()` returns `self.buf[0..self.n]`; every
  range-slice expression calls k.slice_copy and mints a FRESH
  counted block. The "wild pair" (65752 vs 65928) was two legal
  copies of the same source; the bound local's stores land in its
  own copy and read back self-consistently. All three original
  suspicions cleared: (1) the multi-value return wiring is
  correct in the WAT (results pop in reverse push order —
  `local.set 9; local.set 8` binds (ptr,len) exactly right);
  (2) no corruption — a 200-iteration churn stress (64-elem
  source, live string/i32 neighbors) keeps every original intact
  under BOTH boot and the mirror; (3) the -g name section labels
  are correct (the "main-like Vec.items" was the TCO loop
  prologue every fn carries). The repro family
  (c79a/b/c, chain/2/3) produces IDENTICAL output under boot and
  the self mirror — behavioral parity on the whole family. The
  earlier "silent store loss" filing (st.bytes.items()[k]=v)
  dissolves into the same law: the store hits the transient copy
  and is discarded — legal, C-like. chain.rho's
  `v.get(0).get().buf[0] = 77` DOES land (the .buf field pair
  points into the real buffer — field indexing aliases; only
  range-slicing copies). Pin: tests/lang/slice_fresh_copy_test.rho
  (copy-vs-source + churn + the field-alias contrast lane), on
  the differential floor. Suites end the night at 152/152 (this
  pin + the two slicing-OOB pins; the defect-80 row rides the
  ring instead — see below).
  A 0.2 consideration stays open: whether
  the checker should warn on stores into fresh-copy temporaries
  (x.items()[i] = v writes a discarded copy — legal, C-like, but
  a likely authoring mistake); 0.1.0's frozen surface keeps
  accepting them.
- **Coverage gap found and closed:** the "slice out of bounds"
  panic (both guard arms, emit_str.c) was emitted since the
  slicing law landed but NEVER pinned in the file suites — 080
  pins only index OOB. New pins: strops/slicing_oob_hi_test
  (hi > len) and slicing_oob_rev_test (lo > hi), both exit 101 +
  the panic line; slicing_test gains empty-range lanes (s[0..0],
  s[6..6] → len 0). The emitted-panic catalog (3 kinds) is now
  fully pinned; the kernel catalog was already complete.
- **make() count parity closed (boot side):** boot accepted (and
  silently wrapped) i64/u64 make counts; self refuses with "the
  make count needs i32". No implicit conversions being a core
  law, boot now rejects anything but i32/usize — check_expr.c
  enforces after the hint check; checktest gains the i64/u64
  refusal rows and a usize positive row.
- **The i64-loop-local filing (type-invalid wasm from a huge
  dispatch fn) does NOT reproduce:** synthetic sweeps — 5..2000
  locals, TCO self-recursion with i64 params, match dispatch with
  i64/u64 loop locals, the step-shaped dispatch fn — all validate
  under wasm-tools, and the current tree's mirror validates. The
  original trigger state was not preserved; filing stays open as
  no-repro with a standing probe shape.
- **The pool dedupe parity gap CLOSED (self side, staged by
  session 5):** Gen.pool_of (Map keyed by content) dedupes
  pooled literals — boot's pool_by_key law. The child shrinks
  2.06MB → 1.98MB and every duplicate literal stops walking the
  relocated heap. Canary refreshed per the 2f law:
  b69112a2587f04da20a3f6872681da5a63d58dd8ff305bd8a233315d490c46b4
  (25365 bytes, deterministic; battery 184/184 re-verified).
- Tooling: the wasmtime fake-root trick runs the mirror without
  touching build/selfcli.txt — stage build/selfcli.txt (the
  request), the target, and the FULL std/ tree (the loader's root
  detection wants std/io/lib.rho) in a /tmp root and
  `wasmtime run --dir . mirror.wasm`. This unblocked self-side
  probes DURING the interp leg.
- Byte-level kernel parity debt (behaviorally green, observed on
  identical programs): k.bn_cmp (self adds a max-length prologue),
  k.hash (same locals renumbered around the i64 saved_run lane),
  the sprint/print_f64 family, and k.release (self omits the
  walker-dispatch tail — self's managed-field releases ride the
  call sites; boot dispatches table[id] in release). The honest
  fn-by-fn comparator also caught a NAMING divergence — self
  prefixes per-program step fns (k.cmp.<path>.P vs boot's
  k.cmp.P) — any future kernel diff must normalize names or the
  step fns silently drop out of the comparison (tonight's first
  two "identical engine" verdicts were false for exactly this
  reason; the balanced-paren comparator with explicit name pairs
  is the reliable one).
- **DEFECT 82 FILED (self-only, closures): an i64 CLOSURE over a
  static traps `indirect call type mismatch` in self-built
  code.** corpus/091's `let bump = fn(x: i64) -> i64 { return
  x + reports; }; bump(10)` — boot-built runs green under
  wasmtime; the SELF-built binary prints the earlier lines then
  traps at the bump call (wasm backtrace: fn 71 → fn 84,
  indirect call type mismatch). Coverage hole: no gate leg runs
  self-built binaries natively — the wasmtime corpus leg is
  boot-built, the re-host interprets (the interpreter's
  call_indirect checking evidently differs), and 091 is not on
  the floor. Found by tonight's corrected fake-root methodology
  (mirror BUILD + wasmtime run — the run-verb variant missed it
  too, interpreter again). The other two superdiff2 "divergences"
  were harness artifacts (083's in-process-vs-native
  stack-overflow exit codes; io_test's absolute /tmp path outside
  the fake-root preopen). Dig: the fn-value trampoline table's
  signature wiring for closures (self's fnslots/closure
  emission), the i64 lane specifically.
  [CLOSED BY CONVERGENCE, verified 2026-10-10 session 31: the
  exact filed protocol — rho-self build on corpus/091, the
  artifact exec'd under wasmtime — runs GREEN (all three output
  lines, exit 0; the bump(10) call site included). The fix rode
  the later closure-lane work that established "defect 82's law"
  (W.R3's CallFn-arg emission constraint, q.v.); the filed entry
  just never carried the marker. The COVERAGE HOLE the filing
  named — no gate leg runs SELF-BUILT binaries under wasmtime —
  REMAINS the registered superdiff row (the full-corpus
  differential column), unchanged by this closure.]
  **FIXED the same night — in the IR fold pass (passes.rho), not
  the trampolines (those were always lane-correct).** Root cause:
  low_fn_value_call parks every arg in a TYPED reg (IrTy carries
  no fn signature, so the emission types lanes off the register);
  the fold pass then (a) copy-propagated the Const immediates
  INTO the CallFn args and (b) dropped the defining Consts — and
  gen_call_fn hardcodes i32 for immediate args, so an i64 closure
  call pushed i32.const against the table's (i32,i64)->i64 entry
  (trap) and an f64 call declared an i32 lane while pushing
  f64.const (type-invalid module). i32 closures worked by
  coincidence. Fix: subst no longer propagates into CallFn args,
  and a Const whose reg any CallFn reads never folds (a
  callfn_arg pre-scan, the ext_used pattern). All four probe
  shapes green (i64-over-static 11, i32 11, f64 1.5, i64
  no-capture 42) and 091 full-output under the rebuilt mirror;
  091 joined the differential floor; canary re-refreshed
  8a01eae9… (the fold change perturbs emission wherever consts
  folded into fn-value calls); native superdiff 115 pass with
  only the two harness artifacts left. boot is structurally
  immune (no IR; the C emitter types from the AST).
- **DEFECT 81 WITHDRAWN — not a compiler defect; a methodology
  trap + a documented design property.** The filing claimed
  self-built binaries cannot cold-read files. Forensics: every
  static surface is byte-identical (kernel, import type, call
  args — even runtime arg dumps showed a perfect (8192, 19, 0)),
  yet "open failed" (errno 44) — until the self-COMPILED binary
  ran DIRECTLY under wasmtime and read the same file perfectly
  (ok len=6). The failing runs all went through the fake-root
  MIRROR's "run" verb — which is the SELF-INTERPRETER
  (backends/wasm/run.rho), whose in-process host virtualizes a
  per-run FILE TABLE with NO host-fs access BY DESIGN
  ("deterministic, isolated (no host-fs escape)"; host_path_open
  returns 44 for any unknown read path — the interpreter's errno,
  not wasmtime's EINVAL). io_test passes the re-host because it
  WRITES then reads; std/wasm_test's missing boot= line under the
  mirror-run is the same virtual-fs law, NOT the Phase-N fuel cut
  (that cut's rationale deserves a re-check). LESSONS: (1) the
  fake-root differential must run SELF-BUILT BINARIES under
  wasmtime (build verb), never the mirror's run verb, for any
  file-touching program; (2) errno 44 under rho-self = the
  virtual fs's "no such file", easily misread as a wasi EINVAL.
  No code change; no floor row (a cold-read row would fail the
  re-host leg BY DESIGN).
- **DEFECT 80 FILED (self-only, the eq-memo abort lane):** a
  super-diff of ALL 152 file-suite programs through the fake-root
  mirror (before the floor variant joined: suites were 152 then)
  found 115 passing, 1 methodology artifact (std.wasm — see the
  defect 81 withdrawal below), and ONE REAL DIVERGENCE:
  tests/lang/eq_memo_leak_test.rho — boot exits 0 (acc=0
  self=50000), the self-built binary PANICS "out of memory"
  (exit 101). Bisection: struct churn without struct-eq is green;
  the EQUAL path (a==c) alone is green at 50000; the ABORT path
  (a==b, differing) alone is the broken lane — green at 500/5000,
  progressively slower from ~10000 (probe chains lengthening =
  the fill-drift saturation the test's own header describes),
  OOM by 50000. The run-stamp/grey-empty/abort-walk blocks in
  self's kernel_eq.rho diff instruction-for-instruction against
  boot's kernel_eq.c — the defect is a subtle emission or
  accounting divergence (suspects: memo_grow's keep/recount, the
  abort interval's stride, or the claim path's fill accounting);
  repro ladder parked at /tmp/fakework/tests/lang/eqp*.rho (the
  fake-root mirror protocol above). NOT on the differential floor
  — never exercised cross-compiler until tonight's sweep. Boot's
  emission is the oracle; root-cause follows the leg protocol.
  Late-night refinement: self's eq engine (k.eq, memo find/grow/
  grey, scratch, k.cmp.*) diffs BYTE-IDENTICAL against boot's on
  the same program — the engine is not the defect. The divergence
  is the ROUTING + call-site protocol: boot inlines flat-struct
  `==` (zero k.eq calls in main), self routes EVERYTHING through
  k.eq; and boot's nested-struct abort loop (engine path) completes
  green at 50000 under raised fuel — so the engine, driven by
  boot's call sites, is correct. Prime suspect: the cmp-step
  registry / elem-table wiring self builds around k.eq — the
  long-observed "shrunk registry (16 vs 162)" parity gap,
  previously judged benign, is now load-bearing (a wrong step id
  or table entry breaks the grey-empty walk's find() and reproduces
  fill drift exactly).
  ROOT-CAUSE (same evening, instrumented): the defect is NOT
  self-only — it is a SHARED kernel bug in BOTH emitters' eq
  engine, earlier only because of the routing gap. Instrumented
  self mirror (per-run state trace): ES_MFILL climbs +1 per
  aborted run (flat) / +2 (nested) and never comes back — the
  abort walk empties NOTHING. Boot's engine, timed under wasmtime
  on the nested abort loop: 50k = 1.08s, 100k = 4.11s, 500k >
  120s — the SAME superlinear fill drift, crossing the pain
  threshold 10x later; boot's flat-== inline fast path masks it
  on plain programs entirely. Mechanism (first pass): the walk
  interval starts at nested_base = saved_sp - sbase + EQ_ENT,
  which skips exactly the run's FIRST pushed entry (the root pair
  at [saved_sp, saved_sp+16) when saved_sp = the bottom - 16) —
  an off-by-one-entry; and covered entries' find(stamp==run)
  still misses (+2/run with 2 covered) — the deeper half needs
  boot-side tracing post-make. Fix touches kernel_eq.c AND
  kernel_eq.rho (the walk interval, likely the grey/claim
  accounting) + canary refresh + an abort-loop pin.
  **FIXED THE SAME NIGHT (both emitters).** Root cause was
  neither the interval nor the claim accounting: the walk called
  find(a, b) on EVERY slot, but the slots an abort leaves are
  SENTINELS — {step 0, grey_entry_addr, 0} — whose (addr, 0) is
  never a pair key, so find() missed 100% and every aborted run
  leaked its greys (fill +1/abort; +2 nested). The walk now
  branches on the slot's step word: a sentinel empties the entry
  AT its +4 directly (stamp=0, fill--, guarded on stamp != 0);
  plain slots keep the legacy find as a no-op safety net (their
  pairs were never grey-marked — greying happens at pop). The
  interval (+EQ_ENT) and the claim/grow accounting were CORRECT
  all along. Verified on an instrumented self mirror (per-run
  state trace: fill flat at 0 across 20 runs, was +1/run):
  eqhoist 50k, eqnest 50k, and the original eq_memo_leak_test
  all green and fast; eq/hash cycle panics intact (084/085);
  full superdiff 116/117 (the 1 = the known std.wasm Phase-N
  cut); battery green; canary refreshed bb91fa33… The nested
  abort loop also drops from quadratic to linear in BOTH
  compilers (boot's engine path: 100k 4.11s → fixed fast). Pin:
  a new ring row (tools/ring.sh + tests/self/ring_eqabort.rho, a
  500k nested-abort loop) runs NATIVE under wasmtime through
  BOTH compilers, capped at 30s — the pre-fix kernel is
  superlinear native (>120s at 500k; 50k 1.08s, 100k 4.11s) so
  any regression of the abort walk fails the ring; the fixed
  kernel finishes in 0.12s at 500k (measured, self-built native —
  the memo stays tiny when fill does not drift; >1000x margin
  under the cap). DETECTION SHAPE MATTERS: a flat-struct
  row at 50k passes pre-fix NATIVE (the ~1.2MB drift fits
  growable memory — only the interpreter's 2-page virtual heap
  OOMed; the leak is real but needs scale or confinement to
  bite). The file suites/floor cannot carry the row: the re-host
  legs interpret the program (double interpretation — the same
  reason 031 and std.wasm were cut in H2.1), which is also why
  the defect hid until tonight's native fake-root sweep.
  boot's kernel_eq.c carries the identical fix (syntax-clean;
  full selftest/suite after the leg's make window opens).
  Related parity note (open, benign): self routes EVERY struct
  `==` through the k.eq engine; boot inlines flat-struct compares
  (the emit_eq span-compare fast path). Same results, different
  cost — self-built programs pay the engine on every flat ==.
  Porting the fast path to self's lowering is a 0.1.x perf
  follow-up, not a correctness item.
  Known residue (bounded, documented): a table GROW during a
  run that then aborts relocates the run's greys; the sentinels'
  raw addresses then point into the ABANDONED old table (grow
  never frees it — pre-existing), so those empties are no-ops
  and the relocated greys stay unclaimable (≤ the run's grey
  count, vs the old UNBOUNDED per-abort leak). The safe fix
  (sentinels carrying pair keys + re-find on empty/black-mark)
  taxes the settle hot path — revisit only if a grow-window
  abort loop ever shows up in practice.

### 2026-10-05 (session 5, final — THE INTERP ROAD CLOSES: the ring
### is green on BOTH roads; defect 78's speed dividend)

- The relaunched interp child leg (`rho-self build zz_selfcli.rho
  -g`, fuel 2^44) COMPLETED in 34 minutes, exit 0 — the prior
  ">6h, dies at every alarm" estimate was a SYMPTOM of the
  counting bugs (the pair-release family leaked and corrupted
  counts, ballooning the allocator's arena the interpreter had to
  walk); with defect 78 closed the interpretation is fast.
- The interp-built child validates; the grandchild leg from it
  builds and runs ("hello, rho"), and its artifact is
  BYTE-IDENTICAL to the mirror's build on the same tree — the
  ring now closes through BOTH the interpreter road and the
  wasmtime road with agreeing bytes.
- Self pool dedupe landed the same evening (pool_str keys content
  to offset): the child's pool 590KB -> ~20KB, the artifact
  2.06MB -> 1.98MB, matching boot's pool_by_key law.
- The parallel session's in-flight defect-80 work (kernel_eq grey
  memo + passes.rho + tests) rode into the dedupe commit via the
  shared tree; the commit message discloses it, and the tree was
  verified green as committed (selftest 0 failed, battery 184/184,
  suites 153/153).

### 2026-10-05 (session 5, continued — DEFECT 79 FILED: chain reads
### mis-address; the const-string tail closed; the staged splits land)

- DEFECT 79 (open, REFINED to a 6-line repro /tmp/d78m/c79c.rho,
  fails IDENTICALLY under boot and the mirror — a shared emitter
  defect): BINDING a multi-value call result yields a wild pair —
  `let mut it = inner.items(); it[0] = 77;` WRITES WILD MEMORY
  (the bound slice's ptr differs from every later evaluation of
  the same call: 65752 vs 65928 observed; reads through the chain
  are always right, the BOUND local is wrong). Suspects: the
  dispatch-loop CFG's multi-value return wiring (block params /
  result parking) — the same family as the child's emptied
  <prelude>.eprintf shell. Stores through bound multi-value
  results silently corrupt arbitrary heap — until fixed, the
  workaround is indexing through the chain directly or copying
  cells one by one.
- The defect-78 const-string tail CLOSED the same day: a top-level
  `const` string read returned a bare StrV immediate and every row
  reader called row_base_of (whose non-Reg arm = reg 0, a LEGAL
  row base) — len(A) printed A's pool offset. The const read now
  materializes its Buf2 pair. Pin: tests/lang/const_string_test.
  Suites 149/149, selftest 1842/0, battery 184/184.
- The two staged splits landed on the post-78 tree: the deeper
  irgen carve (1977 -> 1005 + irgen_base 1637) and the lib.rho
  battery split (5343-line facade -> 9 lines + battery_{front,
  stmt,wasm,ir,selfrun}.rho). Both verified as pure moves (self
  canary byte-identical across each).
- Still open from the 78 dig: boot's i64 loop locals in huge
  dispatch fns emit type-invalid wasm; boot's checker accepts
  chained `a.b.c[i] = v` stores (see defect 79); make() count lane
  parity (boot accepts i64, self refuses).

### 2026-10-05 (session 5 — DEFECT 78 ROOT-CAUSED AND FIXED: five
### release-lane/pool bugs in one family; the ring's grandchild leg runs)

- The forensic road (wasm-tools WAT probes + wasmtime backtraces +
  k.print_u64 markers on a deterministic heap) pinned FIVE bugs,
  one family — pair values (string/slice) mis-laned against the
  kernel's ref/pool conventions:
  1. `k.buf_alloc` never zeroed the walker word (+8): recycled
     blocks carry stale stamps/data, and a string/plain slice
     never re-stamps — its death dispatched a garbage id through
     k.release's table hop (THE entry trap: k.srelease <- read_file,
     dispatched ids 543/517/794…). Fixed in BOTH emitters
     (boot/src/kernel.c + kernel_buf.rho).
  2. `ir_ty(Ty.Str) = IrTy.Ref`: low_index_store's pair path typed
     the old-cell reg Ref, so irgen's Release lowered to
     k.release on the string DATA PTR — every overwritten cell
     decremented the string's first data word ('frobnicate' ->
     'crobnicate' = -3; Vec.push's make-fill cells). Fixed with
     row_ir_ty_of. Pooled literals dodge this (the pool guard) —
     why small probes stayed green.
  3. gen_slice_walker_fn walked ALL managed elements at 4-byte
     stride + k.release — wrong for pair cells (8-byte stride +
     srelease; boot has k.walk.slicebuf for exactly this). A
     Vec[string] death decremented every held string once per cell
     ('abc' -> 'Zbc' at 3 cells). Fixed with a pair branch.
  4. The range-slice retain walk (arr[0..n] of rc elements)
     loaded each cell as a Ref and k.retained IT — incrementing
     the strings' first data words ('build' -> 'cuild' = +1).
     Fixed with the Buf2 twin of 2.
  5. THE POOL OVERFLOW: the literal pool's budget is 8192..65536
     (56KB); the child's undeduped pool reached ~590KB and its
     tail literals landed inside the allocator's arena — the
     first blocks stamped them (the rebuilt child's "unknown
     pass 'fold'": run_pass's literal read 0 at runtime while the
     file held the bytes). Fix: at gen finalize the heap's
     bump/end state words RELOCATE past the aligned pool top, and
     every retain/release/sretain/srelease/append guard now LOADS
     the pool-top state word (K_OFF_POOLTOP=12) instead of a
     baked 65536 — literals in [65536, pool_top) stay immortal,
     heap blocks start above them. Both emitters; boot's pool
     also dedupes (self's does not — a separate parity gap).
     NOTE: the self side had to REPLACE the state segment
     (datas.set) — in-place slice stores through a ref-cell
     struct field silently did not land (filed below).
- The old "table divergence" theory (child elem 243 vs mirror
  533) was a RED HERRING for the trap: the child's table is
  internally consistent; the real divergence surface was the
  runtime heap and pool. The shrunk cmp-step registry (16 vs 162)
  stays an unexplained-but-benign parity observation.
- Pins: tests/lang/vec_heap_string_test.rho (bug 2), 
  tests/lang/walker_word_zero_test.rho (bugs 1+3+4), 
  tests/lang/pool_overflow_test.rho (bug 5: eight ~7.3KB literals
  cross the 56KB budget; heap churn runs BEFORE the literal
  reads). All three fail under the pre-fix mirror (wzz / Zbc /
  stamped literals) and pass under boot + the fixed mirror.
  Suites 145 -> 148 (gate.sh + testruntest.c pins bumped,
  tests/out.txt regenerated). Selftest 1842/0. Both canaries
  refreshed (kernel emission change: the +8 zeroing and the
  state-word guards).
- NEW DEFECTS FILED (open, repro in /tmp/d78m):
  - const-string statics mis-read by self ("ken 8192": a
    top-level `const A: string` read through the comptime path
    yields the pool offset as len; 3-line repro tc.rho — the
    GGet reg now takes row_ir_ty_of but the ck.consts path still
    mis-lanes; boot is correct).
  - silent store loss: `st.bytes.items()[k] = v` through a
    Vec.get(i).get() struct reference did not land in self-built
    code (worked around via wholesale datas.set).
  - boot emits type-invalid wasm for an i64 loop local inside a
    huge dispatch fn ("local.set[0] expected i32, found i64.add")
    — surfaced while editing gen_module_g; boot's checker also
    accepts `a.b.c[i] = v` chained slice stores it then
    mis-emits, and accepts an i64 make() count self refuses.
- Verified end-to-end: the mirror (rebuilt with all five fixes)
  rebuilds the child under wasmtime; the child validates, parses
  its request cleanly, and (grandchild leg) builds + runs hello.
  The interp child leg relaunch (cap >= 6h) follows the gate.

### 2026-10-05 (session 4, later — DEFECT 78 FILED: the grandchild
### leg traps on entry; the child was never actually runnable)

- The interp child leg died at BOTH caps (4h then 6h alarms,
  exit 142 each, artifact unwritten — the leg needs > 6h under
  interpretation; RSS waves 63–225MB, no leak blowup: the
  defect-74 guards hold). Rather than burn another 12h producing
  an artifact nobody has ever RUN, the ring was closed through
  the wasmtime road: the mirror (boot-built, native) under
  `wasmtime run --dir .` builds the child in ~3min (exit 0,
  wasm-validate green, 2060496 bytes).
- **The FIRST-EVER grandchild run traps on entry — defect 78,
  PRE-EXISTING (not the split's doing).** Any request (even an
  unknown verb, which never reads a source) dies:
  `k.release ← k.srelease ← read_file ← main`, trap
  "undefined element: out of bounds table access" at pc 0x3156.
  The A/B is decisive: a child built from the PRE-SPLIT tree
  (git HEAD~1 sources, staged in /tmp) traps IDENTICALLY (same
  pcs, same table min). "The child completes and validates" was
  build-completion + wasm-validate only — the child has never
  executed a single request before today.
- Numbers pinned (CORRECTED after cleaning wasm-objdump's
  repeated listings — count DISTINCT `^ - func\[N\]` name rows
  only): walker FN counts nearly match (mirror 208, child 209 —
  the walker region is fine) but the ELEM/table sizes diverge
  hard: mirror table 533 = 1 + 208 walkers + ~324 slice/eq/hash
  step entries; child table 243 = 1 + 209 + ~33. The child
  UNDER-EMITS the step/slice segment (nsteps ≈ 16 at its emit
  time vs boot's ≈ 162 for the same program), while stamped ids
  in its code still reference the check-side registry's larger
  id space — the first stamped id ≥ 243 dispatched (read_file's
  first string release) is the trap. table_min = seg.len() at
  irgen.rho:250; the seg loop iterates ls.cmp_lays/slice_elems
  — so the child's ls registry itself is shrunk at emit time
  even though its stamps use the full space: the check-side and
  emit-side layout/step registries DIVERGE in the self compiler
  at full scale (boot keeps them equal — its mirror is right).
  That divergence (who shrinks ls between check and irgen —
  late generic-instantiation layouts are the prime suspect,
  same family as planes_of's late-lowering fallback) is the
  next session's dig.
- Probe results (negative, all mirror-built then run under
  wasmtime — GREEN): 200 plain structs w/ string fields (elem
  203, runs); 50 and 100 structs EACH with its own Vec[Si]
  instantiation + push (elem 151/301, run). Plain scale and
  plain generics do NOT trigger it — the child's specific
  feature mix (?-channel pairs, Option/Result payloads, deep
  enums, impl-Eq dispatch, the eq memo) is the remaining
  surface. Probes live in /tmp/d78/. NOTE for repro attempts:
  200-instantiation builds exceed the default interp budget
  (raise RHO_FUEL; ~7min+ and still slow).
- Repro (seconds): stage any tree with the child artifact, write
  `build/selfcli.txt` = "frobnicate\nx\n", `wasmtime run --dir .
  <child.wasm>` → 134. Artifacts kept: the live-tree child at
  libs/compiler/zz_selfcli.wasm (post-split) and
  /tmp/presplit/libs/compiler/zz_selfcli.wasm (pre-split).
- The interp child leg is NOT relaunched until defect 78 is
  fixed: 12h of interpretation would reproduce, byte-for-byte,
  an artifact that cannot run — fix 78 first (it changes the
  child's bytes), then run the ring whole. ring.sh's child cap
  (7200s) is known-too-small anyway; the wasmtime child road
  (~3min) is the fast diagnostic lane for 78's fix.
- The lib.rho battery split and the deeper irgen carve (both
  verified green in staged copies) WAIT on defect 78's landing
  too — one moving part at a time on the shared tree.



- The irgen.rho three-file split (base/inst, all edges down, check
  green, canary byte-identical, eqengine floor AGREEING through
  boot AND self) broke THREE white-box battery blocks — all enum-==
  blocks whose bodies self_run(eqengine): the MIRROR binary built
  with ALL 184 test wrappers panics "unwrap on empty" inside its own
  compile-or-run of the floor program; the SMALL mirror (run verb,
  no wrappers; or the battery with a one-block filter) is fine. A
  size-dependent unwrap in the mirror's own pipeline (run.rho's
  interpreter caps? a registry count?) — the split was the exposure,
  not the cause: ANY growth of the mirror's module set past this
  point will hit it. SPLIT REVERTED to keep the tree green; the
  reproducer is "add two modules to backends/wasm, run the full
  battery". Hunt: unwrap sites in the mirror's self_run path
  (driver.run_file → gen → run.rho) whose inputs scale with the
  wrapper count. The 2000-line debt for irgen.rho (2380) waits on
  this defect.
- The kernel.c and emit.c C-side splits LANDED instead (00261c7,
  92a25e5): pure moves, both canaries byte-identical, selftest
  1842/0. Remaining over-2000 rho files: compiler/lib.rho 5343 (the
  facade battery — splittable into per-family test files, no cycle
  risk), check/lib.rho 3052 (the expr knot = defect 66), irgen.rho
  2380 (defect 75), kernel_flt.rho 1924 OK now.

### 2026-10-04 (session 2, later — defect 74 filed: the child build traps)

- The child (self compiling itself under boot's interpreter, fuel
  2^44) ran FULL SPEED for ~120 minutes and died with
  `rho: error: wasm trap: out of bounds memory access` — NOT the
  wall cap, NOT fuel, NOT the defined OOM panic. The native mirror
  build of the same sources succeeds in seconds, so the logic is
  sound; the trap is interpreted-execution-specific. Hypotheses:
  (a) the wasm32 4 GiB memory ceiling — the allocator's growth tail
  writing past a failed memory.grow (the count-leak debt amplifies
  peak memory: enum ctor-absorbed +1s never reclaim, and the
  compiler's own data is enum-dense); (b) an interpreter opcode
  edge the smaller batteries never hit. The rerun (RHO_TRAP_DEBUG)
  prints fn#/pc/mem-pages at the trap; an RSS sampler watches the
  curve toward 4 GiB. boot's trap() gained the RHO_TRAP_DEBUG
  diagnostics (fn #, pc, depth, pages).
- If (a) confirms: the ring's child leg is blocked on the 0.2
  walker-engine debt (payload ownership) — the honest fix is
  kernel_install walker traffic (the filed debt), not a workaround.

### 2026-10-04 (H2.2 opens — the child build; defects 67-68)

- H2.2's first measurement: the self compiler compiling ITSELF
  (the child). tools/ring.sh lands the chain: boot's hello ==
  the mirror's == the grandchild's (the child under wasmtime),
  every leg capped, artifacts byte-compared.
- Defect 67 (found BY the child build — the self checker had
  never checked its own sources): self's eval_const folded int
  literals as VU where boot folds CV_INT — every unannotated int
  const typed u64 on self (`PAGE = 65536` refused
  `pages * PAGE`). Fixed (VI fold, ck_const_ty's law);
  tests/lang/const_int_ty_test.rho pins it, floor-full row.
- Defect 68 (the child build's empty `panic: `): the allocator's
  OOM panic passed len=0 on BOTH compilers (boot kernel.c and
  self kernel_core.rho — byte-mirrored). The message now parks
  at the panic buffer's tail (1248, "out of memory", 13
  immediate stores — the line copy never reaches it). The
  trigger: the mirror (the biggest program boot interprets)
  crossed the interpreter's 1 GiB MEM_PAGES_MAX while FOLDING
  driver dump_node's string chains — both interpreters' caps
  rise to the wasm32 ceiling (65536 pages = 4 GiB, wasmtime's
  own law). Both canaries refreshed (kernel bytes changed).
- Defect 69 (the child build's next refusal): register 0 is a
  LEGAL row base (the fn's first param row) — the lowering's
  `row_base_of(v) == 0` sentinel refused enum-typed params'
  field stores/literals (`lex.token`'s `Token { kind: kind }`).
  Fixed with the Val-shape predicate is_row_val at both
  sentinel sites; tests/lang/enum_param_field_test.rho pins
  literal + store shapes, floor-full row, suites 137/137.
- Defect 70 (child build, expr_ty): the lowering's statement/arm
  scopes blanked lw.binds but NEVER ck.locals — a leaked pattern
  binder shadowed outer names in the expr_ty re-walk
  (`Result.Err(e)` hid the Node-typed param e; `match e.to` then
  typed the receiver string). The lockstep tables also DIVERGE
  (binds resets per fn, locals accumulates program-wide), so the
  arm blanking takes its OWN entry baseline, never the binds
  floor (the first cut killed params: 'unknown name ck').
  LScope.lfloor + blank_locals_from at every scope death;
  tests/lang/binder_shadow_pop_test.rho pins the leak shape,
  suites 138/138.
- Defect 71 (child build — FIXED, two arms): an enum payload
  that is a SLICE fell into the is_rc arms (is_rc admits slices)
  and refused in layout_for. The comparison PLAN folds the ptr
  lane (CmpSlot.CI32, the struct-field law) and the == SPAN law
  compares the (ptr, len) pair through k.strequal — boot's
  emit_eq pair law, now mirrored with the slice arm FIRST.
  Found via Option[Ty] comparisons inside Node's plan
  (Ty's Slice variant carries []Ty). zz_p1 ('use check;') now
  BUILDS the whole check package through the self compiler
  (rc=0) — the first self-compilation of the checker.
- The child build measured: check phase ~17 min, lowering walks
  prelude.format (~15 min alone), dump_node (~3 min under the
  4 GiB cap), then the module order; failures so far all in
  check/lib.rho's own fns — the self compiler's sources are the
  harshest test suite it has ever faced.
- Defect 72 (CLOSED, emission layer — found by wasm-validate over
  the first zz_p1 artifact): four type mismatches in the emitted
  module. Type-table analysis: rows ride wasm MULTI-VALUE (a
  3-slot row returns [i32,i32,i32] — by design), and the
  mismatches are call/return PUSHES disagreeing with the
  signature's lane sequence. OFFSETS MAPPED (deterministic):
  PARTIAL FIXES LANDED (green through the full regression):
  Term.Ret's single-lane push now rides the FN's ret lane (was
  the source register's own lane), and gen_call's Reg args
  convert into the callee's param lane (the I64-immediate arm
  has had it since defect 45; the register arm lacked it). The
  whole-lane kernel path (io_write/sb_cat) must NOT take the
  naive conv — StrV args expand to two stack slots and misalign
  the lane index (reverted after a failed attempt). REMAINING
  shape: callee (i32,i32,i64,i32) fed (i32,i32,i32,i64) — the
  third and fourth lanes SWAPPED, an argument-ORDER divergence
  between the caller's IR and the callee's registered signature
  (make/str_from_bytes' usize-count family, one_byte_str's
  sites). RESOLVED: the swap WAS the slot index — the callee's
  params are STACK SLOTS (a buf pair rides two); the conversion
  index now counts PUSHED SLOTS, never argument positions
  (defect 45's immediate arm carried the same misalignment all
  along). Every call-class mismatch cleared. CLOSED (2026-10-04,
  the last shape): the 1-value return was a LOWERING bug wearing
  an emission mask — low_loop resurrected the exit of a no-break
  `loop{}` (`lw.dead = false` unconditionally), so the fn tail
  lowered its unreachable code: pop_scope_effects' releases plus
  `Term.Ret(low_block_value's I64(0) placeholder)` — one i32.const
  pushed into the 3-lane row signature (reproduced cheaply: a
  `use parse;` probe at libs/compiler/zz_p2.rho builds+validates
  in ~2 min; the failing offset sat in parse_postfix, parse_params'
  sibling shape). The law, mirroring boot's post-loop `unreachable`
  and low_if's definite-exit arm: LoopCtx.nbreaks counts breaks
  through the shared struct ref; the exit is reachable ONLY through
  a break, so `lw.dead = lc.nbreaks == 0` and a dead exit keeps
  block_new's default Term.Unreachable. tests/lang/
  loop_exit_test.rho pins the no-break loop returning a 3-lane
  enum row + the with-break exit; suites 139/139.
- Defect 73 (FIXED, the ring's first leg): self-built artifacts
  exported main but NEVER _start — under wasmtime (the command
  protocol) they ran NOTHING: hello exited 0 with empty stdout
  while boot's byte-identical-output leg went green under its own
  interpreter, which calls main by name. Every prior self
  differential ran INTERPRETED; ring.sh's mirror leg is the first
  to execute a self artifact under real wasmtime, and it found the
  missing entry in seconds. gen_module_g now appends boot's wrapper
  verbatim (call the root main; a unit main parks a 0; a main-less
  artifact exits 0; proc_exit is import 1; then the never-reached
  unreachable; a value-returning main on a non-i32 lane refuses).
  The main export STAYS (the interpreter's entry name). The self
  canary refreshed in-commit (a deliberate emission change).

### 2026-10-04 (the check/lib.rho split, waves 1-6 + defect 66)

- The 2000-line law debt paydown: check/lib.rho was 5491 lines.
- Six green waves carved the leaf clusters out (each wave:
  selftest 1660/0 + battery 176/176 + floor.txt 26/26 green
  before commit): tyutil.rho (fit laws, gsub/gparamize, keys,
  wrappers — Ty/Node pure), impls.rho (ImplSym + the
  visibility/admission walks, bounds_ok, the printable law),
  comptime.rho (eval_const + folds + --set parsing + branch
  pruning), clone.rho (Self/mono cloners, divergence, capture
  scans), pat.rho (binders, refinement, exhaustiveness), and the
  wave-6 relocations (call_candidates/unify_into ->
  syms.rho, ty_printable/fmt_dir_type_ok -> impls.rho,
  parse_set_value -> comptime.rho; declare/lookup_local/
  unify_assign/bail -> syms.rho). lib.rho stands at 3052
  (5491 -> 3052); the canary stayed byte-identical through all
  six waves — it pins behavior, not source.
- The F-wave (the expression typer's SCC break) is DESIGNED but
  blocked by defect 66: the plan lifts expr_ty + call/method/
  field/variant/match into expr.rho (~1960) behind three
  fn-valued Ck hooks (block/stmt/fn — module cycles refuse, the
  hook is the one-way edge; lib.rho wires them, ~1110). The
  hooks take Ck — a struct whose fn-typed field's signature
  mentions the struct itself — and boot's layout/walker
  machinery derefs a NULL decl and FAULTS (segfault, no
  diagnostic). The guards landed (layout_of refuses loudly);
  the underlying layout law for self-referential fn-field
  signatures rides a later wave.
- tests/lang/fn_fields_test.rho: fn-typed fields called with
  struct args, generic (Option) args, and the loop-reborrow
  shape (defect 65's hot form) — both legs byte-identical.
  Suite pins 134 -> 135.

### 2026-10-04 (H2.1 DONE — the full differential floor green: 130/130)

- Waves 2+3 closed the row set. Wave 2 (1d64b26): the generics
  emit ladder (Ck.emit_ladder — the lowering's re-walk resolves
  concrete types graph-wide, boot's ck_lookup_type_emit), the
  impl-Eq/Ord operator dispatch instantiating GENERIC impls at
  the concrete instance, the RHO_FUEL harness knob (the outer
  budget for the double interpretation; 053's self leg measured
  ~80s at 2^36), and floor-full's cut of 031 + std.wasm to Phase
  N as interpreter-throughput rows (their loops need >2^36 outer
  fuel under triple nesting — the language law never moved).
- Wave 3, the six-defect set (each found by a minimal probe,
  each mirrored from boot's law): (60) ty_subst → ty_gsub at
  every owner-generic site + ty_subst deleted — a nested bare
  App('T') inside Option/Slice returns never substituted, so
  Vec[i32].get() typed as Option[T] and printf refused 'T';
  (61) method_ty's owner decl resolves through the USE CLOSURE
  (defect 56's law — the consumer never imported Vec when the
  receiver crossed a module boundary); (62) irgen SlotSet
  immediates park BIT-EXACTLY (natural lane + the lane pairing —
  the numeric shortcut stored bool 1 as f64 1.0 in a mixed-lane
  enum row and the wrap-back read 0: Json.Bool printed false);
  (63)+(64) the && rhs edge and low_while's BrIf wire on lw.cur
  — the region EXIT, not the entry: a condition with nested
  control flow (a bounds check, a call diamond) orphaned its own
  blocks and the join param read garbage (&& inside a while cond
  never looped — std.json's number scan); (65) Bind.borrow —
  pattern payload binds NEVER release at scope end (the enum
  row's slice pair was an unretained borrow; the arm-end release
  freed the buffer early and the second encode read garbage).
- Three regression tests with pins, both legs byte-identical,
  riding floor-full: tests/lang/enum_lanes_test.rho (mixed-lane
  rows round-trip), shortcircuit_test.rho (the digit-range scan
  shapes), pattern_borrow_test.rho (borrows survive reuse).
  Canary refreshed: seed.self.wasm 25018 bytes, deterministic
  rebuild, wasm-validates. Boot selftest 1660/0, white-box
  battery 176/176, floor.txt 26/26, floor-full 130/130,
  conformance map: no empty rows.

### 2026-10-04 (H2.1 wave 1 — the full differential floor: 26→8 divergences)

- The floor's own manifest: tests/self/floor-full.txt (131 rows,
  every suite + the corpus). The runner learned `// set: k=v` —
  each row's root-const overrides ride BOTH legs (boot `--set
  k=v`, self through the SET: line in build/selfcli.txt; float
  values parse through the lexer's f64_of_decimal — boot's
  strtod law, defect 57's family).
- Defects found by the floor and fixed (self side, each mirrored
  from boot's law): (58) the fmt walk never promoted f32 args —
  `0.1 as f32` printed its bit pattern as a denormal, and the
  three garbage denormals in 013_float_text were ALSO the outer
  budget exhaustion (the printer's deep-exponent loops) — one
  fix closed both; 013 rejoined gate 2d. (59) negation was 0-x
  in five places — IEEE 0.0-0.0 is +0.0, so -0.0 and NaN signs
  died (fold, eval_const, --set, the f32 emitter, and the
  f64_of_bits DECODER which is where -0.0 actually vanished);
  all five are ×-1.0 now, bit-exact end to end.
- The fmt ANCHOR law (check/fmtd.rho, one scanner shared by the
  checker and the lowering — boot's fmtdir.c law): literal fmt,
  scan-clean directives, hole/arg count, printability (the §16
  law with every one of boot's refusal messages), and the
  directive type agreements (base→int, '0'→number, prec→float,
  plus the two exclusivity pairs the old lower-side parser
  lacked). The {} walk routes Show impls through to_str (plain
  impls; the call-through-field sugar for fn-typed fields —
  defect 18's law — landed with it).
- The generics ladder: owner-grafted generics in fn_check (bounds
  preserved from the impl's declared gparams — parse.gparam
  dropped them), ty_gsub/ty_gparamize fully recursive (a bare
  App('T') nested in Slice/Fn fields never substituted), the
  clone re-check's home fallback as Ck.alt_home (a rung, not a
  replacement — the consumer's own types stay first), concrete-
  args-only instantiation (an abstract body's Var receiver
  clones nothing), want threading through 2-seg variant ctors
  and index/field assigns, unannotated consts typed by their
  folded value (VI→i32, boot's ck_const_ty), and the ==/hash
  admission walking only OWN-visible decls (item-imported types
  admit by default — the emitter's walkers own the law; a slice
  field folds as its ptr lane).
- The lowering's managed pairs: slice FIELDS (layout size 8,
  walker-managed, literal/store/read all both-lane with the
  srelease/sretain law) and fn/slice ELEMENTS (8-byte cells, no
  walker — the documented 0.2 count leak). The string element
  store was a single-lane i32.store in the reachable branch
  (the both-lane branch was dead code behind is_rc) — the fill
  len survived the store and "de" read back with the fill's
  length.
- Self canary refreshed per the 2f law (25004 bytes, deliberate
  emission change: the f32 promote + the neg law + slice fields
  touch the seed's surface); rebuild byte-identical, validates.
- Standing: selftest 1660, white-box 176/176, floor.txt 26/26,
  canary + digest pinned.

### 2026-10-03 (H1.23 — determinism + symbols: the self canary, the name section, --emit-wat)

- The self canary: tests/canary/seed.self.wasm (24958 bytes) +
  seed.self.sha256 pin the SAME seed source through the SELF
  compiler; gate leg 2f builds it twice (one interpreter budget
  per process), byte-compares the rebuilds, the pin, and the
  digest, and wasm-validates the artifact. The self compiler's
  output is a pure function of its sources — every Vec/Map walk
  order in the pipeline is already deterministic.
- The symbol policy (spec §7): WFunc.pub_name + WModule's
  lib_artifact/debug_names ride the writer, which appends the
  custom "name" section (function-name subsection, absolute
  indexes) exactly as boot's wasm_writer does — a main-less
  artifact (not under the test verb) is a lib and names its PUB
  top-level fns with their BARE decl names (the driver renames at
  marking — diagnostics never reference mangled names); cli/app
  artifacts carry none; -g (build_wasm_debug/build_full) names
  everything. rho-self gained the build verb (FLAGS:g/w lines in
  the request file; -g and --emit-wat).
- --emit-wat: libs/compiler/backends/wasm/wat.rho mirrors boot's
  wasm_wat over the self WModule (types byte-identical to boot's
  dump on the fixture; the module head, sanitized fn ids, the
  instruction table, globals/memory/exports/data-note shapes are
  boot's). A DEBUG DUMP like boot's — not wat2wasm-parseable
  (boot's own dump is not either; the flat bodies keep their
  explicit end/else lines). The printer accumulates Vec pieces
  joined once — per-line string concatenation is quadratic and
  one WAT never fits an interpreter budget that way.
- Boot fix (found by the driver's marking code): emit's FIELD
  STORE re-looked-up the receiver's type by name in cur_mod —
  cross-module field stores ("field store without resolution");
  the annotation's decl stamp (H1.22's TY_APP.decl) answers first
  now. The same stamp-first law as the checker's field access.
- White-box 173 → 176 (the policy's three states, the bare-name
  law, the wat completeness). Gate legs 2f/2g. Suite/selftest
  counts unchanged (131/1660).

### 2026-10-03 (H1.22 — the test package: the runner, rho-self, the re-host)

- compiler.runner is B8.2's whole mirror: file tests (`// out:`
  `// err:` `// exit:` `// set:` `// expect:` headers, collected
  from every comment in file order) and white-box blocks under one
  entry; per-case isolation by fresh wasm instantiation; the
  collection is boot's TEXT scan for `test "` at a statement
  boundary (never a compile at collection — a file whose blocks
  all filter out never builds, and the filter narrows by the
  whole display name, boot's strstr law); the verb
  (runner.test_paths) prints the report and holds the exit law:
  zero matches exit 1 honestly, any failure exits 1.
- The build side: driver.build_wasm_tests lowers every test block
  as its own exported unit fn under a `$`-unique name (duplicates
  gain #k — export names stay unique), check registers TestSym
  and body-checks each block as a synthesized `$test` fn,
  build_wasm_set carries `// set:` overrides (range-checked
  against the annotation), irgen's gen_module2 takes the export
  rows.
- rho-self exists: build/rho-self (a make-generated shim) writes
  the request to build/selfcli.txt (verb + paths + FILTER: line —
  the language has no argv) and runs libs/compiler/zz_selfcli.rho
  through boot's interpreter; verbs run (driver.run_file: boot's
  drv_run law — captured stdout prints, proc_exit's code is the
  exit, else main's return) and test. Gate leg 2d re-hosts the
  floor: every *_test.rho row as a file case through rho-self
  (one interpreter budget per row — boot's fork-per-case law,
  since a row's nested compile+run must not share another's
  budget) plus one run-verb row differentially against boot.
  013_float_text is excluded (its float-text loops cost more than
  one outer budget under triple nesting — it rides the H2 native
  binary or an interpreter perf wave).
- Defects 56 and 57 (both found by the re-host's first runs):
  56 = a payload type crossing a module boundary inside a
  signature (Result[R, string] where the consumer never imports
  R) resolved nowhere — boot stamps the resolved decl on every
  annotation's Ty (TY_APP.decl, never read by ty_eq) and the
  field-access consumer honors the stamp; the self mirror is a
  lookup_type_closure fallback (payload consumers only,
  annotations keep the strict import-scoped law) at the field
  access, the layout payload walks, and the low field/method
  sites, plus item-imported fns join the call candidates both in
  the checker and the lowering (use other.f; then f() — the
  home's full overload set rides the name) and the module
  call m.f(args) lowers as the direct named call (low_method
  gained method_ty's combined-path branch).
  57 = `as` casts on float immediates reinterpreted bits (inf as
  i64 printed 9218868437227405312 — the f64 bit pattern):
  irgen's Cast derived the source lane from the DESTINATION when
  the operand was an immediate, so no trunc_sat ever ran; the
  source now comes from the value's own shape (F64v→F64,
  I64→I64), and eval_const's float As-arm folds through the
  saturating law (NaN→0, clamp, wrap) instead of returning the
  float unchanged.
- eprintf was spec'd (spec §4's format trio) but rejected by BOTH
  compilers; the prelude now declares it beside printf (boot's
  emit already skipped the decl and desugared the calls; the
  self lowering's anchor was waiting for it).
- Boot perf fix (the wave's own blocker): compute_closures'
  closure_walk recursed through every already-collected module's
  imports — path-count exponential on diamond-heavy use graphs;
  the facade's wide top fan-out put EVERY battery case over the
  20s cap (a clean run crawled past 9 minutes without
  finishing). The walk now returns at the closure membership
  guard (the self modsys mirror always had it) — the battery
  runs 173/173 in ~2.5 minutes.
- White-box 171 → 173 (the runner battery: blocks/file tests/
  must-fail/one report through run_paths; the filter, the honest
  zero-match, the headers, the verb's exit law). The two file
  fixtures live under tests/self/runner/ (passing file cases);
  the deliberately-failing block fixture lives under
  testdata/runner/ — outside every walked tree (rho test tests
  and rho test libs/compiler both recurse; a must-fail BLOCK
  can never live under them). Suites 128 → 131 (payload_field,
  file_ok, file_expect); count pins updated. Selftest 1660.

### 2026-10-03 (H1.21 — fmt through the mirror)

- The canonical printer lives in libs/compiler/fmt (boot fmt.c's
  laws mirrored field-for-field over the self AST). The float digit
  core (exact 17 significant digits, half-even) moved from the
  driver into fmt; driver.g17 re-exports it (%.17g dump shaping)
  and fmt.float_text is the runtime shaping (fixed [-4, 20],
  integral keeps .0, scientific without '+').
- Defects 52-55 (boot fmt + the mirror's parser, found by the
  golden sweep): 52 = an unfoldable block EXPRESSION printed
  f_stmt's ';'-terminated shape → ';;', never re-parsed; 53 = the
  mirror's impl bodies ate a trailing comma spec §4.2 refuses
  (removed; the white-box source that used it fixed); 54 = the
  variant binder shorthand (S.R { w, h }) printed 'S.R {  }' —
  boot iterated the wrong list and dropped every binding; 55 = an
  `as` expression as a postfix receiver lost its parens
  ('5 as i32.hash()' never re-parsed; as wraps at parent_prec
  >= 11). The fmt battery (gate leg 4) gained tests/ir/*.rho — its
  absence is how 54/55 survived.
- Perf: line queries build a line-start table once and binary
  search (the per-stamp newline scan was O(n^2); the P parser
  struct and the fmt F struct both carry the table now).
- The mirror's string law is stricter than boot's de facto one: a
  NUL byte or an invalid UTF-8 byte inside a cooked string escapes
  as \xNN so the content survives (boot's C strings drop NULs
  silently; well-formed UTF-8 rides verbatim either way).
- The verb: driver.fmt_source (normalize → parse → print →
  re-parse → print → byte-compare, hard errors) for files that fit
  one budget; driver.fmt_file_out writes one round so the gate's
  leg 2e can verify the 5.2k-line facade across two processes
  (round 2's parse IS the re-parse law; equal bytes ARE the
  fixpoint). Leg 2e formats every compiler/std source twice —
  the mirror formats its own source.
- White-box 163 → 171: canonical goldens captured live from boot
  (decl/stmt battery, comment law, if/closure statement shapes),
  float text, the verb's fixpoint, a real file, NUL, UTF-8.
  Gate green (128 suites + 171 white-box + parities 87/92/83).


- 2026-10-03 (H1.20 slice 7b — managed slice elements through the
  IR): the element kinds land whole. elem_width accepts rc struct
  references (one 4-byte cell) and strings (an 8-byte pair cell);
  slice literals, variadic rest packs, make fills, slicing, index
  reads and index stores all route by element kind — rc elements
  stamp a per-kind walker through the new IrOp.WalkStamp (the
  Layouts.slice_elems registry; the table id = 1 + the final
  struct-walker count + index, assigned at gen — EqStep's law, so
  late walker growth never bakes a stale id), the walker releasing
  each cell at the block's death (cells = len>>2, defect 23's law);
  slicing retains per copied cell; managed fills retain beyond cell
  0; index READS own their +1 (rc retains, strings sretain — the
  missing retain over-released sibling blocks and corrupted their
  reads); index stores retire the old cell (rc) or the old pair
  (string) before writing. String cells never register a walker
  (their counts leak until the 0.2 walker engine — boot's law,
  mirrored exactly). Floor: tests/ir/sliceelem.rho — self output
  byte-identical to boot, the self-built module wasm-validates.
  Boot regression: tests/lang/slice_managed_test.rho (suites
  127 → 128, count pins updated). Battery 162 → 163; gate green.

- 2026-10-03 (H1.20 slice 7a — managed payloads in enum rows;
  defects 49-51): string and slice payloads ride enum rows whole.
  The layout gives pairs two i32 lanes (the borrow law — rows
  carry no +1, no walker retain/release, boot's ty_is_pair); the
  ctor and the pattern binders grew pair branches that copy two
  lanes (a fresh Buf2 row for binders); == compares string
  payloads by content through k.strequal in the live variant's own
  lanes (each lane read through ITS unified lane kind); .hash()
  folds content through k.fnv_str; and generic instances carry
  managed payloads (Opt[string] through the instance's own row —
  the big std-lib unlock). Slice payloads construct and match but
  ==/hash refuse (the never-list). Defect 49 (BOOT + self mirror,
  found through the holder row): the engine plans read a string
  payload's len lane at off+4 — under an 8-byte unified slot that
  reads the extension's zero high word, so same-tag strings
  compared content-blind (a selftest golden had PINNED the bug:
  "labb" equaled "lab"); CmpSlot.CStr now carries both lane
  offsets and boot's mem walkers take the pair's second offset.
  Defect 50 (self, latent since 5b): hash_fold_row chained every
  variant diamond off the pre-loop accumulator — a second payload
  variant discarded the first's folds (two payload variants
  hashed to the tag-only value; only the inline .hash() path, the
  engine steps were fine). Defect 51 (self checker):
  default_eq_ok/ty_hashable only walked an enum's INSTANCE args,
  never the DECLARED variant payloads — a slice payload slipped
  the never-list and died in the lowering with a misleading
  message; both walks now visit every variant's tuple/field types
  (boot's slot_disables_default law). Floor: tests/ir/enumstr.rho
  + enumstr2.rho (split for the 2^31 block budget) — self output
  byte-identical to boot, the self-built modules wasm-validate.
  Boot regressions: tests/eq/enum_str_payload_test.rho (defect
  49's shape) + tests/diag/enum_slice_payload_test.rho (the
  never-list); the comparison_layer selftest row re-pinned on the
  true law (suites 125 → 127, count pins updated). Battery
  159 → 162; gate green.

- 2026-10-03 (H1.20 slice 5c — operator-trait dispatch through the
  IR; defect 48): the comparison operators dispatch to visible
  home-module impls. The lowering queries the same visible_impls
  table the checker gates with: a visible impl Eq REPLACES the
  default entirely (a == b is a.eq(b), the operands' +1s moving
  into the call — boot's emit_impl_method_call2; struct receivers
  materialize a ref, enum receivers pass raw row operands), !=
  negates; a visible impl Ord carries < with its three derivations
  (swap for > and <=, negate for <= and >=). Only PLAIN impls
  dispatch at the operator site — ImplSym grew a `generic` flag
  (impl targs or method gparams skip; generic instances keep the
  derived-engine floor until the registry waves cover them).
  Floor: tests/ir/implops.rho (the Mod2 parity law, the four Ord
  derivations, an enum impl Eq tag-blind through row operands) —
  self output byte-identical to boot and the self-built module
  wasm-validates. Defect 48 (BOOT): check_impl_bodies stamped the
  receiver's type on the node only inside the generic graft — a
  non-generic impl's `self` emitted as ONE lane (NULL type)
  against the caller's full row, so matching an enum `self`
  inside the body trapped; struct receivers hid it (a ref is one
  lane too). The stamp now runs for every impl method, and as a
  side effect struct receivers now RELEASE at exit per the
  +1-move law (the canary re-stamped). Boot regression:
  tests/eq/enum_impl_test.rho (suites 124 → 125; the count pin in
  testruntest.c rode along). Battery 50 → 51; gate green.

- 2026-10-03 (H1.20 slice 5b — the hash engine through the IR;
  defects 45-47): .hash() lands whole on the self side. The
  kernel's hash half was already ported with 5a (k.hash, h_push,
  the fnv family); this slice wires it: gen_hash_step_fn walks
  the SAME plans as the eq steps (the phase machine — 255 asks
  the slot count, phase i folds slot i into the top frame's
  accumulator at K_HASH_SP+24; enum rows fold the tag then the
  live variant's payload inline), the hash table region
  continues the eq ids (IrOp.HashStep), and the lowering
  intercepts .hash() by receiver kind — scalars/strings fold
  inline through the fnv family (the offset rides the signed
  i64 literal), enum VALUE rows fold in registers at the
  payload's own lane, structs borrow + k.hash + release.
  Defect 45 (self, latent): gen_call pushed EVERY i64 immediate
  arg as i32.const — the fold pass substitutes constants into
  call args, and the .hash() offset was the first i64 immediate
  to ride one (truncated to 0x84222325); the callee's param lane
  now decides (with a forward-callee guard — clones materialize
  after their callers). Defect 46 (BOOT, the big one): k.h_push's
  black-memo fold stored through k_sa (the STATE ADDRESS) — the
  fold landed in the state block's +24 word, clobbering the RUN
  ID, so every shared-substructure black-hit lost its fold AND
  corrupted later memo probes (stale stamps read empty): equal
  structures hashed apart (t1 == t3 true, hashes different) —
  the eq/hash contract Map depends on. The self port carried it
  verbatim; both fixed (k_ld dereferences the frame). Boot-side
  regression: tests/eq/hash_law_test.rho grew the sharing-law
  rows; the canary re-stamped (the k.h_push bytes changed).
  Defect 47 (self, latent): emit_cmp never emitted i64 compares
  — i64 == i64 produced i32.eq over two i64 locals (invalid
  wasm; the lenient interpreter ran it numerically); the operand
  lane now selects, and gate leg 2c caught it the day it shipped.
  Floor: eqengine.rho grew the hash rows (12 pinned values, the
  -0.0/+0.0 normalization, the sharing law) + hashcycle.rho
  (exit 101). Battery 157 -> 159; gate green.

- 2026-10-03 (H1.20 slice 5a — the eq engine through the IR;
  defects 43-44; the four kernel-validate quirks fixed): struct
  == lands whole on the self side. kernel_eq.rho ports the B7.5
  engine (the iterative slot-walker dispatch, grey/black pair
  memo, the sentinel black-marking window, the run-id stamp law,
  "eq cycle" panic) over the kernel builder; the lowering
  registers comparison STEPS as pure plans (CmpSlot: scalars,
  strings, child refs, enum rows with their per-variant packed
  offsets — weak fields invisible), gen walks the plans after
  the kernel ids exist, and the IR references steps by registry
  INDEX (IrOp.EqStep materializes the table id at gen time —
  ids never bake into the IR because the lazy walker growth
  would shift them). The table grows a step region between the
  walkers and the trampolines; slot 0 stays the engine's
  black-marking sentinel. Enum-typed STRUCT fields land with the
  same slice (packed row parking in the block, row copy in/out
  at literals/reads/writes — rows are borrows, no counts move),
  and enum VALUE == over struct-ref payloads routes through the
  engine off borrowed row slots. Defect 43 (self): a unit
  variant in == fell through an unterminated nxt chain (an
  invalid CFG — E.U == E.U trapped); the chain now closes with
  the true edge. Defect 44 (self): the fn-field READ wrote its
  lanes swapped (the slot lane carried the box — a called
  closure dispatched a heap address through call_indirect).
  ALSO FIXED: the four standing wasm-validate quirks in the
  self kernel's hand-written templates (bn_shl's void-if with a
  value branch — branch stacks start empty at an if, the typed
  if now PRODUCES the increment; bn_mul10's i64 condition
  narrowed; the print_f64/sprint_f64 i32/i64 shift operands) —
  self-built modules now VALIDATE, and gate leg 2c pins one
  against the external validator every run. Floor:
  tests/ir/eqengine.rho (scalars/strings/refs/enum fields/DAG
  sharing/unit variants/self-referential types — acc=101010017
  boot-identical) + tests/ir/eqcycle.rho (exit 101, "panic: eq
  cycle"). Battery 154 -> 157; gate green.

- 2026-10-03 (fix 42 + the floor-manifest catch-up): fmt refused
  a statement-position bare block whose trailing statement is a
  control statement — the while parses as the block's unit-typed
  TAIL expression, and block_inline_ok only scanned stmts, so the
  one-line path printed the literal `<expr>` and the output never
  re-parsed (exposed by slice 6's driver source; latent since
  B8.1). block_inline_ok now checks the tail through
  ctrl_inline_ok (while/loop never fold; if/match fold exactly
  when their arms do), and f_stmt gained the ND_BLOCK case — the
  multi-line statement-block shape with the terminating `;` (the
  parser cannot know the block ends without it). Regression:
  fmttest bare_block_control_tail. Also: floor.txt had not grown
  since H1.19 — the H1.17/H1.20 rows every slice's status log
  claims (enums, generics, generic_types, gmethods, weak,
  statics, corpus 070) are now in the manifest where the law
  says they live.

- 2026-10-03 (H1.20 slices 4+6 — weak views; statics + the
  intrinsics window; defects 40-41): weak lands whole (the view's
  wrc +1 at weak.from, weak reads yield +1 wrc, binds die at
  scope death, w.get() probes through k.weak_get's (tag, elem)
  row at the Option instance's lanes, the masked death holds) —
  the 032 corpus row's row-equality compare rides the
  comparison-engine slice. Statics: fold_statics registers every
  static mut with its comptime init, IrOp.GGet/GSet address the
  mutable globals (a string spans (ptr, len) with pooled bytes),
  the driver passes GDefs into gen_module2, and reads/writes stay
  module-private. The intrinsics window now GATES (spec §3): user
  modules refuse `__`-prefixed decls, `intrinsics.`-prefixed
  names, and the `intrinsics` fn owner (boot + self). Defect 40
  (boot): a bool static's init emitted 0 — the CkCv bool arm was
  read as v.i; regression tests/lang/statics_bool_test.rho.
  Defect 41 (self, latent): a const string never printed right —
  row-typed immediates materialized through emit (one lane
  allocated), the fold pass propagated the string immediate into
  slot_get rows, and fmt string holes rode row_base_of(0);
  materialize pre-allocates Buf2/Fn2 rows, fold refuses string
  consts, the fmt hole materializes, gen_inst parks (ptr, len).
  Floor: tests/ir/weak.rho, tests/ir/statics.rho, the 070 corpus
  row; battery 152 -> 154; suites 123 -> 124.

- 2026-10-03 (H1.20 slices 2-3 — generic structs/enums at use +
  generic-owner methods): instance field projection (the checker
  substitutes the receiver's args — Pair[i32, i64].first is i32),
  per-instance enum ctors at every shape (call/method/field/path
  route through the checker's want-driven instance type into
  elayout_of_inst), variant payloads read off the instance clone,
  and the prelude's accessor family (Option.get/get_or,
  Result.unwrap/unwrap_or — implicit owner-generics) instantiates
  per receiver into the same GInst registry: the bare `self`
  param binds at the owner instance App(Owner, args) inside the
  clone, method_ty registers at its single pick, low_method
  routes by receiver args, and the driver skips generic-owner
  decls (they lower only as instances). Floor:
  tests/ir/generic_types.rho + gmethods.rho; battery 149 → 151.

- 2026-10-03 (H1.20 slice 1 + defect 39 — generic free fns
  through the IR; the eq-step table base): monomorphization
  lands whole: the checker instantiates at the call site (the
  GInst registry — first-use order IS the driver's lowering
  order; dedupe by decl + targs; clone names carry the targs
  key; the clone re-checks on a clean scope and nested generic
  calls grow the registry before the driver reads it), the
  driver walks the registry after the modules (index-based —
  the list grows mid-walk), low_call replays the checker's
  inference to route a generic call to its clone, and the
  generic decl itself lowers ONLY as its instances. Two
  blockers found red-first and fixed: (1) defect 39, boot —
  the eq/hash step table base double-counted the slice-elem
  walker family (nslice_walkers already rides nclosure_walkers;
  the formula also missed the fnref trampolines), shifting
  every comparison step id right by the managed-element-kind
  count: struct `==` with 8+ distinct Vec instances dispatched
  the WRONG step — always-true compares, spurious "eq cycle"
  panics on acyclic data, OOB traps. Repro locked in
  tests/eq/…: a struct over 8 distinct Vec[X] fields + the
  Node-shape minimal case. (2) self irgen had no forward-call
  support at all (masked by the helpers-before-main source
  convention): gen_module now pre-reserves every fn's index
  AND result count before any body emits (boot B8.3's law) —
  the generic registry trails its callers, so the old
  register-after-emit order refused every generic call. Floor:
  tests/ir/generics.rho (inference, multi-param, nested
  instantiation, recursion, the self tail call under TCO,
  dedupe) + the registry white-box row; battery 149/149.

- 2026-10-02 (H1.19 DONE — slice 3: variadic packing + the
  labels floor row): the variadic rest parameter lowers as a
  slice on the callee side (the checker's callee-side law now
  rides the lowering's param binding too) and a call past the
  fixed params packs its extras — always, possibly none — into
  a fresh counted rest slice: buf_alloc of n*sz bytes, per-element
  lane stores, the (data, count) pair as one call arg; the
  candidate filter mirrors the checker's variadic arity law
  (args >= fixed-1). Managed ELEMENT kinds (strings, rc refs)
  refuse deterministically — they ride H1.20's slice walker
  family, exactly as H1.18's slice literals already do. Floor:
  tests/corpus/052_variadic_test.rho + tests/ir/variadics.rho
  (every VALUE element kind, zero extras through many, the rest
  read lengthwise and cellwise) + tests/ir/labels.rho (labeled
  break/continue across nesting towers — boot-identical
  through self, riding the earlier slices' control machinery).
  White-box 144 → 147; suites 122/122; selftest 1654. H1.19
  complete: S5, value-position control, named fn values,
  closure literals, variadics, labels — all through the IR.

- 2026-10-02 (H1.19 slice 2 — closure literals through the IR;
  defects 34-38): a closure value is the (table slot, capture
  box) pair — the box a kernel block [rc][wrc][walker][size]
  with captures lane-packed in first-use order, managed kinds
  (rc structs, buffers, fn values) retaining their +1 in and a
  synthetic walker Layout releasing at death; the body lowers as
  its own IrFunc (takes_box: param 0 is the box, captures read
  as box loads, +1 per read), IrOp.CloRef seats the value, and
  the fn-value table seats box-carrying targets directly (no
  trampoline). NESTED closures capture through the chain: the
  enclosing scan walks nested bodies through (each box carries
  the grandparent names the inner needs), the inner scan/fill
  falls back to the enclosing capture table (raw box-to-box
  loads move the count), and a captured fn value called in call
  position routes through low_fn_value_call. Five defects found
  red-first on the way: 34 = fold's substitution/uses tables
  lacked IrOp.CallFn (const call-args vanished, the arg vreg
  read an unwritten local); 35 = irgen's fn-value region based
  its slots on table_min while no walker region exists (-1 =
  "no table yet" stored as the slot); 36 = boot's nested
  captures broke twice over — ND_CLOSURE aliased the enclosing
  frame's closure pointer while nested bodies checked, captures
  never chained to enclosing closures, and the inner box fill
  read frame slots that don't exist (now: CkFn.parent chains
  the note, the fill relays through the enclosing box); 37 =
  boot's call-position fn-value callee resolved without noting
  captures (the shared ck_note_path_capture now covers both
  read shapes); 38 = boot fmt printed multi-statement closure
  bodies and match arm blocks through the inline statement
  printer, emitting literal `<expr>` (both now fall back to the
  multi-line statement shape — blocks are expressions, the form
  re-parses anywhere). Floor: tests/ir/closures.rho (every
  capture kind, first-use order, shadowing, capture-free box 0,
  nested literals, fn-typed fields and captures, shared
  bindings) + 051 join the differential floor; white-box
  142 → 144; suites 122/122; selftest 1654.

- 2026-10-02 (H1.19 slice 1 — the S5 family, value-position
  control, named fn values): compound assignment desugars in
  place to `lv = lv <op> rhs` at the lowering door and rides the
  plain paths (buffers keep their two append shapes; a non-ADD
  compound on a buffer refuses by name) — the floor's
  compound.rho pins every op over bindings, struct fields, slice
  cells, floats, the narrow-lane shift mask, the i64 lane, and
  the compound div-trap law (exit 101) boot-identical through
  self; tests/lang/compound_test.rho rides the floor with it.
  if/match/block as value-position expressions land through the
  join-param law (enum ROW and Buf2 joins included; the else-if
  chain types through else_arm_ty — check/lib.rho's fix),
  floor-pinned by tests/ir/exprs.rho. Named fns are VALUES:
  IrTy.Fn2 carries the (table slot, capture box) pair as two
  adjacent i32 vregs (the same row discipline as Buf2, managed
  through the box lane — k.retain/release guard 0), IrOp.FnRef
  parks (slot, 0), IrOp.CallFn calls through the pair
  (call_indirect over the exact (box, lanes...) -> ret-lanes
  type); irgen's pre-scan assigns trampoline slots after the
  walker region in first-seen order and one (box, params) -> ret
  forwarder per referenced fn. A WIP regression class found and
  fixed: the fn-value probe in low_call pre-empted the variadic
  anchors (printf/len/format type as Ty.Fn through the prelude)
  — a bare one-segment callee path now skips the probe and lets
  the anchors and named-fn resolution win. Closure literals
  (capture boxes), variadic packing, and the labels floor row
  remain inside H1.19. White-box 139 → 142 (compound, exprs,
  the lang compound battery); selftest 1654; gate green.

- 2026-10-02 (H1.18 DONE — slices & strings through the IR): the
  (ptr, len) pair rides as ONE value — IrTy.Buf2, two adjacent
  i32 vregs through vregs_typed, the same row discipline as enum
  rows but MANAGED: every read retains (sretain's pool guard
  makes literal ptrs free), every death releases. Literals park
  in the pool (BufLit; all-literal + chains fold at lowering);
  concat flattens the left spine (one block, half-again
  headroom, one fill per piece) with the pairwise k.strcat2
  shape; BOTH append statement shapes — `s = s + piece` AND `s +=
  piece` — route through k.append (in-place when heap-resident,
  rc==1, slack fits; O(total) pinned at scale in the floor).
  len/index (bounds panic)/open-end slicing/make both forms/
  slice literals/element stores/string struct fields (the
  walker flag) all through boot's B7.3 laws. The format
  directive walk landed in kernel_flt: widths, aligns,
  zero-pad, x/X/o/b bases, float precision via sprint_f64_fix,
  {{ }} escapes, format() as a value. Numeric compound assign
  (S5 family) refuses naming H1.19; slice-typed STRUCT fields
  refuse naming H1.20 (the walker waves — managed element
  fields). The old "compound assignment is not the language"
  placeholder was wrong against spec §5 — corrected. Floor:
  tests/ir/strings.rho byte-identical boot vs self (the
  manifest's 8th row). White-box 137 → 139 (the two append
  shapes; the H1.19 refusal); selftest 1654; gate green.

- 2026-10-02 (H1.17 DONE — enums & match through the IR; defects
  31/32/33): the row is the value. ELay shapes [tag, payload...]
  with unified lanes; reg_lanes/ret_lanes carry per-slot lanes
  into the backend (wasm multi-value params/results); ctor/match/
  span-eq/as-i32/'?' per boot's B7.2 laws; or-patterns join one
  binder set. Or-pattern ok-joins take params by the FIRST
  alternative's binders, each alternative feeding its own temps
  as branch args. Defects: (31) fold's per-block substitution
  starved later blocks of their Consts; (32) the tower's trailing
  unreachable sat inside the loop (invalid wasm, misrun towers);
  (33) arm-assigned names lost their rebinds at if/match joins
  (now carried as join params with per-arm entry snapshots).
  Also: run.rho's keeps sized to arity (defect 30's rho twin).
  Floor tests/ir/enums.rho boot-identical through self; white-box
  137/137; suites 122/122; selftest 1654; gate green.

- 2026-10-02 (H1.16 DONE — references, rc, defer through the IR;
  defect 30): the counting law is the wave. Every rc-typed
  expression owns exactly one count; consumers move or release
  it; scope death runs defers LIFO then owned releases in reverse
  bind order; divergence paths (return/break/continue) EMIT the
  crossed scopes' effects but keep the binding state (boot's
  saved-nscopes law — one emit-time walk among several CFG paths).
  ir/lay.rho computes the layouts + walker ids; k.release
  dispatches through the walker table (nwalkers-gated
  call_indirect); irgen emits the dummy-headed elem segment.
  Methods = owner-qualified calls with self bound to the owner
  instance; T.f associated calls pass plain args. printf's minimal
  directive floor: {} slots with integer args through
  k.print_i64/print_u64 between builder pieces. Defect 30 (boot
  interpreter): fn-return and branch transfers kept values in
  fixed u64 keep[8] buffers — enum rows past 8 lanes dropped
  silently (IrOp's widened Store row = 9 lanes); buffers now size
  to the arity, pinned by an 11-lane row in the suites. Floor:
  tests/ir/structs.rho boot-identical through self. White-box
  133/133; selftest 1654; gate green.

- 2026-10-02 (defect 30 — boot's interpreter dropped wide result
  rows): wasm_run's function-return transfer and the br/br_if
  value transfer both carried the kept values in fixed keep[8]
  arrays with `k < 8` guards — an aggregate result row wider than
  8 lanes (an enum's uniform slot row; H1.16's IrOp.Store
  widened IrOp to 9) lost lane 9+ at every return, and the caller
  parked garbage: a stack underflow at the last local.set. Found
  via lldb (fn index → the -g wat name → fold_func) plus
  RHO_CHECK_STACK after a minimal cross-boundary ctor repro; the
  keep buffers now allocate to the arity. Red-first pinned by
  tests/lang/wide_enum_row_test.rho (11-lane row through a fn
  boundary + a match read).

- 2026-10-01 (H1.15 — the wasm backend's lowering half; the
  pipeline CLOSES): backends/wasm/irgen.rho generates one WFunc
  per IrFunc into a kernel-installed WModule; driver.build_wasm
  runs the whole self pipeline (load → check → lower every fn →
  fold/tco/concat → gen → write bytes). SSA → wasm: one local per
  vreg at its lane (narrow ints ride i32 width-truncated — the
  wrap law re-truncates after arithmetic); block parameters are
  plain locals set before each edge. The CFG rides a DISPATCH
  LOOP: a tower of wasm blocks (innermost = block 0) with a
  br_table on the current-block local; every body ends by setting
  the next id and branching to the loop head — correct for any
  CFG the lowering builds, structured emission is a later
  optimization. Calls resolve through one name→index map (kernel
  fns registered with the import offset — the map once forgot it
  and called the wrong kernel); results store or drop by the
  callee's REAL arity (srelease is void). Traps pool their message
  and call k.panic (exit 101, "panic: <msg>" on fd 2). Literal
  printf/eprintf desugar in the lowering to the builder tail
  (buf_alloc → sb_cat → io_write → srelease); the directive walk
  rides H1.18. THE FLOOR: hello world through self ==
  boot byte-for-byte (tests/ir/hello.rho), plus behavior rows
  (loops with carried state, direct calls, guarded division,
  the fold's trap law observable end-to-end: exit 101 +
  the panic line on fd 2) — tests/ir/behaviors.rho,
  tests/ir/trapdiv.rho. Two irgen defects found by the trace
  window: raw-register LocalGets bypassing the local map, and a
  br-depth formula counting closed wrappers (br $L = n - bi).
  White-box 127/127 (the suite grew past earlier truncated runs);
  selftest 1654; gate green (the test-run graph cache landed in
  the same commit: block cases share the parent's loaded+checked
  graph, 127 blocks 311.8s → 68.6s — the H1.15 battery had
  outgrown the gate's leg-2b cap).

## Status log

- 2026-10-01 (H1.14 — the ir pass family): ir/passes.rho with the
  three named passes over IrFunc, the Pipeline reshaped from its
  []u8 stub to the real domain (apply returns Result; an unknown
  pass refuses honestly; default_pipeline = fold, tco, concat).
  fold: one forward walk per block, substituting folded constants
  into every later operand — bare Const materializations ride the
  substitution too. The envelope law at the fold's door: a CONSTANT
  zero divisor materializes the panic whatever the lhs is (the
  block truncates at the trap and ends in trap "integer divide by
  zero"); MIN/-1 division never folds (runtime-law ambiguous);
  casts off untyped immediates never fold; narrow lanes wrap
  sign/zero-extended back; shift counts mask to the LANE width
  (boot's runtime law). tco: boot's exact scope — a SELF call as
  the block's last instruction whose result flows straight to ret
  becomes br b0(new row); relies on the new block law: block 0's
  params mirror the fn params (the lowering records them). concat:
  an outer k.strcat2 whose left operand is a single-use
  strcat2/append result becomes k.append (capacity reuse); a left
  with any other reader stays. Driver: dump_ir(path, after) runs
  the pipeline through the named pass and prints every fn;
  refusals print as named notes (the corpus sweep stays honest
  about the lowered subset). tests/ir/fix1.rho is the committed
  fixture (slice-2 surface). White-box 83/83: substitution chains,
  the trap law, u8 wrapping, MIN/-1 non-fold, TCO positive and
  negative, concat positive and shared-left negative, dump
  determinism.

- 2026-10-01 (H1.13 slice 2 — the lowering skeleton + defects
  28/29): libs/compiler/ir/lower.rho — lower_fn walks a checked
  fn with expr_ty as its type oracle (types from check, values
  from the builders, always want-driven so consumer-typed
  literals follow the checker's decision). SSA by construction:
  lets declare, assignments REBIND, loop-carried variables ride
  the loop header's block parameters (entry edge passes the
  pre-loop registers, the back edge the current ones, the exit's
  params are the after-loop values — a break feeds its own row,
  the cond-false edge the header's). Scope discipline mirrors
  the checker exactly: blanked slots at block death (defect 28's
  law), ck.locals pushed in lockstep. Coverage: scalars (literals
  at the want, int/float binops with the div/rem trap law,
  unsigned division/shifts by operand type, float comparisons
  after the operand-type routing fix, casts, neg/not), control
  (if statements + expressions over a join param, while/loop
  with carried sets collected conservatively, labeled and bare
  break/continue, panic → trap terminator with dead-block
  skipping), short-circuit &&/|| as diamonds, direct calls
  (arity-unique then exact-type resolution, home-qualified
  module names with overload suffixes). Deferred with named
  refusals: match (slice 4), defer/rc (slice 3), len/strings/
  slices (slice 3), generic + qualified calls (slice 4).
  White-box goldens: 11 lowered shapes byte-pinned. Model grew
  per-register types (reg_tys, vreg(ty), emit(id, ty, op),
  block_param) and the float comparison kinds.
- 2026-10-01 (defect 29 — boot's module-pass list was a fixed
  [32] array): with the graph at exactly 32 modules (lower.rho
  was the 32nd), check_graph_set's pass_mods[32] silently
  skipped the last module's body check — the failure surfaced
  only at emit as "call without resolution"/"let without a bound
  local" pointing at the skipped module (runner), and only when
  the new file happened to check clean, which made the first
  bisects chase ghosts. Fixed: the pass list is arena-allocated
  at 1 + module count, no cap. Red-first pinned by the lowering
  tests' tree build itself.
- 2026-10-01 (defect 28 — block scope death leaked dead binders):
  check_block_scope/block_ty never popped a block's locals, so
  after a shadowing block died, lookup_local still found the
  DEAD inner binding — a legal program (`let x: i32 = 1; { let
  x: i64 = 2; }; x + 1`) refused with "the body must return
  'i32', it completes with 'i64'", and dead names resolved after
  their block. Fixed with the checker's own blank-pop idiom
  (arm binders, closure params already did this); red-first
  white-box test pins both directions.

- 2026-10-01 (H1.13 slice 1 — the ir core's model + printer): the
  block-parameter SSA data model in libs/compiler/ir/model.rho —
  IrTy (the scalar kinds + Ref), BinKind/CmpKind (the checked
  binops carry their traps as part of the op; folding routes
  through Trap per the pass-envelope law), Val (registers or
  immediates, moved in from the H1.1 skeleton), Inst/Term
  (Ret/Br/BrIf carry block ARGUMENTS — no phi, no dominance,
  ever), IrBlock with entry parameters, IrFunc with the vreg
  counter and emit/param/block/set_term builders (block id ==
  index is the invariant the printer and passes rely on) — plus
  print.rho, the deterministic text printer (one function, one
  text, goldens byte-identical): `fn @name(ty %n, ...) -> ty {`
  blocks as `bN(params):` with two-space instructions
  `%r = <op> operands` and terminators `ret`/`br bN(args)`/
  `br_if v -> bT(args), bE(args)`/`trap "msg"`/`unreachable`.
  Goldens pin three hand-built shapes: the max diamond, the
  sum_to loop (the accumulator rides the block arguments), and a
  div guard with the explicit trap terminator. White-box 116/116;
  selftest 1654; gate green. Next: the lowering from checked AST
  (rc insertion, defer LIFO, match, closure boxes,
  monomorphization — decided here, once).

- 2026-10-01 (H1.12 slice 4 + DONE — the syscall tails, the fill
  tails, and the kernel library complete): kernel_io.rho emits
  the S1.1 surface — io_read/io_write (errno folds to a byte
  count, scratch iovec at 1832/nread at 1840), io_open
  (path_open against the preopen dirfd 3, oflags creat|trunc
  when writing, the 0x66/0x26 rights law, wasmtime 40's
  nine-lane linkage with the fd-out pointer last, errno 0 → fd
  else -1), io_close (folds to 0); path_open and fd_close join
  the preview1 imports as 3 and 4 with their types riding after
  the walker's so its hardcoded type index holds. kernel_buf
  gains sb_fill (n copies of a char over append_ch) and sb_zfill
  (the zero-flag render: a leading '-' stays first, pad = w - l
  zeros, then the rest — total length exactly w; l >= w is a
  plain cat), both under the move-retire law. The in-process
  host grew a per-run VIRTUAL FILESYSTEM for the syscall tails —
  deterministic, isolated, no host-fs escape: fds 0/1/2 keep
  their capture semantics, path_open serves a path-keyed byte
  table (write-mode truncates, read of a missing path is errno
  44), fd_read serves a cursor, and do_call's import lanes
  widened from four to the signature's true count (path_open
  rides nine). Tests: the io round-trip (write "hello world",
  close, reopen, read back through the captured fd) + the
  missing-path fold to -1; the fill tails (spaces, "-007" sign
  law, l >= w plain cat). One red-first fix: sb_zfill's sign
  path originally zeroed pad-1 (total w-1) — the sign byte
  covers one of w's slots, so the zero count is pad. With every
  named B6.2 family landed — allocator, rc/weak, panic, the
  i64/u64/f64 printers + sprint twins, string prims, the
  accumulation + fill tails, the syscall tails — H1.12's kernel
  library is complete; boot's sprint_bits/sprint_f64_fix stay
  with their consumers (the {:b}/{:f} format era, H1.18), and
  the "emitted into every program" clause closes with H1.15's
  lowering, which is the first compile path that installs the
  kernel into user programs. White-box 115/115; selftest 1654;
  gate green through leg 13. Next: **H1.13 — the ir core**.

- 2026-10-01 (H1.12 slices 1–3 — the kernel runtime library, B6.2
  scope; this entry also logs slices 1/2b retroactively): slice 1
  landed kernel_core (the reclaiming size-class allocator with
  zero-on-reuse and the wrc-death law, rc/weak glue, panic with
  its defined exit-101 line, print_i64/print_u64 decimal
  printers); slice 2b landed kernel_base + kernel_buf (the
  counted-buffer family: buf_alloc/buf_fill, strcat2, append/
  append_ch, slice_copy, sretain/srelease, sb_cat) with KIds/KCtx/
  KFn factored to kernel_base so later slices import without a
  cycle. Slice 3 lands kernel_flt: the exact float text — R/S long
  division over little-endian u32-limb bignums (17 significant
  digits + one guard, round-half-even with the exact-tie digit
  parity, trailing-zero trim, fixed notation in [-4,21) else
  scientific d.ddd±X, ".0" on integrals, the nan/inf/±0 specials)
  plus the bignum helpers and the sprint twins (sprint_i64/
  sprint_u64/sprint_f64 value forms returning (start, len)
  pairs for format accumulation). Performance law learned the
  hard way: fixed full-width limb loops (96 limbs) made every
  print_f64 cost ~600k interpreter steps and the whole float
  battery blew boot's outer instruction budget — the bounds
  (R ≤ 2^1024, S ≤ 2^1075) fit 34 limbs, K_FLT_LIMBS is 40, and
  every slot carries its effective top in the u32 below its base
  so set64/shl/mul10/cmp/sub/is_zero iterate only [0, top]
  (set64 clears the stale range, shl's move guards reads above
  old_top, sub reads b as zero above b's top); a 15-value
  round-trip row now costs ~20k steps. Bugs fixed red-first on
  the way: the round-up carry loop's else branch missed its exit
  Br out of the block (all-nines rippled every rounding); the
  float test table's hand-converted bit patterns were wrong for 7
  of 15 rows (regenerated from the exact decimal expansions —
  the printer had been right all along on those); the float
  battery now reads the captured fd 1 text in ONE run per row
  instead of re-running print_f64 per byte. The interpreter
  gained a windowed step trace (set_trace/set_trace_from, first
  3000 steps from a chosen step index — the debugging
  instrument that found all of the above). White-box 113/113;
  selftest 1654; gate green through leg 13. Still owed for H1.12:
  the io_read/io_write/io_open/io_close syscall tails and
  sb_fill/sb_zfill (slice 4), then the install-into-every-program
  wiring rides H1.15's lowering.

- 2026-10-01 (H1.11 DONE — backends/wasm, B6.1 scope; defects 26
  + 27 closed on the way): the self-hosted wasm semantic layer as a
  five-file package under libs/compiler/backends/wasm — ops (byte
  tables both directions), model (the module), code (WInstr
  encode/decode, control-target resolution, exact-arithmetic float
  bit reinterpretation with no intrinsic: f64_of_bits decomposes
  sign/exponent/mantissa over pow2 stepping), run (loader with
  structural validation; the flat-frame executor — one loop, a Vec
  of frames, never host recursion per frame; call-depth cap 2048
  trips as the defined `panic: stack overflow`, exit 101, the
  panic line captured on fd 2; instruction fuel; wasi hosts
  fd_write into captured fd 1/2 buffers and proc_exit), and the
  facade (the writer over std.wasm's skeleton — S1.5's byte
  discipline stays the one serializer; locals encode as
  deterministic runs). White-box battery ports all seven boot
  wasm rows (102/102; wasi_hello asserts the captured fd-1 bytes,
  stronger than boot's exit-only row; opcode_pins name-keys boot's
  53-row table to 52 — its I32_DIV_S row appeared twice).
  portmap LANDED["wasm"] = True with counterparts. Defect 26:
  boot's writer and loader both omitted the align+offset
  immediate pair for i32.load16_s/u and i32.store16 — a
  consistent pair agreeing on the wrong shape, invisible to
  boot's own run verb, caught by wasmtime ("invalid memop
  alignment") the moment a u16/i16 slice store emitted; fixed in
  boot both sides, tests/lang/u16_slice_test.rho pins it
  red-first (suites 121/121, counts bumped in the three places).
  Defect 27: boot's module-qualified call path (m.f(args)) checked
  only argument COUNT — an f64 argument into an f32 param emitted
  a type-mismatched call that only external validators caught
  (gate leg 5 found it compiling the new package); now every arg
  compares against its param after the want-threaded pass (a
  fitting literal already adapted), tests/diag/
  module_call_arg_type_test.rho pins the law. Gate green through
  leg 13 (96 binaries validate; typarity sweeps 78 fixtures with
  u16_slice in; tokparity 81; astparity 86).

- 2026-10-01 (H1.7 DONE — the --dump-types parity leg, gate leg 13):
  driver.dump_types renders the post-check type map (whole-graph
  check_all; inferred types pinned on the nodes during checking;
  consts stay <inferred> — boot's law) and tools/typarity.sh
  byte-compares boot vs self over the std-free fixture sweep:
  77/77 identical, now gate leg 13. The sweep was the first
  whole-corpus pass through the self checker and surfaced seven
  real holes, all fixed red-first with battery rows (white-box
  95/95): (1) call_ty substituted a generic param's vars into Err
  placeholders BEFORE unifying, so Pair[T,U]-typed args could never
  bind T/U — unify against the gparamized param instead;
  (2) impl methods never registered into the modules' fn tables —
  they only appeared to work inside variadic printf args, which
  ride unchecked; syms_of_module now registers them and the
  materialized clones register like declared methods; (3) trait
  defaults materialize per un-provided member (boot check.c's §4
  law): deep clone with Self→receiver-instance substitution
  (clone_subst_node/ty_self_subst — uniform field copy, per-
  element vec copy, SelfT replaced in ty_ann/to/elem/texprs),
  appended to the impl's method list so candidates, satisfaction,
  and the dump all walk one list; generic impls push their targs
  as method gparams and pin the bare receiver's instance;
  (4) method receivers bound Ty.Err (bare self) — now the owner
  instance with the owner's generics as free vars, and SelfT in
  annotations/ret substitutes too; (5) bare pattern names refine
  against the scrutinee enum (Red in Color position IS the unit
  variant, rewritten to PatVariant; a payload variant refuses
  with boot's message); (6) pattern payloads substitute the
  scrutinee's instance (Some(v) binds v:i32, not the enum's raw
  T); (7) module-qualified calls m.f(args) resolve through import
  bindings (combined-path resolve in method_ty). Plus the
  bare-variant ctor CALL fallback by consumer want, boot's
  "cannot infer the enum for bare variant" diagnostic, and the
  parse facade pub-uses node/gparam (pub use does NOT bind the
  name locally — both forms live side by side, boot's law, tested
  by hand). Gate green through leg 13.

- 2026-10-01 (H1.10 DONE — comptime in the check package): const
  evaluation over a CVal enum — literals, cross-references (the
  visiting set refuses cycles as "not comptime"), wrapping
  arithmetic at the consumer's annotated width (127+1 folds to
  -128 at i8), as-truncations, string content ==, and the named
  division-by-zero refusal; check_src_set applies --set overrides
  (root-const-only names, per-width range checks); a comptime-bool
  condition prunes its dead branch before checking in both the
  expression and statement if paths — found via the battery: the
  pruning first landed only in expr_ty while statement ifs ride
  stmt_check. folding_basics, set_overrides, dead_branch_pruning
  port (89/89); portmap LANDED["check"] flips — every boot
  checktest row now has its self counterpart. Gate green through
  leg 12. The self checker's remaining known gap vs boot: whole-
  graph --dump-types parity (H1.7's open leg) and the emit-side
  monomorphization machinery (H1.13+'s lowering).

- 2026-10-01 (H1.8 DONE + H1.9 DONE — the checker's B4.3+B4.4):
  H1.8 in two slices (match/patterns/exhaustiveness with named
  missing-pieces and the corrected scope law; the mut view law,
  marker pairing inside overload selection, captures). H1.9:
  satisfaction, the operator laws (impl-dispatch on ==, the hash
  retire law, the home-module law over loaded graphs), and
  generics — call-site inference with substitution into params and
  rets, struct-literal instance inference, arity checks, bounds at
  the site, bounded-tvar methods through the bound trait. Found en
  route and fixed: self's parser refused trailing commas after
  impl members (boot's grammar allows them); instance arity was
  only checked on literals, not annotations; the ret/field
  substitution needed gparam-izing before ty_subst (bare names
  parse as App, not Var). check_all = the whole-graph checking
  pass (the dump-types entry). White-box 86/86; gate green through
  leg 12. Still owed under H1.7: the --dump-types parity leg.

- 2026-10-01 (H1.8 slice 2 — the mut view law, marker pairing,
  captures): stores root at a binding — plain rebinding and
  field/index stores through a LOCAL demand `let mut` ("requires
  a mut binding"); mut receivers demand a mut root ("takes a mut
  receiver"); mut params are handles-only (structs/slices/
  strings; enums are borrows) and enum owners take no mut self;
  the mut argument marker pairs both directions INSIDE the
  overload's exact-match (a mismatched marker makes the candidate
  not-fit, exactly boot's "no overload matches" shape); closures
  check their bodies under a closure floor with a capture scan —
  mut VALUE locals refuse to capture ("cannot capture the mut
  value binding"), managed locals ride as shared views; closures
  type as fn values. The exhaustiveness messages now name the
  missing piece (variant 'B' uncovered / both 'true' and
  'false' / needs a '_' arm) and guards never close. Pattern
  field-map corrections found by the battery: pattern literals
  ride expr1, struct-form variant patterns re-shape as PatStruct
  with two segs, the variant shorthand carries fnames without
  fpats. mut_view_law, mut_markers_pair, captures_law, and the
  exhaustiveness/binder rows port (83/83).

- 2026-10-01 (H1.8 slice 1 — match, patterns, binders,
  exhaustiveness): patterns type against the scrutinee — literals
  unify, binders declare at the scrutinee's type, variant paths
  must name the scrutinee's enum (tuple and struct payload
  subpats recurse), struct patterns walk the declaration, and
  or-patterns share one binder set under a scoped floor. Arm
  bodies may be bare expressions or blocks; arm values unify with
  diverging arms exempt. Exhaustiveness closes by scrutinee kind
  (enum: all variants or `_`/an irrefutable arm; struct: `_` or
  an irrefutable struct-pattern; scalars/strings: `_`), checked
  AFTER the arms type so a bad variant names itself first. The
  scope law corrected en route: nested blocks shadow LEGALLY —
  only same-scope duplicates refuse (the old declare refused all
  shadowing, contra the scopes_and_patterns row); Ck carries a
  scope_floor and blocks push/pop it. scopes_and_patterns and the
  exhaustiveness/binder shapes of the B4.3 rows port (79/79).

- 2026-10-01 (H1.7 slice 3 — the Eq/hash laws, variant ctors, make,
  the ? channel): the == slot law over App types (a disabling
  slot — slice/fn, Result by construction — retires the default
  with boot's wording; weak slots invisible; an instance's args
  are its payload graph, so Option[[]T] refuses as a
  never-comparable payload); ordering on aggregates refuses until
  impl Ord; the .hash() intercept with the never-hashable walks;
  variant constructors in all three shapes (Enum.V(payload) calls,
  E.A fields, bare-by-consumer F1.4) with payload typing, the
  zero-safe payload law, and the generic-instance refusal
  (undetermined gparams demand a consumer); make (zero-safe
  element law + fill unification), weak.from, the ? channel law
  (§12, exact error types), loop labels with unknown-label
  refusals, and annotation validation (unknown types refuse).
  eq_law (minus the impl-retire case, which rides the traits
  slice), the hash half of eq_law, the variant half of
  calls_and_variants, and misc_laws port — 78/78 blocks. The
  check package split along the 2000-line seam: syms.rho (the
  H1.6 base — tables, prelude, ladder, candidates) behind the
  facade, which now carries the expression checker and re-exports
  the base's surface. Field-map corrections found by the battery:
  slice-literal elements ride pats (fvals is struct-literal
  fields), plain-index operands ride idx (lo/hi are the slice
  range), variant ctor payloads ride args/arg_names.

- 2026-10-01 (H1.7 slice 2 — the §17 value laws + calls/methods/
  fields): blocks carry their tail's type (statements discard
  tails, the unit law — unit is unbindable); if-expressions unify
  their arms with diverging arms exempt (both-diverging yields the
  never type); the fn ret law via the conservative definite-exit
  walker (return, both-branch ifs, break-free loops; while never);
  calls resolve exact-match-unique over the module + prelude
  overload sets with per-candidate literal adaptation (fn-value
  and local-fn calls typed from their fn type; variadic rests
  pass through); methods dispatch owner-named candidates with the
  len() builtin intercept; fields type through struct declarations
  (module.const through the field shape rides the H1.6 qualified
  ladder); index/slice/slice-literals; ? unwraps Option/Result;
  struct literals enforce the zero-safe field law. Receiver nodes
  ride lhs (Method/Field/Index/Slice), the operand expr1 (Unary/Q/
  As/Panic) — the field map now pinned by use. expr17,
  calls_and_variants (its variant-ctor half rides the patterns
  slice), methods_fields rows all green (74/74).

- 2026-10-01 (H1.7 slice 1 — scopes + the expression core): the
  check package grows its checking state (cur_mod, the flat LIFO
  scope stack with the no-shadowing law, first-error bailing) and
  the consumer-typed expression typer: int/float literals with the
  fit law (the MIN envelope for negated literals), the i32/f64
  defaults, paths through locals then the H1.6 ladder, unary laws,
  the binary same-type law with literal adaptation (left first
  with want, right adapts to the left's determined type), the
  never-comparable slots for ==, and the numeric `as` matrix. The
  statement floor: let (annotated/inferred), return, expression
  statements, if/while, blocks, assignments (loose — the mut view
  law is H1.8). check.check_src checks an in-memory source over a
  synthesized graph — the battery's entry. Three B4.2 rows ported
  (literal_fit, same_type_law, as_matrix; 71/71 blocks first
  run). Next slices: the §17 value laws, calls and overload
  resolution, methods/fields/index.

- 2026-10-01 (H1.6 DONE — the check package's symbol layer, B4.1):
      per-module tables over the modsys graph (overload sets by
      name, types, consts), the prelude installed from a generated
      check/prelude_text.rho (tools/embed_prelude.py now writes
      boot's C embedding AND the self verbatim-triple embedding
      from the one source), the module-level name ladder (module
      fns → consts → item imports → root consts → prelude),
      qualified resolution through import bindings and facade
      pub-use re-exports, and method candidate sets — owner-named
      fns across the use closure plus the prelude's. The Ty model
      lifted into a new ty package (boot's ty.c layout precedent):
      check imports parse, parse imports ty — no cycle. Six B4.1
      rows ported as white-box blocks over static fixtures
      (tests/self/checkfix; 68/68 blocks first run); portmap check
      marks filled. Scope note recorded in the TODO row: locals/
      scopes and the exact-match-unique call law are the H1.7
      expression checker's.

- 2026-10-01 (fix 25 + the parse package split): splitting
  parse/lib.rho along the 2000-line law's seam (2371 lines after
  H1.4) hit a real checker hole first: item-imported FUNCTIONS and
  CONSTS never resolved unqualified — `use h.f; f()` died "unknown
  function" although module-system §2 binds the item itself "used
  unqualified" (types had their item-import branch; the value path
  did not). ck_resolve_path's single-name ladder now consults the
  module's import bindings: an ND_FN binding carries the home's
  full overload set under the item's OWN name (an `as` rename
  binds locally, the home never sees it), and ND_CONST/STATIC/
  EXTERN bind like local consts. Calls, renamed imports, consts,
  and fn values through item imports all pin in
  tests/modsys/use_forms (an overload set as a VALUE stays refused
  per the exact-match-unique law, import or not). The split then
  landed: parse/pexpr.rho — the package's interior base (AST
  model, token plumbing, type/generics/params grammar, and the
  whole statement/expression/pattern parser, 1761 lines) — behind
  the facade, which keeps the declaration parser and parse_file
  (644 lines) and re-exports the model through `pub use` (the
  first multi-file package in the tree: interior files are
  package-private, so `pub` inside pexpr.rho is package-visible
  only — exactly the facade law). Parity unaffected (astparity
  85/85, tokparity 80/80, white-box 62/62); gate green through
  leg 12.

- 2026-10-01 (H1.5 DONE — the self-hosted module loader): the
  modsys package ports B3.1/B3.2 whole: two-base resolution with
  the user's directory shadowing the entry's, the reserved std/
  segment, packages behind lib.rho facades with interior privacy
  and closed subpackages, all four pub-use forms, ambiguity naming
  both paths, main only in the root, cycle detection by
  load-state, and the transitive use closure. Probing runs over
  std.io.read_file readability (a directory reads as empty since
  fix 24); intermediate segments descend VIRTUALLY with boot's
  probe priority, so the one behavioral divergence is confined to
  trees holding a same-named directory and file at an intermediate
  segment while the directory branch binds nothing (documented in
  the package header). lex.normalize landed with it — UTF-8
  validation byte-exact against boot's law (overlongs, surrogates,
  the U+10FFFF ceiling, truncated tails, offset-naming errors) plus
  the \r\n fold — and now fronts driver.dump_tokens/dump_ast too.
  The ported battery: ten white-box blocks over committed fixture
  trees (tests/self/modfix/, 45 files) — every boot modtest case
  including the repo-std resolution and the local-std refusal;
  62/62 blocks green on the first run. Portmap: mod rows landed,
  the lex crlf row filled. Gate green through leg 12.

- 2026-10-01 (fix 24 — the fd_read host trapped instead of
  erroring): reading a DIRECTORY through std.io crashed with a raw
  `wasm trap: stack underflow` — on macOS open(dir, O_RDONLY)
  succeeds, read() then fails EISDIR, and the in-process host's
  fd_read handler took its error paths with a bare `return 8`
  that never set *result/*has_result: the import pushed no result
  lane, and k.io_read's DROP after the call popped the wrong slot.
  Every fd_read exit now sets the errno result, and nread is
  written even on error (got stays 0) so the documented
  errno-folds-to-n=0 law holds without reading a stale scratch
  cell. read_file(dir) is therefore defined as Ok(empty) — same
  fold wasmtime applies; tests/std/io pins it (read_file(".")
  → len 0). Found while designing the self loader's path probes
  (H1.5).

- 2026-10-01 (fuzz leg — defect 23's truncation sweep, made
  permanent): gate leg 12 (tools/fuzzleg.sh) truncates every corpus
  fixture at a deterministic 12-rung byte ladder (407 truncations
  today) and demands both compilers stay defined: `rho run` on each
  truncation exits 0/1/101 with no raw interp-level wasm trap and
  no signal (161 run clean, 286 refuse, at the current corpus), and
  the self-hosted parser eats every truncation — driver.dump_ast
  returns a string per input (a dump or a parseerror), the harness
  printing one line per file so a death names its culprit. 11s
  wall; docs/development.md records the leg.

- 2026-10-01 (fix 23 — the managed-element slice walkers bounded
  their walk by BYTES, not cells): defect 23 closed, and the filed
  diagnosis corrected: nothing double-counted a header —
  k.buf_alloc(len, cap) takes BYTES and stamps len@+16 with the
  byte length, but emit_slice_elem_walker looped `i < len@+16` with
  stride-4 addressing, so a []struct-ref buffer walked `bytes`
  CELLS — 4x the cells it owns (a []string pair walker of the same
  family: 8x). The walker released cells of whatever sat past the
  payload — benign while the neighbors read as zeros, pool
  pointers, or small ints, and a delayed trap once heap reuse put
  live pointers in the window; the stable repro is Vec[Tk] growth
  (a local struct with a string field, 40 pushes: every element
  prints correctly, then `wasm trap: out of bounds memory access`
  at scope death, 5/5 deterministic). Fix: both walkers precompute
  n = len@+16 >> shift (2 for rc refs, 3 for string pairs) and
  bound the walk by the cell count. RIDER in k.walk.slicebuf (the
  18b leak family): its cursor local collided with param 0 —
  nlocals_alloc was never reset to 1 — so the "walker" compared
  the block base against the byte length and exited immediately:
  every []string variadic rest leaked its per-element +1s. With the
  slot fixed the rests release exactly their cells (a 2000-iteration
  heap-string variadic stress runs clean; 18b's []fn-family leak
  remains filed). tests/std/vec_growth_struct_test.rho pins the
  trap red-first (suites 118 → 119, all three count sites); canary
  re-stamped (the walker bodies changed). selftest 1654; gate green
  (95 validated binaries, wasmtime 36/36, tokparity 80/80,
  astparity 85/85 — the new suite file joined both parity sweeps).

- 2026-10-01 (defect 23 filed — Vec growth of struct-with-string
  elements traps at scope death): a truncation-fuzz sweep over
  corpus fixtures through the SELF parser flushed out an emit-side
  bug that predates tonight's work (verified on the pre-fix-21
  build): `Vec[T]` where T is a LOCAL struct with a string field,
  grown past the initial capacity and then released at scope
  exit, traps with an out-of-bounds memory access (`let mut v =
  Vec[Tk] { buf: [], n: 0 }; v.push(Tk { kind: 0, text: "x" });
  ... 5 pushes ...` — ≤4 elements clean, ≥5 traps; Vec[string]
  and cross-module element structs leak instead of trapping,
  which is why the corpus and the whole self-hosted front-end
  never hit it). The make-fill law retains per cell correctly;
  the corruption rides the growth copy / element-store / family
  walker interplay — the same walker-engine family as 18b.
  Repros recorded here; the fix wants a focused session with the
  emit_str.c element-store paths under lldb. The fuzz harness
  itself (truncations through parse) becomes a gate leg when 23
  closes. DIAGNOSIS (same session, RHO_TRACE_WASM): the trap is
  k.walk.slice.Tk releasing cells of the GROWN buffer — the slice
  header says 8 cells (correct; reads of cells 0..n are correct),
  but the walker over-iterates: the block carries 48 bytes for 32
  bytes of payload — the monomorphized Vec[Tk].push's make call
  double-counts the 16-byte block header (a direct make([]Tk, 8,
  f) at the same shape allocates 32 and dies cleanly), so the
  walker walks (48-0)/4 = 12 cells and releases 4 cells of
  adjacent garbage. The fix sits in the clone's make/emit path
  (the alt_home family again); window = log2(copied) explains the
  trap counts (how many pushes land before the garbage cells
  shift).

- 2026-10-01 (H1.4 DONE — statements, expressions, patterns; the
  parse wave closes): the self-hosted parser now covers the whole
  frozen grammar — the precedence ladder, every postfix and
  primary form, the full statement set with labels and tails, and
  the §7 pattern grammar (literals, binders, wildcards, variant
  tuple/struct/shorthand forms, or-patterns, guards, the dotted
  path law where any dotted pattern path is a variant). B2.3
  stamps ride every construct (end_line mirrors boot's values to
  the digit) and the comment side-table rides ParsedFile for
  H1.21's fmt. The --dump-ast parity leg widened from the five
  declaration fixtures to the full corpus sweep: 84/84 byte-
  identical on the first run, boot vs self. Facade battery 51/51
  (the B2.2 rows ported as byte-exact dump asserts; the stale
  H1.3 wave-refusal block retired with its forms). Fix 22 rode in
  just before (fmt's if-expression statement arms + the binop
  NULL-left crash — both found printing the parser's own source
  shape). Gate green through leg 11.

- 2026-10-01 (H1.3 DONE — the self-hosted parser, declarations;
  fixes 20 + 21 rode in): the parse package lands with the frozen
  AST model and every B2.1 declaration form; bodies parse the
  battery's minimal statement floor and every un-landed form
  refuses by name. check.Ty carries Weak and full fn signatures
  (slice-indirected per fix 19); lex.tok_name is the canonical
  kind table the diagnostics render through. driver.g17 renders
  C's %.17g exactly (the exact-decimal method: N*2^p*5^q with the
  point q digits right, one half-even rounding at 17 digits, the
  %g fixed/scientific window, trailing-zero trims, two-digit
  exponents — every boundary anchor pinned against clang), and
  driver.dump_ast is byte-identical to boot's dump_file; the new
  astparity leg (11) holds 5/5 fixtures identical. Writing real
  parser source flushed out two boot defects, both fixed with red
  tests first: fix 20 — fmt's member-comment replay used
  synthesized consecutive line numbers, so comments between
  struct fields drifted a member per pass (fields and variants
  now stamp their name-token spans; enum variants and trait
  members drain at their real lines) — and fix 21 — a statement
  if/loop/bare-block whose branch block ends in a value
  expression emitted the tail and left it on the stack: the
  module failed wasm-validation while running correctly under the
  in-process interpreter (emit_block_void discards tails in every
  void context; the if_tail_discard suite pins behavior and
  validity, suites 117 → 118, selftest 1643). White-box 44/44;
  gate green through leg 11 (94 validated binaries, tokparity
  79/79, astparity 5/5).

- 2026-10-01 (phase re-order): Phase E (LSP and plugins) moves
  ahead of Phase N (native backends) by directive — the delivery
  order is now boot → std → self-host → rho-pkg → **LSP/plugins**
  → native backends. The mission list, this file's section order,
  and README were re-cut together; docs/ecosystem.md already had
  no native-backend dependency on the LSP path, so it stands. The
  two Phase-H references to "wasm only until Phase N" (H0/H1
  interface notes) are unaffected — they speak to when native
  targets arrive, not to E/N order.

- 2026-09-30 (fix 18 — fn values emit; 18b filed): the filed
  defect is closed on its core surface — a named fn in value
  position emits [trampoline slot, 0] (pre-scan dedup, table
  region after the closures, its own element segment); fn values
  ride lets, args, returns, struct-literal fields, and slice
  cells (fill/read/store, both call shapes — the direct
  fs[i](x, y) and the parenthesized (g)(x, y) — plus the x.f()
  fn-field sugar, a checker fallback retyping the method node as
  a field read + fn-value call). The probes also killed a
  compiler CRASH: any struct with a fn-typed field segfaulted the
  comparison prescan (a fn slot is never-comparable — it leaves
  the eq-step set per the §16 law), and a wrong-code bug (fn
  slice elements loaded one lane of the pair → stack underflow).
  Anchors/generics/variadics-as-values refuse by name (emtest;
  the file-test runner stops before emit). 18b REMAINS: the
  fn-field call sugar on GENERIC structs, a []fn family walker
  (closure boxes in slice cells leak their +1s at block death —
  capture-free values leak nothing), and fn-typed enum payload
  slots. Suites 117/117, selftest 1634, gate green (93 binaries,
  tokparity 78/78 — fn_values joined the parity sweep).


- 2026-09-30 (H1.2 DONE — the self-hosted lexer, five slices):
  slices 2-5 landed tonight after slice 1. The float value law
  is the heart: f64_of_decimal computes the literal as an exact
  bignum rational and rounds ONCE half-even with guard/round/
  sticky (subnormals straight into the 2^-1074 grid — the
  two-step rounding double-rounded the 2.2250738585072011e-308
  boundary tie, caught by the anchor battery). Two boot fit-law
  bugs fixed with it: zero-mantissa literals with nonzero
  exponents were refused ('0e1' — the underflow check counted
  exponent digits, contra spec §2), and >127-char float
  literals were silently truncated past the strtod buffer. The
  stream law closed in slice 4 (Eof termination, embedded NUL,
  lone \r, three stray-diag forms), strings in slice 3 (full
  escape set, \u validation, verbatim triples, Token.triple).
  Slice 5's parity harness (tools/tokparity.sh, gate leg 10)
  byte-compares boot's --dump-tokens against the self render
  over the 77-fixture sweep: 77/77 identical, first full run.
  White-box 30/30; gate green through the new leg. Writing the
  parity renderer flushed out two cross-package law notes: match
  patterns take one-dot variant paths only (import the enum),
  and field reads through another package's structs need the
  struct type imported at the use site.


- 2026-09-30 (F1.5 merged to master; v0.1.0 re-cut at c394e00): the
  f1.5-format-directives branch fast-forwarded onto master; two
  artifacts of its amended history fixed in the same move —
  tests/out.txt carried literal conflict markers (regenerated by a
  real run, 112/112) and the canary pin was the PRE-amend digest
  with the rho-f15 worktree's absolute path baked in (re-stamped
  bare-hash; fresh builds in both worktrees agree byte-for-byte on
  2c546f…, so cross-tree determinism held — the pin, not the
  compiler, was stale). B6.2 marked complete (its two "remaining"
  halves had landed: the comparison walker engine with B7.5, the
  accumulation tails with F1.5); H1.1 marked landed (7a5c5d0).
  Gate green at the cut: 92 validated binaries, wasmtime 36/36.

- 2026-09-30 (H1.1 — the self-hosted skeleton, fix 19): the
  libs/compiler package tree (nine packages behind the facade,
  strictly 0.1.0 rho) with the token/type/diag/comptime/pipeline/
  backend/verb/runner models and 18 green white-box blocks.
  Writing it found (19): a variant payload embedding its own enum
  DIRECTLY (`enum T { Sl(T) }` — not through a slice/weak/struct
  ref) sent the emitter's layout fixpoint into infinite recursion
  (elayout_of re-entered itself before caching; a stack overflow
  inside printf's locale machinery was the visible crash, and it
  took the whole test child down). The checker now enforces the
  recursion law — "embeds itself without indirection (ride a
  slice, a weak view, or a struct reference)" — as a named
  diagnostic (transitive, across enums), and elayout_of carries an
  in-progress guard so no check-order escape can ever segfault the
  emitter; tests/diag/enum_recursion_test.rho pins the refusal.
  Also filed while landing the skeleton: (18) named fn references
  as VALUES do not emit (`let f = idf; f(x)`, fn-typed args, and
  fn-typed struct fields all die "emit: unresolvable name" —
  capture-free fn values should push [fnidx, 0]; load-bearing for
  H1.13/H1.14's pass functions). The test runner gained a
  RHO_TEST_NOFORK env escape (in-process case execution for
  debugger work). Gate grows the libs tree into legs 4/5 (fmt
  fixpoint over every package file; wasm-validate over the facade
  build). selftest 1543, suites 104/104, gate green.

- 2026-09-30 (S1.5 — std.wasm, fixes 15-17): the wasm binary
  package (LEB128, section skeleton, module round-trips pinned
  byte-identical against a committed boot module with -g names;
  exact float bit patterns via normalization arithmetic). Three
  conformance fixes rode in. (15) fmt printed float LITERALS with
  %g — six significant digits — silently changing values through
  a fixpoint-stable rewrite (1.7976931348623157e308 became
  1.79769e+308, 2^52 became 4.5036e+15); literals now print with
  the runtime's exact 17-digit law (%.16e + the kernel's
  notation thresholds, fixed in [-4,21), no '+'/zero-pad, .0 on
  integrals) and fmttest pins a 13-literal battery. (16) struct
  literal field initializers were never type-unified with their
  field's declared type (R { s: 5 } checked clean) — a []u8
  silently took a Vec[u8] field and the emitter laid the value's
  lanes against the field's shape, panicking at runtime; fields
  now enforce the let-annotation unification (generic structs
  without a known instance still infer, per the original design),
  pinned by tests/diag/struct_field_type_test.rho. (17) the '?'
  failure branch re-pushed the inner enum's row slots RAW as the
  fn's return row — wrong whenever the two instances lay payload
  lanes at different widths (Result[u8, string] inside a fn
  returning Result[u64, string]: [i32,i32,i32] returned as
  [i32,i64,i32]; the interpreter read it benignly, wasm-validate
  refused); the propagate now converts slot-by-slot into the fn's
  own row lanes (zero-filling a wider outer row), and §12's
  "exactly the propagated error type" is now CHECKED (the channel
  name alone used to pass), pinned by qmark's widening cases and
  tests/diag/qmark_errtype_test.rho. selftest 1530, suites
  103/103, gate green.

- 2026-09-30 (S1.4 part 2 — fix 14, the enum-borrow lane law): the
  two filed part-2 defects were one root. The emitter counted enum
  rows as owners at every death site — param exits, scope exits,
  discards, the element-store release-old, the per-kind slice
  walkers, struct-field walkers — while every enum READ is a
  borrow (S1.3's fix 11 had corrected only the match scrutinee).
  A Json.Arr through a fn param (the minimal repro: `fn id(v: Json)
  -> Json`) or a Map value slot took an unowned srelease; the
  block died under live readers and the next allocation returned
  garbage (jo2's scrambled cell, jq4's printf-riding trap).
  Pool literals masked the string-payload case (the guard no-ops),
  which is why Json.Str params "worked". The law now uniform:
  enum rows never retain and never release — emit_value_release/
  emit_discard_value skip them, element stores overwrite lanes
  only, make-fill and slice literals no longer per-cell retain
  enum rows, ck_record_slice_elem registers no family walker for
  enum elements (their blocks free directly), and struct layouts
  don't flag walkers for enum fields. emit_enum_row_retain/
  release and enum_has_managed are deleted outright. Ctor-absorbed
  payload +1s leak by design — the documented 0.2 walker-engine
  work. Canary re-stamped (emission change). json_test grows the
  Map-cell and printf-riding regressions; enum_elements grows the
  param-hop battery and drops its "stores release the old row"
  comment (they overwrite now). selftest 1516, suites 100/100,
  gate green, wasmtime corpus 36/36.

- 2026-09-30 (wip-ftoa audited and retired — nothing to merge): the
  last unmerged branch from the retired first pass, `wip-ftoa`
  (kernel float printer), was audited item-by-item against the
  from-zero master; every fix it carried is either independently
  re-landed here under the new law or superseded by it: IEEE `/0.0`
  (incl. compound `/=`) is spec §4 + corpus 012, shift-count masks
  are emtest-pinned (`1 << 33` = 2, i8/i16 widths), the printer
  itself is the bignum R/S one (a 25-value adversarial battery —
  denormal min, the 17th-digit round-ups, the exact half at 2^52,
  max f64 — verified digit-identical to C %.17g), and its %.9g
  f32 law is deliberately superseded by f32-promotes-exactly.
  The audit exposed one genuine gap, now closed: the promote-
  exactly DIGITS were pinned nowhere (corpus 012's `1.5 + 1.5`
  cannot discriminate them from %.9g, and this law is the stated
  reason the old corpus's float tails are "explained") — corpus
  013 pins `0.1 as f32` → `0.10000000149011612` and friends,
  corpus 012 pins compound `/=` IEEE, emtest pins both, gate's
  stale "98/98" fail message fixed. Branch deleted: its tip is an
  ancestor of backup/first-pass (merge-base = 58aabb3), so the
  first pass stays preserved complete. selftest 1516, suites
  100/100.

- 2026-09-30 (S1.4 part 1 — std.json, fixes 12-13): the json
  package (recursive Json enum over []Json and Map; encoder with
  slot-order objects and full string escaping; parser for
  literals/strings/numbers/flat arrays with exact refusals).
  (12) slice byte-math assumed power-of-two element widths
  (shifts hard-coded for 1/4/8) — 12-byte enum rows sliced from
  the wrong offsets; strides now shift only for powers of two and
  multiply otherwise. (13) emit-side name resolution could not see
  a value's type when the emit site never imported it (a
  cross-module payload binder dropped to a 1-lane fallback and
  emitted invalid wasm): ck_lookup_type_emit tries the site, the
  clone home, then the graph. enum_elements' golden moved
  false→true in-commit (it enshrined the S1.2 reversed-lane
  reader). Part 2's two remaining defects are precisely filed in
  the S1.4 entry. Canary re-stamped. selftest 1514, suites 100/100.

- 2026-09-30 (S1.3 — std.utf8, two more conformance fixes): the
  utf8 package (step/cp_count/cp_to_str/chars/valid — decode is
  byte-exact about surrogates, overlongs, the U+10FFFF ceiling,
  lone continuations, truncated tails; encode yields U+FFFD for
  non-scalars). Cross-package generics needed (10) clone TYPE
  resolution through alt_home at both the checker and the emitter
  (ck_inst_list now carries home alongside ctx; a Vec[i32]
  clone's field access previously died "not a struct type" at any
  site that had not imported Vec), and (11) the match scrutinee
  release is now restricted to the kinds that read with a +1
  (buffers, struct refs): enum values are borrows in 0.1.0, and
  the old unconditional release took an unowned struct payload —
  chained .get() over an Option[Step] corrupted the next
  allocation. Canary re-stamped. selftest 1514, suites 99/99,
  gate green.

- 2026-09-30 (S1.2 — std.collections, and the nine bug fixes std
  forced): writing the first generic std packages drove the
  frozen checker and emitter through never-exercised corners; all
  nine are spec-conformance bugs (the law existed, the
  implementation did not), fixed on boot's side per the 0.1.x
  addition law. (1) ND_MAKE's element type never resolved through
  the generic context — bare gparam names stayed TY_APP paths and
  never unified ('T' vs 'T'). (2) ck_subst_ret skipped the
  receiver param, so an arity-zero generic method (Option.get)
  returned the raw T in generic callers. (3) §8 bounds dispatch
  was unimplemented: methods and {} printing on bounded type
  variables now resolve through the bound trait's member (the
  monomorphized clone re-checks against the concrete type). (4)
  generic impls grafted nothing onto their methods: bodies
  emitted RAW with abstract T (the latent horror:
  impl[T: Eq] Eq compared string payloads by raw pointer lanes —
  pooled literals masked it; dynamic same-content strings now
  compare true); impl methods carry the impl's generics and
  dispatch instantiates per concrete type. (5) bound verification
  refused transitive bounds (a tvar argument carrying the same
  bound from the caller). (6) the pairwise concat (s + lit)
  overwrote its lhs park with the result BEFORE releasing the
  lhs — returning a freed block (the y-family double-call traps).
  (7) the enum slice-element READER loaded lanes into reversed
  slots (payload where the tag belongs — matched Some arms read
  the payload as the tag; the ?string case passed only because
  len==Some-index==1). (8) buf_alloc takes BYTES but make/slice
  literals/variadic packs passed element COUNTS — 4x/8x
  under-allocation, the fill loop scribbled past every block (the
  corpus survived on fresh-bump luck). (9) pair-element stores
  (string/slice elements) stored only the ptr lane — the len lane
  stayed at the fill's value forever (corpus/091's golden
  "words=9" was this bug's artifact; the correct tally is 8, and
  the golden moved in-commit). Plus fmt two: a unit-return fn
  type printed "-> ()" which does not re-parse (now arrow-less),
  and a while/loop in block-tail position printed as <expr>.
  Monomorphized clones re-check at the instantiation site but now
  carry alt_home so the generic's home-module helpers still
  resolve. The .len() builtin intercept no longer hijacks
  aggregate receivers' own len methods. canary re-stamped
  (deliberate emission changes); selftest 1514, suites 98/98,
  gate green (83 validated binaries, wasmtime 36/36, io
  cross-runtime agree).

- 2026-09-30 (S1.1 — std.io over the syscall tails): the frozen
  surface took its first std growth. Prelude anchors
  (io_read/io_write/io_open/io_close, str_ptr/slice_ptr/
  str_from_bytes) desugar at the call site and never emit as fns
  (emit reserves them out of every index-bearing pass); the kernel
  grew exactly four tails over the preview1 imports, pinned by the
  kernel-exact-set audit; `use std…` resolves against the repo's
  std/ base from any entry while a user std still refuses
  (mod/std_reserved re-lawed around the resolution, not the old
  blanket refusal). Two C bugs from the interrupted first cut were
  found and fixed: the interp's import-arg buffer was 8 lanes wide
  while path_open carries nine (args[8] out-of-bounds write — the
  silent signal-6), and the handler pinned nargs == 8. The
  wasmtime-40 preview1 path_open linkage was pinned empirically
  (probe modules, wasmtime as its own oracle): nine lanes
  (fd, dirflags, path, len, oflags, rights:i64 ×2, fdflags:i32,
  fd_out:i32) — the fd-out pointer is the LAST lane, rights must
  be a legal bit set (0x26 read / 0x66 write), fdflags 0; the
  8-lane canonical form is REFUSED at instantiation. Cross-runtime
  law: the in-process host maps any dirfd to the host cwd (raw
  paths), strict hosts resolve against the preopen — gate leg 6b
  (tools/io_crossrt.sh) runs one program under `rho run` and
  `wasmtime run --dir .` with piped stdin and demands identical
  stdout + exit + on-disk file; it is also the only read_line
  coverage (the suite runner never redirects stdin — a suite
  read_line would read the terminal). tests/code (a stray B9.2
  artifact nothing reads or writes deliberately) untracked; canary
  re-stamped in-commit (the anchors are a deliberate emission
  change). Merge note: feat/bare-variant-ctors (F1.4 + F1.4-fix +
  B7.4-fix) landed by fast-forward and v0.1.0 re-cut on its tip
  BEFORE this commit. selftest 1514, suites 97/97, gate green.

- 2026-09-30 (B7.4-fix + B7.4-fix2 — the TCO/tail gaps): two
  pre-existing emitter bugs the widened suites exposed, both in
  B7.4's tail machinery. (1) **Function-body tail values**:
  `emit_fn` wrapped every body in the TCO loop and emitted
  `unreachable` past it, assuming value fns never fall through —
  false once blocks gained tail values, so `fn f() -> i32 { 5 }`
  (and every tail ctor) left its value on the void loop's stack →
  invalid wasm (wasmtime rejects; the in-process interpreter traps
  for value tails, and passes unit ones). The body's normal
  completion now returns its tail; a unit body discards it; the
  old `unreachable` is only for a body that always
  returns/diverges. (2) **defer vs TCO**: a live `defer` was run
  before a self tail call (frame reuse), so `defer print(n); return
  f(n-1)` gave `3210` where a plain recursion gives `0123` — TCO
  was not semantics-preserving. A self tail call is now TCO'd only
  when no scope has a pending defer — defer wins, the call runs on
  its own frame, unwind order is kept, and a deep defer-bearing
  tail recursion reaches the spec'd stack-overflow panic. Tests:
  lang/expr (scalar/aggregate/generic/string/unit tails + tail
  self-call), lang/defer (unwind-order parity); suite 96/96, gate
  green (canary unchanged — no seed fn has a tail or a defer).
- 2026-09-30 (F1.5 — format directives): `{:…}` lands on the
  printf family (bases/width/align/zero/precision + `{{`/`}}`
  escapes, all compile-time-checked — spec §5/§16, freeze-audit
  row). One scan law (boot fmtdir.c) shared by checker + emitter;
  kernel +5 tails (sprint_bits, sprint_f64_fix, sb_fill, sb_zfill,
  append_ch — audit updated); printf = builder walk + one fd_write;
  format() rides the same walk; std/wasm to_hex re-forged on
  {:02x}. Two latent kernel defects fixed with pinned probes:
  print_f64's round-up carry used wrong br depths (9-chains
  mis-rounded: 6807/2^26 printed ...5209 not ...521) and sb_cat
  leaked the retired block on every builder growth (tee-then-
  self-compare never released). selftest 1543, suites 111/111; gate green (90 binaries wasm-validate, wasmtime 36/36).
- 2026-09-30 (F1.4-fix — bare-variant edges): the pattern side of
  bare variants had a hole the freeze hardening left: the binder
  law ran **before** pattern resolution, so an or-pattern of bare
  unit variants (`Red | Blue`) was rejected as a name-set
  mismatch. The law now runs after binding — the bare names are
  variants by then (a real `Some(v) | None` still errors,
  correctly). The suite grew to cover the bare-ctor consumer
  positions (direct argument, struct-literal field), generic user
  enums (unit + payload), and the refusals (no consumer, wrong
  arity, payload-carrying variant used bare in a pattern); 95/95.
  Separately **found and filed, not fixed** (pre-existing, §17): a
  function body ending in a bare tail expression emits invalid
  wasm — `fn f() -> i32 { 5 }`, `fn f() -> Result[..] { Result.Ok(1) }`
  and every such tail trap (see **B7.4-fix**).
- 2026-09-30 (F1.4 — bare variant constructors): the freeze was
  re-opened for one surface addition, because the self-hosted
  compiler (written in rho) and std carry a lot of `Option.Some` /
  `Result.Ok` noise. A variant constructor may now be written bare
  and is resolved by its **consumer type** (`type-system.md` §18):
  `return Ok(1)` in a `Result[..]` fn, `let o: ?i32 = None`,
  `take(Some(5))`, `let c: Color = Red` — for any enum, prelude or
  user. Resolution is consumer-directed and runs as a fallback
  after ordinary name/function resolution (an explicit binding or
  function of the same name still wins); with no determining
  consumer the ctor is refused with a pointed diagnostic
  ("cannot infer the enum for bare variant 'Ok' — annotate the
  consumer, or write 'Result.Ok'"). Type arguments infer from the
  payload(s) + the consumer (the B7.5 want-threading); a payload or
  parameter left undetermined is the existing inference error. The
  pattern side (bare unit/payload names, enum-first) landed in the
  freeze hardening; its spec text is now tightened to match
  (`syntax.md` §7). specs §6.2/§7/§18 + the §11 map; tests
  lang/bare_variants (extended) + diag/bare_ctor_infer. selftest
  1511, suites 95/95.
- 2026-09-30 (B7.4 done — closures, variadics, TCO): fn values
  are [fnidx, box] pairs; closure bodies emit as wasm fns with the
  capture box as param 0, dispatched through the funcref table after
  the walker region (slot alignment: dummy, struct walkers, the
  []string rest walker, closure walkers, closure bodies — element
  segments carry the offsets). Capture boxes are k.alloc blocks;
  managed captures (+1 per the counting law) release through
  per-closure walkers; box 0 marks capture-free values (kernel pool
  guard makes their counts no-ops). Reads inside a closure body load
  captures from the box (emit_capture_info redirects the path).
  Calls through fn-typed values park [box, args..., fnidx] and
  call_indirect a deduped signature type. Variadic calls pack the
  extras into a fresh counted []string buffer (elements' +1s move
  in; a shared walker releases them at death); the rest param rides
  its callee as a slice. Self tail calls in return position rebind
  the params and branch to a TCO loop wrapped around every fn body
  (100k-deep recursion at O(1) frames; the fall-through of value
  fns is unreachable per the definite-exit law). 1325 checks green;
  corpus stable at 38/67/5 explained.

- 2026-09-29 (B7.3 part 2 — format()): the prelude `format` anchor
  joins printf/eprintf (declared in the prelude with a literal body;
  regenerated through tools/embed_prelude.py). The kernel gained the
  sprint twins of the text printers (print_i64/u64, fmt_digits,
  print_f64 built twice — sprint mode swaps every fd_write tail for
  a returned (ptr,len) scratch pair; the specials return their
  scratch/pool pairs directly) and k.sb_cat, a string-builder append
  that grows with headroom through k.append and retires the old
  block when it moves. emit_str.c walks the fmt like printf but
  cats each segment into the builder; the value is the block pair.
  1318 checks green (format over every text kind, compose-into-
  concat, the exact float digits through the builder).

- 2026-09-29 (B7.3 part 1 — strings & slices as counted values):
  string/slice values are (data_ptr, len) pairs over counted blocks
  (header at data-24: rc/wrc/walker/size/len/cap); literals stay in
  the pool and the kernel's retain/release guard no-ops below the
  heap base; k.sretain/k.srelease shift data pointers to the header.
  Landed: the kernel buffer family (buf_alloc/buf_fill/strcat2/
  append/slice_copy, all kerneltest-pinned incl. the in-place
  append), the counting law extended to buffers (path reads retain
  between the pair's pushes, struct walkers release buf fields,
  scope cleanup is kind-aware, match scrutinees and printf args
  release their +1s, path assignment retires the old binding — a
  B7.1-era leak), len/index/slice/make (both forms)/literals/content
  == with bounds panics, byte semantics, element stores incl.
  compound assigns, concat with left-spine flattening (one block +
  N fills; all-literal chains fold into the pool; constfold joins
  literal + for const inits), and the amortized append for both
  statement shapes (s += e, s = s + e) writing in place when
  heap-resident, rc==1, and within cap — the loop idiom is
  O(total). ALSO FIXED: a B6.2 allocator bug — class_of indexed the
  u32 size-class table by idx*2 (half-word reads), so every
  allocation took class 1 (24 bytes) and neighboring blocks
  collided; buffers made it visible (struct churn had survived by
  luck). Managed slice/enum elements (make-fill, literals, slicing,
  stores, ==) refuse cleanly until B7.5's walkers. format() and the
  sprint float variants remain for B7.3 part 2. 1313 checks green;
  corpus 37 pass / 68 later-wave / 5 explained (006 no oracle, 025 +
  054 float-text law, 092 old-project SHARED-view slicing law vs
  our spec's fresh owning copy, 094 partial-printf segments — our
  law keeps them).

- 2026-09-29 (integer width/signedness law — corpus-driven fixup
  over B5.1/B6.3): narrow lanes (i8/i16/u8/u16) now wrap at their
  width after every widening op (arith, neg, compound assigns,
  divmod's MIN/-1 mul, `as` into narrow targets — truncating two's
  complement per spec §3); unsigned ints compare, divide and
  shift-right logically (new opcodes i32/i64 .gt_u/.le_u/.ge_u and
  the unsigned → float converts, all pinned); shift counts mask by
  the LEFT operand's width at emission and in the fold; constfold
  compares/div/rem read their operands through the type's
  signedness — the u64-bit-pattern compare folded `(-51) >= 24`
  true (corpus 104, the old mirror's fuzz seed 153); string `+`
  now refuses with a B7.3 diagnostic instead of emitting i32-add
  garbage. Corpus differential: 29 pass / 78 later-wave / 3
  explained (006 lacks an .out oracle; 025 and 054's tails are the
  float-text law divergence — spec pins no digit form, the
  %.17g-with-trim law is B6.3's and emtest-pinned). 1287 checks
  green.

- 2026-09-29 (B7.2 done — the enum layer): 1248 selftest checks
  green; emtest carries the enums_and_match battery + enum programs
  on the wasm-validate/wasmtime external legs. A corpus differential
  smoke (110 programs, exit-code + stdout, old-project oracle) now
  runs clean modulo three follow-ups recorded for the next commits:
  B5.1 constfold folds int compares UNSIGNED (`(-51) >= 24` folded
  true — real bug, corpus 104), string `+` emits i32-add garbage
  instead of refusing until B7.3 (corpus t01), and the B6.3
  narrow-lane law is unenforced — `as` to i8/i16/u8/u16 neither
  wraps nor truncates and narrow arithmetic/shifts run at 32-bit
  width (corpus 040/048/051/t11). Float-text diffs vs the old
  corpus (025) are law divergences, not bugs: spec/ does not pin
  digit forms; the %.17g-with-trim + f32-promotes-exactly law is
  B6.3's and is pinned in emtest.

- 2026-09-29 (from-zero restart): `master` restarted from scratch —
  the first pass (B0 → B7.5d, retired law) is preserved complete
  on `backup/first-pass` (in-repo reference: lessons and test data
  only, no code copied); `master`'s first commit is the
  documentation alone and every wave lands as fresh code written
  against `spec/`. TODO order re-audited for the restart: the wave
  ladder B0.1 → B9.3 is dependency-sound; B8.1's format battery
  scoped to the fixtures present (corpus battery rides B9.1/B9.2).
  Next: **B0.1** — the skeleton, written from zero.

- 2026-09-29 (capture axes closed): the two classification axes
  are now explicit and total — **managed** (retain/release):
  struct refs, string, []T, weak, fn; **handle**
  (store-through/mut params & receivers): struct refs, []T,
  string only. managed ⊋ handle; weak and fn are managed but
  not handles. Closures may capture ANY binding: value locals by
  copy (mut value capture refused), managed locals of all five
  kinds as shared views (drop-walker released — type-system §9's
  presupposition now has a backing law). `let mut` exists for any
  type (rebinding); `mut` parameters/receivers are handles-only.
  Also fixed self-inflicted terminology: fn values were called
  "managed handles" in spec §1.1 + syntax §6.4 — renamed "managed
  values" (a handle is store-through-able; fn is not). Changed:
  spec §1.1 (axes paragraph), syntax §6.4 (capture completeness +
  weak/fn note), type-system §14 (third mut category), B4.3.

- 2026-09-29 (review round five): fn values' ownership DECIDED —
  **fn values are managed handles** (isomorphic to the weak fix):
  a closure's capture environment is a counted block holding the
  captured values; copying the closure value retains it,
  destruction releases, and at the death check its drop walker
  releases every captured managed value; capture-free fn values
  (plain functions) count nothing. spec §1.1 (managed list + the
  fn-values bullet), §1.4 (closure capture joins the retain-site
  list; closure environments join the container walk), §8
  (capturing a handle is an escape — captured objects never
  frame-sit), syntax §6.4 (capture-is-a-retain); B7.4 carries
  counted capture boxes. Every value kind now has a management
  attribution — the §1.1 boundary is total. Decorative: panic
  promoted to its own syntax §6.6 (was a §6.2 bullet; refs in
  §2.1/type-system §17/spec §2 updated), closing the subsection
  numbering. The reviewer's verdict this round: spec self-
  consistent, implementable, decidable — this was the last gap.

- 2026-09-29 (review round four): wrc semantics DECIDED (B′,
  cell-free): a weak view is a managed value — every copy
  retains (`wrc` += 1), every destruction releases, riding the
  §1.4 counting law and ordinary drop walkers; reclamation
  (rc==0 && wrc==0) is real, nothing leaks by observation (the
  A′ monotone-leak variant rejected — it neuters the reclaiming
  allocator). spec §1.1 + type-system §9 rewritten ("copies never
  count" deleted); B6.2/B7.5 re-annotated. §17's loop rule: the
  predicate renamed **never continues** (the old "definitely
  exits" read backwards for break-free loops) and the
  conservative law spelled out — only a break-free loop never
  continues; any break, even conditional (`loop { if c { break; }
  }`), is conservatively treated as continuing; completed
  loop/while have unit value. §10: struct and enum slot law
  UNIFIED (slice/fn/Result slots disable the default in both —
  compile error until home-module impl Eq/Hash, permanent for
  prelude homes; weak slots never participate and never disable);
  the never-list lock clarified to bind the slot types
  themselves; §15's derivation cross-lined. §7 exhaustiveness
  rewritten by scrutinee kind (enum: all variants or `_`; struct:
  `_` or one irrefutable struct-pattern arm; scalars/strings:
  `_`; refutable arms never close) — the "full coverage"
  non-law deleted; B4.3 aligned. B7.1 carries the zero-safe field
  law and B7.3 the make element law (spec §1.3 finally homes in
  the waves). spec §9 growth sentence admits std-driven growth
  (0.1.x). No §6.6 reference exists anywhere — subsection
  numbering is complete, nothing to fix.

- 2026-09-29 (expression-oriented blocks — reverses R1's
  statement-only fix): every block has a value — the optional
  final expression without a semicolon is the block's value, no
  tail = unit. Unit is unnameable and unbindable (a let/param/
  field/argument of unit type is an error), always discardable;
  `->`-less fns and closures return unit (a value-carrying
  closure declares `-> T`). Assignment/let/defer/return/break/
  continue remain statements; divergence is still exactly
  `panic(e)` (+ derived: all-diverging arms, unary-of-diverging,
  break-free loop — now a diverging expression — and
  unreachable-end blocks). The definite-exit law keeps its R2
  rules verbatim with a new criterion: a body is well-typed when
  its tail has the return type or the body diverges. Motivation:
  the statement-only fix had left a latent hole — `if` branches
  are blocks in the grammar, so with valueless blocks an
  if-expression could never carry a value (`{ 1 }` did not
  parse); tail values dissolve that seam and the R1 corner rule
  (block arms are now legal in every position, value = block
  value). Closures gain tail values. ABI/kernel untouched (unit
  rides the void ABI). Changed: syntax §5/§6.2/§6.4/§7/§8,
  type-system §17 (retitled), conformance row T17, waves
  B2.2/B4.2/B7.4/B8.1.

- 2026-09-28 (review R1–R9): spec review round three, all nine
  fixed. R1: no tail expressions — blocks never yield (C-style,
  explicit `return`); the §17 example is now `return match …;`;
  §5 gained the missing `if`/`ret`/`defer` productions and the
  block law. R2: the definite-return law is now stated (§17:
  the definitely-exits rules — return, always-evaluated
  `panic(e)`, both-branch if/else, exhaustive match, break-free
  loop; while never; `?` never — conditional). R3: `return` is a
  statement only; the diverging-expression set is exactly
  `panic(e)` (§6.2 primary). R4: struct slot law pinned — slice/
  fn/Result slots retire the default (compile error until
  impl Eq/Hash), weak slots are invisible to == and hash (two
  objects differing only in weak slots are equal). R5: walker
  mechanism pinned — kernel provides the ENGINE (iterative
  traversal, memo/cycle state **per comparison**, reentrant
  through user eq impls); per-type slot walkers are codegened and
  registered alongside the drop walkers (no runtime type
  descriptors). R6: operator shapes sealed everywhere except the
  prelude's own trait declarations and the matching home-module
  impl — a user trait declaring an `eq`-shaped member is now an
  error at declaration. R7: `s[a:b]` → `s[a..b]`; the sharing-law
  reference now names `type-system.md` §11. R8: B9.3 gate keeps
  the external legs (wasm-validate on every binary + wasmtime on
  the corpus; development.md records both as required dev deps).
  R9: `make` reserved (none may be named `make`); the hot-string
  advice rewritten to what the law actually provides (amortized
  `s = s + piece`; buffers arrive with std.collections); B6.2
  pins the staged prelude (embedded surface = what each wave can
  compile, full set from B7.5); B6.1 pins flat-frame interpreter
  (no host-C recursion per frame); B6.3 adds saturating float→int
  `as`; development.md `-g` annotated B8.3 + tools/ marked
  planned; `panic(e)` name unified across §2/§6.2.

- 2026-09-28 (design fixes): two open design problems closed in the
  spec. (1) `==`/`hash` on cyclic data: the defaults are now
  **total over acyclic instances** (iterative memoized walkers —
  any depth, any sharing, no stack use; sharing never affects
  results, `x == x` is true) and strong reference cycles meet
  named panics `eq cycle`/`hash cycle` (catalog rows; the stack-
  overflow row drops "cyclic =="); weak back-edges are never
  traversed so the blessed cyclic shape compares without an impl;
  "builtins never cycle" corrected — a cycle reaches comparison
  only through user struct references (slices/Result/weak are
  never compared). (2) trait definitions made strong enough to
  write prelude and std in rho: the `panic(e)` divergence
  expression + new type-system §17 (if/match arm unification,
  diverging arms exempt, definite-return satisfied by divergence —
  `Option.get` is ordinary source, the intrinsic anchors deleted),
  trait **default method bodies**, and **generic impls**
  (`impl[T: Eq, Hash] Eq for Vec[T]`, bounds verified per
  instantiation — std needs them: slices are never-comparable, so
  Vec's `==` must be an explicit impl). Trait type parameters stay
  future work (Iterator-class = 0.2). Waves B2.1/B2.2/B4.2/B4.4/
  B6.2/B7.2/B7.5/B9.1 re-annotated.

- 2026-09-28 (version ladder): self-hosting moves out of 0.1.0.
  0.1.0 tags when boot's gate is green (language surface frozen);
  0.1.x is standard-library completion only (additive; boot takes
  bug fixes and std's kernel-mechanism surface, never language
  law); 0.2.0 is self-hosting — the compiler rewritten in strictly
  0.1.0 rho, compiled by boot to one wasm module, with `rho-boot`
  released prebuilt for darwin/aarch64, linux/arm64, linux/amd64
  (macOS is aarch64-only). rho-pkg and LSP shift to 0.2.x; Phase F
  moved ahead of Phase S. spec §10, TODO, README, docs/ecosystem
  synced.

- 2026-09-27 (reset): the language re-constituted on the current
  spec — all references (no `new`/`*T`/deref), `==` is Eq
  everywhere with no built-in identity comparison, addresses
  unobservable, mut a declaration-site view, no `dyn` in 0.1.0,
  reclaiming zero-on-reuse allocator, boot frozen at 0.1.0 with
  later evolution only on the self-hosted compiler. spec/ rewritten
  as the law; TODO reset (see the Reset section for the tree
  disposition); README/docs synced. Next: **B0.1** — audit the
  existing skeleton against the fresh waves and start the rework.

- 2026-09-27 (first pass, B0 → B7.5d — summary; the wave-by-wave
  log lives in git history): under the earlier value/box spec, the
  compiler was built and green — lexer/parser/module loader/
  checker/comptime, wasm writer + in-process interpreter, kernel,
  emitters through generics, dyn, and weak; 52/52 selftests, 39/39
  fixtures, wasm-validate clean, wasmtime + in-process agreement,
  determinism. It implements the retired law (`new`/`*T`/deref/
  dyn) and is superseded by the reset above.

- 2026-09-27 — project started: TODO.md (T0.1), the four spec
  documents (T0.3), README/LICENSE/Makefile (T0.2), and
  docs/development + docs/ecosystem (T0.4).
