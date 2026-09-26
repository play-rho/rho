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
- [ ] **T0.2** README.md, LICENSE (MIT), .gitignore, Makefile
      (build + test targets), initial commit on `master`.
- [ ] **T0.3** The spec — four fresh documents encoding the language
      law: `spec/syntax.md`, `spec/type-system.md`,
      `spec/module-system.md`, `spec/spec.md` (memory, compilation,
      determinism, versions, panic catalog). Plus a conformance map:
      every rule → the suite that will hold it.
- [ ] **T0.4** `docs/development.md` (commands, layout, testing law)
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

- [ ] **B0.1** Skeleton: Makefile (clang, C11, `-Wall -Wextra -Werror`),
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
- [ ] **B4.1** Checker I — symbols: locals → module items → root
      build params → prelude; overloads share a name (exact-match-
      unique resolution); method candidate sets (native methods +
      extension methods from the use closure); same-signature
      collisions name both modules; visibility tiers enforced.
- [ ] **B4.2** Checker II — types: consumer-typed literals (i32/f64
      defaults, fit law incl. float range), const inference + builtin
      annotation pinning, `as`-only conversions (unified truncation),
      operator typing (same-type law, no mixed width), `==`
      comparability law + never-list, `?T` = Option sugar, non-null
      pointers, everything-is-a-value.
- [ ] **B4.3** Checker III — the mut view law (§18: stores through
      handles, mut receivers, marker pairing both directions, `let
      mut p = p;` rebind idiom), closure capture law (mut value-type
      capture refused, mut handle capture legal), `?` channel law
      (Option/Result mixing refused), match exhaustiveness + binder
      laws + or-pattern binder sets + guards never close
      exhaustiveness, pattern form law (braces vs parens vs unit).
- [ ] **B4.4** Checker IV — traits: satisfaction = name + signature
      match (impl blocks and bare methods coexist, any module);
      operator traits Eq/Ord/Hash (Self in trait/impl scopes; `==`
      default slotwise, `impl Eq` replaces; `<` impl-Ord-only with
      the three derivations; Hash FNV-1a byte law); bounds verified
      per instantiation; dyn coercion at expected-type sites;
      generic monomorphization keys.
- [ ] **B5.1** Comptime: const/static folding fixpoint (cross-module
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
- [ ] **B6.2** Kernel runtime (emitted into every program): arena
      allocator (zeroed, page-growing), rc/weak glue (24-byte
      header `{rc, wrc, drop}`, retain/release, drop walkers,
      immortal statics), panic (exit 101, one stderr line), decimal
      + float text printers, string primitives (concat, content eq),
      fd_write/proc_exit tails. Prelude source (rho) embedded in the
      binary and compiled like user code.
- [ ] **B6.3** Emitter I — the scalar core: main/_start, fn calls
      (ABI: scalarized slots; pairs for string/slice; sret for
      large aggregates), literals, arithmetic (wrap, MIN/-1,
      shift-mask, /0 %0 panic checks), comparisons, bool/&&/||,
      locals, if/while/loop, printf/eprintf/format desugaring
      (compile-time `{}` counting, to_str routing). hello-world →
      build → interpreter run green.
- [ ] **B7.1** Emitter II — aggregates: structs (inline value
      layout, field access, copy semantics), `*T` boxing (`new`,
      zeroed law, pointer-field init requirement), methods +
      associated fns, assignment (simple/compound/through-pointer),
      rc insertion per the pure-local counting law (retain on copy
      into longer-lived places, release on destruction, container
      walk at the rc==1 death check), defer LIFO on every exit path.
- [ ] **B7.2** Emitter III — enums: tag dispatch, all three variant
      forms, match lowering (binders, guards, or-patterns,
      exhaustiveness), Option/Result + `?` propagation, enum `==`
      and `as i32` (tag).
- [ ] **B7.3** Emitter IV — slices & strings: `make`, len, indexing
      (bounds panic), slicing (open ends), `[]T` element stores,
      string concat `+`, content `==`, byte indexing, string
      literals in a pooled data segment.
- [ ] **B7.4** Emitter V — closures (capture boxes, fn values via
      table + trampolines), variadic calls (fresh slice
      materialization), labels (unique wasm labels, break/continue
      with label), self tail calls → loops (TCO), if/match as
      expressions.
- [ ] **B7.5** Emitter VI — generics (monomorphize per instantiation;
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
      packages; deterministic, documented iteration order.
- [ ] **S1.3** `std.utf8`: code-point iteration and friends (a
      package, never the kernel).
- [ ] **S1.4** `std.json`: encoder + decoder over std.collections.
- [ ] **S1.5** `std.wasm`: wasm binary encoder/decoder package (the
      self-hosted side's foundation; byte-pinned against boot's own
      serializer).

## Phase H — the self-hosted compiler

- [ ] **H1.1** Compiler package skeleton in rho (`libs/compiler/`),
      compiled **by boot**: lex → parse → check → emit wasm; hello
      world compiles itself; the loop is pinned by a runner script
      (boot → self → hello → run).
- [ ] **H1.2+** Port surface by surface (lexer, parser, checker,
      emitter, fmt), each growth pinned by the **behavioral
      differential**: same corpus program through boot and through
      the self-hosted compiler → identical stdout + exit. Floor
      rises monotonically; no regression ships.
- [ ] **H1.3** Self chain: mirror → child → grandchild, graded
      behaviorally; the mirror formats its own source.

## Phase N — native backends (self-hosted side only; the language never changes)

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
