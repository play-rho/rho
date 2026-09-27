# rho — the rewrite roadmap

Work started 2026-09-27 06:19 (local). This file is the binding plan for
the fresh rewrite of the rho language toolchain in this repository. The
previous project (`~/Developer/ningh-o/monorepo/rho`) is **reference
only**: its specs may be consulted for the language law, its corpus
programs may be adapted as test data, but **no implementation code is
ever copied** — every line here is written from scratch.

## The mission

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

The delivery order is fixed:

1. **boot** — a complete rho → wasm compiler in C supporting the verbs
   `build` / `check` / `fmt` / `run` / `test`, with exactly one
   backend: **wasm32-wasi**. Nothing else starts before boot is done.
2. **rho-pkg** — the package manager.
3. **standard library** — the basic packages first (io, collections),
   then the rest (utf8, json, wasm).
4. **self-hosting** — the compiler rewritten in rho, graded
   behaviorally against boot.
5. **native backend** — self-hosted side only (std-library components;
   the language never changes).
6. **LSP and editor plugins** — after the freeze.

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

- [x] **B0.1** Skeleton: Makefile (clang, C11, `-Wall -Wextra -Werror`),
      arena allocator, string interning, dynamic arrays, string→ptr
      hash map, diagnostics (source locations, error catalog, exit
      codes: 1 compile error, 2 usage/--set refusal), CLI verb
      dispatch (build/check/fmt/run/test), selftest harness
      (`boot --selftest` runs unit tests; `make test` wires them).
- [x] **B0.2** Value model of the compiler itself: types (Ty), AST
      node kinds, span discipline — decided and documented in
      `boot/include/rho.h` before the parser grows.
- [x] **B1.1** Lexer: complete keyword set, identifiers, integer
      literals (dec/hex/bin, `_` separators), float literals (incl.
      exponent forms), booleans, single-line strings with the exact
      escape set (`\n \r \t \\ \0 \" \xHH \u{…}`), **fully verbatim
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
      struct, enum (unit/tuple/struct variants), trait, impl
      (`impl Trait for Type`, bare-`self` receivers), const (inferred
      + annotated), static mut, extern, use (dotted + brace sugar +
      `as`), pub use (four forms), test blocks. AST dump verb
      (`--dump-ast`) for tests.
- [x] **B2.2** Parser — statements & expressions: let (annotated /
      inferred), assignment + all compound forms, if/while/loop with
      labels, match (patterns: literals, binders, `_`, variants
      tuple/struct-form, or-patterns, guards), return, defer,
      break/continue (+label), the full precedence ladder (11 levels
      + postfix; `as` at level 9), calls with `mut` argument markers,
      method/associated calls, field access, indexing, slicing
      (`a..b`, open ends), `new T { … }` (+explicit generics,
      `*new`), `make([]T, n)`, unary `- ! * ~`, closures
      (`fn (…) …`), `?`, path expressions. Parse-error battery
      tests (each malformed construct → named diagnostic).
