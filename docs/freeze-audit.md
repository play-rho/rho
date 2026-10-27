# The 0.1.0 freeze audit (F1.3)

Written at the freeze: a section-by-section pass of the law
documents against the implementation. Every rule either **lands**
(names its holding suite/corpus case) or is **listed as 0.2.0
self-host work** — nothing is silently deferred. The gate
(`tools/gate.sh`) holds all of it: 1854 selftest checks, the suite
files all green (the count is discovered from the report's own
N/M line, never hardcoded — production-plan §9 leg 2 edit),
wasm-validate over every emitted binary, a
wasmtime corpus run, the determinism canary, the §11 conformance
map with no empty rows.

Re-opened for one surface addition before the tag is re-cut:
**F1.4 — bare variant constructors in expression position**
(`Ok(1)`, `Some(v)`, `None`, user-enum `Red`, resolved by the
consumer type; `syntax.md` §6.2 / `type-system.md` §18). The §6
bullet below reflects it.

## spec/syntax.md

- §1 source files: **lands** (lexer fixtures; `\r\n` normalization
  pinned in lextest).
- §2 lexical grammar: **lands** — keywords incl. `weak`/`make`/
  `panic` (lextest); int literals dec/hex/bin with `_`
  (lang/literals); float literals incl. exponents (lang/literals,
  corpus/012); the exact escape set `\n \r \t \\ \0 \" \xHH
  \u{…}` (lang/escapes, multiline/escapes; diag/escape_bad);
  verbatim triple-quoted strings (multiline/verbatim,
  corpus/092); labels (lang/labels); comments in the side-table
  (fmt's comment law, fmttest). `\u{1F600}` multi-byte content
  verified.
- §3 types: **lands** (annotation forms across the suites;
  `?T` sugar in lang/option).
- §4 declarations: **lands** — fn (generics, bounds, variadic,
  mut params, methods, associated fns: lang/generics,
  lang/compound, corpus/052/060), struct/enum (all three variant
  forms: lang/match, corpus/021), trait (comma-separated members,
  default bodies: corpus/061, tests/eq), impl (incl. generic impls
  with Eq bounds: corpus/062), const/static mut (lang/const,
  corpus/070), extern (reserved surface; kernel audit), use
  (modsys), test blocks (the verb itself, testruntest).
  *Deferred by the spec itself:* trait type parameters (§4.2 names
  them future work — 0.2.0 on the self-hosted side).
- §5 statements: **lands** — let/assign/all compound forms
  (lang/compound), if/while/loop with labels (lang/labels), match
  (lang/match), return/defer (corpus/050, lang/panic, lang/defer —
  defer LIFO on every scope exit, unwind order kept across a tail
  `return f(…)` whose frame still has a live defer: that call is
  not frame-reused), break/continue with labels (lang/labels),
  blocks with tail values (lang/expr); inner shadowing legal
  (lang/shadow; diag/rebind for the same-scope error).
- §6 expressions: **lands** — the precedence ladder
  (lang/precedence), `as` at its level (lang/as), calls with mut
  markers (lang/mut), struct literals with explicit generics
  (corpus/060; diag/bounds_arity refuses wrong arity), make both
  forms (corpus/040; enum fills land with the freeze hardening),
  closures (corpus/051), `?` (lang/qmark), `weak.from`
  (corpus/032), `panic(e)` divergence (lang/panic),
  block tails (lang/expr), and bare variant constructors resolved
  by the consumer type (`Ok(1)`, `Some(v)`, `None`, user-enum
  `Red(..)`; lang/bare_variants, diag/bare_ctor_infer — the F1.4
  re-opened surface). *Known limitation, not a spec
  violation:* explicit type args on enum ctors in expression
  position (`Result[i32,string].Ok(1)`) — the grammar does not
  promise it; inference covers the surface (parked note for the
  self-host to consider in 0.2.0).
- §7 patterns: **lands** — literals, binders, `_`, variant
  tuple/struct forms, struct patterns, or-patterns, guards
  (lang/match, corpus/021); full-path and bare variant names
  (lang/bare_variants — bare unit names resolve against the
  scrutinee's enum; the freeze hardening); exhaustiveness by
  scrutinee kind (diag/exhaustive — including all-diverging
  matches, fixed at the freeze); pattern form law
  (diag/pattern_form).
  **CORRECTED 2026-10-20 (session 72, the W.0.2.5 registration):
  the claim over-reached on two classes. "Struct patterns" and
  the string half of "literals" PARSE and CHECK (B2.2, H1.8
  slice 1) but REFUSE AT EMIT in both compilers ("struct
  patterns ride a later wave" / "string literal patterns ride
  B7.3" — boot's emit_enum.c, the self lower's twin arms), and
  neither cited fixture (lang/match, corpus/021) carries a
  struct-pattern or string-literal arm, so the cites never
  proved them. The int/float/bool literal, binder, `_`,
  variant, or-pattern and guard classes stand as claimed. The
  two emit completions are registered as the W.0.2.5 rows
  (docs/roadmap/phase-w-0-2-5.md).**
- §8 fmt: **lands** (B8.1; the fixpoint enforced in the verb,
  re-verified over every parseable fixture by the gate; the
  corpus is fmt-clean by law). §8 now points at
  `spec/formatting.md` for the canonical form itself.

## spec/formatting.md

Split out of `syntax.md` §8 after the freeze: the canonical form
is the one contract **two** implementations mirror byte for byte
(`boot/src/fmt.c` and `libs/compiler/fmt/lib.rho`, gate leg 2e),
and it reaches across `syntax.md` §1 (comment replay), §2.2/§2.5
(literal canonicalization), §5/§6/§7 (arm and statement shapes) —
five sections with no address of their own.

- §1 two printers, leg 2e: **lands** (the gate leg is the pin;
  `battery_selfrun.rho` "canonical shapes byte-identical to boot").
- §2 fixpoint + verbatim comment replay: **lands** (the §8 fmt
  audit row above; `boot/src/fmttest.c`; battery rows "fmt's
  fixpoint law over canonical text", "the comment law — leading
  blocks, trailing claims, the tail", "the verb's fixpoint and
  re-parse laws", "a real file through the verb").
- §4 literal canonicalization — integers to decimal, floats to 17
  significant digits, string re-escaping with the invalid-byte
  `\xhh` fallback: **lands** (fmttest rows; battery rows "float
  literals print the exact runtime text", "a NUL byte in a string
  escapes hex (content survives)", "valid UTF-8 rides verbatim,
  invalid bytes escape hex" — the last is defect 85's regression).
- §5 shape choices and §6 parenthesization: **lands** (fmttest
  canonical shapes; battery rows "canonical shapes byte-identical to
  boot", "the if-expression and closure statement shapes").
- §3 layout law (braces always break, no width budget): **lands**
  (W.R14, both printers in one wave; the tree mass re-fmt'd, every
  tracked `.rho` file at the fixpoint; the fmttest fold row became
  `braces_always_break`). Landing it exposed and fixed a latent
  statement-comment fixpoint break that predated R14 (§7 of the
  document records it). The closure carve-out — the one §3.5
  exception, mis-indented at depth and with §3.3 not holding —
  was **closed by R15** (2026-10-06): the inline branch deleted on
  both printers, closure goldens hand-written at two depths and
  watched red before the fix (`formatting.md` §7.1 records the
  lesson: an output-derived golden cannot catch a systematic
  layout error).

## spec/type-system.md

- §1 consumer-typed literals: **lands** (lang/literals;
  diag/float_fit for the refusal).
- §2 const inference/pinning: **lands** (lang/const,
  corpus/071; --set params/).
- §3 `as` unified truncation: **lands** (lang/as — truncating
  two's complement; saturating float→int per spec §4).
- §4 trait satisfaction is the impl block: **lands**
  (corpus/061/062, diag/trait_satisfaction; default-body members
  materialize for omitted impls — fixed at the freeze hardening).
- §5 overload exact-match-unique: **lands** (lang/overload;
  diag/arity).
- §6 method visibility import-scoped: **lands**
  (modsys/method_visibility).
- §7 use one form: **lands** (modsys/use_forms).
- §8 bounds per instantiation: **lands** (lang/generics,
  corpus/062 — generic impls carry their own Eq bounds).
- §9 non-null refs, ?T sugar, weak: **lands** (lang/option,
  diag/null_keyword, corpus/032).
- §10 the == law: **lands** — slotwise defaults (eq/slotwise),
  never-list (struct slots retire defaults; verified in checktest
  + corpus), cycle panics (corpus/084/085), DAG-sharing equality
  and x == x (corpus/033).
- §11 values and references: **lands** (the all-references model
  across every suite).
- §12 `?` channel law: **lands** (lang/qmark; diag/qmark_channel).
- §13 operator typing: **lands** (lang/precedence,
  diag/same_type_law).
- §14 the mut view: **lands** (lang/mut; diag/mut_receiver).
- §15 the operator traits: **lands** (eq/*, corpus/061/062/034 —
  impl dispatch, the four orderings, the structural FNV-1a hash
  with float normalization and the retire law).
- §16 Show: **lands** (print/*, corpus/063 — {} routing over text
  kinds and impl-Show types in printf AND format, fixed at B9.1;
  F1.5 adds the directive grammar — print/directives,
  print/format_directives, diag/fmt_dir_* — over the same routing).
- §17 expression/block values, definite-exit: **lands**
  (lang/expr — nested block/arm values and a function body's own
  tail: scalar/aggregate/generic/string/unit, plus a tail
  self-call; the definite-exit refusal probed at the freeze:
  `fn f() -> i32 { let x = 1; }` refuses; diag/unit_bind).

## spec/module-system.md

- §1–§5 one file one module, two lookup bases, main only in root,
  packages behind facades, privacy: **lands** (modtest, modsys/*;
  diag/static_privacy).
- §6 pub use four forms: **lands** (modtest, modsys/pub_use —
  facade re-exports answer qualified calls and field reads,
  fixed at B9.1).
- §7 std reserved: **lands** (mods loader refuses; modtest).
- §8 methods/impls anywhere: **lands** (corpus/061, modsys).
- §9 root consts: **lands** (params/*; corpus/072).

## spec/spec.md

- §1 memory model: **lands** — rc/weak counting (kerneltest,
  corpus/031/032), zero-fresh objects (B7.1 suites), the
  zero-safe field law (checktest), the reclaiming allocator
  (kerneltest, corpus/031 at 200k objects), weak-count-gated
  reclamation (kerneltest). Implementation note: the object
  header is {rc, wrc, walker-id} at data-12 with the block header
  {rc, wrc, walker, size, len, cap} at data-24 — the walker-id
  channel is the only type channel (§9), no runtime type
  descriptors exist, as specified.
- §2 errors + exit codes: **lands** (1/2/101 across clitest,
  the runner, the panic suites).
- §3 the panic catalog: **lands, complete** — out of bounds
  (corpus/080), `/0` `%0` (corpus/082), out of memory
  (kerneltest), stack overflow at the runtime's own cap with the
  exact `panic: stack overflow` line (corpus/083 — the line was
  made spec-exact at B9.1), eq/hash cycles (corpus/084/085),
  unwrap on empty (corpus/081), slice out of bounds
  (strops/slicing law), `?` on None in a non-channel fn
  (the panic law of lang/qmark).
- §4 operators/numbers: **lands** (lang/arith, corpus/011/012 —
  wrap at width, MIN/-1 defined, shift-mask by left width,
  unsigned logical ops, IEEE float behavior, saturating float→int
  `as`, the float text law of B6.3 over every text kind).
- §5 strings: **lands** (strops/*, corpus/013/041/042 — byte
  semantics, pooled literals, concat with the amortized append,
  fresh owning slices; `eprintf` — added after the 0.1.0 tag, see
  the post-tag section — now carries its own coverage row:
  lang/eprintf pins stderr goldens through `// err:` with stdout
  empty and the exit main's, B3).
- §6 build parameters: **lands** (params/*, corpus/072 — the
  four-type face, range checks, dead-branch pruning, exit 2
  refusals in clitest).
- §7 compilation model: **lands** — wasm32-wasi only, in-process
  run/test, the symbol policy as the name section (sym battery:
  app artifacts minified, lib artifacts keep pub names, -g full),
  the trust-root rebuild + pinned canary (the gate's leg 1/3).
- §8 determinism: **lands** — byte-identical rebuilds (canary),
  behavior-match across runtimes (the wasmtime leg, 36/36),
  placement unobservable (no address values anywhere; weak
  observation and capture are the bounded escapes, held by the
  counting-law suites).
- §9 kernel boundary: **lands** — the prelude carries exactly the
  mechanism surface (Option/Result + accessors as source, the
  operator traits, Show + the format family, panic/assert, the
  walker engine, allocator + rc/weak glue, string primitives);
  the kernel audit test pins the exact set; the `intrinsics.`
  window is prelude-gated.
- §10 version policy: **lands** — this audit freezes 0.1.0.
- §11 conformance map: **lands** — generated from the `// spec:`
  anchors by tools/conformance.py; the gate refuses empty rows.
- §12 the test protocol: **lands** (B8.2; the runner is its own
  battery).

## Listed 0.2.0 work on the self-hosted side (nothing else deferred)

1. Trait type parameters (syntax §4.2 names them future work).
2. Iterator-class abstractions over std.collections (spec §9 note).
3. `dyn` (the keyword stays reserved; the never-list holds).
4. Native backends, rho-pkg, LSP (the TODO's later phases).
5. Worth considering: explicit type args on enum ctors in
  expression position (today inference-only; the grammar never
   promised it).

## Post-tag prelude additions (recorded; each carries coverage)

- `Option.ok_or(e: string)` / `Option.ok_or_else(f: fn() ->
  string)` (W.R9, 0.2.1): the Option→Result bridge — `?` stays
  same-channel (type-system §12 untouched), the crossing is the
  explicit call. Coverage: tests/lang/ok_or_test (both methods,
  through `?` and match, Some and None). NOTE: the plan's §6.5
  wrote these as generic over E, but method-level type parameters
  do not exist in the surface (verified: `fn Option.m[E]` refuses
  with "unknown type 'T'") — the first cut pins E = string (the
  corpus's dominant error type); the generic-E form rides the
  0.2.3 traits wave with method gparams. Prelude growth touches
  every module's bytes: the canaries re-pin in the same commit.

- `eprintf` (printf's stderr twin, F1.5 family): added to boot's
  prelude AFTER the v0.1.0 tag without an audit entry — the gap
  was production-plan B3. The self side already matched (the
  selfcli driver prints through it). Spec law: spec.md §5's
  printf/eprintf/format row (literal format string, counted
  placeholders). Coverage: tests/lang/eprintf_test.rho (stderr
  goldens, empty stdout, main's exit); the audit's §5 row above
  now names it.

- **The 0.2.2 std wave's modules (W.R16 + slices A-G, landed
  2026-10-07)** — all PURELY ADDITIVE std surface (A3), no
  prelude growth (the canaries never moved): std.collections'
  receiver family (Vec.pop/insert/remove_at/first/last/clear,
  Map.reserve), the comparator algorithms (sort STABLE insertion
  — O(n²) moves, documented; binary_search, usize index), the
  pipelines (fold[A,T] zero-alloc; map/filter → Vec — the push
  grow carries no zero-safe requirement), ByteBuf (the §5 byte
  accumulator; read_file rides it); std.utf8's parse_i64/
  parse_u64 (strict [+-]?digits, the i64 MIN the one accepted
  wrap) + to_text[T: Show] + bytes_starts_with/bytes_contains;
  std.encoding (hex + RFC 4648 base64, five refusal categories);
  std.hash (fnv1a64 + the SHA-256 port of boot's sha256.c — the
  no-fresh-audit seed, FIPS-vector-pinned). Coverage:
  tests/std/{collections_api,algorithms,pipelines,bytebuf,parse,
  encoding,hash,generic_show} + tests/params/neg_unsigned +
  tests/diag/{index_bool,generic_slice_bound,vec_nonshow} +
  tests/lang/{index_lanes,index_lanes_trap,index_usize_lit,
  slice_lanes,slice_lanes_trap}. The compiler-side divergences
  the wave exposed and closed: defects 93-98 (see TODO.md's
  session-14 log).

- **The 0.2.2 kernel wave (fs/process/wasi, landed 2026-10-07
  evening)** — all A3-additive std surface over the EXTERN route
  (§6.4): no prelude growth, no kernel tails, canaries never moved.
  std.fs (metadata/exists/kinds/size, mkdir/rename/remove family,
  read_dir with the cookie loop, append_file, seek/tell), std.process
  (args/environ/getenv/exit/stdio consts), std.wasi (fd_stat/
  fd_size/poll_read). The wave's laws: the errno folds use WASI's
  own table so Err texts agree across runtimes; the host-out
  ALIGNMENT law (u64 out-pointers round to 8); the portable append
  idiom (seek END precedes the write — fdflags APPEND is not
  honored uniformly); ONE extern owner per syscall name. The
  interpreted hosts grew shims: boot's interp.c (the fs syscall
  set, wasmtime-layout dirents — tight-packed) and the self
  runner's VFS (directories: kind/deleted on FileEnt, fd-stable
  indices, subtree rename, implicit-top-down ancestors). Coverage:
  tests/std/{fs,fs2,process,process_exit,wasi} + tools/fs_crossrt.sh
  (the gate's 6c leg) + tests/print/fmt_base_nofloat (defect 101).
  Compiler defects the wave exposed and closed: 101 (sprint_bits
  behind the float gate — an invalid module from '{:x}' in a
  float-free program) and 102 (walkers with hardcoded tyidx 2 under
  extern-shifted type tables — invalid modules; KIds.walker_type).
  The 0.2.2 line is COMPLETE per plan §2.2.

## 0.2.3 additive wave (W.0.2.3a — method-level type parameters, 2026-10-07 night)

- The prelude's `Option.ok_or` / `ok_or_else` grew their generic
  `[E]` (the W.R9 promise; the first cut's `E = string` pinning
  retires — string call sites infer identically, `tests/lang/
  ok_or_test` unchanged and green). Coverage:
  `tests/lang/method_gparams_test` (owner+own mix over the enum
  owner and a struct owner, E from the argument, E in the return,
  two instantiations of one method at different E, the `?` channel
  end to end, and the template-body pass-through where E binds the
  outer tvar) + `tests/diag/method_gparam_{shadow,unbound}_test`
  (the no-shadow law and the cannot-infer refusal, both compilers,
  identical texts). Impl methods keep the own-parameters refusal
  (type-system §21 records it). Prelude growth re-pinned BOTH
  canaries in the same commit. Spec: type-system §21 + §12's
  parenthetical resolved; syntax.md's method paragraph.


## 0.2.3 additive wave (W.0.2.3b — tuples, 2026-10-07 night)

- **Tuples `(A, B)`** — the 0.4.0 register's item 1 pulled forward
  (pure A2: no existing program changes meaning, no pin reopens
  beyond the emission canaries). New surface: the tuple TYPE
  (`(A, B)`, `(T,)`; `()` and `(T)` refuse — the unit stays
  unnameable), the tuple LITERAL (same comma law), POSITIONAL
  PROJECTION `t.0` (an integer after the dot — a new postfix
  grammar form; identifier names are unaffected), TUPLE PATTERNS
  in match arms and variant payloads, and the destructuring `let
  (a, b) = t;` with per-binder `mut`. The operator defaults ride
  §15/§16 elementwise — slotwise `==`, the congruent FNV-1a
  `hash`, the builtin `{}` rendering `(e0, e1, …)`, and **no Ord,
  forever** (no impl can target a tuple). A tuple borrows its
  managed elements (the enum-value law; the walker-engine work
  owns the revisit). comptime refuses tuple literals by name.
  Where the code lives: boot's row engine (emit_enum.c's
  payload-lane layer) carries tuples as the tag-less row; the
  checker's admission law extends ty_comparable/ck_hashable/the
  print lane; the SELF side lands in check/tuple.rho + parse/
  tuple.rho (the file-size law — check/lib.rho and ir/lower.rho
  stay unwed). Coverage: tests/lang/tuple_test + tests/diag/
  tuple_{unit_paren,noproj,mixed_lane,nevereq,comptime,letpat}*
  rows; both compilers green under both runners; BOTH canaries
  re-pinned in the landing commit (emission changes). Spec:
  type-system §22, syntax §3/§5/§6.2/§7, formatting §5.1b.

## 0.2.3 additive wave (W.0.2.3b tail — defect 105, 2026-10-08)

- **Tuples in the comparison engines' field/payload seats** — the
  landing wave taught the SPAN path (top-level tuple values) but
  the struct-engine seats never learned the row: a struct FIELD
  of tuple type and a single tuple-typed ENUM PAYLOAD compared
  and hashed as one i32 of the row's leading bytes (defect 105,
  both compilers identically). Closed by flattening, no new slot
  kinds: a tuple's engine steps are its elements' steps at their
  packed lane offsets (boot: cmp_slots_push_ty + the mem fail/
  fold walkers + the demand closure through tuple nesting —
  record_cmp_refs and the prescan's leaf collection; self:
  cmp_tuple_steps under cmp_plan_of/cmp_enum_plan). Same commit
  carries the field-surface tail on self: struct tuple fields
  layout/store/load (lay.rho's elem_lane_row resolves enum
  elements; low_struct_lit/low_field_store/low_field), enum
  tuple payloads in hash_fold_row/enum_row_eq, and FEq for
  float elements in tuple_row_eq. Spec: §22 laws 3/4 gain the
  field/payload sentence (declarative only — the law was always
  elementwise; the engines had drifted). Pin: tests/lang/
  tuple_field_test, both runners byte-identical. Canary check:
  the boot seed program carries no tuple field/payload seats, so
  no digest moves (verified by the gate's determinism leg);
  the self canary re-pins (lower.rho emission changed).

## 0.2.3 additive wave (W.0.2.3c — array types, 2026-10-08)

- **Array types `[T; N]`** — the fixed-arity inline value aggregate,
  the enum-payload row law applied to N identical elements (a
  tuple whose elements share one type). Pure A2: no existing
  program changes meaning. New surface: the TYPE (`[T; N]`; N a
  comptime integer literal, u32, ≥ 1 — a named length refuses by
  name, `[T; 0]` never parses), the LIST literal (the slice
  literal's comma law typed by context — an array-typed want makes
  it an array), the REPEAT literal `[v; N]` (the fill evaluates
  ONCE), and COMPTIME INDEXING `a[k]` (an integer-literal k in
  bounds — OOB is a compile error naming the bound, W.R5 cut-6's
  elision realized as law; a computed k refuses by name pointing
  at `.as_slice()`, the builtin heap-copy view — iteration rides
  as_slice + len until W.0.2.3i's Iterator protocol). The CAP: N ×
  element width ≤ 512 bytes and lanes ≤ 128, refusal names both
  and the heap path (make/slices; the ABI wave owns the
  frame-memory revisit). The operator defaults are §22's applied
  positionwise: slotwise == (never rescued — no impl can target an
  array), the congruent FNV hash (floats FEq/fnv in their own
  kind), the `[e0, e1, …]` `{}` rendering, no Ord ever, and the
  never-list inheritance (an array of slices never compares). A
  copy copies the lanes (the enum-value borrow law). Arrays sit in
  every aggregate seat a tuple sits in: struct fields (the layout
  parks the row; the comparison engine flattens it into per-
  position steps — defect 105's machinery carried forward), enum
  payload rows (slots, lanes, ctor packing, span eq/hash), generic
  arguments (Vec[[i32; 4]]), slice cells, tuple elements. Boot
  rides the row engine (payload_lanes/slots_of_ty/slots>1 stores
  + elem_width N×; the array emitters in emit_enum.c, the span
  walkers in emit_eq.c, the printf walk + as_slice in
  emit_str.c); self mirrors across ty/parse/check (ArrayRep in
  the Node model; the admission laws elementwise) /ir (row_lanes_
  of repeats the element's lanes in their OWN kinds; lay's
  elem_lane_row/payload_slots/payload_lane; lower's array
  lit/rep/ix/ix-store/eq/hash/show/as_slice + the field and ctor
  seats + cmp flatten)/fmt (the semicolon shape §5.1c)/dumps
  (array-rep row). Element stores target LOCAL BINDINGS only (a
  row read through a field would store into the copy — the
  checker refuses by name). Pins: tests/lang/array_test (25
  out-rows) + 7 diag rows (OOB, dynamic index, cap, [T;0], named
  length, comptime, never-list), green under BOTH runners
  byte-identically; astparity 159/159 and typarity 117/117 carry
  the new fixtures; NEITHER canary moved (seed.rho rides no array
  seat and no existing construct's emission changed — the re-pin
  law's deliberate-emission-change condition did not fire).
  Spec: type-system §23, syntax §3/§6.2, formatting §5.1c.

## 0.2.3 additive wave (W.0.2.3d — `Drop`, docs-first 2026-10-08)

- **`Drop` — the death hook** (type-system §24, ten laws). DOCS
  FIRST: the spec section + spec.md §1.1's death-check amendment
  land before any code. The load-bearing settlements beyond plan
  §5.1's three laws: the hook seats IN THE WALKER, before the
  field releases, and runs at the DEATH CHECK — never at a
  non-final owner's scope exit (the count is the trigger, not the
  syntax; overwrite/container/closure deaths all fire it); the
  no-resurrect law is ENFORCED two ways — syntactically (inside
  the body `self` may only be a field-access base or a method
  receiver; every other position refuses by name) and at runtime
  (a negative-rc sentinel while the body runs, so `self.helper()`
  never re-fires the walker and `weak.get()` reads the dying
  block as dead — aliveness widens from `rc == 0` to `rc <= 0`,
  invisible pre-Drop, the ONE kernel byte change, so both canary
  digests re-pin in the landing commit); `drop` cannot be called
  (explicit `x.drop()` refuses — a type writes a second ordinary
  method for explicit close); the death shape is sealed like the
  operator shapes; targets are user structs in the home module
  (enums/builtins/slices refuse by name); panic paths skip the
  hook (the defer law) and a panicking body traps mid-hook.
  CUTS: d1 concrete targets both compilers; d2 generic targets
  (`impl[T]`), registered inside the wave, refusal text points
  at it.

## 0.2.3 additive wave (W.0.2.3d1 — `Drop` lands, 2026-10-08)

- **`Drop`, cut d1 (concrete struct targets), both compilers.**
  The prelude declares `trait Drop { fn drop(mut self), }`; the
  impl laws refuse enums/builtins/slices by name, non-home
  modules, generic targets (d2), non-death shapes, and explicit
  calls (owner-keyed: on a type with a Drop impl the NAME `drop`
  is the death check's). The hook seats in the walker: sentinel
  rc := -2, raw-pointer call (no retain — the death path is the
  authority; the body's own param release lands on the sentinel),
  restore rc := 0, then the default field releases unchanged
  (hook-not-replacement). weak_get's aliveness widens to
  `rc > 0` — the ONE kernel byte change; both canary digests
  re-pinned in this commit. The no-resurrect law enforces
  syntactically: inside a drop body `self` may appear only as a
  field-access base or method receiver. W.R3 frame slots exclude
  Drop structs (the death check needs the block). Riding fixes:
  DEFECT 106 (boot owner-method receiver leak — emit_fn's param
  LOCAL fallback) and self's node_diverges ExprStmt case (a
  trailing `panic(..);` diverges). Pins: drop_test + drop_panic
  + 9 diag rows, green under BOTH runners byte-identically;
  drop_test agrees under wasmtime; the weak-sentinel kernel law
  pins white-box (kerneltest weak_sentinel). Slice/Vec CELL
  deaths pin nowhere — defect 107 (open). Spec: type-system §24,
  spec.md §1.1.

## 0.2.3 additive wave (W.0.2.3d2 — generic `Drop` targets, 2026-10-08)

- **Generic Drop impls** (`impl[T] Drop for Box[T]`, bounds ride
  the impl): the walker's demand is the INSTANCE, not a call —
  boot pre-instantiates the drop-method clone when the struct
  instance is recorded (ck_drop_inst_for at the record site; the
  emitter reserves instances before bodies emit, so the emit-time
  lookup only hits existing clones through the idempotent
  ck_instantiate); self mints at the generic struct literal's
  typing (mint_generic_drop, the mint_generic_show precedent) and
  lay's layout_of_inst resolves the clone in the ginsts registry
  by name+owner+home+targs (node identity is unavailable — Node
  carries slices). Pin: tests/lang/drop_generic_test (two
  instances of one impl, the bounded impl[T: Show] printing its
  field, the nested generic owner with the hook-before-field
  order, the multi-field counter) — green under both runners
  byte-identically and under wasmtime; the generic-target diag
  refusal removed with the refusal. Both canaries unmoved. With
  d1 + d2 + the defect-107 fix (cell deaths observable again),
  W.0.2.3d closes complete.

## 0.2.3 additive wave (W.0.2.3e — `Default` + `derive` + markers, docs-first 2026-10-08)

- DOCS FIRST: type-system §25 + the §15 derive note. Default =
  the self-less associated constructor (zero-param, Self-return,
  sealed shape, home-module aggregate targets, never run
  implicitly). derive Eq, Hash = the explicit default
  (satisfaction materialized, native emission kept — no body to
  call; never-list refuses; Ord never derives; no duplicate
  hand-impl). Markers = member-less traits, empty impl blocks,
  bound-visible, zero emission. The prelude grows the Default
  trait (a DECLARATION — emits nothing, both canaries expected
  unmoved).

## 0.2.3 additive wave (W.0.2.3e — `Default` + `derive` + markers land, 2026-10-08)

- All three §25 surfaces on both compilers. Default rides the
  LATENT SELF-SUBSTITUTION FIX: declared impl methods never
  substituted Self (existing tests all wrote concrete names);
  the pin-the-node stamp now lands in both compilers' impl-body
  passes and sig_matches accepts Self-on-both-sides. derive
  desugars to per-trait derived impl nodes (contextual keyword,
  A1-legal); ck_impl_visible_hand splits the hand-written view
  from satisfaction so the retire law and .hash() routing look
  through derived impls while bounds see them; == needed no
  dispatch change (a derived impl has no method to find).
  DEFECT 108 closed with the wave (self's .hash() never
  dispatched hand-written impls — checker routes them to method
  resolution, lowering consults impl_method_for first; the enum
  assoc-call lane gated on variant_index_of). Generic Default
  impls registered as the open follow-up (assoc-fn bound
  dispatch on tvars). Pins: default_test + derive_test +
  marker_test + 6 diag rows, both runners byte-identical;
  suites 259/259; parity legs green; superdiff 254/0/5; BOTH
  canaries unmoved (the Default trait declaration emits
  nothing).

## 0.2.3 additive wave (W.0.2.3f — `Clone`, docs-first 2026-10-08)

- DOCS FIRST: type-system §26 — the sealed shape (no mut, Self
  ret), aggregate home-module targets, no derive/no default (the
  impl body IS the copy), no operator/walker interaction,
  generic impls ride §4.

## 0.2.3 additive wave (W.0.2.3f — `Clone` lands, 2026-10-08)

- The prelude declares the trait; both compilers carry the
  seal/target/home/member laws; NO dispatch or lowering work was
  needed (the §25 Self-substitution stamp + defect 108's routing
  carry the calls; the copy dies by §24's counting). Pins:
  clone_test (deep copy vs shallow-share contrast, enum target,
  the generic bound, Clone-beside-Drop, the recursive list) + 4
  diag rows, both runners byte-identical; BOTH canaries unmoved
  (the trait DECL emits nothing; no existing fixture rides a
  Clone impl).

## 0.2.3 additive wave (W.0.2.3g — the fixed ABI, 2026-10-08)

- DOCS FIRST (7c56be9): spec §1.1's rho_obj header amendment,
  §1.6 the object ABI, syntax §4.3's FFI whitelist. LANDED
  (g1-g4): every managed object carries the header first-field;
  the walker-records segment sits at table offset 8192 with the
  drop seats; k.alloc stamps the zero-record, k_release
  call_indirects the record's drop seat; WalkStampId(Val, u32)
  makes every header stamp an explicit IR op (a native backend
  translates, never decodes baked constants). This is a
  DELIBERATE EMISSION CHANGE: both canaries re-pinned per the
  re-pin law (same source, new bytes, rebuild-deterministic);
  the language surface is untouched (no program changes meaning
  — abicheck.py pins the records law on emitted binaries, gate
  leg 9b). The rho_* runtime exports + the C gate leg ride
  native 0.3.0.

## 0.2.3 additive wave (W.0.2.3h — threads + capability gating, 2026-10-18/19)

- DOCS FIRST (838f6dd): type-system §27's eight laws + five
  spec amendments. LANDED h1-h8b: `Shared[T]` (the
  atomic-counting cell; weak affinity §27-3), `Atomic[T]`
  (load/store/fetch_add/fetch_sub/cas over both lane widths),
  the spawn anchor (`thread_spawn`/`thread_join` prelude fns,
  the wasi-thread handshake, the futex NOTIFY law — an rmw does
  not wake a sleeping wait64; the entry notifies after the
  or64), the capability profiles (`wasm32-wasi` no atomics /
  `wasm32-wasi-threads` shared+atomics / native atomics — D19's
  named build-time refusals), `have_threads` (the seat is
  SEALED: profile default + `--set` are the only faces —
  type-system §27-5 law 5, pinned by have_threads_shadow), the
  `// concurrent: true` test protocol (final-pin tails, repeat
  count observable), the §27-8 cas allocator lock
  (profile-gated, both roads), and the comptime-prune heal
  (defect 92: the dead arm is never checked nor lowered). All
  additive: the seats refuse by name on the plain profile (D19);
  the plain-profile emission is unchanged (canaries unmoved
  through the wave; the threads profile is a new target).

## 0.2.3 additive wave (W.0.2.3i — `become` + Iterator + for-in, 2026-10-08)

- `become expr;` parses into the return it desugars to (every
  existing walk treats it so); the operand-is-a-call and
  tail-position laws checked; self-recursion rides the TCO
  park/cleanup/rebind/branch WITHOUT the defer guard (§28.1-4:
  the death path runs before the jump); cross-fn shapes refuse
  AT EMISSION by name (the wasm tail-call proposal follow-up;
  the checker accepts so libraries can carry it). The Iterator
  protocol + for-in desugar byte-proves against the handwritten
  loop (leg 2f). Pins: become_test + forin rows + 3 diag rows;
  canaries unmoved (a program without `become`/for-in emits
  identical bytes).

## 0.2.3 additive wave (W.0.2.3j — `intrinsics.v128`, 2026-10-09)

- v128: a builtin register value (bindings/params/results only;
  aggregate seats refuse with named diagnostics; never
  printable/hashable/Eq/FFI; zero-safe, bitwise-copying). The
  table (ids 16..44, append-only): splat/extract/replace,
  lane-wise arith, shape-free bitops, 16-byte load/store through
  a raw ptr. The lane_k defect (v128 wasm locals seated i32 —
  the lenient self interpreter ran green where wasm-validate
  refused) fixed at landing; gate leg 2c validates the
  self-built v128 module. Pins: v128_test + 9 diag rows;
  canaries unmoved (the seed rides no v128 seat).

## 0.3.0 window law (W.0.3.0a — field privacy, 2026-10-24)

- The 0.2.x "never a new refusal" line gains its SECOND window
  exception (after the index tightening): struct fields are
  package-private by default, `pub` on the field is the opt-out
  (`type-system.md` §29; grammar `field := 'pub'? ident ':' type`
  — no new keyword, `pub` already lexes). The four touching lanes
  — read, write, struct-literal naming, struct-pattern binding —
  refuse by name outside the declaring package's directory tree;
  the predicate is the item-privacy law's own `path_in_package`.
  Registered docs-first (session 87); the std adoption (Default
  impls + the std.wasm builder family) and the tree migration
  land in the same arc. Before this law `module-system.md` §5
  recorded the opposite ("fields carry no visibility at all");
  that paragraph is rewritten, the N1.0 slice-11b sizing note
  kept as history.

## 0.3.x window law (W.weak cut 1 — weak views' runtime laws, 2026-10-27)

- The weak surface itself predates the freeze (§1.1 lawed it at
  0.1.0; `weak.from`/`weak.get`/the wrc twins landed with
  W.0.2.3h and N1.1); cut 1 lands the ROW's own acceptance: the
  parent↔child cycle that frees (tests/lang/weak_cycle_test —
  the strong twin strong_cycle_leak_test pins §1.1's closing
  no-GC law), the get-during-drop sentinel at the language level
  (weak_during_drop_test, through §24-5's allowed self.method()
  receiver), the park/copy laws (weak_pin_test) and the
  overwrite release (weak_overwrite_test — a real defect healed:
  a weak-typed field's overwrite never released the view it
  replaced, on BOTH roads). The self road's stale H1.20 layout
  gate (a weak struct field refused to lower) lifts with the
  walker bit; the counting sites already routed the Weak lane.
- spec.md §12 gains the `// probe: heap` protocol row: the
  allocation-count witness (the runner appends the final bump
  state word as one pinnable stdout line; malformed values and
  the expect/concurrent combinations refuse by name). Found on
  the way, NOT fixed here (out of the weak lane, recorded): enum
  payloads of let bindings never release (Option[Some(Inner)]
  leaks the payload on both roads, byte-identically), and the
  two roads' first Vec buffer differs by 48 bytes (a pre-existing
  emitter divergence the probe exposed — the cycle pair pins its
  bumps road-locally, everything else byte-identical).
