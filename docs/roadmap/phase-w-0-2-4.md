# Phase W.0.2.4 — the inference & preservation ladder (0.2.x; registered 2026-10-11 session 34, docs-first)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

The user-law trio, registered as the 0.2.4 ladder: type
inference driven by context, fmt's preservation of what the user
wrote, and the LSP surfacing the same inference. All three are
ADDITIVE on the 0.2.x line (plan §0.2): programs refused today
start compiling; nothing that compiles changes meaning; what fmt
already preserves stays byte-identical.

> THE SPEC AMENDMENT'S LANDED HOME (session 192's note): the row
> below names "spec §2.2's one-paragraph amendment" — the law
> landed folded into §1's own text ("Literals adapt to their
> consumer", the open-binding freeze paragraphs) instead of a new
> §2.2, and the 23 fixtures that cited `type-system §2.2` for it
> re-pointed to `type-system §1` on 2026-11-25 (the spec_cov
> residual's dangling set retired whole).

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