- [ ] **B2.3** Comment/end-line stamping for fmt (comment side-table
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
      operator typing (same-type law, no mixed width), `==`
      comparability law + never-list, `?T` = Option sugar, non-null
      pointers, everything-is-a-value.
- [x] **B4.3** Checker III — the mut view law (§18: stores through
      handles, mut receivers, marker pairing both directions, `let
      mut p = p;` rebind idiom), closure capture law (mut value-type
      capture refused, mut handle capture legal), `?` channel law
      (Option/Result mixing refused), match exhaustiveness + binder
      laws + or-pattern binder sets + guards never close
      exhaustiveness, pattern form law (braces vs parens vs unit).
- [ ] **B4.4** Checker IV — traits (bare-self law pinned + impl
      Eq/Ord value-receiver satisfaction landed; remains: bounds
      verified per instantiation — rides the B7.5a inference work,
      dyn coercion, Hash default/impl emission): satisfaction =
      the impl block (spec re-pinned, type-system.md §4 — impls
      checked at declaration, bare methods never satisfy);
      operator traits Eq/Ord/Hash re-anchored per type-system.md
      §15 (struct/enum targets only; home module only; sealed
      operator signature shapes; impl Ord requires impl Eq; impl
      Eq retires the default hash; builtins/*T satisfy bounds
      natively); `<` impl-Ord-only with the three derivations;
      Hash FNV-1a byte law with -0.0 normalization; bounds
      verified per instantiation; dyn coercion at expected-type
      sites; generic monomorphization keys.
- [x] **B5.1** Comptime: const/static folding fixpoint (cross-module
      through use bindings; cycles and non-comptime initializers are
      errors), `--set name=value` with the widened type face (bool,
      all integer widths, f32/f64, string; range-checked; refusal =
      exit 2), dead-branch pruning (only the live branch is checked
      and emitted; `use` in dead branches pruned).
- [x] **B6.1** wasm layer: binary module writer (sections, LEB128,
      deterministic ordering), WAT debug serializer, and the
      in-process interpreter (validate-and-execute; call-depth cap →
      defined `panic: stack overflow`; host wasi: fd_write,
      proc_exit; deterministic). First target: a hand-written tiny
      module round-trips through writer → interpreter.
- [x] **B6.2** Kernel runtime (emitted into every program): arena
      allocator (zeroed, page-growing), rc/weak glue (24-byte
      header `{rc, wrc, drop}`, retain/release, drop walkers,
      immortal statics), panic (exit 101, one stderr line), decimal
      + float text printers, string primitives (concat, content eq),
      fd_write/proc_exit tails. Allocator grows two mechanism tails
      for the format/`to_str` machinery: `$w_copy(dst, src, n)` and
      in-place `$w_grow` (extend at the heap top, else copy) — the
      accumulation engine under `format()`/`to_str` and the string
      append (B7.3; O(total) per call, never per-piece concat).
      `$w_grow` policy (one policy, both kernels): extend in place
      when the block rides the heap top — zero copy, zero garbage;
      the copy path **tapers its increment** as blocks grow (copies
      are cheap memmoves, abandoned buffers are permanent in the
      no-reuse arena, so large sizes trade copies for memory).
      `memory.grow` failure is the defined `panic: out of memory`.
      Prelude source (rho) embedded
      in the binary and compiled like user code.
- [x] **B6.3** Emitter I — the scalar core: main/_start, fn calls
      (ABI: scalarized slots; pairs for string/slice; sret for
      large aggregates), literals, arithmetic (wrap, MIN/-1,
      shift-mask, /0 %0 panic checks), comparisons, bool/&&/||,
      locals, if/while/loop, printf/eprintf/format desugaring
      (compile-time `{}` counting, to_str routing). hello-world →
      build → interpreter run green.
- [x] **B7.1** Emitter II — aggregates: structs (inline value
      layout, field access, copy semantics), `*T` boxing (`new`,
      zeroed law, pointer-field init requirement), methods +
      associated fns, assignment (simple/compound/through-pointer),
      rc insertion per the pure-local counting law (retain on copy
      into longer-lived places, release on destruction, container
      walk at the rc==1 death check), defer LIFO on every exit path.
- [x] **B7.2** Emitter III — enums: tag dispatch, all three variant
      forms, match lowering (binders, guards, or-patterns,
      exhaustiveness), Option/Result + `?` propagation, enum `==`
      and `as i32` (tag).
- [x] **B7.3** Emitter IV — slices & strings: `make`, len, indexing
      (bounds panic), slicing (open ends), `[]T` element stores,
      string concat `+` (over `$w_copy`), content `==`, byte
      indexing, string literals in a pooled data segment. Lands with
      the concat: close the current silent fall-through (string `+`
      walks the numeric i64 lane today — named error until this
      TODO). Left-spine `+` chains flatten at emission (no IR needed
      — a local AST transform): one allocation + N copies,
      intermediates never exist; all-literal chains fold into the
      pool via constfold. **The amortized append** (design carried
      from the reference project's): managed buffer blocks grow a
      capacity slot in the header; cat results allocate half-again
      headroom so they are append-ready; the two single-tail
      statement shapes — `s += e` and `s = s + e` — emit a kernel
      append that writes in place when the block is heap-resident,
      rc==1 (the counting law proves unaliased), and the tail fits
      the slack; the fresh path rides `$w_grow` and owns the old
      ref's release. The loop idiom `s = s + piece` is O(total)
      through plain `+` — floor case: a 30K-append loop stays linear
      and time-capped under both runtimes.
- [x] **B7.4** Emitter V — closures (capture boxes, fn values via
      table + trampolines), variadic calls (fresh slice
      materialization), labels (unique wasm labels, break/continue
      with label), self tail calls → loops (TCO), if/match as
      expressions.
- [ ] **B7.5** Emitter VI (a-d landed: generic FREE fns — call-site
      inference, bounds per instantiation, first-use monomorphization
      over the shared AST, TCO; generic STRUCTS/ENUMS instantiate at
      use with explicit type args, generic fns unify aggregate type
      args pairwise, tuple-payload variant ctors infer bindings or
      take the annotation; generic METHODS (the implicit
      owner-generics form fn Pair.swap(self: *Pair)); dyn objects
      (fat {vtable, obj}, coercion sites, virtual dispatch); weak
      refs (weak[T], weak.from, .get() → ?*T, zero-birth box counts
      make death observable); the `intrinsics.` window gated
      prelude-only and reserved per spec 1.2 — members land with
      their first prelude consumer; remains: new-without-args
      inference, operator-trait emission): generics (monomorphize per instantiation;
      struct/enum/method instantiation with substitution), trait
      bounds (static dispatch per instantiation), dyn objects
      (fat {vtable, obj}, coercion sites, virtual dispatch),
      operator-trait emission, weak refs (weak[T], weak.from, .get()
      → ?*T), the `intrinsics.` window (prelude-only, documented).
- [ ] **B8.1** `rho fmt`: canonical printer (2-space indent, one
      stmt per line, trailing commas, normalized spacing per
      spec/syntax §8), the comment law (comments never dropped or
      edited; headers like `// out:` replay verbatim), fixpoint law
      (fmt ∘ fmt = fmt), round-trip parse identity. Format battery
      over every corpus program + suite fixture.
- [ ] **B8.2** `rho test`: the full protocol — file tests
      (`*_test.rho`, headers `// out:` `// exit:` `// set:`
      `// expect:` `// err:`), test blocks (`test "name" { … }`,
      white-box, emitted only under the verb), per-test isolation
      (fresh program instance), name-sorted collection, filter,
      honest zero-match exit 1, time caps.
- [ ] **B8.3** Determinism + symbols: byte-identical rebuild law
      (compiler output hash pinned in tests), symbol policy (lib
      artifacts keep public names; cli/app minify all but
      `main`/`_start`; diagnostics never reference mangled names;
      `-g` keeps full names), `--emit-wat` debug dump.
- [ ] **B9.1** Corpus: behavioral programs (adapted from the
      reference project's corpus — programs are test data) with
      goldens **regenerated by the new seed** and judged
      stdout+exit. Coverage checklist mirrors the conformance map:
      literals, arithmetic/overflow, control, structs, enums,
      slices, strings, rc/weak, defer, closures, generics, traits,
      dyn, modules/packages, params/--set, panics, floats.
- [ ] **B9.2** Suites in `tests/`: lang, modsys, eq (operator
      traits), params (--set + folding), strops, multiline, diag
      (must-fail with `// expect:` substrings), robust (hostile
      inputs, time-capped). Every spec rule anchored `// spec: <doc>
      §<n>`; the §11 conformance map generates from the anchors.
- [ ] **B9.3** Gate: `tools/gate.sh` — selftest, suites, corpus,
      determinism canary (rebuild → byte-compare), fmt fixpoint,
      all legs time-capped. `make test` = the gate. **boot is done
      when the gate is green and the conformance map has no empty
      rows.**

## Phase P — rho-pkg (after boot; nothing in Phase P starts before B9.3)

- [ ] **P1.1** `rho pkg` verbs: `init` (create rho.toml manifest),
      `add <path|git-url>` (record dep), `install` (materialize),
      `lock` (resolve + write deterministic lockfile), `vendor`
      (in-tree layout under `vendor/`), `build` (compile through the
      existing module system — the verb fetches and pins, `rho
      build` consumes). Packages are directories behind `lib.rho`
      facades; `std` stays reserved; the tree never touches the
      network during a gate run (vendored sources only).
- [ ] **P1.2** rho-pkg acceptance: add/install/lock/vendor round-trip
      on a two-package fixture tree; lockfile determinism (same
      input → byte-identical lock); refusal paths (unknown dep,
      cycle, std collision) are named diagnostics with exit 2.

## Phase S — the standard library (basics first)

- [ ] **S1.1** `std.io`: read_line, file read/write wrappers over the
      raw syscall tails (fd_read/path_open grow with it); kernel
      grows **only** when a mechanism grows (audit test).
- [ ] **S1.2** `std.collections`: Vec[T], Map[K: Eq+Hash] — real
      packages; deterministic, documented iteration order. No
      dedicated builder type: incremental assembly is `Vec[u8]`
      (growing accumulator) plus one O(n) `[]u8 → string`
      conversion; the loop idiom is owned by the amortized `+`
      (B7.3) — the reference project shipped no builder either.
      Vec growth **tapers at large sizes** (same no-reuse-arena
      economics as `$w_grow`, B6.2): the old Vec doubled
      unconditionally, permanently burning linear memory on big
      buffers.
- [ ] **S1.3** `std.utf8`: code-point iteration and friends (a
      package, never the kernel).
- [ ] **S1.4** `std.json`: encoder + decoder over std.collections.
- [ ] **S1.5** `std.wasm`: wasm binary encoder/decoder package (the
      self-hosted side's foundation; byte-pinned against boot's own
      serializer).

## Phase H — the self-hosted compiler (rewrite; boot as the oracle)

Strategy, decided 2026-09-27 (supersedes the earlier port plan).
The self-hosted side is a **complete compiler**: front-end packages
(lex, parse, check, comptime) → **SSA IR with a pass pipeline**
(fold, TCO, …) → **pluggable backends, one subdirectory each**.
wasm32-wasi is the first backend, not the shape of the compiler.
boot keeps its flat C layout — the restructure is self-side only.
boot retires to reference/trust-root when H is done.

- **Port the tests, not the code.** Every case in boot's suites
  (lextest, parsetest, checktest, modtest) gets exactly one rho
  counterpart — white-box `test` blocks and `*_test.rho` fixtures —
  expectations transcribed verbatim (named diagnostics + spans,
  token facts, `--dump-ast` lines). Fresh internal tests are
  regression nets, never oracles. Porting is selective, driven by
  the port map: boot-internal assertions do not transfer; cases the
  corpus already covers are marked and skipped. What transfers is
  the empirical case battery — the language's diagnostic catalog and
  edge-case enumeration — which downstream law (B9.2 diag
  substrings, E1.1 byte-identical diagnostics) already pins to
  boot's answers.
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
  observable behavior, so generalizing TCO is a post-freeze language
  change, not a compiler change.
- **Targets & deliverables.** A target = OS × arch, or wasm. 0.1.0
  ships exactly one backend (spec §7), but ships the whole
  architecture: backend interface, per-target run/test story,
  target-parameterized differential (`--target` from day one).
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

- [ ] **H0.1** Dump verbs: `--dump-tokens`, `--dump-types` (post-
      check) — deterministic text, stable over fixtures + corpus;
      with `--dump-ast` they define the formats self must byte-match.
- [ ] **H0.2** Differential runner `tools/diffself.sh`: for a floor
      manifest, compile+run each program through boot and through
      self; compare stdout + exit (and `// expect:` substrings);
      `--target` parameter from day one (wasm only for now);
      time-capped; exit 1 on divergence; prints the green floor.
- [ ] **H0.3** Port-map tool: counts test functions per boot suite
      file, emits `tests/self/portmap.md` (suite → case → rho
      counterpart); the gate refuses empty rows or count drift.

### H1 — the rewrite, package by package

- [ ] **H1.1** Skeleton & layout: `libs/compiler/{lex,parse,check,
      comptime,ir,backends,driver,fmt,test}` as rho packages; backend
      interface trait + pass-pipeline skeleton declared up front;
      verb dispatch (build/check/fmt/run/test), exit codes 1/2
      exactly as boot; diag catalog with spans, deterministic order;
      value model (Ty, AST kinds) documented; first white-box test
      blocks green under the boot-built binary.
- [ ] **H1.2** `lex` (B1.1/B1.2 behavior scope): ported token-fixture
      + diag batteries; `--dump-tokens` byte-parity vs boot.
- [ ] **H1.3** `parse` — declarations (B2.1 scope), ported battery,
      `--dump-ast` byte-parity.
- [ ] **H1.4** `parse` — statements & expressions (B2.2 scope),
      ported battery, parity; comment/end-line stamping for fmt
      (B2.3 law).
- [ ] **H1.5** Module loader (B3.1/B3.2 scope: two bases, std
      segment, lib.rho facades, privacy, ambiguity naming, prelude,
      four pub-use forms), ported mod suites.
- [ ] **H1.6** `check` I — symbols (B4.1 scope), ported cases.
- [ ] **H1.7** `check` II — types (B4.2 scope), ported cases,
      `--dump-types` parity.
- [ ] **H1.8** `check` III — mut view, captures, `?`, match laws
      (B4.3 scope), ported cases.
- [ ] **H1.9** `check` IV — traits (B4.4 scope), ported cases.
- [ ] **H1.10** `comptime` (B5.1 scope: folding fixpoint, `--set`,
      dead-branch pruning), ported folding + params cases.
- [ ] **H1.11** `backends/wasm` — binary writer + in-process
      interpreter (B6.1 scope); hand-written module round-trips
      writer → interpreter; ported round-trip cases.
- [ ] **H1.12** Kernel runtime (B6.2 scope) emitted into every
      program: arena, rc/weak glue, panic, printers, string
      primitives, `$w_copy`/`$w_grow` tails, syscall tails; same
      embedded prelude source (so `format`/`to_str` accumulation
      parity is inherited, not re-implemented).
- [ ] **H1.13** `ir` core: op set, **SSA via block parameters**
      (structured control flow lowers directly; no phi/dominance
      machinery), virtual registers, deterministic text printer with
      goldens. Lowering from checked AST decides rc insertion, defer
      LIFO, match lowering, closure boxes, monomorphization — here,
      once.
- [ ] **H1.14** `ir/passes`: pipeline framework + constant folding
      (under the pass-envelope law) + TCO as an IR pass (boot's
      scope) + concat-chain flattening as a named pass (envelope-law
      clean: no traps, rc-order unobservable); `--dump-ir` /
      `--dump-ir-after=<pass>` debug verbs with own goldens.
- [ ] **H1.15** wasm backend, lowering half — IR → wasm (B6.3
      behavior scope: main/_start, calls/ABI, literals, arithmetic
      with panic checks, comparisons, control flow, format
      desugaring). **The pipeline closes:** hello world through self
      (compile → own interpreter → run) behaves identically to boot;
      the floor starts and enters the gate.
- [ ] **H1.16** Emitter II — aggregates, rc, defer (B7.1 scope),
      through the IR; construct battery graded through both
      compilers; floor growth.
- [ ] **H1.17** Emitter III — enums & match (B7.2 scope), same laws.
- [ ] **H1.18** Emitter IV — slices & strings (B7.3 scope), same
      laws; format/accumulator battery in the floor, including the
      loop-accumulate idiom `s = s + piece` at scale (O(total),
      time-capped — adapted from the reference corpus's linearity
      case).
- [ ] **H1.19** Emitter V — closures, variadics, labels, TCO,
      if/match as expressions (B7.4 scope), same laws.
- [ ] **H1.20** Emitter VI — generics, dyn, weak, intrinsics (B7.5
      scope), same laws.
- [ ] **H1.21** `fmt` (B8.1 scope): canonical printer, comment law,
      fixpoint, round-trip identity; the mirror formats its own
      source.
- [ ] **H1.22** `test` package (B8.2 scope): file tests + white-box
      blocks, isolation, name-sorted collection, filter, honest
      zero-match exit 1; self re-hosts its own suites under its own
      runner.
- [ ] **H1.23** Determinism + symbols (B8.3 scope): byte-identical
      rebuild canary, symbol policy, `--emit-wat`.

### H2 — exit gates

- [ ] **H2.1** Full floor: the differential runner over every suite —
      lang, modsys, eq, params, strops, multiline, diag, robust —
      plus the corpus; identical stdout + exit everywhere; the
      conformance map covered by both compilers, no empty rows.
- [ ] **H2.2** Self chain: mirror → child → grandchild, graded
      behaviorally; the ring (boot → self → hello → run) pinned and
      time-capped; boot retires to reference/trust root.

## Phase N — native backends (self-hosted side only; the language never changes)

- [ ] **N1.0** Backend internals land per the H1.1 interface: shared
      regalloc + ABI tables + asm infra extracted from the wasm
      backend's shape; darwin/arm64 = arm64 codegen + darwin tails;
      linux/amd64 = amd64 codegen + linux tails; linux/arm64 is then
      the matrix combination, nearly free. The differential runner
      grows a native leg: same corpus → same stdout + exit, binary
      spawned instead of interpreted.
- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg.
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step.

## Phase E — LSP and plugins (after the freeze)

- [ ] **E1.1** Language server wrapping the compiler's check layer:
      diagnostics, hover, go-to-definition, completion, format —
      byte-identical diagnostics with `rho check`; time-capped
      requests; a hung server degrades to no-LSP, never wrong
      answers. Style hints (never-written `mut`) are hints, never
      errors.
- [ ] **E1.2** Editor/site plugins per docs/ecosystem.md (prettier
      plugin embedding the fmt wasm; vite plugin for .rho → wasm),
      each pinned byte-identical to the CLI.

## Phase F — freeze and 0.1.0

- [ ] **F1.1** Full gate green on the wasm self-hosting loop.
- [ ] **F1.2** Tag `v0.1.0` (the one and only version): release zip
      `rho-0.1.0-wasm32-wasi.zip`, binary `rho.wasm`, SHA256SUMS,
      English RELEASE.md.
- [ ] **F1.3** Freeze: the language grows no more; post-freeze work
      is libraries and tooling quality only.

---

## Status log

- B7.5d (green): weak references — weak[T] rides the i32 lane as the
  box pointer; weak.from(p) bumps wrc (handles are uncounted: copies,
  struct fields, captures, and walkers never touch rc); weak.get()
  returns ?*T as (tag, payload) with the payload MASKED to 0 when
  dead — enums compare tag then payload element-wise, so an unmasked
  dead-box None never equals the None literal — and the Some half is
  a peek: the consumer's keep (binding, arg, field store) owns it.
  Death is observable because this wave closes the counting law for
  struct boxes: new T{...} boxes are born rc=0 (zero-fresh) — the
  consumer's keep is the ONLY owner, so every keep/release pair
  balances and rc hits exactly 0 at the last owner's exit (before,
  the creator expression held a hidden +1 and every box was
  immortal, invisible until weak). Root-caused on the way: (1)
  S_ASSIGN to an aggregate (enum) local stored one slot and never
  released the old payload — invalid wasm (the lenient in-process
  interpreter accepted it; wasm-validate caught the type mismatch)
  and `n = Option.None` never dropped the box; now a full
  stage-old/rebind/keep-new/release-old path; (2) TN_APP type
  arguments resolved in the HEAD's home module — Option[*Node] in
  user code could not see Node (?i32 hid it: builtin words resolve
  anywhere); args now resolve in the use-site module's scope; (3) ==
  with a bare variant path on one side (q == Option.None) had no
  determined side to take the instance from — the bare variant is
  now the same-type law's underspecified side. The intrinsics window
  is gated prelude-only and refuses everything (reserved per spec
  1.2 — members land with their first prelude consumer, the
  self-host's float bit-casts). Fixtures 035 (corpus n02/n14 shapes:
  alive/dead transitions, copied weaks, get-none equality, observe,
  weak struct fields walker-skipped, identity ==) + 036-039
  (checktest refusals: weak field auto-deref, non-get methods,
  uninitialized weak fields, the intrinsics gate); corpus n02
  byte-matches its golden and n14 exits 5 under both engines; 39/39
  fixtures + 52/52 selftests + validate + wasmtime agreement +
  determinism. (Retroactive note: B7.5c-1/c-2 — generic methods,
  dyn objects — landed without status-log entries; see their commit
  messages.)

- B7.5b (green): generic structs and enums. Explicit type arguments
  instantiate at use (new Pair[i32, string] { ... }, annotations,
  fn params); generic fns unify AGGREGATE type args pairwise (same
  decl -> args unify positionally) so first[A,B](p: *Pair[A,B])
  works over any instantiation; tuple-payload variant ctors infer
  what the payload binds and leave the rest as type variables (the
  consumer unifies; annotation-driven ctors take the want instance).
  Root-caused on the way: field_type shared ONE counter across two
  APUSH arrays — the second array's growth memcpy'd from NULL with
  size 8 (latent since the field-substitution code was written; the
  generic path activated it first — segfault at any generic field
  access); rewritten with direct arena allocation. var-arg unifier
  semantics split: a still-generic argument no longer blocks
  instantiation (the fn's own unbound variables do, and only inside
  a generic body's check, which takes the type-level template
  match). Fixture 032 (explicit-args structs across lanes, generic
  accessors over instantiations, Either with payload inference +
  annotation + match inside a generic, slotwise eq on generic
  values); 32/32 fixtures + 52/52 selftests + validate + wasmtime
  agreement + determinism.

- B7.5a (green): generic functions, the free-fn half. Calls infer
  type arguments from argument types (literals adapt to a bound
  variable or bind their default; a still-generic argument inside a
  generic body falls back to a type-level match without
  instantiating — nested generics and generic recursion work);
  bounds verify per instantiation through trait satisfaction
  (name + signature over the home/this-module/prelude/use-closure
  candidate set — the same shape as method resolution). Instances:
  a global registry keyed (orig fn, type args — binds copied into
  the arena: the registry briefly dangled stack arrays and deduped
  everything into one instance), synthetic FnSyms with substituted
  signatures, bodies emitted by re-instantiating the SHARED AST
  right before each emission (prep pass folds instance
  reachability; emission re-checks then emits one instance at a
  time). Generic templates never emit: reach/creation/body guards
  (the original template leaked into emission with the last
  instance's sem — sig/body lane mismatches). Printing a type
  variable requires a to_str-bearing bound (checked at the var,
  re-checked concrete per instance). ck_init_intrinsics extracted —
  the emitter-side g_emck/g_any_ck never had the intrinsic name set
  (instantiate-time format/printf/len fell into overload
  resolution). Self tail calls inside instances ride TCO
  (count(v, 1_000_000) in 60ms). Fixture 031 (inference, pick
  branches, per-instance trait dispatch, nested generics, slice
  params, 1M TCO, assert_eq over Show) + a generics checktest
  battery (satisfaction, arity, cannot-infer, the bounds grammar's
  swallow law, printable-var refusals); 31/31 fixtures + 52/52
  selftests + validate + wasmtime agreement + determinism.

- B7.4r complete (green): aggregate captures. Closures capture
  struct/enum VALUES by copy (spec/syntax 6.8): the env box lays
  captures out by byte offset (aggregates take their slot lanes),
  creation stages the local's slot block, retains managed fields,
  and stores each slot; the cap walker loads the slot block and
  releases managed fields (em_release_value_slots); captured
  aggregate reads load the whole block (em_cap_load returns the
  base; em_struct_local routes captured locals to it). Found on the
  way: BOTH fn-value call paths (local callee + expression callee)
  never checked arity — a missing/extra argument through a fn-typed
  value silently read garbage (65526-class wrong answers); both now
  refuse with a named diagnostic. Also: em_temp on an aggregate
  allocated the wrong lane for slot 0 (wasm-validate caught it —
  the lenient interpreter strikes again; the three-leg loop stays
  mandatory). Fixture 030 (struct capture, managed-field capture +
  concat, two closures on one aggregate, enum payload match inside
  a body); 30/30 fixtures + 51/51 selftests + validate + wasmtime
  agreement + determinism.

- B7.3r complete (green): the amortized append. Managed data blocks
  grow a capacity slot ([rc,wrc,walker,len,cap] + data; K_DATA_HDR
  16 -> 20 — dretain/drelease/walkers updated); cat2 results carry
  half-again headroom so they are append-ready; exact-size blocks
  (mkstr, slice copies, make, literals' fresh blocks) carry cap ==
  len. $w_append(s, tail) takes ownership of the s ref: in place
  when heap-resident && rc==1 (the counting law proves unaliased)
  && the tail fits the slack; else a fresh block with half-again
  headroom, and the old ref releases. The two single-tail statement
  shapes — s += e and s = s + e (spine's leftmost leaf is the
  target) — emit it (the compound form was silently broken before:
  packed pairs rode the numeric lane). Expression + chains flatten
  at emission (em_collect_cat_spine + em_cat_flat: one allocation +
  N copies, intermediates never exist; spines > 64 leaves fall back
  to pair-wise cat2); all-literal chains fold in the checker into
  one pooled literal. Root-caused on the way: em_cat_flat's packed
  push used i32.or (ptr half truncated — every non-literal concat
  printed garbage), $w_append's in-place len store hit the cap slot
  (sp-4, not sp-8 — cap stayed stale-small so the loop took the
  fresh path every few appends: quadratic, OOM-killed at 30K), and
  the cap read leaked an address onto the stack (lenient
  interpreter hid it; wasm-validate/wasmtime caught it). The 30K
  loop: 10K appends went 2.17s -> 0.00s, 30K green under both
  runtimes. Fixture 029 (compound/plain shapes, alias fallback —
  the alias keeps the original, multi-tail spine, flat chains,
  literal fold, 30K linearity); 29/29 fixtures + 51/51 selftests +
  validate + wasmtime agreement + determinism.

- B6.2r/B6.3r complete (green): the accumulation engine lands —
  kernel $w_copy (byte copy), $w_grow (the one growth policy:
  heap-top blocks extend in place, the copy path tapers its
  headroom — cur/8 under 4 KiB, cur/32 under 64 KiB, cur/128 above,
  floor 16; result always holds cur+need, callers track capacity
  conservatively), $w_mkstr (buffer -> fresh managed string).
  format() rides them: one pass over the segments — literals copy
  from the pool, values render to packed (the shared
  render_value_packed now under printf AND format: ints via
  itoa, floats via ftoa, bools as pooled literals, strings
  pass-through) then copy behind the tail — then $w_mkstr seals.
  printf was refactored onto the same renderer (byte-stable
  output). The prelude's __f32_text/__f64_text intrinsics now emit
  (ftoa with sig 9/17), so the whole to_str family is live
  (7.to_str(), "ab".to_str(), 2.5.to_str()...). ck_printable
  tightened to the four text kinds until impl-Show routing lands
  (B7.5) — aggregates now refuse cleanly at check (was: check
  passed, emit failed). Fixed: all three new kernel fns were
  missing their function-level END (the in-process interpreter is
  lenient about frame balance — wasmtime/wasm-validate caught it;
  the three-leg loop is the guard). Fixture 028 (five-kind format,
  to_str routes, growth through the copy path AND the exact-fill
  in-place path, content eq of results, 1000-format loop);
  28/28 fixtures + 51/51 selftests + validate + wasmtime agreement
  + determinism.

- B5.1 complete (green): --set name=value is wired end to end — the
  driver parses both "--set k=v" and "--set=k=v" forms, the fold pass
  applies overrides to root consts after their fold (dependents
  re-fold in a second fixpoint pass with the overridden roots
  pinned), and refusals (unknown name, malformed value, out of
  range, no text form) are first-class exit-2 diagnostics. The face:
  bool (true/false), all integer widths (dec/hex/bin, _ separators,
  signed/unsigned range), f32/f64 (finite, f32 range), string
  (verbatim). Dead-branch pruning: an if whose condition folds to a
  comptime-known bool checks and emits ONLY the live arm (the dead
  arm is parsed but never checked — it may name unknown names); the
  fold flag rides the AST (if_.fold) so reachability, TCO scanning
  and emission all prune identically; locals shadow consts in the
  folder (an ES_LOCAL ref is never comptime). run-tests.sh honors
  // set: headers. Fixtures 026/027 + a checktest battery (flip
  proof, dependent re-fold, three refusal classes); 27/27 fixtures +
  51/51 selftests + validate + wasmtime agreement + determinism.

- 2026-09-27 (audit + operator-trait fixes, green): TODO checkboxes
  reconciled with reality (T0.x, B0.1, B4.1-B4.3, B6.1, B7.1/B7.2
  were long done; partial waves now carry remains-notes). Two
  root-caused bugs fixed: (1) builtin Ty names were raw string
  literals, not interned Syms — any name traveling through
  t->name (impl targets, builtin method owners) failed pointer
  identity against parser-interned names (`impl T for i32` was
  "unknown type"; method buckets missed); (2) bare `self` on
  struct targets typed as *T (the reference's law) left impl
  Eq uncallable on values — `==` through a signature-mismatched
  eq returned garbage (false for equal values). Law pinned per
  our spec/syntax §4.1: bare self = the header type exactly as
  written (value for struct/enum/builtin targets, handle for
  `impl ... for *T`); mut self needs a handle; trait sigs anchor
  on value receivers. Eq/Ord resolution now requires the
  satisfying signature (eq/lt(self: T, other: T) -> bool) —
  non-satisfying methods fall to the default (Eq) or a named
  diagnostic (Ord). Emitter derives >,<=,>= from lt per §15
  (was: all four called lt(l,r) raw). impls may target builtins
  and pointer types (pointer methods register under the pointee
  bucket; exact receiver matching disambiguates). Fixture 025 +
  7 new checker cases; 25/25 fixtures + 50/50 selftests +
  validate + wasmtime/interpreter agreement + determinism.

- B7.4e substrate (green): the wasm writer grows the fn-value
  machinery — funcref table + element sections, call_indirect
  emission, and a persistent interned type table (wmod_intern_type)
  shared by serializer and emitter so indirect-call type indices are
  knowable at emission; the interpreter decodes table/elem and runs
  call_indirect (hand-written module round-trips identically under
  both engines). The closure emitter design is settled (below);
  implementation is the next session's first cut.

- B7.4 partial (a–d, all green): loop labels (LoopInfo stack; named
  break/continue unwind block frames to the target and branch by
  relative label; fixed the interpreter's br-to-loop leaving inner
  control frames stacked); expressions — `*new T{...}` inline value
  construction, `*p` dereference, X_BLOCK expression blocks,
  aggregate if-expression arms (staged slot blocks); variadics
  (rest args materialize into a fresh slice at the call site, callee
  maps the rest param to its []T lane; FnSym.variadic was never set
  so every variadic call failed arity); TCO (direct self tail calls
  in return position become a restart loop; scope pinned to boot's
  law — arith-after-call stays a call). Remaining B7.4: closures
  (fn values, table + call_indirect in writer AND interpreter,
  capture boxes).

- B7.3 complete (core + riders): slices & strings on data blocks
  ([rc,wrc,walker,len]+data behind packed (ptr<<32|len) pairs;
  slicing copies per the everything-is-a-value law); the == law
  actually wired (strings by content, aggregates slotwise, impl
  Eq/Ord calls — B7.2 left it dead code); enum payload rc by tag
  dispatch; drop walkers per container; scope-exit exactness (block
  frames with defers + owned bindings; returns/? unwind; break/
  continue unwind and use writer-tracked relative labels — fixed
  break-inside-if acting as continue; args retain, params release at
  every callee exit; aggregate params slot-mapped; defer statements
  actually emitted); compound shifts with width-1 count masks (fixed
  the B6 expression path too); the kernel float printer ($w_ftoa,
  %.17g/%.9g semantics via exact integer arithmetic — top-down long
  division for the integer path, mul10/shift/mask walk for the
  fraction, half-even with sticky) with printf floats (f32 promotes,
  sig=9), IEEE float / (never zero-panics), and the field-compound
  address temp typed i32 (f64 fields broke validation since B7.1).
  Honest declared gaps left: `format` intrinsic (B8 to_str routing),
  B7.4 waves. 19 fixtures + 50 selftests green; wasm-validate clean;
  wasmtime/interpreter byte-identical everywhere; rebuilds
  deterministic.

- 2026-09-27 — growth policy pinned: `$w_grow` extends in place at
  the heap top, its copy path tapers the increment at large sizes,
  and `memory.grow` failure is the defined `panic: out of memory`
  (one policy, both kernels — OOM observability makes the constants
  behavior-relevant). Vec growth tapers too (S1.2): the reference
  Vec doubled unconditionally, which permanently burns arena memory
  on big buffers.
- 2026-09-27 — StrBuf dropped (S1.2): with the amortized `+` owning
  the loop idiom and `Vec[u8]` + one O(n) `[]u8 → string` conversion
  covering incremental assembly, a dedicated builder type has no
  remaining job — the reference project shipped none either, and its
  self-hosted emitter accumulated through plain buffers. The
  string-building law now reads format()/Vec[u8], plain `+` only for
  the single-tail idiom.
- 2026-09-27 — the reference project's amortized concat adopted
  (design consulted, per the reference-only law): capacity slot in
  managed-buffer headers, half-again headroom on cat results, kernel
  append emitted for the single-tail shapes `s += e` / `s = s + e`
  (in place when heap + rc==1 + fits; fresh path rides `$w_grow`).
  The loop-accumulate idiom is O(total) through plain `+` — linear
  building never needed a builder; StrBuf stays as convenience.
  Corrects the earlier note that loop accumulation is unreachable
  for `+`.
- 2026-09-27 — `+` chain cost pinned: B7.3 flattens left-spine
  concat chains at emission (one allocation + N copies, intermediates
  never exist; literal leaves fold via constfold); H1.14 carries the
  same rewrite as a named IR pass. Cross-statement accumulation stays
  StrBuf's territory by design.
- 2026-09-27 — builder path pinned across the stack: B6.2 grows the
  `$w_copy`/`$w_grow` mechanism tails (the accumulation engine under
  format()/to_str), B7.3 builds concat on them and closes the
  current silent string-`+` fall-through, S1.2 gains the public
  StrBuf; Phase H gains the string-building law (self-side output
  assembled through the buffer path, never naive `+` chains) and an
  O(n) builder battery in the floor.
- B7.2 enums: value enums = [tag:i32, payload:i64] slots; params and
  returns slot-expanded (multi-value ABI in writer AND interpreter);
  variant ctors, match (typed outer block, result-carrying br,
  matched-flag arms, guards), unit-variant values, enum == and
  as-tag, ? propagation (absent rides tag 0). Fixed: interpreter
  IF-false frame leak, dangling stack param arrays in fn decls,
  aggregate let inits, X_IDENT aggregate slot pushes. 8/8 emit
  fixtures + 50/50 selftests green; wasm-validate clean.

- 2026-09-27 — Phase H strategy rewritten: the self-hosted compiler
  is a full rewrite in idiomatic rho — SSA IR (block parameters),
  pass pipeline (fold; TCO pinned to boot's scope by the
  pass-envelope law), pluggable backends (wasm first; native as the
  OS × arch matrix, N1.0). boot's suites port selectively as case
  batteries; the corpus floor starts at pipeline close; parity is
  byte-exact to the checked AST, behavior-only below.
- B6.1/B6.2/B6.3 (scalar half): wasm writer + in-process interpreter
  + kernel ($w_write/$w_exit/$w_panic/$w_itoa/$w_alloc) + scalar
  emitter (literals, ops with wrap/mask/zero-panics, staging ABI,
  control flow, printf/eprintf/panic/exit/len, reachability-gated
  emission). hello + arithmetic + loops + panic + exit-codes run
  IDENTICALLY under the in-process interpreter and wasmtime;
  tests/emit suite (5 programs) wired into make test.
- B7.1 structs: heap blocks ({rc,wrc,drop} headers, 12B), new with
  managed-field retains, field loads/stores through *T (plain +
  compound + overwrite retain-new/release-old), method receivers,
  scope-exit releases, $w_retain/$w_release/$w_drop_dispatch kernel
  (statics below HEAP_BASE never count; zero-fresh bump never reuses
  so release-at-zero only walks). wasm-validate clean; wasmtime and
  the in-process interpreter agree byte-for-byte (006_structs).

- 2026-09-27 06:19 — work started. TODO.md written (T0.1).
- B0.1/B0.2 skeleton + value model; B1 lexer (10 suites); B2 parser
  + AST dump (11 suites); 27/27 selftests green; corpus programs
  parse. Next: B2.3 comment stamping hardening (rides with fmt),
  B3 module loader.
- B3 loader landed: two-base resolution with user-shadowing, reserved
  std segment (<exe>/../std), lib.rho facades with per-dir package
  identity, package privacy (interior files refuse outsiders,
  subpackages closed one level), module-vs-item final segments,
  ambiguity errors, embedded prelude (boot/prelude/prelude.rho via
  tools/embed_prelude.py) loaded as a virtual module. 9 mod suites.
