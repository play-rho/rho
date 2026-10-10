# Phase 0 — fresh start

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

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

# Phase B — boot: the complete rho → wasm compiler (C11)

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

> **The closing wave entries moved.** The eight dated entries that
> closed this phase's last wave (2026-09-30: B7.5, B7.6, the F close,
> B9.3 → B9.1, B8.3, B8.2, B8.1) were session log rather than plan
> rows; they now live in
> [`docs/status-log/2026-09-27--09-30.md`](../status-log/2026-09-27--09-30.md)
> (row **D1**, 2026-10-11).
