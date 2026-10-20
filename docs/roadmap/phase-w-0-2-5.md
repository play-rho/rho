# Phase W.0.2.5 — the pattern-family conformance completion (0.2.x; registered 2026-10-20 session 72, docs-first)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Two §7 pattern classes are SPEC LAW, parse and check in both
compilers, and refuse at EMIT in both — each with a stale wave
name pointing at waves that landed without the pattern arm, and
with **no roadmap row owning the landing**. This phase registers
them as conformance completions on the 0.2.x line: the language
surface froze with the spec promising both (freeze-audit §7 says
so — wrongly, for one of them; corrected at registration), so
finishing the emit is closing the frozen law, not extending it.
Both rows are ADDITIVE: programs refused today start compiling;
nothing that compiles changes meaning.

- [x] **W.0.2.5a STRING LITERAL PATTERNS.** The §7 literal class
      is `int | float | bool | string`, and the
      exhaustiveness law names the string scrutinee class
      ("integers, floats, strings — requires `_`") — a match on
      a string scrutinee with literal arms + `_` is spec-legal
      today. Both compilers PARSE and CHECK the form (the
      checker's literal unification passes it through) and
      refuse at EMIT: boot `emit: string literal patterns ride
      B7.3` (emit_enum.c's literal arm), self `lowering: this literal
      pattern kind rides H1.18 (strings)` (low_pat_lit's kind
      backstop) — B7.3 and H1.18 both landed without the pattern
      arm, so both names are stale and neither row owns the
      completion. THE LAW: a string literal pattern compares by
      the Eq semantics for strings (byte equality — the
      `k.strequal` seat, natively landed N1.1f-1); or-alternatives
      ride the shared OrJoin as usual. Acceptance: a lang
      fixture (hit, miss, `_`, or-alternatives, the
      top-level-scalar law's sibling shape), the refusal pin
      `tests/diag/pat_string_lit_test.rho` (landed with this
      registration) RETIRES in the completing commit, both roads
      byte-compared, and the native roads ride the probe family
      (the strequal seat is already pinned there).
      LANDED 2026-10-20 (session 73): boot's literal arm calls
      k.strequal over the parked lanes (the ptr lane rides the
      pre-switch push, the len lane + the pooled literal follow —
      the concat folder's own pool law); the self lower seats
      the NodeKind.Str arm in low_pat_lit BEFORE the scalar-top
      split (a string scrutinee is always a ROW — a top-level
      one parks as a Buf2 pair, so `direct` never rides; the
      low_match slanes fallback grants strings the TWO i32
      lanes, fixing a latent single-lane park). The refusal pin
      retired with it.
- [x] **W.0.2.5b STRUCT PATTERNS.** §7 specifies the class whole:
      `Pt { x: pat, … }` matches the referenced object's fields,
      irrefutable when every field sub-pattern is, and a struct
      scrutinee is exhaustive only through `_` or one
      irrefutable struct-pattern arm. The PARSER landed it
      (B2.2: "struct patterns through references"), the CHECKER
      landed it (H1.8 slice 1: "struct patterns walk the
      declaration" — the exhaustiveness law included), and BOTH
      EMITS refuse: boot `emit: struct patterns ride a later
      wave` (emit_enum.c), self `lowering: this pattern kind
      rides a later slice` (low_pattern's catch-all). The
      FREEZE-AUDIT §7 CLAIM ("lands — … struct patterns …",
      citing lang/match + corpus/021) is WRONG: neither fixture
      carries a struct-pattern arm; corrected at the audit's §7
      bullet by this registration. The lowering shape exists —
      a struct scrutinee is a row base, fields sit at their slot
      offsets, and the variant named-subpattern walk
      (low_pat_variant's `fnames` arm) is the twin. Acceptance:
      a lang fixture (literal fields, binder fields, a nested
      struct pattern, a guard, or-alternatives over struct
      patterns), both roads byte-compared, a native probe (the
      slot-read row surface — the same arm native83 pins), and
      the form-error diag rows (pattern_form) extended if the
      surface needs them.
      LANDED 2026-10-20 (session 73), with four checker/lower
      finds the probes surfaced: (1) a GENERIC instance's field
      binders wore the raw 'T' in both checkers (boot's
      bind_pattern and self's pat_binders now substitute the
      scrutinee's type arguments — the member-access law's
      twin; self's pat_irrefutable likewise); (2) the self
      checker's match_exhaustive returned false for a struct
      scrutinee WITHOUT bailing — the acceptance gap hid behind
      the lower's stale refusal; it now refuses with boot's
      message; (3) the self lower seats the whole walk: fields
      load at their byte offsets through pat_field_base (the
      borrow law — loads only, no retains; pairs/tuples/enums
      load lane rows, scalars and nested struct refs load one
      value), low_pat_struct recurses on the fresh rows,
      collect_binders walks the field sub-patterns for the
      or-join, and the struct or-alternative parks loaded rows
      as join temps (an already-materialized value takes no
      slot reads); (4) THE NESTED OR-BINDER DEFECT (a
      PRE-EXISTING class the struct probe exposed): a binder
      nested inside a ROW sub-pattern of an or-alternative
      (`(0, (b, c)) | (1, (b, c))`, `Line { a: Pt { x: nx, … },
      … } | …`) never parked as the join temp on the self road —
      the join read a 0 placeholder and the arm body saw 0s
      (boot correct all along); the fix threads the OrJoin
      through EVERY nested pattern walk (low_pattern's PatBind
      parks its value when a join rides, and the tuple/struct/
      variant sub-walks pass it down), pinned by the ornest
      rows in tuple_test.rho (the tuple twin of the defect —
      latent since W.0.2.3b) and pat_struct_test.rho. The
      exhaustiveness diag row
      (tests/diag/pat_struct_exhaustive_test.rho) pins (2) on
      both roads.
