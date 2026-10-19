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

- [ ] **W.0.2.5a STRING LITERAL PATTERNS.** The §7 literal class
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
- [ ] **W.0.2.5b STRUCT PATTERNS.** §7 specifies the class whole:
      `Pt { x: pat, … }` matches the referenced object's fields,
      irrefutable when every field sub-pattern is, and a struct
      scrutinee is exhaustive only through `_` or one
      irrefutable struct-pattern arm. The PARSER landed it
      (B2.2: "struct patterns through references"), the CHECKER
      landed it (H1.8 slice 1: "struct patterns walk the
      declaration" — the exhaustiveness law included), and BOTH
      EMITS refuse: boot `emit: struct patterns ride a later
      wave` (emit_enum.c), self `lowering: this pattern kind
      rides a later slice` (low_pattern's catch-all). THE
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
