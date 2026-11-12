# Phase W.0.4 — the 0.4.0 register: the closing window (0.4.0; the usability line, the register's own tail, and the evidence line)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Registered 2026-11-10 (session 142, docs-first, user directive:
one pass, no dangling threads — the syntax closes in THIS
window, the line ships production-usable as a first-line wasm
language, the native roads usable for real tools). The register's
founding rows — **W.register** (the ordered breaking list) and
**W.ffi-native** — stay in
[`phase-w-production.md`](phase-w-production.md); items 1–3 of
that list have landed or are in flight (tuples as W.0.2.3b;
associated types as `type-system.md` §30, landed whole session
140; `#[repr(C)]` as §31, slicing now). This file registers the
execution line AROUND them: the decision group that binds the
window, seven waves that fill it, and the no-partial-landing law
that closes it.

**The mission line** (README + spec §10's own amendment, row
W.0.4.0f): rho 0.4.0 is **production-usable** — a first-line
**wasm** language (plugins, edge compute, serverless, browser
components) whose **native** binaries serve CLI and systems
tools. The two acceptance tables at this file's bottom are the
release gate's last two legs; a wave is not done until its rows
hold.

## The W.0.4.0 decision group (docs-only; lands FIRST — every wave below waits on it)

- [x] **W.0.4.0a (0.4.0) — THE LANDING RULE, AMENDED**: the plan's
      §0.4 landing rule (additive surface: both compilers) and
      the register's breaking-window framing once read as if boot
      could stay behind at 0.4.0. THE LAW: 0.4.0 lands on BOTH
      compilers whole — boot IS the user's `rho` through this
      release and the differential floor stays total; no
      self-only language surface, no half-synced item. The
      native-only rows (Wave E) are target surface, never
      language surface — boot never grows a second backend
      (spec §7's standing law) and the wasm road stays their
      oracle. Acceptance: spec §10's 0.4.0 paragraph rewritten in
      the same commit; every Wave A–D row's witnesses name the
      parity legs (10/11/13) and both compilers. LANDED: the
      §10 closing-window block rode the registration (4f90623);
      the row-side witness clause landed with this commit —
      every A–D acceptance now names both compilers and the legs.
- [x] **W.0.4.0b (0.4.0) — THE Map[K, V] REORDER**: spec §30's
      own examples write key-first (`Map[K, (V, u32)]`,
      `MapIter[K, V] for Map[K, V]`) while std declares
      `Map[V, K: Eq, Hash]` — the law and the library have
      contradicted each other since §30 landed. THE MOVE: std's
      Map becomes key-first under A1's grammar (the declaration
      `[K: Eq, Hash, V]`-shaped, which the 0.1.0 bounds grammar
      could never write — the value-first order was the
      workaround, phase-s §1.2's own record), the whole tree
      migrates in ONE commit, the old shape refuses by name, and
      there is NO compat alias and NO deprecation window — 0.4.0
      IS the window. Acceptance: a tree-wide grep finds the
      value-first shape only in the status log; corpus + suites
      green on both compilers; the canary re-pins once, in the
      migration commit. LANDED (docs): the decision is lawed at
      `syntax.md` §4.1's bounds grammar — the never-return comma
      named as the cause, the key-first move and its no-alias
      law as the register's act; C1 executes the migration under
      A1's grammar and owns this acceptance's greps.
- [x] **W.0.4.0c (0.4.0) — THE main PROTOCOL**: today `fn main()
      -> u8` compiles and exits 7, and `-> Result[.., string]`
      compiles while `?`-propagation exits 4 with no error line —
      the entry's return semantics were never lawed (spec names
      main's existence, module-system §5; the emitter's "main
      returns a non-i32" guard is a backstop, not a type law).
      THE LAW: main returns `()` (exit 0), or `i32` (the exit
      code), or `Result[(), E]` with `E: Error` (B1's trait) — an
      Err prints `error: ` + the Debug text to stderr and exits
      1; every other return type refuses at CHECK, both
      compilers, one text. Acceptance: three lang fixtures + two
      diag pins (the u8 hole itself, RED pre-fix); B3 carries the
      implementation. LANDED (docs): the protocol is lawed at
      `module-system.md` §5 (the three legal shapes, the Err
      print + exit 1, the check-time refusal, both compilers one
      text); the u8 hole's own probe re-confirmed on the boot
      interpreter (`-> u8` exits 7, riding the i32 lane); B3
      lands the fixtures and the checkers' refusals.
- [x] **W.0.4.0d (0.4.0) — THE SYMBOL-SPACE REGISTER**
      (`spec/syntax.md` §9, landed with this registration): one
      table, four states — `owned` (the grammar has it),
      `registered` (a wave row below lands it), `reserved-0.5`
      (named now, additive when it comes), `never` (W.0.4.0e's
      list). THE LAW it closes: every token sequence the language
      could ever want has a row, so no later window re-litigates
      syntax to add one — a change that grows the grammar without
      touching the table is a defect, and the docs-consistency
      leg (W.0.4.0f's gate row) refuses it. This is the window's
      own anti-relapse anchor: the syntax closes once, here.
      LANDED with the registration (4f90623): syntax.md §9 with
      §§9.1–9.4 whole; the box is repaid here (the completing
      commit left it open).
- [x] **W.0.4.0e (0.4.0) — THE NON-GOALS, LAWED**: the never-list
      rides §9.3 verbatim (operator overloading beyond the
      Eq/Ord/Hash/Show/Debug family; Index/Deref traits; new
      operators; macros; interpolation literals; raw strings;
      named call arguments; UFCS; destructuring assignment;
      inline modules; finer visibility; `_` type holes;
      `impl Trait` positions; spread; `const fn`; `asm!`; the
      async keywords; `try` blocks; char and lifetimes; octal and
      byte-string literals; `#[derive]`; formatted panic). Each
      entry is a door the language never opens — the list exists
      so no future window opens one by accident. Registering the
      list is the act; §9.3 is the text. LANDED with the
      registration (4f90623): §9.3 verbatim; the box is repaid
      here (the completing commit left it open).
- [x] **W.0.4.0f (0.4.0) — THE MISSION LINE + THE DOCS-CONSISTENCY
      LEG**: README's first section and spec §10 carry the
      production-usable sentence and this file's two acceptance
      tables; README's stale "Status: 0.2.2" dies here (it
      predates the 0.3.0 tag — the drift this registration found
      is the class the new leg refuses). The gate grows one
      docs leg: README/RELEASE/development.md agree with the
      newest tag, the map's links resolve, and every `registered`
      row of §9 either landed or moved whole — F5 wires it into
      `tools/gate.sh` and it holds the release cut green (the
      docs it checks are fixed by G5's rows; the stale-status
      class it refuses is this registration's own first find).
      LANDED (docs): the mission line and the acceptance-table
      pointer sit in README's first section, the stale
      "Status: 0.2.2" died (now 0.3.0 released + this window
      executing, matching RELEASE.md's newest tag), and the
      std-package list caught up (regex, native); spec §10's
      mission sentence rode the registration (4f90623). The
      gate leg itself wires in with F5, per the row's own text.

## Wave A — the front-end window (one boot+self window, ONE canary re-pin, one parity sweep; every row docs-first, then both compilers)

- [x] **A1 (0.4.0) — `where` + PER-PARAMETER BOUNDS + SUPERTRAITS**:
      the bounds grammar forces bounded parameters last — a comma
      after a bound never returns to parameter position
      (`syntax.md` §4.1), so a fn cannot carry two bounded gparams
      side by side, which is why std's Map cannot express its own
      Eq and why the value-first order existed at all. THE LAW:
      `fn f[T][U](..) where T: Eq, Hash, ..`, per-parameter bound
      lists in the bracket form, and supertraits (`trait Ord:
      Eq` — §15's Ord-requires-Eq edge generalized to a declared
      law). Front-end shape: the bounds land in the EXISTING
      GParam seats and the supertrait set in the trait's own
      declaration — zero IR, zero backends. Acceptance: an
      `impl Eq for Map[K, V]`-shaped fixture compiles (C1's
      unblock); conformance `lang/where`; diag pins for the
      never-grammar's refusals; typarity. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE (docs A1a; code A1b/A1c): the never-return
      comma retired by the trait-table split (bounds run while
      names resolve to traits; from the first non-trait name the
      names are parameters, source order kept); the where clause
      sugars into the bracket's own seats (its own AST seat for
      fmt/dump, folded after the split, idempotent); supertraits
      with the three seats (the same-module transitive impl gate,
      the bound closure at §8's check — `T: Ord` licenses `==`
      through the declared `trait Ord: Eq`, the prelude's own
      first instance — and nullary-only supers), the §15 pinned
      edge retired into the general law. The duplicated local
      bound-licensing loops (Eq/Show/Hash) collapsed into the one
      closure-aware ck_tvar_has_bound. Witnesses: lang/where +
      lang/supertrait + four diag pins; tokparity 277/277,
      astparity 282/282, typarity 202/202 (each +2); suite
      562/562; selftest 2321/0; fmt fixpoint; wasmtime green;
      both canaries byte-stable (trait decls emit nothing); the
      front/ckcache/stmt batteries green.
- [x] **A2 (0.4.0) — `if let` / `while let` / `let .. else`**: the
      refutable-consumption trio, all three in one cut (a later
      `let else` would be a second bite at the same seam).
      Front-end desugar to match / loop+match; no IR, no new
      pattern classes (refutable patterns are legal in these
      heads and nowhere else in statement position). Acceptance:
      `lang/iflet` (hit/miss/nested, the else-divergence law of
      `let .. else` riding §17's definite-exit), diag pins;
      fmt/dump fixtures both printers byte-identical. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: if-let desugars to `match e { PAT => a,
      _ => b }` at parse (absent else = empty block; else-if
      chains nest); while-let to `loop { match e { PAT => a,
      _ => break } }` (continue reaches the synthesized loop);
      let-else SPLICES — the statements after it (and the block's
      tail) become the matched arm, the else block the refuted
      arm, the bindings living exactly where the continuation
      does; a trailing ';' after the else block is consumed (fmt
      omits it); the miss arm carries the §17 divergence refusal
      (one text both roads). THE FLIGHT'S OWN FIND, healed in the
      landing: self's node_diverges had no Match arm — a fn body
      ending in an all-paths-return match refused on self while
      boot accepted it (a pre-existing gap the desugar exposed;
      boot's conservative catch-all rule mirrored). Witnesses:
      lang/iflet + three diag pins (== refusal, non-diverging
      else, else-if after let-else); tokparity 278/278,
      astparity 283/283 (the desugared ASTs byte-identical — the
      splice matches spans and all), typarity 203/203; suite
      566/566; selftest 2321/0; fmt fixpoint (fmt answers with
      the match/loop forms, both roads identical); wasmtime
      green; both canaries byte-stable.
- [x] **A3 (0.4.0) — FOR-HEAD PATTERNS**: `for` takes exactly one
      ident today (§5's own grammar line), so `for (k, v) in
      m.entries()` never parses and Map iteration stays a
      while-loop idiom. THE LAW: the for head takes any
      irrefutable pattern (tuple and struct forms); the desugar
      binds through the existing loop-var seat. Acceptance: F3's
      entries fixture rides it; `lang/forpat`; the snapshot law's
      pin unchanged. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: the head takes binders, `_`, tuples, and
      struct patterns in the colon form (the bare-brace shorthand
      is the variant pattern — refused at parse, one text both
      roads); the desugar binds a span-derived synthetic
      (`__for<off>_pat`) and expands the pattern into per-binder
      field-read lets (tuples through the positional projections,
      struct fields through their names) — plain lets and field
      reads only, zero new pattern machinery, the plain-ident
      head's own pins unchanged. Witnesses: lang/forpat + the
      variant diag pin; tokparity 279/279, astparity 284/284,
      typarity 204/204; suite 568/568; selftest 2321/0; fmt
      fixpoint; wasmtime green on all three roads.
- [x] **A4 (0.4.0) — STRUCT-LITERAL INIT SHORTHAND**: the pattern
      side binds by name (`Pt { w, h }`) while the literal side
      demands `Pt { x: x }` — one form of elision, two answers.
      THE LAW: `Pt { x, y }` initializes from same-named locals;
      fmt prints the shorthand exactly when the spellings match
      (W.0.2.4b's preservation law inverts for free). Acceptance:
      lang + fmt fixtures; the §29 field-privacy lanes refuse
      shorthand names identically. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: the shorthand desugars at parse to a bare path
      of the field's own name on the value seat (mixed explicit/
      shorthand legal per field); fmt prints the shorthand exactly
      when the value is a bare same-named path — the authored
      shorthand and the explicit same-named form are ONE shape
      after the desugar, so W.0.2.4b's preservation law inverts
      for free and the fixpoint holds; the §29 privacy lanes read
      the field NAME either way (the shorthand refuses
      identically — pinned by tests/diag/field_privacy_short).
      THE FLIGHT'S OWN FIND, healed in the landing: the first
      collapse printed its own separator beside the loop's — the
      double comma broke fmt on seven standing files (the
      fmt-clean selftest leg caught it before any fixture ran).
      Witnesses: lang/init_short + the privacy diag pin; tokparity
      281/281, astparity 286/286, typarity 206/206; suite 572/572;
      selftest 2321/0; fmt fixpoint; wasmtime green; both canaries
      byte-stable.
- [x] **A5 (0.4.0) — THE CLOSED RANGE `a..=b`**: ranges exist only
      in `for` heads and slice bounds today, half-open, and the
      pattern range does not exist. THE LAW: `a..=b` is the
      closed form, EXPRESSION and PATTERN in one cut, so the
      pattern class never invents a second spelling later;
      `a..b` stays half-open forever (§20's literal laws ride
      both bounds unchanged). `..=` is a new token — A1-legal.
      Acceptance: for-range and match-arm fixtures; diag for the
      negated-unsigned edge; the bare-literal usize default's
      pins extended. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: the `..=` token (both lexers, both name maps);
      the for-head closed guard (<=); the slice bound desugaring
      at parse to hi+1 (the +1 literal rides §20's usize suffix —
      the index currency; the wrap law rides); the match-arm
      literal-range pattern desugaring to a fresh span-derived
      binder plus the guard lo <= v && v <= hi (an explicit arm
      guard ANDs with the range's). THE WIDEN LAW RIDES: no
      literal adoption at the pattern's comparisons — a u32
      scrutinee with bare i32-default literals refuses with the
      standing text (pinned by tests/diag/range_unsigned). THE
      FLIGHT'S FINDS, healed in the landing: the fresh binder's
      name first derived from the PAT_LIT span — stamped one
      token apart on the two roads (astparity caught it; the name
      now derives from the '..=' token, identical by
      construction), and self's synthesized +1 first rode the
      string seat — the dump said `int 1` where boot said
      `int 1 usize` (the suffix lives in self's name seat).
      Witnesses: lang/range_closed (all three forms) + the
      unsigned diag pin; tokparity 282/282, astparity 287/287,
      typarity 207/207; suite 574/574; selftest 2321/0; fmt
      fixpoint; wasmtime green; both canaries byte-stable.
- [x] **A6 (0.4.0) — `type Alias = T;`**: the one missing naming
      form (a `use .. as` renames bindings, never types).
      Non-generic in this window; the generic alias is §9.2's
      own reservation (the bracket window is named now so 0.5
      never reshapes the head). Acceptance: modsys fixture; fmt;
      the alias resolves in every type position (fields, params,
      bounds, targs). Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: the alias registers as a type name and
      DISSOLVES at check — annotations expand in place at every
      seat (boot: check_annotation + check_annotation_pub; self:
      stamp_ty + the two let sites, the expanded type re-pinned so
      the types dump agrees), trait-name seats chase to the leaf
      (self's satisfies + the A1 supers walks), the right side
      validates at its own declaration with the cycle law (one
      text both roads), and the alias emits nothing. Witnesses:
      lang/alias (struct, slice, and chained aliases through
      params, lets, and returns) + the cycle diag pin; tokparity
      280/280, astparity 285/285, typarity 205/205; suite 570/570;
      selftest 2321/0; fmt prints the authored form; wasmtime
      green; both canaries byte-stable.
- [x] **A7 (0.4.0) — SHORT CLOSURES `|x| e`**: added now or never
      — a later arrival splits the ecosystem between `fn(x)`
      and `|x|`, the double-style tail this register exists to
      cut. Lexically clean (paired `|` in expression head
      position parses as nothing today). THE LAW: one expression
      body, parameters inferred from the consumer, `|| e` for
      zero arguments; the desugar is the closure expression
      verbatim (§6.4's capture laws ride unchanged). Acceptance:
      lang + fmt + LSP hover fixtures; the F1 batteries' closure
      rows extended. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE: `|x, y| e` / `|| e` — the desugar is the
      closure expression with bare params; the checker adopts the
      consumer's fn type (params AND return, installed in place —
      a zero-arg short carries its own marker, a long `fn() { e }`
      being the unit-returning shape that never adopts); without
      a matching want the form refuses by name on both roads.
      THE FLIGHT'S OWN FIND, healed in the landing: self first
      adopted the params but not the RETURN — the emitter's
      fn-table row read the NULL ret and built a unit row while
      the call expected the value (a wasm stack underflow on the
      first probe; the ret now installs through the node handle
      like boot's). Witnesses: lang/closure_short (1-, 2-, and
      0-arg shorts plus a mut-param short with a block body —
      green on the interpreter, the self road, and wasmtime) +
      the no-want diag pin; tokparity 283/283, astparity 288/288,
      typarity 208/208; suite 578/578; selftest 2321/0; fmt
      prints the short form back, fixpoint holding; both canaries
      byte-stable.
- [x] **A8 (0.4.0) — `Debug` + `{:?}`**: the second printing
      trait: `trait Debug { fn debug(self) -> string }`, the `?`
      directive routes through it, Option/Result debug slotwise
      by default (the operator-trait default family), `derive
      Debug for T;` legal (Eq/Hash/Debug the whole derive set,
      §25 amended), and Show keeps `{}` with Option/Result
      unprintable there (§16 unchanged — Debug is the debugging
      lane, Show the presentation lane). Generated-cost law:
      debug walkers ride the on-demand emission family (R4's
      table) — a type that never debugs never grows one.
      Acceptance: print fixtures; typarity; the kernel-exact
      audit row (the walker table's new ids counted). Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE (§16.1 lawed docs-first, then both compilers
      in one window): the prelude itself owns Option/Result's
      slotwise impls (`impl[T: Debug] Debug for Option[T]`,
      Result's under the WHERE-ON-IMPL seat A8 had to open — two
      bounded parameters cannot share one bracket), so the fmt
      consult serves them with ZERO new walker machinery; builtins
      render natively as the Show lane; `derive Debug` MINTS the
      method body at the derive (a format-composition AST —
      "Name { f: .. }" / variant forms — checked and emitted like
      user code, so both compilers answer byte-identically by
      construction); the hand impls follow Show's any-module law
      (Option/Result's own refuse — prelude-owned); the `?`
      directive stands ALONE (`{:?}`; companions refuse, one
      text). THE FLIGHT'S FINDS, each healed in the landing: (1)
      the prelude's impls were INVISIBLE — impl visibility
      counted only the use closure, never the universal-import
      prelude (a latent class: no prelude impl had existed); (2)
      TVAR-ARG INSTANTIATIONS — a generic context consulting a
      generic impl minted a bound-less clone outside any impl
      (W's debug asking Result[T, E]'s); the impl's own bounds
      now graft onto tvar-arg clones BOTH compilers, and the
      dead clones never emit (boot's reserve pass reserved them —
      empty placeholder bodies died at validation); (3) the SELF
      compiler's install_prelude IGNORED ImplDecl entirely (no
      fold, no method graft) and its home-module law bound ALL
      trait impls to the target's home — Show's any-module law
      (§16) was a latent cross-compiler divergence until A8's
      fixtures pinned it. ONE REGISTERED DEBT beside the landing:
      the self road's WANT PROPAGATION into a struct-literal
      field's second enum channel (`W { ok: Result.Ok(1) }` under
      `W[i32, string]` — boot infers, self answers `<err>`; proven
      A8-independent by a Debug-free probe) — a checker-parity
      row for the window's parity sweep, its own flight.
      [ROOTED AND LANDED 2026-11-12: the debt's shape was the
      first witness of a WIDER hole — self's install_prelude
      registered only top-level fns, so NO prelude impl method
      was callable by name on the self road (`o.debug()`/
      `r.debug()` refused "no method" while boot answered; A8's
      direct-call witness had pinned a DERIVED enum's own module
      impl, never a prelude one). The ImplDecl arm now registers
      every method into ck.pre.fns, owner from the parse —
      syms_of's real-module arm, mirrored. The W shape itself
      rides free: the want always propagated; the method lane
      just never found the impl. Pinned: debug_test grew the
      prelude-impl direct rows (Option/Result both channels +
      the W want row), 25 lines byte-identical on both roads;
      typarity 217/217.]
      [REGISTERED DEFECT 2026-11-12, LANDED SAME DAY: the
      associated lane's single-pick seat now substitutes a
      PLAIN owner's SelfT ret with the impl's target —
      `ByteBuf.default()` (impl Default for ByteBuf, no type
      parameters) refused on the self road ("'Self' has no
      methods") while boot answered and the GENERIC impls
      answered on both (the want/instantiate lanes substitute
      their own; same-module bodies resolved at home — only the
      cross-module PLAIN impl's ret came back raw). Pinned by
      tests/modsys/plainsel (the std-free cross-module shape,
      green both roads) and ByteBuf.default() itself;
      typarity 218/218 (the fixture joins the sweep).]
      Witnesses: lang/print rows green on both roads and
      wasmtime (Option/Result/derive/hand/tuple/array/nesting +
      the direct `.debug()` call — the MINTED method is callable
      like any impl method); twelve diag pins green BOTH roads
      (never-list payload, no-impl, the ?-companion, the derive
      slot gate, the prelude-owned refusal, the generic-target
      refusal, the impl-where name law, the tvar bound, the
      undebuggable-field consult located at the derive, the
      weak/fn never-list, the `format`-field hygiene refusal);
      tokparity 284/284, astparity 289/289, typarity 209/209
      byte-identical; suite 591/591; selftest 2321/0; the
      determinism canary BYTE-STABLE (the prelude's impls emit
      nothing unconsulted); loop_audit clean; INC_VTAG re-keyed.
      THE FMT FIXPOINT, corrected: A8's own files sit at the
      printer's fixpoint (the impl-where rendering joined the
      printer; five files repaid), but the TREE-WIDE tier-B leg
      is RED with 68 files — a PRE-EXISTING drift measured at
      HEAD itself (A2's while-let desugars at parse with no
      round-trip marker, so fmt prints the loop/match form; A4's
      shorthand canonicalization was repaid for seven files
      only). The A-wave's landings did not run the full gate; the
      repayment is its own commit directly after this one.
      THE LANDING'S OWN REVIEW (same window, before the commit;
      eleven finds, each healed here): (1) the zero-field byte
      DIVERGENCE — boot rendered `Name {  }` (two spaces), self
      `Name { }`; one braced composer per compiler now and the
      empty shape is `Name { }` (§16.1). (2) self's mint built
      brace-variant patterns in BOOT's AST shape (PatBinds in
      pats) where the self parser rows fnames — the unchecked
      body hid it; the mint mints the parser's own shape.
      (3) POSITIONAL-BINDER HYGIENE — the first flight's `v0`
      binders are spellable, and syntax §7's refine law makes a
      binder naming a unit variant of the payload's enum THAT
      VARIANT: a legal program whose payload enum declared `v0`
      REFUSED on boot (self compiled it); the binders are `$d0…`
      (unspellable, the $test wrapper's law). (4) the named
      HYGIENE refusal — a brace payload field spelled `format`
      shadows the derived arm's own `format` call (braces bind by
      field name); the derive refuses by name, one text both
      compilers. (5) boot's mint stamped SPAN_NONE (every
      refusal inside a derived body was unlocated, `rho: error:`)
      and snprintf'd names into char[256] (silent truncation past
      ~250 chars); every minted node carries the derive's span
      and names compose by arena_sprintf. (6) the DERIVE NODE'S
      SPAN was one decl late in BOTH parsers (stamped at the
      token after the `;` — every derive diagnostic since 0.2.3
      pointed at the next decl, and `derive Eq, Hash for T;`
      seated two impls at ONE offset, ambiguous to the
      check-cache's owner keys); each derived impl now sits at
      its own trait-name token. (7) boot's check_pattern_form
      refused `V()` against a variant DECLARED `V()` (spec §7's
      `patterns?` allows it; construction accepted it; self
      accepted the match) — constructible ⟺ matchable restored.
      (8) a REFUSED derive still minted its body on boot (2-3
      lines of mint-internal noise under the refusal); the
      mint's precondition is now the derive's whole law (pure) —
      refused derives mint nothing. (9) self's check pass never
      CHECKED the minted body (the derive branch returned before
      fn_check; refusals surfaced at lowering under a `lower`
      prefix) — the body checks at check time now, one text.
      (10) the derive was a PERMANENT CHECK-CACHE MISS (proven:
      warm 0/1, `ck replay: method 'debug' absent for the
      receiver stamp`; every module with a derive Debug re-checked
      cold and rewrote its record each build) — the mint rides
      the members stream, the replay re-mints through the same
      pure builder, the body's rows pair by the synthetic-node
      law (zero-offset seats); warm 1/1 with the type dump and
      the ginst registry equal (the ckcache battery row pins
      it). (11) the FILE-SIZE LAW — A8 pushed four files over
      the 2,000-line cap (check.c 2019, check_expr.c 2002,
      check/lib.rho 2071, check/syms.rho 2050, none guarded for
      sources — only docs/spec are); the Debug lane carved to
      boot/src/check_debug.c, self's mint to check/build.rho on
      the mk_* synthetic-node family, the name-resolution ladder
      to check/resolve.rho, and the copied twins folded (one
      printing mint, one consult, one find_method_in, one
      seat_member beside the default-member materialization's
      own). THE SIZE LAW, GUARDED (the review's follow-on, same
      window): the gate's leg 14 now enforces the 2,000-line
      source cap (boot/libs/std/tools/tests, the generated
      prelude seat and the two deliberate stress fixtures named
      out) — A8's review found four files past the cap with NO
      guard watching (the leg watched docs/spec alone); the last
      two pre-existing oversizes carved with it: fmt/lib.rho's
      exact-17 float core to fmt/numtext.rho (re-exported through
      the facade; the two-level re-export chain refused — the
      battery's calls route through fmt directly now) and
      pexpr.rho's pattern parser to parse/ppat.rho (the literal
      builder local, breaking the would-be cycle with
      parse_primary). ONE PRE-EXISTING find REGISTERED (not A8's): the
      self compiler fails `unknown type 'FnSym'` checking ANY
      program that imports the check facade — proven latent at
      HEAD on a HEAD-built compiler (the mirror lane never
      re-checks compiler-internal imports — boot compiles the
      self compiler offline — and the batteries run under boot,
      so no standing leg sees the lane); its own flight. Also
      registered: self accepts `E.V { f: pat }` rename
      sub-patterns (spec §7 gives brace variants binders only;
      boot refuses) — a checker-parity row for the window's
      parity sweep.

## Wave B — the error model

- [x] **B1 (0.4.0) — `From` + `Error` + THE `?` RING**: `trait
      From[T] { fn from(v: T) -> Self }` and `trait Error:
      Debug` (A1's supertrait seat); `?` matches the channel
      exactly, else converts through ONE visible From impl, and
      never converts twice. Acceptance: `lang/qmark` extended;
      diag (no-From refusal naming both types); §12 amended
      docs-first with the ring's law. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE (§12 lawed docs-first, then both compilers):
      the prelude owns the two traits (a From impl lives in its
      TARGET's home module — conversion is semantics; Error is
      the empty supertrait, its impl demanding Debug in the same
      module — a DERIVED Debug satisfies it, pinned). The consult
      matches the trait's OWN argument exactly (a different-E
      impl for the same F does not match; concrete args only in
      0.4.0 — a generic From impl's tvar arg never matches, the
      instantiation seat a later window's), and single-step by
      construction: a chain E→X→F refuses (never a search), the
      diag fixture pins it. The failure arm CALLS the member
      (boot: the sem carries q_from and the emit pushes the
      inner payload's own lanes into the call; self: the
      lowering re-consults pure — the mint precedent's law — and
      from_lanes rows the crossing types, strings parking their
      pair per the ? success path's own law). The member is
      callable directly too (§4's ordinary-method law, pinned).
      The prelude grew: both embeddings
      regenerated; the determinism canary stayed BYTE-STABLE
      (the new traits emit nothing unconsulted).
      Witnesses: qmark_from_test green on the interpreter, the
      self road (wasmtime), and wasm-validate (struct→struct and
      string→struct crossings, the direct call, derive Debug +
      impl Error together); the no-From diag one text both
      compilers; suite 593/593; INC_VTAG re-keyed.
- [x] **B2 (0.4.0) — THE Option/Result METHOD GROUP** (the
      prelude line: `boot/prelude/prelude.rho` edited, both
      embeddings regenerated by `tools/embed_prelude.py` in the
      same commit — the generated files are never hand-touched):
      is_some/is_none/is_ok/is_err/map/map_or/map_err/and_then/
      or_else/unwrap_or_else/expect/take/replace. Acceptance:
      suite rows; prelude regen green; LSP hover inherits.
      LANDED WHOLE: is_some/is_none/is_ok/is_err, map/map_or/
      map_err, and_then/or_else, unwrap_or_else, expect — the
      owner's generics ride the receiver, the new variables ride
      method-level brackets (Option.map[U]). take/replace are
      VALUE-SEMANTICS REFUSED (an Option is a value enum, no
      mutable place under the caller — the let-rebind is the
      idiom; the prelude's own comment laws it). THE LANDING'S
      OWN FIND: the two prelude embeddings had DIVERGED from
      their one source — the proc anchors (native_fork/getpid/
      pipe/wait/exit/read/write, the module-parallelism arc's
      seats) lived in BOTH generated files but not in
      boot/prelude/prelude.rho, so the first regen erased them
      and the self compiler stopped building; the anchors
      returned to the source and the tool's one-truth law holds
      again. Both canaries re-pinned in the same commit (the
      prelude grew). Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
- [x] **B3 (0.4.0) — THE main PROTOCOL, LANDED**: W.0.4.0c's
      implementation — the three legal shapes check and run, the
      Err line prints, the exit codes agree across the
      interpreter, wasmtime, and every native road. Acceptance:
      the W.0.4.0c fixtures green on all roads. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE. The unit type gained its ONE notation — `()`
      in type position (the grammar's never-parse law amended in
      syntax §3/§5 and type-system §17: the empty TUPLE literal
      `()` is unit's own value, the 0-tuple never types as a
      tuple, unbindable, passable to a unit-payload constructor
      alone; both parsers, and payload_lanes answers ZERO lanes
      for unit so the ctor's zeroed tail pads the row). THE LAW:
      a check-time walk at the graph's end (impls registered, the
      E:Error consult needs them) refuses every shape but `()`,
      `i32`, and `Result[(), E]`-with-E:Error — one text both
      compilers; the u8 hole that rode the i32 lane closed (the
      W.0.4.0c probe's own witness row). THE RUNTIME: boot's
      _start grows the protocol arm (call main, park the row, tag
      test; Err builds `error: ` + the Debug member's text in a
      builder, one fd-2 write, exit 1; Ok exits 0 through the
      ctor's zeroed tail); self MINTS a `$main_entry` wrapper
      (match main — Ok 0; Err eprintf("error: {}\n", $e.debug())
      then 1) lowered like user code with the whole impl table up
      (the mint precedent's law — the wrapper never checks at
      check time), and EVERY road's entry routes through it:
      irgen's _start, the native par lane's own entry scan (the
      driver's non-par twin kept in step), the mac entry stub. THE
      LANDING'S FINDS, healed here: (1) the native fmt hole takes
      scalars and strings only — an aggregate `{:?}` on the native
      road lacks the Debug consult (A8's wasm lane has it); the
      wrapper prints through the `.debug()` METHOD instead (road-
      agnostic) and the native-`{:?}`-aggregate gap is REGISTERED
      as the window's parity sweep's own row; (2) the native road
      lowers through the PAR lane (par_serial/par_main), not the
      driver's own walk — the driver's twin is the fallback; both
      carry the wrapper now (the wasm arm, the serial lane, the
      flatten-cache lane rides the same lowered pool). Witnesses:
      three lang fixtures (unit/i32/Result mains — exit 0/3/1,
      the Err's stdout + the stderr text identical on the
      interpreter, wasmtime, and the native mac road: `error: `
      + the Debug text, exit 1) and two diag pins green BOTH
      compilers; suite 598/598; the parity legs byte-identical.

## Wave C — the breaking cleanup (one migration commit, no compat layer)

- [x] **C1 (0.4.0) — THE Map REORDER + THE WHOLE-TREE MIGRATION**:
      W.0.4.0b's move itself, under A1's grammar, with `Map`'s
      Eq/Hash/Show/Debug/Clone impls landing in the same commit
      (the never-comparable-slot refusal text that today
      suggests an impl the grammar cannot write becomes a
      suggestion that compiles). Acceptance: the tree-wide grep;
      std suite whole; corpus green both compilers; canary
      re-pinned once, here. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE (2026-11-11): the declaration is
      `struct Map[K: Eq, Hash, V]` and the whole tree carries one
      spelling — compiler, std, tests, fixtures (the parity zoo's
      own decls_types rides the new form), the value-first shape
      lives only in the status log and the phase-s landed
      records' own dated annotations. THE IMPL FAMILY, landed
      with it: Eq by CONTENT (every live entry looked up across,
      count first), Hash COMMUTATIVE over per-entry words (XOR —
      the Eq/Hash contract: equal tables hash equal whatever
      history built them; the review's own find, RED-proven: a
      slot-order chain hashed the same 40 entries apart when one
      table grew to capacity and the other reserved, and the
      Map-as-key seat — a Map keying another Map, equal keys
      landing one seat — rides the fix), Show/Debug in slot
      order `{k: v, ..}`, Clone entrywise. Witnesses: std suite
      42/42 + the tree's suites 599/599 (map_traits_test pins
      eq/hash/show/debug/clone + the history row, the capacity
      row, the as-key row); the migrated native pins run their
      goldens (55/57/65/66/67); parity legs green (tok 289/289,
      ast 294/294, typ 213/213); selftest 2321; the self canary
      BYTE-IDENTICAL without a re-pin (seed.rho holds no Map —
      the migration is emission-neutral for the canary; the
      register's re-pin clause self-discharges).
- [x] **C2 (0.4.0) — THE ITERATOR OLD-FORM ZEROING**: §30 reshaped
      the trait on associated types; every pre-§30 `Iterator[T]`
      spelling, impl, adapter, and for-in lowering path is gone
      or migrated in ONE commit. Acceptance: tree-wide grep finds
      one form; the §28.2 fixtures rewritten in the same commit;
      typarity whole. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      LANDED WHOLE (the migration itself rode §30's own commits;
      this row's sweep found ONE residue — a stale §28.2 fixture
      comment still spelling the prelude's trait `Iterator[T]`
      (the code around it migrated with §30; the comment now
      names the seat form). The tree-wide grep answers: the old
      spelling lives ONLY in the deliberate diag pin
      (iterator_old_arity_test — the named refusal IS the law) and
      the status log; the prelude, std, libs, and every fixture
      carry one form. Witnesses: suite 578/578; typarity 208/208
      byte-identical.

## Wave D — the register's own tail (items 4 closes here; item 3's execution is in flight and lands under its own slices)

- [ ] **D1 (0.4.0) — `dyn Trait` + THE NAMED-ARGUMENT SEAT**:
      `dyn Iterator`, `dyn Iterator[Item = i32]` — named type
      arguments exist ONLY inside the dyn bracket (§9.1's own
      law); object-safety rules lawed docs-first with the T1
      revision (call_indirect leaves the kernel's monopoly —
      §5.5's static-dispatch asset becomes the dyn ABI's own
      constraint table). Acceptance: a heterogeneous-container
      fixture; the T1 white-box row re-pinned with the dyn lane;
      both compilers. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      [THE EMIT CUT'S DESIGN NOTE (registered 2026-11-12, REVISED
      the same day after the F4a lesson — THE LOWER SEAT, not the
      check): the live-tree law (check-cache.md §3) makes a
      check-side tree desugar replay-hostile; F4a's own answer
      was the LOWER's structural probe. The dyn desugar lands at
      the LOWER on both roads, speaking IR/wasm directly: at a
      dyn-annotated let, materialize the PAIR (an ordinary 2-slot
      heap object: field 0 the vtable ref, field 1 the concrete
      object, the init's +1 flowing to field 1) and the VTABLE
      per (trait, target) — a heap block holding one fn value
      (idx, box) per trait method in decl order, capture-free BY
      GRAMMAR (trait methods are top-level decls — the boxes are
      0, the VT needs no walker of its own); the pair's walker
      releases field 0 plainly and walks field 1 by the target's
      own walker (minted per (trait, target)). At a method call
      on a dyn receiver, load pair.0, load the fn value at the
      method's decl-order slot, and call-value it with pair.1
      prepended — the CallFn/fn-value machinery both backends
      already own. The check stays EXACTLY as landed (the dyn
      types, the coercion consults, the method typing); the emit
      refusals RETIRE at the seats the materialization replaces.
      The heterogeneous Vec[dyn Draw] rides the pair as an
      ordinary ref (row width 1) once the container push coercion
      consults at the overload lane. [FLIGHT RECORD 2026-11-12,
      reverted clean per the law — THE CUT FLEW HALF: dyn2i (two
      impls, arguments, three dispatches) ran green through wasm
      AND wasmtime with: the VT block (walker 0 — the boxes are 0
      by grammar; slots hold the fn's TABLE index not its fn
      index), the 2-field pair stamped with per-(trait, target)
      walkers minted in the prescan's id space (the el segment),
      the dispatch's call_indirect WITHOUT a box lane (top-level
      fns take none — wasmtime's type-mismatch catch) and WITH an
      sretain on the obj (the callee-owned +1; the pair's field
      load is a borrow), the fn TABLE region (prescan slots + a
      trailing element segment — **the cmp-steps base formula
      MUST count the region: the first trap was every step id
      shifted under the table**), and the check-side recording of
      (trait, target) rows at the coercion (slice_elem_list's own
      shape) + the overload-lane dyn consults (the method lane's
      own compare AND pick_overload's — v.push rides the METHOD
      lane). TWO DEFECTS HELD THE LANDING BACK, both reproducible
      from the registered fixture shape (the dyn_dispatch
      fixture's source is in the flight record below): (a) a
      DISCARDED dispatch (a statement call) traps "undefined
      table element" inside k.release's walker dispatch; (b)
      without it, the later dispatches read self and an argument
      SWAPPED (a.draw(5) answered 25 — scale as self) — an
      argument-order/self-lane defect in the statement/expression
      emission contexts. The next flight starts from this map.
// the flight's fixture (the shape the two defects reproduce on):
//   trait Draw { fn draw(self, scale: i32) -> i32, }
//   struct Square { s: i32 }   impl Draw for Square { fn draw(self, scale: i32) -> i32 { return self.s * scale; } }
//   struct Circle { r: i32 }   impl Draw for Circle { fn draw(self, scale: i32) -> i32 { return self.r + scale; } }
//   fn main() -> i32 {
//     let a: dyn Draw = Square { s: 7 };
//     a.draw(1);                      // (a): the DISCARDED dispatch — traps
//     printf("square {}\n", a.draw(1));
//     let b: dyn Draw = Circle { r: 3 };
//     printf("{} {} {}\n", a.draw(5), b.draw(5), a.draw(2));   // (b): 25 8 10 — scale as self
//     return 0;
//   }
//      [SECOND FLIGHT 2026-11-12, same day — the defect matrix
//      sharpened to a TRIGGER TRIPLE: green on single-pair any
//      dispatch count (r1 70 r2 70 — consecutive dispatches
//      fine), green on two pairs with dispatches only after both
//      materialize (70 3 70 — printf over three args), and BROKEN
//      exactly on dispatch(a) → materialize(b) → dispatch(a):
//      the later a-dispatches answer with self = THE NEXT VT
//      BLOCK (a.draw(5) printed the scale — [vt_b+16] = the slot
//      const — the a-pair's obj field READ the vt_b pointer).
//      The corruption signature says pair-b's materialization
//      stored its sretain(vt_b) through the A-PAIR's address —
//      the alloc-aliasing hypothesis (pair-a freed early — hunt
//      the premature release between the first dispatch and let
//      b) is the next flight's first probe; the discarded-stmt
//      trap (a) shares the family.]
//      [THIRD FLIGHT LANDED 2026-11-12 (session 152): the emit
//      cut flies WHOLE on boot — the materialize (the per-(trait,
//      target) VT block holds one (fn TABLE idx, box=0) seat per
//      trait method in decl order; the 2-field pair stamps its
//      header's vt word with the per-(trait, target) walker
//      record), the dispatch (pair.0's slot k fn value, the obj
//      k.retain'd for the callee, call_indirect with NO box lane),
//      and the DEATH LAW the first two flights never reached (no
//      release path existed — every pair leaked): a dyn binding
//      owns its pair +1 (the materialize yields +1 like every
//      managed literal — alloc's zero-fresh rc made the missing
//      retain a CERTAIN negative-count wrap, not a mere leak),
//      emit_value_release's TY_DYN arm dispatches the header's
//      record, and the pair walker releases BOTH fields (the VT
//      block and the concrete obj — the obj's own header self-
//      dispatches its struct walker). THE HEAP PROBE IS THE
//      WITNESS: 1000 loop materializations once bumped 209664
//      (144 B/iteration leaked — RED); after the law, the bump
//      sits at the first-iteration floor (65808 — GREEN, pinned
//      by tests/lang/dyn_pair_death_test.rho with 2000 loop
//      materializations + rebinds + a callee-scoped death). THE
//      REBIND — a check-accept/emit-refuse seam the review found
//      — is IMPLEMENTED (a dyn EXPRESSION is always a +0 borrow;
//      the new binding's +1 rides an explicit retain), and the
//      SELF check now carries boot's ty_eq short-circuit (a
//      same-type dyn→dyn rebind is not a coercion — the consult
//      fires only on !same; the typarity find, both roads'
//      dumps byte-identical again). The second flight's two
//      roots are CONFIRMED CLOSED by the fixture's own shape:
//      the discarded statement dispatch (a) and the trigger
//      triple (b) both run green — sretain's no-op off the string
//      pool WAS the whole family (the dispatch's obj +1 and the
//      materialize's VT +1 both ride k.retain now). wasm-
//      validate + wasmtime green over the new binaries; suites
//      632/632; selftest 2332/0; tok 302/302, ast 307/307, typ
//      220/220; the canary byte-identical. STILL OPEN under this
//      row: the heterogeneous Vec[dyn Draw] (the overload-lane
//      consults landed with this cut; the container's element
//      walk refuses at emit by name — dyn_check_cut_test re-
//      pointed there), the deep tuple mention (dynlaws/emit_cut
//      re-pointed), the assignment coercion seat (refuses at
//      check by name), the SELF road's emit cut (its lower
//      refuses every dyn-mentioning let at the seam — the
//      registered arc state), and the REGISTERED SIMPLIFICATION:
//      LANDED the same session — the N per-(trait, target)
//      walkers are now ONE shared fn (the Shared cell's own law:
//      the body is (trait, target)-free, the obj field's release
//      self-dispatches its struct walker; the map retired for a
//      plain has/id pair on Em; suites 632/632, validate +
//      wasmtime green, the canary byte-identical).]


      [THE COERCION SLICE + THE SEAM LANDED 2026-11-12 (session
      151, same day): the check cut's body side is WHOLE — the
      annotation-driven pair coercion at the let sites (a concrete
      initializer with a visible impl coerces; §32.1's named
      refusal otherwise), the trait-declared method typing on dyn
      receivers (the bracket's pins substitute the seat names in
      the member signature), and the DECLARATION seats (params,
      returns, fields) keeping the emit cut's named refusal.
      THE LOCAL-ROW SEAM — session 150's registered divergence —
      IS SEATED: low_let's oracle re-typing bound the COERCED
      let's concrete form (d typed Square at the lower, d.draw()
      resolved STATICALLY and RAN where boot refused); the law —
      an annotated let's bind row answers the CHECKED annotation
      — now refuses at the let when the annotation mentions dyn
      (deep: Vec[dyn Draw] rides the same cut). The emit cut's
      refusals land whole on both roads: every dyn-typed
      expression (boot, deep) and every dyn-mentioning let (self,
      at the seam's own seat) refuse by name — nothing dyn
      reaches codegen. The container push coercion (Vec[dyn
      Draw].push(square)) rides the EMIT CUT slice with the
      heterogeneous fixture and the T1 re-pin. Pinned: the three
      new diag rows (coerce_no_impl, decl_seat, emit_cut) fire
      identically on both roads; the parse slice's check-cut
      fixture re-pointed at the emit cut; suites whole (diag
      307/307), selftest 2332/2332, typarity 218/218,
      battery_front 56/56, the canary byte-identical.]
      [THE FRONT HALF LANDED 2026-11-12 (session 151): the dyn
      annotation's OWN laws now run BEFORE the check-cut refusal
      in both walkers on both compilers — the operator-trait
      table (row 5), the trait resolution, the bracket law
      (seatless-with-bracket, unknown pin, unpinned seat — §32.1),
      and the object-safety walk (rows 1-3; the no-self row and
      the Self-in-signature row fire — a direct ret scan once hid
      inside the params loop and never ran; row 3's method
      gparams are grammar-unreachable, the arm stays as law).
      boot: ck_dyn_laws_pub before both annotation refusals;
      self: dyn_laws in audit's ty_validate_pin arm — first
      refusal wins, twin text. A WELL-FORMED dyn keeps the
      check-cut refusal (the coercion, the method typing, the
      emit cut ride the next slices). Pinned by seven diag
      fixtures (tests/diag/dynlaws — 304/304 diag whole);
      selftest 2332/2332; typarity 218/218; battery_front 56/56;
      the self canary byte-identical. REGISTERED DEFECT (found
      by the flight, PRE-EXISTING since the parse slice): any
      BRACKETED dyn annotation traps the SELF road whole
      ("rho: error: wasm trap: stack underflow"). ROOT-CAUSED
      AND HEALED THE SAME FLIGHT — THE BASE-PARK LAW: the
      aggregate mem-walk (emit_str.c's emit_agg_ref_walk_mem)
      consumed its riding base address at the FIRST managed
      element's `base+off` add, so a row with a SECOND managed
      element — a (string, enum) tuple, the first of its shape —
      added against an empty stack: INVALID WASM (three i32.add
      validate refusals in Vec[(string, Ty)].push), the push
      trap, and the selfcli's pinned-dyn parse trap behind it
      (the self compiler's own binary carried the bad emission;
      the SELF compiler's emission of the same source was always
      valid — boot was the broken road). The walk now parks the
      base in a scratch and re-reads per element (the enum
      walk's own law, mirrored), the unmanaged-array early exit
      drops the riding base it now owes, and ALL SEVEN dyn-law
      rows fire identically on both roads — the fixtures' boot-
      side notes retired. Pinned live by
      tests/lang/agg_multi_managed_test.rho (Vec[(string, Ty)]
      pushes, both element kinds, green both roads; lang
      172/172); wasm-validate clean on the once-invalid module.]
      [CHECK CUT ATTEMPTED whole and reverted clean (session
      150, cut 6): boot's full check law flew (the object-safety
      validator, the annotation-driven pair coercion at the let
      sites, the trait-declared method typing with the bracket's
      seat substitution, and the named emit refusals — a dyn value
      or call "rides the D1 emit cut") and self's twins flew with
      it, but the roads DISAGREED at one seam: on self the coerced
      let's LOCAL answers its CONCRETE type at the lower (the
      receiver of `d.draw()` types as the struct, so the lower
      resolves the impl statically and RUNS where boot refuses —
      proven with an instrumented gate that printed the receiver
      type). The self local-row law behind that seam is the check
      cut's own next slice; the whole cut reverted byte-clean to
      the parse-slice state (suite 614/614, selftest 2328/0
      re-verified).]
      [DOCS LANDED 2026-11-11 (session 150, cut 4): type-system.md
      §32 carries the whole law — the pair/vtable representation,
      the coercion law (annotation-driven), the object-safety
      table (six rules, operator traits never dyn-able), the
      never-list additions (no ==/hash/print, no downcast/
      type_name/is — none registered), §32.4's named-argument
      seat (dyn brackets ONLY), and §32.5's T1 revision (the
      white-box row re-pins at emit). The compiler slices — boot
      parse/check/emit then self, the heterogeneous fixture, the
      parity legs — follow under this row.]
- [ ] **D2 (0.4.0) — `#[repr(C)]` + THE NATIVE C LANE**: §31's
      execution is in flight under its own slices (the attribute
      grammar, the field law, the FFI lanes) and lands with its
      own witnesses; what this row ADDS is the lane W.ffi-native
      owns — dlopen/dlsym/dlclose seats, `extern "C"`, the
      varargs tail — with that row's acceptance unchanged: a
      fixture calls libsystem's strlen AND a C-compiled helper
      dylib on the mac and linux rows; every unmappable C type
      refuses BY NAME. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.

## Wave E — the native close (boot untouched by design; the wasm road is the oracle)

- [ ] **E1 (0.4.0) — THE native91 REMAINDER**: time.now /
      rand.seed_from_os / wasi fd_stat·fd_size·poll_read /
      fs metadata·rename·remove·seek·tell / read_dir on BOTH
      linux roads — every cell the reach map refuses today,
      following the argv/environ/read_dir pattern the 0.3.x cuts
      already proved (native105/106/113/114 and their gate
      legs). Acceptance: each seat's E2E fixture + leg; the
      reach map cell flips in the same commit.
      [BLOCKED ON THE MAC ROAD, registered 2026-11-11 (session
      150): the time.now seat flew whole through the anchor +
      k.clock_get pattern (every rt lane, the allow-lists, the
      wants twins — then reverted clean), and its mac E2E met a
      kernel-behavior wall: raw `svc 0x2000074` (gettimeofday,
      SDK-confirmed, lldb-verified at the instruction) inside a
      native child answers rc=0 with a FIRST lane that advances
      at exactly 1e6/s (a µs-rate counter ≈359 days deep, NOT
      wall secs) while the second lane carries true wall usecs;
      the same raw svc in a plain C process (heap or mmap'd
      cell) answers true wall (secs, usecs). libc's syscall()
      shim agrees with the plain-process reads, not the child's.
      Stack/static C cells SEGV where heap cells answer — the
      pattern is address-region-shaped but the mechanism is
      unidentified (no dtrace on this SIP host; -no_pie is
      refused on arm64 so the non-PIE hypothesis is untestable).
      Every E1 mac seat rides struct-writing syscalls into the
      same child memory, so the row waits on this root — the
      linux roads' seats (asm-generic numbers, real there) can
      land once the pending linux box seats their E2E.]
- [ ] **E2 (0.4.0) — NATIVE THREADS + THE SYNCHRONIZATION
      SURFACE**: thread_spawn/join on the native roads (the
      wasm-threads profile keeps its own lane), and
      `Mutex[T]`/`RwLock[T]`/`Channel[T]` as std types with ONE
      api shape on every road; the allocator lock's native seat
      completes (the rt files' "single-threaded child" comments
      retire with it). Acceptance: concurrent fixtures per road;
      the `// concurrent:` protocol extended to the native
      lanes; the §27 profile table amended.
- [x] **E3 (0.4.0) — THE native91 PIN RECAST**: the pin's own
      header still says "the later 0.3.x cuts will flip" —
      drifted the day the first seat landed. The fixture becomes
      the reach map's GREEN table and the leg moves from
      refusal-witness to capability-witness. Acceptance: the
      rewritten pin green on all four roads. LANDED 2026-11-12:
      native91.rho is the green table (process.args/environ
      called and consumed — host-dependent shapes stay
      native113/114's own pins — rand/time on their pure paths,
      utf8 + json from the GREEN classes, one deterministic
      line) and native91r.rho holds the E1 remainder's
      named-refusal witness (wasi fd_stat, fs.exists,
      rand.seed_from_os, time.now — the mac-road block's own
      note in its header). Verified: interpreter + wasmtime +
      native arm64 + native amd64 all green, the deterministic
      parts byte-identical across the four; the amd64 run
      CAUGHT json's integral fast path miscompiling on that
      road (the registered slice-store defect — std re-rode the
      integer format before the green table could pass).

## Wave F — the user surface (std + toolchain; most rows zero boot C)

- [x] **F1 (0.4.0) — `std.text`**: split/split_once/rsplit/lines/
      trim/trim_start/trim_end/replace/starts_with/ends_with/
      contains/find/join/parse_i8..parse_f64. THE SPAN LAW:
      splitters return (start, len) spans over the source — a
      splitter never allocates a substring per piece; join sizes
      once; parse never allocates. Acceptance: std suite + a
      zero-copy assertion row on the heap-bump probe. LANDED
      WHOLE: spans are plain tuples (`.0/.1`, destructurable);
      the empty-separator law is the defined panic (split,
      split_once, replace's empty pattern); the boolean family's
      empty needle matches everywhere; lines clamps the trailing
      newline's empty piece; replace is the one allocating
      splitter and builds linearly through ByteBuf, join sizes
      once via with_capacity; the parse family scans bytes with
      the overflow law (a parse that cannot land answers None —
      the i64 magnitude cap admits the negative min) and the
      f64 exponent is bounded (±10000, the scaling loop can
      never spin on a hostile input); the lenient float law
      accepts ".5" and "5.". The heap-bump row pins the span
      law live: a 300-piece split bumps by the one Vec's growth
      (89280 total), pieces sliced on demand. THE SPAN SEATS
      (session 153): split_at(s, at, to, sep) / parse_i64_at(s,
      at, to) run the same walks over a caller-held span with
      ABSOLUTE offsets — s[a..b] owns a fresh copy, and the
      text-parse bench's 200k-line CSV paid 600k such copies;
      the whole-string twins delegate to the seats; the
      span-bounds law refuses at the seat what the slicing twin
      refuses at the slice (at > to / to past the end — the
      defined panic, both arms pinned); at == to names one
      empty piece.
- [x] **F2 (0.4.0) — `std.io` BUFFERED**: read_line rides a 4K
      buffered reader (the one-syscall-per-byte law dies —
      production-plan M7's own target), BufferedReader/Writer
      types, read_to_string/write_all. Acceptance: the M7 metric
      row; io_crossrt green both runtimes. LANDED WHOLE: the
      free read_line's window state rides the module-private
      string static (the leftover after the served newline);
      BufferedReader/Writer are explicit per-fd state
      (constructor surface, §29); write_file rides write_all.
      M7 measured under wasmtime, 1MB piped stdin, 50K lines:
      0.058s buffered vs 0.222s byte-at-a-time — 245 io_reads
      against 1,000,000. THE FLIGHT'S THREE FINDS, all healed in
      the landing: the facade name-collision law (a pub method
      beside a same-named pub free fn once killed the whole
      std.io facade — the row's own commit), the run host's fd
      laws (the bad-fd panic class and the per-open descriptor
      class — the vfs commit), and boot's static-string read,
      which read the global pair UNRETAINED where every managed
      read is a +1 — a static sliced in a loop released the
      static's own string under the global (a pool literal
      survived by the pool guard; a stored heap string dangled),
      plus the free read_line's chunk scan now seeds its absolute
      positions with the leftover's length (base 0 once split a
      boundary-spanning line's head off its own position — the
      1-in-250 corruption of the 50K probe).
- [x] **F3 (0.4.0) — COLLECTIONS COMPLETION**: Vec.new/
      with_capacity/retain/contains/sort_by; `HashSet[T: Eq,
      Hash]`; Map.entries/keys/values/clear/get_or; Map and Vec
      Eq/Hash/Show/Debug/Clone whole (A1's grammar is the
      unblock, C1's impls the start). Acceptance: std suite;
      for-over-container fixtures riding A3.
      LANDED WHOLE (2026-11-11): Vec.new()/with_capacity(cap,
      fill) — the fill rides the argument (a free seat cannot
      demand Default of the owner's bare T, §21's law);
      retain compacts in place (pop's retention law — capacity
      never surrendered, dead cells sit behind n); sort_by rides
      the slice comparator family's `less` convention WHOLE
      (stable ping-pong merge, O(n log n)) with the slice-copy
      write-back (a range slice is a +1 COPY — sorting the view
      alone sorted nothing, the test's own find); contains is
      free-generic over slices by the get_weak law (a method
      seat cannot demand Eq of the owner's bare T — the where
      clause refuses); the Vec trait family completed — Hash
      chains in ORDER (Vec Eq is order-sensitive; the Map
      family's mirror), Debug renders [a, b] through {:?},
      Clone copies ENTRYWISE BY ASSIGNMENT (the container law
      Map's own C1 impl set — refs shared, the [T: Clone]
      deep-copy bound is the user aggregate's law, never the
      container's); Map.entries rides tuples over the live
      slots, values in the same order, clear (Vec.clear's law —
      history forgotten), get_or NEVER inserts (the prelude
      Option.get_or's law); HashSet[T: Eq, Hash] is one Map
      from T to () with the FULL family — Eq by content, Hash
      commutative over per-member words (the Eq/Hash contract,
      pinned by the history + capacity rows), Show/Debug `{a,
      b}` in slot order, Clone memberwise. THE ROW'S OWN FINDS —
      three latent BOOT checker defects the HashSet work
      surfaced, all healed in the landing, all parity-restoring
      (the self road already carried each law): (1) the tuple
      ANNOTATION walk — normalize_targ_arg and
      check_annotation_pub never entered TY_TUPLE, so a gparam
      inside (A, B) stayed a raw nullary App and the confirm
      refused render-identically (the self's ty_gparamize had
      the walk); (2) the clone arm for t.<idx> (ND_TUP_IX) was
      missing — 'internal: clone of node kind 41' at the first
      positional projection inside a cloned generic body; (3)
      the template-passthrough bounds consult — a zero-arg
      generic ctor (Map.default()) inside a generic impl body
      verified its OPEN row against the CALLER's name table
      ('K does not satisfy Eq' — HashSet's Default seat refused
      Map[K, ()]; the self's §25 twin never verifies there; the
      order-derivation mask: the failure surfaced only when the
      impl-bodies graft ran before the body walk, which more
      module content shifted). (4) SELF: the associated-fn
      matcher bound NOTHING from the arguments —
      Vec.with_capacity(4, 0) refused render-identically on the
      self road ('no associated fn matches') where boot bound T
      from fill; the owner's variables now bind from the args at
      the receiver-less seat (§21's law), the ret substituted
      through the same bound-only table. (5) SELF: a
      trait-method dispatch's `-> Self` ret never substituted —
      a generic Clone's ret stayed the symbolic SelfT and the
      consumer read 'Self' vs the concrete (s2.sort_by after
      s.clone() answered ''Self' has no methods'; C1's own Map
      clone rode the same hole, never exercised on the self
      road); the ret seat now binds Self to the receiver's type
      (boot's SYM_NONE twin). RED-proven each: the seams
      fixture (lang/tuple_tvar_seams_test) fails with the
      defect texts on the unfixed tree. THE UNSETTLED SEAM
      REGISTERED (F3a below, never ridden by F3's rows): a
      closure that REBINDS a captured mut binding — boot
      accepts and is internally inconsistent about the write's
      visibility, self refuses at lowering. Witnesses: suites
      601/601 (collections_f3_test carries positive + edge rows
      for every member — capacity 0, empty retain, stability,
      odd-count sort, the Eq/Hash history/capacity rows, clone
      independence); selftest 2321/0; parity legs green with
      the new fixtures counted (tok 291/291, ast 296/296, typ
      213/213); the boot canary byte-identical; the F3 test
      green through the SELF compiler too.
- [x] **F3a (0.4.0) — THE CLOSURE-REBIND SEAT** (registered
      2026-11-11 at F3's find, LANDED WHOLE the same day): the
      law is REFUSE at check, both roads one text — an assignment
      to a captured binding writes the closure's copy and its
      visibility is a lie; the captured handle IS the shared
      view, stores THROUGH it stay visible. Lawed at syntax.md
      §6.4 (the rebind law). BOOT: the assignment law walks the
      marker-2 boundary between the store and the binding's home
      frame. SELF: a dedicated closure_floor on the checking
      state (the OUTERMOST closure boundary — the general scope
      floor is match arms' own seat, deep_nesting re-learned it)
      reset at the instantiation re-check's clean scope (the
      clone re-checks as a PLAIN fn — v.set inside each's body
      once refused 'self'). Witnesses: diag/closure_rebind_test
      (the refusal, both roads one text) +
      lang/closure_handle_mut_test (the through-handle store,
      byte-identical both roads); suites 606/606; selftest
      2321/0; parity green (tok 294/294, ast 299/299, typ
      214/214); both canaries byte-identical; battery_front
      56/56.
- [x] **F4 (0.4.0) — FOR OVER CONTAINERS + THE ARRAY'S DYNAMIC
      INDEX**: `for x in v` lowers to the index loop over
      `items()` (no iterator machinery — R6's own law), and
      `a[k]` on a computed index borrows a frame view with the
      bounds check (`.as_slice()` stays the escape hatch for
      ESCAPING views, never the toll for indexing). Acceptance:
      lang rows; the for-lowering emit-parity pin; the §23
      refusal text retired with a diag row. SPLIT AT ITS OWN
      SEAM (2026-11-11), both slices LANDED the same session:
      F4a and F4b below.
- [x] **F4a (0.4.0) — FOR OVER CONTAINERS**: LANDED WHOLE
      (2026-11-11): the for operand whose items() answers a
      slice rewrites to that call before the slice desugar (the
      probe rides boot's diag-hold; the self's twin probes
      STRUCTURALLY — method_candidates with a slice ret, never a
      typed call: bail is first-error-wins there and a failed
      method probe would poison the build). Vec rides the seat
      directly; a container whose items() answers a Vec
      (HashSet) composes through its own `for x in c.items()` —
      one explicit hop, never a hidden chain. A3's for-head
      patterns bind through the loop var's own value; the
      snapshot is the slice desugar's own (the loop may mutate
      the source binding — the snapshot's block and len never
      see it). Witnesses: lang/for_over_container_test green
      BOTH compilers, byte-identical output (sum/strs/pattern/
      set-compose/snapshot rows); suites 602/602; the refusal
      text unchanged (for_not_slice_test still pins the no-seat
      operand).
- [x] **F4b (0.4.0) — THE ARRAY'S DYNAMIC INDEX**: LANDED
      WHOLE (2026-11-11, later the same session): §23 law 7
      amended docs-first — the computed index BORROWS A FRAME
      VIEW, and the frame view IS THE SELECT CHAIN: `a[k]`
      desugars at CHECK to `if k == 0 { a[0] } else if k == 1 {
      a[1] } … else { panic("index out of bounds") }` — every
      arm a LITERAL index (the comptime lane read, kept whole),
      the final arm the runtime bounds check (the slice OOB
      family's own text and exit 101). NO emitter moved: every
      piece of the chain already compiles on all four surfaces
      (boot wasm, self wasm, the native par lane, the driver's
      twin) — the desugar rides the existing machinery whole,
      the memory-block representation deliberately NOT taken
      (an array is a value; its frame slots are its home; the
      chain is bounded by the arity cap, ≤ 128 lanes). THE
      PURITY LAWS (§23 law 7's own text): the receiver a
      side-effect-free lvalue, the index a side-effect-free
      expression (paths, literals, pure arithmetic) — every arm
      re-reads both; a call at either seat refuses by name (bind
      it first), two diag pins. The index seats usize exactly
      (the slice lane's law, want-adaptation + open-binding
      freeze). Witnesses: lang/array_dyn_index_test green BOTH
      compilers byte-identical (sum/field-chain/tuple-element/
      last-lane/OOB rows, exit 101); the old comptime-refusal
      pin RETIRED with the row (array_dyn_index_test rewritten
      to the index-call refusal, array_dyn_recv_test the
      receiver's); suites 603/603; selftest 2321/0; parity legs
      green with the fixtures counted (tok 293/293, ast 298/298,
      typ 214/214); both canaries byte-identical. THE AUDIT'S
      OWN FIND (same session, pinned by
      lang/array_dyn_cap_test): the select chain at the array
      law's own cap exposed TWO unguarded fixed stacks in the
      interpreter — the LOADER's OpenBlock table (stack[128] on
      the C stack; the 128-arm chain ≈ 130 open blocks smashed
      the canary at EXACTLY arity 128, 127 passed) and the FRAME
      label table (labels[64] written past with no guard since
      the frame was born — silent corruption at 65+ nested
      blocks). Both caps now guarded as clean refusals (256 and
      160), the pin rides the suite.
- [x] **F5 (0.4.0) — THE CLI CONTRACT**: LANDED WHOLE
      (2026-11-11): `--help`/`--version` answer on EVERY face
      (rho with -h/-V aliases, the rho-pkg alias BEFORE its argv
      rewrite, the pkg seat, and the rho-self wrapper — the
      version const is the register's own line, 0.4.0-dev until
      the tag); `rho run x.rho -- args` pins the interpreted
      program's argv through a driver→host channel (argv[0] the
      program's own path, the external runtimes' convention; the
      DEFAULT stays the deterministic empty shim — the user pins
      these, so the never-pin law holds), witnessed live:
      native114's row answers n=3 last=beta under `-- alpha
      beta`; `rho fmt -w/--check` are the in-place and CI seats
      (the fixpoint verified before either, the refusal names
      the fix command); `-O` is G1's pinned wasm-opt stage —
      version AND flags fixed (wasm-opt version 125, -O3
      --enable-multivalue --enable-nontrapping-float-to-int — the
      last added with the float text core's integral fast path,
      whose i64.trunc_sat_f64_s is outside the baseline; the
      addition is emission-neutral, byte-compared on a float-free
      program), a mismatched or missing tool refuses
      BY NAME, and THE PASS STUDY (2026-11-11) named the one
      transformation that can hurt: binaryen's
      `inlining-optimizing` (step 38 of the -O3 pipeline) inlines
      and then rewrites a loop guard into the `if` shape, and on a
      tight f64 division loop that trips a Cranelift register-
      allocation cliff — 13ms unoptimized, 26ms at EVERY -O level
      (all levels run the same pass), with the reshape alone in a
      lean function measuring fast, so the cliff is the register
      allocator's, not the shape's. Across the four G1 benches
      `-O3` is still a 12–20% win, so the pin stands; the row
      records the crossing instead of chasing it (a flag list
      without `inlining-optimizing` measured no better overall), and the measured lever on the canary is 17,475 →
      5,324 bytes (−69%, wasm-validate clean); `rho build
      --target` is the ONE dispatch — the three native names
      parse at the flag and DELEGATE to the self compiler's lane
      (the request under the mkdir lock, the artifact moved to
      -o), proven live: a native-mac-arm64 build through the
      verb produced the 49KB Mach-O artifact at the named path.
      Acceptance: CLI golden rows — tools/cli_golden.sh, gate
      leg 2j, 13 rows byte-compared (the faces, fmt's seats, the
      pinned-argv row, the refusal texts); development.md's verb
      table rewritten in the same commit (the contract's law
      said out loud at the top); selftest's target-flag pin
      re-pinned to the five-name refusal.
- [x] **F6 (0.4.0) — THE LSP SEATS**: LANDED WHOLE (2026-11-11):
      references/rename ride the LEXER'S IDENT TABLE — every
      IDENT token spelling the name (exact; comments and strings
      never false-hit), documentSymbol the document's own
      top-level seats with LSP kinds. THE SCOPE LAW (said out
      loud in ecosystem.md §2): the 0.4.0 seat is
      SAME-DOCUMENT; rename demands a same-document declaration
      and a name whose declaration lives outside (an import, a
      prelude seat) REFUSES BY NAME with the cross-package law —
      the e2e row pins printf's refusal text. The keyword
      completion refreshed over Wave A's grammar (where, for,
      in, Self; A7's | is punctuation, never a keyword).
      Acceptance: lsp_e2e rows — the session now drives
      documentSymbol (names + kinds), references (the decl +
      call rows), rename (the whole edit set) and the two
      refusal shapes; wired as GATE LEG 2k (a hung server
      degrades to no-LSP, never wrong answers — the standing
      law).

## Wave G — the evidence line (the four standing promises become shippable assets; docs-first, no compiler change)

- [x] **G1 (0.4.0) — THE BENCH LINE, WITH ITS BARS**: LANDED
      (2026-11-11, the measured truth — the suite, the method,
      and the honest sentence; the tinygo column and the release
      re-run ride G6's toolchain host): the four benches
      (bench/rho + bench/rust + bench/js, the same task each —
      the NR-sqrt note: rho has no f64 intrinsic, its n-body
      carries Newton-Raphson where rust/JS call native sqrt),
      tools/bench_line.sh (median of 3, the table, the size pins,
      the RC column over the interpreter's RHO_RC_COUNT probe —
      the json round-trip rides ~110M kernel retain/release
      calls, the elision headroom measured). THE BARS, THIS
      TREE (re-measured 2026-11-11 after the two perf landings
      below, same convention on both wasm columns — rho's pinned
      `-O` stage and rustc -O plus the same binaryen flags):
      rho/rust 1.2x–6.8x, rho vs V8 JS 0.7x–7.5x — the bars are
      MISSED on three of four rows (target: ≤1.5x rust), so the
      DOWNGRADE CLAUSE still engages; the n-body row MEETS it
      (1.2x, ahead of V8 — it was 41.5x when the line was first
      measured); the table the clause is judged on is now an
      honest one (the script prints every column's checksum —
      the twin that scanned bytes instead of parsing, and node's
      off-by-one line count, both showed up as mismatches and are
      fixed); hello 14,860 B raw / 3,244 B gz HELD (15 KB / 8 KB;
      2,974 B / 1,467 B under `-O`); the kernel floor 2,955 B
      under the pinned -O HELD (14,882 raw). NOT a gate
      leg (the row's own law); the release cut re-runs the
      table. THE SEATS LANDED BESIDE IT: the interpreter's Exe
      moved to the heap (the label-seat fix grew it past the
      C-stack's edge), a use-after-free at wasm_run's exit tail
      found and healed in the move. a hello-wasm
      size pin; a bench suite (n-body, json, a hash walk, a
      text-parse walk) with rust-wasm, tinygo, AND hand-written
      V8 JS columns on one page; RC's cost measured
      (retain/release counts per bench, the elision classes'
      effect); the kernel floor measured (the smallest wasm a
      pure-arithmetic program yields). THE BARS (the release
      cut checks each; a miss is not a tuning note — it trips
      the clause below): same-task time ≤ 1.5x rust-wasm;
      compute benches ≥ 1.5x over V8 JS; hello ≤ 15 KB raw /
      8 KB gzipped; the kernel floor ≤ 3 KB. THE DOWNGRADE
      CLAUSE: a bar missed at the release cut demotes the
      mission line's "first-line wasm language" claim for that
      release — the README carries the measured table and the
      honest sentence, and the claim returns only when the bar
      holds (the uncontested ground — the deterministic
      toolchain, the sandbox lanes, the method — never depended
      on it). NOT a gate leg (numbers drift by host) — a
      RELEASE table that makes the claims checkable. THE
      REGISTERED CHEAP LEVER beside the bars: a pinned-version
      wasm-opt (binaryen) `-O` stage — version and flags fixed,
      the output is as deterministic as the pipeline it joins
      (plan §0.1's A4 class); the flag rides F5's CLI contract.
      THE JSON ROW'S SECOND CUT (2026-11-12): `ByteBuf.push`
      called `ensure(1)` on every byte — an out-of-line call for
      one comparison, 33 ns a byte, and the encoder writes ~900 KB
      through it (30 ms of the 78 ms bench, half the encode phase).
      The room test is inline now (the doubling moved to
      `grow_for`): 900k pushes 33.2 → 21.7 ms, the bench 78.1 →
      62.0 ms. The escape walk then stopped testing every byte: it
      scans for the next byte that needs work and moves the span in
      ONE `push_span` call (a new ByteBuf seat — `push_str(s[a..b])`
      would allocate the slice per run): the bench 62.0 → 60.5 ms.
      THE RC FINDING BESIDE IT (2026-11-12, and it closes the
      "elision headroom" line): the interpreter's RHO_RC_COUNT
      numbers (json 15.4M, hash walk 9.2M retains) are NOT the
      compiled road's cost — a compiled call that reads a heap
      string and drops it costs 2.4 ns TOTAL (1M calls measured,
      7.6 ms against 5.1 ms for the same loop without the call), so
      the 15M figure would be ~37 ms if it were real, and the whole
      bench is 60 ms. The compiled emission already elides the
      pairs the interpreter probe counts. The remaining json cost is
      ALLOCATION-structural (a Map and a format string per record,
      20k of each), not retain/release — the next cut is a smaller
      record representation, not an RC elision.
      THE SECOND PERF CUTS (landed 2026-11-11, same day): the
      `f64_sqrt` builtin (wasm opcode 0x9F, both compilers, safe
      to call — the n-body row's 24 Newton-Raphson iterations are
      one instruction now, its checksum matches the twins at
      147,502,321.568196, and the row went 9.0x → 1.2x rust); the
      self backend's structured frames (a back edge is a real
      wasm `loop`, a straight loop body skips the inner tower:
      self/boot 3.9x → 2.0x on the sum fixture, 9.6x → 2.4x on
      the nested-loop one); and Vec's growth copy (one site, the
      length and base hoisted: 2M i64 pushes 85 → 44ms). THE
      SLICE-INDEX BORROW (landed 2026-11-11, both compilers):
      every `xs[i]` used to copy its receiver — an sretain on the
      pair, an srelease after the load — because park_pair treats
      the receiver as a value expression. A slice/string's (ptr,
      len) is a VALUE in the binding's slots: no expression inside
      an index can reassign the binding (assignment is a
      statement) and a callee only ever receives its own copy, so
      a plain local receiver is now BORROWED (the slots read in
      place, both calls gone) and everything else keeps the copy.
      boot's borrow_pair (emit_str.c, the read and both store
      paths) and the self twin (lowhelp.low_path_borrow +
      lowixe's read/store receivers). MEASURED: the n-body bench
      673→175ms (3.8x), textparse 126→104ms, a_sum 11.8→8.1ms,
      the n-body inner loop fixture 312→26ms; an RC pair costs
      ~1.2ns and that loop ran ~272 of them per outer step.
      [THE VREG SLOT REUSE LANDED 2026-11-12 (session 152, the
      survey's fifth item): the self backend gave EVERY vreg its
      own wasm local — the census (a rho probe over lower_fn_all,
      the ir facade exporting the use-walks) measured 72-78% of a
      module's vregs as BLOCK-LOCAL temporaries. THE LAW: a vreg
      whose single def and every use sit inside one block shares
      a per-lane pool local with every same-lane sibling whose
      within-block interval it cannot overlap — SSA forbids a
      same-block use before its def, so every execution
      redefines the slot before it reads. TWO GUARDS, both
      RED-proven by the differential floor before they were
      named: (1) ROWS NEVER POOL — a multi-lane span
      (EnumAs/Buf2/Fn2) is read IMPLICITLY at every operand site
      (the use-walk matches the BASE register only: CallFn's box
      lane, set_args' row feed, load_row), so a pooled slot
      clobbered a live lane (closures.rho); (2) a block carrying
      an UNMODELED op never pools — op_uses' `_` arm answers
      false for the v128 Simd family, Drop, and MemGrow, making
      their reads invisible (v128_test read deterministic
      garbage); the op_modeled walk and op_uses' match must grow
      together. MEASURED (020_control): total locals 698→642,
      max/fn 124→74 — the win lands exactly in the big frames
      (the 34KB-frame class). Cross-block vregs and block params
      keep their own local (a param's value is written at its
      predecessors' edges). Witnesses: diffself 60/60, the
      irgen/wasm/wasm_v2 batteries, suites 632/632, typarity
      220/220, the self canary rebuilt deterministically and
      re-pinned (deliberate emission change), fmt fixpoint,
      wasm-validate clean, INC_VTAG re-keyed (192 files).]
      [REGISTERED DEFECT 2026-11-12, ROOT-CAUSED AND FIXED THE
      SAME DAY — THE BYTE-REG REX LAW: a byte store's (88 /r)
      reg field addresses spl/bpl/sil/dil only UNDER a REX;
      bare, the field names the legacy HIGH bytes (ah/ch/dh/bh).
      emit_amd64_store_n omitted a bare 0x40, so a u8 value
      assigned to rsi/rdi/rsp/rbp stored its dh instead — the
      value computed and then discarded at the store itself
      (json's integral fast path pushed the base pointer's byte
      1 as every digit; caught by E3's green-table run on
      amd64, the first std code to seat the shape). The gdb
      disassembly showed `mov %dh,0x0(%rdi)` with the value
      orphaned in %sil; the fix forces the REX for byte sources
      above bl in store_n's four forms and the three latent
      mn twins (strb8_idx, ldrb_r8, movb_mr_r8 — the 16-bit
      half form aliases nothing, it keeps the omission). json's
      direct-digit fast path (zero per-number allocation) is
      RESTORED and byte-proven on wasm + both native roads;
      the smoke f64/f64fix goldens, the native float sweep,
      native91's green table, battery_native 36/36 all green;
      the self canary byte-identical.]
      THE INTEGRAL FAST PATH (landed 2026-11-11, the bars'
      first measured lever): the float text core's exact-17
      expansion is only needed when the value's decimal tail is
      inexact — an integral f64 of at most 17 digits IS its own
      expansion, so the kernel renders it as integer digits +
      ".0" and skips the bignum walk whole (kernel_flt.c + the
      self mirror; byte-identical text, proven by a 19-row
      printer battery, a 62-line A/B corpus, and the
      interpreter/wasmtime/self roads). MEASURED: json
      372→202ms (-46%), its encode segment 248→77ms (-69%), one
      f64 format 5.2µs→~50ns; the other three benches unmoved
      (none formats a per-item float). The `-O` stage's pinned
      flag list grew --enable-nontrapping-float-to-int (the fast
      path casts through i64.trunc_sat_f64_s, outside the
      baseline: without it the stage's validator refused every
      float-printing artifact) — proven emission-neutral on a
      float-free program (byte-identical -O output, so the size
      pins hold). White-box rows re-pointed where the bypass
      made the old probes vacuous: 123456789.0 → 123456789.5
      (the exact lane still walks) and 40000.0 → S stays 0 on a
      fresh instance (the bypass's own signature). REGISTERED
      TAIL (SEATED 2026-11-12): the native roads' float text
      carried no such path — now it does (rt_amd64_flt's sprint
      + the arm64 twin in rt_arm64_num): an integer-only guard
      (expfield >= 1023; q = 52 - p; q >= 0 shifts down and
      tests (t << q) == m', q < 0 requires expfield <= 1078 so
      the left shift cannot wrap; both arms bound t < 2^56 —
      the wasm guard's 1e17 cut, binary) renders the digits
      straight out, the bignum walk never runs. MEASURED: 500k
      integral prints 0.26 -> 0.14s (1.9x end-to-end, arm64
      docker), the fractional class unmoved (0.26 = 0.26);
      proven byte-identical on all three roads by a ~240-value
      class sweep (integral x 2^k both signs, odd/2^k refusals,
      the WRAP class 2^63 and up — the naive shift's own trap,
      caught by the smoke's line-8 golden), and the smoke's f64
      golden grew to 24 rows (the multi-digit fast row, the 2^53
      ceiling, the largest fast value (2^53-1)<<3, and 2^56 —
      the bound's first refusal); the n-body row's 24-iteration
      Newton-Raphson sqrt stays (f64 has no intrinsic — that
      intrinsic is its own row).
- [x] **G2 (0.4.0) — THE DETERMINISM CLAIM, PUBLISHED**: the
      reproducible-builds test protocol run over the
      three-platform artifacts; the statement and the
      build-twice procedure (SHA256SUMS' own method) in README —
      the promise the whole gate architecture already keeps,
      said out loud. LANDED: README carries the statement, the
      SHA256SUMS verification command, and the build-twice
      procedure; witnessed live at the landing — the wasm
      artifact built twice at the current tree, byte-identical
      (5,147,702 bytes), and the standing dist/ sums verify
      clean. The three-platform re-run rides the release cut
      (G6 re-mints the artifacts and their sums).
- [x] **G3 (0.4.0) — THE PANIC CATALOG + CONFORMANCE MAP,
      PUBLISHED**: spec §3's catalog and §11's map as the
      user-facing complete-behavior-boundary page — zero UB's
      own receipt. LANDED: docs/panics.md — the complete
      table (the std.text separator law joined it with F1),
      the boundary statements, and the rule→suite anchors; the
      page and the conformance map move in the same commit or
      neither moves.
- [x] **G4 (0.4.0) — THE TWO-COMPILER METHOD NOTE**: the
      differential floor, the three parity legs, the ring, the
      gate — one engineering note (`docs/method.md`) written
      from the standing material: how a small language buys
      compiler trust without a proof assistant. LANDED:
      docs/method.md — the differential floor, the three
      parity legs, the canaries, the ring, the gate, and the
      discipline clause (the fix lands in the commit that
      triggered it).
- [x] **G5 (0.4.0) — THE ONBOARDING FACE**: LANDED WHOLE
      (2026-11-11): docs/getting-started.md (build, hello, the
      language in one page — every snippet RUNS, verified at the
      landing — native binaries, where-to-go); README carries
      hello + the examples link beside the bench table and the
      mission line; examples/ holds the three seats, each
      verified live: the WASI handler (number_lines over
      stdin — interpreter AND wasmtime), the native CLI tool
      (rhowc — built through the F5 delegation lane to an
      82KB Mach-O, codesigned, answering `3 3 17 <file>` and
      the usage row exit 2; the exec bit is the runner's chmod,
      the smoke's own law, said in the example's header), and
      the browser component (counter.rho over the vite plugin —
      the CLI artifact with `--export step` answers 41+1=42
      under `wasmtime --invoke`; the page stubs the wasi
      imports). Acceptance — every example builds in the
      release cut — re-checked at G6 with the three-platform
      dist.
- [ ] **G6 (0.4.0) — THE RELEASE CUT**: RELEASE.md 0.4.0, dist
      regenerated on all three platforms, the plugins' embedded
      rho.wasm re-minted, and the final gate + ring + superdiff
      whole. The release commit checks the tail-zero list below,
      every cell.

## The no-partial-landing law (this register's own close)

A row lands whole or moves whole to the 0.5 file — a half-landed
row is the dangling thread this register exists to cut. The
release gate's tail-zero checklist: the conformance map holds no
empty row; typarity and the port map are green or every skip
carries its reason; fmt and dump answer for EVERY new construct
(both printers byte-identical); every prelude edit rode
`tools/embed_prelude.py`; each canary re-pin rode its landing
commit; the tree greps to ONE Map shape and ONE Iterator shape;
native91 is the recast green pin; the main protocol's three
shapes are pinned with the u8 hole's diag row; the CLI goldens
hold; README, RELEASE, and development.md agree with the tag;
and §9's `registered` rows are all `owned` or re-pointed at
0.5.

## The wasm-line acceptance table

| dimension | holds when |
| --- | --- |
| runtimes | wasmtime and node run the WASI face out of the box; one browser demo rides the vite plugin (a WASI shim or the `--export` pure-function face) |
| host interop | the two-segment extern and `--export` carry official JS-host examples |
| capability | the threads profile, v128, host FFI, buffered io, and the std.text/json/collections surface are complete for application work |
| size and time | the hello-wasm size is pinned, G1's bars hold, and the bench table is published (G1) |
| toolchain | one `rho` entry: build/run/check/fmt/test/pkg/lsp green; LSP references/rename; `fmt -w` |

## The native-line acceptance table

| dimension | holds when |
| --- | --- |
| platforms | mac-arm64 Mach-O and linux arm64/amd64 static ELF from the release cut, codesign and `nm` clean |
| capability | args/environ, fs (read/write/readdir/metadata/rename/remove/seek/tell), time.now, rand-os, the wasi stat seats, threads, Mutex/RwLock/Channel |
| evidence | native91 GREEN whole (E3); the differential native leg byte-compares stdout + exit on all four roads |
| proof of life | one real CLI tool in `examples/` built and shipped (G5) |

The 0.5 reservations (first-class ranges, generic aliases, `@`
bindings, `repr(packed)`, the §30 seats, ulc's profile, windows)
live in their owning files; §9.2 indexes them. Nothing in this
file re-opens a frozen form — spec §10's compatibility promises
own those, and the breaking window spends itself exactly once,
here.
