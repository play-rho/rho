# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **unsigned ordering is a builtin** — the `u`-prefix family of the unsigned
  views completes: `ult`/`ule`/`ugt`/`uge` on `i32` and `i64` answer bool
  through the wasm unsigned-comparison instructions (one instruction each,
  `lt_u`/`le_u`/`gt_u`/`ge_u`), and `ucmp` is the three-way -1/0/1 form under
  the `Cmp` trait's sign convention (the branchless `ugt - ult`, three
  instructions, no branches, no traps). Both operands read as bit patterns —
  `(0 - 1).ugt(0)` is true where the signed `<` says -1 < 0, and
  `(i64 MIN).ucmp(i64 MAX)` is 1 — so sort keys, CRC words, hash words and
  length fields order through these instead of std/bits' XOR-bias emulation,
  which dies with the builtins it anticipated (`cmpU32`/`cmpU64` are gone;
  std/bits 1.2.0 keeps the unsigned decimal spellings
  `u32Decimal`/`u64Decimal` for printing bit patterns). Same placement law as
  every int method: the receiver's width types the argument, so a cross-width
  (the mixed signed/unsigned case), bool, float or string operand is the
  pointed E0200 unify refusal and wrong arity the E0206 — no implicit
  widening, no mixed-sign comparison. Constant folding covers the four
  comparisons at both widths (the fold is bit-exact against the instruction).
- **the ergonomics survey's top S/M fixes** — `Option[T]::unwrap()` lands as
  the trapping builtin (Some answers the payload, None ends the run with a
  new kind-8 trap record naming the operation: the fixed pool message
  "unwrap on None", the call site as the reported position, no value
  interpolation; method form only, Result keeps its unwrapOr vocabulary);
  `?` now rides `Option[T]` in an Option-returning function — Some(v)
  unwraps to v, None returns None, no From involvement, and the
  Option-in-Result-function (and reverse) stays refused with the message
  naming both kinds; a forgotten std or dependency import finally says so —
  `text::split(...)` without the import reads `unknown name 'text' —
  std/text exists but is not imported; add 'import "std/text";'` (the fix
  as the primary message; a typo keeps the plain unknown wording, and the
  LSP/playground import quickfixes accept both voices) and the string `<`
  refusal now names the way out (`use 'text::compare(a, b)' (import
  "std/text") for string ordering`); and
  `sort::byCmp(items, cmp)` sorts by the Cmp sign convention (negative = a
  first, the `impl Cmp`/Rust `sort_by` law), so the "b minus a" reflex
  writes the descending order it means — std/sort 1.5.0, stability pinned
  through the sign form.
- **a `Result` main's `Err` renders the payload's value, not just the
  variant** — the failure line's payload now renders exactly the way `print`
  renders the same value: a printable scalar or a `string` as before (raw
  text, `error: disk full at …`), and an enum error type in the Show source
  shape the printing section defines — `NotFound` bare, `NotFound(3)`,
  `NotFound("gone")` under the quoted-nested law, `Bad(3, "x")` for
  multi-payload variants, struct payloads riding the default printer
  recursively (`Wrap(P { x: 1 })`) — through the error type's own
  `impl Show` when the program writes one, else through the compiler-provided
  default the epilogue materializes for exactly this need (a module whose
  error enum is never printed still grows by only that printer); an enum no
  printer can serve keeps the matched variant's name, the honest fallback.
  The survey's "the error message lied by omission" wall (W-11): a newcomer
  whose program failed at runtime no longer re-runs with a hand-written
  `match` to learn why. Exit codes, the one-line stderr shape, the `?` site
  position and the kind-7 record contract are unchanged; the playground and
  every other host relay the module's own line, so the one renderer carries
  all surfaces. The epilogue's printer is exempt from inlining (`noInline`
  on the IR function): its splice into main's trap path is the one shape the
  RC balance verifier cannot prove, and the plain call it keeps is trivially
  balanced.
- **the LCG fill rewrite's group clones now privately own their temps, and
  a silent miscompile dies** — a review found lcgunroll's clone
  construction re-running the recurrence's step chain per element and
  reusing temp names four times over (the coalesce pass's write-once law
  refused everything, blocking the queued fill-loop coalescing since its
  landing); segments now slice from the step boundary with per-clone
  privatized temps (fresh locals inheriting the original's wasm type,
  three rename laws, outside-read refusal) — luma's and fir's fill loops
  emit 60% fewer instructions per group. The same discovery caught a
  silent miscompile on master: a user-local write spelled between the
  grouped store and the loop's counter update (`buf.set(...); y += 1;
  i += 1`) was dropped from the grouped loop — rho printed a wrong
  checksum with a green RC verifier; the rewrite now refuses that shape
  instead, with the exact model pinned.
  checksum with a green RC verifier; the rewrite now refuses that shape
  instead, with the exact model pinned.
- **slice loops stop paying the view's bounds check, and the counting
  law's past-the-bound renames die** — the range analysis now admits a
  slice view's len word as a loop bound (a view is a value struct: three
  function-local words no alias can reach, so nothing but a rebinding of
  the binding can change them) and DELETES the inline check group each
  `s[i]` lowers to for bare-counter, pre-step sites — `for v in s`
  included, a view parameter rooting the law like a local, and a foreign
  call taking the view refusing nothing (value semantics; the heap law's
  alias rule has no slice counterpart). The check is inline IR, not a
  runtime call, so the lever is a deletion, gated twice: an
  external-reader law (constprop's block-local GVN legitimately folds the
  groups' identical negative-index compares across sites on one view, and
  a deleted producer may not orphan a shared reader — the shared-compare
  spelling is matched and its loaded side proven to be the counter's own
  test) and the counter's pre-step law. That pre-step law is the landing's
  other half: the counting proof used to rename by index identity alone,
  so the gap-spelled `let n = a.len(); while i < n { a.get(i); i += 1;
  a.get(i) }` read `a[n]` unchecked where the language contract — and the
  interval path's own twin — traps, and a `+1` step hidden inside a nested
  `while` let the counter pass the bound under live sites; both shapes now
  keep their checks and trap, pinned by trap twins on both laws. The four
  lab kernels are byte-identical (their sites were always pre-step); a
  row-window kernel over byte slices (1080x1920, in-place scale plus sum
  per row through `s[i]`, plus a `for v in row` pass) measures 0.68x of
  its before-wall, interleaved same-process (provisional, contended box,
  quiet re-take owed), module 4648 -> 4537 bytes, checksums bit-identical,
  leak counter 0; claimcheck 556/0 (+5 probes), compiler suite 3620/0
  (+15 tests).
- **std's stateful wrappers grow mut-self methods; the free spellings
  retire** — the ergosurvey's item 8 (W-9, with rows 18/23's in-place
  wishes): `mut self` landed 2026-12-17 and nothing in std used it, so the
  reassignment dance (`h = pqueue::push(h, j)`) stayed the only spelling.
  `impl Heap[T]` and `impl Deque[T]` now carry the stateful surface —
  `h.push(j)`, `h.pop() -> Option[T]`,
  `d.pushFront/pushBack/popFront/popBack` — under the mut-place law
  (`let mut` at the root), with the readers (`peek`, `len`, `isEmpty`,
  `front`, `back`, `capacity`, `toFrontArray`) taking the plain `self`;
  pops answer the element directly, so a drain spells
  `while let Option::Some(v) = h.pop()` (the survey's tryPop-shaped note —
  the `Popped`/`Pop` carriers die with the free fns they packed). One home
  per operation, the stdalias law carried to methods: the free spellings
  are deleted, not delegated — 174 call sites migrate (both api drivers,
  demo/deque, example 35, the doc examples, the seeded grids, the DCE
  rows). The aliasing law is now the mut-method law stated once:
  mutations are visible through every alias — a copied wrapper value is
  another view of the same object, not a snapshot; the old value-versioned
  wrinkle where a pop through one binding silently cleared another
  binding's slot is gone, and the deque driver's pins say so honestly
  (popBackSingle true; the alias pin holds the new law). `Vec`/`Array`
  builtins keep their own push/pop. omap is surveyed and deliberately
  untouched: its insert/remove return new map values (snapshot
  semantics) — the all-immutable case deliberately out of scope here. Version bumps per
  the break-rides-minor law: pqueue 1.1.0, deque 1.1.0; the claimcheck
  probe `mutself/std-wrapper-push-pop` runs the method-only pipeline
  against the real units leak-free.
- **the site's documentation moves under one roof** — docs/site-plan.md's
  information architecture lands: /docs/ is the hub for guide, spec, style,
  interop and examples (each with a sidebar TOC, prev/next pager and breadcrumbs), the
  old routes answer static meta-refresh redirect pages with canonical
  links, /spec/ stays as the alias of /docs/spec/, the nav carries the
  five destinations, and a build-time key-lint fails the build when any
  English string lacks its Chinese twin across all fifteen copy layers.
  Skip-to-content is every page's first Tab stop, every run output is
  aria-live=polite, and the playground gains a status line (position, tab
  size, compiler version, last-run time). The changelog's headline pins now
  derive from the source markdown, so they cannot drift again.
- **the cov7 coverage-audit fixes** — the interpolation format-spec knobs
  are bounded and honest: a width digit run past 1024 or a precision run
  past 27 (std/fmt's fixed-form domain) is refused at parse with a pointed
  E0100 naming the bound, ending the two wrong outputs the audit proved (a
  width narrowed mod 2^32 — a wrapped negative printing no pad, or ~1.5 MB
  of padding from one typo) and the `.prec` knob's silent clamp that
  contradicted the ".N pads with zeros" law; the boundary fuzzer hammers
  the typed scalar-array kinds (Array[i32]/i64/f32/f64/bool/char) with the
  same hostile-shell battery as the byte kinds — and caught a real glue
  hole doing it (a missing or null argument crashed the count read before
  the shape check could raise the pointed TypeError; the glue now
  null-guards the read); the collection NaN/-0.0 law is pinned (the
  machine's f64 equality end to end: contains(NaN) is false, indexOf(NaN)
  is -1, -0.0 IS 0.0 for contains/indexOf/==) in the std/iter driver, a
  claimcheck probe and the collection-equality suite; the Show
  self-referential-cycle trap is pinned (the call-depth record at the
  limit, nothing on stdout, the cycle's two boxes stranded for the leak
  check — the audit's one 3-minute hang did not reproduce: the trap fires
  during the printer's descent before any string is built); and the fuzz
  grammar gains seven shallow families for the post-12-17 surfaces it
  never generated (slice views, user-Show printlns, mut-self methods,
  From/? chains, light closures, indexed field writes, field punning),
  each mirror-checked, with the emission-rate yardstick tracking all of
  them by name.
- **doc comments become powerful** — a backtick span in any doc comment
  that names a real item cross-links to its page anchor (three reference
  shapes: `std/<unit>`, `unit::item`, bare same-unit names; 426 references
  resolve across the units, and the new link-integrity test fails the
  build for any span that does not resolve — fabricated refs are its
  teeth), `# Params` / `# Returns` / `# Errors` / `# Panics` sections
  render as definition lists on item entries while staying readable
  bullets in `rho doc` and the LSP hovers, and the search index gains
  per-item entries led by name and signature, so searching "fixed" lands
  on `std/fmt/#fn-fixed`. Four units migrate to the full convention
  (omap, bitset, csv, ini — eleven new item examples; every doc block
  still compiles, runs and pins its output).
- **npm packaging lands: `@play-rho/std` and npm dependencies in
  rho.toml** — the packaging decision is written down (the compiler is
  the toolchain, std is the library; no conflating "core"), `packages/std`
  ships the units as `@play-rho/std` at their `std/<unit>.rho` paths
  (version synced like every package; pack recipe pinned in its README),
  `import "std/x"` gains a node_modules leg — declared override, then
  installed `@play-rho/std`, then the bundled std — and `[dependencies]`
  gains the npm spelling `words = { npm = "^4.0.0" }`: `import
  "words/mod";` resolves under the nearest `node_modules/words` (the
  convention: a rho npm package ships `.rho` files at its package root;
  installing is npm's job, the compiler never fetches, a missing install
  is a manifest error naming the command). Inline tables land in the
  vendored TOML subset to carry the spelling; the LSP scanner mirrors it
  drift-pinned, demo/interop/npm-interop gains the third leg
  (`third-party/test.mjs`: packed tarball, npm install, real-CLI run,
  output and refusal pinned), and the compiler suite proves both legs on
  a temp project with a real npm pack + install.
- **closure parameters infer where a newcomer writes them** — the light
  closure `fn(x) => x * 2` now takes its parameter types from the expected
  fn type at the two sites review named: the builtin enum-method path
  (`Result::mapErr`, `Option::map`/`andThen`) and generic call sites —
  non-closure arguments bind the type parameters first (`iter::map`'s array
  pins T), then the deferred closures read the substituted parameter type
  as their expectation and their inferred return binds the still-open one.
  The three E0207 repro programs compile and run through the real CLI
  (verified); a parameter nothing binds keeps the honest wall, now naming
  the explicit-type-args valve.
- **std/pdf — rho writes PDFs** — the document builder (pages, vector ops
  with 3-decimal spelling and pointed refusals), `drawText` (base-14
  Helvetica quick text with the Latin-1/WinAnsi mapping law) and
  `drawTextGlyphs` (honest text through `font::glyphPath` with advance+kern
  pen movement), `writePdf`'s deterministic byte-exact xref layout. The
  oracle proves it for real: qpdf `--check` clean, pdftotext extracts the
  quick-text strings and not the glyph-outline ones, and every pinned
  emission is compared byte-exact against an independent twin writer.
- **the website's rewrite plan, and the first proof of it** —
  docs/site-plan.md lays out the go.dev-inspired information architecture
  (Docs / Lib / Playground / Changelog / Repo), the URL map with
  static redirect pages, the CodeMirror 6 verdict (already the shipped
  editor; the remaining deltas are specced: lint gutter, status line,
  command palette, share UX), and the site's budgets and page contracts
  behind a shared design system. The proof rides the same landing: design tokens
  (light+dark), a new chrome (topbar, grouped nav, drawer, footer), and the
  landing page rewritten in the new system with every pinned structure and
  the zh surface intact. Three latent master reds fixed with it: the build
  splice that collapsed `$$` to `$` in shown code (replacement-string
  semantics; replacer functions now), and two stale api-page pins re-taken
  from measurements.
- **one home per std function** — the compat-alias layer is deleted before
  npm publication can freeze it: `sort::concat/slice/copyOf` → `arrays::*`,
  `iter::reverse` → `sort::reverse`, and the survey's own find
  `color::alphaOf/combineAlpha/blendChannel` → `image::*` (an imgkit test
  asserting two spellings agree was the smell). `regex::split/replaceAll`
  were judged not aliases — they take a pattern, exactly the ops regex
  keeps — and the seams are documented in BOTH unit headers (regex's THE
  TEXT SEAM paragraph, mirrored by text's THE PATTERN SEAM one) and in the
  README's `regex`/`text` rows, so the table cannot imply duplication.
  Version bumps
  per the break-rides-minor law: sort 1.4.0, iter 1.1.0, color 1.1.0.
- **explicit type arguments at call sites: `id[i32](5)`, `Map.new[K, V]()`,
  `Result::Err[T, E](e)`** — the gapsurvey's missing ergonomic valve lands: a
  named callee (a bare `f`, a module path `mod::f`, an enum's variant
  constructor, or the builtin constructor sugar) may carry a `[T, U]` list
  before the call's `(`. The list maps positionally onto the callee's type
  parameters and may be a PREFIX of them — every written argument is fixed
  (an argument that infers something else is refused, naming the pin), the
  tail keeps inferring from the call arguments, and the caller's expectation
  still never binds anything. This unlocks zero-sample constructors: a type
  parameter that no parameter type mentions is now legal (the old
  declaration-time refusal is gone — no argument could infer it anyway), and
  the call site names it through the list (`fn newStack[T]() -> Stack[T]`
  called as `newStack[i64]()`, `Map.new[string, i32]()`, `Array.new[T](n)`;
  `Bytes` takes none). Variant constructors resolve nominally from the list
  (`Result::Err[i32, string](e)` with no annotation in sight, zero-payload
  `Tree::Leaf[i32]()`, `Option::None[i32]()`), composing with the
  variant-as-constructor machinery — the expectation-driven forms are
  untouched, and a value-position variant still resolves under the expected
  fn type. The parse never rewrites an indexing shape: the list is consumed
  only when it spells types AND `(` follows immediately, so `a[i]`,
  `xs[a..b]` and `fns[0](x)` (index-then-call of an array of fn values) keep
  their meaning; a list that spells no types still lands on the index
  postfix's targeted message. The refusals form the new E0220 family (the
  checker block's next code, EN + zh tables and site pages updated): a list
  longer than the callee's type parameters names expected/got counts; every
  callee the list cannot mean — a non-generic function, an overload set, a
  bare builtin constructor or builtin function, a method (the receiver's
  type fixes its parameters), a concrete enum's variant, a type name used as
  a callee, a plain variable whose brackets meant an index (the refusal
  returns the parenthesized `(fns[i])(x)` spelling) — names what it is and
  the spelling that works; unknown type names and non-type names (a trait,
  say) ride the ordinary type resolver's voices. The LSP's bracket-group
  quick fix survives with its premise updated (the callee takes none), and
  the old "rho has none" hint voices are retired for honest ones. Pinned by
  `packages/compiler/test/generics.test.ts`'s explicit-type-arguments suite
  (module-path typed calls through the real multi-file pipeline, zero-sample
  and sugar runs leak-free, variant ctors nominally, one exact pin per
  refusal, formatter round-trip idempotent with the never-lose-a-comment
  law), the `generic/typed-call-args` and `generic/typed-args-zero-sample`
  claimcheck probes, and `examples/82-typed-args.rho`. Spec §3's generics
  section and the constructor-sugar bullet state the law (EN + zh twins).

- **std's own code dogfoods its own sugar** — the dogfood audit's remaining
  findings land: 13 bare-`None`/temp-tail ceremony sites flattened across
  pqueue/deque/random/math (each output-identical against an unedited twin),
  and seven new runnable std demo drivers (base64, checked, deque, inflate,
  parse, time, wav) so the units a visitor hears about are units the tree
  actually runs — the demo suite pins every one.
- **ParseErr.pos names the crossing digit** — an integer out of range now
  reports the first digit whose consumption left no representable value
  ("2147483648" stops at index 9, "-2147483649" at 10), verified by a
  3788-input differential sweep against an independent BigInt reference
  with zero mismatches; the doc example pins healed with it.
- **std/text learns to break lines** — `text::breakPoints` answers the raw
  break-before positions under a curated UAX #14 subset (one opportunity per
  space run at its end, every pair inside a Han/Hiragana/Katakana stretch,
  the script-line boundary where CJK meets Latin), with the kinsoku guards
  vetoing breaks after 13 opening brackets and before 27 closing marks —
  （漢字） never opens mid-bracket and no line starts with ） or ，.
  `text::lineBreaks(text, maxWidth, measure)` is greedy first-fit over
  those chunks with a caller-supplied measurer (the character grid, or
  std/font's advance+kern for real type), trailing ASCII whitespace
  trimmed, and an over-wide unbreakable chunk gets its own line — never
  dropped, never split, termination pinned. 39-case driver, a JS rule
  mirror in tools/std.test.mjs, a leak-free claimcheck probe; text 1.6.0.
- **every std unit speaks the doc system** — all 37 remaining units
  migrate to the doc-comment surface (/// module doc runs, # sections,
  fenced examples): 89 doc blocks across the 40 units, every one compiled,
  executed and leak-checked by tools/doc-examples with its output pinned
  from a real run — the harness corrected several invented predictions
  (random's stream values, wav's left-aligned i32 normalization, geom's
  6-point flatten, svg's 3-pixel unit-square fill), and font's example
  embeds the suite's mkfont fixture so faceNew/metrics/advance/kern run
  for real. Comment-only change to every unit (verified by diffing
  comment-stripped sources); every /std/<unit> page now renders the
  module intro, sections and highlighted fences with copy buttons; the
  search index carries every unit's prose. One docs-vs-behavior drift
  found and filed: std/parse's ParseErr.pos law vs integer overflow
  reporting position 0 (the fix is registered for a follow-up).
- **the desktop demo: rho runs in Electron** — demo/electron is a real
  desktop app: one window, a plain monospace editor with debounced
  typecheck-on-keystroke against the real std units, Run/Stop with the
  site's 5 s worker limit, streaming stdout/stderr panes, and PPM output
  rendered as a picture. The compiler rides an esbuild prebundle served
  over the privileged rho-demo:// scheme (the same-origin trick that lets
  a module Worker import the bundle); the smoke proof compiles and runs
  four pinned examples through the Run button's own path, asserts every
  pin and leak count, captures a screenshot and exits 0. demo/README.md
  indexes the demo kinds.
- **npm, both directions, proven by running** — demo/interop/npm-interop: a
  rho library (RFC 4648 base32 + Crockford, a gap std really has) built
  with `rho build --lib`, packaged as an npm module with the generated
  glue and typed declarations, consumed by a plain Node project through a
  `file:` install with every output line asserted (the RFC's own test
  vectors pass; the refusals answer positioned RhoErrors); and a rho
  program calling real npm packages (pluralize, leven) through its
  externs — the npm name is the import module, the unit-qualified name
  the import field, rho logic picks the spell-check correction from
  host-computed distances, and the missing-function refusal fails the
  load naming the pair. No compiler or CLI change was needed: the landed
  packaging carried both directions.

- **field writes through indexed places: `items[0].n = 5` compiles** — an
  index expression over a mutable, place-addressable base (a `let mut`
  Array-of-struct binding, a field chain over one, a nested index) yields a
  PLACE, so the assignment mutates the shared element object in the array's
  own slot: the place lowers as the ordinary bounds-checked element read
  (the get site, the indexing expression as the reported trap site) flagged
  `borrowRecv` + `borrowResult` — the array place read as a borrowed load,
  the slot's pointer taken without the dup, every step on the chain
  performing zero RC operations (the mut-self borrowed-receiver law extended
  over index steps; no copy-out/copy-in). An alias taken before the write
  reads it; a whole heap-field overwrite through the place
  (`items[0].inner = Inner { ... }`) releases the element's old field
  reference exactly once (a weak on it answers None); the compound forms
  (`items[0].n += 1`) and a value-struct field of the element
  (`items[0].cells[1] = 22`) ride the same place, as do captured `let mut`
  roots (the boxed-cell borrowed hops) and a mut method's `self` chain
  (`self.items[0].n = v`). The write's mutability law is the field law's —
  the chain must reach a `let mut` binding, and an immutable root names it
  (`cannot assign to field of immutable variable 'items'…`); genuinely
  value-shaped chains keep the E0200 assignment family with the cause named
  (a call result `'make()' is a call result — the value dies at the end of
  this statement…`, a literal, a slice view's element, a scalar/string
  element read), so no new diagnostics family is allocated. Mut-method calls
  through an index step stay refused (E0218's receiver law is unchanged).
  Compiler pins: the success shapes (single index, index-then-field,
  field-then-index, nested indexes, the element's fixed-array member,
  compound, string-field compound and whole-field overwrite, alias and loop
  sites, closure-captured and `self`-rooted chains, the bounds trap record
  carrying the indexing site) each leak-free, one exact pin per refusal
  voice, and the white-box IR law (borrowed receiver producer, borrowResult
  get, no dup, no drop, the storeField through the element pointer);
  claimcheck probe `place/indexed-field-write-leakfree`.

- **compiler: the constant folding/propagation pass lands** — the capability
  survey's perf hole closes: a new IR pass sits directly after user-function
  inlining and before bounds-check elision (after inlining, because inlining
  is what turns a named-constant function and a literal argument into local
  dataflow; before elision, because a folded index presents the range
  analysis a plain `const` producer its chase already understands, so
  folding only strengthens the proofs downstream). It binds non-heap scalar
  locals to compile-time values, folds pure operations over known operands
  into the operation's exact result, CSEs pure scalar computations within a
  region (GVN-lite, block-local), and removes exactly the producer
  instructions its own rewrites orphaned (the strength pass's bounded
  seeded-sweep pattern — never a general dead-code pass). Safety laws, each
  pinned in `constprop.test.ts`: every folded value is bit-for-bit what the
  emitted wasm instruction answers (i32/i64 wrap, shift-count masking, the
  byte masking law, `f32` through `Math.fround`, `-1.0 * 0.0` to bit-exact
  `-0.0`); trap-shaped divisions never fold (`/` or `%` by a constant zero
  and `MIN / -1` keep the binop and the kind-3 trap record names the same
  operands; `MIN % -1` folds — wasm defines it to 0); floats fold only when
  every operand and the result are finite, a NaN or `+-Infinity` answer
  keeps the instruction; casts mirror the emitter's convert table exactly
  (trunc_sat, saturating float-to-byte, unsigned byte-to-float,
  bit-preserving reinterpret); only non-heap scalars are rewritten, so the
  RC discipline is untouched by construction and the balance verifier
  re-checks every module after the pass; a computation whose result feeds a
  `storeLocal` is never rewritten to a copy (the downstream loop passes
  match the counter's step spell one producer deep — the survey's affine
  elision and unroll pins hold unchanged). Deliberately out of scope,
  documented in the pass header: branch elimination, interprocedural
  purity, SIMD folding, general DCE. The survey's motivating shape —
  `x += k()` where `k() = 360.0 * pi() / 180.0` — folds to one `f64`
  constant with the orphaned operand constants removed; `test/constprop.test.ts` pins the folded IR, the exactness laws, the trap records, the
  CSE and step-spell laws, and a smoke-alarm perf pin (folded within 1.15x
  of the literal spelling, min-of-5), and `lab/constprop-bench.mjs` is the
  precise 200M-iteration instrument. Two companion fixes the landing's own
  gates surfaced, both now pinned: the pass's if-join forgets a binding an
  arm killed (a stale pre-branch constant folding a later read was a real
  miscompile the claimcheck's std/checked digit probes caught), and
  coalesce's reads ledger tracks the renames its backward walk makes — the
  GVN's copy-of-copy shape was the first to expose the stale-count early
  exit that spliced a middle copy with a reader still naming it (the
  std/bitset clearRange corruption). spec/overview.md §5 names the pass in
  the pipeline diagram and carries the laws in a new subsection ("Constant
  folding and propagation" before "The formatter"); the zh twin mirrors
  both 1:1 (45=45 headings).
- **std/color: the color unit the showcases hand-rolled around** — `Color { r, g, b }`
  with the strict constructor (`rgb(r, g, b) -> Result[Color, ColorErr]`, out of
  range refused with the channel named and indexed), 24 named constants (CSS
  base 16 + the compact set, the nullary-fn shape), hex parse and format both
  alpha-keeping and alpha-dropping (decodePng's drop law) with character-indexed
  refusal voices that never trap on hostile bytes (fullwidth digits, emoji,
  controls — 22 spellings pinned), the integer HSL pair (round-half-up, tie
  order r->g->b, the 360 wrap, total `fromHsl`), fixed-point `mix(a, b, t)`
  at t 0..255, the WCAG contrast ratio x100 over the 256-entry sRGB
  linearization table (within half a point of the f64 spec, symmetric,
  black/white exactly 2100), and the terminal `ansi256`/`ansi16` nearest-match
  law whose base 16 read FROM the named constants — one source of truth. The
  alpha arithmetic delegates to std/image's laws (called, never copied).
  ~90 pinned lines every value recomputed by JS twins, the
  `color/hex-mix-law` claimcheck probe leak-free, the /std/color unit page
  generated from the unit's own docs.

- **format specs in string interpolation (`"${expr:spec}"`)** — the one colon that
  could only end an interpolation now starts a format spec when it begins a valid
  one, with std/fmt::Spec's semantics per knob: `.N` is the exact fixed form on
  floats (round half away from zero on the binary value — `0.125:.2` is `0.13`,
  `2.675:.2` is `2.67` — with the snap, `-0.001:.2` prints `0.00`) and the
  char-safe cut on strings (`"héllo":.2` is `hé`); `N` is a minimum width,
  numbers right-aligned and strings/`bool`/`char` left; `<` forces left; `0`
  zero-fills after the sign (`-42:08` is `-0000042`); `+` prefixes exactly the
  bodies that print no `-` (so a snapped zero reads `+0.00`); `x`/`X`/`o`/`b`/`d`
  pick the radix, signed like the digit law (`-255:x` is `-ff`). Knobs read left
  to right in Rust's order (`${v:+8.2}` is `   +3.14`), a `::` path call and a
  struct literal's field colons inside the body never read as a spec, and a text
  colon outside `${}` is untouched. The grammar is refused at compile time with
  pointed messages (E0100: empty spec, unknown letter, `.` without digits,
  misplaced flag naming the knob order); a spec that does not apply to the
  expression's type is refused at type check (E0200: a radix on `f64`, `+` or
  `.` on `bool`/`char`), and a heap-typed expression whose type has neither a builtin form nor a
  `Show` impl keeps the pointed refusal naming the trait — the Show trait is
  how a user type becomes printable (a spec never makes one printable by
  itself). The lowering
  rides the existing machinery: spec'd pieces call ten demand-included runtime
  helpers (`rho_fmt_f64_fixed`, `rho_fmt_pad`, `rho_fmt_i32_spec`,
  `rho_fmt_i64_spec`, `rho_fmt_str_spec` and friends) that consume their string
  inputs and return fresh strings, so concat, `!=` and `println` keep the
  ownership law — every spec-shaped program ends leak-free. Pinned by
  `interp-spec.test.ts` (each knob, the snap, the carry `9.999:.2` → `10.00`,
  the combined forms, the refusals, the formatter round trip) and the
  `interp/format-specs` claimcheck probe (leak counter 0).
- **Mutual tail-recursion elimination: the tail-recursion pass now covers
  strongly-connected components, not just self-recursion** — a component of
  the module's direct-call graph whose every intra-component call is a tail
  call eliminates into one hidden `$tco$…` trampoline function: the members'
  parameters concatenated plus an i32 selector naming which member's body to
  run, one wrapper `while` dispatching on the selector (`const` + `binop eq`
  + `if` per member — zero new IR instruction kinds), each cross-member tail
  call becoming the re-binding `storeLocal` moves into the callee's slots, a
  selector store, and the same `continue` back-edge. Each original function
  keeps its name, signature, export and fn-table identity as a thin entry
  wrapper that seeds the trampoline's slots at one ordinary call (the other
  members' slots take null seeds whose drop is the documented no-op), so
  `ping`/`pong` alternating tail calls now run 1,000,000 deep where the
  un-eliminated form trapped at the depth limit (5000); tree-shaped
  workloads — deep macro/environment nesting, layout walks — get the same
  constant-stack law the self rewrite already had. The qualification law is
  all-or-nothing per component: any non-tail intra-component edge (a call
  under further computation, a call inside a `while` body, an argument shape
  the re-bind cannot admit) or any member's parameter captured by a closure
  disqualifies the WHOLE component, which keeps plain, correct, depth-bound
  recursion — the honest wall, pinned to trap at the configured `depthLimit`
  rather than misexecute — while self-recursion inside its members still
  eliminates through the singleton path as before. RC discipline is
  unchanged by construction: parameters crossing member boundaries move
  exactly as ordinary call arguments (wrapper `call` transfer, re-binding
  stores, rc-insert's overwrite drops), the pass inserts no dup and no drop
  of its own, and `verifyRcBalance` is the referee on the transformed
  bodies. Spec §5's pipeline row and the tail-recursion section extend to
  mutual with the wall spelled out; the compiler suite pins the 1M
  ping/pong, a 3-fn cycle, unit and heap-carrying components, mixed
  self+mutual modules, the disqualifying fallbacks, and the emitted IR
  shape.

- **mutating methods: `fn bump(mut self)` lands** — a method whose receiver
  binding is mutable, spelled with the grammar's existing `mut` before the
  one binding it relaxes. The callee receives a BORROWED view of the
  caller's object: no retain at the call site, no drop in the callee, the
  caller keeps ownership and its binding stays fully usable after every
  call, and the mutation is visible through every alias (the documented
  user-struct aliasing law). The receiver must be a mutable place — a
  `let mut` binding or a field chain over one (`list.head.bump()` writes
  the caller's field slot at its layout offset); call results, literals,
  immutable roots and paths through call or index steps are refused. The
  body's `self` is mutable but never moveable: field reads and writes ride
  the ordinary field path, a mut call on `self` or a field of `self`
  re-borrows, and every whole-binding mention is a read (`return self`
  dups — the object gains one more owner). The RC pass gains the
  borrowed-parameters rule (`IrLocal.borrowedRecv`, slot state
  `"borrowed"`): the frame-end drop skips the slot, the balance verifier
  treats a borrowed slot alive at exit as balanced, and the
  tail-recursion pass bails on borrowed receivers (its re-binding would
  overwrite the caller's slot) — a mut call performs the two RC
  operations the immutable form spends (no retain at the site, no drop in
  the callee), pinned at the IR level. Refusals live in the reserved
  family E0218, one diagnostic per site naming its carrier and the
  workaround: `mut self` on a trait requirement or in a trait impl (and
  the dyn path's by-value payload forwarding has no borrowed slot), on an
  operator-trait method (the operator laws pin by-value `self`), on an
  enum (no payload store exists in the IR), on a value struct (the
  borrowed-receiver convention rides the pointer ABI; a fixed array of
  value structs as a receiver is likewise outside — the same wording);
  non-place receivers, non-field receiver paths, method values of a mut
  method (a closure over a copy loses the mutation), closure captures of
  `self` (struct captures move and the borrowed slot is never consumed),
  whole-binding assignments to `self`, and mut calls on bare type
  parameters (a bound cannot require receiver mutability). The formatter
  prints `mut self` back; `rho doc` and the LSP spellings carry it (the
  resolved hover prints `mut self: <Type>`). Pinned by
  `packages/compiler/test/mut-methods.test.ts` (the positives run
  leak-free — `weak_upgrade` during a mut call still answers the live
  object), every E0218 carrier to its exact message, the IR-level
  two-fewer-RC-ops pins, the `mutself/borrowed-receiver-leakfree`
  claimcheck probe, and `examples/77-counter.rho`. Spec §2's mut-self
  subsection flips to LANDED (EN + zh twin), the Diagnostics table gains
  the E0218 row in both languages.
- **doc comments grow up: module docs, named sections, and tested
  examples** — a `///` run opening a file (blank lines and comments above
  it only, separated from the first item — a run glued onto the first
  item stays that item's doc, byte-for-byte classic) is the MODULE's doc;
  `ApiModuleDoc` carries it beside the pub surface. Doc text gains two
  conventions, parsed by one shared zero-import module
  (`@play-rho/compiler/doc-text`) so every consumer agrees: `# Named`
  section headers inside a doc run, and fenced code blocks (```rho or
  bare ```) that are EXAMPLES with teeth — `tools/doc-examples` compiles
  every fenced rho block in every doc run across `std/` and `examples/`
  (a block documents a unit, so its driver imports that unit; a block
  without `fn main` gets one synthesized; `// expect-print:` lines make
  it run and pin stdout leak-free), and a deliberately broken fixture
  fails the suite naming the lie. Consumers: `rho doc` renders the module
  doc under the title and per-item sections; the LSP now attaches doc
  runs to fn hovers (they showed no docs at all before), impl-method
  hovers, struct-field completions and signature help; the site's std
  unit pages gain the Module intro section (bilingual chrome key),
  sections as real sub-headings, and fences as highlighted figures with
  the shared copy button; the api reference renders sections in table
  cells without breaking the page's heading outline. fmt, json and math
  migrate fully — header prose line-for-line into module runs (zero
  facts lost) and nine `# Example` blocks with pinned output (the snap
  pair, the canonical json object, sqrt/exp/pow's exact digits).
  compiler 3141/0 (+26 doc-text pins), cli 387/0, lsp 478/0, site 118/0,
  fuzz OK at 4,000 seeds with fences round-tripping, formatter-clean
  verified on all three migrated units.

- **the language-ergonomics surfaces land: `loop`, arm-body `return`, and
  top-level constants** — the three structural rows of the showcase survey
  (2026-12-18) become real language surfaces, each designed at the smallest
  honest spelling. `loop { BODY }` is a keyword (it parsed as an identifier,
  and the misparse stranded the real errors 100+ lines from the cause): a
  body with no `break` is PROVEN diverging — the checker treats it like a
  `return` for everything downstream (unreachable code after it, and the
  function/closure fall-through rule needs no tail return), with no `never`
  type materialized; labels (`outer: loop`) and `break`/`continue` resolve
  through the same machinery `while` and `for` use; the lowering is the
  ordinary `while` shape with a constant-true condition (no new IR, runtime
  or RC shape); expression position is refused with the statement-only law
  named. `return` may be a match arm's body without braces
  (`0 => return -1,`): the parser desugars into the exact block arm the
  explicit spelling produces, and the never-observed-value law means a
  provably diverging arm (return/break/continue, in either spelling, or
  inside an always-diverging if/match) contributes no TYPE to the join —
  the wall that even the explicit block arms hit in value position;
  exhaustiveness, coverage and unreachable-arm rules unchanged, and the
  formatter prints the written shorthand back. Top-level constants:
  `const NAME: T = EXPR;` (annotation required; `pub` accepted everywhere
  and inert everywhere — a constant has no runtime existence to export, so
  `rho build --dts` declares nothing for it); the initializer must be a
  scalar literal — number, bool, char, string, or a leading `-` on a number
  — the same compile-time-value notion the fixed-array index law evaluates
  (E0217 otherwise), and it must honor the annotation; every use site
  inlines the literal (a string constant is a fresh string at every read,
  like the written literal); module constants mangle to `module::NAME` and
  ride the ordinary import law (`lib::SCALE`, nothing re-exported); a
  constant collides with a same-named function, cannot be called (the
  diagnostic says it is a constant, not a function), and is never captured
  by a closure. E0217 is the new family (E0216 stays the slice laws family,
  and the mut-self design's text reservation re-pins to E0218); the LSP gains the
  keywords + whole-form snippets, constant hover (declaration, use site and
  qualified, initializer as written), constant completions (in-file and
  `module::`, the initializer sliced from the module's own source) and
  Constant outline symbols — and a constant navigates like any module-level
  declaration: go-to-definition from the declaration and from every use
  (bare and `module::` qualified, landing in the declaring file), rename
  (cross-module through the project tables), find-references, document
  highlights and workspace symbols; the vscode grammar highlights the two
  new keywords and the LSP's semantic tokens classify them as keywords,
  constants as `variable` uses, and a constant's annotation as a type
  position (completion and coloring, the voice a `let` annotation rides);
  auto-import suggestions and the missing-import fix name files whose
  `pub const` declares the missing name; spec/overview.md §3 gains `### \`loop\`` and the
  match section's diverging-arm-body row, §4 gains
  `### Top-level constants` (zh twin 1:1, heading hash re-measured
  4b19db6f25f9df8f at 44=44), and `examples/76-loop-consts.rho` runs all
  three surfaces end to end. The `loop`/`const` keyword reservations are
  safe: the corpus used both spellings only inside comments.

- **bench page: rho vs JavaScript, live, in your browser** — the benchmarks
  page grows the measurement the lab table cannot make: the visitor's own
  machine. The lab's four kernels (mandel, fir, luma, fnv) compile in the
  browser from the very sources `pnpm bench` measures (prepare.mjs embeds
  `lab/kernels/*.rho` byte for byte at both the DEFAULT and SMALL sizes,
  rewritten by the lab's own `applySmallSizes`) and run in a worker — never
  the page thread — against hand-written JavaScript twins written to the
  same algorithmic shape (same loop bodies, same 32-bit LCG, same typed-array
  layout, same op order), so the rho ÷ JS ratio measures the two language
  implementations, not algorithmic cleverness. The methodology is designed
  and documented on the page itself, bilingually: a correctness gate before
  any timing (every implementation must reproduce the lab's recorded
  checksums exactly — small size at the gate, again on every timed run, so
  a red row never carries a number), one untimed warm-up (JIT settle; the
  rho side's first call absorbs its memory growth), then up to nine timed
  runs per implementation reporting MEDIAN and p25–p75 quartiles — never
  the mean, because a GC pause is a real event, not an outlier to average
  away — each run regenerating its inputs and consuming its checksum so no
  dead-code elimination can erase the work; per-implementation time budgets
  and a hard overall deadline with a Cancel button that terminates the
  worker, so a slow phone stays responsive. The SIMD condition is
  selectable and honest: a real capability probe (the compiler's v128
  validation, now exported through the site's compiler.js bundle) drives a
  three-state variant radio — scalar only, SIMD only, or both side by side
  — and a browser without wasm SIMD gets a disabled radio set, a plain
  "not supported" note, and the scalar run alone; `fir` carries the SIMD
  variant (`lab/kernels/fir-simd.rho`, a live-bench companion outside the
  lab registry: four outputs per step at the scalar order per lane, so its
  checksum is bit-identical to the scalar's — the page measures it honestly,
  and today it does not beat rho's scalar loop), while mandel, luma and fnv
  say, per kernel, why no variant exists under the std/simd surface (f64
  iteration; per-lane shifts and byte shuffles the surface does not carry;
  a serial dependency chain). Bulk memory, part of rho's required output
  surface, is probed and reported as detected but deliberately has no
  toggle. The live table quotes exactly one lab number — the lab's own
  rho ÷ JS ratio in its own reference column — and blends nothing: the
  absolute times are labelled as the visitor's machine's, next to (never
  inside) the lab tables. `?selftest=1` drives the whole protocol at the
  SMALL sizes in a headless browser and the site tests assert every row
  gates and times; the Node suite additionally pins the generated live
  block (sources, sizes, checksum pins, ratios), the twins' small goldens,
  the embedded rho sources through the real compiler, and the worker
  protocol itself (gate-first ordering, medians, ratios, and the
  refuse-to-time-on-a-corrupt-pin law) through the same `runLiveBench` path
  the browser runs. site 124/1 — the one red is this entry's zh-parity
  pin, awaiting this entry's Chinese mirror.
- **std/image 1.1.0: the compositing surface — RGBA, alpha, and the
  coverage mask** — the unit keeps RGB8 as its canonical opaque exchange
  format (every existing pin byte-identical) and gains the alpha-bearing
  surfaces beside it. `Rgba { w, h, pixels }` carries a 4-byte stride with
  the exact integer alpha laws moved verbatim from showcase/imgkit's
  compositor into std: `alphaOf` (round-half-up opacity quantize),
  `combineAlpha` (`(a*b + 127) / 255`, exact whenever either side is 255)
  and `blendChannel` (`(s*ea + d*(255-ea) + 127) / 255`, exact identity at
  ea 0 on dst and 255 on src — an opaque paint writes bit for bit); the
  imgkit vectors became std pins unchanged. The ops: `rgbaNew`,
  `rgbaPixelsEqual`, `rgbaFromImage` (lift an image opaque),
  `over` (source-over pixel by pixel, the coverage through
  `blendChannel(255, dst.a, sa)` — exactly `sa + dst.a * (255 - sa)`),
  `plus` (additive, saturated, no wrap), `erase` (the round-half-up alpha
  scale, the color bytes kept), `maskOnto` (the anti-alias primitive: a
  Mask's coverage bytes become per-pixel effective alphas through
  `combineAlpha` and blend in place, zero coverage writing nothing,
  negative origins clipping), and `imageFromRgba` (THE FLATTEN: resolve
  onto opaque black, alpha dropped — the one place alpha is lost, the loss
  is the law). Decode grows `decodeRgba` beside `decodePng` — the same
  strict walk through one shared chunk-walker/defilter (the RGB decoder is
  a thin consumer of the same machinery now, behavior identical), RGBA
  out, with palette `tRNS` honored as a known chunk for color type 3 only
  (a misplaced or duplicate tRNS is the chunk walk's own refusal, a length
  past the palette's entry count a Corrupt; the RGB decoder still skips
  tRNS as an unknown ancillary, and the grayscale/truecolor tRNS forms
  stay unhonored — their images answer fully opaque, the honest boundary).
  Encode grows `encodePngRgba` (color type 6) under the same DEFLATE +
  filter-None determinism law. `Mask { w, h, cov }` is the per-pixel
  0..255 coverage surface (`maskClear`, `maskGet` answering 0 outside,
  `maskSet` clamping, the `maskOver` max-union, `maskFromAlpha`), filled
  exactly by std/geom's `fillRingsCov`. What is NOT here, named in the
  header: color management, premultiplied-alpha arithmetic in floats, and
  exact non-premultiplied source-over (the channels resolve against the
  destination's own bytes while the alpha composes exactly alongside
  them). Pinned by the image driver's new lines (the imgkit blend vectors
  as std pins, the maskOnto soft-coverage bytes, RGBA decode fixtures
  built by an independent tool whose sums/heads the JS oracle recomputes
  through its own RGBA decoder, the encode/decode fixed point with the
  IDAT inflated against the predicted raster through Node's zlib, and the
  positioned tRNS refusals), the claimcheck probe image/rgba-over-law
  (the blend triple through the real pipeline, leak-free), and
  showcase/imgkit's new aa_layer driver (below). The zh changelog mirror
  and the stale zh taglines follow in the zh file's own update.
- **std/geom 1.2.0: `fillRingsCov`, the fill's anti-aliased coverage
  twin** — the scanline filler gains its soft path: the same refusals and
  literally the same machinery (one validated edge table, the same
  crossings, the same stable sort, the same rule walk, all extracted into
  shared helpers with `fillRings` byte-identical — its own pins prove the
  refactor), but a span paints exact per-pixel coverage into a std/image
  Mask instead of color into an image. Each pixel row samples four
  sub-scanlines (y + 1/8, 3/8, 5/8, 7/8 — quarter-weight vertical
  supersampling) while the horizontal integral stays exact (the span the
  rule walk answers is the span's own interval; pixel x accumulates its
  exact overlap with [x, x+1) — no center shift, which only the hard
  fill's index conversion needs); the row's four overlaps quantize
  round-half-up into one byte, so an axis-aligned shape answers exact
  quarter-grid bytes (a quarter-covered pixel 64, half 128, full 255) and
  a slanted edge quantizes to the quarters the sub-scanlines see. A
  zero-coverage pixel writes nothing, the mask mutates in place, and the
  answer counts the pixels written. `fillRings` stays the exact hard-edge
  law — both paths first-class, pinned byte-for-byte separately. Pinned by
  the geom driver's new coverage lines (every byte recomputed by a JS twin
  written from the documented law, the hard/soft twin equality on a
  whole-pixel rect, the maskOver union, and the maskOnto composite over an
  opaque background), the claimcheck probe geom/mask-coverage-exact, and
  showcase/imgkit's aa_layer driver.
- **showcase/imgkit adopts the coverage surface** — one new driver
  (tests/aa_layer.rho, the suite's seventh) proving layer compositing end
  to end over the new std surface without touching imgkit's pipeline: the
  moved laws pinned equal to color.rho's own spellings, imgkit's parser
  and compositor rendering the hard-edge canvas (the seam law's own bytes
  pinned), then the SAME device paths through `fillRingsCov` ->
  `maskOnto` compositing two shapes over each other on an RGBA canvas —
  the quarter-grid corner/edge bytes, the half-alpha overlap blend, the
  RGBA PNG round trip with alpha intact — every byte the alpha laws
  answer, hand-recomputed and pinned.
- **spec: the data-layout trio is designed** — the three buffers-and-layout
  types now carry their laws in the spec's §2: `value struct` (a leading
  modifier on today's struct; every field non-heap, checked at the
  declaration and again at each monomorphic instantiation; field-wise plain
  copies; nothing for the RC checker to balance), `[T; N]` fixed-size arrays
  (pure bitwise copy where the move law does not apply; the index is a
  compile-time literal with out-of-range a type error, never a trap), and
  slices (`xs[start..end]` borrowing views with the one-scope outlives law;
  bounds trap, never clamp; a three-i32 lowering with no new runtime
  functions). Every section spells the grammar, the lowering plan, the
  refusal codes (E0214/E0215/E0216), and the 0.1.x out-of-scope list, under
  a "(designed, not yet shipped)" header — nothing in the sections compiles
  today; the planned ship order is value types, then fixed arrays, then
  slices. The zh twin
  mirrors the additions sentence for sentence.
- **the Show trait: `println` and `${…}` over user types** — the language's one
  printing contract, `trait Show { fn show(self) -> string; }`, a compiler-provided
  declaration beside the operator traits (a user `trait Show` is rejected as a
  duplicate; an `impl Show for P` needs no declaration of its own and always
  replaces the default). The two print gates — interpolation and the
  `print`/`println`/`eprint`/`eprintln` builtins — widen from `isFormattable` to
  `isFormattable(type) || hasShow(type)`: a type carrying Show renders through its
  impl (a user impl, or the compiler-provided default printer synthesized on
  demand), and a type that could carry it but doesn't is refused with the trait
  named — `cannot write a value of type 'P' with 'println'; implement 'Show'
  (fn show(self) -> string) to print it` — at both sites, position-aware
  (`unit`, `V128`, `weak`, function values and foreign trait objects keep today's
  wording). The defaults render in source shape — `P { x: 1, y: 2 }`,
  `Fork(Tip, 20, Tip)`, `(3, "wasm")`, `[1, 2, 3]`, `{"rho": 4}`, `Bytes` as
  `0x`-prefixed lowercase hex, `Some(..)`/`None`, `Ok(..)`/`Err(..)` — with the two
  rendering laws: a string printed directly is raw while a string nested inside a
  composite prints quoted with the lexer's escapes (`["a", "b"]` is unambiguous;
  control bytes go out as `\xNN`), and a `Map`/`Set` prints in its loop order (the
  `keys()` snapshot order), stated, not sorted. Printers exist on reachability —
  one synthesized function per printed type (a module that prints nothing
  user-typed grows by nothing), and a type with an unprintable member (`weak`,
  `V128`, a function value) has no default at all; a runtime cycle prints until the
  call-depth trap, the leak check staying the cycle detector. `dyn Show` falls out
  of the object-safety rule, a `T: Show` bound and a `dyn Show` cast materialize
  the printer exactly like a print site, and `.show()` is callable on any
  default-printed type. Downstream: `std/test` grows `eqShow[T: Show]` — both
  operands of a failing composite check ride the failure line in their Show
  rendering — and `rho doc --builtins` carries a Traits section (the
  `RHO_BUILTIN_TRAITS` table, rendered like the function and type tables), while
  dot-completion offers `show` on types whose printer exists and a `show` call
  on a default-printed type hovers the trait's law signature off the same
  materialized set (a user impl's own signature wins). 48 compiler tests,
  6 LSP tests, 17 claimcheck probes (`show/*`, leak-check 0), std/test's
  character-for-character pins and examples/76 (`show-trait` — a user tree
  printed in source shape, the raw-direct vs quoted-nested contrast, a user
  impl, a `dyn Show` print) cover it; spec §Printing states the laws and the
  reachability size law, and the one-trait-or-two question is recorded as
  resolved (one trait).
- **std/font: TrueType (sfnt) outline fonts parse** — the hard blocker for
  the LaTeX-typesetting domain, written in rho on top of std/bytesio's
  big-endian reads. The subset: the sfnt 0x00010000 directory (`head`'s
  unitsPerEm and indexToLocFormat, `hhea`'s line and numberOfHMetrics,
  `maxp`'s numGlyphs, `hmtx` advances), `cmap` formats 4 AND 12 (12 wins
  when both ship), `loca` in both forms, `glyf` quadratic outlines
  (on/off-curve points, implied on-curve midpoints, composite glyphs
  under xy offsets and F2Dot14 transforms), and `kern` format 0 pair
  kerning — GPOS and CFF are the named v2 boundary ('OTTO' refuses with
  `CffOutlines`; Apple's 'true' and 'ttcf' collections refuse with their
  own variants). THE HOSTILE-INPUT LAW: every read is bounds-checked
  against the span it belongs to (each table against the file at
  `faceNew`, every glyph field against its own loca span), so a
  truncated or hand-corrupted table answers a pointed `FontErr` through
  `errMsg` — never a trap; the composite walk refuses a component cycle
  through a chain visited-set (diamonds stay legal) with a depth cap.
  The API: `faceNew(data) -> Result[Face, FontErr]` (Face owns a copy,
  borrows nothing), `glyphPath(face, codepoint) -> Result[Path, FontErr]`
  plus `glyphPathById`, `metrics(face, size)` (the scaled
  ascender/descender/line advance), `advance`/`kern` in font units (0.0
  for the unmapped, the documented total-behavior law), and `pathPoly` /
  `pathPolyT` — the Path flattens through `geom::flattenQuad` (lines are
  the chord-midpoint degenerate quads, so every segment flattens
  unchanged) into a `geom::Poly` under the caller's `Mat2d`, ready for
  `geom::fillRings`: outline -> flattened polygon -> fill with zero glue
  (the chain the showcases need, pinned by the claimcheck probe
  font/parse-flatten-fill-leakfree). Ground truth: std/font/tools/mkfont.mjs
  builds a minimal VALID fixture font (a triangle 'A' with an implied
  midpoint, a composite 'B' under a two-by-two, a two-contour 'C' with
  the counter), validated against CoreText itself, and the driver embeds
  its bytes with the fixture pin keeping builder and driver in lockstep;
  the hostile-input pins (tools/std-malformed.test.mjs) corrupt it
  twelve ways — truncation, the four magic tags, a missing table, a
  short hmtx, a cmap mapping past numGlyphs, backwards loca, a clipped
  glyf, a kern subtable of format 1, the composite cycle — each refused
  with its exact message; and the real-font legs parse this machine's
  Arial Narrow (short loca, format 0 kern) and Geneva (format 12)
  bit-identically to an independent JS oracle (std/font/tools/fontoracle.mjs),
  skipping on machines without the files (they run here). std/font
  joins the site's unit list (manifest, assets, bilingual taglines) and
  the /std/font reference page generates from the unit's own docs.
- **std/geom + std/svg round 2: arcs and stroking land** — the two
  documented refusals of the fresh geometry units become implemented
  surfaces, both units take their first minors (1.0.0 → 1.1.0), and
  `examples/67-arc-dial.rho` draws a stroked dial with them. std/geom's
  `strokeOutline`/`strokePath` turn one polyline into the filled outline a
  stroke covers and paint it with the fill's own machinery: traversal-left
  and traversal-right half-width offsets, `LineCap::Butt/Round/Square` on
  an open path's two ends, `LineJoin::Miter/Round/Bevel` at every corner,
  and SVG's own miter-limit law — the miter length over the width is
  1/sin(theta/2), past the caller's limit the join bevels, a limit below 1
  bevels every join, a negative one refuses, an exact reversal always
  bevels. SVG's zero-length-subpath law lands with it (butt nothing, round
  a disc, square a square; an EMPTY run has no point for a dot to sit on
  and strokes nothing under every cap — the no-trap law, caught and pinned
  by the round-2 driver), a closed ring strokes into two opposite
  winding rings the fills' hole law cuts out, the round forms sample at
  the sagitta step the flattener's own size hint uses, and the documented
  self-intersection boundary is honest: same-handed crossings paint (the
  nonzero rule is why stroking needs no boolean ops), a reversed-handed
  self-crossing winds to zero and does not. std/svg's `A`/`a` joins the
  subset — the W3C implementation notes' endpoint-to-center conversion in
  SVG's own order: identical endpoints omit the segment, a zero radius
  degrades to a lineto, a negative radius is taken as its absolute value,
  and out-of-range radii scale up by sqrt(Lambda) per appendix F.6.6 (the
  center's radicand then exactly zero, one unique solution); the flags pick
  the arc out of the four candidates and are the grammar's single 0/1
  characters, and the arc splits into at most ceil(|sweep|/90°) exact
  cubic slices (k = 4/3 tan(span/4)) riding the same transform + flatten
  machinery as a C command, so the declared endpoints stay bit-exact ring
  joints and the tolerance law carries over untouched. `strokePath` +
  `SvgStroke` stroke a whole `d` per subpath with Z state recorded
  (`pathStrokes`/`Subpaths` answer the same walk open), the width a DEVICE
  width like `tol`, and the stroke half keeps the no-half-paint law by
  building every subpath's outline and checking it finite before the
  first fill — a miter tip past f64's range (reachable at the miter-limit
  boundary with a near-max width) refuses the whole path up front, and an
  arc conversion that overflows f64 refuses `Malformed` at the arc
  letter. Pinned by the std drivers' new stroke and
  arc vectors (the algebra bit-exact against the JS twins, the trig within
  std/math's 1-ulp, the F.6.6 correction's exact values — Lambda 4, scaled
  radii 2, a unique center on the chord — pinned from the spec's own
  steps), the svg/arc-stroke-pipeline-leakfree claimcheck probe, and
  example 67's dial (ring, ticks, gauge sweep, needle) with its ASCII mask
  diffed against its own canvas.
- `if let PATTERN = EXPR { ... } else { ... }` and
  `while let PATTERN = EXPR { ... }` — the two-arm match spelled flat, the
  top-ranked syntax gap from the examples-quality audit. The pattern grammar,
  binding rules and lowering are the match's own (no new wasm shape): the
  pattern must be refutable — an irrefutable one is rejected with the honest
  spelling named (`bind with 'let' instead`, decided by the same single-arm
  coverage machinery the match exhaustiveness rule runs) — bindings live in the
  branch that earned them, `else if let` chains read flat, labels and
  `break`/`continue` treat a `while let` exactly like a plain `while`, and the
  formatter prints both forms back (fmt-of-fmt idempotent, comments preserved).
  The examples that paid the two-arm dance adopt it (`05`, `08`, `17`, `25`,
  `30`, `38`, `39`), and example `08` gains a `while let` walk as the loop
  showcase.
- `main` may return `Result[T, E]` — the entry-point shape a fallible program
  was missing. The ok type stays inside the statuses main already admits
  (`i32`, `i64`, `unit`) and the error type must be renderable (a printable
  scalar or an enum). `Ok(v)` is the value main returns, byte-for-byte the run
  a `v`-typed main would have had; an `Err` fails the run with one pointed
  stderr line — `error: <payload> at <file>:<line>:<col>`, the payload rendered
  like `print` (an enum renders the matched variant's name) and the position
  naming the site in main that exits (`return`, `?` site, or tail) — then ends
  through the checked-runtime-failure path, so the exit is nonzero under every
  engine, wasmtime included. The trap record carries kind 7 with the site
  offset and the payload string's address, which `rho test` quotes in failure
  reports. Examples `03`, `39`, `43` and `44` adopt it directly; `43`'s and
  `44`'s main-side match pyramids and helper indirection are gone.
- `std/math` grows the named constants `pi()` and `e()` — pure functions
  returning the exact doubles, the smallest honest spelling while the language
  has no `pub const` mechanism (`pi` is `acos(-1.0)` bit for bit). The examples
  that spelled `math::acos(-1.0)` (`34`, `36`, `41`) now call `math::pi()`.
- `Option[T]` and `Result[T, E]` carry a builtin method surface beside the
  `match`/`?` vocabulary: `isSome`/`isNone` and `isOk`/`isErr` answer the
  variant tag; `unwrapOr(fallback)` answers payload-or-fallback with the
  receiver kept whole (`m.get(k)` bound once can be asked twice);
  `map(f)`/`mapErr(f)` rebuild the enum around a one-parameter function's
  answer; `andThen(f)` chains a function returning the same builtin enum,
  propagating the absent arm's payload unchanged. The methods resolve on the
  collection-method path (no user-impl machinery) and lower through the
  ordinary call/alloc shape `?` already emits — heap payloads ride the
  reference counter, no new IR. `unwrapOrDefault` is deliberately absent:
  rho has no `Default` law a heap payload could fall back to. Examples adopt
  it: `45`'s five per-shape unwrap helpers are `unwrapOr` spellings now, and
  `39`'s two re-wrap matches are `mapErr`. `rho doc --builtins` documents
  the surface; LSP completions and signature help list it.
- Struct update syntax: `P { x: 7, ..base }` — the base must be the SAME
  struct type (nominal identity), the listed inits evaluate first in written
  order and override, and every unlisted field copies field-wise from the
  base, which is read, never consumed (heap fields copy like `base.field`
  reads). `P { ..base }` is the plain field-wise copy. The formatter prints
  `..base` back (fmt-of-fmt idempotent, comments preserved), and the LSP
  walkers (locals, rename, highlight, kinds) follow the base expression.
- A `char` stringifies and appends: `'x' as string` is a fresh one-character
  string holding the scalar's UTF-8 — built by the very helper `print`/`"${c}"`
  interpolation calls, no new runtime — and `s += c` appends a bare `char`
  through the interpolation's scalar-append helper (in place, amortized, no
  intermediate one-value string). `+` stays string-only: `s + c` is rejected
  with the two spellings that work named. Example `25`'s word walk spells
  `cur += c` now.
- Nine claim-check probes pin the new laws through the real pipeline:
  `iflet/e2e-scopes-and-loops`, `main/result-ok-relay`,
  `main/result-unit-ok`, `main/result-err-line`,
  `main/result-err-enum-variant-name`, `math/pi-e-constants`,
  `optres/methods-e2e`, `struct/update-syntax` and
  `char/as-string-and-append` — every one leak-free or line-exact as its
  claim states.
- **The language server's lint voice gains W0206, the direct reference
  cycle** — an assignment or `push` that stores a struct value into a slot
  of itself (`a.next = Option::Some(a);`, `a.kids.push(a);`,
  `a.kids[0] = a;`) is a reference cycle the reference counter cannot free,
  and the shape is now checked at the write: the lint answers on the
  checker's own `typeOf` table, firing only when the place's root is a
  struct-typed local and the stored value provably carries that same object
  (the bare name, or wrapped in a constructor or literal that stores its
  parts unchanged — `Option::Some(a)`, `Pair { first: a }`, `[a]`); a
  `push` is judged only when it is the builtin array/bytes push, since a
  user-defined method could ignore its argument. The shape is pinned
  leaking through the real pipeline (two live objects survive a run of the
  self-store program where the cycle-free idioms end at zero), and the
  message names the documented remedy — keep one side `weak`
  (`weak_new`/`weak_upgrade`) or remove the self-reference. Every
  legitimate shape stays quiet, each for a stated reason pinned by tests:
  a chain step (`a.next = Option::Some(b)`) stores another object; a field
  write-back (`r.acc = r.acc | bit`) only reads the receiver; the `weak`
  spelling observes without keeping alive; a self-referential type
  definition (a `Tree` enum, std/json's `Json::Arr(Array[Json])` payload)
  cannot tie a knot without one of the mutating stores, so it is not
  linted — the corpus's three recursive types are exactly such value trees;
  and the two-step mutual cycle (`a.next = Some(b); b.next = Some(a);`)
  needs cross-statement flow the lint does not attempt — the exit-time leak
  check remains its detector. The lint fires on none of the corpus's 172
  files (examples, std, demo), matching their all-clean leak checks.
  spec/style.md's Enforcement section states the law and the edges (the
  Chinese mirror follows), and the lint codes' allocation census continues
  at `W0206`.
- **spec: mutating methods (`mut self`) are designed** — a method whose
  receiver binding is mutable, spelled `fn bump(mut self)`: `mut` before
  the binding it relaxes, the one reading of `mut` the grammar already
  has. The receiver law: the callee receives a borrowed view — no retain
  at the call, no drop in the callee, the caller keeping ownership and its
  binding fully usable — the same borrowed-receiver law the runtime's `_b`
  variants already implement; the receiver must be a `let mut` binding or
  a field chain over one, the body's `self` is mutable but never moveable
  (every mention is a read, so `return self` dups), and the RC checker
  gains one rule: borrowed parameters skip the frame-end drop and balance
  alive at exit. Lowering changes nothing structural — self stays
  params[0], one i32 pointer, field writes are the existing load/store
  pair, two fewer RC operations per call — and the refusal family reserves
  E0217 (non-place receivers, non-field paths, trait and operator-impl and
  enum and value-struct receivers, method values, closure captures,
  bare-type-parameter calls), each diagnostic naming its carrier and
  workaround. Every section carries the grammar, the lowering plan, and
  the 0.1.x out-of-scope list under a "(designed, not yet shipped)" header
  — nothing in it compiles today; the sketch is complete and the trait
  stays honestly unshipped. The zh twin mirrors the section sentence for
  sentence.
- **value structs land** — `value struct Name { ... }` is the struct
  declaration with one leading (contextual) modifier, stored inline:
  no heap object, no RC, one wasm local per scalar field, and every
  copy — assignment, argument pass, method receiver — is those fields'
  plain copies, so copies are independent and scope-end destruction is
  trivial (nothing to drop). Fields must be non-heap (scalars and other
  value structs), checked at the declaration and again at every generic
  instantiation, with the finite-layout law refusing self-containment;
  nested value structs flatten member-wise, and the member order
  (field-declaration order, depth-first) is one shared order — the
  group's wasm locals, a group's byte offsets inside a containing heap
  object, and the parameter ABI (`fn dist(p: Point, home: Origin)`
  lowers each field to one wasm parameter, flattened in that order).
  Allowed placements: locals, deferred init, `let mut` member writes
  (plain, compound, whole-field, and overload-compound
  read-call-writeback), inline fields of containing objects and tuple
  elements, parameters, method receivers. Refused with pointed E0214
  diagnostics naming carrier and workaround: function returns (the
  single-result wasm ABI would re-box), closure captures and method
  values, `dyn` boxing, `Array`/`Map`/`Set` elements and keys, enum
  payloads (`Option`/`Result` included), `weak[T]`, the export/extern
  boundary — including composites carrying one — and heap-typed,
  self-referential, or heap-instantiated fields. Zero heap allocations
  pinned end to end (the RC pass balances nothing, the leak counter
  stays 0), the new IR shapes are the non-heap
  `groupInit`/`groupGet`/`groupSet`, and a latent lowering bug the work
  uncovered (`concatN` pushing raw IR indices past the wasm slot map)
  is fixed. `value` stays an ordinary identifier everywhere else; the
  formatter prints the modifier back; LSP hover shows `value struct`;
  the fixed-array and slice designs reuse the group-local representation
  and the flattened ABI. Pinned by 34 compiler tests, the claimcheck
  probe `valuestruct/copy-and-scope-law`, and examples/65-value-structs
  (a value-struct physics step whose answer the guide stop walks
  through); spec §2 carries the LANDED laws (zh twin mirrored) and the
  Diagnostics table gains E0214 in both twins.
- **fixed-size arrays land** — `[T; N]` is an inline, unboxed sequence of
  exactly `N` elements, built as the value-struct law over same-typed
  members: the type system interns every `[T; N]` as an anonymous value
  struct with positional fields `0..N-1`, so the ONE shared member order —
  the group's wasm locals, the byte offsets inside a containing object, the
  parameter ABI — and the value-struct law's `groupInit`/`groupGet`/`groupSet`
  shapes carry all of it; no new IR shapes, no new runtime functions. The
  type is legal in every type position (the `[` that leads an expression
  stays the array literal; the grammar disambiguates by position, and a
  nested `[[i32; 2]; 2]` parses through a bracket-depth scan for the `;`),
  with `N` a plain positive integer literal (`[T; 0]` refused) and the
  element law the value-struct law's twin — non-heap `T` only, checked at every
  resolution site including each generic instantiation. The literal is
  today's array literal spelling under a `[T; N]` expectation: the element
  count must equal `N` exactly; without the expectation the spelling stays
  the heap `Array[T]` literal. Indexing is `a[i]` with `i` a compile-time
  integer literal in `0..N`, reads and writes alike — out of range or
  computed is family E0215 (a type error naming the length and the valid
  range, never a runtime trap: there is no bounds check behind the store),
  and the pointed alternatives are `for v in arr` (the unrolled element
  sequence — the iterable evaluates once, then `N` straight-line body
  copies, each binding the element and the constant index, with `break`
  and `continue` riding escape flags so labeled jumps out of the unrolled
  loop abandon the remaining copies honestly) and `arr.toArray()`, the one
  copying escape hatch to a heap `Array[T]` (one allocation, one `push` per
  element in the heap literal's own rc-recognized shape; the source keeps
  its elements). Whole-array assignment copies element-wise (independent
  copies), parameters take the flattened element ABI, fields embed inline
  inside heap objects (exactly one object allocates), and element/member
  writes walk value-struct and fixed-array chains to the binding's own
  members or the object's inline words (`a[i] = v`, `pts[0].x = v`,
  `h.cells[1][0] = v`). Refused with the value-struct law's pointed E0214
  diagnostics, each naming carrier and workaround: returns, closure
  captures, `dyn` boxing, collection elements (the message names
  `toArray()`), enum payloads, `weak[T]`, the export/extern boundary,
  heap-typed elements, `[T; 0]`, and whole-group compound arithmetic (no
  impl can be written on the `[T; N]` spelling). Zero heap allocations
  pinned end to end (an IR scan finds no `allocStruct`/`allocEnum`/
  `rho_alloc` in the probe workload); `rho doc`/`--builtins` document the
  `[T; N]` surface; LSP hover prints the written spelling, the method
  completion offers exactly `toArray`, and the builtins completion offers
  the type. Pinned by 50 compiler tests, the claimcheck probe
  `fixarr/inline-copy-and-index-law`, and examples/74-fixed-arrays; spec
  §2 carries the LANDED laws (zh twin mirrored), the Diagnostics table
  gains E0215 in both twins, and the zh site page's diagnostics table
  catches up on the E0213/E0214 rows it was missing.
- **slices land** — `xs[start..end]` is a borrowing view over an
  `Array[T]` or `Bytes` region, built exactly like the trio's other two
  shapes: the type system interns every `Slice[T]` (`Bytes` slices at
  `Slice[byte]`) as an anonymous value struct with the three view words
  (owner, start, len), so the shared group machinery carries the whole
  representation — one wasm local per word, the parameter ABI flattened
  to three `i32`s, plain member copies for assignment and argument
  passing, the emitter's slot expansion; a view is never a heap object,
  so the RC pass and the leak counter see nothing new. The surface is
  the minimum the representation supports: creation, `len()` (the view's
  own word, a group read — no call), element access `s[i]` / `s[i] = v`,
  re-slicing `s[a..b]`, `for v in s` and `for i, v in s` on the ordinary
  index loop, and `getUnchecked`/`setUnchecked` (they skip the view's own
  check and nothing else). The source law: only a named binding of
  `Array[T]`/`Bytes`/`Slice[T]` can be sliced — a call result or field
  path has no owner whose scope protects the view, and captured or boxed
  bindings refuse with the owning-snapshot workaround (`let snap = xs;`).
  Slicing a binding moves it: the name is silenced for every later use
  (the moved machinery reused, the message naming the slice law and the
  re-slice spelling as the way back) while the binding keeps its owned
  reference until scope end — rc-insert still sees an ordinary owned
  slot dropped exactly once, so the balance checker and the leak check
  change nothing; the owner word rides a new `loadLocal borrow` (no dup,
  no transfer — the one IR addition), and element calls carry
  `borrowRecv` over the existing `*_unchecked` helpers (a heap element's
  read dups into the fresh owning reference, exactly like `a[i]`). The
  outlives law records each view's ROOT owner scope and fires where a
  view is assigned into a shallower scope (`let t: Slice[i32];` outside a
  block, `t = xs[a..b];` inside it would dangle after the owner's drop —
  E0216), while lets, call arguments and parameters never refuse (the
  caller's owner outlives the call by construction); the loop rule
  refuses a fresh view of an outer binding (the kernel idiom — one root
  slice before the loop, slice-of-slice per row — is the named
  workaround). Bounds trap, never clamp: creation requires
  `0 <= start <= end <= len` (all four compares signed, the empty range
  legal), the kind-1 record carrying (index = start, length = the
  source's length, the site's offset); element access runs the view's
  own check (`0 <= i < s.len`, the same record) then reads or writes
  through `(owner, start + i)` — byte views ride the bytes helpers,
  whose header shape both carriers share. Views read live memory (growth
  transparent to the owner; the window itself is fixed at creation), and
  writes need no `mut`. Refusals are family E0216, the trio's third
  code: returns (closures, methods, trait requirements included),
  closure captures and method values, `dyn` boxes, collection elements,
  enum payloads, `weak[T]` inners, struct and tuple fields, slices of
  slices (no creator), the export/extern boundary, and literal
  construction — the value-struct refusal sites dispatch a slice to its
  own family, so every shared carrier refuses once in the view's voice;
  the grammar spells both bounds only (`xs[..end]`, `xs[start..]`,
  `xs[..]`, `..=` are pointed E0100s naming the one legal shape).
  `Slice[T]` is spellable in annotations and generic bodies (structural
  inference binds T per instantiation). Pinned by 32 compiler tests (runs,
  every refusal, the trap records with their exact index/length, the
  formatter's round-trip and its never-lose-a-comment law), the
  claimcheck probe `slices/view-no-alloc-outlives` (zero allocation
  shapes, zero live objects, the three dangling shapes refused through
  the real pipeline), and example 75-slices; LSP hover prints `Slice[T]`,
  method completion offers exactly the view's three methods with the
  element substituted, and the type completion offers `Slice` with its
  bracket snippet; spec §2 flips the subsection to LANDED (zh twin
  mirrored 1:1, heading hash re-pinned at 42=42), the Diagnostics table
  gains E0216 in both twins, the site spec pages name the new code, and
  the gallery grows the showcase card.
- **The language server learns the struct-update surface and the impl
  interior** — struct-literal field completions offer exactly the
  struct's not-yet-provided fields (types in the detail line, doc
  comments as documentation), the `..` slot correctly offers nothing
  field-like because the base expression goes there, and a
  parse-claim guard keeps the literal's brace from misfiring on
  `impl Point {`, `struct Reading {`, pattern braces, and match arms.
  The real find: nothing inside impl method bodies answered — the
  enclosing-fn walk never descended into impl methods, so `self.`,
  receivers, locals and hover were all dead exactly where real code
  lives; they are live now, with the checker's signatures found by
  span and hover surviving `as` and `?` wrappers. Enum-variant and
  constructor hover reads the checker's own tables and honors the
  shadow gate (a user enum's `Some` hovers as the user's; the builtin
  stays one qualification away), method-call hover carries the
  signature plus doc, and signature help's active parameter follows
  the caret. Refused honestly: pattern-position field completion (a
  different grammar), imported-field docs (the project tables carry
  no comment stream yet), and completions inside generic impl bodies
  (the checker checks the cloned body).
- **The release-gates system lands** — `spec/release-gates.md` states the
  11-row gate table (10 gates and the perf record, in three classes:
  gate, record, owner-steps — a perf red is the owner's call, not a
  mechanics failure), `spec/versions.md` states the package semver law
  under 0.x, the ABI format-version law, std unit versions and the
  deprecation ladder, and `tools/release-gate.mjs` runs the whole thing:
  build, every suite, the claim probes, pack, the consumer proof, the
  fuzz leg and the perf record computed from the committed lab baseline,
  with `--fast/--only/--list` and a hard never-publishes law. Its
  lockstep test pins that the runner and the spec doc stay the same
  table. The GitHub workflow gains the fifth public package
  (`@play-rho/vite-plugin`) in the tag-vs-manifest check, the publish
  filter and the release notes (vscode and site stay private), and the
  /bench page now publishes the honest engine record: the machines the
  committed record exercised, the wasm feature surface rho's output
  requires, and the Firefox/Safari/JSC legs stated as unmeasured. The
  full gate runs exit 0 — 10 gates PASS, 4503 tests, 0 failures, and one
  red perf record (fir 2.33x of Rust, a perf-debt item on the roadmap,
  reported as the doc says). The spec overview's rho_abi bullet spells
  the format version the section carries (`RHO_ABI_VERSION`; v2 added
  the parameter source names).
- **examples: the `fmt::spec()` column dance is gone** — the five table
  examples (34/37/38/43/45) built each column spec as a `let mut` plus
  one field write per knob (31 statements across the five files); they
  now spell one immutable struct update per column — `let col =
  fmt::Spec { prec: 4, ..fmt::spec() };` — riding the struct-update
  syntax. The defaults come from the `spec()` function, so no constant
  is needed; every `mut` on a spec binding is gone; the printed bytes
  stay pinned unchanged by the `// expect-print:` headers. `std/fmt`'s
  module header and `spec()`'s doc comment teach the idiom, the spec's
  struct-update bullet names it as the optional-knob pattern (the zh
  twin mirrors sentence for sentence), and the claimcheck probe
  `struct/update-call-base` pins the call-as-base law: a heap field
  copies field-wise from the call result, the temp drops, leak-free.
  Named/keyword arguments were considered and refused for this burden —
  every cited site constructs through the zero-parameter `spec()`, so
  named arguments, which bind declared parameters exactly once, could
  not shorten any of them; default parameters stay in their own
  registered row.
- **i64 at the TypeScript boundary is `bigint`, decided by measurement
  and pinned** — the `rho build --lib` artifact set passes `bigint`
  straight through, and the generated declarations say `bigint` for
  every i64 cell: exports, parameters, `Array[i64]` elements,
  `Option`/`Result` payloads, and externs in both directions; a `number`
  argument is a compile error and, untyped, a `TypeError` naming the
  parameter. The decision row closes on measurement (node/V8 and
  bun/JSC, contended-machine provisional ratios recorded in
  `lab/notes/i64ts-findings.md`): the straight-through boundary adds no
  conversion at all, while a number default would pay one per call
  (~20ns per `BigInt(x)` on JSC) and import a rounding bug class above
  2^53 — number stays out, and there is no opt-in switch; the one-line
  guarded recipe (`BigInt(x)` in; `Number(y)` out exact while |y| ≤
  2^53 − 1) is documented on the interop page in English and Chinese.
  Pinned by a strict-tsc end-to-end test: a consumer passes `BigInt` in
  and reads bigints back through the real glue at both i64 extremes,
  arrays ride `BigInt64Array` and plain `bigint[]`, the extern direction
  is proven both ways, and the negatives (a `number` argument, a
  number-returning extern host) are tsc errors.
- **examples: the std-coverage survey's honest round** — a re-survey over
  exact import lines plus the transitive closure of std's own imports
  shows every unit but one was already directly showcased (an earlier
  zero-coverage list had matched comment mentions, not imports); the
  real gaps were std/bigint — never imported by any example — and the
  API-depth facets no example exercised. Six showcases land:
  `68-bigint` (34-digit exact arithmetic past the i64 wall — 30-bit
  limbs, zero as the empty array, magnitudes that clamp at zero,
  `toI64`/`fromDecimalString` answering `None` instead of wrapping,
  `compare` not `<`), `69-json` (the parsing half the writer example
  never touches: strict parse, key-sorted members, the Int-vs-Float
  number law, structural equality where `Int(3)` equals `Float(3.0)`,
  depth, the serialize-parse fixed point, errors as values with byte
  offsets), `70-text-encodings` (one sentence measured three ways; the
  streaming feed fed a chunk split mid-sequence; strict RFC 3629
  rejection; the surrogate pair; Latin-1 round trip and its rejection),
  `71-random-shapes` (gaussian, inverse-CDF exponential, Bernoulli,
  Fisher-Yates, and the value-state replay law), `72-sort-once` (sort
  once, query many: binary search hits and misses, lower-bound windows
  and runs of equals, adjacent dedup, the caller-supplied-less law),
  and `73-bytesio-format` (a real little container written and read
  both ways under the append-only writer law with an explicit
  caller-carried cursor). The gallery carries all six with exact
  `data-needs` import closures, validated in both directions at build.
- **std/geom + std/svg: vector geometry and an honest SVG path fill** —
  the standard library gains the 2D vector foundations and the renderer
  built on them, in pure rho. `std/geom` carries the affine transforms
  (the SVG `matrix(a b c d e f)` shape: identity/translate/scale/shear/
  rotate in radians, `matCompose` with the applies-inner-first law, exact
  algebraic `matInvert` refusing exactly-singular determinants — no
  epsilon thresholds), the bezier evaluators (`quadAt`, `cubicAt` in
  Bernstein form, so t = 0 and t = 1 return the endpoints bit-exactly),
  control-hull bounding boxes (tight polylines get exact boxes; curve
  extremes mean solving the derivative and are not claimed), adaptive
  flattening (`flattenQuad`/`flattenCubic` walk each curve into chords
  provably within the tolerance — an explicit f64 segment stack, no
  recursion, no per-segment objects, pre-sized from the control polygon's
  length), Liang-Barsky line clipping against a box, the even-odd point
  test, and the scanline polygon fill: pixel centers at (x + 0.5, y +
  0.5), the half-open vertex rule that makes every closed ring's
  crossings watertight, nonzero and even-odd winding rules over one ring
  or a multi-ring `Poly` (holes compose; rings never bridge), in-place
  painting onto a std/image `Image` with the painted-pixel count as the
  answer. The seam is a documented law, not a surprise: spans are
  half-open [xa, xb) in center coordinates, so the rectangle
  (0.5, 0.5)-(2.5, 2.5) paints exactly the 2x2 block at (0, 0). Numbers
  are f64 throughout (std/image's coordinate style); every function that
  loops over coordinates refuses non-finite input up front (a NaN
  comparison is false and a flatness loop fed one would never terminate),
  the evaluators stay pure arithmetic, and nothing traps. `std/svg` is
  the renderer on top, honestly scoped: the `d`-attribute subset M L H V
  C S Q T Z with the relative twins, the SVG number grammar including the
  implicit separators ("M1-2", "0.5.5", exponents), M's implicit
  linetos, and the S/T reflection law — geometry lives in user space
  while the path walks (the reflections must) and crosses the caller's
  `Mat2d` on its way into the ring, so the flattening tolerance is a
  device-space tolerance. NO <text>, no gradients, no arcs, no stroking,
  no transform attribute — anything outside the subset parses as a
  pointed `SvgErr` (`Unsupported` names the letter, `Malformed` names
  the character, `errPos` the index in `d`), never a guessed shape, and
  the path walk completes entirely before one pixel moves, so a refused
  path never half-paints. Pinned by two new drivers (std/tests/
  geom_api.rho, svg_api.rho) asserted line-by-line in tools/std.test.mjs
  against independent JS twins — operation-for-operation flatteners
  (bit-identical IEEE doubles) whose output is then verified against the
  EXACT curve, a fill twin recomputing every coverage count and pixel
  sum, and Node's zlib inflating the driver's IDAT to the twin raster —
  the hole-law pins (same winding keeps the fill, reversed cuts it,
  even-odd cuts it) caught a real ring-closure bug before it shipped,
  examples/64-heart-svg.rho renders a six-cubic heart and prints its own
  ASCII mask with the coverage counts, and a fifth claimcheck probe pins
  the whole parser -> flatten -> fill -> encode -> decode pipeline
  leak-free. New units at 1.0.0.
- **std/video writes y4m** — the raw-video container now writes as well as
  reads. `video::write(spec, frames)` emits exactly one canonical stream:
  the header line `YUV4MPEG2 W H F Ip C` in ffmpeg's own parameter order
  (verified byte for byte against ffmpeg-generated y4m files; the A aspect
  and X extension parameters the reader merely skips are not written), then
  one bare `FRAME` line and the planar bytes per frame — y, then u and v on
  a 4:2:0 stream, the luma plane alone on Cmono. The color tags are the two
  the reader accepts (C420mpeg2, Cmono); the siting variants the std does
  not model (C420jpeg, C420paldv) share the 4:2:0 plane layout, so a stream
  read from them rewrites as C420mpeg2 — the siting fact is the one header
  detail a rewrite does not carry, documented rather than guessed — and a
  non-progressive stream fact is refused outright, because the reader
  collapses It/Ib to a bare false and the writer cannot spell either back.
  Every fact and every frame's plane lengths are checked before the first
  byte is emitted (the reader's nothing-decodes-before-the-walk-checks-out
  law, mirrored — the writer can never produce a desynced stream), and the
  bytes build on std/bytesio's `extendFrom` into one preallocated buffer:
  the final size is known before the first append (the known-size-builder
  law), so the appends never reallocate. Same arguments, same bytes. The
  API: `Y4mSpec` carries the header facts (width, height, rateNum, rateDen,
  mono, progressive), `Y4mFrame` one frame's planar `Bytes`, `chromaSize`
  answers the ceil-half chroma plane size the u/v planes must hold, and an
  empty frame list writes a legal header-only stream. Pinned by the
  extended unit driver (the round-trip law: the reader parses the writer's
  output and every fact and plane byte comes back; a canonical stream
  rewrites byte-identical; legacy C420 canonicalizes to C420mpeg2; one
  clean positioned error per rejected fact), an independent JS rebuild of
  the expected bytes in tools/std.test.mjs, a fourth claimcheck probe (the
  leak law under repeated frame writes), and examples/63-video-write.rho —
  a walking-block animation generated, written, read back and checksummed.
  The unit moves to 1.1.0.
- **Typed scalar arrays join the zero-copy view mode** — the `[web.views]`
  configuration (the byte kinds' own opt-in surface, one grammar: `true` per
  export, or a table keyed `arg0`/`result`) now covers `Array[i32]`,
  `Array[i64]`, `Array[f32]`, `Array[f64]` and `Array[char]`. Copy stays the
  default; a view-mode result is the exact typed class over the result
  object's payload region — `Int32Array`, `BigInt64Array`, `Float32Array`,
  `Float64Array`, `Uint32Array` for the code points (the allocator's data
  buffers are 8-byte aligned, so every slot width views legal) — riding the
  byte views' laws unchanged: one `VIEWS` registry keyed by the view object,
  one `rho_abi_free` per released view, views valid until a call that may
  grow memory (a growth detaches them; fresh views are created over the
  memory current at the call's end), `release(view)` accepting every view
  family and refusing doubles, copies and non-views, and the `.d.ts` keeping
  the copy mode's exact class on the result while the `release` signature
  spells the union of the classes the module's views actually use.
  `Array[bool]` is excluded, honestly: JS has no boolean typed array, and a
  plain `boolean[]` cannot alias module memory — the one thing a view is —
  so a bool value keeps its copy row and the configuration refuses it by
  name. Pinned in the extended web-arrays suite (view round-trips per kind,
  an in-place kernel whose result view is the parameter's own region, the
  module reading the view's writes, detach across a memory growth,
  release/double-release/copy refusals, the release unions including a
  byte+typed mixed module, a `[web.views]` leg through the `rho build --lib`
  package path) and in three claimcheck probes (mutation through a view,
  a view held across growth, copy-vs-view A/B on one function) with the
  leak counter.
- **Collections by copy** — the typed scalar arrays cross the JavaScript
  boundary as parameters and results. `Array[i32]`, `Array[i64]`,
  `Array[f32]`, `Array[f64]`, `Array[bool]` and `Array[char]` ride the same
  `rho_abi_alloc`/`rho_abi_free` pointer/length contract as the byte kinds,
  each element kind its own boundary kind code (rho_abi 8..13) that tells
  the allocator the slot width (4-byte word slots for i32/f32/bool/char,
  8-byte slots for i64/f64, all under the shared scalar-array tag) and the
  glue the JS element law. A parameter takes the plain JS array or the exact
  typed-array class (`number[] | Int32Array`, `bigint[] | BigInt64Array`,
  `boolean[]` for bool — JS has no boolean typed array); every element of a
  plain array is validated before anything allocates, and a wrong element is
  a `TypeError` naming the parameter and the element index. A result comes
  back as a fresh typed array the host owns (`Int32Array`, `Float32Array`,
  `Float64Array`, `BigInt64Array`, `Uint32Array` for code points,
  `boolean[]` for bool), copied out of module memory before the result
  object is released — never a view. The arrays cross nested inside the
  composite kinds too (a struct field of `Array[i32]` builds, validates
  element-wise with pointed paths like `grid.data[2]`, and reads back). The
  generated `.d.ts` spells the union on parameters and the exact class on
  results; the checker's export wording names the new set, and the extern
  side keeps the flat scalar/buffer set for now (the typed arrays are
  export-side only — an extern's array parameter would hand the host a
  borrowed strided view and its array result would ask the host to fill
  one, both valid future mappings). Pinned end to end: a dedicated
  web-arrays suite (round-trips per kind, empty arrays, 2M-element arrays
  crossing a memory growth, pointed refusals, nested cells, the extern
  rejections), the two-library strict-TypeScript proof extended with
  `Int32Array`/`Float32Array` signatures, and seven claimcheck boundary
  probes driving the raw protocol by hand with the leak counter.
- **A JS comparator drives a rho sort, end to end** — the callback
  direction that crosses today: rho's exported insertion sort calls a
  host-supplied JavaScript comparator N times mid-call through a scalar
  `extern`, and the generated glue passes the JS function through
  unwrapped. Pinned in the web-arrays suite with both a comparator and a
  descender driving the same module. The opposite direction — a rho closure
  crossing OUT as something JS can call — remains a design sketch
  (fn values have no boundary kind yet; the honest shape is a handle-table
  flavor).
- Nine showcased programs take `examples/` to full standard-library
  coverage — one example per previously unexampled unit, each with
  verified `// expect:`/`// expect-print:` headers, a gallery card with
  bilingual titles, and a `data-needs` list covering its import closure:
  `54-bits.rho` (pack a 3/12/1-bit wire header MSB- and LSB-first and
  read the fields back at their bit positions), `55-bitset.rho` (a sieve
  of Eratosthenes as a presence map: set/count, complement over the
  allocated span, intersection to trim the universe, `bits()` as the
  ascending iteration, structural `==`), `56-checked.rho` (overflow as a
  value — a growth loop stops at the first `None`, and the same product
  shows wrapping, saturating and the `MIN / -1` division the raw `/`
  traps on), `57-hex.rho` (encode/decode round trip plus the strict
  decoder's located rejections), `58-ini.rho` (parse a config, walk the
  plan for a value, and the two writers — JSON document and normalized
  INI, proven a fixed point), `59-props.rho` (a passing property over 200
  seeded pair draws, then a failing one whose custom generator's shrink
  halves its case to the floor), `60-test.rho` (a green suite and a
  deliberately broken one, pinning the failure-line format and the
  exit-code law), and `61-time.rho` (civil date/epoch-day round trips,
  canonical durations split by `divModBy`, RFC 3339 format/parse — all
  pure, no host clock).
- `examples/62-extern-clock.rho` is the first runnable extern showcase:
  it declares the two `rho_clock` externs itself (no std import, so the
  module's only imports are that pair plus WASI), and pins only the laws
  an honest host keeps — monotonic ordering and a non-negative span,
  a finite wall reading past a fixed moment — never a raw reading. The
  harness grew to match: an example may declare
  `// externs: <namespaces>` in its metadata header, and
  `tools/examples.test.mjs` binds each named namespace from a host-side
  function table (`performance.now()`/`Date.now()` for `rho_clock`,
  the same pair the compiler ships) before instantiating; a namespace
  without a table fails the test with a pointer at the table instead of
  a silent zero. The gallery's playground-link count pin moves 53 -> 62
  with the nine new cards.
- Two showcased programs close the last feature-coverage holes in
  `examples/`: `52-function-overloads.rho` teaches the overload set as
  its own topic (resolution by argument count then exact parameter
  types, each member lowering to its own function, and the
  suffix-picks-the-member rule for a literal that fits an i32 and an
  i64 member at once — the ambiguity the old examples only hinted at
  inside `02`), and `53-simd.rho` is the first example over `V128` and
  `std/simd` (a splat through the unit's wrapper, a four-lane window
  walk over `Array[f32]` with `loadF32x4`/`storeF32x4`/`f32x4Mul`, and
  the compile-time lane literals of `f32x4ExtractLane` — every operation
  one wasm SIMD instruction). Both carry verified `// expect:` headers,
  sit in the examples gallery with bilingual titles, and the SIMD card
  declares `data-needs="std/simd"`.
- **Compile profiles** — named build configurations in the manifest, and
  the compatibility matrix that keeps their feature combinations safe.
  A `[profiles.<name>]` table in `rho.toml` spells the same keys as
  `[build]` plus two new ones (`simd`, `debug`), and `rho build --profile
  <name>` (also `rho run`, `rho test`, `rho package`) selects it. The
  precedence law is one chain, each layer overriding the previous:
  compiler defaults < `[build]` < the selected profile (only the keys it
  spells) < the command's flags; without `--profile` the `[build]` section
  applies as is, so an existing manifest builds exactly as it always did.
  Not every combination is safe to enable together, and the matrix —
  encoded as data (`FEATURE_MATRIX` in the CLI's `profiles.ts`) — rejects
  the unsafe ones where they can be seen: `fixed-memory` against an
  explicit `max-pages`, in one table (the manifest's own law) or across
  `[build]` and a profile (checked at profile activation, naming both
  layers); `oom = "hook"` under `--wasmtime` (refused at run selection);
  and `simd = false` against a program that calls a SIMD builtin — every
  call site, in the program's files or the std units it imports, fails
  with the new pointed diagnostic `E0213`. The `simd` gate is the
  compiler's first build feature gate (`EmitOptions.simd`, default on):
  the fixed-width SIMD proposal shipped in Chrome/Edge 91, Opera 77,
  Firefox 89, Safari/iOS 16.4, Samsung Internet 16, and the V8 9.1
  runtimes Node 16.4 and Deno 1.9, and a module carrying v128
  instructions does not even load in an older engine. @play-rho/vite-plugin
  maps that deployment law onto the project's browserslist automatically:
  with no explicit plugin configuration, a `.browserslistrc` file or a
  package.json `browserslist` field (found walking up from the vite root)
  whose queries can select pre-SIMD engines — or whose queries the plugin
  cannot prove either way (usage percentages, unbounded complements),
  which it answers conservatively — compiles the app's `.rho` imports with
  `simd = false`, an INFO log naming the deciding query; a query outside
  the plugin's common subset (`defaults`, `not dead`, `dead`, versioned
  targets, `last N versions`, usage, `since <year>`, `<browser> ESR`) is
  an honest build error naming it, and `rhoPlugin({ simd: ... })` always
  wins. The `debug` key compiles the previously API-only `debug_assert`
  checks (EmitOptions.debug). The guide gained a Build profiles section
  (English and Simplified Chinese) with the example, the matrix table and
  the browserslist law; `rho --help` spells the same rules; the
  diagnostics census and the two spec pages pin `E0213`.
- The language server's editor surface lands in full: full-document
  semantic highlighting wired for real coloring in VS Code, two new style
  lints beside the camelCase lint, and inferred-type inlay hints. The
  extension manifest now carries a `semanticTokenScopes` mapping that
  sends every legend token type to the TextMate scopes the grammar
  already paints (`struct` to `entity.name.type.struct`,
  `enumMember` to `constant.language.variant`, `parameter` to
  `variable.parameter`, …), so a theme colors the semantic grid and the
  grammar with one voice; the mapping is pinned to cover exactly the
  server's legend. The language server's lint voice continues the
  warning block the checker ends at W0202: W0204 flags an expression
  statement that computes a kept value and drops it (`n + n;`,
  `order.total;`) — statement-position calls (`a.pop();` in a shrink
  loop), their `?` unwraps and bare constant fillers stay quiet, the
  idioms the lint is built around; W0205 flags `==`/`!=` between two
  computed floats — the comparisons rho's exactness code writes
  deliberately (`x == 0.0`, the `x != x` NaN probe) stay quiet, and the
  warning names an epsilon rather than offer a fix. Both publish as
  warnings through the same analysis the playground shares, answered
  from the checker's `typeOf` table in one allocation-light walk. The
  new `textDocument/inlayHint` capability prints `: T` after every
  `let` whose annotation the checker inferred (annotated, destructured
  and deferred bindings already carry their shape; an error-typed
  initializer hints nothing), and the extension registers the provider
  and declares the capability. The real-editor smoke gains a leg that
  opens a compiling program and asserts the lint warnings' codes and
  operator-pointed spans, decodes the semantic token grid against the
  server's own legend, and reads the hints; spec/style.md's Enforcement
  section states the two laws and the lint codes' contiguous allocation.
- **Integer bit intrinsics and unsigned views** — the compute basis codecs
  and protocols were missing, spelled as methods on `i32`/`i64` receivers
  exactly like the f32/f64 math intrinsics. `rotl(y)`/`rotr(y)` rotate the
  bit pattern (one `i32.rotl`/`i64.rotl`/`i32.rotr`/`i64.rotr` instruction);
  `clz()`/`ctz()`/`popcount()` count leading zeros, trailing zeros and set
  bits (one `clz`/`ctz`/`popcnt` instruction each, answering in the
  receiver's own width — an all-zero receiver answers the width itself);
  `byteswap()` reverses the receiver's bytes (no wasm instruction computes
  one, so the lowering expands a fixed rotate-and-mask pair — six
  instructions, no branches, no traps); `udiv(y)`/`urem(y)` divide and take
  remainders with BOTH operands read as unsigned bit patterns (trapping only
  on a zero divisor, with the same file:line:col trap record the signed `/`
  and `%` fill — the signed `MIN / -1` corner does not exist unsigned);
  `shr_u(y)` shifts zeros in, the unsigned view `>>` gives only on `byte`.
  Rotate and shift counts are masked by the width (the wasm law):
  `rotl(x, 32)` is `x`, `shr_u(x, 33)` is `shr_u(x, 1)`, and a negative
  count acts as its two's-complement residue — documented on every method
  in `rho doc --builtins`, pinned byte-exact by a new suite (the emitted
  opcode bytes, the count-masking edges, the trap record through a real
  engine) and by 21 new claimcheck probes (one per intrinsic per width,
  plus the masking, zero and involution laws). `std/bits` grows the
  unsigned-order layer on top: `cmpU32`/`cmpU64` (-1/0/1 over bit patterns,
  the XOR-bias emulation until unsigned comparison operators land) and
  `u32Decimal`/`u64Decimal` (the full unsigned decimal text, split through
  `udiv`/`urem`) — the spellings std/hash's preamble describes building by
  hand. The silent-wrap arithmetic law is untouched; `rho doc --builtins`
  lists all nine methods for both widths from the compiler's own tables.
- **`std/case`** — a new unit with Unicode's simple one-to-one case
  mappings over the letter blocks a byte-cast cannot reach: Latin-1
  Supplement, Latin Extended-A and -B, Greek and Coptic, and Cyrillic
  (sources U+00A0..U+024F, U+0370..U+03FF, U+0400..U+052F — 394 upper
  pairs, 405 lower pairs, from µ to Greek Mu, ÿ to Ÿ, ω to Ω, ж to Ж).
  `case::upper` and `case::lower` binary-search ascending key tables whose
  targets ride in a parallel string literal sliced by character index
  (the one way pure rho 0.1 can name a non-Latin-1 character); characters
  whose full mapping is not one-to-one (ß, the multi-character cases) and
  everything outside the blocks pass through untouched; İ lowers to i by
  its simple mapping. The unit is opt-in on purpose: the target tables
  ride in string literals the emitter retains module-wide, so keeping
  them out of `std/text` leaves every text importer's unused-import DCE
  budget untouched. The test suite pins every pair against the
  UnicodeData field-12/13 spec (regenerated into the JS oracle), covers
  the full grid 0..0x5FF against it, cross-checks against Node's own case
  functions wherever the full mapping agrees with the simple one, maps
  one million mixed-script characters against the spec-recomputed
  checksums, and pins the idempotence law. A leak-free probe (mapped
  string round trip, spec pairs inline) joins the claim-check suite.
- The collection constructors complete the preallocating family:
  `Array.new(n)`, `Map.new(n)` and `Set.new(n)` join `Bytes.new(n)`.
  `Array.new(n)` is the `Bytes.new(n)` law at the array's own 4-slot
  starter — a fresh, EMPTY array (rho has no default value for a generic
  `T` to fill it with) whose buffer serves `n` appends before the next
  growth; `Map.new(n)`/`Set.new(n)` pass a capacity hint that pre-sizes
  the hash table (the next power of two at or above `n` slots, never below
  the plain form's 8-slot starter), so building a known-size table skips
  the doubling chain while the growth law and entry placement stay the
  plain form's own — value-identical everywhere, and the plain form's
  exact walk order wherever the plain form's own chain reaches the same
  table. Counts below the starter, including zero and negatives, clamp to
  it exactly as `Bytes.new(n)` clamps; capacity stays unobservable from
  rho code. The std hot spots spell the reservation (std/sort's `sortBy`
  copy arrays, std/image's resizeBilinear precompute rows); same-process
  A/B, bit-identical results on a contended machine (quiet re-take owed):
  the 1M-element array builds 1.2–1.4x, a 100k-entry map build 1.1x, a
  100k-element set build 1.6x, and `sortBy` over 262144 i32 elements
  1.1–1.2x (the string-element sort is comparator-bound and unchanged).
- `std/text` — the byte-range half of case mapping beyond ASCII:
  `toUpper` and `toLower` now also map the LATIN-1 accented letters by
  the one-delta path (à..þ to À..Þ and back, the multiplication and
  division signs excluded — both moves stay inside the byte range where
  the byte-cast can name the result, so the mapping costs no table and
  no retained bytes: the unit's unused-import DCE size is unchanged).
  Everything else keeps the documented pass-through (µ, ß, Greek,
  Cyrillic — `std/case` answers those for callers that opt in). The
  text_api driver pins the Latin-1 lines, and the case suite grids all
  256 byte-range code points against the byte-range law plus a
  checksummed one-million-character run.
- `std/inflate` — the encode half of DEFLATE. `deflateRaw` runs one
  greedy LZ77 pass (hash chains, 32 KiB window, 3-byte minimum, 128-step
  chain cap, 258-byte maximum) and returns the smallest of the stored,
  fixed-Huffman and dynamic-Huffman encodings of the resulting symbol
  stream (ties prefer stored, then fixed, then dynamic); `deflateFixedRaw`
  and `deflateDynamicRaw` pin each path on its own; `zlibCompress` and
  `gzipCompress` wrap the winner with RFC 1950/1952 envelopes and check
  values (MTIME 0, OS 255 — the output is a pure function of the input).
  A dynamic block's two tables are complete length-limited codes built by
  classic Huffman over the block's own frequencies with a
  rescale-and-rebuild limiter (15 bits for literal/length and distance
  codes, 7 for the code-length code), run-length packed through the
  16/17/18 repeat codes exactly as the decoder reads them; the one-code
  forms zlib itself emits use the decoder's documented escape. Every
  encoder function is total (no error cases exist) and every round trip
  is checked twice: through the unit's own decoder and through Node's
  zlib — the new deflate drivers hand each encoding's bytes to
  `zlib.inflateSync` for 22 size classes over two corpora (and the 32 KiB
  window edge, the empty-block escapes, distance-1 runs) and pin the
  best-of and wrapper-size laws; a megabyte-per-corpus scale driver adds
  leak-checked round trips. Three new probes (escape round trips, the
  window edge, a megabyte corpus) and a compressed-PNG probe join the
  claim-check suite.
- `std/image` — `encodePng` now emits real compression: the IDAT zlib
  stream is the unit's own LZ77/Huffman DEFLATE instead of stored blocks
  (the 512x512 scale raster's PNG drops from 787 KB to 380 KB, the
  fixture PNG from 144 to 143 bytes), with the JS cross-check moved from
  a byte-exact stored-block twin to Node's zlib inflating the actual IDAT
  back to the twin-predicted filtered raster and Adler-32 trailer.
- `std/random` — the distributions on the uniform core: `nextGaussPair`
  and `nextGauss` (Marsaglia's polar method over std/math's correctly
  rounded sqrt and the msun ln), `nextExponential` (the inverse CDF
  -ln(1 - u), always positive), `nextBernoulli` (the comparison law:
  p <= 0 false, p >= 1 true, NaN false, exactly one draw), and `shuffle`
  (Fisher-Yates over a copy — the input array is untouched — with every
  one of the n! permutations exactly equally likely through `nextIntIn`).
  The test driver differentials against a BigInt twin of the published
  algorithms (splitmix64 seeding, xoshiro256**, Lemire's rejection,
  Fisher-Yates): the shuffle permutation is bit-exact, the float draws
  within 2 ulps, the statistical laws (gauss mean and sigma coverage,
  exponential mean, Bernoulli fraction) pinned at their tolerances, and a
  one-million-draw + million-element-shuffle scale run ends leak-free. A
  probe pins the seed-independent laws (bernoulli edges, positive
  exponentials, finite gaussians, the shuffle's order-invariant checksum).
- examples `48-compress.rho` (a log corpus compressed three ways, the
  size law and round trips in one pass) and `49-case-map.rho` (one
  mixed-script sentence through both case layers), both wired into the
  site gallery with their full import closures.

- The language server completes the extern feature's namespace and an
  untyped receiver's best guess. Inside an extern declaration's module
  string — the feature's namespace segment, there being no `ns::` form —
  the completions offer the wasm import modules the document's externs
  already use (deduped, each naming the externs that bind it, at the
  declaration rank); the prose guard passes that one string position
  through, every other literal stays silent. A dot position whose receiver
  the checker could not type completes the members of a declared type when
  the receiver matches exactly one type's name case-insensitively (the
  one "did you mean this type" guess worth making); any other receiver
  keeps the pinned general-list answer. An extern's hover — declaration
  and call site — carries the host-provided marker naming the
  `(module, field)` pair it imports and the `rho run --extern ns=shim.mjs`
  binding, and the call-site completion's declaration rank is pinned.
  LSP suite 347 -> 354.
- The language server's insertion and naming surface closes the editor
  gaps: a generic type completed in a type position arrives as its whole
  bracket form — `Array[${1:T}]$0`, `Map[${1:K}, ${2:V}]$0`, a generic
  user struct's own parameter names riding the template — with the cursor
  walking the parameter holes, because a bare `Array` in an annotation is
  not a type yet and rho has no call-site type arguments to mend it with
  (value positions keep their `Array.new()` and struct-literal sugars).
  The naming law's camelCase half gains its own lint, the server's W0203:
  a declared function, method, parameter or local binding whose name
  starts uppercase (`fn Double`, `let Total`) — the shape the checker's
  W0201 does not name — warns once per declaration with the suggested
  spelling in the message and a rename quick fix that applies across the
  file into a compiling program (single-letter names, `self` and the
  discard `_` allowed; the underscore shapes and the PascalCase type law
  stay W0201's, so no declaration is double-reported). The impl-block
  action and the quick-fix surface are verified end-to-end in a real VS
  Code by the smoke harness (the implement action applies its stub, the
  renames land, the programs compile clean). spec/style.md gains the
  enforcement sentence and the diagnostic-code allocation: blocks per
  phase, append-only per family, no gaps, census-tested.
  LSP suite 354 -> 379.
- **std/regex: linear-time regular expressions** — the standard library
  gains a regular-expression engine written in pure rho: a pattern
  compiles to a Thompson NFA and matching simulates the live-state set
  per input byte (a Pike VM with generation-stamp scratch reuse), so
  match time is O(pattern × input) always — the engine cannot
  backtrack, and everything that needs backtracking is refused at
  compile time with positioned `RegexErr` diagnostics naming the law:
  backreferences `\1`..`\9`, lookaround `(?=`/`(?!`/`(?<=`/`(?<!`,
  word-boundary `\b`/`\B`, hex `\x`/`\u` escapes, named groups, inline
  flags. Character classes, anchors, greedy and lazy repetition, the
  `\f \v \a \0` control escapes (they compiled but had never run —
  order-sensitive boolean vectors close that), and the
  split-keeps-trailing-empties law (documented, unlike JS
  `String.split`) are pinned by a 50-vector driver asserted against a
  host-RegExp oracle. The linear-time claim carries its measurement:
  the killer `(a+)+$` over 30 `a`'s + `b` scans in ~23 µs (answers
  false, correctly), `findAll` over 10,000 characters ~11.8 ms, with
  generous suite bounds asserting the killer stays false and the
  compile stays cheap (~20 µs). The unit joins the versions table as
  row 37 at 1.0.0 (spec/versions.md's count moved with it), example 66
  filters log lines with it, four claimcheck probes pin the pipeline
  leak-free, and the site's 37 unit pages carry it.
- **The CLI's developer-experience round** — `rho test` gains
  `--filter <name>` (repeatable, OR semantics, an "N filtered out"
  line in the tally, and exit 1 with a named error when nothing
  matches — a typo can never produce an empty green run) and `-q`
  (quiet: verdict lines only, nothing at all when everything passes).
  `rho fmt` gains `--diff` (a unified diff of the would-be formatting,
  the file untouched, exit 1) and accepts `--check --diff` together —
  the diff on stderr, the verdict and summary on stdout, nothing
  written — and the diff replays exactly, pinned by applying it.
  `rho check` stops hiding errors after the first: every file's
  diagnostics print (roots before imports), then a per-file tally
  closes the run (`4 errors in 2 files:` with the counts);
  `--diagnostics json` keeps stdout a pure JSON array with the tally
  suppressed. And `rho new <dir>` scaffolds a runnable minimal project
  — manifest, README, main, a smoke test, .gitignore — verified green
  out of the box through run, test, check, fmt --check, build and
  package. cli suite 356 → 385.
- The dead-code and legacy audit of record — every deletion carries
  its proof, and nothing reddened. The parser's set-path defensive
  arm goes: the literal scan can promise a set only for a depth-0
  comma, and if the scan ever lied the rewind path now fails loudly
  instead of answering an empty map (the routing battery pins every
  promised and refused shape; the fuzzer's collection literals ride
  the same grammar). The wasm scanner's `v128.const`/`i8x16.shuffle`
  skip arms go: the emitter's whole 0xFD vocabulary is enumerated and
  swept over the maximal SIMD surface's emitted bodies — neither
  opcode ever occurs, the independent decoder still knows both shapes
  to name an offender, and the stale lane-form pin in the same
  comment was corrected 27..34 → 21..34 against the opcode table.
  Seven orphaned barrel re-exports leave the compiler's index (each
  word-boundary-grep-proven consumer-free outside its defining
  module, each still exported at home for its internal callers; nine
  grep false-orphans were re-checked and kept). Kept deliberately,
  with their proofs: the emitter's `binOpOpcode` default arms (the
  compile-time trap is the loud failure mode; the fallback matrix pins
  the checker refusing every default route and every accepted pair
  compiling) and the CLI's no-rho_abi branches (unreachable on the
  CLI's own output, pinned over the emptiest modules; they implement
  the documented foreign-bytes contract). Zero TODO/FIXME/XXX/HACK
  markers remain in any source — todo.md rows are the only allowed
  home — and README's stale per-unit line counts were re-verified
  against `wc -l` (math and bits had drifted).
- **The playground sheds its clutter** — the page's bottom help block
  is deleted outright (nothing replaces it — the redundant helper text
  the page kept explaining itself in is gone), and the editor gains
  the affordances that used to be toolbar buttons: a right-click
  context menu (Format, Rename — built at the caret, so
  right-clicking a symbol targets it) and a hover toolbar over the
  editor's top-right (Format, Run; hidden when idle, so it takes no
  Tab stop). Rename is the F2 shortcut and the context menu only —
  its button is gone; exactly one Run button remains (the exports
  panel's per-row buttons are relabeled Call — they call one export
  with arguments, not the program); the example selector moves above
  the file list as a labeled picker row (measured picker y=83 < file
  list y=158 desktop, 69 < 144 phone); the action bar shrinks to
  Run + Download .wasm; the chords live in the menu kbd hints and
  tooltips. Verified by 22 live-DOM checks against the built site
  (hint count 0, Run-labeled buttons == 1, F2 renaming observed
  end to end, hover-Format actually reformatting) plus the rewritten
  layout pins; the zh strings mirror every change (the exports Call
  label included).
- **The optimizer learns the full constant-trip unroll — fir now beats
  the Rust reference** — a counting loop whose trip count is a
  compile-time constant (a write-once local bound proven to precede
  the loop through the ancestor chain, or an inline literal) is
  rewritten as straight-line body copies: one counter const + one body
  copy per trip value, fresh temps per copy, one store of the exact
  exit value. Guards keep it sane (trip 2..64, body ≤ 512 IR
  instructions, ≤ 8 unrolls per function) and the existing 2x rewrite
  stays for runtime bounds. On top: an element site whose index
  resolves to a write-once constant folds its whole address into the
  memarg offset (checked sites keep the index for the check/trap
  record; negative and oversized folds refuse), and f32 bits riding
  word slots emit direct `f32.load`/`f32.store` instead of
  reinterpret + access pairs. The fir kernel measures 27.76 ms →
  **12.6 ms** (rho/rust 1.23 → **0.59**) with checksums bit-identical;
  two real bugs fell out of the work: the IR walk's path-restore
  sentinel was pushed after the child frames, so it popped first and
  truncated the ancestor path before any nested loop was visited — the
  full unroll silently degraded to the 2x path for every nested loop
  (the stack-order law is stated where it bites, and white-box IR-shape
  pins fail if a nested constant-trip loop degrades again, since the
  runtime output alone cannot distinguish the two paths); and the
  value structs' new `groupInit`/`groupGet`/`groupSet` shapes were
  not remapped by the unroller's clone, so a counter riding a member
  slot survived unsubstituted in copies 2..n. The bench baseline
  honestly re-states the landing facts: fir bytes 4953 → 6787 (the
  kept trade of the straight-line 32-tap MAC — performance first,
  bytes are not chased) and the fir walls carry their load note (the
  quiet-machine re-take stays owed).
- **The std reference pages become real documentation** — every unit
  page (`/std/<unit>`, one per unit, still 100% generated by the real
  `rho doc` pipeline) now renders each pub fn's real signature with its
  SOURCE parameter names and result type through the site's
  lexer-driven highlighter, doc comments as real rendering (backtick
  code spans become `<code>`, paragraph breaks preserved instead of
  collapsed), and each unit's version parsed from the `// version:`
  line the versions table pins — surfaced in the page head and every
  index card. Deep linking lands: a per-item `#` anchor beside every
  signature, a two-level sticky toc (sections, then one link per
  fn/type/impl; a strip on phone), anchors that land right
  (`/std/sort/#fn-sortBy` verified scrolling); impl anchor ids are
  name-derived, not positional. The search index gains one entry per
  documented item (503 fns, 58 types, 2 impls). The index page groups
  the unit cards into 7 bilingual labeled sections with unmapped units
  falling into a trailing More group, so a new unit slots in without
  touching the tables. And the prose goes honest: the stale spelled
  counts die from the ledes — the cards are the count, so a new unit
  can no longer stale the prose (37 lives on the cards and in the
  versions table); lede trims with zh twins in lockstep. Verified by
  78 numeric DOM checks over the built site (503 fns across all unit
  pages, every toc link resolving, zero GitHub/off-site links in
  `<main>` anywhere on the std pages).
- The documentation gets the profiles round and the list-item census —
  every claim in the guide's build-profiles stop verified against the
  code and through the real CLI (the precedence chain proven live
  including a flag beating a spelled profile key, the cross-layer
  fixed-memory × max-pages refusal, `--profile compat` failing E0213
  at every SIMD call site including imported std units, the vite
  plugin's browserslist preferences), and TWO real discrepancies fixed
  in `rho build --help`: the build-options paragraph listed `[build]`'s
  keys without `simd` and `debug` (both parse; a live `[build]
  simd = false / debug = true` build succeeds), and the profiles
  paragraph claimed profiles carry "the same keys as [build] plus simd
  and debug" — they carry the same 9 keys, corrected. README gains the
  Build profiles section (worked example, precedence chain, rejection
  table, engine cutoffs, browserslist auto-config). The prose census
  extends to solid list items (the previous round tracked paragraphs
  only): 8 over-length blocks split at existing seams into 17 siblings,
  every fact kept, zh twins moved sentence-for-sentence — including
  the d.ts docs' 199-word `--dts` bullet (now 70 + 67 + 62); the spec
  page ends with zero paragraphs and zero solid list items over 90
  words.
- **Written in rho: a LaTeX-math typesetter — the large-project proof,
  with the honest usability survey** — `showcase/mathpaper/` is 2,477
  lines of pure rho that parses a LaTeX-math subset, lays it out on a
  metrics-driven box model, and renders stroke-path SVG. The glyph set
  (52 latin roman + sheared-italic twins, 10 digits, 21 greek, 19
  operators/brackets) is built from segments, arcs, beziers and
  Catmull-Rom splines with metrics derived from the ink itself, never
  a table; the parser refuses every malformed source at a positioned
  offset; layout pins its laws numerically (fraction height = numH +
  denH + ruleT + 2·pad exactly, sup baseline = base ascent, the TeX
  class-spacing table with binary demotion so `a=-b` reads `=` applied
  to `(-b)`), and the emitter's fixed 2-decimal formatter makes the
  golden `E = mc^2` SVG byte-stable across compiles — no `<text>`
  ever. The landing page gains a showcase section rendering SIX
  formulas at build time through the real pipeline (the build FAILS on
  drift; a site pin re-runs the typesetter at test time and demands
  the cards match a fresh render byte-for-byte), theming both ways on
  `currentColor`, EN + zh. THE SURVEY is the deliverable the bar was
  really asking for — 8 ranked findings with file:line
  evidence: the formatter prints `'\0'` as a RAW NUL byte
  (fmt-of-fmt-stable, so the fuzz cannot see it; mathpaper's own source
  grew NULs during a fmt pass), `return` cannot be a match arm's body,
  there is no divergence-typed loop (`loop` parses as an identifier;
  `while true` owes an unreachable tail return — mathpaper restructured
  to tail recursion), no top-level constants (16 zero-arg fns stand in
  for 16 constants, the same wall `math::pi()` hit), single-line `if`
  expressions never survive the formatter at any width, `pub` on
  types means three things by position, std/text's char predicates
  take `i32` not `char`, and std/fmt nearly provides the
  fixed-decimal `-0`-snapping emitters need. The positive notes are
  recorded too: `?` + `mapErr` kept the parser flat, struct update
  and `let mut` field writes both carried their weight, and
  formatter-clean-by-default held all 2,477 lines. Three claimcheck
  probes (pipeline law, golden bytes, site formulas) all leak-free;
  tools 501/0, showcase 6/0, site 117/117.
- **The owed walls re-take, taken honestly — and fir's win confirmed** —
  every kernel re-measured by the real harness (best of 5, checksums
  bit-identical across all 24 fields, per-kernel load notes recorded;
  the < 1.5 quiet window never came, the run states its load 10.4–10.8
  per entry). The verdict that matters: fir's 12.6 ms REPRODUCED EXACTLY
  in a third independent load band — best-of-5 catches quiet
  micro-windows, so the short kernel reproduces while the
  seconds-long kernels inflate 5–15% on BOTH sides with ratios stable —
  **fir runs at 0.57x of Rust** since the constant-trip unroll, fnv at
  0.66x after the presize landing; all four kernels meet the 1.5x law
  and the release gate's perf-record leg verified PASS by running.
  The fresh run also corrected three stale records: fir's entry had
  been partially hand-merged (first-call 49.66 →
  13.39, pages 685 → 257, the foreign legs now the landed reality);
  fnv's entry predated the presize landing entirely (bytes 4,508 →
  4,788, pages 45 → 17, 1.43 ms even under load 10); and the
  committed `lab/rust/prebuilt/lab-kernels.wasm` was stale against the
  committed lib.rs — supposedly local-only profiling exports had
  ridden its commit (the mtime guard cannot
  catch this after checkout; refreshed, byte-identical to a fresh
  build). spec/release-gates.md's readiness prose now tracks the
  record instead of calling fir "over the law". Owed onward, stated:
  the truly-quiet re-run for mandel/luma's absolute walls.
- The playground's media view. A run whose captured stdout begins with a
  PPM (P6) or PGM (P5) header renders as a picture on a canvas — the
  header parsed per the spec (whitespace and comments between tokens,
  any maxval, 8- and 16-bit samples), the raster rebuilt into RGBA
  client-side — and a run beginning with a RIFF/WAVE header gets a
  native audio player over the bytes. Detection keys on the output
  format alone, never on a particular example; anything else, or a
  header that breaks after the magic, keeps the plain text view
  silently. The byte route a rho program writes binary through is the
  `byte as char` cast, whose Latin-1 characters the page's UTF-8 decode
  hands back one to one; a picture larger than 16 megapixels is
  subsampled at parse time (the full buffer never exists) and the
  caption says so. Gallery example 46-picture-ppm prints one; the site
  browser tests drive a high-byte PPM (pixel-exact readback) and a
  `std/wav` sound end to end.
  The stdin half of that loop: **Load file** beside the program input
  (or a drop onto the strip) feeds a visitor's own image or audio file
  to the program through stdin — as base64 text wrapped at 76 columns
  per line, because rho 0.1's stdin is a text law (`readLine()` strips
  the carriage return of a CRLF pair and cannot tell an empty line from
  end of input, so raw bytes would not survive) — and the program
  decodes the lines back with `std/base64`. The strip's mode hint names
  which half is live (typed text, or the loaded file's name, size and
  magic-byte kind — the sniff is a display hint only, the program alone
  decides what the bytes are), files over the 2 MiB cap refuse with the
  reason in the status line, and Clear hands stdin back to the
  textarea. Gallery examples 50-image-from-stdin (a PNG or binary PPM
  decoded by `std/image`, grayed, emitted as the PPM the canvas
  renders) and 51-audio-from-stdin (a WAV read by `std/wav`, halved by
  `std/audio`'s gain, re-encoded for the player) close the loop. The
  transport's tests ride every byte value 0x00..0xFF through
  `std/base64` pinned by CRC-32, prove bytes 0x80..0xFF through the
  worker boundary intact, and the browser tests drive a loaded PNG onto
  the canvas and a loaded WAV into the player end to end.
- **The host clock, and a benchmark harness on it** — rho programs can finally
  tell time. `std/clock` is the unit `std/time`'s header promised: two externs
  under the new `rho_clock` namespace — `monotonicMs` and `wallEpochMs`, both
  f64 milliseconds (monotonic from a process-wide origin of no meaning, wall
  from the Unix epoch) — wrapped as typed values: `Instant` (`now`,
  `atMs`, `betweenMs`/`sinceMs`/`since` with the exact f64 antisymmetry law),
  `epochMs`/`epochSeconds` (floored seconds, exact through 2^53), `toDuration`
  into std/time's canonical `Duration`, and `nowRfc3339`/`epochRfc3339`
  stamping through std/time's formatter (seconds floored at the epoch
  boundary, the fraction only when nonzero). `std/bench` builds the harness
  on that reading: `bench(name, iters, body)` runs a closure in five batches
  (benchBatches spells the count, counts below 1 clamp to 1) timed one
  monotonic pair per batch, and answers `minMs`/`medianMs` (lower median)/
  `totalMs` plus `nsPerOpMin`/`nsPerOpMedian` and a one-line `summarize` —
  measurement only, never an asserted timing. The hosts provide the pair:
  `rho run` carries the built-in `rho_clock` group by default
  (`performance.now()`/`Date.now()`, one definition shared with the browser —
  `rhoClockImports`/`rhoClockGroupFor` in `@play-rho/compiler`, which the
  site's run paths bind for exactly the modules that declare it) and
  `--extern rho_clock=<module.mjs>` replaces it wholesale; a host without the
  pair fails at instantiate naming `rho_clock.*` (the CLI's shortfall line
  names the built-in as the only extern surface it carries on its own), and
  `rho run --wasmtime` refuses a clock-reading module up front with the pairs
  named. The purity law holds end to end: only a reachable clock extern puts
  `rho_clock` in the import section — non-clock programs keep running on
  plain wasmtime, node:wasi and the empty browser shim. The driver
  (`std/tests/clock_api.rho`) pins every machine-independent law (monotone
  order, exact antisymmetry, duration truncation and sign, wall sanity floor,
  epoch-boundary RFC vectors, bench stat ordering, clamped counts, exact
  ns/op on a reconstructed result) and leak-checks the run; gallery example
  46-clock-bench drives the harness with only deterministic lines pinned.
- **SIMD** — the language's first vector capability. A new primitive type
  `V128` (a pure 16-byte value like `f64`, never on the heap) reaches the
  whole pipeline: splat constructors, the f32x4 arithmetic family
  (add/sub/mul/div/min/max/abs/neg/sqrt with the wasm zero/NaN law),
  i32x4 add/sub/mul and the lane-blind and/or/xor, `f32x4ExtractLane`/
  `f32x4ReplaceLane` with compile-time literal lanes, and 4-lane window
  load/store over `Array[f32]`, `Array[i32]` and `Bytes` (plus `+Unchecked`
  spellings for hot loops whose bounds the compiler cannot prove). Every
  op lowers to one wasm instruction — zero runtime calls — and every heap
  or JS-boundary placement (containers, struct fields, enum payloads,
  extern/export signatures, print) refuses loudly at compile time. Hosts
  feature-detect before instantiate (`RhoSimdUnsupported` names itself on
  v128-less engines). The `std/simd` unit wraps all 28 ops as total
  one-liner functions; a provisional A/B (same process, contended machine)
  ran a FIR tap loop 3.2–3.4x faster than its scalar twin through the
  Unchecked windows, with the scalar twin's checksum oracle-verified and
  the reassociated fp order pinned separately. Four leak/trap probes pin
  the value-type law, and the same v128 bytes run under `rho run` and
  `rho run --wasmtime` (wasmtime 40) identically.
- `std/nn` — the training half of the neural-network unit. The losses
  pair with their gradients (`mseGrad`, `softmaxCrossEntropy` with the
  row-stable log-sum-exp form and exact 0 / ln 2 / 2000 endpoints, plus
  `softmaxCrossEntropyGrad`), the backward primitives mirror the forward
  ops one to one (`denseBackward` answers dW, db and dX; `conv2dBackward`
  answers the transpose-correlation kernel gradient and the input
  gradient under the stated full-convolution padding law;
  `maxpool2x2Backward` routes each window's gradient to its max's
  first-index position), and the optimizers carry their state as values
  the way `std/random`'s streams do (`sgdStep`, `sgdMomentumStep`,
  `adamStep` with bias-corrected moments and the epsilon outside the
  square root; a `BadParams` error class covers out-of-domain
  hyperparameters). `trainLoop` runs a full-batch epoch closure and
  answers the loss trajectory's endpoints. Every op allocates fresh
  outputs and never touches its arguments; the driver
  (`std/tests/nn_train.rho`) verifies every gradient two ways — naive
  reference twins AND finite differences of the pinned losses — and
  trains a seeded XOR MLP from `heInit` to convergence with the loss
  trajectory, the predictions and the replay pinned. Gallery example
  45-nn-train drives the same walk in 800 epochs.
- `std/audio` — the audio-processing layer over `std/wav` and `std/dsp`,
  one unit, zero duplicated parsing or transforms. A `Clip` carries
  interleaved f32 samples in [-1, 1] plus the rate and channel count;
  `mix`/`mixInto` sum with the stated clip law, `toMono`/`toStereo`/
  `interleave`/`deinterleave` restructure, `applyGain`/`normalize` shape
  the level, `fadeIn`/`fadeOut` (linear and exponential, exact endpoints)
  and `applyAdsr` shape the envelope, `rms`/`dbfs`/`peak` meter,
  `resample` is linear interpolation with the stated quality law,
  `sine`/`square`/`saw`/`triangle` generate absolute-index (phase-stable)
  tones, `echo` (four clamped feedback taps, the length law is the input
  plus four delay-length tails) and `softClip` (tanh) process, and
  `fromWav`/`toWav`/`toWavSamples` bridge to the i32 lane while
  `spectrum` rides dsp's FFT. Every function answers `AudioErr`
  (EmptyBuffer, RateMismatch, BadParams, in that stated order) and never
  panics; the driver pins exact fade endpoints, the hand-computed 2:1
  resample, the echo impulse against powers of two, and every error path.
  Gallery example 44-audio-chain sounds a tone, fades it, echoes it,
  normalizes it and reads the level back in dBFS.
- The composite boundary cells of the value-mapping table (rho_abi v5: the
  VALUE encoding grew recursive shape records, so the format version moved;
  a pre-bump module still refuses loudly with `RhoAbiMismatch`). Structs
  cross as plain JS objects, field by field, nested included; enums as their
  variant name string when payload-less, a `{ tag, f0, ... }` object when
  not; `Option[T]` as `T | null`; `Result[T, E]` as the Ok value or a thrown
  `RhoError` carrying the converted Err payload (a parameter's Err arm hands
  the class back). Composite-bearing exports carry `rho_abi_alloc_obj(size,
  tag)`; the section records each shape (name, size, type tag, fields and
  variants with absolute offsets), the glue validates every argument
  recursively — a wrong call is a TypeError naming the parameter and the
  field path, never a trap — and the generated .d.ts spells interfaces,
  discriminated unions, `| null` and `@throws` docs that compile under
  `tsc --strict` with no `any`. Nested Results and `Option[Option[T]]` stay
  outside the boundary (the arms would collide); externs keep the flat
  scalar/buffer set. Round-trip tests per cell drive the raw protocol and
  the glue; demo/interop/js-caller exercises the cells end to end under strict.
- `std/nn` — neural-network operators over row-major f32 matrices, the
  compute story next to the media units. matmul in the cache-friendly
  i-k-j order (plus a bit-identical blocked twin), transpose, the
  elementwise family, sigmoid, tanh and row-stable softmax (the
  max subtraction keeps 1000 and -1000 logits finite), argmax/sum/mean/
  mse, the dense layer with the bias added after the product sum, k x k
  conv2d in valid and same padding (the ML unflipped kernel) and the 2x2
  max pool, and seeded xavier/he init through std/random's state-passing
  streams. Every fallible call answers `Result[_, NnErr]`
  (ShapeMismatch/Empty/BadKernel), every op allocates a fresh output,
  and the differential driver pins matmul, conv2d and the rest
  bit-exactly against naive references written in the test itself —
  three claimcheck probes drive it leak-free. The gallery's 43-mlp-xor
  runs a two-sigmoid MLP with trained-style saturated weights through
  the forward pass and answers XOR on all four inputs.
- `std/dsp` and `std/video` — media analysis in pure rho, next to the
  wav and image units. `std/dsp` is audio signal processing over
  Array[f64]: the iterative radix-2 Cooley-Tukey FFT and its inverse (two
  parallel re/im arrays, transformed in place, a non-power-of-two length
  or a re/im mismatch answered before any element is touched), the
  symmetric Hann window, magnitude spectra, the direct O(n*m)
  convolution, and the RBJ audio-EQ-cookbook low-pass and high-pass
  biquads in the documented a0-normalized coefficient form (cutoff
  strictly inside (0, Fs/2), positive q, direct form I with zero initial
  state). `std/video` decodes the y4m raw-video container for analysis
  over its accepted subset — C420, C420mpeg2 and Cmono, exactly one F
  frame rate, I and A accepted, X extensions skipped, anything else a
  positioned `Y4mErr` answered before any decode — and copies per-frame
  Y/U/V planes, computes per-plane mean luma, and scores motion as the
  mean absolute luma difference averaged over consecutive frame pairs.
  Both drivers pin every stdout line through the real pipeline (the
  dsp suite: a bin-centered sine peaking at bin 64 and its mirror,
  Parseval's identity, the fft->ifft round trip, the convolution against
  a naive double loop, the biquads' impulse and frequency-response
  sanity; the video suite synthesizes every y4m byte in the driver — no
  binary fixtures — and pins the planes, the moving-bar analysis numbers
  and every error path), and claimcheck probes drive both drivers
  leak-free. Two gallery examples showcase them: 41-audio-spectrum (a
  wav written and decoded back, windowed, transformed, its tone landing
  on bin 32) and 42-video-motion (a three-frame y4m clip built byte by
  byte, mean luma 43.375 per frame, motion score 54.75).
- First-class std imports, and extension-less imports generally. The
  toolchain's standard library is an ordinary dependency named `std`: every
  host (the CLI, the language server, the playground, the site) registers a
  builtin dependency `std` whose root is the std directory the installed
  package ships, so `import "std/json";` resolves there the same way
  `geom/vec.rho` routes into a manifest dependency — and an explicit
  `[dependencies] std = …` in the project's own rho.toml still overrides it
  with a vendored copy. Imports are extension-less now: candidates are the
  importing file's directory, then the named dependency's root, and at each
  location the exact path first, then the path with `.rho` appended —
  `import "std/json";` and `import "std/json.rho";` name the same file, and
  an import several candidates answer is E0212 naming every answer while
  E0211 names what the candidate law tried. The compiler itself has no
  std-specific code: routing is the same first-segment law as any
  dependency. The CLI ships the std units beside its dist output (the pack
  test installs both real tarballs into an isolated prefix and runs an
  installed `import "std/json";` program with no repo on the path), the LSP
  reuses the CLI's helper so editor and build resolve identically, and the
  examples, the README block and the `rho init` scaffold use the new
  spelling.
- The website playground fetches the std units a visitor's own imports name.
  Until now only an example open (or a docs card) loaded the units its
  imports needed; a program the visitor typed themselves got an unresolved
  import even for a unit the library carries. Run and the keystroke check
  now run a prepare step first: every tab is scanned for std-spelled
  imports, each missing unit (and, transitively, the units it imports)
  loads through the shared std-unit mapping into the project's file map, a
  fetched unit joins the tab strip, and the compile — always the project
  path once the source declares an import — resolves them. The build ships
  every unit beside the site assets, not only the ones the pages' cards
  name. A unit that fails to load is a readable error line over its import
  statement (the compiler's own unresolved-import line sits beside it),
  never a crash; the fetch cache makes the repeated keystroke checks free.
- Collection literals: `[a, b, ...]` builds an `Array[T]`, `{k: v, ...}` a
  `Map[K, V]`, and `{a, b, ...}` a `Set[T]`, in every expression position
  (arguments, returns, right-hand sides, `if` conditions — a leading `[`
  cannot start any other expression, so it is never ambiguous). The element
  type comes from the context when one is written, otherwise from the first
  element; the rest must match it (no heterogeneous fallback). `{}` is the
  empty map (under an expectation it takes that `Map[K, V]`); the empty set
  is `Set.new()`, and a one-element set keeps its trailing comma (`{ x, }`)
  so the braces cannot read as a block. A `{` that leads a statement keeps
  its block meaning — statements, labels and a tail — and a match arm body's
  braces stay a block too (`None => {}` is unchanged). Lowering is exactly
  the builtin sequence (`array_new` + `push`, `map_new` + `set`,
  `set_new` + `add`, one per written element in order), so the literals ride
  the same reference-counting discipline as the calls they stand for — the
  compiled insert logic is byte-identical to the equivalent builtin sequence,
  and every literal shape ends its program at zero live objects.
- Constructor sugar on the builtin collection type names: `Array.new()`,
  `Map.new()`, `Set.new()` and `Bytes.new()` resolve to the same zero-arg
  builtins the bare spellings name (`array_new()` and friends, which remain
  valid). Element/key/value types come from the context's expected type, with
  the same `i32` defaults the bare builtins fall back to — rho has no
  call-site type arguments, so there is no turbofish form; annotate the
  binding or let a parameter position carry the types. The sugar applies
  only when the receiver names no local: a variable shadowing a type name
  keeps its meaning.
- Deferred initialization: `let x: T;` declares a binding without a value.
  The first plain assignment initializes it — exactly one on a non-`mut`
  binding (a second is the ordinary immutable error), any number on a
  `let mut` one — and every read before it is a compile error under the
  standard conservative definite-assignment rules: an assignment in one `if`
  branch leaves the binding unassigned at the join unless both branches
  assign it, a loop body's assignment never survives the loop, a compound
  assignment is a read (not an initialization), and capturing the binding in
  a closure before its assignment is the same use error. Unreadable-when-
  unassigned means a null slot never flows into an RC path, and the
  scope-exit release handles the never-assigned case soundly (dropping null
  is a no-op). The annotation is required, and only a simple named binding
  defers — a destructuring pattern is rejected with the rule named.
- `Bytes.new(n)` preallocates: a fresh buffer with length 0 whose data area
  is sized for `n` bytes, so the next `n` appends never reallocate (growth
  still doubles, now from `n`). Counts below the plain form's 8-byte starter
  — including zero and negatives — clamp to that starter, so the growth and
  free-list behavior stay exactly `bytes_new()`'s. The reservation shows in
  peak memory, not in any rho-visible surface (pinned by a memory-pages
  probe).
- Bytes element write: `b.set(i, v)` and the free `bytes_set(b, i, v)`
  (with the `b[i] = v` sugar and its compound forms) overwrite one byte of a
  buffer in place — bounds-checked like every access, with the whole `b[i]`
  expression as the trap-record site, storing the value's low eight bits the
  same store `push` writes with (a compound form wraps at the byte edge). The
  write rides the exact element-access machinery the read had: inlined at
  every call site, hoistable, strength-reducible, and renamed to its
  `_unchecked` twin where the range proofs hold. Map `set` on a key the table
  already holds is now a documented law, not an accident: the entry updates
  in place — the slot keeps its key and its position in the iteration order,
  the replaced value is released exactly once, and a pair taken out before
  the update keeps the old value readable.
- The Bytes escape hatch mirrors Array's exactly: `b.setUnchecked(i, v)` joins
  `b.getUnchecked(i)` as the explicit spelling of the unchecked write the range
  analysis produces on its own — the same shape as `b.set(i, v)` with the same
  value law (an i32 stores its low eight bits, a `byte` rides masked), no check
  emitted, and out-of-range undefined within the sandbox, documented exactly as
  the Array pair's contract is. The unchecked store refuses the loop-invariant
  header hoist for its whole loop, like the Array spelling does, and the
  language server now completes the unchecked pair on both receivers.
- The std dedup set — helpers the demo tools and std units had been
  hand-rolling privately become the published API, each with its twins
  deleted and its pins extended: `text::utf8Width` (the query half of
  `utf8Push`'s encoding law, pinned beside it with a `same=1` no-drift
  verdict per boundary code point), `text::utf8Push` (one code point's
  exact bytes, width returned), `bytesio::bomSkip` (both BOM forms
  `read_line` leaves; csv, ini and the demo source reader now share it),
  `bytesio::peek` (the byte at i, −1 past end — bytesio's no-trap law
  means a negative index answers −1 where the old twins trapped), the
  published `hex::digitVal`/`hex::digitChar` (csv's and ini's escape
  writers, hash's formatters and rholex now share them), and
  `text::isAsciiDigit`/`isAsciiHex`/`isAsciiWhitespace` — the whitespace
  law is deliberately the FOUR-character JSON/lexer layout set, not the
  six-character trim rule (`\v`/`\f` stay trim-only), and json's private
  `hexVal` keeps its own contract (its callers pre-check, so it has no
  −1 answer).
- `@play-rho/vite-plugin`: import `.rho` files directly in a vite app.
  Every `.rho` import compiles during the build with the same project
  resolution the CLI uses (multi-file programs and path dependencies
  included), the wasm binary ships as a build asset, and the import resolves
  to generated ES-module glue — the CLI's own `rho build --web` glue, with
  WASI shims built for exactly the declared import subset and the
  rich-extern wrappers — instantiated once at import time (nothing runs at
  import), exporting one function per `pub fn` plus `main`, `liveObjects`
  and `setWrite` (output lands on stdout/console, reroutable). Host
  functions for `extern` declarations come from one module configured once
  (`rhoPlugin({ externs: "./src/rho-env" })`, default export typed by the
  generated `RhoImports` interface); a module declaring externs without the
  configuration is a build error naming the pair. A `.d.ts` is written
  beside each `.rho` source from the module's `rho_abi` section, so
  `import { twice } from "./app.rho"` type-checks with no editor plugin.
  Compile errors surface as vite errors with file, span and a caret
  snippet. The interop page gained the app story (vite.config, the
  externs host, the generated declarations, and a plain-Node
  `instantiateRho` alternative), every snippet compiled and executed by the
  site tests.
- The vite plugin ships a browser E2E suite: a `vite build` of the
  fixtures served over HTTP, driven in headless Chrome — wasm fetched by
  its build URL, branch unreachable from Node; skipped visibly with no
  browser.
- Indexing sugar: `a[i]` reads and `a[i] = v` writes over `Array` and
  `Bytes` — compound assignments included — lowering to exactly what
  `.get`/`.set` carry, with the whole index expression as the trap-record
  site. A label before a loop (`outer: while ...`) lets `break outer;` /
  `continue outer;` target it from any depth inside; labels are
  function-scoped, must be unique among the enclosing loops, never cross a
  closure boundary, and lower entirely in the frontend (flag locals and
  region guards, re-entry safe). `for i, v in items` binds the element's
  0-based position as a fresh immutable `i32` alongside the element
  (collection iterables only; it composes with pair destructuring,
  `for i, (k, v) in m`).
- The std completions: wrapping and saturating add/sub/mul for both integer
  widths, a binary search over sorted arrays, `indexOfFrom` and `count` over
  text, the hyperbolic family with ulp-bounded `expm1`, and an exact `fmod`
  built on integer significands.
- Path dependencies in a project manifest: `[dependencies]` names a vendored
  project by bare relative path and an import's first segment routes through
  it — `import "geom/vec.rho"` resolves under the dependency root after the
  importing file's own directory, under an exactly-one law that names both
  candidates on ambiguity and never reaches into a dependency bare-named.
  Each project's table routes only its own files, dependencies nest with
  their own manifests, the graph is acyclic by construction, and
  `rho package` mirrors the used dependency sources at project-relative
  paths with each reached dependency's manifest. The language server gains a
  strict manifest scanner with a drift test pinning its agreement with the
  CLI loader; definition, hover and diagnostics cross the dependency
  boundary.
- `extern` declarations now take the rich boundary set the exports take:
  `string`, `Bytes` and `Array[byte]` cross an import as ONE wasm i32 — the
  heap object's pointer, its length in the object header at +12. A rich
  parameter is a BORROW: the calling rho code keeps ownership, the host reads
  the bytes for the call only, and the module's own reference counting
  releases the object afterwards (no wrapper, no alloc, no release on the
  extern path). A rich result is a pointer the host allocated by calling the
  module's exported `rho_abi_alloc(len, kind)` first — the module takes it
  owned at strong RC 1 and releases it like anything else — so a module whose
  reachable externs carry rich values exports the same alloc/free pair a
  rich-exporting module does. Zero is the allocation-failure report: the call
  site checks a rich result for 0 and traps with a new kind-6 trap record
  naming the call site's source offset (a scalar 0 result is an ordinary
  value, never checked; the record lives in ir.ts as `TRAP_KIND_EXTERN`).
  The signature rules collapse onto the one shared boundary table
  (`boundaryAbiValue`): exports and externs accept exactly the same set
  (scalars plus the rich kinds), so the two surfaces cannot drift; anything
  past it (structs, tuples, `Result`, wider arrays) stays rejected, and
  closure/fn-typed parameters are unspellable in a param list at parse level.
  The `rho_abi` section records the import surface too — one entry per
  reachable extern keyed by the (module, field) pair under the same
  value-kind encoding the exports use — bumping the ABI version to 4. The
  raw `.d.ts` gains a `RhoImports` interface under the pointer law (a rich
  value is `number`); the web glue WRAPS rich externs instead of passing
  them through: a rich parameter arrives decoded (a JS string, or a live
  `Uint8Array` view over module memory borrowed for the call only), a rich
  result may be a JS string/`Uint8Array` the wrapper allocates through the
  module's own allocator — or null, which crosses as 0 and traps with the
  kind-6 record — and anything else raises `TypeError` naming the import; a
  bool cell converts between the JS boolean and its wasm i32 (strictly), and
  the glue's `.d.ts` spells the imports as a typed `RhoImports` interface
  with `| null` on rich results.
- A declared npm surface for `@play-rho/cli` ahead of publication: the
  package gains an `exports` map with two subpaths — `@play-rho/cli/glue`
  (the `rho build --web` glue and its declarations generators:
  `generateGlue`, `generateGlueDeclarations` with their option/result types)
  and `@play-rho/cli/manifest` (the project loader: `loadManifest`,
  `entryPath`, `loadDependencyScopes`, the manifest types and
  `ManifestError`) — mirroring the compiler's `types`/`import` conditions.
  The CLI itself stays a bin, not a library entry (the package root is
  deliberately undeclared: importing it would run the command), and the
  deep `dist/` paths keep working inside the monorepo, where tools import
  them by relative path. The first external-style consumer — the vite
  plugin, and the site build with it — moves off `@play-rho/cli/dist/glue.js`
  onto the declared specifier.
- The glue's import-side type spelling lives in one place:
  `rhoValueTsType` (the compiler's boundary-to-TypeScript row) takes a
  `"glue-import"` flavor that unions `| null` onto a rich result — the
  allocation-failure report the glue's wrapper crosses as 0 — while
  parameters (borrowed, never null) and scalars spell exactly as before.
  The CLI's `generateGlueDeclarations` (now exported, with its options and
  result types, so a host embedding the glue spells its import surface from
  the same law) and the vite plugin's own `RhoImports` interface both route
  through it.
- `walkDeclarableMethods` gains an opt-in `{ includeMain: true }`: the
  `rho_abi` section records the module's `main` entry (no parameters; the
  checker restricts the result to `i32`, `i64` and unit), so a flavor whose
  module object exposes `main` declares it from the section — in the
  section's own order — instead of re-reading the ABI. The raw flavor's
  default is unchanged: `main` stays off `generateDeclarations`' output and
  off the walk unless the option is set. The vite plugin opts in and drops
  its own ABI re-read.
- The module×WASI story is proven and documented end to end:
  `spec/overview.md` gains "7. Modules and WASI" — what a compiled module
  exports (main/_start, the root's pub fns, memory, the leak counter, the
  rich boundary's `rho_abi_alloc`/`rho_abi_free`), what it imports
  (`proc_exit`/`fd_write`/`fd_read` exactly per shape, the opt-in `rho.oom`,
  externs as plain host imports), the browser recipe (`instantiateRho`'s
  used-surface shim, not a WASI polyfill), the native recipes (plain
  wasmtime, plain node:wasi, a minimal-shim host calling pub exports), and
  the library-author guidance. `tools/wasi-interop.mjs` (with the
  `tools/wasi-app/` fixture) pins it through the real CLI in one run:
  shape, both wasmtime paths, node:wasi, host-called exports with leak
  checks, the extern refusal/round-trip law, the empty-import library
  build, and a `rho package` archive that rebuilds byte-identically.
  The spec's earlier sections now state the current default truthfully:
  the out-of-memory abort is the trap record in a default build and the
  `rho.oom` hook only under `oom = "hook"`.
- The website stops linking the markdown sources: the language overview and
  the changelog become real pages (`spec/`, `changelog/` — the changelog
  rendered from `CHANGELOG.md` at build time so it cannot drift), the
  README's safety contract is ported onto the spec page (sentinel-tested
  against the source), the interop page's contract section points there,
  every footer and nav links the in-site pages, and the landing's install
  card teaches the npm flow (`npm install -g @play-rho/cli`, `rho init`,
  `rho run`) instead of a checkout. A new DOM assertion suite gates what
  screenshots cannot: nav consistency, 4.5:1 copy contrast in both schemes,
  phone-width overflow on every page, and the markdown-source link ban on
  all of them.
- `rho doc [<file>] [--builtins] [--out <file>]` renders a file's or a
  project's public API as deterministic markdown — pub fns, structs,
  enums, traits and impls in declaration order, with the declaration's
  `///` comment run as its description (contiguous lines directly above;
  a blank line or plain `//` ends the run) — and `--builtins` documents
  the builtin types' methods from the same pure-data table
  (`@play-rho/compiler/builtins-doc`) the language server's completions
  and hovers read, so documentation and editor agree by construction. The
  website's new standard-library reference page is generated at build time
  from the same machinery over the real `std/` sources — builtins plus 25
  units, a no-misses walk pinning every one of the 303 pub fns — and every
  std unit now speaks in `///`: 257 private `//` essays converted to
  concise published laws, 46 written fresh, the long internal notes kept
  as `//` above them.
- Function overloads: same-named free functions in one module resolve by
  argument count, then exact parameter types, with unsuffixed numbers,
  collection literals and bare `None` re-inferring per candidate; every
  argument is checked exactly once, so the reference-counting paths see
  one callee per call site. The members mangle only for the wasm `name`
  section (`$` cannot occur in a rho identifier), and the boundaries are
  each a pointed diagnostic: generic functions, externs and impl methods
  never join a set, identical signatures are a redefinition, a bare
  overloaded name refuses to pick a member, and `pub` overloads are the
  documented 0.1.x boundary (the export ABI, the `.d.ts` glue and
  `rho doc` carry one signature per name) — overload private helpers
  instead. The `dyn` diagnostic for a Self-using or operator trait now
  names the boundary and the `[T: Add]` alternative instead of a
  misleading `unknown type 'Self'`.
- The showcase surfaces now teach the new spellings: every std unit, std
  test driver, example and demo program builds its fixed tables with
  collection literals (`[a, b]`, `{k: v}`, `{a, b,}`) and constructs with
  the `Array.new()` / `Map.new()` / `Set.new()` / `Bytes.new()` sugar
  (360 call sites; the bare spellings remain valid everywhere they still
  fit, as in loop-driven growth). Known-size buffers preallocate through
  `Bytes.new(n)` (std/bytesio `readBytes`, std/hex and std/base64
  decoders, the deep-nesting fixtures); inflate's five DEFLATE constant
  tables and two json bignum guards (`return []`) became literals. The
  migration is byte-law-abiding: the 360 renames compile to
  byte-identical modules (pinned by the new `sugar/rename-byte-identical`
  probe at zero differing bytes), and every literal rewrite keeps the
  same builtin insert sequence (`sugar/set-literal-eq-add-chain` joins
  the pins), with the only wasm deltas being the deliberate
  preallocations' reserved capacity and the literals' staging glue.
- The editor speaks the collection syntax: completing after a builtin
  collection type's dot offers the `.new()` constructors (with the
  shadowing law honored — a local named `Map` shadows the sugar), Bytes
  shows its two arities, and completing the type names in value position
  expands into `Type.new()`; the map-literal and set-literal templates
  sit beside the type names with their laws in the details. Literal
  diagnostics keep their spans through the language server (the key
  error underlines the key, the value error the value), and a deferred
  binding's hover says when no initializing assignment precedes the
  position. The grammar's constructor rule is pinned, the real-VS Code
  smoke completes `Map.` and runs the result, and the playground popup
  shares all of it.
- Codegen closes the attribution's remaining levers with results
  bit-identical to the goldens: a new LCG-recognition pass rewrites a
  counting fill loop's wrapping-`i32` recurrence `s = s*a + c` into 4x
  groups advanced by the ring constants — one serial multiply per four
  bytes instead of one per byte, exit state proven identical, fourteen
  differential cases including negative and extreme constants; the
  const-init counter spellings (`for v in coll`, `for i in a..b`) join
  the induction recognizers, so every for loop now strength-reduces and
  range loops elide their bounds checks; and the zip conjunction
  (`i < a.len() && i < b.len()`) elides pre-step checks on either
  receiver, the min form never entering the fold algebra. Two soundness
  holes in the strength reduction closed, one of them miscompiling on
  master: a `continue`'s duplicated step used to desynchronize the
  address register (a skip loop read the wrong elements), and a hoist
  site an inner loop claimed let an outer register read its pointer word
  before it existed.
- The compiler exposes the two queries the editor needs to speak exactly:
  `CheckResult.flow` answers the definite-assignment state at any recorded
  position of a deferred binding (`let x: T;`) — its declaration, its
  initializing assignment, its compound forms and every read — with plain
  booleans (the checker's interior flow set never leaves the class), and
  `CheckResult.overloads` carries each overload set's member signatures in
  declaration order. The language server consumes both: hover on a deferred
  binding states "assigned here" / "not assigned here … use-before-
  assignment error" instead of hedging, hover on an overloaded name lists
  one signature per member, completion details list the arities, and
  renaming from any member of a set — or from any call site — moves the
  whole set (previously, renaming from a later member touched only that
  declaration).
- std's checked-arithmetic module is a documented API: all 22 functions of
  `std/checked.rho` are `pub`, so `rho doc std/checked.rho` lists the
  wrapping/saturating/checked families the module always contained (the
  page used to print the heading alone), and the generated site reference
  carries them.
- The examples finally run the standard library. Three new programs — the
  first that `import` std at all — each do one honest task: a transport
  checksum (base64 + CRC-32 over a text-only channel, a tampered wire
  caught), a pendulum notebook (math's trigonometry printed through fmt's
  aligned columns), and a sine tone written as a WAV file and read back
  through bytesio's little-endian readers. The website's examples page
  gains a standard-library group whose cards compile in the browser as
  multi-file projects over the real units (a build-time check pins each
  card's unit list to the program's transitive import closure), and the
  playground's example dropdown opens them as multi-tab projects. The
  shipped bundles slim honestly to make room — they carry `{file, program}`
  per example instead of full records, the landing embeds only its five
  tour cards' sources, and docs pages read each card's program from its
  own DOM: landing.js drops 23.75 → 13.79 KB gzip, docs.js 31.46 → 20.63,
  playground.js stays under its pin while now carrying the whole set.
- The standard-library showcase grows to honest coverage: four more
  single-file programs and the first std-importing multi-file project, each
  one small real task. The print queue files arrivals in a deque (a late
  job cuts the line) and serves them through pqueue's heap, the ordering
  closure encoding the FIFO tie-break the heap does not promise; seeded
  darts throw 100 to 100,000 uniform darts and estimate pi through
  random's xoshiro256\*\* stream, then replays the same seed to prove the
  table repeats forever; the club leaderboard keeps running totals in an
  omap keyed by member number and one stable sortBy later prints the top
  four, ties kept in roster order (the printed tie line shows the law);
  the weather table reads an RFC 4180 CSV (a quoted station name with a
  comma in it), converts the Fahrenheit readings, and emits one JSON
  document through csv, json and parse together; and examples/projects/odds is a
  whole rho project — rho.toml, a comb module, an entry card — whose
  lottery odds compute C(67, 33), a coefficient past any machine word,
  exactly over std/bigint's magnitudes. The audit's dead-showcasing list
  shrinks from 19 units to 7 (bits, bitset, checked, inflate, props, test,
  time). The examples page's standard-library group carries the four new
  cards (data-needs still pinned to the transitive import closure by the
  build-time check), the playground dropdown opens all of them, and the
  bilingual copy and titles follow. playground.js 171.58 → 175.65 KB gzip
  for the four programs — the pin moves 172 → 176, the one examples-page
  budget that did; docs.js (23.08) and landing.js (13.81) stay under
  theirs.
- The allocator's small-object footprint drops: size classes below 256 B
  step by 8 and 16 bytes instead of only powers of two (32 classes total),
  so a 21-character string lands in a 24-byte block instead of a 64-byte
  one. Peak memory for the live-string surveys falls 29-34% (100k strings
  of 21/46/109 characters: 158 → 112, 247 → 166, 544 → 361 pages); churn
  and soak shapes stay flat. The class ladder is computed by two shared
  cold-path runtime helpers (`__rho_class_index` for push sites,
  `__rho_class_size` for bump allocations), keeping the per-module cost at
  ~260 bytes. Landing this exposed and fixed a latent capacity-word bug:
  `rho_str_concat_n`'s ASCII-flag accumulator was initialized to a bare 1,
  so every all-scalar interpolation stored `total | 1` into the capacity
  word — an even-length string claimed one capacity byte more than it
  allocated. Power-of-two classes masked it (adjacent lengths shared a
  class); the fine band resolves them, so the drop walk's size recovery
  now needs the true flag. A claimcheck probe (`mem/string-cap-word-law`)
  walks the free-list head table after re-entry and was verified RED on
  the deliberately re-broken accumulator. `rho_array_push`'s byte-slot
  push also states its capacity guard explicitly now, matching the other
  byte paths.
- The website grows up: the examples page ships its real English fallback
  text (the pre-JS flash used to show placeholder tokens), and a new guard
  test fails the build when any translatable element's inline fallback
  drifts from its dictionary value — it caught nine real drifts on
  landing. Three example cards that sat outside their groups moved home
  (pinned by a browser assertion). The guide gains four sections — enums
  (payloads, exhaustive match, `?`), tuples, several files compiling as
  one program (a new two-pane project card kind), and the test-file
  convention — each claim carried by a runnable card, bilingual like the
  rest (13 → 17 sections, 26 → 30 cards). A standalone `chrome.js`
  (2.35 KB gzip) adds the theme toggle (dark default, OS-follow, persisted
  pre-paint), the mobile nav drawer (the links stopped being hidden under
  980px — a menu button opens them, Escape closes), and site search:
  `Ctrl/⌘+K` or the topbar button opens a dialog over a build-time index
  (111 page sections with anchors), keyboard navigable, bilingual labels.
- Signature help: typing inside a call's argument list (after `(` or `,`)
  shows the callee's signatures with the active parameter highlighted, in
  the language server, the VS Code extension and the playground (a caret
  tooltip over the same hover rendering). Overloads list one entry per
  member with the arity-fitting one first; module-qualified callees
  (`bytesio::loadLE(`) and method calls resolve too, with the receiver
  hidden from the parameter slots so they line up with the written
  arguments; strings, comments and nesting inside the argument list do not
  confuse the active-parameter count. The method-call layer lives
  server-side only, so the browser bundle carries the compact analysis
  core without the reflective AST walk.
- Auto-import completions: an identifier that is not in scope but is pub in
  another project file (siblings or manifest dependency roots) completes
  with its qualified spelling, the `import "x.rho";` line riding along as
  an additional text edit — accepting the completion inserts the import in
  the same action, deduplicated against files already imported and against
  every in-scope name. A new rank tier puts these below locals and file
  declarations but above keywords. The playground offers the same over its
  sibling tabs, applying the import edit in the popup's transaction.
- The editor stops re-analyzing on every keystroke: the VS Code client
  coalesces changes per file under a debounce (`rho.lsp.changeDebounceMs`,
  default 200, flushed before any request), and the server drops a
  superseded analysis instead of publishing it. Incremental text sync was
  measured against this and refused — the debounce already collapses
  bursts, and the document is re-analyzed whole regardless.
- Rename and references now cross the project: a reverse-import index (the
  same disk walk and manifest scopes the missing-import fix uses) finds the
  files that import the open one, so renaming an exported item updates its
  importers through one workspace edit, references lists the reverse sites,
  and workspace symbol search covers indexed files no editor has open. The
  playground applies the other tabs' edits alongside the active one. Code
  actions and rename share one workspace-edit application path on the
  client, which now also accepts `documentChanges`.
- `import "x.rho"` lines are document links (clickable in VS Code, manifest
  dependency paths resolved), and the server reports folding ranges for
  function, struct and impl bodies. The client declares snippet support
  truthfully instead of relying on the server's guess.

- `std/image` — PNG and PPM images in pure rho. `decodePng` reads bit depth 8
  in gray, gray+alpha, RGB, RGBA and palette, de-filters all five PNG filter
  types (the Paeth tie order included), verifies every chunk's CRC-32 and
  inflates the concatenated IDATs through `std/inflate`; `encodePng` writes
  the mirror image with stored-block zlib (no compressor in the standard
  library yet, so the files are larger but fully valid) and the checksums of
  `std/hash`; `readPpm`/`writePpm` interoperate with classic tooling. The
  pixel ops — `toGray`, `resizeBilinear`, `crop`, `flipH`, `flipV`,
  `convolve3x3` (edge-clamped, kernel length checked) — allocate fresh and
  never mutate their argument. Every `ImageErr` variant names the failure and
  carries the byte offset it was found at. The std test drives real
  dynamic-Huffman PNGs whose expected bytes an independent JavaScript decoder
  recomputes, pins the encoder byte-for-byte with a JS twin, and walks 19
  error paths; three claimcheck probes pin decode law, ops law and
  leak-freedom. The image pipeline example joins the gallery.
- Path dependencies. A rho.toml `[dependencies]` table maps a name to a bare
  relative path inside the project (`geom = "vendor/geom"`), and an import
  names the dependency explicitly as its first path segment
  (`import "geom/vec.rho";` resolves `vec.rho` under the dependency's root,
  module `vec` as always). The importing file's directory answers first, the
  named dependency's root second, and an import both could answer is a
  compile error naming both candidates — an import must resolve to exactly
  one file. A bare `import "vec.rho";` never reaches into a dependency. Each
  project's table routes only its own files, so a dependency that carries its
  own rho.toml chains transitively; every dependency stays strictly inside
  its declaring project (no absolute paths, no `..`, not the project itself —
  a cycle at the graph root is rejected), which makes the dependency graph
  acyclic by construction, and the circular-import diagnosis covers the
  remaining cycles across project bounds. `rho check` (now also a project
  command with no file argument), `rho build`, `rho run`, `rho test` and
  `rho package` honor the table: `rho package` ships the used dependency
  sources at their project-relative paths (the archive mirrors `vendor/…`,
  each reached dependency's rho.toml beside them, unused files excluded —
  reachability decides), so it unpacks into a project that rebuilds. The
  language server resolves dependency imports the same way, so diagnostics,
  hover and go-to-definition cross the boundary, with a drift-guard test
  (`tools/deps-drift.test.mjs`) keeping the server's strict manifest scanner
  and the CLI's loader honest against each other. This is path dependencies
  only — no registry, no git resolution, no lockfile, no versions; the rest
  of the packaging surface is later roadmap work. New tests:
  `packages/compiler/test/project-deps.test.ts` (the pure, browser-compatible
  model), `packages/cli/test/deps.test.mjs` (end-to-end, archive round trip
  included), `packages/lsp/test/deps.test.ts` (definition inside vendor/).

- Reliability contracts for long-running hosts, as
  tests and precise docs. The instance contract is now pinned per trap class in
  `tools/reliability.test.mjs` — out-of-bounds access, integer division fault
  (divisor zero and i32 MIN / -1), call-depth overflow and the out-of-memory
  abort: each trap escapes as exactly a `WebAssembly.RuntimeError` with the
  record's kind and operands filled; the record stays pending across clean
  calls, and only `main`'s prologue clears the kind flag (the operand words
  survive it); the trapped call's heap objects stay stranded, exactly +1 per
  object, unreclaimed even by `main`; and the instance is reusable for clean
  calls, which compute bit-identically while the next export's prologue resets
  the call-depth counter, so re-entry after a depth trap is never poisoned.
  Reusable, never pristine — the rule the playground's exports panel already
  lives by — now written into the README's module-surface section. A host-driven
  soak drives 30,000 exported calls with allocation churn (checksum-mirrored,
  periodic 4,000-character spikes so the allocator's high-water is real) and
  ends at zero live objects with no net memory growth beyond a warmup cycle;
  `RHO_SOAK_LONG=1` scales it to 2,000,000 calls and 40 full program runs for a
  minutes-scale local run, with a wall-clock budget that stops the loop early
  and reports honestly on a slow machine. A seeded boundary fuzzer
  (`tools/boundary-fuzz.test.mjs`, the argument-path twin of `tools/fuzz.mjs`)
  hammers every export of a per-kind module through the `rho build --web` glue
  — garbage types, out-of-range and huge bigints, NaN/±Infinity and their
  string spellings, surrogate-laden strings, view-like objects, shadowed
  absurd lengths, truncated argument lists — over the full seed range 1..600
  (~16,000 calls): malformed input always raises exactly a `TypeError` naming
  the first malformed parameter with the validator's own phrase, never a wasm
  trap, never another error shape, and a rejected call never crosses (zero live
  objects throughout, canonical results bit-identical before and after). The
  README gains a "Safety, stated precisely" section separating the tested
  guarantees (bounds checks, the wasm sandbox, the RC balance verifier, the
  validating boundary, located failures, reproducible builds) from the honest
  edges (reference cycles, use after release, unchecked access out of range,
  silent integer wrap), each with a pointer to the tests that pin it. The CLI's
  wasmtime leftover test now snapshots a per-test private tmpdir handed to the
  child through `TMPDIR`: the shared-system-tmpdir snapshot raced every
  concurrent `rho run --wasmtime` user (engine-shims' fake wasmtime included)
  and failed spuriously under overlap. The soak module's single iteration is
  itself exported (`soakStep`), with `soak` looping over it — `main`'s
  checksum is unchanged.
- `char` crosses the export boundary, and buffers can cross as zero-copy
  views. A `char` parameter or result rides the wasm i32 its Unicode scalar
  value occupies and reads back by its own name in the `rho_abi` section —
  the same shape `byte` and `bool` use, so the section's format stays
  version 2 — and maps to its code point number by default, with a
  per-export configuration mapping it to a one-character string instead: a
  string parameter must hold exactly one code point (astral included, one
  surrogate pair counting as the one code point it is), and a result outside
  the scalar range reads as U+FFFD, the same non-fatal law the string decode
  has. The playground's export panel takes a `char` parameter as a code
  point with the same law.
- The web glue's buffers gain a per-value view mode, configured per export
  in the manifest's new `[web]` section (`[web.views]`, with `true` taking
  every buffer value of the export or a table naming `arg0`, `arg1`, ... and
  `result`; `[web.chars]` spelling `export = "string"`). A view-mode buffer
  result is not copied out and not freed: it comes back as a real typed
  array over the result object's payload region in module memory —
  `Uint8Array` for a `Bytes` payload, `Uint32Array` for an `Array[byte]`
  payload, whose generic-array law keeps element i in a 4-byte slot at
  `data + 4*i` — and the host releases the object with the glue's new
  `release(view)`, the view law's `rho_abi_free`: never calling it leaks
  (the leak shows in `liveObjects()`), a copy or a double release is a
  `TypeError` naming `view`. A view is valid until a call that may grow
  memory — a growth detaches every `ArrayBuffer` the old memory backed —
  and until its release; the glue detects growth by checking
  `memory.buffer`'s byte length before re-wrapping its caches, and every
  view it hands out is created over the memory current at that call's end,
  never over a detached buffer. A view-mode buffer parameter allocates in
  module memory exactly once (one copy in — the only copy the wasm model
  permits) and the module owns it from the call on, view or not; a kernel
  that transforms it in place and returns it hands the same region back
  through the result view. Configuration that names something the module's
  own signature does not carry is a build error, never a silent copy.
- The boundary's validation table widens to the full stated rule set: a
  `char` argument must be a Unicode scalar value (integer in
  [0, 1114111] outside the surrogate range, or a string of exactly one code
  point under the string mapping), an `Array[byte]` argument is bounded in
  elements (the slot law keeps `4 * len` inside the i32 allocation the
  kinds share), and a `Uint8Array` over a detached `ArrayBuffer` — which
  reads as length 0 to every read but throws inside `set` — is refused up
  front with a `TypeError` naming the parameter, a live empty buffer still
  crossing.
- Fixed a shipped rich-boundary bug the view work surfaced:
  `rho_abi_alloc(len, 3)` sized an `Array[byte]` parameter's indirect data
  buffer at `max(len, 8)` BYTES, but the module's own array law reads and
  writes elements at the 4-byte slot stride — every element access past the
  second element walked past the buffer, and the glue's byte-packed fills
  and copies crossed garbage (the landed tests only covered identity flows,
  where the module never touches the payload). The allocator now follows the
  kind's own shape (`max(len, 8)` bytes byte-packed for `Bytes`,
  `4 * max(len, 4)` bytes in element slots for `Array[byte]`, len/cap in
  elements), and the glue scatters a parameter's bytes into the slots and
  gathers a result's bytes out of them, so an `Array[byte]` kernel crosses
  real bytes both ways; the claimcheck suite pins the law with an
  element-level round trip.
- The playground calls exports. After a successful compile, the site's
  playground lists every exported `pub fn` from the module's `rho_abi` section
  — exact signature, one input per scalar parameter (text for i32/i64/f32/
  f64/byte with integer and float validation, NaN and infinity spellings
  included, a checkbox for bool) and a Run button that calls it in the run
  worker under the same time limit as a program. Each call instantiates a
  fresh module from the same bytes (the run instance lives in a worker that is
  terminated after every run, and reuse after a trap would be unsound: traps
  unwind without the reference-counting cleanups, and the write-on-trap record
  is only cleared by `main`'s prologue), so repeating a call gives the same
  answer. Results render in JavaScript terms — `bigint` for i64, `boolean` for
  bool — and a trap prints the same located message the program path does. The
  panel's decisions (rows, signatures, argument parsing) live in
  `@play-rho/playground` (`scalars.ts`, `exports-panel.ts`, `callRhoExport`),
  beside a wasm section reader (`sections.ts`) that breaks the module's size
  down by section — shown in a new Module panel — and a `.wasm` download
  helper (`download.ts`) the Download button now uses.
- Unicode escapes in string and character literals: `\uXXXX` (exactly four hex
  digits, BMP) and `\u{...}` (one to six hex digits, full range). The value law
  is a compile-time rule, not a silent replacement: the escape must name a
  Unicode scalar value, so a surrogate half (`\u{D800}`..`\u{DFFF}`) and
  anything above U+10FFFF is a compile error with a span covering the escape as
  far as it scanned, next to the malformed shapes (`\u` alone, three digits, an
  empty or unterminated `\u{...}`). Both forms work in interpolations and in
  character literals; `\u{1F600}` is one character and four UTF-8 bytes.
- Strings convert to and from bytes. `string::from_bytes(b)` decodes a `Bytes`
  buffer as UTF-8 and answers `Option[string]`: `None` unless the buffer is
  well-formed RFC 3629 — no overlong forms, no surrogate halves, nothing above
  U+10FFFF, no truncated sequence at the end; the empty buffer is `Some("")`.
  `string::from_bytes_lossy(b)` always builds a string, replacing with U+FFFD
  one time per MAXIMAL ill-formed subsequence — the WHATWG / Unicode
  recommended practice, pinned by tests: a bare continuation byte is its own
  subsequence (`C0 80` yields two replacements), a byte that breaks a pending
  sequence reprocesses as a fresh lead (`ED A0 80` yields three), and a
  truncated-but-well-formed prefix at the end of the buffer is one replacement
  for the whole pending sequence (`F0 9F 98` yields one); well-formed text
  passes through byte-for-byte. `s.intoBytes()` moves the string's bytes into
  a fresh `Bytes` of the exact length (the bytes were always well-formed, so
  the move needs no check) and consumes the string; `string::from_bytes`
  accepts them back. All three consume their input, one shared decoder rides
  under the two decode laws, and the probes end with zero live objects.
- The cast table is complete: `byte as f32` and `byte as f64` are defined,
  riding the unsigned wasm conversions (`f32.convert_i32_u`,
  `f64.convert_i32_u`), so byte 255 lands on 255.0 — never -1.0, which the
  signed conversion would have produced. Byte is unsigned 0..255, every value
  is exactly representable in both widths, and the numeric cast matrix is now
  total over i32/i64/f32/f64/byte (pinned bit-exact through `toBits` at byte
  0, 200 and 255).
- Float values gain the four classification methods — `isNaN`, `isInfinite`,
  `is_finite` and `is_normal` — answering bool per the IEEE categories, pinned
  bit-exact over ±0, minimum subnormal, minimum normal, MAX, ±inf and three
  NaN payloads in both widths: `isNaN` is `f != f` (every NaN payload, and
  only NaN); `isInfinite` is `abs(f) == +inf`; `is_finite` is
  `abs(f) < +inf`; `is_normal` is `abs(f) < +inf and abs(f) >= the smallest
  normal` — so the infinities are NOT normal, matching Rust's
  `is_normal`. Each lowers to one `abs` plus one comparison (is_normal adds
  the `and`) over existing IR — no new runtime helpers.
- i32 and i64 gain the five checked arithmetic methods — `checked_add(y)`,
  `checked_sub(y)`, `checked_mul(y)`, `checked_div(y)`, `checked_rem(y)` —
  each answering `Option[T]`: Some of the mathematical result when it fits,
  None on overflow. The boundary laws are pinned by tests and probes at the
  exact corners: i32::MAX + 1, i32::MIN - 1 and the i64 twins answer None;
  MIN * -1 is THE multiplication overflow in both widths while MAX * -1 is
  fine; division answers None for a zero divisor AND for MIN / -1 (the
  two's-complement corner the raw operator traps on); remainder answers None
  only for a zero divisor — MIN % -1 is defined here as 0, exactly what the
  wasm `rem_s` instruction and Rust's `checked_rem` answer. The helpers run
  branchless overflow tests where the hardware offers them (the sign-xor
  trick for add/sub, an i64 widening for i32 mul) and guarded division
  elsewhere; byte arithmetic stays as-is (silent wrap). The Option results
  ride the leak counter — every probe ends with zero live objects.

- Bounds-checked element access with source locations. Every `array.get`,
  `array.set`, `bytes.get` and `array.pop` compares the index against the length
  unsigned (negative indices wrap and trap; `idx == len` traps) and branches to a
  cold trap path — pop-on-empty, which read the header word below the data
  pointer, is checked too. The cold path writes a trap record into a reserved
  region of linear memory — kind, index, length, source byte offset, source name
  — then traps; no imports are involved, so the record survives on every engine,
  and the pending flag is the kind word, written last and reset in `main`'s
  prologue, so a stale record is never reported. `rho run` catches the resulting
  RuntimeError, reads the record through the exported memory, resolves the
  offset, and prints `error: index 12 out of bounds (length 3) at demo.rho:6:10`;
  imported files report their own positions. `getUnchecked`/`setUnchecked` opt
  out explicitly, out of range there is undefined within the sandbox and
  documented as such, and a new exclusion pass (bounds.ts, before RC insertion)
  renames
  provably-in-bounds sites to the unchecked helpers — `for` over the array,
  `for i in 0..a.len()`, `while` over a snapshotted length — but only when the
  body can provably neither capture the receiver nor call anything that might
  mutate it; anything unprovable keeps its check. With checks forced the lab
  kernels pay the compare (+37..55% on fir, +24..30% on luma, measured
  2026-12-12); the elided fnv loop is within noise. The compiler bundle pays
  ~2 KB so every module is memory-safe at its own access sites, and
  `examples/26-bounds-and-unchecked.rho` shows both spellings.
- Interval-based bounds-check elimination below the counting proof. Loops the
  counting shape rejects — the kernels' hot indexes are arithmetic — now go
  through a sound interval analysis over the loop's integer state: symbolic
  linear forms over write-once locals, induction recognition (plain
  conditions and condition-computed bounds like `k < n - 1`), receiver
  lengths from snapshots or from the build loop that filled the array (a
  push loop with step +1 and no breaks pins the length to `bound - start`
  exactly), and a rename gate demanding exact algebra — index low ≥ 0 and
  length − index high ≥ 1 folded to numeric constants, wrap-headroom gates
  on every endpoint, and the whole loop refused on any capture, allocation,
  field store or user call. fir renames its two hot sites (`cs.get(k2)`,
  `xs.get(idx - k2)` over nested inductions), luma all four (the set and the
  three offset gets); adversarial probes pin the edges — a step before the
  site and an index whose reach equals the length keep their checks and
  trap. The pass also hardened the counting proof's own aliasing: an
  inlined call's receiver copy now reaches `findRoot` through `storeLocal`
  edges, so a foreign call between build and read really kills the build
  law (it silently elided before), and a multi-write local receiving an
  alias drops the root's knowledge at the copy. The compiler bundle ledger
  moves 97 → 100.
- Every runtime failure carries a rho location. Three trap kinds complete the
  record: kind 3, integer division fault — every raw i32/i64 div/rem checks
  divisor 0 and, for division only, the MIN / -1 overflow, trapping with the
  operands' low words and the division site's offset (the constant-divisor
  reduction sites stay check-free — they are provably safe — and masked byte
  division skips the overflow check its operands cannot reach); the CLI prints
  `integer division fault (divisor N) at file:line:col`. Kind 4, call-depth
  overflow — a frame counter counts calls in the prologue and decrements on
  every return path, default limit 5000 (`depth-limit = 0` in rho.toml turns
  the check off), reset on entry by `main` and every export so a trapped run
  cannot poison re-entry; it bounds call depth, not stack bytes, and the docs
  say so; the CLI prints `call depth overflow (limit N, depth M)`. Kind 5,
  assertion failure — `assert(cond, msg)`, `debug_assert(cond, msg)` (compiled
  in only under EmitOptions.debug, off by default, the condition not even
  evaluated) and `unreachable(msg)` fill the record's message words from the
  immortal string pool; non-literal messages are rejected because a computed
  message has nowhere to live on the trap path; the CLI prints
  `assertion failed: <msg>` from exported memory. The `_start` wrapper joins
  the name section, so profilers name that frame too. Under
  `rho run --wasmtime` a trapping program prints wasmtime's own crash report —
  wasm function names, no rho positions, because the failure record sits in
  linear memory `wasmtime run` does not expose after a trap; the located
  `error:` lines are the in-process engine's, and the difference is documented
  and pinned as a decision.
- Floats are first-class at the instruction level. f64 and f32 values gain the
  thirteen single-wasm-instruction methods — `sqrt`, `abs`, `floor`, `ceil`,
  `trunc`, `nearest` (ties-to-even, not `Math.round`), `min`, `max`, `copysign`
  — with the wasm laws pinned by bit-exact tests: `sqrt` correctly rounded with
  the canonical NaN on negative inputs, `min`/`max` propagating NaN (the left
  payload's wins) and ordering zeros by sign, `abs` clearing only the sign bit.
  Bit reinterps cross the float/integer boundary with no bits touched:
  `x.toBits()` and the `f64_from_bits`/`f32_from_bits` builtins round-trip i64's
  minimum and maximum and every NaN payload. Integer division and remainder by
  a constant lower to multiply-high + shift (Granlund-Montgomery magic search;
  remainder reconstructed as `a - q*d`); divisor 0 keeps the trapping div, ±1
  stay plain, and the i32 MIN / -1 trap is preserved; compound `/=` and `%=` on
  locals, fields and captured cells take the reduced form. Differential tests
  run 45 divisors over 200 seeded and boundary operands against BigInt
  truncating division on both paths in the same program.
- Match exhaustiveness is joint across arms' nested patterns. Two arms of
  `Outer::W` with complementary `Inner` payloads beside `Outer::Z` reported
  "match is not exhaustive: missing variant(s) 'W'" although every value finds
  an arm, because the per-arm test asked whether ONE pattern covers the whole
  type. The check is now the column-wise question: a variant is covered when
  some unguarded arm targets it (or-patterns contributing each targeting
  alternative) and every payload column is jointly covered; a column is jointly
  covered when one pattern is total, every variant of an enum column is
  covered, both bool values are matched, or every field column of a struct is.
  Struct-scrutinee matches use the same machinery, so complementary
  `S { e: Inner::A, .. }` / `S { e: Inner::B, .. }` arms are exhaustive
  together. The law on what may complete a column is unchanged — guards,
  ranges and float literals never contribute — and a recursion budget answers
  "not proven" on adversarial shapes, exactly the old behavior, so the check
  only ever accepts provably-total matches.
- Host-callable modules. A root-module `pub fn` compiles to a wasm export under
  its own name, its signature checked at compile time: parameters
  i32/i64/f32/f64/byte/bool, results those types plus unit, no generics, no
  collisions with the module's own export names, and exported functions root
  the dead-code walk next to `main`. Build-time EmitOptions shape the module:
  out-of-memory reporting through the kind-2 trap record by default (no import;
  any host reads the record from the exported memory after the trap) or through
  the opt-in `rho.oom` hook (`RhoOOM`, a catchable error), and initial/maximum
  pages and a fixed-size mode ride the memory limits. The unconditional
  `rho.oom` import is retired: a module that neither prints nor reads imports
  nothing and instantiates with an empty import object —
  `rho run --wasmtime` passes plain `wasmtime run` with no linker flags. Every
  module carries the standard `name` custom section (module and function names
  for profilers) and rho's `rho_abi` section (ABI version, compiler version,
  export signatures).
- Extern declarations: host functions a module imports. A root-module
  `extern "env" fn now() -> f64;` declares one; the checker registers it as a
  module-scope signature carrying the (module, field, ordinal) binding and
  validates it against the same boundary scalar set the exports use — strings,
  arrays and structs are rejected on both surfaces with the offending parameter
  named; `pub extern` is a pointed error (an extern is an import, never an
  export), and a generic extern is rejected — a generic has no host function to
  monomorphize to. The emitter appends one import entry per reachable extern in
  declaration order: an uncalled extern contributes no import, so a module
  whose only extern is dead still loads with an empty import object, and output
  stays byte-identical for identical input. `instantiateRho`/`wasiImports`
  accept a HostImports object merged ahead of the built-in shims (colliding
  namespaces keep the built-ins); the multi-file flattener renames an imported
  module's externs to `name::extern` and rewrites their call sites instead of
  dropping them; the LSP surfaces externs in hover, completion, symbols, rename
  and go to definition; `rho run`/`rho test` on an extern program fail with a
  clean message naming the missing (module, field) pair instead of an engine
  error.
- The ABI version gets its consumer. `instantiateRho` reads the `rho_abi`
  section (a small standalone walker) and refuses a different version with
  `RhoAbiMismatch` naming both versions, before instantiation — a mismatched
  module and host could otherwise silently corrupt memory; a module without the
  section still loads, and `readRhoAbiVersion` is exported for the glue a host
  grows into. Tests patch the version byte and strip the section against the
  real binary. `RHO_ABI_VERSION` lives in the host module — the ABI version is
  the host-side contract — so a page importing the compiler for the constant
  does not carry the emitter's runtime strings; the landing page's bundle came
  back from 21.07 to 20.8 KB gzip (measured 2026-12-13) with the export surface
  unchanged.
- Build options through rho.toml and flags. rho.toml gains an optional
  `[build]` table — `oom` (trap | hook), `initial-pages`, `max-pages`,
  `fixed-memory`, `module-name` — validated with keyed errors and scaffolded
  commented-out by `rho init`/`rho new`; the same options exist as flags on
  build/run/test/package (`--initial-pages`/`--max-pages`/`--fixed-memory`/
  `--oom-hook`), each overriding the manifest, and an effective maximum below
  the initial size is rejected up front. Out of memory reports uniformly
  through the run path: a kind-2 trap record maps to
  `error: out of memory (N bytes)`, and hook mode binds the `rho.oom` import
  (`RhoOOM`) printing `error: out of memory`; an oom-hook module refuses to run
  under `--wasmtime` before compiling — wasmtime has no hook to provide. The
  dead unresolvable-offset fallback in trap messages is gone; bounds errors
  keep file:line:col.
- `rho run` reads stdin lazily and writes stdout byte-exact. A pull-based
  reader over the real stdin handle serves fd_read chunks on demand, so a
  producer that keeps the pipe open no longer blocks a program that reads one
  line and exits (first output arrives at ~63 ms with stdin held open, measured
  2026-12-12; before, nothing arrived until the pipe closed). A byte-mode WASI
  shim sends fd_write bytes to the real descriptors raw via `writeSync`, so
  invalid UTF-8 and binary output are no longer corrupted into U+FFFD, and a
  closed pipe reader turns EPIPE into a quiet finish with the program's own
  status (`rho test` keeps its in-process text capture). `rho build` and
  `rho check` accept `--diagnostics json`: human diagnostics stay on stderr
  while stdout carries a stable JSON array (file, line, col, severity, code,
  message) in compiler order, exit status preserved.
- The standard library begins: five importable units written in rho, fifty
  public functions, zero compiler changes. `sort` (stable merge sort over a
  comparison closure, lower/upper bound, dedup, reverse, fill, copy), `text`
  (split/join/trim/replace/search, padding, ASCII case mapping, code points),
  `hash` (FNV-1a 32/64, CRC-32 at the canonical vectors, bit-exact), `parse`
  (i32/i64 radix 10/16 with exact error positions and overflow bounds; f64
  parsing bit-exact against the host on 46 hard cases and a 300-point seeded
  grid), `math` (sqrt/exp/ln/log/pow/trig with range reduction; exp/ln/log2 and
  the inverse trig family bit-exact against the host on seeded grids, the rest
  within 1 ulp, pow within 3). Every unit is exercised by checked-in driver
  programs through the real compiler, leak-checked, with the suite enforcing
  formatter-clean sources; importing a unit without calling it adds under 200
  bytes to the module (one call pulls in its table). Four std bugs the new
  suite caught during development: a hard-coded radix of 10 in the shared
  accumulator, a missing negative overflow bound, a missed fold in atan2's
  extreme branch, and two escapes the lexer rejects.
- Eight more std units, 73 public functions: `bytesio` (typed little- and
  big-endian reads/writes over `Bytes` with a caller-carried cursor and
  exhaustion-to-Result before every multi-byte read), `bits` (MSB- and
  LSB-first bit readers/writers, cross-checked against a BigInt-exact JS mirror
  on 520 seeded cases per order), `deque` (ring buffer, amortized O(1),
  wraparound explicitly tested at the capacity boundary), `pqueue` (binary
  min-heap over a comparison closure; the order of equal keys documented as
  unspecified), `bitset` (i64 words, SWAR popcount, set operations, ascending
  iteration), `fmt` (width, precision, alignment, sign, radix — f64 fixed
  output bit-for-bit against Node `toFixed` on a ~230-case grid including exact
  dyadic ties in both signs, via exact bignum digit extraction from the true
  mantissa-exponent decomposition), and `base64`/`hex` (RFC 4648 vectors,
  strict decoding that pins the position of every rejection, non-canonical
  trailing-bit detection, a 1 MiB seeded round-trip). Struct methods cannot
  mutate `self` in rho 0.1, so cursor-like APIs carry the position explicitly
  and popping APIs return a paired struct — the pattern is documented in the
  unit headers. Per-unit dead-code sizes are pinned: importing without calling
  adds at most ~250 bytes (retained string literals from dropped functions);
  one call pulls in the unit's tables.
- `json`, `csv` and `ini` become standard-library units. The three demo engines
  move to `std/json.rho`, `std/csv.rho` and `std/ini.rho` with API drivers
  calling every public function through the real compiler; the demo programs
  shrink to CLI shells over the units (`demo/shared/jsonout.rho` is the one
  JSON-output helper they share). The suite covers the units end to end: fixed
  drivers with exact stdout lines, JS-recomputed expectations (`parse_f64`
  bit-for-bit against `parseFloat`), seeded grids with ulp bounds, std/json's
  number law fuzzed over 235 cases bit-exactly against Node, and per-unit
  dead-code checks (an unused unit adds no bytes; a calling one pays only for
  what it reaches). The two API drivers that had been orphans — compiled as
  part of no suite, the units' own law asserted nowhere — now run with their
  exact stdout pinned: the JSON block covers canonical serialization,
  surrogate-pair and control-character rejections with char offsets, the
  exact-number law (denormals at 5e-324 spelled out, i64 boundaries, 1e999
  overflow markers, leading-zero rejections), access/depth helpers, and a
  10,000-deep document proving the explicit-stack law — parse, serialize
  byte-exact, re-parse, structural equality, at a depth a call-stack walker
  could not survive; the CSV block covers the strict reader's row/quote error
  shapes with row:col positions and the writer's round-trip fixed point.
- std grows text comparison and validation, two hashes, random numbers, and
  bigint. `text` gains `compare` (code-point order — correctly ranks
  astral-plane points above U+E000 that UTF-16 comparison mis-orders),
  code-point reverse, and `isValidUtf8` (RFC 3629 complete: overlongs,
  surrogates, > U+10FFFF, the special E0/ED/F0/F4 bounds; every case
  cross-checked against the WHATWG fatal decoder). `hash` gains Adler-32
  (NMAX=5552 deferred-modulo batching) and canonical XXH64 (4-lane stripes over
  32-byte blocks, seed variants, string entry), both validated against
  independently written BigInt references over every buffer length class, the
  published anchor digests computed in the test, not trusted. `random` is a new
  unit: xoshiro256** seeded by splitmix64, an exact 53-bit [0,1) float, and
  Lemire's unbiased bounded integer — streams matched bit-for-bit against a JS
  reference for 20,000 values, the all-zero state absorbed. `bigint` is
  extracted from std/fmt's private 30-bit-limb engine (fmt imports it now):
  fromI64/toI64, decimal strings, add/sub/mul/compare/divmodSmall/shifts, with
  seeded 5..200-digit grids mirrored against BigInt. Every std unit ends its
  header with a `// version:` line, enforced by a test.
- Incremental UTF-8, CRC-64, SipHash-2-4, and an ordered map. `text` gains the
  `Utf8Feed` state machine for stream-shaped inputs: pushes accumulate complete
  code points, the first RFC 3629 violation is an error positioned at the
  offending sequence's first byte with the rest of the push unfed, `finish`
  reports a truncated tail, and a 4-byte character split across three pushes
  decodes identically to the whole-buffer form (BOM is data; decoded scalars
  arrive as `Array[i32]` because rho 0.1 cannot construct chars above U+00FF —
  the header documents the shape and the law); a ~300-case generated grid
  checks every chunking against an independent JS mirror with TextDecoder
  cross-validation. `hash` gains CRC-64 (ECMA-182, MSB-first, init and xorout
  ~0 — the published bare check value belongs to a different conditioning, and
  the test pins both from one table) and plain SipHash-2-4, pinned against the
  official reference vectors for the key 00..0f. `omap` is a new unit: an
  ordered map over two parallel arrays with std/sort's `lowerBound` — O(log n)
  lookups, honest O(n) copies on structural change, upsert-replaces-in-place
  with the old value seeing it, snapshots on insert-of-new and remove,
  min/max/bounds, ordered by a strict-weak-ordering closure the map stores at
  construction — closed by a 2000-operation seeded replay against a JS Map.
- std gains compression, audio, time and property testing. `inflate` (~1,050
  lines): full DEFLATE decompression — stored, fixed and dynamic Huffman
  blocks, LZ77 back-references — with strict zlib (RFC 1950, big-endian
  Adler-32) and gzip (RFC 1952, header fields incl. FEXTRA/FNAME/FCOMMENT/FHCRC,
  CRC-32 + ISIZE) wrappers, one member per call, trailing data refused;
  stored-block compressors give the round trips, documented as
  size-competitive-only. Fourteen real fixtures (verified against Node's zlib
  first) and 26 crafted-corrupt streams, each rejected with the exact pinned
  error. `wav`: strict PCM read and canonical write, 8/16/24/32-bit, 1..8
  channels, i32-normalized samples exact both ways (bit-exact on 16-bit against
  a JS RIFF reference). `time`: `Duration` with checked (Option) and saturating
  arithmetic, floor `divModBy`, civil date/time conversion exact for all i64
  days (leap rules incl. 1900/2100/2000/2400), strict RFC 3339 both directions
  — an 8000-case dense round trip, calendar-validated, leap seconds refused.
  `props`: seeded generators with shrinking (integers toward 0, arrays shorter,
  strings toward 'a') and a check runner that reports the first failing case
  shrunk to a minimal one; the suite itself uses it to pin inflate and time
  properties. `text` (v1.0.0 -> v1.1.0) gains UTF-16 code units out and strict
  UTF-16 back (lone surrogates rejected at their unit index), and Latin-1 both
  ways with out-of-range code points an error at their char index — never
  silent corruption. CRC-32 was already in `hash`; inflate verifies against it
  (and Adler-32 for zlib), and the determinism rules are in each unit's header.
  The README's std table counts 23 units, ~12,800 lines.
- Reliability and contract tests for the callable-module surface. Nineteen
  tests over the real pipeline pin the production contracts: a module that
  needs no host imports nothing and instantiates with an empty import object
  (unit mains and library builds); a status `main` needs exactly one import;
  plain `wasmtime run` works with no linker flags (skipped cleanly without the
  engine); two instances of one module keep per-instance heaps and globals;
  ~250 scalar export calls match JS mirrors bit-for-bit with a zero live-object
  count after each, and six out-of-bounds calls throw exactly a RuntimeError
  with a kind-1 record the test reads back; a 200k-iteration heap-churn soak
  keeps memory at one page (free lists reuse perfectly); three builds compile
  byte-identically twice; and a hand-rolled section parser pins the `name` and
  `rho_abi` custom sections' contents, including the full export-signature
  list. Documented as observed contracts: a wasm trap abandons exactly the
  aborted call's allocations, and division by zero traps without filling the
  trap record.
- The module-surface contract runs in Chrome. A browser-contract suite drives
  headless Chrome over the repo's DevTools protocol with modules compiled
  through the real pipeline in Node: 60 boundary export calls across every
  boundary scalar return the exact JS-mirror value (floats cross the JSON
  bridge as IEEE-754 bit patterns so NaN, -0.0 and subnormals stay exact; i64
  as decimal strings), each call followed by a zero live-object check; an
  out-of-bounds export call throws exactly a WebAssembly.RuntimeError whose
  kind-1 trap record deep-equals the record the Node engine writes for the same
  bytes and calls, clean calls still computing afterwards; two instances in one
  page keep independent heaps, leak counters and trap records; a
  status-returning `main` rejects the empty import object and both Chrome and
  Node throw the same TypeError naming the missing pair — a cross-engine fact
  the test pins. Firefox and Safari are out of scope of this harness and the
  file says so. The shared browser driver had been leaving losing guard timers
  behind (a 20 s load guard per page open, two 5 s race timers per close);
  clearing them on the settled path takes the new suite from ~21 s of lingering
  to 1.6 s and speeds the site suite the same way, unchanged on the hang paths.
- Contracts the coverage audit found unpinned are pinned. All five
  export-restriction diagnostics (reserved-name collisions with
  memory/_start/__rho_live_objects, non-scalar parameter, non-scalar result,
  generic export, `pub` on a struct/enum/trait) hold message, code and span,
  plus both closure-move assign errors (a struct a closure moved cannot be
  assigned or field-assigned; a reference-captured string stays assignable) and
  the check-order law: the moved error wins over the immutable error. Two
  OOM-adjacent reliability contracts: an OOM abort inside a NON-main exported
  call leaves a kind-2 record readable after the trap with location words zero
  (an allocation has no source position), and synchronous instantiation through
  `new Module` + `new Instance` with an empty import object — the AudioWorklet
  path — works. Checker diagnostic spans, previously pinned by message only,
  are held to the offending token/expression by seven representative pins
  (type-mismatch initializer, undefined variable, duplicate function, missing
  method, non-exhaustive match, rejected cast, misplaced `?`). LSP positions
  are UTF-16 code-unit offsets: a surrogate pair is driven through
  spanToRange and positionToOffset both ways and a diagnostic's range asserted
  after an astral character, where a code-point-counting regression would shift
  every position by one and underline the wrong token.
- A performance lab with a locked baseline. Four kernels — mandel, fir, luma,
  fnv — implemented three times with the same algorithm (rho, Rust to
  wasm32-unknown-unknown, JavaScript) with exact checksums agreeing bit for bit
  across all three at default and small parameters. `lab/run.mjs` measures
  best-of-5 after warm-up on V8 and wasmtime and records
  compile/instantiate/first-call startup, module bytes and memory growth into
  `lab/results/baseline.json` with the machine line and method;
  `tools/lab.test.mjs` re-compiles and re-runs the small kernels, asserts the
  goldens, and guards module sizes at baseline x 1.25. Baseline (Apple M4 Pro,
  Node 24.1.0, wasmtime 40, 2026-12-12): mandel rho 0.92x of Rust, fir 4.84x,
  luma 3.53x, fnv 1.15x. The fir kernel's checksum now reads each f32 output's
  IEEE-754 pattern through `f32::toBits()` instead of the 103 lines of
  arithmetic reconstruction the pre-bitcast compiler forced — golden checksums
  bit-identical, the reconstruction cost leaves rho's FIR time.
- The fuzz harness generates the whole language, and the formatter oracle runs
  the program. The grammar generator now covers the surfaces it never produced:
  match on payload enums with wildcard, binding, guard, or-pattern and range
  arms; generic functions and generic structs with multiple instantiations;
  weak_new/weak_upgrade with the None path; Bytes loops with the wrap and shift
  laws; closures capturing heap values (string/array RC captures, struct
  move-captures, boxed mut cells, nested factories); string build-up loops with
  + and +=; the cast laws; `?` chains over Result; and extern declarations with
  deterministic pure-JS host implementations, 15% of them dead so import
  tree-shaking is exercised — every focused generator compiles at 100% against
  the real checker, measured over 3000 seeds. The formatter oracle goes beyond
  reparse-span-comment: when the program runs, the formatted text is compiled
  and run and must match the original's stdout, return value and live-object
  count — 751 real compares per 2000-seed gate, skips counted by reason in the
  summary. Soaks: 20k mixed, 20k mutation-only, 60k mutation hunt, all green.
- The claimcheck probe suite grows with the surfaces it guards — a TRAP
  expectation mode, an out-of-bounds sentinel, inlining probes, and an
  EXTERN-RUN mode running programs against real JS host imports — and counts
  230 probes, all green, in the 2026-12-13 run of `node tools/claimcheck.mjs`.
- The editors present floats and decode runtime failures. After-dot completion
  on f64/f32 receivers lists the thirteen methods and `toBits` with
  width-correct signatures and the wasm laws in their docs; the two
  `from_bits` builtins join identifier completion with the round-trip law
  stated; hovering a float method call or a `from_bits` call shows the exact
  signature — one shared table in the lsp analysis package feeds both the
  server and the playground, the spellings verified against the checker's
  FloatMathOp set before writing the data. The playground and site decode the
  trap record instead of printing the engine's raw `unreachable`: the
  out-of-bounds index and length with the failing site resolved to line:col
  against the source the page compiled, the refused allocation size, the
  division fault's divisor, the depth limit and reached depth, and assertion
  failures with their message read back from the string pool — the same words
  `rho run` prints; an engine trap the compiler did not instrument keeps the
  engine's own message, and the source rides the worker message so the worker
  path resolves offsets too.
- `examples/25-word-frequency.rho` joins the showcase: a real program that
  walks a text, counts words into a `Map` through `Option` matching, iterates
  the snapshot pairs, and insertion-sorts a struct array through a `Cmp` impl —
  the 0.1 features exercised together, with `expect-print:` headers pinning the
  exact output in both runners. The site's Chinese copy gets three fluency
  fixes from a native read.
- `todo.md`, the production roadmap: the staged plan the repository polishes
  against — sections ordered by dependency (host-callable modules, typed
  interop, tree-shaking, codegen, language features, std library,
  real-time/threads/SIMD, reliability, platform libraries, toolchain,
  developer experience, release gates), each with automated exit criteria, the
  measured 2026-12-12 baseline, and the owner's decision list.
- `std/test` joins the library as the recording test suite for rho programs:
  a `Suite` value threaded through the checks (random.rho's state-passing
  style), each check appending its failure line to the suite's shared array
  and answering the advanced value, so one program run counts every failure
  instead of trapping at the first — the deliberate counterpart to the
  language's `assert` (which stops the program with a located trap and a
  literal message; the header states which tool fits which job). Every check
  kind's failure message is pinned character-for-character by its driver
  ("label: want 5, got 4", the quoted strings, the bytes' lengths, the ulp
  count in "(off by N ulp)" exactly when both doubles are computable — never
  beside a NaN), `eqF64` spells the IEEE equality law (`==` plus both-NaN, so
  +0.0/-0.0 pass and infinities answer only themselves), and `ulpDiff64` /
  `approxF64` give the sign-magnitude ulp metric the numeric tests have been
  computing by hand in JS: bits through the language's `toBits()`, distance
  |magA - magB| within a sign and magA + magB across it (+0/-0 are 0 apart,
  -min-subnormal/+min-subnormal is 2), saturating at the i64 maximum for the
  -max/+max corner, NaN in `None` out, with `absTol` as the documented
  near-zero escape (a NaN tolerance disables only the escape). The suite ends
  in `exitCode(s)` so `main`'s result is the process exit status, and the
  seeded grid mirrors both float functions against independent JS DataView
  references over IEEE corners (zeros, subnormals, the extremes, NaN payloads,
  random bit patterns).
- `std/fmt` gains the exponent float form: `f64Exp` prints `d.ddde±X` with
  `prec` digits after the point, bit-for-bit Node's
  `Number.prototype.toExponential` across the whole double range — the same
  one-rounding bignum construction as the fixed form, generalized to the
  value's own scale. The decimal exponent g (10^g <= |x| < 10^(g+1)) is
  computed EXACTLY, by bignum comparisons against powers of ten (the float
  estimate only bounds the correction walk), and the digits are
  round(|x| / 10^g * 10^p) with the fixed form's away-from-zero ties, so
  1.0625 at prec 3 is "1.063e+0" and -1.0625 "-1.063e+0"; a rounding carry at
  the top moves the exponent up and drops the last digit (9.95 at prec 0 is
  "1e+1"); the exponent spells Node's way (`e`, or `E` when `upper` per the
  radix-16 convention, always a sign, never padded: "1e+5", "1.00e+21",
  "5e-324"); the sign law is the fixed form's (negative keeps "-", -0.0 is
  unsigned, `plus` adds "+" only where no "-" went); zeros print "0.00e+0"
  shaped; nan/inf stay bare. `fixedDigits` refactored into the shared
  `decompose` + `roundScaledDigits` core so both forms round through one
  exactness path (the q < 0 direction reaches bigint's division side: d exact
  divisions by 5 and the single comparison 2M >= (2Q + 1) * 5^d — no double
  rounding anywhere). The seeded grid (300+ values across every magnitude
  class plus exact dyadic ties at the cut digit and the hand-picked hard
  laws) compares every line against `toExponential` — zero disagreements —
  and the driver pins the padding/plus/upper spellings against the shared
  width law.
- `std/sort` gains the two collection workhorses section 6 names that the
  unit lacked. `retain(a, keep)` compacts in place (the second documented
  mutating function beside `fill`): kept elements slide to the front in
  input order — retention is stable, exactly like `sortBy` — the array
  truncates to the new length, the count comes back, and a copied array
  value shares the compaction (the documented collection-aliasing law).
  `concat(a, b)` appends into a NEW array, both inputs untouched, and
  `slice(a, start, end)` copies a clamped sub-range under the same bounds
  law `text::substring` spells for character indices. The driver pins the
  stability proof, the aliasing view, the empty laws, and the untouched
  inputs; the unit version bumps to 1.1.0 (fmt joins it).
- The std side of the module×WASI story is pinned at every leg and stated
  where a reader meets it. The interop probe builds a single-file program
  importing `std/json` with the real CLI and runs the same bytes four ways —
  `rho run --wasmtime`, plain `wasmtime run` (no flags), plain node:wasi and
  the browser shim — pinning the same stdout line and exit status from each
  plus the artifact's import section (only the WASI its shape needs), and it
  now also pins the honest refusal: a `--oom-hook` build of the same source
  imports `rho.oom`, and plain wasmtime cannot load it, naming `rho::oom`
  (`rho run --wasmtime` refuses the same module before any spawn — the CLI
  suite's existing pin). The CLI suite adds the same law at its own level:
  the std-importing scaffold's artifact runs under plain wasmtime, and
  single-file `rho run`/`rho test --wasmtime` resolve std exactly as the
  manifest flow does. The vite plugin's suite pins the `stdRoot` modes on
  the dev-server path too (a vendored root serves, `null` fails naming
  `std/json`), beside the existing build and browser pins.
  `spec/overview.md` §7 now states the std law in place — imports flatten
  at compile time, so a std-using program is not a special case downstream —
  and the guide's modules section carries the same paragraph in English and
  Chinese.
- One command, one data path for the benchmark numbers. `pnpm bench` (the
  workspace-root script) now runs the performance lab's runner over the
  kernel suite: one measurement writes `lab/results/baseline.json`, keeps the
  same record as a dated copy `lab/results/bench-<date>.json`, and refreshes
  the prebuilt Rust module (`--out` runs are unchanged). The site build
  renders that committed file — prepare.mjs validates it against the lab's
  own kernel registry (a missing, malformed or registry-stale baseline fails
  the build naming the `pnpm bench` re-measure, instead of silently keeping
  old numbers) and emits `app/data/generated/bench.json`. The landing page's
  lab table is generated from it — the hand-edited rows and the hand-written
  measured-at date are gone (the zh note still said 2026-12-13 while the EN
  note and the data said 2026-12-15; the date now rides the data in both
  languages, and the lede's stale per-kernel claims moved to the generated
  tables) — and a new `/bench` page renders the whole record: the kernel
  suite at recorded precision (rho, Rust→wasm, JavaScript, wasmtime, both
  ratios, module bytes), the machine record and the method as the results
  file states them, and the start-up/memory table. Every number rendered
  carries its measured-at date; table cells have no language, the headers
  and notes are bilingual. The nav gains the benchmarks entry on every page,
  and the site tests pin both pages' tables to bench.json cell for cell.
- **the error-pipeline sugars: variants as functions, `?` with From
  conversion, light closures** — the three per-line-burden gaps at every
  cross-error-type call site, each shippable alone, all probe-verified
  before landing. Variants as functions: a single-payload enum variant
  spelled where the fn type `(P) -> Enum` is expected IS the constructor —
  `Result::Err(5).mapErr(E2::A)` compiles `E2::A` as the same zero-capture
  closure shape a bare fn name produces (a hoisted body allocating the
  variant around its one argument; built-in generics included, so
  `Result::Err` names `(E) -> Result[T, E]` under an expectation that pins
  the type arguments) — while multi-payload variants refuse with the
  pointed E0205 voice ("has N payloads; call it like a function") and any
  expectation that misses the payload exactly keeps the existing one.
  `?` with conversion: `impl From[E] for F { fn from(e: E) -> F { ... } }`
  (the source type on the trait name, one non-self `from` method, one
  conversion per pair) is consulted at every `expr?` whose operand's error
  type differs from the enclosing function's — the lowerer inserts exactly
  one `from` call on the early-return path, so cross-error pipelines drop
  their 5–13-line match ladders and heap payloads move through the bridge
  with the ordinary RC discipline (result-main's failure epilogue prints
  the converted value) — and the no-impl refusal extends the existing
  pointed voice to name both types and the bridging header ("no From[E]
  for F"); the impl header's own law is the new E0219 family
  (gap-free through E0219; the constants family took E0217 and the
  mut-self landing E0218), with `trait From` reserved and `impl Trait[X]
  for T` refused for every other trait. Light closures: `fn(a, b) => expr`
  in argument position (annotated lets and returns included) takes its
  parameter types and return type from the expected fn type — the same
  expected-type flow the literal sugar arities ride — lowers to exactly
  the closure the annotated spelling names, and refuses without a known
  expectation with the honest wall "annotate the parameter's fn type (no
  inference for untyped closures yet)" (E0207; arity mismatches E0208;
  the typed form's missing colon keeps its exact E0100 voice). Formatter:
  both new forms print canonically (`impl From[E] for F` headers, the
  light `=>` form), fmt∘fmt idempotent, and a comment the light form's
  parameter list cannot place leaves the file untouched (never lose a
  comment). LSP: hover on a closure's `fn` keyword spells the fn type —
  for the light form the inference result, the only place its parameter
  types exist. Pinned end to end: 56 new compiler pins (variants 12,
  From 22, light closures 22) with exact-message voices, leak counters at
  zero, `examples/projects/errgo` (two modules, distinct error enums, From
  impls, `?` throughout, a variant-as-constructor fallback table and a
  light-closure comparator; compiles, runs to its pinned 104492, prints
  its three pinned lines, leak counter 0, formatter-clean), the
  `errgo/from-conversion` claimcheck probe through the real pipeline, and
  the LSP suite green over the new shapes.
- **`showcase/imgkit` — a layered vector-design program, the second
  showcase, and the landing page's design gallery** — ~3,300 lines of rho
  across seven modules (`color`, `shapes`, `scene`, `paint`, `svgout`,
  `scenes`, `main`) plus three drivers: a declarative scene DSL (`canvas
  W H`, `layer`, five closed shapes and the open `line`, attrs `fill op
  rule rot scale trans stroke cap join limit`; every refusal a positioned
  `SceneErr` — short reason, 1-based line, character offset — in the same
  culture as std/parse and std/svg, 16 of them pinned), a shape/layer
  document model over std/geom's Mat2d (degrees convert to radians at the
  one place degrees exist; the style defaults and the attribute loop read
  through struct update with a base), the compositor (`paint.rho`) that
  rasterizes each shape through std/geom's own fill machinery into a
  coverage mask (`fillRings` under the scene's winding rule; a stroke's
  outline at nonzero — the stroke's own law) and blends source-over
  through imgkit's exact integer alpha model (round-half-up quantize,
  `(a*b + 127) / 255` alpha compose, `(s*ea + d*(255-ea) + 127) / 255`
  per channel — opaque paint writes its color bit for bit, the property
  the cross-render law rests on), linear gradients evaluated per pixel
  center in SVG's objectBoundingBox convention, and an SVG twin emitter
  whose `d` strings parse back through std/svg's own parser to the exact
  device points the painter rasterized — byte-identical cross-render
  against std/svg's own renderer on the opaque designs. THE LAW the kit
  is named for: same scene → same PNG bytes — the whole pipeline reads
  no clocks and walks no maps — pinned live by the render-twice-
  encode-twice replay in the demo entry and the pipeline driver's DET
  line. Tested like the std units (`tools/imgkit.test.mjs` compiles
  every driver as a real multi-file project): the pipeline driver's 26
  law lines (the alpha vectors, the transform order, z-order cover and
  blend, the gradient's exact per-pixel bytes, the winding rules through
  the mask machinery, the ellipse and stroke geometry, the round-cap law
  the sweep fix below restored, the cross-render and determinism
  booleans) plus the 16 positioned refusals; the golden checksum line
  per design (PNG bytes + crc32 + xxh64 + the SVG twin's size/checksum);
  the site driver's `@@name WxH`-marked base64 PNGs cross-checked
  against the goldens; the demo entry end to end; the
  compile-twice-same-wasm pin; formatter-clean over every `.rho` file;
  every run leak-free (`__rho_live_objects() == 0`). The landing page
  gains the design section: the build compiles and runs the site driver
  through the real multi-file pipeline and embeds the four designs as
  data URIs under the same marker law `@math` runs on (an unexpanded or
  hand-added `<!-- @imgkit-cards -->` marker fails the build), each
  PNG's own header checked against its marker before it ships. Found
  and fixed on the way: the std/geom round line cap swept its arc
  through the reversed direction and bit into the stroke (see Fixed).
- Three claim-check probes pin the showcase through the real pipeline:
  `imgkit/pipeline-law` (the pipeline driver's stdout, refusals
  included), `imgkit/golden-png-bytes` (the four designs' checksum
  lines) and `imgkit/site-art-no-leak` (the @@-marked base64 PNGs, each
  leak-free) — the claimcheck runner's `SHOWCASE` loader generalizes
  from the mathpaper module to any showcase module (`SHOWCASE <module>
  <driver>`), so a showcase's probes register the same way mathpaper's
  do.

- **the showcase survey's std-ergonomics rows land as std work** — survey
  rows 7 and 8, both hit by the mathpaper typesetter, become real std
  surface, and the emitter that motivated them retires its hand-rolled
  spelling.
- **std/text's character predicates take `char`** (text 1.4.0 -> 1.5.0,
  breaking — the signature change rides the minor under the 0.x law,
  nothing is published yet): `isAsciiDigit`, `isAsciiHex` and
  `isAsciiWhitespace` now accept the character itself, where they took
  `i32` code points and pushed every char-based caller into `as i32`
  casts or hand-rolled range checks; `isAsciiAlpha` joins them (the
  command-name alphabet test the same callers hand-rolled). The signature
  law is spelled in the module header: a predicate is character-shaped
  and takes the `char`; the one i32 spelling std keeps is
  `std/hex::digitVal`, deliberately — it is a decimal-value table lookup
  (a character code in, a number out), not a predicate. Byte-level
  scanners (std/json's walks, demo/tools/rholex) convert their peeked byte at
  the interpretation point with `c as byte as char`: the Latin-1 law puts
  every byte 0..=255 on its own code point, and EOF spelled -1 rides the
  low 8 bits onto U+00FF, a non-member of every accepted set, so every
  documented answer survives the conversion. Adopted across the corpus:
  std/json (10 call sites), demo/tools/rholex (20), showcase/mathpaper's parser
  (the digit runs and the `isLetter` helper are `isAsciiDigit`/
  `isAsciiAlpha` now — five hand-rolled range checks retired). The
  std suite's boundary pins (`dg=`/`hx=`/`ws=` lines) keep their digits
  and gain the `al=` alpha line plus the EOF-ride case on every line.
  The claimcheck probe `std-law/char-predicates-byte-ride` pins the
  conversion law end to end through the real pipeline: one Bytes walked
  through the accepted sets and the boundary characters either side (a
  genuine 0xFF byte among them — indistinguishable from the EOF ride
  after conversion, and in no accepted set either way), one position
  past the end for the EOF itself, then the cast-free char path, all
  leak-free.
- **std/fmt::fixed(v, decimals)** (fmt 1.1.0 -> 1.2.0, additive): the
  emitter's fixed-decimal form the survey registered as missing. Exactly
  `decimals` digits after the point over the exact fixed path's
  one-rounding digits (ties away from zero, bit-for-bit toFixed, the
  shared 0..=27 domain), with the one law the fixed path deliberately
  lacks — THE SNAP: a value whose ROUNDED magnitude is zero loses its
  minus, so -0.001 at 2 decimals is "0.00", never "-0.00", while a tie at
  the cut still rounds away first (-0.5 at 0 decimals is "-1") and IEEE
  -0.0 stays unsigned. No Spec rides along (an emitter's bytes want no
  width, no plus, no padding); nan/inf/-inf print bare, and the honest
  fixed form keeps no exponential cutoff at 1e21. `fmt::f64` itself is
  untouched — its "-0.00" spelling IS toFixed's, pinned bit-for-bit.
  showcase/mathpaper's renderer adopts it: the hand-rolled
  integer-hundredths `fmtP` is deleted and every coordinate prints
  through `fmt::fixed(v, 2)`, with the golden SVG pinned byte-for-byte
  and the two pipeline SVG CRC-32s unchanged — the proof the exact
  one-rounding digits are equivalent to the old scaled-integer rounding
  on the emitter's whole domain. Host twins: fmt_api pins the snap
  spellings, and the seeded toFixed grid drives `fixed` against a
  snapped-toFixed JS twin (the same grid builder, the snap exercised and
  asserted). The claimcheck probe `std-law/fmt-fixed-snap-law` pins the
  whole law through the real pipeline — the divergence pair side by side
  (f64's "-0.00" next to fixed's snapped "0.00"), the tie at the cut
  rounding away before the snap, the unsigned zeros, the carry, the
  cutoff-free 1e21 form, the clamped 27-decimal top, and the bare
  specials — leak-free.
- **field punning in struct literals** — `P { x, y }` is a language form
  now: inside a struct literal (and a struct update's listed fields), a
  bare identifier field means `field: field`, the field name bound to the
  in-scope value of the same name, so a constructor reads like the locals
  it gathers (`Vec3 { x, y, z }` where every writer spelled
  `Vec3 { x: x, y: y, z: z }` — both showcases do it hundreds of times).
  The parser accepts the bare-identifier field form exactly where a struct
  literal is unambiguous (the same head positions the longhand spelling
  takes: `P { x }`, `P { x, ..base }`, statement position, arguments), and
  desugars each pun to the longhand ident at the name's own span, so the
  checker's field type-check and the ordinary "no such field" and
  type-mismatch voices, the RC pass and the lowering all see
  byte-for-byte the expression the pun abbreviates — the pun is exactly
  the longhand copy, no new ownership semantics, and the claimcheck probe
  pins the punned IR equal to its longhand twin's. The scope law: a pun
  needs the name to resolve as a binding in scope; the one diagnostic
  extension is the bare identifier that is NEITHER a field of the struct
  NOR a binding in scope — `'z' is not a field of struct 'P' and there is
  no binding 'z' to pun`, one pointed error instead of the longhand pair
  (no such field + an undefined variable), while a bare identifier that is
  a real field with no binding gets the ordinary undefined-variable voice
  and a punned name that IS a binding gets the ordinary no-such-field
  voice. Struct patterns keep their own shorthand (a bare field binds a
  NEW local), so the two bare-identifier forms never meet. The formatter's
  canonical form: punned and longhand are both accepted input and the
  written form is preserved — a punned field prints punned, and longhand
  `x: x` does NOT normalize to `x` (matching rustfmt; pinned both ways,
  fmt∘fmt idempotent, the never-lose-a-comment law untouched). The LSP
  keeps punned fields on the longhand field's class: semantic tokens color
  a punned field `property` (a use, not a declaration) with the `..base`
  expression still a variable, hover on a punned field is the field hover
  (`(field) P.x: i32`), go-to-definition lands on the field declaration,
  and field-name completions count a punned field as provided
  (`P { x, ` stops offering `x`) while a longhand value (`P { x: y, `)
  does not. `examples/79-struct-punning.rho` showcases the form with
  pinned output, and `spec/overview.md`'s composite-types bullet carries
  the syntax, the scope law and the canonical-form decision. Pins: a
  21-test punning suite (parser heads, the desugared shape, written-order
  through punned inits, generic and value-struct bodies, the extended and
  ordinary diagnostic voices, refusal paths unchanged, formatter laws),
  the LSP surfaces suite, and the claimcheck probe
  `structlit/field-punning-law` — punning-heavy construction through the
  real pipeline, IR-equal to the longhand, leak-check 0.

- **the collection-ergonomics landing: builtin Array equality, the eight
  Array methods, and std/arrays + std/iter** — the capability survey's rows
  P1-9 and P1-10. Builtin structural equality (`==`/`!=`) now answers for
  `Array[T]`, `[T; N]` and `Bytes` under the tuple comparison's own element
  law, spelled once for every structural carrier: unequal lengths answer
  false without touching an element; equal lengths walk element pairs
  (strings by content, Bytes bytewise, nested arrays and tuples
  recursively); a struct/enum element — even one with an `impl Eq` —
  refuses at compile time with the tuple wording's message, because element
  comparisons inside a synthesized comparison are not wired for user impls.
  `[T; N]` compares member-wise (a fixed array is an inline group, so the
  expansion is straight-line, no loop); `Bytes` rides the hash tables' own
  borrowed key comparator. The Array method surface gains `insert(at, v)`
  (push's growth law, the tail slid up, the final store carrying the
  bounds record), `removeAt(at)` -> T (the take carrying the same
  bounds-record family — an empty array traps "index 0 out of bounds
  (length 0)", pop's empty law generalized to the index spelled), 
  `contains(v)`/`indexOf(v)` (the equality walk with a predicate-free
  value; unsupported element types refuse with the pointed search message),
  `first()`/`last()` -> Option[T], `clear()`, and `truncate(n)` (the std
  clamp law: n clamped into 0..len, never traps, heap tails die through
  pop's law). All eight document in the builtin tables (param names the
  ABI law rides on), complete from the LSP with the element type
  substituted both directions, and the compiler suite pins every law
  including trap records and leak-freedom. The std side: std/arrays 1.0.0
  (concat/slice/copyOf moved out of std/sort 1.2.0 -> 1.3.0 with the three
  `sort::` spellings kept as delegating aliases so no caller breaks, plus
  `repeat`, `range` with THE STEP LAW pinned — step 0 answers empty, a
  direction that cannot reach end answers empty, end exclusive — and
  `joinChars`, the Array[char] twin of std/text::join, which stays the
  Array[string] spelling it always was), and std/iter 1.0.0 (the eager
  combinators over Array[T]: map/filter/fold, the three concrete sums
  i32/i64/f64 with the honest no-numeric-trait scoping in the unit header,
  maxBy/minBy over a caller's strict-weak ordering with the
  first-of-equal law, count/any/all/position, clamping take/drop, reverse
  delegating to sort's, forEach; NO lazy iterators — the unit header
  states the alloc-per-combinator law itself, and a chained pipeline
  driver pins zero live objects). Drivers std/tests/arrays_api.rho and
  iter_api.rho pin exact stdout leak-free; two claimcheck probes
  (std-law/arrays-unit-surface, std-law/iter-unit-surface) carry both
  units through the real pipeline. tools pins the drivers, the version
  audit carries the two landed rows and sort's minor; the site's unit
  lists, taglines and card needs (sort now reaches std/arrays) stay in
  step at 39 units. compiler 3146/0 (the 37 new collection-equality pins included), lsp
  green with the method-surface rows substituted, claimcheck 486/0.
### Changed

- **The playground fills the viewport** — the page's layout becomes a
  full-height app frame (one CSS block scoped by `body:has(.pg-main)`):
  the document never scrolls on the playground route, the editor takes
  the remaining height with a 140px floor and the panels scroll
  internally, the phone breakpoint keeps one viewport tall with a single
  internal scroller, browsers without `:has()` keep the page-flow
  fallback, and every other page is untouched. Geometry-verified zero
  overflow at desktop light/dark and phone; a live compile+run inside
  the frame confirms the worker, the time limit and the engine behavior
  are unchanged.
- **A single-line `if` expression survives the formatter.** `let i0 = if
  seg == 0 { 0 } else { seg - 1 };` used to reprint as five lines at every
  width, so formatter-clean code grew helpers purely to keep small
  conditional bindings readable — showcase/mathpaper's `boxAsc`/`boxDesc`
  existed only because of this wall. The printer keeps the chain on one
  line when the author wrote it on one line and it fits the 100-column
  budget (the statement-level width law measures the whole flat line, and
  a line whose overflow no break point can shorten keeps its one-line form
  as before); when it misses the width the chain breaks at the established
  branches law. The law runs one way only: a chain written across lines is
  never merged into one, a comment inside the braces still forces the
  multi-line form (placed on its own line, never lost), and fmt∘fmt is
  idempotent in both directions. Whole chains decide together — a written
  one-line `else if` ladder stays flat as a unit, and one multi-line link
  keeps the whole ladder multi-line. The fuzz's char generator now writes
  one-line ifs too (~194 per 1,000 programs, measured by `--emit-rate`),
  and the AST-equality and idempotence oracles hold over the same 4,000
  seeds. Pinned both directions in the formatter suite, and the corpus
  adopted the flat form: the two glyph-metric helpers are gone, their call
  sites carry the ifs inline as one-line bindings, and the showcase
  pipeline's rendered formulas are unchanged.
- **`Bytes` concatenation refuses with the path named** — the checker's
  diagnostic for `+` and `+=` on `Bytes` operands names the blessed
  spelling instead of the generic numeric-operand wording: "cannot
  concatenate two 'Bytes' values with '+'; append into one buffer with
  std/bytesio's extendFrom instead" (a non-Bytes right operand gets the
  mismatch twin). The refusal itself is deliberate and unchanged — the
  row-10 decision: `std/bytesio::extendFrom` into a buffer the caller owns
  is the concatenation path, and a `Bytes += Bytes` kernel would be new
  runtime for what `Bytes.push` already amortizes in place, so the `+`
  table stays numeric and the diagnostic carries the instruction.

- The README's std size claims are re-measured rather than inherited:
  the per-unit `Lines` column and the total (~20,600 across the 34
  units, up from a drifted ~20,470 — 24 of the 34 cells had drifted,
  `nn` worst at roughly double its printed size) now carry the counts
  `wc -l std/*.rho` gives at this tree, each cell to the nearest ten,
  and the repository-layout table lists the probes directory (today
  `lab/probes-archive/`) — the earlier one-off
  measurement harnesses and the perf-attribution sources the compiler
  comments cite — which was tracked but invisible in the layout.
- Computed-fill pre-sizing: a fresh array plus a counting push loop storing
  one computed scalar per iteration — the lab fir/fnv fill shape, and every
  hand-rolled "build a buffer element by element with a known size" loop —
  now compiles to one exact-capacity allocation plus bounds-proven element
  stores instead of a doubling push sequence, with the length written once
  after the loop. The rewrite reuses the preallocating constructors the
  `Type.new(n)` sugar shipped (no new runtime code) and emits the same
  bounds-proven store shape the range-analysis elision produces, so the
  loop hoist and strength reduction treat the rewritten loops like
  hand-preallocated code; the LCG recurrence unroll, whose law demands the
  store shape, now composes on the rewritten fills for the first time. The
  uniform-constant fills keep their one-instruction `memory.fill` (the
  bulk-fill rewrite is untouched and runs first); heap-valued pushes, moving
  bounds, guarded bodies and every shape the recognition cannot prove keep
  their pushes. Measured (same-process interleaved A/B against the
  compiler as it stood before this change, checksums bit-identical every call, 2026-12-17 on a
  contended box — walls provisional, pages exact): peak linear memory fir
  685 -> 257 pages (-62.5%), fnv 45 -> 17 (-62.2%), luma and mandel
  unchanged; wall fnv -27%..-55% across five runs (median of medians about
  -41%), fir negative in every round (-2%..-12%, its fill is ~10% of its
  runtime), luma and mandel ride the noise band. Module bytes grow where
  the store loop is inlined and the newly-composing LCG unroll duplicates
  the fill body (fir 4875 -> 6036 B, fnv 4490 -> 4788 B). Pinned by a new
  `opt/presize-fires` claimcheck probe and 17 compiler tests (value-
  identity twin against the push semantics through the LCG unroll's group
  stores, zero/negative bounds, append-after-fill, and the refusal edges:
  uniform constants, heap values, second calls, span-written or moving
  bounds, guarded bodies, non-canonical steps, second fill loops,
  non-fresh receivers).
- The std sources spell their bit work through the compiler's integer
  bit intrinsics wherever the old form was an exact hand emulation of
  one: `std/bitset::count` drops its SWAR expansion for one `popcount`
  per word; `std/hash`'s CRC-32 table/register steps, CRC-64's register
  byte, XXH64's avalanche shifts and SipHash's round rotations become
  `shr_u`/`rotl` calls, and the shift-shift-or helper (`xxhRotl`) goes
  away — every shift amount is a literal in 1..63, so the one-instruction
  forms are exact; `std/random`'s splitmix64 xor-shifts, the f64
  extraction and the mulhi 32-bit halves become `shr_u`, the xoshiro
  output rotations become `rotl` (both shift-shift-or helpers gone, one
  spelling left); and the byte writers across `bytesio`, `wav`,
  `image`, `inflate` and `base64` push `shr_u(k)` extractions where they
  used to push `x >> k & 0xFF` (each store keeps the low 8 bits, so the
  bytes are identical). Digests, streams and generated files are pinned
  unchanged by the existing suites — the fixed xoshiro sequence, the
  XXH64/CRC-64 check values, the round-tripped codecs — with one
  `popcount` or `shr_u` now one wasm instruction where a multi-instruction
  idiom ran before.
- Every runnable rho code card on the site opens in the playground, and
  the documentation pages read like documentation. Each card's bar carries
  a build-time "Run in playground" affordance — guide, examples gallery,
  landing tour, spec and std cards, plus the interop vite-project trio,
  whose every card opens the whole three-file build — whose href carries
  the card's own shown source in a `?code=` query (the root file, one
  `file=` param per further pane of a multi-file card), so the link works
  without JavaScript and the playground's bootstrap loads the program on
  mount; the extern-carrying `src/app.rho` card is the one rho card
  without a link, because the site's run worker binds no `env` externs to
  run it. The cards also gain a Copy button (the card's exact source; a
  multi-file card copies every pane under a `// file:` header). The guide
  and the spec overview render their body prose in the full text ink
  instead of the muted secondary color, card bars keep their controls on
  one row under pressure (the file name ellipsizes), and the padded prose
  the pages carried gets a trim — the seven padded passages lose about a
  third of their words with every law and constraint kept, the Chinese
  mirrors riding along.
- The showcased examples get a quality pass, from `01` through the two
  new files: every file audited for a title that says what it teaches,
  single-topic shape, pedagogical (not padded) comments, and idiomatic
  std usage. `02` drops the bolted-on overload teaching (now `52`'s
  topic); `20-strings` is rewritten to name the bytes-vs-characters law
  it demonstrates instead of bare counting; `44-audio-chain` and
  `43-mlp-xor` collapse their Result-match pyramids into `?` chains in a
  `Result`-returning helper (main cannot return `Result`, and the
  examples now teach that shape instead of seven unwrap wrappers —
  `45-nn-train` keeps four documented-success unwraps, the aliases
  gone); `42-video-motion` swaps ~55 lines of hand-rolled byte plumbing
  for `intoBytes` + `bytesio::extendFrom` (its plane builders now
  produce `Bytes` directly); `48-compress`'s log-line helper rides the
  same two calls instead of re-deriving `chars()` per byte; `26`'s
  bounds-check prose is halved to what the code does not say; wrong or
  confusing comments are fixed (`13`'s "course pi", `23`'s phantom
  guard, `25`'s stability law, `31`'s loop-comment mismatch, `12` now
  states the `as`-binds-tighter-than-unary-minus trap its parens dodge);
  `07` spells `name.len()` like the rest of the corpus. The defensive
  `0 - 1` / `math::acos(0.0 - 1.0)` spellings disappear everywhere —
  `-1` and `-1.0` compile, and the corpus now says so (the one
  intentional survivor is `12`'s `(0.0 - 1.5e20) as i32`, whose parens
  are the lesson). Every rewritten file compiles, runs to its pinned
  output, and is formatter-clean; outputs are byte-identical except
  where the example's expect was rederived with it (`02`, `20`).
- The `rho_abi` custom section carries each exported function's SOURCE
  parameter names, and the generated TypeScript surfaces spell them. ABI
  version 2 (a clean break while unpublished — version 1 carried kinds
  only, so a v1 module's declarations cannot be spelled with source
  names, and the reader refuses a v1 section exactly the way it refused
  the pre-release layouts) extends every fn signature — the export table
  and the extern import table alike — with one name string per parameter
  after its value: the rho source's identifier, empty for the compiler's
  own plumbing entries, which are never declared. The raw declarations
  (`rho build --dts`), the ES-module glue's declarations and its
  TypeErrors (`rho build --web`, `--lib`, the vite plugin's generated
  `.d.ts` beside every `.rho` import) all name parameters from the
  section — `pub fn setPin(pin: i32, high: bool)` declares
  `setPin(pin: number, high: boolean)` and its wrong-call messages say
  `parameter 'pin'` where they said `arg0` — falling back to the
  positional `argN` spelling for a parameter the section does not name
  (a hand-built module's empty name, a reserved word, a name an earlier
  parameter of the same signature took), with the fallback law shared by
  every flavor through one helper so the spellings cannot drift. The
  manifest's `[web.views]` keys stay positional (`arg0`, `result`) on
  purpose: a manifest keeps meaning the same slot whatever its
  parameters are later renamed to in the source. Generated `.d.ts`
  headers now state the cross-module naming law in every artifact (the
  module-prefixed type names two modules' files rely on), and the
  `--lib` story's tests prove the whole law end to end: a strict
  TypeScript app importing TWO library artifact sets — one named from
  the file's stem, one from the package name, never a generic shared
  name — type-checks under `tsc --strict`, calls both modules through
  the named parameters, and asserts the answers.

- The website's navigation is grouped, and the landing page is short. The
  topbar's per-page link lists — each page hand-authoring the same ten
  entries — collapse into one chrome-level structure of four stable
  categories, identical on every page: Learn (guide, spec, examples),
  Reference (std, api, bench), Ecosystem (interop, playground) and
  Project (changelog, GitHub). On a desktop each category is a disclosure
  button with a dropdown panel of its pages — hover or click opens one
  panel at a time, Escape or an interaction outside closes it and the
  focus returns to the button — and at phone width the same structure
  becomes the drawer's collapsible rows, opening pre-expanded onto the
  current page's group. The group holding the current page is marked, the
  page's own link keeps `aria-current`, and the keyboard-walk test pins
  the panel open, the Tab order inside it and the Escape close. The
  landing keeps four sections — hero, tour, numbers, install — measuring
  6349 px tall at a 1280-wide window against 9175 before (7689 against
  12478 at phone width): the six-ideas language grid and the interop
  teaser were cut as duplicates of pages that carry them in full (the
  spec overview and the interop page's live demo), the tour head keeps
  the language-overview signpost, and the tooling section moved to the
  guide. The topbar's version tag is no longer hand-copied: prepare.mjs
  reads the workspace root package.json and generates
  `app/data/generated/site-version.ts`, the chrome renders its
  major.minor form, and a test pins the rendering against the same
  package.json, so a version bump the build has not seen fails twice.
  The budgets track what moved: site.css gains the dropdown panels and
  the drawer rows (13.59 KB gzip measured, 15 allowed), the guide chunk
  gains the relocated tooling copy (26.7 measured, 29 allowed), and the
  landing chunk drops to what the trimmed page carries (9.3 measured,
  11 allowed).
- The std library's API documentation is complete, and stays that way. A
  cell-by-cell survey through `rho doc`'s own generator counted 517
  top-level pub cells across the 34 units and found 65 empty ones in 25
  units — `std/checked`'s whole arithmetic surface (22 functions: the
  checked, wrapping and saturating forms at both widths, each with its
  exact overflow law), the error shapes of the codecs and parsers
  (`Base64Err`, `HexErr`, `BioErr`, `InflateErr`, `CsvErr`, `IniErr`,
  `ParseErr`, `JErr`, `WavErr`, `TimeErr`, `Utf16Err`, `Latin1Err`, the
  `ImageErr` and `NnErr` enums), the value shapes (`Json`/`Member`,
  `Deque`/`Pop`, `Heap`/`Popped`, `Omap`, `Gen`/`Report`,
  `Xo`/`Gauss2`/`Shuffled`, `Duration`/`Civil`, `WavData`, `BitW`,
  `Bitset`, `Instant`, `BenchResult`, `Spec`, `Suite`, `Utf8Err`,
  `Utf8Feed`, `Utf8Fed`), and the two undocumented functions
  (`text::compare`, `bytesio::loadBE`). Every cell now carries a
  precise `///` run in the documented units' style — positions spelled
  exactly (byte offset, character index, 1-based line/column, cursor
  asked-at), overflow and rejection laws matching the implementations —
  most lifted from the plain `//` notes that already sat above the
  declarations where the generator never read them. `rho doc` closes
  the one render gap the survey exposed: trait and impl methods now
  carry their own `doc` field (additive to the JSON the site consumes;
  the markdown render puts a method's run under its signature bullet as
  an indented continuation). Completeness is pinned by
  `tools/std-doc.test.mjs`: it runs the generator over every std unit
  and fails on any empty pub-surface doc cell, listing every offender
  (the explicit allowlist is empty and stale entries are refused, so
  skips stay commented, never silent). The api chunk budget tracks the
  reference's new payload (41.26 KB gzip measured, 43 allowed).
- The playground treats the standard library as always importable: a typed
  `import "std/json";` resolves the moment it compiles, with no picker and no
  file joining the project — the tab strip's std select is gone, and a std
  unit is never a tab. Every unit's source now rides the site build as one
  generated module (`app/data/generated/std-sources.ts`, written by
  prepare.mjs from the repository's `std/*.rho` byte for byte), fetched by
  the page as its own lazily loaded chunk on the first std import a program
  declares (610.9 KB raw / 177.1 KB gzip measured; strictly outside
  compiler.js, which is unchanged) and answered by the project resolve's new
  std layer under the open tabs — `PlaygroundProject.std`, consulted after
  `files`, so a project file of the same name keeps precedence and the
  visitor's file list stays theirs. Only the units the program actually
  imports are loaded and compiled; their surfaces keep serving the language
  services (completions after `json::`, the auto-imports) and the quick
  fixes' std tier exactly as before, and a misspelled unit still names its
  close spellings — now without a failed fetch behind it (the 404 noise is
  gone). The extern-carrying units go through the same door: a typed
  `import "std/clock";` runs in the playground's worker with the host clock
  bound.
- The interop story ships its publishing shape: the `rho_abi` format version resets
  to 1 — ABI v1 is the first published ABI, and the version bumps only when a
  published ABI changes incompatibly — because nothing is out yet for a pre-renumber
  module to exist against: the development numbering (1..5) lives only in this
  repository's history, no migration shims exist or are needed, and every reference,
  test pin, spec line, glue comment and probe now reads 1 (`RHO_ABI_VERSION`, the
  generated declarations' and glue's version headers, `package.json`'s `rho.abi`).
  Publishing itself arrives with `rho build --lib`, which writes the artifact set a
  TypeScript app installs as a package into one `--out` directory (default `dist/`):
  `<name>.wasm` compiled as a library — the reachability roots are the `pub fn`
  exports alone, so a `main` in the sources is dead code there (not exported, no
  `_start` wrapper, no `proc_exit` import) and everything the exports never reach is
  tree-shaken with it — `<name>.js`, the module-prefixed `--web` glue plus a default
  export that reads the sibling `.wasm` (Node fs or fetch) and instantiates a fresh
  module per call, `<name>.d.ts` (the glue's declarations plus that default's
  signature), and a `package.json` skeleton (`name`, `version`, `exports`, `types`,
  `files`, and a `rho` marker naming the module) that `npm pack` and `npm publish`
  accept once the author fills the real name and version in. Because every generated
  TypeScript name carries its module's name, two libraries install side by side
  without colliding; `@play-rho/vite-plugin` recognizes an installed package by the
  `rho` field and serves its prebuilt wasm through the same glue, in dev and in
  `vite build`, with the package-flavored import (`import loadGeomlib from
  "geomlib"`). The README's interop section documents the flow in install-based
  spellings (`npm install @play-rho/cli`, never a checkout path), `demo/interop/js-caller`'s
  build now resolves the CLI through the package graph (the workspace build stays as
  the checkout fallback), and `examples/projects/library` is the whole pair in miniature — a
  vendored no-main library and a consumer — whose vendor builds through the same
  command. The proofs are real, not prose: two packed libraries installed together
  type-check under one strict TypeScript program that passes values across both
  boundaries and runs in Node (the mis-typed twin is refused), the packed tarball
  alone installs into a bare npm prefix and answers from there, and the two-package
  vite app builds and serves in both modes.
- Appending a scalar to a string stops allocating the intermediate one-value
  string. `s += "${expr}"` where the interpolation carries exactly one scalar
  piece (`char`, `i32`, `byte` or `i64`) now lowers to one
  `rho_str_concat_char`/`rho_str_concat_i32`/`rho_str_concat_byte`/
  `rho_str_concat_i64` call that formats the piece straight into the
  accumulator's buffer — in place when the accumulator is the only strong
  reference (the same reuse law and doubling growth `rho_str_concat` already
  applies), one fresh copy otherwise — where the old lowering first formatted
  the piece into a fresh string, paid one allocation and one drop per appended
  character or digit, and only then appended. The formatting laws are the
  interpolation pieces' own (shared module-level with the concat bodies: the
  same surrogate normalization, digit ladder and UTF-8 encoding), the consuming
  RC shape at every append site is unchanged, and the four spellings that must
  not fire (a non-empty text piece, two or more pieces, a float or bool piece,
  a plain string append) keep the generic path. Same-process interleaved A/B,
  bit-identical outputs (provisional, contended machine — quiet re-take owed):
  a char-per-append loop over 2.88M characters 0.21x wall, i32 digit appends
  0.27x, byte appends 0.24x, a 3×262k-append mixed accumulator 0.27x, and the
  nibble-encoder shape (lookup cost dominating) 0.82x. Every `std` text path
  that appends per character — `substring`, `replaceAll`, `reverse`,
  `latin1Decode`, the hex/base64/hash encoders, `bigint`'s decimal builder —
  rides the lever with no source change. 13 unit tests and 3 claim-check
  probes pin the fire/refuse law, the value identity, the ASCII-flag rule on
  mixed-content accumulators, and the double-main re-entry shape.
- The std/nn elementwise family and the two SGD steps join the four-lane
  SIMD walk, and denseBackward's db rides a four-column one. `add`, `sub`,
  `hadamard`, `scale`, `sgdStep` and `sgdMomentumStep` walk FOUR elements
  per step through f32x4Add/Sub/Mul — the same one IEEE operation per lane
  in the scalar order, so the vector form is bit-identical to the scalar
  loop for EVERY input, NaN payloads and signed zeros included (the width
  comes from independent cells, never from reassociating a sum), the last
  n % 4 cells scalar. db — reduction-shaped, refused when the SIMD surface
  first landed — splits into per-column chains, bit-exact but only ~1.1x at
  4096x256 (provisional, contended machine): the accumulator chain, not
  the loads, sets the pace. Still scalar, reasons re-checked against the
  current compiler: the single-chain reductions (`sum`, `mean`, `mse`),
  maxpool2d's and relu's strict-`>` chains (still no lane compare or
  blend), adam's f64 epsilon add, the interleaved-RGB pixel math (no
  widening/shuffle/gather op), dsp's f64 FFT (no documented f32 contract)
  and video's byte planes (the law no longer blocks meanLuma's
  order-independent sum — the missing byte-widening load does). Interleaved
  median-of-15 A/B, checksums asserted before timing, grids carrying
  signed zeros and NaNs (provisional, quiet re-take owed): elementwise
  1.9-2.0x, sgdMomentum 1.8x. 3 claim-check probes pin the differential
  bit-exactness through the real std unit (424 GREEN / 0 RED).
- The site's remaining doc pages finish the full bilingual pass, and the
  switch's rendering bugs go with it. `/guide`'s seventeen sections,
  `/interop`'s annotated card captions (`library.js — excerpt`,
  `app.rho.d.ts — …`, and friends) and its boundary table's `(result)` cell,
  the examples gallery's group prose and every example title — 46-picture-ppm
  had joined the gallery without its Chinese title — the std reference's
  per-unit `source ↗` links, and the api page's generated prose (the builtins
  head and lede, the per-type `methods` labels, the no-exports fallback) all
  swap with the language now. Ten captions and ledes carried their `<code>`
  markup through a textContent swap (plain `data-i18n` instead of
  `data-i18n-html`), so switching rendered literal `<code>` tags mid-page on
  `/interop` and `/api`; they swap as HTML. Drift pins hold the localized
  generated content to its sources: every gallery example needs an
  `EXAMPLE_TITLES` entry whose English equals the file's `// title:` header
  and whose Chinese is nonempty (the pin caught 22-tuples' stale entry), and
  every `std.unit.<name>` tagline must equal the header the build parses out
  of `std/<name>.rho`. The api page gains its first browser test; the guide,
  examples, std and interop suites switch both ways. api chunk 39.26 KB gzip
  measured (37.7 before), ceiling 39 → 40.
- The spec page catches up with the shipped language: the hand-ported fragment gains the
  six sections it lacked — SIMD vectors (`V128`), collection literals and constructor
  sugar, function overloads, documentation (`rho doc`), the formatter (`rho fmt`) and
  Modules and WASI (the page's section 8) — each adapted from `spec/overview.md` and
  mirrored 1:1 in the Chinese fragment, with three new runnable cards (an f32x4 probe, an
  array/map/set literal pass, a two-`sum` overload set; 6/52/65) and static cards for
  `rho doc`'s output shape and a real `rho fmt` before/after. The stale wordings go: the
  pipeline now says a default build imports nothing in the `rho` namespace (the opt-in
  `rho.oom` hook is the sole exception), and the roadmap says the packages are prepared
  for npm (pack-level release gate; publishing awaits the owner's word) instead of
  claiming publication; the page-only Safety section carries a one-line provenance note.
  The four changelog bullets below that had accumulated without their Chinese mirrors
  (the media view, coverage round 4, the stdin move, the loop hoist) are translated in
  this pass, so the EN/zh parity gate is green again.
- Coverage audit round 5 works the same discipline over the newest
  surfaces. The typed-array boundary's edges close: payloads landing
  exactly on the 64 KiB page bound (and one element past it) cross
  element-exact, the typed arrays cross a struct-in-struct composite at
  depth two with the refusal naming the full field path
  (`o.inner.words[0]`) and the `.d.ts` nesting the interfaces, every
  family's zero-length view is the exact class registered and releasable,
  release ordering interleaves across kinds (reverse order,
  create-after-release, a recreated view is a fresh registry entry), the
  `ArrayBuffer.isView`-widened `release()` reads its nearest non-view
  neighbors by the registry and not the class (a DataView and a sibling
  instance's view ride the registry-miss refusal, `null` the not-a-view
  one), the strict `[web.views]` table spellings name their own types
  (`found string`, a numeric spec, the empty table's `names no value`),
  one export carrying both a view-configured and a copy parameter of the
  same kind keeps the copy union on both with no release machinery, and
  the extern side's export-side law is pinned on the result too. The
  pre-sizing pass fills its recognition edges: every slot width fires
  (f64 through the 8f constructor, `Array[byte]` through the 1 twins,
  bool and char through the word tags — bit-exact run beside), the LCG
  composition is now PROVEN firing rather than inferred (five element
  stores replace the one push, 4 group clones + a verbatim tail), and the
  unrolled fill is exact at the group edges (a multiple of four, fewer
  than one group). The std edges: bitset `count` reads all-ones words at
  their 64 edge, the hash hex helpers spell the sign-bit i64 and an
  all-ones-seeded XXH64 joins the vectors, and splitmix64's counter wrap
  plus the top-of-i64 `nextIntIn` ranges join the fixed-seed laws. Cov4's
  dead-code list is proven unreachable as claimed, not removed: the
  scanner's `v128.const`/`i8x16.shuffle` arms — an independent decode
  sweep over the full SIMD surface shows no emitted body ever carries
  sub-opcodes 12 or 13 (and the 0xFD arm's live shapes get their first
  hand-assembled pins); the binop table's `OP_UNREACHABLE` defaults — the
  full (operator, width) matrix of all 21 integer and 13 float operators
  executes without a trap while the float math methods on int receivers
  and the int bit methods on float receivers are refused by name; the
  collection literal parser's defensive set arm — the empty map is
  spelled by `{}` alone across every shape the scan promises; the CLI's
  no-abi branches — every compiled module carries a readable `rho_abi`
  section even with nothing on the boundary, and `generateGlue`'s
  `undefined` contract for foreign or stripped modules is pinned. No
  reachable path turned up anywhere in the list.
- Coverage audit round 4 pins the newest surfaces' negative and edge
  laws. The V128 windows get their second half: checked STORES record the
  same OOB shape as loads, a negative index cannot slip past the unsigned
  window check, a not-multiple-of-4 length admits its fitting tail and
  refuses the next index, Bytes windows round-trip at odd (unaligned)
  byte indexes, and the `+Unchecked` spellings are bit-identical twins of
  the checked ones wherever the window fits — every refusal's family
  code pinned beside its message. The coalescing pass gains its negative
  pins (a `replaceLane`'s VALUE operand counted and renamed like `src`;
  a v128 copy past a rewrite of its source keeps the copy — the veto,
  pinned at the IR level, plus its folding twin); the fuzz grammar learns
  V128 and 700 gen seeds ran clean through it; five probes join the
  claimcheck (RED=0). The web glue's remaining cells close: an
  Option PARAMETER maps null to None and a value to Some (any non-null
  garbage reports the inner phrase alone), i64 rides exact bigints past
  2^53 and at both range ends, and a struct Err payload hands the
  converted object to the thrown RhoError, all spelled in the .d.ts. The
  run worker ignores an answer arriving after its limit answered
  timedOut; a program that prints before it traps reports only the
  failure line (pinned as-is, the panel's rendering branch named); the
  LSP memo pins its last edges — a content swap preserving the mtime
  stays invisible (the mtime-keyed law's blind spot, pinned as-is), a
  rename re-analyzes into cannot-resolve; std/json's truncated-`\u`
  escape pins its `bad \u escape@3` position through the driver.
- The playground's program input (stdin) moved out of the topbar's
  button row into the editor column — a labeled strip between the tab
  bar and the editor, where it feeds — and the page hint's redundant
  "a program exports main" sentence is gone (the Result panel's
  `main() → value` line and the exports panel's own empty state already
  say what a program is). The Exports panel is unchanged.
- The playground page now reads top-down like the program it hosts: the
  code first — the editor with its file tabs — the program input below
  it, then the actions and the outputs those actions produce. The example
  picker, the Format/Rename/Download buttons and Run left the topbar's
  button row for an action bar that sits between the input panel and the
  Result panel (Run stays the one primary action; the tool buttons keep
  the quiet style), the Result and Diagnostics panels moved under that
  bar in the editor's column, and the reference panels (Outline,
  Exports, Module, Share) keep the side column. The input is one of the
  page's panels now: its header row carries the label beside the
  Load-file strip (which stays with the input it feeds), and the drop
  cue paints the panel's own border. The helper paragraph at the page's
  foot is cut to what the controls cannot say themselves — the keyboard
  chords, the main-tab rule, the media rendering and the stdin text law
  Load file rides — and the idle captions that restated the Run button
  ("Press Run to compile and execute", "Run to measure the compiled
  module", the exports panel's doubled empty state) are gone with it.
  Two honesty fixes ride along: the `hidden` attribute beats a class's
  own display, so stdin's Clear button actually disappears in text
  mode, and the editor shows the site's keyboard-focus ring when Tab
  enters it. The tests pin the new shape in the live DOM — the reading
  order editor → input → actions → result → diagnostics, the topbar
  free of the page's controls, and the tab walk's two segments (the
  editor is the walk's boundary, Tab indents inside it; the second
  segment runs from the input strip to Run). Budgets hold without
  moving: site.css 14.38 KB gzip measured (15 allowed), the playground
  chunk 162.45 (164 allowed).
- The website's spec, style-guide and changelog pages are bilingual. The
  language switch now swaps each page's body region, not only the chrome:
  `/spec/style` renders the parallel `spec/zh/style.md` (whose headings pin
  the English anchors with explicit `{#slug}` markers), `/spec` mirrors its
  hand-ported fragment with a fully translated parallel fragment
  (`src/spec/index.zh.html` — same section ids and outline anchors, the two
  runnable code cards verbatim, decorated by the same build pass so the
  Chinese cards compile and run too), and `/changelog` renders
  `CHANGELOG.zh.md` merged release by release over the English structure —
  Unreleased and 0.1.0 translated in full, a release the translation has
  not caught up with falling back to English (the rule is stated on the
  page in both languages). The English-only chrome notes are gone.
  `spec/zh/overview.md` translates the repository's specification document
  in full. Drift pins hold every pair together — overview heading count
  plus a pinned heading hash, style-guide slug parity, changelog release /
  section / bullet counts — and each zh body rides its own lazily imported
  chunk (spec-zh 25.62, spec-style-zh 3.65, changelog-zh 76.41 KB gzip
  measured, budgets pinned).
- The loop hoist absorbs the loop's own length reads (hoist.ts): inside a
  loop whose body provably cannot change any object header, every
  annotated len-shaped call site — `rho_array_len`/`rho_bytes_len`, plus
  `rho_str_len`, the one collection len the emitter never expands in
  place — is replaced by a copy of the one length local the pass already
  hoists before the loop, so the natural `while i < a.len()` spelling
  compares against a single prologue load with no call left in the loop,
  the same shape the hand-hoisted `let n = a.len(); while i < n` spelling
  emits (coalescing folds the copy into the comparison). Borrowed calls
  only — an owned site keeps its receiver drop — and every refusal case
  keeps its per-iteration call: a push/append in the body, a rebound
  receiver, a nested loop with a mutation, a foreign call. Value-identical
  by construction (the call it replaces already read the hoisted word), a
  length read can neither trap nor allocate, and the deleted call was
  borrowed, so no drop moves. Probes pin the collapsed shape, the refusal
  and the string run's leak-freedom (`opt/condlen-*`); same-process A/B
  on a contended machine (quiet re-take owed): the condition-spelled
  array loop -11% under V8 and -16% net of process start under wasmtime,
  the string loop -28% gross / -44% net under wasmtime (V8 inlines the
  tiny helper, muting it there), fir and luma unchanged.
- **Breaking (TypeScript surface only): the glue's and declarations' generated
  TypeScript names carry the module's own name as a prefix.** Every CLI glue
  used to export the same bare names — `RhoModule`, `RhoError`,
  `RhoImports`, `LoadOptions`, `load`, and composites under their declared
  spellings — deduplicated only within one file, so a TypeScript app
  importing TWO rho modules' glues collided on `RhoModule` and on any
  composite name both modules declared (`Point`). Now a module named `app`
  (the manifest's `module-name`, else the output artifact's basename; the
  vite plugin: the `.rho` file's name) declares `AppRhoModule`,
  `AppRhoError`, `AppRhoImports`, `AppLoadOptions`, the `loadApp` entry, and
  prefixed composites (`AppVec2`) — two glues import into one source with
  zero identifier collisions, a derived name can never take a composite's
  spot (the derived names are reserved first; a rho `struct RhoModule`
  becomes `AppRhoModule_2`), and the error's runtime `name` property stays
  the stable `"RhoError"` value. `rho build --dts` prefixes its imports
  interface the same way (`ExtRhoImports`); its `export declare function`
  lines keep the wasm export names — they name real exports, and plain
  import aliases namespace them. The JS glue's behavior is unchanged; only
  exported binding names moved (callers: `load` -> `loadApp`, the error
  class -> `AppRhoError`). Nothing is published yet, so this is a clean
  break, not a deprecation cycle — a deprecated `RhoModule` alias would
  collide across two modules exactly like the bare name did. A generator
  call that passes NO module name keeps the legacy bare spellings. A new
  multi-module test builds two modules each declaring `struct Point` and
  `enum Color` with different shapes, imports both glues into one
  `@ts-check`ed source, `tsc --strict`s it, drives real values through both
  boundaries, and refuses the cross-module `Point` mix-up.
- Audit round-2 std cleanups, behavior-identical and driver-pinned:
  fmt and props cut through std/text's substring (private copies
  deleted; fmt's unused-import dce bound moves 400 -> 700, measured
  292 -> 608), text::padStart repeats its pad column once, dsp's
  fft/ifft and parse's parseI32/parseI32In use `?`, omapKeys and
  omapValues iterate for-in, bigint's bare `Some` sites spell
  `Option::Some`, and the per-char append sites are mapped in
  lab/notes/std-string-append-sites.md for a future lever.
- Bulk copy/fill recognition (bulkcopy.ts): a counting loop whose body
  moves bytes between two byte collections under bounds the analysis
  has already proven becomes one `memory.copy`, and a counting loop
  storing one loop-invariant byte becomes one `memory.fill`. Both fire
  only where the sites carry the bounds elision's `_unchecked` names —
  a checked site refuses silently and keeps its per-access checks —
  and the copy helper keeps the scalar loop's own byte order for the
  one overlap direction where memmove would differ from ascending
  reads-then-writes, so every fire is byte-exact. The PNG inflate row
  copy is the target idiom; frame-scale A/B (contended machine,
  quiet re-take owed): copy -92%, fill -95%. Probes pin the fire, the
  overlap law and the emitted call shape (`opt/bytecopy-*`).
- `rho fmt` sorts import runs: consecutive imports separated by nothing
  but whitespace and comments come out as one canonical block — sorted
  by the path as written, no empty lines inside, the run staying where
  the author put it. Comments keep the import they describe across the
  reorder; one the reorder cannot attribute leaves the file exactly as
  written (never-lose-a-comment). The fuzz oracle folds import runs the
  same way. The whole tree takes the new form.
- The website's compiler bundle stops being a barrel. `assets/compiler.js`
  is loaded by URL, so nothing could tree-shake its `export *`: the dts
  generator, the wasm host and the trap constants shipped twice — in the
  bundle and again in the page chunks that import them at their own bundle
  time. It now exports exactly the names the pages read off it (the
  compile/check pipelines, the language services' `check`, the highlighter
  trio, `formatResult`, the diagnostic locators, `readRhoAbi`, `VERSION`):
  128.26 -> 124.89 KB gzip measured, back under the budget the barrel had
  quietly crossed.
- The fir kernel's gap closes: 2.33x -> 1.28x against Rust (provisional,
  contended machine; quiet re-take owed). Two levers, both in the
  compiler's emit planner. The sign-fix fold: `b = x as i64; if x < 0
  { b += 2^32 }` is spelled-out zero extension — sext plus the
  conditional 2^32 add IS `i64.extend_i32_u` — so the comparison, its
  constant and the whole branch are not emitted (purely positional
  deletions, every value bit-identical). fir's checksum loop was
  branch-bound: the sign of a random f32 flips the branch every
  iteration and the mispredictions dominated the loop. The address
  walkers share: strength-reduction sites whose address forms differ by
  a constant keep one address register with the delta folded into the
  memarg offset, anchored at the group's smallest constant so every
  offset stays non-negative (fir's tap loop: 4 walkers -> 2). Two
  further transforms — accumulator-chain fusion and while-condition
  inversion — measured real but could not fit under the compiler
  bundle's 128 KB gzip cap and were reverted with their laws documented
  in lab/notes/perf8-fir-gap.md for a re-land when the budget moves.
  White-box probes pin both landed levers (`opt/signfix-fires`,
  `opt/walker-share-irshape`).
- The coverage audit's ranked gaps close. The language server answers
  identifier completions only outside prose — a request inside a comment or a
  string's text gets nothing (interpolation parts still complete), guarded at
  the request layer so the editor bundle pays zero bytes. std/json's nine
  hand-rolled parse-error branches, std/time's bad-offset branches and
  std/csv's after-closing-quote text all pin their exact `msg@pos`; `rho
  test`'s semantics are pinned (without an `// expect:` header a non-zero
  `main` return never fails a run — the exit code reports test outcomes);
  `rho doc --builtins --out <file>` writes byte-identical output. The two
  audit suspicions the compiler survived are now pinned: an overload set
  called inside a generic body picks per instance (every monomorphized
  instance deep-clones its body, so a `T`-typed argument is concrete at
  body-check time), and the weak-aware last-use veto holds when a closure
  env carries a `weak[S]`. Three claimcheck probes join (weak/closure-env,
  match-arm closures, dyn boxes across while reassignment); the formatter's
  wrap-inside-wrap shapes are pinned, including the one diagnosed wart: an
  overlong call chain splits its final empty argument list, gaining nothing.
- The website is re-platformed onto React 19 and React Router v8 with
  prerender: ten routes (landing, playground, guide, spec, spec/style,
  interop, examples, std, api, changelog) build to static index.html files
  under the /rho/ sub-path, one vite chunk per route beside a shared runtime
  chunk (~110 KB gzip — the honest fixed cost of React, documented in the
  budget comments; the old single docs.js split so each page loads only
  itself). Page bodies still come from the same build-time sources — the
  repo's examples, the std unit sources, `rho doc`'s generator, CHANGELOG.md,
  the spec markdown — and postprocess throws on any URL that is not
  relative or does not resolve. The i18n dictionary, the theme toggle, the
  mobile drawer and Cmd+K search survive as React chrome; the playground
  page still mounts the framework-free @play-rho/playground engine; the
  interop page proves @play-rho/vite-plugin by building a real three-file
  rho project through rhoPlugin() at build time; and /spec/style renders
  the new style guide. Zero links to markdown sources and zero git-clone
  copy anywhere — the install story is `npm install -g @play-rho/cli`,
  `npm install @play-rho/compiler`, `npm install -D @play-rho/vite-plugin`.
- `rho run --extern [<namespace>=]<module.mjs>` provides the host functions a
  program's extern declarations import, so an `extern "env" fn now() -> f64;`
  program runs from the CLI for the first time. The shim ES module's default
  export, when an object, is the namespace's function table, otherwise its
  named exports are; an extern declared in an imported file binds the shim's
  plain name (its `file::` qualification is rho-internal) and an export
  spelled with the exact wasm field wins. Functions cross as raw wasm
  imports — i64 as `BigInt`, rich `string`/`Bytes` as the heap pointer under
  the shim's own borrow/alloc law — a wanted function no shim exports is one
  clean error naming every missing pair (checked before instantiate), the
  host's own namespaces refuse the flag, and `--wasmtime` cannot link host
  functions. `rho test` keeps its no-imports text engine.
- The vite plugin registers the builtin `std` dependency for project
  compiles and the standalone declarations path, so a vite app's
  `import "std/json";` resolves like the CLI's. Its `stdRoot` option picks
  the shipped directory (default), a vendored root, or `null` to switch the
  builtin off. The plugin reuses `@play-rho/cli/std` — no new dependency.
- `demo/interop/js-caller` is the as-if-installed JavaScript story: three rho
  modules plus `std/fmt`, `rho build --web --dts`, and a `@ts-check` caller
  that imports the generated glue and resolves the generated declarations
  (a deliberately mis-typed call fails `tsc`). Wired into the test harness.

- The five snake_case builtin method spellings are camelCase, and nothing
  answers the old ones: `char_at` -> `charAt`, `chars_count` -> `charsCount`,
  `is_nan` -> `isNaN`, `is_infinite` -> `isInfinite`, `into_bytes` ->
  `intoBytes` (the qualified form follows: `string::intoBytes`). Breaking,
  with no aliases — nothing is published yet. The bare snake builtins
  (`str_len`, `array_new`, ...) stay as accepted aliases, and `is_finite` /
  `is_normal` keep their method spelling for now. The standard library and
  its own naming ride the same pass: `bytesio::BIOErr` is `BioErr` (the
  style guide capitalizes acronyms once), std/props' private `text_sub` is
  `textSub`, and the examples' snake helpers (`classify_token`,
  `glyph_class`, `twice_area`, the two benchmarks' entry points) are
  camelCase.
- The checker speaks the style guide: warning `W0201` (the diagnostics
  table's first warning family after the `W0200` fallback) fires once per
  declaration on an underscore inside a function, method, parameter or
  local name, and on a type, trait or enum member that is not PascalCase
  with acronyms capitalized once — `CSVParser` warns (write `CsvParser`),
  `JErr`, `WFrame` and `BitR` do not. `self`, the discard wildcard `_` and
  the accepted bare builtins keep their spellings; `extern` names mirror
  the host ABI and are not judged; file stems stay with the project
  driver. The warning cites spec/style.md's naming laws, carries a
  suggested spelling where one exists, shows in `rho check` output and in
  the language server as a Warning-severity diagnostic, and never fails a
  compile.
- Every `W0201` warning now ends with the suggested spelling it carries —
  `(write 'textSub')` on the camelCase warnings, exactly as the PascalCase
  ones already did — and the language server turns the clause into a
  quickfix: "Rename to 'textSub'", renaming the declaration and every
  reference in the open file through the interactive rename's own
  machinery. The fix refuses when the suggested spelling is already taken
  in scope (a duplicate definition is not a mechanical repair), when the
  tokens under the warning no longer spell the warned name (a stale
  diagnostic), and on impl or trait methods (their occurrences resolve
  through the receiver's type, which the scope walk does not cover);
  `__` and a keyword-shaped suggestion (`_if`) carry no clause and so get
  no fix. The playground's fix strip offers the same action — the server
  and the page read the same `quickFixesFor` engine.
- The formatter breaks lines at a print width of 100 columns: the argument
  lists of calls and `fn` declarations (one argument per line, trailing
  commas, the closer back at the header's own indentation), collection and
  struct literals (one element or field per line), and the top-level
  operators of a binary chain, which stay at the end of their line — the
  shape pressing Enter after `&&`, `->` or `=` asks of the editors, and the
  playground's Enter and the extension's indentation rules now follow (an
  operator ending indents the next line; a closing bracket or `else` takes
  the unit back). The `?` of a try operator and the `while`/`if`/`match`
  headers measure the line they share with their block's opening brace. A
  line whose overflow no break point can shorten — a long string literal, a
  long import path — keeps its one-line form, and a comment the printer
  cannot place still leaves the whole file untouched. `std/`, the demos and
  the examples were re-formatted to the new width; every program compiles
  and runs exactly as before, and the example headers are byte-identical.
  compiler.js grows 125.51 -> 126.21 KB gzip with the wrapping (the budget
  comment in the site's suite records why 126 could not hold).

- The instance contract is written down and pinned by probes: an instance
  is reusable after a trap inside an exported call, but never pristine —
  each trap strands exactly one object (the call's parameter copy), the
  pages never grow across trap/reuse cycles, and a host that needs a clean
  slate instantiates fresh. Two instances of one module share nothing
  (independent heaps and counters), a main-less library build imports
  nothing and instantiates on the bare host with an empty import object,
  and the memory configuration (`initialPages`/`maxPages`/`fixedMemory`)
  reports exactly what it declares. `instantiateRho` now accepts
  `compile(...).wasm` directly under `tsc --strict` — the documented flow
  needs no `new Uint8Array(wasm)` ceremony (the DOM lib's narrowed
  `BufferSource` was the mismatch; the host parameter widened, with the
  reasoning in a comment and a real-consumer tsc test).
- `Bytes` has an extend: `bytesio::extendFrom(dst, src)` appends every byte
  of `src` to `dst` in one call, and `writeBytes` is renamed to it (same
  argument order, same copy law, one operation under the name the showcase
  audit gave it). The length is read once, so aliasing is defined and
  documented: `extendFrom(b, b)` appends a copy of the original contents
  and `b` ends holding its old bytes twice — pinned by the bytesio driver.
  The stored-block wrappers use it (`zlibCompressStored` and
  `gzipCompressStored` each drop their five-line copy loop for one call;
  the body reservation and the emitted bytes are unchanged — the gzip/zlib
  fixture suite pins the streams bit-exactly). Callers that know the final
  size still reserve it first (`Bytes.new(dst.len() + src.len())`), the
  known-size-builder law the wrappers already follow.
- Diagnostic codes re-numbered into a documented, gap-free family scheme
  (messages byte-identical — only codes moved). Codes were already grouped by
  phase into blocks (lexer `E0001`-`E0009`, parser `E0100`, checker/driver
  `E02xx`, emit `E0900`, warnings `W02xx`), but every checker error spoke with
  one `E0200` voice, leaving `E0203`-`E0209` an unexplained hole. The checker's
  lump is now split into family codes, each raise site carrying exactly one:
  `E0203` deferred init / use-before-assign, `E0204` match patterns and
  exhaustiveness, `E0205` calls / overloads / builtin argument errors,
  `E0206` traits / impls / `dyn` / method resolution, `E0207` generics /
  inference / instantiation limits, `E0208` closures / captures, `E0209`
  checker-level module/path rules. Kept as they were: the lexer codes,
  `E0008` (the phase-wide truncation note), `E0100`, `E0200` itself (now the
  documented fallback voice for general type/binding errors and anything a
  site does not place in a family), the export/extern boundary pair
  `E0201`/`E0202`, the project driver's `E0210`-`E0212`, the emit tripwire
  `E0900`, and the warning voice `W0200`. Old-to-new, by what a diagnostic
  says: "not assigned yet" `E0200`→`E0203`; match/pattern/variant-in-pattern/
  destructuring errors `E0200`→`E0204`; "not callable" / "undefined function" /
  "expects N arguments" / "no overload" / builtin-signature and enum-constructor
  call errors `E0200`→`E0205`; trait/impl/method/dyn and operator-overload-impl
  errors `E0200`→`E0206`; "cannot infer" / type-argument and type-parameter
  errors / instantiation runaway `E0200`→`E0207`; "moved into a closure" /
  method-value capture errors `E0200`→`E0208`; unsupported imports and
  malformed `A::B::C` paths `E0200`→`E0209`. Everything else keeps `E0200`.
  The policy — phase blocks, one code per family, contiguous allocation,
  numbers never reused or skipped — is now spelled out in the spec's
  Diagnostics section (mirrored on the website), and the whole set is pinned by
  a new drift census (`packages/compiler/test/diagnostics-codes.test.ts`)
  that walks the compiled diagnostic surface and fails if it, the exported
  table and either spec page ever disagree. The table itself is now data:
  the new `@play-rho/compiler/diagnostics` subpath exports one row per
  allocated code (phase, family, summary, example message) alongside the
  `builtins-doc` tables. Downstream surfaces pick the codes up: the
  playground's problems list badges each diagnostic with its muted family
  code (`LocatedDiagnostic` now carries `code`), and the LSP's published
  diagnostics keep carrying codes end-to-end (pinned by a new lsp test).

- Known-size `Bytes` builders preallocate. `inflate`'s stored-block writers
  size their output exactly (`deflateStoreRaw` computes `n + 5 * blocks`
  before the loop; `zlibCompressStored` and `gzipCompressStored` hoist the
  body and size header + checksum), `wav::write` sizes `44 + data + pad`,
  and the three UTF-8 encoders (`hash`, `hex`, `base64`) reserve the
  character count as a lower bound. Output bytes are unchanged everywhere;
  what moves is peak memory — an 8 MiB stored block no longer walks the
  doubling chain while its source stays live (473 pages ≈ 29.5 MiB of
  transient realloc copies avoided at that scale, pinned by a memory-pages
  probe).
- Unused std imports drag only the dependency's retained string literals,
  not its code — the tree-shaking law holds (no unreachable function
  survives in the module), but `import "hash.rho";` with no call now keeps
  hash's pull on `text`'s literal pool, roughly +0.3 KB per unused import
  of the three modules that gained a `text::utf8Push` dependency. The DCE
  size bounds in the std test re-measured accordingly.
- The dogfood pass: `std` now speaks the idioms it ships. Ten
  `Result::Err(e) => Result::Err(e)` arms flatten to `?` (the 18-line
  `read64MSB` split becomes two lines), deferred initialization replaces
  dummy-plus-`mut` in `fmt::decompose` and `math`'s reduce/fmod/atan/asin/
  atan2 paths, nineteen `let temp = …; return temp;` ceremonies return
  directly, json's `parseLit`/`parseLit5` collapse into the arity overload
  the feature was built for, the three private `utf8Push` copies call
  `text::utf8Push`, and `bits` calls `bytesio`'s now-public `loadLE`/`loadBE`
  instead of repeating them. Six `pub` functions with zero consumers since
  birth are gone (`ini`'s `sectionCount`/`keyCount`/`sectionNameBytes`,
  `props`' `genU32`/`genI64`, `time`'s `wholeSeconds`). Every rewrite was
  output-identical against its unedited twin, and the flagship demo teaches
  the current language: `rholex` lost its last 35 pre-sugar spellings,
  `json.test.rho` its 40 (78 sites across the demo tree), and the
  done-flag dances break directly from their match arms.

- The builtin constructor specs (`Array.new()`, `Map.new()`, `Set.new()`,
  `Bytes.new()` / `Bytes.new(n)`) live in `builtins-doc.ts` beside the
  function and method tables they document, under the same laws: the data is
  pure and import-safe, a spec naming a builtin that does not exist throws
  at import, and a test compiles every spelled form at its arity through the
  real checker — the language server's local copy is gone, so completion,
  hover and the rendered API reference cannot drift apart.

- `rho build --dts` and `rho package` (with `dts = true`) no longer skip an
  imports-only module: a module whose boundary is its externs used to write
  nothing ("exports no functions to declare") even though ABI version 4's
  import table describes the typed `RhoImports` interface a host author
  needs. The gate now writes when either side of the boundary declares
  something; a module with neither still skips, and the imports-only write
  reports itself ("wrote out.d.ts (the module's RhoImports interface)").
- The type checker's messages speak in the user's terms, audited across 28
  representative mistakes: block diagnostics name their context
  (`else branch: expected 'i32', found 'string'`, `function body: …`,
  `loop body: …`), immutable assignments state the concrete rewrite
  (`change its declaration to 'let mut x'`; parameters and `for` variables
  get their own sentence), non-exhaustive matches carry the `'_ =>;` hint
  the struct and bool matches already had, unknown generic types stop
  drifting from the expression-position wording, the seven type-arity
  templates collapse onto one, `Name::Variant` on a non-enum explains the
  `::` law instead of reading like a resolver bug, and the numeric-suffix
  and import-resolution failures gained their next-step hints. Message
  codes, spans and severities are untouched; a new diagnostics-quality
  suite pins the audited corpus.
- Two optimizer passes join the backend. Induction-address strength
  reduction (strength.ts): in a counting loop whose element-access sites the
  hoist pass claimed, a site's index must resolve to the affine form
  `m * i + R` over the induction; the pass then keeps ONE i32 address
  register per site, initialized before the loop and stepped at the
  induction's step, and the emitter emits a single `local.get` where the
  full address chain used to go. The start value must dominate the loop —
  any control flow between the init write and the loop refuses the loop —
  and checked sites keep their index operand for the bounds check and trap
  record. Bulk-fill (bulkfill.ts): the prefill idiom — a fresh array or
  Bytes allocation followed by a straight-line counting push loop storing
  ONE uniform-byte constant — rewrites to one call of a new `__rho_*_fill_new`
  helper that allocates exactly like the ordinary allocation and paints the
  data with a single `memory.fill` (the counter must be dead after the
  loop; a computed or non-uniform value leaves the loop untouched).
  Measured in lab/results/lane-sr.json, goldens bit-exact throughout:
  luma runs 2.88 -> 2.68x against Rust and its memory growth falls
  344 -> 129 pages (the module is 167 bytes smaller — one raw_alloc at
  final capacity instead of growth churn), fir 2.49 -> 2.44x, mandel and
  fnv hold parity.
- `Array[byte]` is byte-packed: element i lives at data + i, one byte per
  element — the same layout `Bytes` always had — instead of one byte riding a
  4-byte word slot. Element access expands to `i32.load8_u`/`i32.store8` with
  no index scaling; the runtime gains the width-suffixed `rho_array_new1`/
  `push1`/`pop1` (+ `_b`) and the byte-element snapshot helpers
  (`rho_set_elems1`, `rho_map_keys1`, `rho_map_values1`, + `_b`); byte arrays
  carry their own disposal tag so their element buffers recycle at cap * 1
  (the shared scalar-array tag stated cap * 4, a free-list class above the
  block's true capacity — the one layout the walk's understate-only law could
  not cover). A store through a byte array keeps the value's low eight bits,
  so the planner elides a `(x & 255) as byte` feeding a byte-element store —
  the store needs neither the mask nor the cast. The boundary ABI changes
  with the layout: `rho_abi_alloc` kind 3 allocates `max(len, 4)` byte-packed
  slots under the new `ARRAY_BYTE_TYPE_TAG` (rho ABI version 3), the web
  glue's `Array[byte]` parameters fill contiguously and its `Array[byte]`
  results and views come back as `Uint8Array` instead of `Uint32Array`, and
  the per-kind length bound becomes the shared i32 byte ceiling. Kernel
  effect: the luma fill/reduce loops drop the per-element scaling and the
  mask, and byte-array memory growth falls 4x (luma 1368 -> 344 pages).
- The loop-invariant hoist accepts loops containing bounds-elided (proven
  in-range) stores. The elision renames a store to its `*_unchecked` twin;
  the hoist used to read the same name as the user-facing `setUnchecked`
  builtin (an unproven index, a possible header clobber) and rejected the
  whole loop — it now distinguishes the elided sites by their `elided` flag
  and hoists their receiver's data pointer like any checked store's, since a
  proven in-bounds store writes element data and never a header.
- The RC-insert pass adopts owned operand temps into borrowed-twin runtime
  calls: a two-heap-operand call (string equality, `str.len`, array push)
  whose argument is a call result, a static string or a concatenation temp
  now rides the borrowed twin with one explicit post-call drop replacing the
  one the owned twin's body performed — what makes a mixed call (a dup'd
  element temp beside an owned local) sound. The per-kind operand-mention
  switch and the IR tree walk collapsed into `instrLocalMentions` and the
  shared `walkInstrs`. Five white-box shape probes pin the landed elisions
  at the emitted call-site level: a regression that reverts an elision goes
  RED even though the program still runs clean.
- `@play-rho/vite-plugin` becomes publishable: the `private` flag is gone,
  the duplicate `@play-rho/cli` dependency (listed in both `dependencies`
  and `devDependencies`) now rides only in `dependencies`, and the package
  gains the `prepublishOnly` gate the other public packages carry. A new
  release gate (`tools/publish.test.mjs`) packs all five public packages
  and audits the tarballs: only dist output, README and LICENSE ride along,
  `workspace:^` ranges come out substituted, every `exports`/`bin` target
  exists inside the archive, each bin keeps its node shebang, and the
  website and the VS Code extension stay pinned private.

- Strings and byte buffers cross the export boundary, and the ABI section
  says so in one format version. `pub fn` exports now accept `string`,
  `Bytes` and `Array[byte]` parameters and results next to the scalars (the
  checker's E0201 message names the wider set; structs, wider arrays, maps
  and `char` stay outside, and `extern` declarations keep their scalar-only
  rule). Every rich value is one wasm i32 — the heap object's pointer — with
  its length in the object header at +12, the offset all three shapes share;
  the export always is the function itself, no adapter in between. The host
  builds a parameter with the newly exported `rho_abi_alloc(len, kind)`
  (kind is the section's own value-kind code: the allocator yields the
  string-shaped object every rho string uses, or a fresh Bytes/Array[byte]
  object of the exact shape the signature names), writes the payload, and
  hands ownership over — the module's own RC machinery releases a parameter,
  no host free exists for one. A result leaves the call host-owned; the host
  copies what it needs and releases it with the also-exported
  `rho_abi_free(ptr)` — the runtime's own `rho_drop` under its boundary
  name: a Bytes object's indirect buffer goes back with the object, a
  static-pool string frees as a no-op; never calling it leaks, and the leak
  shows in `__rho_live_objects`. `rho_abi_alloc`'s failure is the build's
  ordinary OOM report. The `rho_abi` custom section moves to version 2 —
  one kind byte per parameter/result (0 scalar with its prim name, 1
  string, 2 bytes, 3 array-byte) instead of version 1's bare names — and a
  module and a host that disagree about the version still refuse to load
  loudly. The two helpers export only when an export needs them, so a
  scalar-only module carries neither.
- `rho build --web` writes a JS glue beside the module. An ES module with one
  async `load(source, options?)` resolving to an object with one method per
  export (plus a `liveObjects()` leak counter) and a matching `.d.ts`
  (`string` for strings, `Uint8Array` for both buffer kinds — results are
  copied out before release, never memory-backed views). The glue enforces
  the boundary before anything crosses — every parameter validated with a
  `TypeError` naming the function and parameter (a wrong call can never trap
  the module), buffer lengths bounded before allocation — refreshes its
  cached memory views after every step that may grow, encodes strings with
  `TextEncoder` and decodes non-fatally (invalid UTF-8 reads as U+FFFD), and
  instantiates with exactly the imports the module declares: none at all for
  a library, WASI `fd_write`/`fd_read`/`proc_exit` shims for a program
  (short-read remainder and iovec-boundary decode laws identical to the
  compiler's own host), `rho.oom` in hook builds, and any `extern` pair
  through `options.imports`. `--web` supersedes `--dts` for the `.d.ts`
  path, because the declarations describe the glue's surface, not the raw
  module's. The claimcheck suite gains seven boundary probes (string echo,
  empty and 1 MiB strings, module-side parameter release, the by-design
  result leak, a Bytes round trip, an Array[byte] param and a 1 MiB buffer
  that frees cleanly); every one compiles, runs and ends leak-checked
  through the real pipeline.
- TypeScript declarations generate from the module's `rho_abi` section. The
  section has recorded every export's scalar signature since the callable
  module surface landed; a decoder (`readRhoAbi`) and a generator
  (`generateDeclarations`) now read it, and `rho build --dts` (or
  `[build] dts = true` in rho.toml) writes the declarations next to the module
  — one `export declare function` per export in ABI order under the scalar
  mapping (i32/f32/f64/byte to `number`, i64 to `bigint`, bool to `boolean`,
  unit results to `void`), parameters positional because the ABI records
  types, the internal surface (`memory`, `__rho_live_objects`, `main`,
  `_start`) never declared, and a reserved-word, duplicate or out-of-table
  name skipped and reported. The output is deterministic and the suite runs
  `tsc --noEmit --strict` over it for real; `rho package` ships the `.d.ts`
  when enabled. Records, enums, Option/Result and generics at the boundary
  are future work per the roadmap. The compiler bundle pays 0.91 KB gzip
  (measured by A/B bundling, 2026-12-13).
- Element access is emitted in place. Array/Bytes get/set and the collection
  len bodies expand at each call site instead of calling a runtime helper; a
  per-call-site plan decides the expansion and feeds the same decision to the
  demand-driven inclusion set, so a module whose element access is fully
  inlined carries no helper bodies. A temp written once and read once folds its
  set/get pair, and never-read heap-flag constants of inlined sites drop.
  Emitted modules shrink (fir 3793 -> 3477 bytes, luma 3476 -> 3221, mandel
  751 -> 539) and hot loops run faster on the Liftoff tier (steady-state V8 was
  already inlining the tiny helpers). Semantics are preserved bit for bit:
  kernel checksums identical before/after, the out-of-bounds behavior is the
  same wasm load the helper executed, and the RC dup/drop operations of every
  helper variant are reproduced in the helper's order — the balance checker
  stays green.
- User-function inlining under budgets. A new pass between tail-recursion
  elimination and the bounds analysis inlines direct calls to small,
  non-recursive functions: singleton-SCC eligibility recomputed per iteration
  (Tarjan, module order — the pass is order-stable and double-compiles are
  byte-identical), a 30-instruction body budget, a per-caller doubling cap, a
  25k-instruction global budget, and a stray-control rule that keeps tailrec's
  wrapper loops out. Every site becomes a region (the IR gains
  blockScope/leaveBlock) and rc-insert gains a scope frame, so the inlined
  callee's locals die at exactly the lifetime the standalone call's frame had —
  the property a red weak_upgrade probe forced, after splicing without regions
  extended object lifetimes past the source program's scope exits. Early
  returns store into a carrier declared before the region (heap carriers get a
  phantom null init so the RC state machine stays defined on static
  fall-through paths); plain callees move their parameters, the same ownership
  law the call instruction followed. Multi-site callers trade bytes for frames
  (bench-json's module gains bytes but drops 74 -> 54 bodies); single-site
  callers and dead helpers shrink.
- Three reference-count elisions close the gap between string-heavy loops and
  the borrowed-receiver machinery only the collection methods had:
  `string.len()` gets a borrowed twin (the same body shape as the array len);
  `==` over heap operands borrows both sides — a backward-scan rewrite turns
  `dup a; dup b; call rho_str_eq` into one `rho_str_eq_borrow` call,
  all-or-nothing across the argument list so an operand the owned call consumes
  exactly once keeps the owned path, with the verifier holding the new call
  marker to ownership; and a heap local with zero remaining mentions after a
  consuming call is passed directly instead of dup'd-then-dropped — gated off
  in modules that name the weak functions (an object dying inside the callee
  becomes observable through weak_upgrade) and keeping its copies in
  while-conditions and loop-carried slots. Emitted call sites in a
  10k-iteration build+read loop drop from 12 to 8 module-wide (6 to 3 in user
  code); build+compare from 15 to 9. Runtime leak checks and the claimcheck
  probes stay green.
- Match unreachability analysis is linear in arms for the common
  literal-dispatch case: patterns fold into per-shape state (literal and range
  key sets, wildcard/total flags, variant and struct buckets keyed by type
  identity), replacing the per-arm pairwise scan over every earlier arm.
  Warnings, wording, spans and edge-case outcomes are unchanged — verified by a
  differential harness over 800 generated match programs (1708 warnings, zero
  differences) — and a 2000-arm match compiles ~2.3x faster (2026-12-12), the
  scaling guard passing deterministically.
- The playground editor is CodeMirror 6, and the site speaks two languages.
  The textarea-over-backdrop editor is replaced by a CM6 adapter: line numbers,
  active line, history, bracket matching and auto-indent, with the analysis
  service behind extensions — completion auto-triggered while typing, hover
  tooltips, lint squiggles in the editor beside the diagnostics panel,
  occurrence marks for the caret symbol, the F2 rename box and the outline
  panel rewired onto the editor facade; highlighting flows from one lexer token
  source shared with the HTML highlighter, and a `./core` subpath keeps the
  landing page and the run worker editor-free. All chrome and page copy lives
  in one dictionary in English and Simplified Chinese — `data-i18n` attributes
  name each translatable piece, the choice persists in localStorage, an inline
  head script applies it before first paint, and both languages share one URL
  (relative URLs keep working under the GitHub Pages /rho/ path); the example
  dropdown renders titles per language with the examples' own `// title:`
  headers as fallback. The landing page's "Honest status" section becomes a
  timeless "language" section of six feature groups, get-started becomes a
  neutral "Install" section, and the visual redesign covers both color schemes
  down to 390px. Ctrl/Cmd+Enter moves into the editor's keymap above
  CodeMirror's default (running no longer inserts a stray blank line),
  closeBrackets joins the base extensions, and the browser tests drive the
  editor through a `window.rhoPlayground` handle — completion popup, in-editor
  squiggles, the language toggle both ways with persistence, and a static test
  checking every i18n key in both languages.
- The README tracks the new surfaces. The Status section documents the full
  trap-record surface — out of bounds, out of memory, division faults,
  call-depth overflow, assertions with pool-read messages — alongside the
  bounds-elision and unchecked escape hatch, and the float instruction surface
  (the thirteen methods with their NaN and signed-zero laws, the exact bit
  reinterps in both directions, division by a constant); the Written-in-rho
  section now leads with the standard library — the per-unit table and the
  zero-bytes-if-unused law — and the demo table follows as the tools layer it
  became, with demo/README.md rewritten around the current layout and the tool
  READMEs pointing at the std units instead of their deleted local copies.
- The docs-truth audit: every item in `todo.md`'s registered plan now carries its
  real status against the merged tree — 56 items flip to done with the test, probe
  or lab record that proves each, 66 mark the part that landed and name the
  remainder, and the rest stay open — ending in a ranked list of next-round
  candidates
  (perf close-out, compute operators, editor, release gates, engine breadth,
  boundary growth), with the 2026-12-12 baseline section stamped as the snapshot
  it is. The stale prose goes with it: the README's std table recounts 34 units at
  ~20,470 lines and gains the missing `image` and `simd` rows (and the merged
  inflate/json table row is repaired); the two leftover "production" spellings
  become "verified"; the Status section's runaway-recursion line and the safety
  section's "no checked form" edge now match the shipped depth trap and the
  opt-in checked forms; the language server's paragraph states the cross-project
  rename/references and the multi-file playground; the packages table and the
  repository layout describe the real site routes and name `std/` and `lab/`; the
  Benchmarks section points at `pnpm bench` and the committed record the site
  renders; and `spec/overview.md`'s LSP paragraph heals the same two stale
  sentences, its `zh` mirror healed in step.
- The import-surface law is stated where the story is sold, and the one
  program-every-host claim is measured, not asserted. The spec's Modules×WASI
  section now leads "What a module imports" with the law the emitter implements
  — one reachability walk from the roots (`main` for a program, the root
  `pub fns` for a library) decides every import row — and the table carries
  the cases the old prose left vague: `proc_exit` never in a library build,
  `fd_write`/`fd_read` for a reachable print/read in programs and libraries
  alike, `rho.oom` only hook-built with allocation reachable, `rho_clock.*`
  only for a reachable clock extern, and one `(module, field)` entry per
  extern a call actually reaches — a dead extern contributes nothing. The
  wrong "a library build has no WASI imports at all" claim is healed: a
  printing pub fn carries `fd_write`, a clock-reading one `rho_clock.*`
  (both pinned); `/spec`'s section 8 catches up in the same breath — the
  table rows, the walk preamble and the host-clock section the page was
  missing altogether, zh mirrors riding positionally. The proof is the
  probe's new parity leg: one multi-unit program (std/clock + std/bench +
  std/json + a user unit, five rho files) compiles once, its import set is
  compared name-for-name (the `rho_clock.clock::` pair + `fd_write` +
  `proc_exit`), and the same bytes answer the identical stdout under `rho
  run`'s built-in clock, `--extern rho_clock=<table>`, plain node:wasi with
  the group merged by hand (exact table values flowing identically through
  both mappings), the site's run worker via the playground core entries
  (`executeProgram`/`callRhoExport`), and a raw `instantiateRho` embedder —
  while `wasmtime run` and `rho run --wasmtime` refuse the module naming the
  pairs. The edge shapes pin the law at its edges: `rhoClockGroupFor` binds
  exactly the section's fields and answers `undefined` for a clock-free
  module; stdin and the clock ride one module carrying both groups; a `--lib`
  build keeps its reachable clock extern with `proc_exit` gated off. The
  probe grows 63 to 91 checks, all green. The spec and spec-zh chunk budgets
  track the page heal (35.01 / 35.28 KB gzip measured, 36 allowed).
- The std reference gets a real page per unit, and stops linking out to
  GitHub for its sources. `/std` is now the index: one card per unit —
  name, path, the unit's own tagline, the count of its `pub fns` and
  types — and each card is the relative link to the unit's generated
  reference page at `/std/<unit>`. A unit's page is `rho doc`'s output
  over that unit's source, generated at build time by prepare.mjs through
  `@play-rho/cli/doc`'s generator (the same pipeline `rho doc` serves; a
  parse diagnostic fails the build): every `pub fn` with its exact source
  signature — type parameters included — in a monospace block under its
  own `fn-<name>` anchor with the `///` doc comment rendered as prose, the
  `pub struct`/`enum`/`trait` shapes with their fields, variants and
  methods, the impl blocks, a sticky per-page outline over the sections,
  and the unit's complete source — highlighted by the same highlighter the
  code cards use — in a collapsible panel capped at 72vh, carrying the
  exact text the reference was generated from. The GitHub source links are
  gone from the std and api generators themselves, so they cannot come
  back: the api page's per-unit sections now link each unit's own page,
  and the unit pages' bodies carry no external link at all. Each unit page
  ships its own title and meta description (generated per unit beside the
  page; the zh taglines carry over from the std copy layer, so the two
  surfaces cannot drift), enters the search index under its own URL, and
  rides its own lazy route chunk carrying only that unit's data — 281.66
  KB gzip across all 34 chunks, the heaviest (nn) 22.74, so a visit pays
  one unit, never the library. Generating the data costs the build 29 ms
  for all 34 units through `rho doc`. The site suite pins every unit page
  against its source (one anchored entry per `pub fn`, no external link in
  a generated body), the browser suite walks a unit page's sections, and
  the budgets move only where measured: search-index 16 -> 20 (19.49
  measured with the 34 pages' entries) and the new per-chunk ceilings
  named above.

### Fixed

- **the wav reader now refuses what its law always refused** — an unknown
  chunk after the `data` chunk fails as `trailing chunk` and an unknown
  chunk once the format is known but before `data` as `bad chunk order`,
  each at the offending chunk id; the strictness was documented twice in
  the unit header but the chunk loop skipped unknown chunks anywhere, so a
  file carrying metadata after its samples (ffmpeg's `LIST`) silently
  read. The `std/hyphen` header and docstring also state the real law now
  — words hyphenate per maximal letter run at their word offsets (the
  TeX-validated behavior) — instead of claiming a-z-only words answer an
  empty list.
- **A light `=>` closure now reads its parameter types at a multi-candidate
  overload call.** The closure argument of an overload set was checked
  context-free before any candidate was considered, so it always hit the
  E0207 wall ("annotate the parameter's fn type") and its error type refused
  every member — even when the other arguments left exactly one that fits:
  `run(fn(x) => x * 2, 21i64)` over `run((i32) -> i32, i32)` /
  `run((i64) -> i64, i64)` could not resolve. The closure argument now defers
  (the same two-pass shape generic call sites already use), accepts a member
  whose fn parameter takes its arity, and checks under the winning member's
  fn type — parameters and return both, so a body that disagrees with the
  winner reports at the body (E0200), an arity that fits no member names the
  parameter list (E0208), and a call no argument disambiguates keeps the
  ambiguity valve (E0205) instead of the inference wall. Every argument still
  checks exactly once on every path.

- **The formatter no longer rewrites escape spellings into raw control bytes.**
  A source that spelled the documented `'\0'` escape was formatter-clean until
  the first `rho fmt` run, which re-emitted the CHARACTER itself — the file
  still compiled (a raw C0 byte is a valid literal), but every tool downstream
  now saw binary data: `grep` called the file binary, diffs showed `^@`, and
  the raw bytes even landed in shipped sources (`std/regex.rho`'s escape table
  spelled NUL, form feed, vertical tab and bell as raw bytes; the std test
  vectors for case folding, PNG text chunks, Latin-1 encoding and whitespace
  trimming carried them too). The printer now spells what the lexer accepts:
  `\t`, `\r`, `\n` and `\0` keep their short forms, every other C0 control
  takes the general `\u{...}` escape (lowercase hex, minimal digits) in both
  character and string literals — the VALUES are identical, so every vector
  stays byte-exact — and DEL and printable code points keep printing as
  themselves. All five offender files are healed (`rho fmt` alone fixes four;
  the fifth's bytes sat inside an interpolated string, which prints as written
  by law, and took the escape spelling by hand), so no rho source in the repo
  is binary to grep anymore, and the site's embedded std sources re-render
  clean. Pinned per control class with a parse → print → parse round-trip on
  the AST, and the fuzz's string/char generators now emit raw C0 bytes and
  the `\0` spelling at a low rate: the formatter oracle (fmt∘fmt idempotent,
  AST equality, never lose a comment) stays green over 4,000 seeds with them
  in the stream. spec/overview.md's escape bullet — which still claimed `\u`
  was a rejected escape — now documents the shapes the scanner actually takes
  (`\uXXXX` and `\u{...}`) next to the printer law.
- **`rho build --dts` declarations stopped lying about rich values.** The raw
  flavor's export-side rows spelled the JS row (`greet(name: string):
  string`, `Bytes`/`Array[byte]` as `Uint8Array`, a typed scalar array as
  the plain-array-or-typed-array union), but what the wasm export takes is
  ONE i32 — the heap object's pointer — so tsc happily type-checked calls
  that silently corrupt: `greet("hi", 1)` passes the string as ToNumber's
  NaN, i.e. pointer 0, and returns a raw pointer the `string` result row
  claimed was text (proven live: the call answered `4224`). The pointer law
  now holds on both sides of the file — every non-scalar value (string,
  Bytes, Array[byte], the typed scalar arrays, and the composites) spells
  `number` exactly where the export takes a pointer, same as the import
  side and the composite rows already did; the JS rows stay where a wrapper
  actually converts them, in the `--web` glue's declarations. Every raw
  artifact's header states the law; a strict-tsc pin refuses a JS string
  into a rich row and accepts the protocol-shaped pointer call; a live
  protocol host (alloc through `rho_abi_alloc`, write, read the header,
  free) type-checks and answers. README, spec/overview.md, the zh spec
  twin, both site spec pages and `rho build --help` state the same law, and
  the derivation law for the generated names' prefix (manifest
  `module-name`, else the output stem — `-o out.wasm` names
  `OutRhoImports`) is now written next to it everywhere it applies.
- Struct-literal inits evaluate in written order — the documented law
  now holds. Coverage round 6 found the lowering walked the struct's
  field declaration order and pulled each init by name, so
  `P { y: f(), x: g(), ..base }` ran `g()` first — observable through
  any side-carrying init — while the spec (both languages) and the
  lowering's own comment promise written order, the same order call
  arguments and collection elements evaluate. The fix evaluates the
  written list into temps first and assembles the layout-ordered
  allocation from them (offset addressing carries no evaluation
  meaning); the base still evaluates after all listed inits. Pinned
  four ways (update order, plain-literal order over the same lowering,
  the call base evaluated once after the inits, a boxed-cell counter
  channel), and the audit added 25 tests across the sugar surfaces and
  the cross-unit bare-ctor gate — including Option-inside-Result-
  inside-Option across units, the family the old gate refused at
  compile time.

- Bare enum-variant constructors stopped hijacking each other across
  units. rho's bare `Some(x)`/`None`/`Ok(e)`/`Err(e)` are not nominal
  names — they resolve against the expected type's Option/Result
  instantiation — but the checker kept them behind the wrong gate: the
  call site consulted the merged module's unqualified variant index for
  *any* registration of the name before reaching the built-in path, and
  every `Option[P]`/`Result[..]` mention in a struct field or enum
  payload registers its instantiation there. So the first unit whose
  types mention Option in a type-body position (std/text's
  `err: Option[Utf8Err]` field) flipped the resolution mode for the
  whole project, and every other unit's bare `Some(bytes)` was then
  resolved against that unit's monomorphized constructor — its own
  instantiation (created later, at fn-signature and body time, and never
  indexed) missing from the expected-type candidates — failing to
  compile with `payload 1 of 'Option[text::Utf8Err]::Some': expected
  'text::Utf8Err', found 'Array[byte]'`. Importing std/video and
  std/text together tripped exactly this; the video driver carried its
  own FNV-1a rather than std/hash to dodge the pair. The gate now
  follows the law bare `None` already implemented: only a user fn or a
  user enum's variant — the latter visible in the module currently being
  checked, matching the variants' module scoping — shadows the built-in
  fallback; the built-ins' own instantiations never do. Bare
  constructors resolve by expected type everywhere (a user enum's
  `Some` variant keeps winning inside its own module, unchanged), same
  payload still shares one instantiation across units, and the checker's
  cross-unit merge path is untouched (a map lookup swap, no new passes).
  Pinned by seven compiler tests: five positives (the two-unit repro
  compiling, running and checking with zero diagnostics, per-unit payload
  resolution, the one-instantiation dedup asserted on the checker's ctor
  records, a foreign user enum's Some/None neither hijacking nor hiding
  another unit's bare names — with the owning module's bare `Some(9)`
  call and bare patterns still binding to it — and the single-file
  struct-field poisoning shape) and two negatives proving the old
  behavior is gone (a genuinely wrong cross-unit payload is refused with
  the caller's own expected payload named and the foreign instantiation
  absent from the diagnostic, where the old gate blamed
  `Option[helper::Point]`; and a foreign user enum's `Some` is not
  constructible bare from another unit), plus a claimcheck probe
  (std/video + std/text + std/hash
  in one project, bare names per unit, zero live objects), the video
  driver's checksum moved to `hash::fnv1a32Bytes` (the stdout pins are
  bit-identical), and std/text's `codePointAt` arms spelling bare
  `Some`/`None` again with the workaround comment retired.
- The formatter's width law could take effectively forever on deeply
  nested code. `fmtW` — the value-position printer — rendered a whole
  statement subtree in its flat attempt just to measure the first line,
  and when the line broke, rewound and re-rendered everything; a
  block-like statement nested k levels past the width cost
  2^(k − the depth where the break starts) renders of the innermost
  text, so `rho fmt` (and every formatted-form pin) sat for many CPU
  minutes on a deep `if` chain — the stress seed the compiler fuzz
  tripped on at seed 2, a 100-level `if` nest, where it hung for good
  and no seed past it ever ran. The render is now memoized: a call is
  keyed by node identity, its four layout arguments and the comment
  cursor at entry, and the exit cursor rides beside the text, so the
  retry reuses the flat attempt's exact answer and cursor instead of
  recomputing them. Pure caching — the output is unchanged (an identity
  and idempotence check over all 251 tracked `.rho` files is
  byte-identical before and after the memo) — and the seed's 100-level
  source formats in about 2 ms where the pre-fix formatter was still
  running at 14 CPU-minutes.
- The compiler fuzz never learned the corpus's clock externs. mut mode
  mutates every example and demo source, and
  `examples/62-extern-clock.rho` joins that corpus with its
  `extern "rho_clock"` declarations intact — the harness instantiated
  mutated modules host-free, so every such seed died on the engine's
  missing-import error (the two failures the first post-fix fuzz run
  surfaced, seeds 95 and 784, both mutations of that example). The
  runner — the worker and the direct path alike — now binds a
  deterministic clock for modules that declare the pair: constants, not
  the wall clock, so the harness's nondeterminism oracle keeps its
  meaning and a mutated clock-reading program is judged by the same law
  as any other program. The full seeded fuzz now answers 4000 seeds in
  ~20 s: 4333 programs executed, 4069 formatter structural checks,
  1747 semantic oracles, zero failures.
- The csvjson suite's UTF-8 decoder test came out of the decoder-gap days
  as a `describe.skip` and stayed skipped after the gap closed — a test
  that tested nothing, describing a rejection (`(lead < 0xED)` binding
  the whole U+F000..U+FFFF range) the decoder has not done since the
  three-byte branch started testing the ED lead by equality (pinned in
  the compiler's e2e and strings suites). It runs again, unskipped, and
  pins the clean path end to end through `demo/tools/csvjson`: a BOM-led
  document decodes the mark as the one scalar U+FEFF, std/csv's
  leading-mark law (`bytesio::bomSkip`) drops it, and the header parses
  clean. The neighboring mangled-BOM case's comment no longer says the
  replacement run is "what readLine produces" — that was the old
  decoder's voice; today it is the other leading-mark spelling
  `bomSkip` names. The same sweep retired the voice everywhere else it
  survived: the BOM comments of `std/tests/csv_api.rho` and
  `std/tests/bytesio_api.rho` ("what readLine produces / leaves") and
  `demo/tools/rholex/rholex.rho`'s lexer note ("a known decoder gap,
  reported upstream") now describe today's decoder — the raw mark
  arrives as the one scalar U+FEFF, and the replacement run is
  `bomSkip`'s other spelling of a leading mark.
- The temp-local coalescing pass's read enumeration missed the three SIMD
  IR kinds the `V128` landing added — the one pass whose private switches
  the sweep did not cover. The pass's own mirror law ("the operand kinds
  that DO rename mirror the read enumeration exactly, so a read can never
  be missed") was violated on paper: a temp with one counted read and one
  SIMD read could fold its only counted reader and strand the SIMD read on
  a never-written local (a miscompile class today's per-site temp
  discipline never spelled, but one rewrite away), and every SIMD operand
  temp read as zero-read so v128 copy pairs never coalesced. Both
  switches now carry the kinds (`splat`/`extract` read `src`; `replace`
  reads `src` and `value`), five IR-count pins plus a whole-module
  dangling-read invariant pin the law, and a probe drives it leak-free.
  Measured A/B (same process, contended machine): the fir wall falls
  45.5–46.2% with coalescing on, the tap slope reads 0.351–0.359 ns/tap —
  1.32–1.35x Rust, where the pre-attribution era measured 2.35x.
- The WASI interop probe's `rho_abi` pin still named format version 4 after
  the composite-boundary bump moved the format to version 5, so
  `tools/wasi-interop.mjs` exited red — 43 of 44 checks green, the one
  failure the stale claim itself — since that change landed. The pin now
  reads the version the compiler actually emits, and the probe reports all
  green again.
- The language server's missing-import quickfix no longer treats the
  toolchain's builtin `std` as a suggestion root. It rides along in every
  project automatically, so its generic names (normalize, trim, sort, ...)
  refused every one-answer suggestion that collided with them — a project
  dependency exporting `normalize` offered nothing once std/audio shipped.
  Explicit std imports resolve exactly as before, and a project declaring
  its own `std` keeps full participation.
- Rename, highlight, hover and definition now see identifier reads inside
  string interpolations: `"${x}"` folds into one lexer token, and the
  language server's occurrence walks never descended into the literal's
  parsed parts — renaming a binding used in an interpolation left the old
  name inside the string and the renamed program failed to compile. The
  parts now join the occurrence index (references, highlight and rename),
  the caret-side resolver reads them for hover and definition, and the
  boundary rule keeps a caret on the member-access dot from renaming the
  receiver. Nested interpolations and member access inside parts are
  covered; the pinned repro from the coverage sweep is un-skipped and
  green.
- The builtins reference printed a spelling that did not compile:
  `string::intoBytes(s)` was documented as a qualified call while the
  checker's qualified-call fallback covered only `from_bytes` and
  `from_bytes_lossy` (the method form `"hi".intoBytes()` always worked).
  The fallback now covers `intoBytes` too — qualified and method spellings
  compile to the same builtin, pinned equal by a test.
- Four complexity and stack-safety fixes from the performance survey, each with
  a test that is red on the pre-fix compiler. Struct-literal field matching was
  O(F^2) — every written field ran a linear find over the definition; a
  name->index memo on StructDef (first occurrence wins, so duplicate-field
  diagnostics are unchanged) serves the checker's literal path, the
  generic-inference path, the struct-pattern unknown-field scan, and the
  lowerer through a provided-by map with evaluation order preserved: a
  16,000-field literal checked in 752 ms before, 68 ms after (2026-12-13), and
  a cadence test pins the wide-struct shape. The monomorphization queue drained
  with Array.prototype.shift — O(I^2) in distinct instances; a head cursor
  processes pushes during the drain with identical semantics. The inliner's
  transformList recursed over nesting the way rc.ts did before its
  explicit-stack rewrite — a deep lowered match overflowed the JS stack; it now
  carries the same WalkFrame pattern (site order, budget accounting and output
  structure preserved), and a stack-safety test drives 60,000-deep IR through
  the inliner, which threw a RangeError before. The string pool's immortal
  literals were copied with a spread push, which throws past V8's argument
  limit; the copy is chunked at 4096 bytes, and a ~200 KB literal compiles and
  runs.
- `dyn Trait` over a trait whose method signatures name `Self` — including
  every operator trait — resolved past the documented object-safety rule
  (`canBeTraitObject` was never called), and the signature's Self then failed
  outside any impl as `unknown type 'Self'` pointing at the trait's
  declaration. The guard now fires where `dyn` is written, naming the bound
  that does work, and two fixtures that named their trait `Sub` (colliding
  with the predefined operator trait) were renamed.
- The bounds-check-elision pass walked recursively — the last recursive
  traversal after the rc and inline rewrites — and its loop analysis threw past
  ~6,500 match arms. It carries the WalkFrame pattern now (visibility chains
  are linked nodes, which also drops a per-level array copy), and the pipeline
  compiles twenty-thousand-arm matches in about a second; the measured ceiling
  is ~830,000 arms, where the next limit is the RC inserter's map capacity, not
  any recursion (bisection, 2026-12-13). Tests drive a live 20,000-arm match
  and the same match as dead code; both are red on the pre-fix compiler.
- A module's static data segment had to fit the initial pages, so a literal
  pool past 64 KiB could not instantiate at the default build. The default now
  auto-fits — initial pages are max(1, ceil(heapStart/64 KiB)) — while an
  explicit initial-pages stays a contract: too small fails at compile time with
  the required page count named, and maxPages/fixedMemory validate against the
  effective initial. The manifest's `initial-pages` key and the
  `--initial-pages` flag are optional end to end, so a 70 KB-literal module
  builds and runs with no configuration; the kernel modules are byte-identical
  (measured against a stash build, 2026-12-13).
- Eleven checker and closure assertions upgraded from substring matches to
  exact message + code pins (branch-type mismatch, break/continue placement,
  non-exhaustive match wording, float and mixed-precision for-range bounds,
  five use-after-move texts), each confirmed by running the diagnostic first.
- The multi-file flattener now rewrites tuple types and tuple-literal elements
  like any other position, lifting the bind-to-a-local-first workaround from
  std/bytesio.
- Four fuzz-harness bugs that had been silently masking coverage: the mutation
  worker never ran at all (its runner resolved a relative import from the
  parent directory, which has no dist); worker IPC flattened wasm bytes to
  plain JSON, so every mutated-binary run failed at the engine (advanced
  serialization now); mutated programs that trip one of rho's defined trap
  records raced the kill timer and were reported as failures instead of
  abandoned runs (the worker reads the record and counts them per kind); and
  the multi-file generator used an unimported name, so every multi seed was
  rejected uncounted.
- The language server's stdio transport caps one framed message at 10 MiB
  (`MAX_MESSAGE_BYTES`): a corrupt or hostile `Content-Length` header used
  to make the parser buffer the whole claimed body while waiting for it,
  so a single line ("Content-Length: 2000000000") could push the server
  toward memory death. An over-long claim is now one readable parse error
  naming both the claimed length and the cap, the claimed body is dropped
  a chunk at a time so nothing accumulates, and the stream resyncs at the
  next header — a valid frame after an oversized one still arrives. The
  absent- or invalid-header rejection and its resync are pinned too.
- A `textDocument/didChange` for a document the client never opened is now
  ignored instead of applying its ranged edits against an empty base and
  inventing text the editor never showed; `didOpen` stays the only door
  into the document store. A change whose version is below the stored one
  (an out-of-order or replayed notification) is dropped as well, an
  equal-or-newer version analyzes as before, and a client that omits the
  version keeps the analyze-always behavior.
- The language server's fallback signature printer (used for hover,
  symbols and completions when the checker's resolved signature is not
  available) mirrors the written declaration the way the compiler's
  formatter and `rho doc` spell it: the `[T, U]` type parameter list is
  kept and an unwritten return stays unwritten instead of the invented
  `-> unit` (the checker-resolved display keeps showing `-> unit` — that
  branch is the checker's answer, not the source mirror). The detail and
  extern twins follow the same rule, and a new drift guard
  (`tools/twin-drift.test.mjs`) holds both signature printers to byte
  equality over every top-level fn in std and the compiler's
  `offsetToLineCol` to identity with the server's local `lineColAt` over
  CRLF, astral, end-of-document and empty corpora.
- **std/geom's round line cap bit INTO the stroke.** `capEmit`'s Round arm
  walked its half-disc arc from the traversal-left normal through the
  BACKWARD direction (`a0 + pi*t/k`), so a round cap carved a half-disc
  bite out of the band instead of adding one past the end — SVG's own
  definition makes the cap the outward half-disc bulging in the direction
  of travel. A 3px round-capped line painted 50 pixel centers where its
  butt twin painted 54; a round cap must cover strictly more than butt.
  No test had ever exercised Round caps on an OPEN path (example 67's
  round cap is a closed ring, where caps do not apply), which is why the
  bug survived the stroking landing; the imgkit showcase's band and cap
  pins caught it — the band lost columns AND the cap gained nothing at
  once. The fix sweeps `a0 - pi*t/k`, through the segment's forward
  direction, with the law in the comment (std/geom.rho's `capEmit`), the
  JS twin updated to match (`tools/std.test.mjs`'s `jsCapEmit`), the std
  outline pin re-landed (the end-cap arc now sits at +x past the segment
  end, the start cap at -x before the start), and the claimcheck
  svg/arc-stroke pin moved 1782 → 1790 — the eight pixel centers the
  caps gained.

## [0.1.0] - 2026-12-11

The first language release. rho was restarted from scratch — the two earlier lines of the
project are kept on the branches `backup/first-pass` and `backup/second-pass` — and this
entry describes the language and tools as they stand after that restart. The toolchain
packages are prepared for npm — `@play-rho/compiler`, `@play-rho/cli`, `@play-rho/vite-plugin`
and the rest — with a pack-level release gate proving the installed flow end to end.

### Added

- **Compiler** (`@play-rho/compiler`): a lexer with source spans, an error-recovering
  parser, a type checker with exhaustiveness checks, a mid-level IR, deterministic
  reference counting inserted by its own pass and checked statically, and a WebAssembly
  emitter over linear memory with 8-byte object headers for strong and weak counts.
- **Language**:
  - Functions and recursion; `let` and `let mut`; assignment and every compound
    assignment: `+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=`.
  - `if`, `else if`, `else` and block expressions; `while`, `break`, `continue`;
    `for` loops over exclusive (`a..b`) and inclusive (`a..=b`) ranges — exact at
    `i64`'s bounds — and over `Array[T]`, with immutable loop variables.
  - `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char`, `string` and `unit`. `byte` is
    unsigned 8-bit: every arithmetic result is masked to the low 8 bits and `>>` shifts
    in zeros. Integer literals take `_` separators and range-checked type suffixes.
  - Bitwise `&`, `|`, `^`, `<<`, `>>` with a documented precedence order, and `as` casts
    between the numeric types and `char`/`byte`; float-to-int casts truncate toward zero
    and saturate instead of wrapping, float-to-byte clamps to 0..255.
  - `struct`, including generic `struct Name[T]`; `enum` with zero, one or several
    payloads per variant, including generic and recursive enums; exhaustive `match` over
    enum values (nested payload patterns included) and over `i32`, `i64`, `byte`,
    `char`, `string`, `bool` and float literals.
  - Match patterns: or-patterns `A(x) | B(x)` (alternatives bind the same names with
    the same types; the body runs once against the alternative that matched), arm
    guards `pat if cond => body` (a false guard falls through to later arms; guarded
    arms never count toward exhaustiveness), struct patterns `Point { x, y: py }`
    (every field listed by name, any order; no `..` rest), range patterns `a..b` and
    `a..=b` over `i32`, `i64`, `byte` and `char`, and `match` over `f32`/`f64`
    scrutinees with literal float patterns (NaN matches no literal and falls to the
    catch-all; floats and ranges always need a wildcard arm).
  - `trait` and `impl Trait for Type` for concrete types, inherent `impl` blocks
    including generic ones, and compile-time method calls.
  - Trait bounds on generic functions and generic struct/enum type parameters:
    `fn draw[T: Shape](x: T)` and `struct Box[T: Draw]`, with `+`-separated trait lists.
    Every instantiation re-checks that the concrete argument has an `impl` of each bounded
    trait; a method call on the parameter dispatches statically to that impl — no vtables
    and no dynamic dispatch. Generic types can also implement traits over their bare
    parameters (`impl Draw for Wrap[T]`), which satisfies the bound for every
    instantiation.
  - Generic functions with type arguments always inferred from arguments and
    annotations; per-instantiation type checking; an instantiation-depth guard.
  - Closures and function types: `fn(x: i32) -> i32 { ... }` expressions, `(A, B) -> R`
    types in annotations, struct fields, enum payloads and collection elements; bare
    function names as values; captures are by value, except that a captured `let mut`
    variable becomes a shared heap cell.
  - Method values: `h.op` (without calling it) evaluates to a function value
    `(args) -> R` over a by-value copy of the receiver taken at creation — a closure
    over a copy of the receiver. Heap receivers (`string`, `struct`, `enum`, ...) move
    into the method value and the original binding becomes unusable, exactly like
    closure captures; built-in collection methods (`push`, `get`, ...) must still be
    called.
  - Mutable captures: a `let mut` variable captured by any closure is boxed into a
    shared heap cell. The closure and the enclosing function both read and write the
    variable through the cell and observe each other's writes; two closures can share
    one cell; a declaration inside a loop body allocates a fresh cell per iteration;
    the cell is reference counted and freed when the last reference (function frame or
    escaping closure) drops.
  - Built-in `Option[T]`, `Result[T, E]` and the `?` operator.
  - Iteration over collections: `for` loops accept `Set[T]` — snapshotted into an array of
    its live elements at loop entry, so body mutations cannot affect the running loop —
    and `Bytes`, yielding `byte` elements; `Map.keys()` and `Map.values()` return snapshot
    arrays of the live entries, iterable like any array. Hash-table visit order is slot
    order and therefore unspecified.
  - `Array[T]`; `Map[K, V]` and `Set[T]` as hash tables with `remove`, with keys (and Set
    elements) restricted to `string`/`i32`/`i64`/`byte`/`char`/`bool` — Array elements and
    Map values hold any type, including `i64`/`f64`; `Bytes`; `weak[T]` with
    `weak_new` and `weak_upgrade`.
  - String concatenation with `+`, interpolation `"${expr}"` for the primitive types,
    string equality and byte-wise `.len()`.
  - Printing: `print`, `println`, `eprint` and `eprintln` over WASI preview1 `fd_write`,
    with shortest round-trip float formatting and no exponent notation.
  - Input: `read_line()` over WASI preview1 `fd_read` — one line of stdin per call,
    the newline (and a preceding carriage return) stripped, the empty string at end of
    input.
  - Multi-file programs: `import "vector.rho";` pulls in a file relative to the
    importing file's directory; the file's stem names the module and every imported item
    is used qualified (`vector::Item`, `vector::fn(...)`). Nothing is re-exported — not
    transitively; cycles are compile errors naming the chain; generics monomorphize
    across module boundaries; the root file owns `main`.
  - The entry point is validated: `main` takes no parameters and returns `i32`, `i64`
    or `unit`; a module without `main` is still accepted as a library.
- **Command line** (`@play-rho/cli`): `rho build`, `rho check`, `rho run` (on Node.js, or
  on `wasmtime` with `--wasmtime`) and `rho fmt`. `rho run` executes `main()` and relays
  what the program prints to stdout and stderr on both paths. Both paths exit with the
  status `main()` returned, truncated to 0..255, and pipe stdin to `read_line()`.
  `build`, `check` and `run` resolve `import`s from disk, relative to the input file,
  and report diagnostics under each module's own file name.
- **Language server** (`@play-rho/lsp`): diagnostics, hover, go to definition, completion
  and document symbols over stdio, with no runtime dependencies. For a file on disk the
  server resolves `import`s best-effort and surfaces problems in imported modules on the
  import line; hover answers for module-qualified items.
- **Playground** (`@play-rho/playground` and the website): edit, run and share programs in
  the browser. Programs run in a worker with a time limit, so an endless loop cannot
  freeze the page. Printed output appears above the return value.
- **Website** (`@play-rho/site`): the landing page and the playground, built with esbuild
  and published to GitHub Pages by a workflow.
- **VS Code extension** (`@play-rho/vscode`): syntax highlighting and a language-server
  client. Not yet published to the Marketplace.
- **Examples** (`examples/`): the showcased programs in one place, each compiled and run
  by the test suite against the result stated in its `// expect:` header, the stdout
  lines stated in its optional `// expect-print:` header, and canonical formatting.

- Ordering comparisons on user types through a thirteenth predefined operator
  trait, `Cmp`. `impl Cmp for V { fn cmp(self, other: V) -> i32 { ... } }`
  provides `<`, `<=`, `>` and `>=`: the method returns a negative value when
  `self` orders before `other`, zero on a tie, positive after (Rust-shaped; a
  `-1/0/1` discipline is recommended, but the operators read only the sign, so
  `self.tenths - other.tenths` is a valid `cmp`). Each operator lowers at
  compile time through the same operator-trait dispatch as `+` to the impl's
  monomorphized method followed by a comparison against zero — `a < b` is
  `a.cmp(b) < 0` — and the expression's type is `bool`; `==`/`!=` stay on `Eq`.
  It works on structs and enums, generic trait impls materialize per
  instantiation, and a `T: Cmp` bound admits `a < b` on the parameter. Tuples
  stay equality-only (ordering a tuple is rejected), primitives keep their
  built-in comparisons (`impl Cmp for i32` is rejected by the same law as
  `Add`), an inherent `cmp` does not satisfy the operator, and a `cmp` whose
  return type is not `i32` fails the ordinary trait-completeness check.
- Compound assignment on overloaded operator types. When the place's type has
  the matching operator-trait impl, `x += y` (and `-=`, `*=`, `/=`, `%=`, `&=`,
  `|=`, `^=`, `<<=`, `>>=`) lowers to the binary operator's impl call with the
  result assigned back — the same RC law as `x = x + y` (the old value drops,
  the new binds, leak-check verified) and the same mutability law as plain
  assignment (`x` must be `let mut`). It applies to plain locals, struct
  fields (`h.acc += v`) and captured `let mut` variables (the write goes
  through the shared cell). Primitives and strings keep their builtin fast
  paths — numeric compound assignment stays a machine op and string `+=` keeps
  its amortized in-place fold — and a user type without the impl gets a
  pointed diagnostic (`type 'V' has no impl of 'Add'; 'x += y' needs one`).
- Manifest-based projects in the CLI. A `rho.toml` file (`[package]` with
  `name`, `version`, `entry`; defaults are the directory's name, `0.1.0` and
  `src/main.rho`) describes a project that `rho build`, `rho run` and
  `rho test` find by walking up from the working directory: `rho build`
  writes `target/<name>/<name>.wasm`, `rho run` builds the entry and runs the
  built module, and `rho test` searches the whole project. With an explicit
  file argument the commands stay single-file. The manifest parser is a small
  vendored TOML subset with positioned errors; unknown keys, wrong-typed
  values and bad syntax are named at their line and column, never silently
  ignored.
- `rho init <dir>` (alias `rho new`) scaffolds a hello-world project —
  `rho.toml`, `src/main.rho`, a `.gitignore` for `/target`. It refuses a
  non-empty directory without `--force`, and `--force` only adds the missing
  scaffold files, never rewriting an existing one.
- `rho package` writes `target/package/<name>-<version>.zip` containing the
  compiled module, the manifest, and exactly the sources that produced it.
  The archive is deterministic: entries are sorted, stored uncompressed with
  the fixed timestamp 1980-01-01, so repeated runs of the same sources produce
  byte-identical zips (verified byte-for-byte in the CLI tests).
- The `rho test` and `rho fmt` searches now also skip `target/`, the
  directory the project commands write into.

- Strings can be taken apart: `for c in s` iterates the string's Unicode scalar
  values, `s.chars()` returns them as a snapshot `Array[char]`, `s.char_at(i)`
  returns the character at a character index as `Option[char]` (`None` out of
  range — never a trap), and `s.chars_count()` counts characters where `s.len()`
  counts bytes. Free forms `str_chars`, `str_char_at` and `str_chars_count`
  share the builtins. Decoding applies one law everywhere: each byte that cannot
  join a well-formed UTF-8 sequence yields one U+FFFD and consumes exactly one
  byte.
- `Bytes` work as `Map` keys and `Set` elements: they hash and compare by
  content, dedup across distinct objects with equal contents, and the table
  drops them like any heap key. They are mutable — a key pushed to after
  insertion stays reachable only under its old content.
- `rho test`: a test runner for the header convention the showcased examples already use.
  With no paths it discovers every `*.test.rho` under the current directory — skipping
  `node_modules`, `build`, `dist` and hidden directories — and each path argument is one
  file to run as given or a directory to search the same way; `--list` prints what was
  found, one path per line, and runs nothing. Every file must compile and run without
  trapping; a `// expect:` header states what `main()` must return, and repeated
  `// expect-print:` lines state the program's whole stdout. Output is one `✔ name` or
  `✘ name — reason` line per file — the name is its `// title:`, else its path relative
  to the working directory — followed by an `N passed, M failed` summary; the exit status
  is 0 only when everything passed, and 1 when any test failed or nothing was found.
  `--wasmtime` runs the same checks through an external wasmtime, where the value checked
  is the exit status `main()` handed to `proc_exit`, so only values in the low byte are
  checkable there. Both engines run through the code path `rho run` uses.
- `rho fmt` takes any number of paths, and directories, not just one file: each file
  argument is formatted as it stands, each directory is searched for `*.rho` files with the
  rules `rho test` searches by (recursive, skipping `node_modules`, `build`, `dist` and
  hidden directories, sorted), and with no paths the current directory is searched. Writing
  stays in place, one `formatted <path>` line per rewritten file, and a run over more than
  one file ends with a summary (`N formatted, K already formatted, W warnings, F failed` —
  under `--check`, `N formatted, K unformatted, ...`). A file that fails to parse is one
  failed file, reported with its diagnostics and skipped — it never aborts the batch, and
  the exit status is 1 when any file failed. A file holding a comment the formatter cannot
  place is still left untouched, with a warning naming it: under `--check` that fails the
  check, and otherwise the run skips the file and goes on, so no comment is ever dropped.
  `--check` itself works over any number of paths and exits 1 when any file is unformatted,
  has an unplaced comment, or fails to parse, 0 when every file is verified formatted, and 1
  with a clear message when no files are found. One explicitly named file keeps the exact
  single-file behavior and output from before, quiet and without a summary.
- Self-tail-recursion elimination: a new IR pass (between lowering and RC
  insertion) rewrites every function whose recursive calls are all tail calls
  into a loop — each tail call becomes parameter re-binding plus a jump back to
  the function entry — so a tail-recursive run of N iterations uses one Wasm
  stack frame instead of N (a count loop to 1,000,000 runs where plain
  recursion overflows the stack). Tail position means the call's result flows
  unchanged to the function's return: `return f(...)`, the trailing expression,
  the same position in `if`/`else` arms, and a match's unguarded catch-all arm
  (`_ => f(...)`); in every other match arm only the `return f(...)` form
  qualifies, and an arm expression there stays a plain call. The pass bails
  per function (keeping correct plain
  recursion) when a parameter is captured by a closure, when a self call sits
  in non-tail position (including inside `while` bodies), or for mutual
  recursion, which is untouched. The RC balance checker verifies the rewritten
  bodies like any lowered loop.

- The playground editor has the language server's analysis behind it. `@play-rho/lsp` now
  publishes a `./analysis` entry: the pure, Node-free half of the server (keywords and
  builtin metadata, coordinate conversion, lexical scopes, hover, completion, document
  symbols), which takes the compiler as a parameter instead of importing it, so a browser
  bundle does not pull the compiler along. The server keeps its stdio protocol, document
  sync, disk-based project resolution and go to definition in `handlers.ts` and delegates
  the rest. `@play-rho/playground` gains `createLanguageService(api)`: `completions(source,
  line, col)`, `hover(source, line, col)`, `documentSymbols(source)` and `diagnostics(source)`
  over one cached analysis pass per source text, with 1-based lines and columns. The
  playground page wires it into the editor: Ctrl+Space opens a keyboard-navigable completion
  popup (arrows, Enter/Tab to insert, Escape to dismiss, closes on blur, scroll and clicks),
  resting the mouse on a symbol shows its type or signature in a tooltip, and diagnostics
  get wavy underlines at their ranges in the highlighted backdrop, in both color schemes.
- The playground page shows a document outline beside the editor: the program's functions,
  structs, enums, traits and impl blocks with their members, refreshed by the same debounced
  check pass that updates the diagnostics (one analysis per keystroke — the outline reads the
  service's cached tables, never a second pass). Clicking an entry selects the declaration's
  name in the editor, so the textarea's caret lands on its line, and the entry whose
  declaration contains the caret stays highlighted as it moves; an empty program shows a
  quiet "No declarations." placeholder, and at phone width the panel stacks under the editor
  and scrolls inside a capped height. Document symbols report impl blocks now, named for
  their trait and target (`Draw for Point`, carried as LSP `Class` symbols with their
  methods as children), so the language server's outline gains them too.
- Rename, references and formatting in `rho-lsp`: the server gains
  `textDocument/references`, `textDocument/prepareRename`, `textDocument/rename` and
  `textDocument/formatting`, and the VS Code extension offers them. Rename is
  single-document: it rewrites every use of the symbol in the open file, shadowing
  respected, and a module-qualified name reports as not renamable instead of
  half-renaming. Formatting reuses the formatter's never-drop-a-comment contract, so a
  comment that would have to move leaves the text untouched. The playground page wires the
  same into the editor: <kbd>F2</kbd> opens a rename box over the symbol at the caret, and
  the Format button (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) reformats, refusing
  the same way.
- A JSON tool written in rho, under `demo/`: a parser producing positioned error
  values, a canonical serializer (byte-sorted members, shortest round-trip floats
  through exact decimal conversion), and structural equality — about 2,150 lines,
  no recursion anywhere (explicit heapside stacks), 5,000-deep documents round-trip.
  Its fixtures run under `rho test demo/`, `tools/demo.test.mjs` (part of
  `pnpm test`) fuzzes the number handling against the host's JSON parser, runs
  both engines and leak-checks; parsing a 55 KB document runs ~2 ms per round trip.
- Occurrence highlighting and type-aware completions in the editor:
  `rho-lsp` gains `textDocument/documentHighlight` — every use of the symbol at
  the caret, classified read/write where the analysis can prove it (assignment
  targets and `let` names are writes; a field target's base object stays a
  read) — and completions after `.` now resolve the receiver's type and offer
  what it actually has: user-declared struct/enum impl methods, the built-in
  `string`/`Array`/`Bytes`/`Map`/`Set` methods with the concrete type arguments
  spelled into each signature (`fn get(key: string) -> Option[i32]`), prefix
  filtered by whatever is typed after the dot. The VS Code extension advertises
  the capability; the playground highlights the caret symbol's occurrences in
  the editor backdrop (debounced, cleared when the caret leaves a symbol, both
  color schemes) and its completion popup gains the `method` kind.
- Match struct patterns accept a `..` rest pattern: `Point { x, .. }` matches by naming
  a subset of fields, and the unlisted fields are neither bound nor checked. `..` may
  appear at most once per pattern, in any position (leading, middle or trailing —
  position has no meaning since fields bind by name, and the formatter keeps the
  written position); `.. name` is a compile error because a rest cannot bind, and the
  bare `Point { .. }` matches every value of the struct. A struct pattern with `..`
  counts toward exhaustiveness when every named field pattern covers its field type,
  and an unbound field is left in the scrutinee's ownership, so nothing is dup'd,
  dropped or leaked by the pattern itself.
- Two showcased examples: `examples/13-trait-bounds.rho` (trait bounds on generic
  functions and generic structs, several traits per bound) and
  `examples/14-match-guards.rho` (guarded arms, or-patterns and range patterns).
- Five more showcased examples: `examples/15-shared-captures.rho` (a captured
  `let mut` as a shared cell, and a method value as a function value),
  `examples/16-struct-patterns.rho` (struct patterns with field literals and `..`
  rests), `examples/17-sets-bytes-maps.rho` (`Set` dedupe and iteration, `Bytes`,
  `Map.remove` and the `keys()` snapshot, string concatenation with `+`),
  `examples/18-read-line.rho` (`read_line()` at end of input) and
  `examples/19-tail-recursion.rho` (a tail-recursive count to 1,000,000 over
  `i64`, run in one stack frame by the loop rewrite).
- The VS Code extension is validated inside a real editor host. `pnpm --filter rho smoke`
  downloads a stable VS Code (into the OS temp directory, never the repository), launches
  it through `@vscode/test-electron` with the extension loaded from the checkout, opens a
  `.rho` file with a deliberate type error, and asserts that a `rho` diagnostic and
  completion answers arrive through the real editor APIs. The run is opt-in so the
  regular test loop stays short: the smoke test skips itself with a reason unless
  `RHO_VSCODE_SMOKE=1`, when `@vscode/test-electron` is missing, or when the network is
  unreachable, and `RHO_VSCODE_SKIP_DOWNLOAD=1` reuses the previously downloaded copy
  instead of going online.
- Headless suites for the extension cover the server-resolution logic and the wire
  protocol: `resolveServerCommand` is unit-tested against the workspace checkout (sibling
  `packages/lsp` build run with `ELECTRON_RUN_AS_NODE`) and standalone layouts (a global
  `rho-lsp` from `PATH`, custom `rho.lsp.path` with `rho.lsp.args`), and a raw LSP
  JSON-RPC conversation with the spawned `rho-lsp` over real stdio frames checks the
  initialize capabilities, `publishDiagnostics` for a broken program, `shutdown` → `exit`
  (cleanly with code 0, with 1 when `exit` arrives before `shutdown`), and that the
  server keeps answering after a document with an unresolvable import.
- The out-of-memory contract is now stated where the runtime is documented and pinned
  by tests. The runtime section of the spec (spec/overview.md) spells out what an
  `RhoOOM` abort means: every allocation is attempted before the state changes it
  enables (array growth, map rehash, string building), so no half-mutated collection
  exists when the host throw ends the wasm call; the emitted code also traps
  immediately after the `rho.oom` call, so a host shim that returns instead of
  throwing still cannot resume the module; and an aborted instance keeps no
  recoverable state — a fresh instantiation is the only response. Two end-to-end
  tests pin the observable halves: calling `main` again on an aborted instance
  throws `RhoOOM` again instead of resuming, and a fresh instantiation of the same
  program computes the true result, untouched by the aborted run.

### Changed

- Freed heap blocks are recycled through size-class free lists instead of being left to
  the bump pointer. Every block whose strong and weak counts reach zero goes back to a
  power-of-two class (16 B to 2 GiB, one LIFO list per class, exact-class pops with no
  splitting); the next allocation of that class takes the block back with its payload
  zeroed, and bump allocations reserve the full class size so a recycled block always
  fits its class. Churn-shaped programs peak at their live set instead of their
  cumulative allocations: 100k closure churn drops from 2.9 MB to one 64 KiB page, the
  interpreter microbench from 6.7 MB to 64 KiB, and repeated 10k-map builds reuse their
  slot arrays and key strings. `__rho_live_objects` keeps counting allocated-but-not-yet-
  recycled blocks, so exit-time leak checks are unchanged. Requests the runtime cannot
  classify or size (2 GiB and up, and buffers below the minimum class whose size is not
  recoverable) are abandoned as before, never misclassified.
- Linear memory grows geometrically: the allocator requests the pages it is short plus
  half the current size, so allocation-heavy loops grow in a few large steps instead of
  one 64 KiB page at a time. Peak linear memory can rise (up to roughly 1.5x on the
  measured probes) in exchange for much less time spent growing.
- A failed memory growth is a clean runtime error instead of a bare trap: every module
  imports a `rho.oom` host function that the allocator calls when `memory.grow` refuses,
  `instantiateRho` surfaces it by throwing `RhoOOM("out of memory")`, and `rho run`
  prints `out of memory` on stderr and exits with status 1. (`rho run --wasmtime` links
  the import with wasmtime's `-W unknown-imports-trap`, where it fires as a trap.)
- The compiler builds modules measurably faster with about half the transient memory:
  the binary emitter writes into a doubling `Uint8Array` with typed writes instead of
  growing a plain array of boxed bytes.
- String literals are static immortal pool objects (dup/drop are no-ops on them) instead
  of a heap allocation per mention, and string interpolation folds its pieces into one
  n-ary concatenation — one size pass, one allocation, one copy per piece — instead of a
  left fold that allocated at every step.
- String hashing reads words at a time (FNV-1a lanes over `u32` halves plus a murmur3
  `fmix32` finalizer) instead of byte at a time. The hash value changes; nothing
  persists across compilations and every table in a module hashes through the same
  function.
- `Map` and `Set` lookups go through a real hash table (FNV-1a hashing over open
  addressing) instead of the earlier linear scan.
- Float formatting produces the shortest decimal that round-trips and never uses an
  exponent: `1.0` prints as `1`, `3.5` as `3.5`, and `1e21` spells out every digit.
- `rho build` creates the directory of its output path, and reports an output it cannot
  write as a single error line.
- `rho fmt` reports syntax errors instead of silently leaving the file as it was.
- `rho run --wasmtime` executes the module as a WASI command through a generated `_start`
  export; both run paths relay `main()`'s return as the process exit status (i64 results
  wrap to i32, truncated to 0..255), instead of wasmtime's experimental `--invoke` that
  always exited 0. Wasmtime itself refuses to relay statuses of 126..255, so those runs
  end in its error rather than in a status.

- The `Structs and traits` showcase (`examples/02-structs-and-traits.rho`, the
  landing page's first tour stop) goes one step past the direct method call: a
  `charge(p: dyn Payable)` parameter takes any value that implements the trait,
  and `main` returns both totals (`4200`). The tour's copy, in both languages,
  gains the sentence a reader needs at that point — a parameter is typed
  `dyn Payable`, and a trait's name alone is not a type.
- The four public packages (`@play-rho/compiler`, `@play-rho/cli`,
  `@play-rho/lsp`, `@play-rho/playground`) carry complete npm metadata —
  description, keywords, MIT license, repository, engines (node >= 24), a
  files whitelist shipping only built output plus README and LICENSE,
  `sideEffects: false`, and `prepublishOnly` building and testing before any
  publish. Internal dependencies use the `workspace:^` protocol, which
  rewrites to published `^0.1.0` ranges on pack. `tools/versions.test.mjs`
  keeps every package version aligned with the compiler's `VERSION` export.
- Dynamic dispatch: `dyn Trait` trait objects. A concrete value whose type implements a
  trait can be boxed into a heap object carrying a per-(concrete type, trait) vtable plus
  the value — `expr as dyn Trait`, or the same upcast implicit at annotated bindings,
  assignments, arguments, returns, struct/enum fields and collection elements. Method
  calls on a trait object load the vtable entry (trait methods in declaration order) and
  dispatch at run time to the concrete impl; a heterogeneous `Array[dyn Shape]` dispatches
  per element, a `dyn Shape` satisfies a `T: Shape` bound, and `Option[dyn Shape]`,
  `weak[dyn Shape]`, struct fields and closures hold boxes like any other heap value.
  Boxes reuse the closure object layout, so dropping one releases its payload through the
  ordinary RC rules and the leak checks stay exact. Unsupported in 0.1: downcasting,
  sub-trait upcasts (`dyn Sub` to `dyn Super`), boxing scalars, and method values on
  trait objects.
- Tuples: fixed-size immutable product types written `(a, b)` and typed `(T1, T2)`
  in every type position — parameters, returns, `let` annotations, struct fields,
  enum payloads and generic arguments. Elements are positional (`t.0`, `t.1`,
  nested chains like `t.1.0` included; a non-numeric or out-of-bounds index is a
  compile error), destructured by `let (a, b) = t` and by `for` patterns (nesting
  and `_` wildcards included), and matched with tuple patterns in `match`
  (`(a, b) => ...`, resolved through the struct-pattern machinery). `==`/`!=`
  compare element-wise when every element type supports equality — non-unit
  primitives and nested tuples; a tuple holding a struct, enum or unit element is
  rejected. There are no single-element tuples: `(x)` is just `x` and `(x,)` is a
  syntax error. Tuples are anonymous structs underneath — same heap layout, same
  reference counting, same drop dispatch — so the RC balance checker treats them
  exactly like structs.
- Operator overloading through thirteen predefined traits: `Add`, `Sub`, `Mul`,
  `Div`, `Rem` (binary arithmetic), `Neg` (unary minus), `BitAnd`, `BitOr`,
  `BitXor`, `Shl`, `Shr` (bitwise and shifts), `Eq` (providing both `==` and
  `!=`) and `Cmp` (providing all four ordering operators — see Added below).
  `impl Add for Vec2 { fn add(self, other: Vec2) -> Vec2 { ... } }` needs no
  trait declaration; the operator dispatches at compile time to the impl's
  monomorphized method, exactly like a trait-method call, for concrete impls,
  generic trait impls (`impl Add for Box[T]`) and operators inside generic bodies
  (`T: Add` bounds admit `a + b` on the parameter). Primitives keep their built-in
  operators — an operator-trait impl targeting a primitive is rejected.
- `for` directly over a `Map[K, V]`: `for (k, v) in m` (or `for kv in m`, reading
  `kv.0`/`kv.1`) iterates one snapshot of the table's live entries taken at loop
  entry, built by a new single-pass `rho_map_pairs` runtime family that allocates
  a fresh `(K, V)` pair object per entry with dup'd references to heap keys and
  values (six variants over the key/value slot widths). Mutating the map inside
  the body is safe because of the snapshot law — the same one Set iteration has —
  and the visit order is the hash-table slot order, deliberately unspecified.
- LSP: tuple element access completes its positional fields (with a mid-edit
  fallback that reads the element count straight off the tuple literal when the
  program does not typecheck yet), hovers as `(field) (i32, string).0: i32`, and
  destructured `let`/`for` bindings appear in completions with their element
  types.
- `examples/21-tuples-and-operators.rho`, a showcased program combining tuple
  destructuring, `for` over a `Map`, and `Add`/`Eq` impls (compiled, run and
  checked against its `// expect:` header like every example).

- A full diagnostic census and quality pass over the compiler's error reporting
  (the machine-generated table lives in an untracked scratch area beside the
  probe harnesses — `tools/` today; the spec appendix below is the committed
  documentation): every diagnostic site in
  lexer, parser, type checker, project driver and the runtime/CLI layer is now
  enumerated, and every distinct message is exercised and pinned by a test — negative
  tests were added for the ~120 messages nothing pinned (signature and receiver-type
  errors for every builtin, type-constructor arities, pattern and range rules, generic
  impl rules, import-path laws, runaway-instantiation guards, and more).
  Messages follow one style, and three drifted
  wordings were aligned: the ordered-comparison error now reads like the `==` one
  ("cannot compare values of type 'i32' and 'f64' with '<'"), and the `%` operator and
  `for`-range messages name the allowed integer types the way the shift/operand
  messages do.
- The diagnostic limit: a phase stops reporting after 100 diagnostics and appends one
  E0008 note ("too many diagnostics; stopped reporting after 100"), so a pathological
  file (5000 garbage characters used to produce 5001 diagnostics) yields a bounded
  report and terminates quickly.
- Two unreachable diagnostics were removed: "integer literal cannot use 'f32' suffix"
  and its 'f64' twin could never fire — the lexer turns any suffixed integer spelling
  into a float literal — and `rcBalanceDiagnostics` is now an exported helper used by
  both `compile` and `compileProject` for the E0900 mapping.
- The spec (spec/overview.md) gained a "Diagnostics" appendix: the code table by phase
  and the reporting-limit law, kept terse.

- The VS Code extension's package name is now `rho` (publisher `play-rho`, so the
  extension id is `play-rho.rho`). The npm-scoped name `@play-rho/vscode` leaked into the
  extension id (`play-rho.@play-rho/vscode`), which is invalid for the Marketplace and
  invisible to `vscode.extensions.getExtension("play-rho.rho")`; the real-host smoke test
  caught this on its first run. Workspace references (`pnpm --filter rho`) and the
  client's `clientInfo` follow the new name.

### Fixed

- `rho fmt` dropped every comment when it rewrote a file. It now keeps comments, and
  leaves a file untouched when it cannot place a comment without moving it.
- `import` declarations were parsed and then silently ignored. The checker now rejects
  them with a message.
- `rho run --wasmtime` left its temporary module behind in the system's temporary folder
  on every run. It is removed now, on every exit path.
- Map and Set lookups (`map_get`, `map_has`, `set_has`) leaked one heap reference per
  lookup by never releasing the key they inspected. Programs end with zero live objects
  again.
- A `while` loop in a function returning `unit` mis-balanced reference counts across
  iterations. The inserted counting is balanced, and the static balance verifier accepts
  such functions again.
- A `0byte` literal failed to lex: the `0b` was read as a binary-literal prefix. `0byte`
  now lexes as the byte zero with its suffix.
- Integer literals with a type suffix were not range-checked against it. Out-of-range
  literals such as `256byte` or `9_223_372_036_854_775_808i64` are compile errors now.
- The CLI silently ignored misspelled or unknown flags (e.g. `rho build --out`); every
  command now rejects them, naming the accepted flags.
- An i64 `main()`'s return value was dropped from the Node.js exit status.
- The VS Code extension's "Restart Language Server" command broke the new session: the
  old server's exit event arrived after the restart and discarded it.
- String interpolation ended its body at the first `}` instead of the matching one, so
  `"x=${ {5} }"` cut the expression mid-block and the parser failed at EOF. Braces are
  depth-counted now, and braces inside nested string/character literals and comments
  never count: block, `if`, `match` and struct-literal bodies interpolate whole.
- A numeric suffix after a hex literal mis-lexed: `0xFFbyte` failed with the nonsense
  diagnostic "unknown numeric literal suffix 'yte'", and `0xFFf64`/`0xFFf32` silently
  lexed as plain hex integers (0xFFf64 became 1048420). A whole-word suffix now ends
  the hex digit run — `0xFFbyte` is 255, `0xFFf64` is 255.0 — while `0xffbeef`,
  `0xFFb8` and `0xFFb` stay plain hex.
- Deeply nested source overflowed the parser's JavaScript stack, so `rho check`, `rho
  run` and `rho fmt` died with a raw `RangeError: Maximum call stack size exceeded`
  instead of a diagnostic. The parser now enforces a nesting-depth limit and reports
  deep constructs as a normal compile error.
- The language server exited on a pathological `textDocument/didOpen` or `didChange`:
  notification handling was unguarded, so one hostile file killed the process. Errors
  from notifications are now reported to the client (`window/logMessage`) and the server
  keeps serving, matching the request path's behavior.

- A trait's bare name written where a type is expected — `fn f(p: Payable)`,
  `let x: Payable = ...`, `Option[Payable]` — was reported as `unknown type
  'Payable'`, although the trait is declared. The message now says the name is a
  trait, not a type, and names both spellings: `dyn Payable` for a value of any
  type implementing it, or the bound `[T: Payable]`. A trait with no trait object
  form in 0.1 — one whose signatures name `Self`, the predefined operator traits
  among them — is offered only the bound, and inside a generic declaration the
  message names the field, parameter or return type it sits in. A name that is
  nothing at all is still an unknown type.
- Completion offered a trait's bare name wherever the cursor stood, type
  position or not, although a trait is never a type by itself (`fn f(p: Payable)`
  is `unknown type 'Payable'`), and in a type position it listed functions,
  locals and keywords next to the types. The server now reads the position:
  where a type is written it offers types only — a trait as the `dyn Trait`
  item, which inserts both words and is matched by the trait's name — after
  `dyn`, in a bound and after `impl` it offers the trait names, a cast only
  its numeric targets, and everywhere else no trait name at all. The VS Code
  client passes the item's text to insert and to match through, and the
  playground popup applies the same item.
- The playground editor did not indent: Enter copied the previous line's
  indentation and a typed closing bracket stayed where it landed, because the
  editor relied on a CodeMirror indent hook that needs a language package the
  playground does not have. A bracket-following rule now answers Enter, a
  closing bracket typed at the start of a line and the re-indent command —
  relative to the indentation the document already has, and blind to brackets
  inside strings, character literals and nested block comments.
- `Array[f32]`, `Map[K, f32]` values (and the `Option[f32]` payloads and
  `(K, V)` pairs `for`-over-`Map` allocates) failed to instantiate at all:
  the lowerer passed f32-typed values straight into the word-slot runtime
  helpers whose parameters are i32, because the slot-suffix table only
  monomorphizes i64 and f64. An f32 slot is the same 4 bytes, so the lowerer
  now reinterprets the bits at every collection call boundary (`f32bits` /
  `bitsf32` argument/result conversions on the IR call instruction). Map
  keys and Set elements stay non-float by the hashability law; an 11-test
  suite pins every path, all leak-free.
- The runtime UTF-8 decoder rejected `EE`/`EF` lead bytes whose second byte
  is `A0`..`BF`: the surrogate-exclusion law applies to the `ED` lead only,
  but it was spelled `b < 0xED | second < 0xA0`, which bound `EE`/`EF`
  sequences too — U+FEFF, U+FFFD itself and all of U+F000..U+FFFF arriving
  over `read_line` decoded as three replacement characters. The law is now
  `b != 0xED` explicitly.
- A trait or impl method whose first parameter is not `self` compiled, and
  the first call on it crashed the checker with an internal error (the
  argument-count arithmetic on the parameter-less signature went negative).
  Trait declarations, concrete impls and generic impls now reject such
  methods with a pointed diagnostic. Found by the seeded fuzz
  (`tools/fuzz.mjs`), which this release also adds: grammar generation,
  an exact i32 expression oracle, mutation of the repository's own sources,
  stress shapes, multi-file projects, and the formatter invariants, all
  seeded and reproducible.
- Printing or interpolating any `char` above U+007F emitted invalid UTF-8: the
  Wasm helper that encodes a scalar as UTF-8 built its continuation bytes by
  shifting the code point right without masking the low six bits, so bit 6 (and,
  in three-byte sequences, bit 12) of the scalar leaked into every continuation
  byte and characters like `é` printed as two replacement characters. The bytes
  are masked now, and an end-to-end test prints a char from each encoding width
  and checks the exact bytes on stdout.
- A shadowing declaration's initializer read the new binding instead of the one
  it shadows: `let x = 1; let x = x + 1;` bound 1 (and the string form failed the
  RC balance check outright), because lowering declared the fresh local before
  evaluating its initializer while the type checker resolved the name to the
  outer binding. Lowering now declares after the initializer evaluates, so the
  redeclaration binds 2 and a closure written in the initializer captures the
  shadowed binding.
- A leading UTF-8 BOM made a file fail to compile with an error about an
  invisible character, and `rho fmt` refused to format it. The tokenizer now
  skips one leading BOM (a BOM anywhere else stays an error).
- Lexer and parser diagnostics echoed raw control characters (NUL, VT, FF, BOM)
  into their messages, where terminals render nothing. The text is escaped as
  `\u{XXXX}` now.
- `0b12` and `0b2` produced misleading syntax errors about a juxtaposed literal
  or an unknown suffix. They now report the digit run properly: `invalid digit
  '2' in binary literal`, and `expected binary digits after '0b'`.

- Dropping a deeply nested value crashed the compiled program: `rho_drop`
  disposed a dying object's payload by one recursive call per heap child, so
  freeing a `Cons` chain crashed with `RangeError: Maximum call stack size
  exceeded` past roughly 7,600 levels of nesting (Node; the exact threshold is
  engine-dependent). The disposal walk is now iterative: a death queues the
  block on an explicit drop stack (an entry packs the block pointer with a
  `weak_rc > 0`-at-death flag) and a loop pops entries, disposes each block's
  fields through `__rho_drop_child` (which pushes dying children without ever
  calling back into `rho_drop`), and recycles the block unless its flag says a
  weak reference still points at it. The stack reserves bump memory directly —
  never a free-list block, so a pending walk can never lose its memory to an
  allocation — and grows by doubling, so freeing depth is bounded by linear
  memory: a 1,000,000-deep chain now drops in tens of milliseconds where 10,000
  crashed. Weak cycles keep their law (the flag is the `weak_rc` snapshot taken
  before any disposal, so a `rho_weak_drop` that retires a block still sitting
  on the stack is honored exactly once), the free-list recycle and
  `__rho_live_objects` behavior are unchanged, and 10k/100k-deep chains,
  mutual enum/struct nesting, repeated deep drop inside a loop, and deep drops
  under weak references are pinned by tests and a probe.

- A `match` with many arms (about 1000-2000 on a typical machine, load
  dependent) crashed the compiler's lowering pass with `RangeError: Maximum
  call stack size exceeded`: the arm chain was built by one nested closure
  chain per arm. Lowering now assembles the chain bottom-up — each arm emits
  its own dispatch block (a per-arm flag that pattern tests and guards clear,
  plus one trailing `if` whose fail branch is the next arm's block), so the
  next arm is referenced exactly once per arm and lowering, RC insertion,
  verification, and Wasm emission stay linear in the arm count. The previous
  shape also rebuilt the remaining chain once per consumer of an arm's fail
  path, so a chain of k guarded arms compiled 2^k arm subtrees. 2000- and
  5000-arm literal matches now compile and run.
- The IR walkers behind that chain are depth-safe too: the RC-insertion walk,
  the RC verifier, the Wasm emitter (and its runtime-helper collectors), and
  the tail-recursion pass's self-call counter traverse instruction trees with
  explicit stacks instead of one nested call per nesting level, so a deeply
  nested lowered match can no longer overflow the compiler's stack in a later
  pass.
- A pattern binding from one `match` arm could shadow an outer variable inside
  a later arm's body: the lowering scopes stayed open across the recursive arm
  build, so `_ => x` after an arm that bound `x` read the earlier arm's slot
  instead of the outer variable the type checker resolved the name to. Arm
  scopes now close with their arm.

- Compiled modules carried every fixed runtime helper — allocation, the drop
  walk, weak references, strings, arrays, bytes, maps, sets, hashing, snapshots
  — whether or not the program used them (a hello-world was 7.4 KB). The
  emitter now includes a helper only when the lowered program can reach it:
  direct emissions seed the working set, helper dependencies are pulled in
  transitively from a static table, and a validation pass re-scans every
  included body at emit time, so a bookkeeping drift fails the compile instead
  of emitting a dangling call. Hello-world is ~2.2 KB, a numeric kernel a few
  hundred bytes (-96% on the benchmark programs), map and float programs about
  half their old size — and small modules compile faster, since fewer bodies
  are emitted. Every module still imports `rho.oom` and exports
  `__rho_live_objects`.

- String interpolation formatted every scalar piece through its string
  formatter and a fresh heap temporary before concatenating. Integer, `byte`
  and `char` pieces now ride raw values and are written straight into the
  result buffer — the bytes are exactly what the `print` formatters produce —
  so an interpolation-heavy loop runs 22-43% faster and allocates one string
  per result instead of one per piece; float and `bool` pieces keep the string
  path.

- Tail calls in non-final block-shaped `match` arms (`0 => { walk(n - 1) },`)
  were not eliminated: the arm-skip suffix the lowerer emits between dispatch
  and the return hid the tail position from the analysis. The suffix is now
  recognized as a transparent skip under a provable flag-write discipline —
  anything else, including adversarial code, keeps plain recursion — so
  1,000,000-deep recursion through a match arm runs in constant stack. A
  function whose transformed body would exceed 25,000 instructions keeps plain
  recursion: collapsing a machine-generated multi-thousand-arm `match` into one
  loop body could exceed engine limits on single code objects.

- Formatting `i64`'s minimum through interpolation or any `i64`-to-text path
  printed a trailing `(` instead of the final `8` (`-922337203685477580(`):
  the opcode constant used by the digit loop was `i64.rem_s` mislabeled as
  `i64.rem_u`, so the last remainder of a negative operand came out wrong. The
  constant is fixed, both the formatter and the interpolation digit writer
  print `-9223372036854775808` now, and the extremes are pinned by tests.

- `print`, `println`, `eprint` and `eprintln` of an integer, `byte` or `char`
  formatted through a heap string and two writes per call. Dedicated runtime
  helpers now stage the digits (or UTF-8 bytes) plus the newline in a small
  scratch area and issue one `fd_write` per call — no allocation, no drop;
  printed bytes are unchanged, and `println(i32)` in a loop runs about twice as
  fast under wasmtime.

- User functions nothing reachable calls were emitted into every module.
  Reachability now runs over the merged program at emit time: a function no
  reachable code calls — and closures whose creating code is unreachable —
  leave the type, function and code sections, and the indirect-call table
  carries only slots reachable code names. A module with 400 dead helpers now
  compiles to the same bytes as without them; program-visible behavior is
  unchanged, and a kept body referencing a dropped function fails the compile
  instead of emitting a dangling call.

- The `?` operator refused to compile with any aggregate payload: `let p = get()?;`
  where `get()` returns `Result[string, E]` — or an `Array`, `Map`, or struct
  payload, even one with only scalar fields — passed the type checker but failed
  emission with an internal RC balance error (`E0900`, `slot … is consumed after
  being consumed`), because the success arm homed the unwrapped payload to the
  desugar's inner branch frame while its consumer lived in the function's frame.
  The desugar now pre-declares the destination in the enclosing frame — the same
  shape `&&`, `||` and `if` values already use — so each path consumes the payload
  exactly once; no verifier special case, and the error path's drop law is
  unchanged. Internal RC diagnostics also point at the offending function's
  declaration now instead of line 1, column 1.

- A numeric literal whose digit run is only separators (`0x_`, `0b_`, `1e_`) was
  silently accepted as a number: the radix/exponent scanners counted `_` as progress,
  so `let x = 0x_;` compiled (as a zero-valued garbage literal) and `1e_` became a
  NaN float. They are now the errors the code always intended — "expected hexadecimal
  digits after '0x'", "expected binary digits after '0b'", "expected exponent digits
  in float literal" — while real separators (`0x_8`, `1e_10`) keep lexing.
- Character literals now validate escape sequences exactly like string literals:
  `'\q'` and `'\xZZ'` are compile errors ("unknown escape sequence", "invalid hex
  escape sequence in character literal") instead of silently evaluating to the bare
  character after the backslash. The lexer collects the same diagnostics it already
  produced for strings; recovery still yields the raw character.
- Unqualified `None` keeps resolving when a struct field or enum payload type mentions
  `Option[..]`/`Result[..]`. Registering the built-in enums' variants in the
  unqualified-variant index used to disable the built-in fallback for the whole
  module, so `let o: Option[i32] = None;` failed with "undefined variable 'None'" in
  any module declaring such a field. Only a user enum with its own `None` variant now
  shadows the bare name.
- Weak cycles are collected cleanly. A struct that held a `weak[T]` to itself (or in a
  mutual cycle) retired its block twice at drop time — once from the nested
  `rho_weak_drop` during disposal, again from `rho_drop` re-reading the by-then
  recycled header — leaving `__rho_live_objects()` at -1 and the same block on a free
  list twice. `rho_drop` now snapshots `weak_rc` before disposal and lets the nested
  drop own the retirement.
- A heap object's strong count now tracks the source program's last use. Field reads
  (`s.x`) and field assignments (`s.f = v`) ran through compiler-owned copies of the
  container that lived until scope end, so `weak_upgrade` still found an object after
  the program's last strong reference was reassigned away; a mutual weak cycle even
  upgraded to a recycled block. rc-insert now drops such dead container temps right
  after their last use, which also lowers peak memory under field-mutation loops.
- The VS Code extension client tears its language server down safely. `stop()` now
  claims the child process first, so a dispose racing `deactivate` (or a server restart
  racing teardown) can no longer send a second `shutdown`/`exit` into a replacement
  server spawned in between, and the diagnostic collection is not touched after the
  extension is disposed. When a `PATH`-resolved `rho-lsp` cannot be spawned, the output
  channel points at installing `@play-rho/lsp` or setting `rho.lsp.path` instead of only
  logging a bare ENOENT.

### Known limitations

See [README, Status](README.md#status). In short: guards, range patterns and float
literals never satisfy exhaustiveness.
