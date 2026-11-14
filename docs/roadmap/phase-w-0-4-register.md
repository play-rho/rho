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
- [x] **W.0.4.0g (0.4.0) — THE COMPATIBILITY CLOSE**: 0.4.0 is the
      FINAL planned source-breaking language window. After its tag,
      valid source and its behavior, existing std signatures/failure
      channels, published C/Wasm interfaces, package resolution, and
      CLI defaults grow compatibly; no routine later breaking cleanup
      window exists. New methods, impls, overloads, prelude names, and
      contextual keywords require a resolution audit — "additive" is
      not self-proving. The narrow defect carve-out covers only an
      outcome that was never legal, never an aesthetic redesign.
      REGISTERED (docs-only, 2026-11-13): [`docs/evolution.md`](../evolution.md)
      carries the compatibility surface, docs-first integration path,
      and release-blocker rule; spec §10, README, TODO, and the
      production plan point to it. No implementation behavior changes.
- [ ] **W.0.4.0h (0.4.0, RELEASE-BLOCKING DECISION) — THE VALUE/VIEW
      COMPATIBILITY AUDIT**: struct reference/value semantics, slice
      and string copies/views, `mut`, Eq/Hash and mutable Map keys,
      public error signatures, panic/Drop/main, extern grammar, and
      name resolution each receive an explicit ACCEPT / REJECT /
      RETAIN decision BEFORE G6. The open RFC is
      [`docs/design/value-model.md`](../design/value-model.md); it is
      not law and does not authorize a COW/value-semantics rewrite.
      Acceptance: every compatibility-sensitive row is decided with
      executable examples; any changed valid program is registered in
      this window; any retained behavior has a documented additive
      path for future capabilities; the whole tracked rho corpus is
      audited. Every accepted semantic change grows its implementation,
      conformance, migration, and public-documentation rows in the owning
      wave, all blocking G6; a decision alone never marks the change
      shipped. After the tag, no row may be reopened as an ordinary
      incompatible language update.
      [EVIDENCE ARC CUT 1 LANDED (session 157, 2026-11-13): the
      RFC's acceptance rows 1/2/3/4/5/9 now carry executable
      current-behavior pins — tests/lang/vm_copy_alias (the
      copy/alias matrix: scalars copy; structs, fixed arrays, and
      strings are handles; the enum binding's rebind leaves the
      source; closures capture handles as the shared view and
      scalars as copies), vm_substring (s[a..b] mints an owning
      copy — returned mints survive their source binding; the
      array lane's twin was already slice_fresh_copy), vm_map_key_
      hole (row 4's hole, pinned as CURRENT behavior: a struct key
      mutated after insertion strands the entry UNREACHABLE — the
      mutated shape hashes to another bucket and the original
      shape lands in the right bucket but compares unequal; and
      Map.keys() hands back the STORED key handles, the same hole
      through the key-returning API), vm_alloc_mint/vm_alloc_
      alias (row 9's cost table: ten LIVE slice mints cost 48 B
      each over the Vec baseline; ten live struct "copies" cost
      zero — the handle rides a +1 retain). Rows 6/8 ride the
      existing weak_cycle/shared/threads suites (the RFC's
      pointers); row 7 rides D2; row 10 is the migration audit at
      decision time. THE FLIGHT'S OWN FIND, healed in the same
      commit: the map-key fixture exposed a SELF-ROAD lowering
      defect — any Map instantiated at a user struct key whose
      NAME equals the gparam ('struct K' under Map[K, V]) failed
      to lower ("the method instance of 'Map.rehash' was not
      registered"): fn_check_g's owner-gparam graft ran during
      INSTANCE RE-CHECKS too, and ty_gparamize re-minted the
      substituted concrete targ App('K') into a free Var — the
      receiver's owner args unbound, the nested registration
      suppressed (string targs ride Str; renamed targs miss the
      gnames table — only the same-named bare App fell through;
      rung 3's residual shape). The graft now runs at the abstract
      check alone (an A8 tvar clone seats its own gparams through
      f.gparams). Witnesses: the fixture green both roads; boot
      suites whole (lang 183, diag 310, std 46); the re-host
      floor 42/43 through self (the one red is dyn_assign's
      PRE-EXISTING fuel exhaustion at the default 2^32 budget —
      cache-warmth-sensitive, byte-identical behavior pre/post
      fix, see below); typarity 225/225 byte-identical;
      battery_ckcache 18/18; fmt fixpoint on every touched file.
      A MEASUREMENT CLARIFIED IN FLIGHT (no action): a standalone
      `rho-self test` of dyn_assign WITHOUT the gate's ambient
      RHO_FUEL exhausts the default 2^32 — the outer interpreted
      self-compile grew past it. This is the fuel law's own shape,
      not a defect: the gate exports RHO_FUEL=2^36 for every
      interpreted leg (the session-60 law), the fixture's own
      // fuel: pin cannot reach the OUTER budget by design, and a
      bare standalone run starving is the lever's meaning. The
      floor row holds under the gate.
      OPEN: row 7's executable C-ownership pins ride D2's fixtures.]
      [THE DECISIONS EXECUTED (2026-11-14, session 160) — the
      value/view audit closed on the RFC's own composed
      recommendation (candidate B): rows 1/2/3/5/6/8 RETAIN with
      their additive paths named in the decision table
      (docs/design/value-model.md — now the DECISION record, not
      a draft), row 4 ACCEPT the SNAPSHOT IMPLEMENTED AND LANDED
      in the same window: §26-5 (builtins satisfy Clone natively
      — x.clone() on the copy classes routes to the value copy;
      both compilers' satisfaction consults + call intercepts +
      emit seats), Map/HashSet grow the Clone bound (the
      registered in-window breaking change; string/scalar keys
      pay nothing through the native consult), put stores
      k.clone() and every key-returning seat (keys/entries/each,
      the set's items/each) clones on the way out. The hole's pin
      FLIPPED with the decision (vm_map_key_hole_test documents
      the snapshot: original-shape has true, keys()-mutation get
      10); the positive law pinned by vm_map_snapshot_test (all
      key-returning seats + the set seats + the transitive bound
      + the unchanged string map), the consult by
      clone_builtin_test, the named refusal by diag's
      map_key_clone_bound_test. THE FLIGHT'S OWN FIND, healed in
      the same commit: a PLAIN impl method's `-> Self` ret on a
      match-arm-bound payload inside another impl body came back
      RAW on boot's method lane ("payload 1 of 'Chain' must be
      'Box', got 'Self'" — pre-existing, minimized to a custom
      trait; the self road's ret seat already carried the law,
      F3's SYM_NONE entry; 00e66da is the associated lane's
      twin). The pick now substitutes a non-generic method's
      SelfT ret with the receiver's type (ck_subst_ret's early
      return bypassed the substitution for the gparam-less
      shape); pinned by selfret_match_test (both roads).
      Witnesses: suites 658/658 (+4 rows: the snapshot pair, the
      builtin-clone pin, the SelfT repro, the diag refusal);
      selftest 2342/0; the native65/66/67 fixtures carry their
      hand-written Clone impls (66's cycle panic unchanged — put
      hashes before it stores). Row 10's migration audit was
      executed at decision time (the fixture flip + the three
      hash-engine inserts, exactly as measured).]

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
      LANDED WHOLE (§16.1 lawed docs-first, then both compilers
      in one window) — the landed record (the prelude-owned
      impls, the derive's minted method, the flight's three
      finds, the eleven-find review, the size law's guard, and
      the two same-day heals) moved verbatim to
      [the 0.4.0 landed-records archive](../status-log/2026-11-10--11-12-w040-landed-records.md).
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

- [x] **D1 (0.4.0) — `dyn Trait` + THE NAMED-ARGUMENT SEAT**:
      `dyn Iterator`, `dyn Iterator[Item = i32]` — named type
      arguments exist ONLY inside the dyn bracket (§9.1's own
      law); object-safety rules lawed docs-first with the T1
      revision (call_indirect leaves the kernel's monopoly —
      §5.5's static-dispatch asset becomes the dyn ABI's own
      constraint table). Acceptance: a heterogeneous-container
      fixture; the T1 white-box row re-pinned with the dyn lane;
      both compilers. Witnesses: both compilers whole; the parity legs (10/11/13) byte-compare the new forms' tokens, AST, and types.
      [CLOSED WHOLE 2026-11-13 (session 157): every seat the
      flight records name is landed — the docs (§32 whole),
      the front half (the dyn laws before the cut), the
      coercion slice + the local-row seam, the third flight's
      emit cut whole on boot (materialize/dispatch/death law/
      rebind/assignment coercion/container + aggregate lanes/
      enum payload), the shared-walker simplification, and the
      self road's own emit cut (lowdyn) + T1 re-pin. The
      close-out re-verified the acceptance fresh on BOTH roads:
      the six dyn fixtures (dyn_dispatch, dyn_assign,
      dyn_pair_death, dyn_container, dyn_container_death,
      dyn_tuple) green through boot AND rho-self (the selfcli
      legs under RHO_FUEL, the fuel law's own accommodation);
      the named-argument bracket dyn It[Item = i32] RUNS on
      both roads; a named argument OUTSIDE the dyn bracket
      refuses by the §9.1 law. The native roads keep their
      named refusal — E2's seat, not an open row here.]
      [D1's flight records — the emit cut's design note, the
      third flight, the container + aggregate lanes, the
      coercion slice, the front half, the check-cut revert,
      and the docs landing — moved VERBATIM to the 0.4.0
      landed-records archive at the 2026-11-13 soft-cap cut
      (the D2 precedent; ids, wording, and pins untouched):
      [`../status-log/2026-11-10--11-12-w040-landed-records.md`](../status-log/2026-11-10--11-12-w040-landed-records.md).
- [ ] **D2 (0.4.0, RELEASE-BLOCKING) — `#[repr(C)]` + THE NATIVE C LANE**: §31's
      execution is in flight under its own slices (the attribute
      grammar, the field law, the FFI lanes) and lands with its
      own witnesses; what this row ADDS is the lane W.ffi-native
      owns — dlopen/dlsym/dlclose seats, `extern "C"`, and the
      varargs tail. The original acceptance STARTS with a fixture
      calling libsystem's strlen AND a C-compiled helper
      dylib on the mac and linux rows; every unmappable C type
      refuses BY NAME. THE COMPLETE CONTRACT adds stable C-symbol
      exports, static/dynamic linking, callbacks/reentrancy, ownership
      and allocator pairing, runtime init/shutdown, generated headers/
      bindings, package/link metadata, and the no-panic-across-C law.
      Existing extern/`--export` behavior stays compatible; new grammar
      registers before the syntax close. Acceptance grows to a real
      SQLite-or-zlib consumer, a rho dynamic library consumed by C AND
      one of Rust/Go, callback/buffer/sanitizer rows, and the
      cross-target compatibility matrix. D2a–D2f and the vertical
      proofs live in [`docs/design/interoperability.md`](../design/interoperability.md).
      Witnesses: both compilers whole; parity legs 10/11/13 compare
      every new language form's tokens, AST, and types.
      [D2b CUT 1 LANDED (2026-11-14, session 160) — THE MAC C
      LANE'S FIRST IMPORTS: the "C" first-segment selector is law
      (spec.md §1.6's amendment + syntax §4.3's reserved value;
      the seats narrow to the scalar class — integers, floats,
      bool, usize, ptr[T], a payload-free enum; managed seats
      refuse by name, the ptr value mint rides D2a's
      buffer-representation row). The self road's mac isel routes
      an ext:C call through a module stub (the precheck's extern
      arm, the bl's stub label, the tail's 4-aligned 12-byte
      stub table), and the Mach-O writer pairs each stub with a
      dyld-bound GOT slot: the __DATA page, LC_LOAD_DYLIB
      (libSystem, ordinal 1), the classical LC_DYLD_INFO_ONLY
      bind stream (the _-prefixed C symbol — dyld's first
      "Symbol not found: getpid" taught the leading underscore),
      an undefined-symbol nlist row per import (ordinal 1 in
      n_desc), MH_NOUNDEFS cleared, the writer-side ADRP+LDR
      patch against the final vm seats, and the file_end/DWARF
      pads riding the shifted linkedit base — the extern-free
      image stays BYTE-IDENTICAL (battery_macho 31→32 with the
      four-road row: mac builds deterministic, wasm and BOTH ELF
      lanes refuse by name). E2E: getpid (zero-arg) and abs
      (the x0 scalar seat) through libSystem — pid>0, abs=7,
      codesign --verify clean (tests/ir/native115.rho + the
      smoke's mac leg; the wasm refusal rides the must-fail
      expect). FLIGHT FINDS, healed in the landing: the stub
      table must 4-ALIGN (arm64's own law — the rt band's tail
      left the buffer at any byte and the first exec trapped
      EXC_BAD_INSTRUCTION inside the pool), ncmds grows by THREE
      (the __DATA segment counts — a +2 count dropped
      LC_CODE_SIGNATURE off the command stream and the kernel
      SIGKILLed an unsigned image), and LC_DYLD_INFO_ONLY is
      0x80000022 (the first flight's 0x80000002 was an unknown
      command). OPEN in D2b: the C-compiled helper dylib, static
      linking, the linux rows.]
      [D2b CUT 2 LANDED (same session) — THE POINTER SEATS:
      intrinsics.native.data_ptr(buf) -> ptr[E] (type-system
      §19.2's ONE NON-FACT ENTRY — the facts' `id >= 56` catch
      narrowed to its own family, 56-58, and data_ptr rides id
      61 past the futex pair's 59/60): the buffer pair's data
      lane read in slice_ptr's own shape, the mac widening
      flipping its carriers to the 64-bit lane — the stub's x0
      arg rides the full pointer. THE ROAD LAW: the mac road
      alone lowers it (road 3); the wasm roads refuse through
      the facts table's own split, the other native roads refuse
      at lowering by name — never a truncated pointer; the whole
      family rides the unsafe window. E2E: strlen over an
      explicit NUL-terminated buffer (native115's third row —
      len 9 through libSystem). Boot reserves the name in its
      closed native set (the §19.2 mirror). The battery's
      four-road row widened to the refusal FAMILY (the wasm road
      may fire the facts split before the selector's own gen
      refusal; the ELF roads meet the mint's lower refusal
      before the isel's call refusal). Witnesses: suites 659/659,
      battery_macho 32/32 (the row green with three externs),
      battery_native 36/36, typarity 228/228, canaries
      byte-stable, fmt fixpoint, INC_VTAG re-keyed
      (1287172222322816440).]
      [D2b CUT 3 LANDED (same session) — THE C-COMPILED HELPER
      DYLIB: the --dylib=<path> build flag (repeatable, flag
      order; each path a declared build input under the
      reproducible contract — spec §1.6's library-rows law), the
      compiler's OWN export-trie reader
      (backends/native/exports.rho — the trie walk is dyld's own
      edge shape: a NUL-terminated match string then a uleb
      child offset, TRIE-RELATIVE), and the writer's per-symbol
      ordinals: one LC_LOAD_DYLIB per row (libSystem LAST, the
      implicit fallback), the bind stream and the
      undefined-symbol n_desc ordinals per symbol. The selfcli
      threads DYLIB: lines; a dylib-carrying build rides the
      SEQUENTIAL road (the fork road's flag threading is its own
      cut; the byte law holds). E2E: rho_helper_add/scale
      through a clang-compiled dylib beside libSystem's getpid
      (tests/ir/native116.rho + native116_helper.c; the smoke's
      leg compiles the helper live) — 'helper ok'. The battery
      pins the reader and the ordinal law on a SYNTHETIC dylib
      (a hand-written trie — no toolchain dependency).]
      [D2c CUT 1 LANDED (2026-11-14, session 161) — THE DYLIB
      ARTIFACT: rho fns compiled into a .dylib as C symbols —
      the --target=native-mac-dylib road (the exports ride the
      existing --export channel; the install name is the output's
      own path, a declared build input). The writer's own law:
      filetype 6, LC_ID_DYLIB in LC_MAIN's place (the load-dylib
      pad fixed to the COMMAND's own byte count, not the
      stream's), the export trie WRITTEN
      (backends/native/exports.rho — trie_build/trie_serialize:
      the flat node table, the depths' widths on a monotone
      fixpoint; THE SORTED LAW ENFORCED IN THE BUILD itself —
      the sibling edges walk in byte order, the names and
      addresses permuting together on the build's own copy, the
      caller's flag-ordered rows untouched), the trie riding the
      linkedit tail at LC_DYLD_INFO_ONLY's export seat, and the
      PARTITIONED symbol table (locals N_SECT then extdefs
      N_SECT|N_EXT, the dysymtab slices what ld counts). ONE
      predicate owns the export-name law at every seat
      (exports.export_matches: exact, or the ".<fn>" module
      suffix) — the macho writer's resolution AND the driver's
      reachability seeding (an fn no caller reaches still ships:
      the exports are a root set beside the entry). The cut's
      boundaries refuse by name, both roads' own law: an
      extern "C" import (or a --dylib row) on the dylib road,
      a non-mac arch, an unknown export, an ambiguous name, and
      the CLI's own no-rows usage error. E2E: a rho module's
      rho_add/rho_scale dlopen'd by a clang-compiled C consumer
      (tests/ir/native117.rho + native117_consumer.c + the
      smoke's leg) — 'dylib ok'; nm reads the table, codesign
      --verify clean. The battery pins the writer against the
      D2b reader (the round-trip: serialize then dylib_row finds
      every name; the one-symbol byte pin) and the header walk
      (filetype 6, the ID_DYLIB install name, the dysymtab
      slices, the 14/15 partition, the sort law's byte-identity,
      the refusals) — battery_macho 35/35. FLIGHT FINDS, healed
      in review before any flight: the dysymtab wrote 19 fields
      under a cmdsize of 80 (every later command 4 bytes stale),
      the trie's export offset passed 0 to the command writer,
      the trie was built from unsorted flag-order rows, and the
      reachability BFS pruned uncalled exports to nothing. OPEN
      in D2c: runtime init/shutdown, the generated header,
      externs INSIDE the dylib, the linux rows.]
      [D2c CUT 2 LANDED (2026-11-15, session 163) — THE RUNTIME
      INITIALIZATION SEAT: the module head IS the initializer on
      the dylib road, run by dyld at load from
      `__TEXT,__init_offsets` (the host toolchain's MODERN
      initializer format — one u32, __TEXT-relative, section type
      0x16, probe-pinned against a clang constructor dylib and
      verified live; the classic __mod_init_func pointer form is
      retired before it was ever written) BEFORE any export can
      resolve. The initializer: the shared mn_window_establish
      emission (the exec stub's own mmap+diag+align sequence,
      factored to its own pub fn in a bytes-neutral pure seam —
      both mac artifacts rebuilt byte-identical at the same
      paths), the base parked in a FORCED __DATA page's slot-0
      cell (zeros in the file, inside the signature's hashed
      band — the writer's datasize/LINKEDIT math rides the page),
      then the pool copy + gcell/walker fills; it restores the
      consumer's x27/x30 pair whole (the AAPCS64 callee-saved
      law) and returns — the library never touches the process's
      signal handlers (the panic handler + the no-panic-across-C
      boundary are D2d's rows; a panic in an export is the trap
      seats' defined death). EVERY EXPORT'S C SYMBOL IS A THUNK —
      24 bytes appended to the module image, 4-aligned (arm64's
      own grid; the first flight appended mid-word and the
      consumer SIGBUS'd ON THE STP): park x27/x30, adrp+ldr the
      cell (a PRE-ZEROED pair the writer patches against the
      final vm seats — the D2b stub law, the markers riding the
      syms channel as dylib_cell_store/dylib_thunk_<fn> rows),
      bl the fn, restore, ret — the consumer's own x27 survives
      the call and any THREAD may enter (per-call reload; the
      single-threaded allocator stays the law until E2-native).
      FLIGHT FINDS, healed in the landing: the ARM BRANCH LAW —
      a bl's target is its OWN pc + imm26*4, no +4 (the x86
      rel32 habit landed every export 4 bytes early: main's
      ret, a silent IDENTITY call — root-caused under lldb with
      the assembler as the referee); the LC_CODE_SIGNATURE
      datasize's page subtraction now guards the dylib road too
      (the first build declared a wrapped negative datasize and
      objdump refused the file whole). SHUTDOWN is the
      process-exit law (the library's heap lives to exit; a
      consumer holding rho values must not dlclose — D2d's
      ownership row). E2E: exports that USE the runtime — a Vec
      build+sum (allocator + walkers), a formatted length (the
      fmt builder + pool), a pool literal — through a
      clang-compiled consumer, codesign clean, the init_offsets
      u32 pinned against __text's own offset in the smoke's new
      mac leg (tests/ir/native118.rho + native118_consumer.c);
      cut 1's add/scale consumer still green THROUGH THE THUNKS.
      battery_macho 36/36 (cut 1's row re-seated on the marker
      contract — the partitioned counts grew; cut 2's row pins
      the section, the cell page, and the EXACT patch words,
      with both internal refusals by name). OPEN in D2c: the
      generated header, externs INSIDE the dylib, the linux
      rows.]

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
      [DESIGN REGISTERED (session 158, 2026-11-13, docs-first):
      [`docs/design/sync.md`](../design/sync.md) owns the std
      surface — the SCOPED-CLOSURE law (Mutex.with/RwLock.read/
      write take fn(mut T) -> R; no manual lock/unlock pairs —
      a leaked pair is a silent deadlock class a borrowless
      language cannot police), the bounded MPMC Channel with the
      total closed law (send false / recv None after close),
      and the ONE language seat the wrappers need: the FUTEX on
      Atomic (a.wait(expect) -> bool + a.notify_all(), §27-2's
      additive method pair mapping to the join protocol's own
      kernel tails on wasm and the futex syscalls on native; a
      capability-less road refuses at BUILD by name — a wait on
      a single-threaded road is a deadlock by construction).
      Not law until the owning rows land; the acceptance table
      rides the design.]
      [THE FUTEX SEAT LANDED (session 158, same day): §27-2's
      method list grew wait/notify_all on the lock-word class
      (u32/i32 alone — a wait compares the whole 4-byte cell;
      the wider lanes refuse by name), BOTH roads whole — boot's
      check arm + the 0xFE misc emission (wait32 subop 0x01,
      notify subop 0x00 — the subopcode pair PINNED against
      wat2wasm; the first flight's 0x46/0x47 were the xchg
      family, the validator's own decode caught it), and the
      self road's checker arm + lower + irgen lanes (the futex
      operand shape — wait's i64 timeout — special-cased beside
      the element-lane loads). TWO ID-SPACE COLLISIONS found and
      healed in flight (the seat's own lesson): boot's emit
      dispatch once routed op ≥ 7 to Shared (wait landed in
      emit_shared and silently degraded to a plain load — the
      wasm-validate catch), and the self checker's ids 56/57
      collided with intrinsics.native's isa/os (the native-gate
      now reads exactly 56-58; the futex pair rides 59/60).
      WITNESSES: futex_seat_test green through build + validate
      + wasmtime — BOTH halves live: the mismatch path (wait on
      a differing cell returns false at entry; notify with no
      waiters a unit no-op) AND the CROSS-THREAD WAKE (the child
      stores, notify_all's, and prints its tail; the main parks
      in wait(0), wakes with true, the join returns); the lane
      refusal fires identically both roads
      (futex_lane_refusal_test); diag 311, lang 183, std 46;
      the wasmtime legs 45/45 + threads 3/3 + spawn 8/8.
      THE FLIGHT'S ENGINE FIND (refined by its own probes): the
      seat's wake WORKS — the first flights' "wake lost" was
      the JOIN's own race, not the futex: a main that was
      parked in wait32 when the child ran races into join's
      wait64, and in that narrow window THIS ENGINE's child
      dies after its notify and before the done-bit OR (the
      child demonstrably completes with one more instruction in
      its tail — a printf; without it the join spun forever on
      a bit that never came). TWO HARDENINGS LANDED: the join's
      wait64 carries a BOUNDED 50ms timeout now (the loop
      re-tests, so join liveness never again depends on the
      engine's wake fidelity), and the fixture's child-tail
      print is pinned with a load-bearing note. REGISTERED
      OPEN: the child-death window itself (an engine-level row —
      RETIRED by the second wind below
      — the engine probe or a wasmtime upgrade closes it; the
      std.sync wrappers can use the seat NOW, keeping the
      bounded-spin shape the join itself learned).]
      [STD.SYNC CUT 1 + THE JOIN POLARITY FIX (session 158's
      second wind, 2026-11-13): std/sync/lib.rho lands the API
      table — Mutex.new/with, RwLock.new/read/write,
      Channel.new/send/recv/close — spin-cas backed, the
      scoped-closure law whole (the guard's value flows into the
      fn; a NAMED fn's mut param mutates through the handle —
      the type erases the mut, the call applies it, the call
      site marks it; closure literals read). THE FLIGHT'S
      HEADLINE FIND — **THREAD_JOIN NEVER WAITED**: the join
      loop's branch ran i64.eqz + br_if-exit — it exited when
      the done bit was CLEAR, so join returned IMMEDIATELY for
      unfinished children (a no-op join; every earlier spawn
      fixture passed by racing — the children usually finished
      before the parent's prints; the parked-main shapes masked
      it completely). Root-caused by a slow-child timing probe
      (join returned flag=0 in 9ms); fixed by branching on the
      bit itself (wrap to i32); all three wasmtime legs green
      again with REAL joins. The "child-death window"
      registration above is RETIRED — children never died; the
      join never waited. GAP (a) HEALED THE SAME NIGHT — THE BLOCK-TAIL SCAN LAW: the
      fnref pre-scan's miss had NOTHING to do with helpers or
      spawns — a no-return fn body's block TAIL is
      statement-shaped (the while loop as the tail expression),
      and scan_expr's silent default dropped it whole: every fn
      ref and closure under that tail was never collected. The
      default now routes the statement kinds through the
      statement walker (guarded by an explicit kind list — the
      two walkers' defaults route to each other, so the list is
      the loop breaker). GAP (b) CLOSED (2026-11-14, riding the
      spawn-state law's flight): the nested-closure mint's
      "indirect call type mismatch" — the registered shape (a
      closure passed into a call inside a spawned closure) runs
      whole now, both roads; the trap family's root was the
      per-child segment replay, not the mint (the +1 audit
      walked every lane of the chain and they balance). Pinned
      as tests/threads/nested_closure_test.rho (the capturing
      inner closure through a plain fn call in the child, the
      post-join read seeing the child's effect; r 1 / n 7 both
      roads). REGISTERED BEHIND
      THE CONTENTION ROW — THE UNALIGNED-ATOMIC TRAP: any atomic
      op through the spawn capture chain (worker closure ->
      helper -> m.with -> the guarded value's atomic field)
      traps "unaligned atomic" on this engine — minimized to
      af3/af4 (spawn + helper + one guarded atomic fetch_add;
      the non-spawned twin is green; pre-existing — verified by
      stash A/B against the fnref scan fix). THE WAT EVIDENCE
      names the family: in the two-closure module the SPAWNED
      worker's fn (f105) carries ANOTHER closure's body — a fmt
      builder prologue where `body(m)` should be — and its
      `local.get 1` then reads an unsupplied param, retains
      garbage, and traps the atomic at an unaligned address.
      REFINED ONE PROBE FURTHER: the spawn's
      [fnidx, box] is CORRECT (18 = the worker; the child runs
      the right body; the worker's chain compiles whole) — the
      trap is the MAIN'S POST-JOIN guarded read tripping over a
      DEAD cell: without the post-join read the same program
      prints "joined" clean, so the worker's run over-releases
      the guarded object. The over-release rides the
      CAPTURE-READ-TO-ARG lane itself (the af4 probe takes a
      NON-mut param + an inner rebind and still traps — the
      mut-marker is not required): the capture read's +1, the
      arg lane's own +1, and the frame/statement tails' releases
      do not balance somewhere in the chain capture-read ->
      plain arg -> rebind -> the guard's field read. One
      emit-lane cycle: a +1 audit of that chain, lane by lane. (The earlier "identities
      cross" reading is corrected by this probe — the fmt
      builder body WAS the printf-c, correctly indexed; the
      garbage was the dead value, not the wrong fn.)
      [STD.SYNC'S FUTEX BACKING LANDED (session 159, 2026-11-14):
      the design's own follow-on ("cas spin, futex wait on
      contention") — every blocking method rides a bounded 64-cas
      spin that parks on the futex seat once contention holds, the
      holder's store + notify_all waking the parked; the Channel's
      ring is the PER-SLOT-SEQUENCE shape (the count-only ring's
      claim/publish race caught by its own timing probe — a value
      dropped through both — and closed). The park lanes witnessed
      on all three types (tests/threads/sync_park_test.rho: the
      mutex's two concurrent 50000-fetch_add guards with the exact
      100000, the rwlock's certain writer hold, the channel's
      cap-1 handoffs). REPAID NOTE (2026-11-14, the docs tail):
      "a missed notify costs one timeout cycle, never a hang" was
      OVERCLAIM — the user-facing wait parks forever; only the
      join's internal wait64 carries the 50ms bound (the honest
      wording landed in lib.rho's header, the park fixture's
      header, and the archived session-159 record — superseded
      by the bound record directly below).]
      [THE USER WAIT'S OWN BOUND LANDED (2026-11-14, session
      161's tail): the 50ms law generalized from the join
      protocol to the user seat — `a.wait`'s timeout operand is
      50000000 on BOTH roads (lowintr's futex arm, boot's
      emit_atomic_futex twin), and the bool fold corrected with
      it: the old eqz mapped the wasm status 2 (timed-out) to
      FALSE — a bounded wait would have lied "the value differed
      at entry"; the fold is ne 1 now, so false is the entry
      mismatch ALONE and a timeout returns as a wake (spec §27-2
      amended; the std wrappers drop the result whole, so they
      ride unchanged). Pinned by
      tests/threads/futex_timeout_test.rho (the no-notify wait
      returns true within the bound; the mismatch half rides
      futex_seat_test); the spawn leg carries it, both roads.
      "Never a hang" is TRUE again at every seat — the round-two
      repayment's honest wording superseded the same day.]
      [THE TRAP ROOT-CAUSED AND HEALED (2026-11-14) — THE
      SPAWN-STATE LAW, and BOTH earlier readings DISSOLVED: the
      +1 audit walked every lane of the af4 chain (the worker's
      capture read, with's arg lane, the helper's rebind, the
      field borrows) and EVERY LANE BALANCES — there is no
      over-release, no crossed identity. The bisect probes
      killed the hypotheses in order: an EMPTY spawned worker
      traps (the child never touches the object); a spawn+join
      with NO mutex runs clean; a plain-field visibility probe
      shows the guarded value's CONTENT morphing into the
      POST-JOIN PRINTF'S OWN BUILDER HEADER (len/cap at the
      field seats — "pre 11 22 / post 5 64", the 5 tracking the
      format string's length byte for byte); an unsafe-seat
      allocator probe shows a POST-JOIN alloc returning the
      FIRST heap block's address again. THE ROOT: a wasi-threads
      host (wasmtime -S threads) RE-INSTANTIATES the module for
      every child over the SHARED imported memory, and the
      module's ACTIVE data segments RE-APPLY at each
      instantiation — resetting the allocator state words
      (bump/end/classes/heads, the whole segment-0 span) under
      the parent's live heap. The post-spawn allocations then
      hand out addresses INSIDE live blocks: the post-join
      printf's builder lands ON the guarded value, the atomic
      lane reads the builder's bytes as a pointer, "unaligned
      atomic". (A bare wat experiment with a DEFINED memory
      shows no replay — the child gets its own private memory,
      which is why the import seat is the wasi-threads
      convention — and why the rho module, which imports, pays
      the replay.) THE HEAL: the threads profile serializes
      every data segment PASSIVE + a DataCount section, and
      _start carries a memory.init/data.drop prologue that
      applies them ONCE (the child's instance never runs
      _start) — the emit-side marker OP_DATA_INIT_ALL expands
      at serialization against the FINAL segment table (the
      literal pool grows in a late pass; a count snapshotted at
      emit time would miss segments). BOTH roads whole: boot's
      writer/loader/interpreter (the folding runner executes the
      prologue) and the self road's std.wasm twin; the loader
      parse covers the FC 0x08/0x09 pair (memory.init's LEB
      order — segment index, then the reserved memidx 0 —
      PINNED against wat2wasm), passive entries, and the
      DataCount section. THE CONTENTION ROW LANDED WITH IT:
      tests/threads/sync_spawn_test.rho — two REAL threads x 150
      guarded fetch_adds through the helper's mut convention,
      n=300 stable over repeats, BOTH roads. WITNESSES: the
      af3/af4 repros print clean both roads (child done / n=1);
      selftest 2342/0; boot suites 650/650; the wasmtime legs
      45/45 + threads 5/5 + spawn 10/10; battery_wasm_v2's
      post-pass row re-seated on the real threads build (the
      hand-flipped shared module without the prologue is the
      OLD shape — its segments would strand unapplied);
      battery_wasm 16/16; fmt fixpoint held.]
      WITNESSES: sync_mutex_test green through build + validate
      + wasmtime BOTH roads at the sequential-double-helper
      shape (300 guarded atomic increments, the named-fn mut
      convention, the read-back); the threads leg 4/4 (the row
      joined the concurrent corpus); README's package list
      carries sync.]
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
      LANDED WHOLE (2026-11-11) — the landed record (the
      Vec/Map/HashSet family, the row's five finds — three boot
      checker defects, two self lanes — and the unsettled seam
      F3a closed on) moved verbatim to
      [the 0.4.0 landed-records archive](../status-log/2026-11-10--11-12-w040-landed-records.md).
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
      THE LANDED RECORD'S TAIL (the json row's second cut, the
      RC finding that closed the elision line, the second perf
      cuts, the slice-index borrow, the vreg slot reuse, the
      byte-REX law's heal, and the integral fast path with its
      native tail) moved verbatim to
      [the 0.4.0 landed-records archive](../status-log/2026-11-10--11-12-w040-landed-records.md).
      THE RECORD REPRESENTATION (session 153): the registered
      next cut landed — Json.Obj rides a Vec of (key, value)
      pairs (one growth against a Map's three cap-8 arrays per
      record, a linear scan beating the hash at three entries;
      5.4% on the 20k-record bench, members encoding in
      INSERTION order — the determinism law improving — and
      dup keys replacing at their stand; Json.get(key) is the
      field seat).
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

A row lands whole. A DEFERRABLE row may move whole to the 0.5 file
only after its owner proves that every workload advertised by 0.4.0
still has a complete path. A RELEASE-BLOCKING row — W.0.4.0h's
compatibility decisions and D2's native C lane included — cannot move
while the mission stays unchanged: the release waits or the public
claim narrows in the same commit. A half-landed row remains the
dangling thread this register exists to cut. The classification and
integration law lives in [`docs/evolution.md`](../evolution.md).

The release gate's tail-zero checklist: the conformance map holds no
empty row; typarity and the port map are green or every skip
carries its reason; fmt and dump answer for EVERY new construct
(both printers byte-identical); every prelude edit rode
`tools/embed_prelude.py`; each canary re-pin rode its landing
commit; the tree greps to ONE Map shape and ONE Iterator shape;
native91 is the recast green pin; the main protocol's three
shapes are pinned with the u8 hole's diag row; the CLI goldens
hold; README, RELEASE, and development.md agree with the tag;
W.0.4.0h has an explicit decision for every compatibility-sensitive
row and every accepted change's implementation/migration rows are whole;
D2a–D2f are whole; and §9's `registered` rows are all `owned`
or re-pointed at 0.5 under the deferrability rule above.

## The wasm-line acceptance table

| dimension | holds when |
| --- | --- |
| runtimes | wasmtime and node run the WASI face out of the box; one browser demo rides the vite plugin (a WASI shim or the `--export` pure-function face) |
| host interop | the two-segment extern and `--export` keep their official JS-host examples; any later WIT/component lane follows `docs/design/interoperability.md` additively, with generated bindings and no redefinition of the existing faces |
| capability | the threads profile, v128, host FFI, buffered io, and the std.text/json/collections surface are complete for application work |
| size and time | the hello-wasm size is pinned, G1's bars hold, and the bench table is published (G1) |
| toolchain | one `rho` entry: build/run/check/fmt/test/pkg/lsp green; LSP references/rename; `fmt -w` |

## The native-line acceptance table

| dimension | holds when |
| --- | --- |
| platforms | mac-arm64 Mach-O and linux arm64/amd64 static ELF from the release cut, codesign and `nm` clean |
| capability | args/environ, fs (read/write/readdir/metadata/rename/remove/seek/tell), time.now, rand-os, the wasi stat seats, threads, Mutex/RwLock/Channel |
| C interoperability | D2a–D2f hold: import AND export, callbacks, linking, ownership, generated bindings, and real C/Rust-or-Go consumers; no panic crosses the ABI |
| evidence | native91 GREEN whole (E3); the differential native leg byte-compares stdout + exit on all four roads |
| proof of life | one real CLI tool in `examples/` built and shipped (G5) |

The 0.5 reservations (first-class ranges, generic aliases, `@`
bindings, `repr(packed)`, the §30 seats, ulc's profile, windows)
live in their owning files; §9.2 indexes them. Nothing in this
file re-opens a frozen form — spec §10's compatibility promises
own those, and the breaking window spends itself exactly once,
here.
