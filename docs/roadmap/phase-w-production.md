# Phase W — the production line (0.2.1; docs/production-plan.md is the law; after Phase H exit — status merged into this file 2026-10-06)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

The plan's own §2.1 table is the scope; this section is its TODO
mirror. Every item below lands on **both compilers** unless the
plan's §0.4 says otherwise (A4 optimizations may go self-side
first). The additive law (plan §0) governs everything.

## W.0 — hygiene and docs rows (plan §1.3, §12)

- [x] **W.FMT-BASE** `spec/formatting.md` §4.1's integer law —
      **DECIDED 2026-10-10: the BASE and the `_` separators RIDE,
      only the prefix case and the hex-digit case are canonicalized**
      (so `0Xdead_beef` prints `0xDEAD_BEEF`, `1_000_000` prints
      `1_000_000`, `0xFFu8` prints `0xFFu8`). §4's header is
      rewritten to the principle the decision follows from — *fmt
      canonicalizes a literal only where its spelling carries
      nothing* — which is why floats and strings still collapse to one
      spelling and integers no longer do.
      The earlier reading ("decimal digits, always") is REFUTED by the
      section's own argument: round-trip-to-runtime carries for FLOATS
      (many spellings, one value, 17 digits is safest) and does not
      reach a base or a grouping, which are things the author said.
      `flags & 0x0F` must not become `flags & 15` in review, and the
      corpus has that case today (`tests/lang/v128_test.rho`,
      `tests/std/rand_os_test.rho`).
      **IMPLEMENTATION CONSEQUENCE for the in-flight 11c: `LitNode`
      must carry the literal's BASE (three values), not just `ival`
      and `isuff`** — the printer cannot recover the base from the
      value, and the token dump must print it, so both parity legs see
      it. That is a live requirement while boot's `LitNode` is being
      touched for the suffix, not a follow-up. No suite row pinned
      hex→decimal, so nothing has to be un-pinned; the corpus
      migration is the fmt fixpoint over the tree.
      [LANDED 2026-10-10, both compilers, byte-identical output
      verified live over the eight-shape probe. IMPLEMENTATION
      ROUTE, one deviation from the consequence note above, for a
      reason the note missed: the printer reprints the literal's
      OWN SOURCE SLICE via the node's span — which 11c had already
      widened to cover digits + separators + suffix — instead of
      adding a base enum to LitNode. A base field alone could not
      carry the `_` groupings (the second riding dimension this
      very row names), so it would have needed a digits-text field
      too — i.e. a copy of the slice; the slice IS the data. The
      token dump keeps printing value + suffix (no base column):
      the dump's law is values-not-spellings (the self lexer's own
      header note), and the base is pinned where it is observable —
      fmt — on both sides. The route also closed a standing parity
      gap in passing: boot's lexer refused 0X/0B (self's always
      took the pair); both accept now, since fmt canonicalizes the
      prefix case it is safe to accept both spellings. PINS:
      boot fmttest's literal_base_law (eight spellings + the six
      negatives + the fixpoint), boot lextest's 0X/0B row (values,
      suffixes, the grouped 0B1_0i16), battery_front's 0X/0B scan
      row (the self twin, spans covering the suffix), battery_
      selfrun's §4.1 golden row (boot's byte output as the golden,
      negatives + fixpoint), and int_suffix_test's hex/bin rows
      flipped back to the literal spellings (0xFFu64 / 0b101u8 —
      fmt-stable now that the base rides). CORPUS MIGRATION:
      exactly two literals tree-wide (pexpr.rho's 0xffffffff ×2 →
      0xFFFFFFFF — hand-migrated; an in-place fmt would have also
      reflowed that file's pre-existing string-concat wrapping,
      and the tree keeps its formatting freedom: 25 files sit off
      the byte fixpoint on wrapping alone, untouched, as they were
      before this law).]

- [x] **W.R1** Fix B1–B4 with their pins. [landed cf75fa1: B1
      run_paths' insertion-sort off-by-one + the new
      order-asserting fixture; B2 the strict `// exit:` pin law on
      both runners (strtol clamped, i32 wrapped — now identical
      refusals); B3 eprintf coverage + the freeze-audit post-tag
      section; B4 README 0.2.0 + audit counts. Also the §9 leg-2
      edit: suite counts discovered, not hardcoded]
- [x] **spec rows that rode the language waves** — syntax.md §5
      `for` + §7 arm_stmt + §2 block comments (W.R6/R7/R8);
      syntax.md §4.3 two-segment extern + target-neutral law
      (W.R10); type-system.md §12 `?` same-channel + ok_or law
      (W.R9); freeze-audit rows per landing (ok_or, eprintf,
      formatting.md); spec/formatting.md itself (8d61cd7).
- [x] **W.SPEC** The remaining plan-§12 law text: spec.md §10 the
      0.2.x additive clause (three promises + landing rule);
      spec.md §8 the environmental-nondeterminism law (the
      `--set`/`seed_from_os` entrances); spec.md §9 the kernel-
      growth arguments for ok_or, the intrinsics split, the
      clock/random anchors; spec.md §7 exported-symbols-never-
      minified. Each lands with the wave that needs it, not before.
      [landed 2026-10-07, session 12: all four sections written
      AFTER the W.R12/R13 anchor tails closed, so the law text
      describes the shipped surface — §7's never-minified exports
      + the ABI artifact list; §8's system-toolchain clause + the
      new §8.x (the two entrances, the fake-clock idiom, the
      interpreted-shim contract); §9's argued 0.2.1 growth
      (ok_or = no growth, the raw-memory four, the two anchors);
      §10's additive-era clause (the three promises + the landing
      rule). Two §11 map rows added (fold width + §8.x), no empty
      rows — conformance.py green]

## W.1 — the 0.2.1 release scope (plan §2.1)

- [x] **W.R2** `fmt` short-block single-line law — landed 4756244
      (with defect 85, the tree re-fmt'd), **then withdrawn by
      R14** (8d61cd7): the 60-column fold is superseded, not
      extended. Recorded for history; the live law is R14.
- [x] **W.R6** `for i in a..b` / `for x in slice`, labels, both
      compilers; checker desugars to the handwritten index loop;
      leg 2f (for vs while byte-identical) proven. [landed 47b51b7]
- [x] **W.R7** Statements in match arms (`=> return e,` — the
      comma is the terminator, no `;`), both compilers, all fmt
      shapes. [landed 5770026]
- [x] **W.R8** Nested block comments wired to the comment side
      table, both lexers. [landed 5770026]
- [x] **W.R9** `Option.ok_or`/`ok_or_else` (E = string first cut —
      method-level type parameters do not exist; generic-E rides
      the 0.2.3 method-gparams wave, flagged in freeze-audit).
      [landed 5770026]
- [x] **W.T1** Static-dispatch law pinned on both sides (no
      non-kernel fn holds a `call_indirect`). [landed 84ebf23]
- [x] **W.R12** `std.time` — clock anchor + fake_clock_nanos pin +
      pure-integer Hinnant calendar + RFC3339 UTC format/parse;
      M11 byte-identical across compilers. [landed 1b76e42]
- [x] **W.R13** `std.rand` — SplitMix64 pinned byte for byte,
      explicit seed, no ambient entropy (seed_from_os rides the
      R10 anchor); M11. [landed 1b76e42]
- [x] **W.R10** Host FFI. Two-segment `extern` as a real wasm
      import (boot 5793677, self ad76640 — extern key through the
      IR, base-relative kernel indices on both sides); `--export`
      (repeatable, boot CLI; wasmtime --invoke verified);
      `--no-entry` + `--initial-memory` (00fc594, wasm-objdump-
      verified); deterministic interpreter host shims
      (clock_time_get ts=1, random_get 0xA5); extern_ffi_test
      green under both runners; syntax.md §4.3 grammar row.
      TAIL CLOSED 2026-10-06: `--import-memory` + `--import-module`
      on boot (the memory rides the import section under the named
      module, default "env"; wasm-objdump-verified initial=2 under
      myhost.memory, memory section absent, wasm-validate green;
      the pairing without --import-memory refuses at parse time;
      `rho run`'s interpreter stands in as the host — memory
      instantiates, data applies) and the WRITER surface on the
      self side (std.wasm Module.import_mem_mod: the import entry,
      the skipped memory section, the loader playing host, the
      "two memories" refusal; backends wasm model/writer/wat/load
      mirror; battery row "the imported memory rides the import
      section" asserts the same invariants as boot's wasmtest row);
      self-CLI `--export` rides EXPORT:name request lines +
      build_full_exports (the decl-walk name match; wasmtime
      --invoke add 3 4 → 7 on the SELF-built artifact).
- [x] **W.R11** (landed 2026-10-06, both compilers): contextual
      `unsafe { … }` (statement position; the word stays a legal
      identifier), `ptr[T]` (born only from intrinsics — the
      "constructible only inside unsafe" law holds by
      construction; never comparable/printable; slots retire the
      slotwise Eq/Hash defaults), the closed intrinsic table
      (core: alloc/free/realloc/memcpy/memmove/memset/size_of/
      align_of/load/store/ptr_add/reinterpret; wasm: memory_size/
      memory_grow). table_size DEFERRED with a named refusal (the
      0xFC-prefixed opcode the writers lack; the table is
      kernel-internal — THIS is the remaining tail). Kernel grew
      k.memcpy/k.memmove/k.memset/k.realloc (§9 audit row; the
      boot audit list +4, both canaries re-pinned). The parse
      shape note: `intrinsics.core.alloc(x)` arrives as
      METHOD(alloc, recv = FIELD(core, PATH[intrinsics])) on both
      parsers — the interception normalizes. The self side rides
      Node.intr (checker sets, lower reads) + IrOp.MemSize/
      MemGrow; the lowering re-check must see the gate open
      (in_unsafe threads through Lower.ck). size_of over struct
      instances folds 8 on the self side first cut (the layouts
      registry read rides a later pass); scalars/ptr/pairs exact.
      type-system §19 (the table's law) + spec.md §2 (the window
      law) + §9 (the kernel growth row) landed with the surface.
      Pins: tests/lang/unsafe_test through BOTH runners (arena/
      memops/realloc/sizes/grow, wasmtime-verified), four diag
      fixtures (window, table, arity, ptr-eq) through both.
- [x] **W.R14** `fmt` layout law: braces always break, no width
      budget, no exceptions (spec/formatting.md §3). Both printers
      in one wave; the tree mass re-fmt'd (296 tracked files, 147
      re-flowed, every file at the fixpoint); fmttest's W.R2 fold
      row became braces_always_break; the battery's canonical-shape
      and if-expression rows re-pinned; the expression-position
      if/match/block gained the enclosing statement's depth (the
      sdepth field) so a breaking if-expression indents where it
      sits. LANDING EXPOSED A LATENT FIXPOINT BREAK THAT PREDATES
      R14: a comment stamped on the last line of a multi-line
      source statement trailed the joined one-line output, then
      moved on the re-parse — battery_native.rho had never been
      fmt-clean since it landed (outside gate leg 4's file set).
      The statement/tail/arm trailing drains are GONE on both
      printers: such a comment now leads the next statement,
      stable and consistent with the pinned comment law (a
      statement's comment leads; a field's may trail — the field
      and decl paths keep their drains). Canary byte-stable both
      sides (printer changes do not touch codegen). Conformance
      row FM-§3 + the // spec: formatting §3 anchor on
      tests/lang/match_test.
- [x] **W.R15** `fmt` closure path — §3.1 made exception-free.
      [landed 2026-10-06, both printers in one wave] The inline
      branch is DELETED: `block_inline_ok` / `ctrl_inline_ok` /
      `f_block_inline` lost their last caller on both `boot/src/
      fmt.c` and `libs/compiler/fmt/lib.rho` (net −53 lines of
      printer), and the closure body now prints through the R14
      block discipline — `sdepth`-carried, statements at the
      carrying statement's depth + 1, closing `}` at its depth,
      f_on_line comment drain on the header. ORDER followed as
      written: the goldens were hand-written FIRST and watched red
      on BOTH printers before any printer change (boot fmttest
      `closure_bodies_break (W.R15)` — 3 red rows incl. the
      depth-2 mis-indent proof; the self battery's canonical-shape
      + statement-shape rows — 2 red), then boot, then the mirror,
      then the tree re-fmt. THREE output-derived goldens were
      re-pinned from the law (battery_selfrun want / want3 / the
      verb-fixpoint row's canonical text — the TODO's own warning
      about stdout-captured goldens, one more than expected) plus
      the negative assertions: no one-line closure body, no `let`
      inline, no column-0 closing. Tree: 7 tracked files re-flowed
      (31 closure literals), both canaries byte-stable — the
      re-fmt'd canary SOURCE still builds to the pinned seed.wasm
      bytes (codegen is layout-independent, verified by building
      the fmt'd source and cmp'ing). Doc rows: formatting.md §3
      status + §3.1 closure sentence + §3.3 sentence dropped +
      §3.5 paragraph reduced to literals + §7.1 closed with the
      landing record; freeze-audit formatting.md §3 row; plan §6.1
      text; the `// spec: formatting §3` anchor on
      tests/lang/closure_lanes_test.rho (conformance map clean).
      Full verification: selftest 1917/0, suites 174/174, battery
      194/194, superdiff green, tok/ast/typarity green, gate legs
      2e + 4 green, whole-tree fixpoint sweep green.]
- [x] **W.D7** (landed 2026-10-06, D7a + D7b; the `never`
      keyword deferred to 0.2.3 with the A1 analysis recorded
      below). **D7a — the advisory channel**: boot gains
      diag_warn (rendered `<file>:<line>:<col>: warning: <msg>`,
      never counted, never an exit code; diag_set_warnings +
      `--no-warn` mutes); the self checker gains ck.warns +
      advise() (the bail twin that never refuses), BuildOut
      carries the lines, the request protocol's FLAGS:q mutes
      and the selfcli build verb prints
      `<path>: warning: <msg>` to stderr. Spec.md §2 gains the
      advisory law (the §10 diagnostic exemption covers them).
      **D7b — the two lints** (defined where the plan's
      parenthetical met the floor: both shapes COMPILE today, so
      both are advisories): string `'+='` (each append allocates
      — quadratic growth; the buffer accumulator advice) and a
      `let` binding named like a prelude variant
      (None/Some/Ok/Err — the bare name reads as a constructor
      to pattern readers; the payload-less match arm reading is
      already a hard error and cannot be a lint). Pins: boot
      diagtest warn_not_an_error + checktest
      advisories_warn_not_refuse; tests/lang/lints_test runs
      through BOTH runners with unchanged stdout/exit (the
      floor's proof that advisories refuse nothing).
      **`never` — deferred, not dropped**: the 0.1.0 divergence
      set is closed and panic-only (type-system §17); the only
      power a `never` keyword adds is the annotated diverging
      helper (`fn die() -> never` whose call unifies with
      anything) — a type-system unification change, and `-> never`
      parses today as a user type named `never`, so the A1
      additive law cannot guarantee it breaks nothing. It rides
      0.2.3's traits wave, which touches §17 anyway.
- [x] **W.R3** Escape analysis / frame-slot allocation (A4, M9:
      0 heap allocations for a non-escaping aggregate). Self-side
      first, floor as judge, then synchronize boot (plan §10).
      CUT 1 LANDED 2026-10-06 (self-side): the `escape` IR pass
      (pipeline position: after concat) scalar-replaces same-block
      never-escaping scalar aggregates. A candidate is the dst of
      a k.alloc of at most 64 bytes whose EVERY use sits in its
      defining block and is one of Load(base), Store(base, clean
      value), Release, or Retain (the scope's +1 alias copies,
      resolved to a fixpoint — they are the same block of memory).
      The rewrite drops the alloc, its stores, its loads, and
      every retain/release of the aggregate; each load is
      substituted by the value its lane's most recent store
      parked (or the zero a zero-fresh block would have read).
      Everything else is sound by rejection: a use in another
      block (terminators included), a call/CallFn argument, a
      load whose dst feeds a CallFn arg (the emission types those
      lanes off the register — defect 82's law), managed fields
      (a store at offset 8 is the walker stamp), an F32 zero-
      fresh load (no honest immediate shape), a store INTO
      another block, aggregates over 64 bytes. Pin: the battery
      row on driver.dump_ir(path, "escape") — the probe's dump
      carries `bin add 1, 2` and no k.alloc (the bin-add row is
      the vacuous-pass guard: a loaderror dump matches neither);
      the escaping twin keeps `call @k.alloc(24)`. 12 edge probes
      verified under wasm-validate + wasmtime: loop-carried,
      returned, closure-captured, stored-into-aggregate, 68-byte,
      managed-field, CallFn-arg-fed, and if-block uses all keep
      their blocks and behavior; the alias (let q = p) and
      mutation-then-read shapes eliminate and behave (exit 3/82).
      PIN LESSON: the WAT renders kernel CALL SITES by index
      (`call 7`) — names appear only on fn definitions, so a
      WAT-substring pin on "k.alloc" matches the installed
      kernel fn, never the call; the IR dump is the judge (the
      first-draft WAT pin failed exactly there). CUT 2 LANDED
      2026-10-06 (self-side, cross-block store-to-load
      forwarding): a load in ANOTHER block substitutes when
      every store that may be its last parked the SAME value —
      the IR is SSA, so a store in a load's singleton may-set
      ran on every path to the load and its value reg is
      defined there. A forward may-set dataflow over the CFG
      (sparse state: only stored lanes carry entries; a strong
      update at each store; an unset predecessor contributes
      the -1 zero-fresh sentinel; sets grow monotonically so
      the sweeps terminate) answers every load site; the
      decision substitutes a singleton's parked Val (or 0 for
      the all-zero answer) and rejects the candidate on any
      mixed set (a loop-carried store, a branch phi, a
      zero-read mixed with stores). Loads/stores/releases may
      now sit in ANY block, and the alias fixpoint accepts a
      retain in ANY block (the generator borrows per use-block:
      every cross-block read rides a fresh retain alias — the
      whole retain/release bracket family drops together,
      RC-neutral). The rewrite substitutes function-wide
      (UNCONDITIONALLY per block: a consumer of a forwarded
      load may sit in a block that drops nothing), and load
      chains resolve to a fixpoint before the walk. Pins: the
      battery's two cut-2 rows (frees: loop-invariant,
      if-branch, nested-loop shapes drop every k.alloc + a
      self_run value check; keeps: loop-carried store,
      branch-phi stores, the call-argument escape keep their
      blocks + a self_run value check) — probe-verified under
      wasm-validate + wasmtime first (7 probes, exits 5/7/29/4/
      10/9/1). Corpus: suites 174/174, superdiff 172/0/2,
      battery 203/203 + the two rows, selftest 2052/0; the
      self canary BYTE-STABLE (no cross-block shape in it);
      the self-hosted module +9.8KiB (the pass's own code
      outweighs the corpus's eliminations — the analysis is
      compile-time only). PERF LAW LEARNED: the first dense
      draft (cands×128 keys per block per sweep) exhausted the
      interpreter's per-row budget on the eq/hash battery rows
      (4 rows "instruction budget exhausted") — the sparse
      state is not an optimization but a CORRECTNESS-OF-LANDING
      requirement; also `Option[u32] as i32` silently yields
      the enum TAG (Some=1) — every successor resolved to
      block 1 and the dataflow looked dead; `.get(i).get()` is
      the law. BOOT SYNC LANDED 2026-10-06 (W.R3 cut 3, the
      frame-slot emitter): a let of an all-single-slot-scalar
      struct literal (1..8 fields, no generics — a tyvar field
      rejects) whose name is declared EXACTLY ONCE fn-wide
      (params, lets, patterns, closure params, for-binders — no
      rebind, no shadow) and whose every later mention is a
      field read or a field store gets Node.no_alloc; the
      emitter parks each field in its own wasm local (the
      literal's omitted fields read 0 — locals zero-init),
      reads are local.get, stores local.set, and the ref slot
      stays unused (an all-scalar struct is not rc — no retain/
      release traffic anywhere). BOOT IS STRONGER THAN SELF
      HERE BY CONSTRUCTION: wasm locals are fn-scoped and
      MUTABLE, so the loop-carried read-modify-write and the
      branch-phi pair eliminate too (self's SSA pass needs a
      phi and rejects them) — the free set differs by design,
      behavior is identical. CLOSURES: every mention inside a
      closure body rejects (a capture copies the reference; a
      temp has nothing to copy — the field form inside a
      closure is a read of the CAPTURED copy, so the walk
      carries a closure depth and fs_field_of_cand refuses
      inside it); a closure's own lets run their own pass.
      Pins: checktest frame_slot_check_free (4 frees incl. the
      loop-RMW + branch-phi shapes, exits 5/7/4/10; 5 keeps —
      call argument, closure capture, shadowing let,
      string-field, whole-value Eq — alloc call sites stay,
      exits 9/5/7/3/1; the detector counts `call <alloc-idx>'
      inside main's WAT body via --emit-wat, the awk's substr
      offset law: `(func ` is SIX chars). DEBUG LESSONS: the
      struct-lit decl rides Sem.item (ty.app.decl is
      annotation-only — the emitter's own law); pattern nodes
      are a SEPARATE union family (u.pat_var.pats/fpats,
      u.pat_struct.fpats, u.name — walking them as u.elems
      SIGBUSes); APUSH arrays carry their length in a header —
      a parallel manual count must be set to ALEN after each
      push. Corpus: suites 174/174, battery 205/205,
      superdiff 172/0/2, selftest 2079/0; canaries byte-stable
      both sides. W.R3 CLOSED on both compilers (M9: 0 heap
      allocations for a non-escaping aggregate — same-block,
      cross-block, and on boot loop-carried/phi shapes).
- [x] **W.R4** On-demand emission (M4). CUT 1 LANDED 2026-10-06
      (both compilers): the kernel's f64 TEXT family installs only
      when a float flowed — the bn_* bignum six, k.fmt_f64_digits
      (+ its sprint twin), k.print_f64/k.sprint_f64, k.sprint_bits,
      k.sprint_f64_fix, and the k.fnv_f32/f64 hash lanes: 14 fns.
      The pre-passes differ by side honestly: boot records
      float-ness at sem_set (every float-typed VALUE flows through
      it) + a decl-surface scan (const/static/fn-signature/field/
      payload types — the paths a table resolution reaches without
      sem_set); self scans the IR (float lanes on params/locals/
      ret/regs, float-typed Cast/Load/Store, F64v immediates —
      exact over what the kernel serves). Measured: the §14 float-
      free probe drops 6195 -> 3440 wat lines, f64-family 1946 ->
      3 (~0.09%, M4's <2% met). kerneltest row
      f64_family_on_demand pins the count (14) + the absence; boot
      canary re-pinned (the kernel shrank). CUT 2 LANDED 2026-10-06
      (T2, the user-type walker half, boot-only — the mirror was
      already lazy: it registers cmp steps at its == lowering
      sites): the == admission records struct operands in
      cmp_demand (the one path that never marked — Option args,
      enum payload graphs, and hash receivers always did), and the
      step prescan seeds demand-ONLY (struct_has_nonscalar
      deleted; the fixpoint closure for demanded children stays).
      A never-compared, never-hashed struct emits NO k.cmp/k.hash
      walkers — measured on the probe: 2 fns / 105 wat lines /
      217 bytes gone; a scalar-only compared struct may carry an
      unreferenced step (decl-level demand is instance-blind —
      bounded by actual == use, the same shape as the mirror's
      lowering-site registration). Pin: checktest
      cmp_steps_on_demand (absent unused / present compared /
      present hashed, via -g names). Canary re-pinned (emission
      change). R4 CLOSED — M4's surface is on-demand end to end.
- [x] **W.R5** Bounds-check elimination on checker-proven cases
      (A4, M3; unproven ⇒ check stays; dedicated fuzz row).
      CUT 1 LANDED 2026-10-06 (both compilers): the for-desugar's
      OWN generated `seq[i]` access drops its check — the proof is
      by construction (the loop guard i < hi, the snapshot
      hi = len(seq), and rho slices being fixed-length make the
      access safe for the whole loop; the sequence rides an
      immutable temp, so rebinding the name cannot shrink it).
      Node.no_bcheck (boot ast.h + self parse Node) is set only by
      the desugar; the emitters skip exactly that check. Pins: boot
      checktest for_access_check_free (grep the MODULE BYTES —
      the trap message pools into the data segment iff a check
      exists; the WAT renders data as a note) + the self battery
      twin; for_test green under both runners; superdiff green.
      CUT 2 LANDED 2026-10-06 (both compilers, the `while i <
      len(s)` dataflow): a guard of exactly `i < len(s)` — the
      CALL form of len over a single-segment binding — proves
      `s[i]` for the iteration prefix before any write to i or
      rebinding of s; the checker marks Node.no_bcheck and the
      emitters skip exactly that check. The proof's soundness
      shape: the same-type law forces i to usize (non-negative by
      the type), slices/strings are fixed-length values, only a
      let/assign rebinds a local, and writes AFTER an access are
      fine (the guard re-proves before every iteration). A
      shadowing `let` counts as a write; exclusive branches union
      their writes; closure and defer bodies never execute under
      the guard and are not descended into; the signed idiom
      (`i < len(s) as i32`) is deliberately NOT provable (a
      negative i slips that guard) and the METHOD form `s.len()`
      proves nothing (it may be a user len with a signed count)
      — both keep their checks on both compilers. Pins: boot
      checktest while_guard_check_free (drop/keep × write-order,
      if-branch, shadow, signed idiom; red-first honored — 9 red
      rows on the pre-change binary) + while_guard_fuzz (the
      dedicated fuzz row: 120 random guard-loop programs built as
      semantic twins — `len(s)` vs `len(s) + 0`, the +0 defeating
      the syntactic matcher so its build keeps every check —
      stdout+exit must match; an unsound elimination diverges);
      the self battery's cut-2 row (5 probes through the self
      compiler's own build_full). Canary byte-stable (the canary
      has no guarded manual access). CUT 3 LANDED 2026-10-06
      (both compilers, the signed idiom): a guard of exactly
      `i < len(s) as <signed int>` proves `s[i]` for the
      iteration prefix when the sign of i is an inductive
      property of the binding — the anchor is the nearest
      preceding `let i = <non-negative literal>` in the same
      block, writes between anchor and while may only reset to
      non-negative literals, and the body writes i at most once
      per iteration as exactly `i = i + 1` / `i += 1`, never
      from inside a nested loop or a defer. THE WRAP LAW is why
      the discipline is this tight: integers are two's
      complement and WRAP, so `i = i + C` preserves i >= 0 only
      when it cannot wrap — the guard pins i <= MAX-1 before
      each iteration, so one +1 is wrap-free (a +C with C > 1,
      or an unbounded-multiplicity write, could wrap negative
      and slip the next guard). The range side is modular:
      len(s) as <W-bit signed> >= 0 implies i < (len mod 2^W)
      <= len, so the proof holds for every signed width. The
      proof runs as a block-level pass at the end of the
      block's check (boot ck_block; self check_block_scope +
      block_ty — the only two funnels) because the anchor and
      the write region belong to the enclosing block; writes
      are tracked BY NAME (closures capture by value — never
      descended into; name confusion only refuses, never
      forges). Cut 2's p5 pin and the battery twin FLIPPED free
      with this cut (their "signed keeps its check" rows were
      pinning cut 2's own limitation). Pins: checktest
      while_signed_check_free (3 free rows incl. the pre-loop
      const reset and the if-branch access; 7 keep rows:
      negative init, +2 step, nested-loop write, deferred
      write, body shadow, accumulating pre-loop write,
      write-first order) + while_signed_guard_fuzz (120 signed
      twins: `len(s) as i32` vs `len(s) as i32 + 0` — the +0
      makes the rhs a binop so the matcher refuses; stdout+exit
      must match); the self battery's cut-3 row (10 probes
      through build_full + a self_run behavior check). Corpus
      impact: the 98 signed sites across tests/std/libs all
      drop their checks; suites 174/174, superdiff 172/0/2,
      battery 197/197, selftest 1957/0. CUT 4 LANDED 2026-10-06
      (both compilers, the snapshot form): `let n = len(s); ...
      while i < n { s[i] }` proves exactly what the call form
      proves when (a) the snapshot is an IMMUTABLE let whose
      init is the builtin len call form over a single-segment
      binding (the shape IS the usize proof — no sign induction
      rides this form; the same-type law forces i to usize),
      (b) nothing between the snapshot and the while rebinds
      the measured binding or shadows the snapshot name (a
      region scan — content writes `s[i] = x` and field writes
      never rebind a local; defers conservatively included;
      closures never descended into), and (c) inside the body
      the cut-2 order rule holds with the snapshot name added
      to the poison set (a shadow of n stops the name from
      naming the snapshot). The resolution runs in the same
      block-level pass as cut 3 (the nearest preceding let of n
      in the block). Pins: checktest while_snapshot_check_free
      (2 free rows incl. intervening harmless lets; 6 keep
      rows: mut snapshot, len+0 init, base shadow between, base
      reassign, body shadow of n, write-first order) +
      while_snapshot_guard_fuzz (120 snapshot twins: `let n =
      len(s)` vs `let n = len(s) + 0` — the binop init defeats
      the matcher); the self battery's cut-4 row (8 probes + a
      self_run behavior check). Corpus impact: the 33 snapshot
      sites drop their checks. Selftest 1975/0. CUT 5 LANDED
      2026-10-06 (both compilers, the if-guard form): `if i <
      len(t) [as <signed>]` proves t[i] in the condition's
      REMAINING conjuncts and the then-branch. The usize call
      form needs no induction (the same-type law makes the type
      the sign proof) and proves at every block's own top-level
      ifs; the signed cast form rides a validated sign induction
      of an enclosing while on the same name — and the sign
      source GENERALIZED: entering ANY strict `<` body pins a
      signed lhs <= MAX-1 whatever the rhs evaluates to (a
      signed strict less-than always does), so the method form
      `while i < v.len()` validates the same anchor/region/body
      discipline (the corpus shape: `let mut i = 0; while i <
      v.len() { if i < len(ps) as i32 { ps[i] } i = i + 1; }`).
      An && chain admits the len guard as its FIRST conjunct
      (short-circuit proves the rest); else branches prove
      nothing (else-if chains test their own guards); the
      then-branch marking rides the shared order-rule walk with
      defect 86's pattern-poison law. The mirror reads the
      comparison's domain off the anchor let (ty_ann, else the
      literal's i32 default) — the same-type law pins the
      guard's operands together and the region scan refuses
      every shadow between. Pins: checktest if_guard_check_free
      (4 free rows: corpus shape, conjunct, usize direct,
      else-if chain; 8 keep rows: no anchor, region write, +2
      step, write-first in the branch, base rebind, second
      conjunct, nested-loop write, else-branch access) +
      if_guard_fuzz (120 twins: `if i < len(p) as i32` vs `... +
      0`, p often SHORTER than s so the guard genuinely guards);
      the self battery's two cut-5 rows (the frees + run check;
      the keep family — split after the one-row budget trap: 14
      in-process builds exhausted a single block's interpreter
      budget). Corpus impact: the 7 if-guard sites (tyutil ×3,
      check/lib ×3, ir/lower ×1) drop their checks; the
      self-hosted module shrank 70 bytes. Selftest 2015/0,
      battery 201/201. CUT 6 LANDED 2026-10-06 (both compilers,
      M3's closer — the const-width window): a binding whose
      slice/string value has a CHECKER-KNOWN length —
      make(T, N-literal, fill), a slice literal, a string
      literal (cooked length; self reads len(sval), boot slen)
      — proves every CONSTANT-index access x[C] with C < N for
      as long as the name points at that value. Slices/strings
      are fixed-length values (content writes never resize),
      only a let/assign/pattern-bind rebinds a name (defect
      86's law), and the index literal is non-negative by
      construction (`-` is unary). One forward sweep per block
      (ck_block / check_block_scope + block_ty) registers the
      block's own top-level lets in declaration order and marks
      accesses until each name is rebound; a rebind of an
      already-tracked name only poisons (the by-name walk
      cannot tell generations apart — a same-scope rebind is
      illegal rho anyway, a nested-block shadow keeps its
      checks); closures are never descended into; STORES share
      the load path's law (emit_index_store_target /
      low_index_store skip exactly the proved check); the arm
      pattern poisons via the defect-86 binder walk (a pattern
      binding the tracked name with a SHORTER value keeps the
      check and genuinely traps). Pins: checktest
      const_width_check_free (7 free rows: make load,
      slice-literal, string-literal byte access, store,
      intervening harmless lets, nested if/while, content
      write; 7 keep rows: index==width, assign rebind,
      nested-block shadow, variable index, dynamic count, param
      access, pattern-bind of the tracked name) +
      const_width_fuzz (120 twin rounds: make([]i32, W, F) vs
      make([]i32, W+0, F) — the binop count defeats the matcher,
      indices sometimes OOB so an unsound window diverges); the
      self battery's two cut-6 rows (frees + a run check;
      keeps + the pattern-shadow trap through self_run:
      proc_exit 101, message on stderr — the panic helper
      COMPLETES a run, never a wasm trap). Corpus impact: the
      canary's three buf[C] sites drop their checks (seed.wasm
      17953→17876B, refreshed per the 2f law); the self-hosted
      module grew ~8.2KiB (the sweep's own code outweighs the
      corpus's eliminated checks). Selftest 2052/0, suites
      174/174, superdiff 172/0/2, battery 68/68 in
      battery_selfrun. M3 COMPLETE — W.R5 CLOSES: cuts 1–6
      (for-desugar, while len-guard, signed idiom, snapshot,
      if-guard, const-width window) all landed on both
      compilers with dedicated fuzz rows; the unproven-access
      law held throughout (every keep row still checks).

## W.2 — registered, later releases (not 0.2.1; mirrors plan §2.2–§2.5)

- [x] **W.R16** THE INDEX/`LEN` UNIFICATION TO `usize` — the first
      item of the 0.2.x line (recorded 2026-10-07, plan §2.2, D35:
      the one gap whose cost grows with every wave that touches an
      index). The tree is already ~80% there, so this is three
      A2-safe steps plus one breaking step that does NOT belong here:
      (1) THE LAW — `spec/type-system.md` gains a section: `len`
      returns `usize`, an index / slice bound / `make` count is
      `usize`, integer widths never mix implicitly (§1 and §3 already
      imply it; today type-system.md says neither — it has zero
      `usize` and zero `index`). (2) SPEND THE CASTS — the ~1007
      `as i32` (71 files, almost all `len(x) as i32`) go away and
      counters become `usize`; behavior-neutral (`len` is already
      `usize`, the cast only re-widened), bytes move, both canaries
      re-pin. (3) ALIGN THE COMPILERS — boot's `ty_is_int` accepts
      every integer width, self accepts `i32|usize` (a real parity
      gap: `xs[i64var]` compiles on boot, is refused by self — no
      portmap skip covers it), and slice bounds carry NO check on
      either (`xs[true..false]` compiles). Boot is not wired to the
      driver here and self is not run in the same tree as an active
      gate (the one-tree-one-writer law), so the gap is read from
      source, not probed. (4) TIGHTENING — index demands `usize`
      exactly, slice bounds included — IS FORBIDDEN inside 0.2.x: it
      adds a refusal, which §0.2 bans (A1 admits new token sequences,
      A2 admits new compiling programs, neither admits "this used to
      compile"). It is the single breaking window of the 0.3.0 native
      wave, where `xs[i64var]` is an out-of-bounds read. Until then
      every non-`usize` index keeps its runtime check (bounds-check
      elision only covers the proven forms), so no step here is a
      soundness hole — step 4 buys compile-time diagnostics.
      [steps 1+3 landed 2026-10-07, session 14: §20 is the law
      section (the usize currency, the every-width transitional
      ride, the i64-checks-in-its-own-lane rule, the two
      historical acceptances with their 0.3.0 removal clause) +
      the §11 map row T20. Step 3 probed BEFORE writing (the
      register's read-from-source account understated it): the
      gap was worse than a diagnostic divergence — DEFECT 93,
      boot's checker accepted i64/u64 indices (and float string
      indices / float slice bounds) that the EMITTER fed into an
      i32 local: the build succeeded and produced an INVALID
      module (local.set type mismatch), `rho run` exited 20 with
      nothing; self emitted the same invalid module for the
      unchecked float bounds. Fix, both compilers: the index
      site materializes onto the i32 lane WITH the check in the
      value's own domain — the i64 lane checks idx >= zext(len)
      in i64 FIRST, then wraps (2^32+k traps, never silently
      reads xs[k]); floats saturate (trunc_sat, defect 57's
      law); narrow lanes pass their bits. Slice bounds: either
      bound on the i64 lane takes the whole window into the i64
      domain (both bounds zext'd, the two unsigned guards in
      i64, then wrap for slice_copy) — the all-i32 fast path is
      BYTE-IDENTICAL (allocation order preserved: idx, then
      len), both canaries stable, no re-pin needed. Self's
      checker widens to every integer width on a slice receiver
      (`index needs usize, got '<t>'` — the aligned text; was
      "an index needs i32"), keeps boot's string-receiver
      acceptance (any lane; the 0.3.0 tightening removes it on
      both), and the site wants are now usize on BOTH (self's
      was i32 — `xs[3000000000]` and `make([]u8, 3000000000)`
      compiled on boot and refused on self; make's count want
      aligned the same way, the i32|usize acceptance itself was
      already the 2026-10-05 law). Pins: lang/index_lanes (the
      width matrix + i64 store + float bounds + the string
      float, goldens hand-verified under wasmtime BOTH sides),
      lang/index_lanes_trap (THE 2^32+1 trap), lang/
      index_usize_lit (the usize-literal want), lang/slice_lanes
      + slice_lanes_trap (i64/u64 windows + the huge-hi trap),
      diag/index_bool (the aligned refusal). Verified:
      selftest 2096/0, suites 188/188, superdiff 184/0/4, both
      canaries byte-stable, conformance no-empty-rows. FOUND,
      NOT FIXED HERE (defect 94, OPEN): the negated literal
      under an UNSIGNED want — boot wraps-accepts (`xs[-1]`
      compiles, traps 101; `let x: u8 = -1` gives 255) while
      self refuses ("does not fit 'usize'") — ck_int_fits's
      unsigned arm ignores the negated flag; a literal-law
      divergence that predates and exceeds the index site (the
      comptime_width fuzz never generates it). Step 2 (spend
      the casts) remains OPEN.]
      [defect 94 CLOSED 2026-10-10, in two halves. THE LET HALF
      closed first, unmarked: params/neg_unsigned_test pins the
      wrap-accept on BOTH compilers (255/65534/4294967293/
      18446744073709551615, the fold and the runtime let reading
      the same lane value) — the divergence the defect filed no
      longer exists; the wrap IS the law there (the annotated let
      is the unary-minus OPERATOR over an adapted literal, §4's
      wrap, and syntax §2.2 law 3 names it). THE SITE HALF closed
      by the session-31 slice: the index and slice-bound
      positions REFUSE the negated bare literal — "a negated
      literal cannot be 'usize'" at ND_INDEX/ND_SLICE's head,
      both compilers, byte-agreed (the shapes had converged on
      wrap-accept + runtime OOB, worse than either filed side:
      xs[-1] read/wrote at 4294967295, xs[0..-1] sliced to a
      wrapped-hi trap). Pins: diag/index_neg_unsigned +
      string_index_neg_unsigned + array_index_neg_unsigned +
      slice_bound_neg_unsigned (the array lane's message moved
      off the comptime text to law 3's), checktest's six white-
      box rows (incl. the suffixed -1i32 keeping law 1's lane),
      battery_selfrun's law-3 row (five lanes + the suffixed
      twin through build_full). Spec: syntax §2.2 law 3's site
      list corrected (a range's bound, an index, a slice bound;
      make's count keeps §20's i32 lane and never refuses),
      type-system §20 names the refusal.]
      [step 2 landed 2026-10-07, session 14 (same day): the
      honest inventory first — 303 true len-casts in the tree
      (the register's ~1007 was ALL as-i32 including 1062 real
      truncations that STAY); 172 spent across tests/std/
      libs/compiler-minus-native (41+29+102), 111 kept as
      documented boundary domains + ~20 in native/ for the
      native session. THE DOMAIN LAW the landing taught: a
      len-cast is spendable ONLY when every consumer of the
      value goes usize with it — forward-walk counters (the
      `let mut i = 0; while i < len(` idiom) annotate clean,
      but (a) BACKWARD-SCAN SENTINELS are i32-correct and the
      strip alone BREAKS them: modsys dir_of's `i = n - 1;
      while i >= 0` under usize is `0 >= 0` always-true and
      wraps to a huge index — every self-compile panicked
      until read back (restored, with stem_of's twin); (b) the
      additive law pins the STD/PRELUDE APIs at i32 — utf8.
      step's `at`, Vec's `n` field + `get(i32)`/`set(i32)`,
      Map's `count`, json Parser's `at`, Rd's `pos`, and the
      kernel calls (str_from_bytes, io_write) — so their
      feeding casts STAY until the 0.3.0 window; (c) fmt/
      fmtd's digit engine is i32-dense (take/drop params,
      9-pad arithmetic) — kept wholesale; (d) lex's cursor/
      span plumbing rides the i32 at-domain (punct_kind,
      scan_escape, NumEat) except the self-contained float
      digit walk. Internals that DID go usize: runner's
      take/drop/sorted_names/str_contains/scan_test_blocks/
      pin_i32/find_ch + the -1 sentinels restructured to
      seen-flags, lower's sub_str + the fmt-string walk,
      selfcli's request parse + drop_ext, driver's arg walk +
      dump escapes + fmt_file_out (Result[usize]), comptime's
      --set walks, irgen's push_b/ext_import_of, modsys's
      forward walks, pexpr's line_starts walk, Map.rehash +
      the keys/each loops, time's parse_rfc3339 cursor,
      wasm's put_name/hex walks. TOOLING LAW (twice bitten):
      the strip pass had NO string-literal awareness — 37
      casts inside battery/fixture EMBEDDED SOURCES were
      stripped (the embedded programs then refused to compile
      at battery runtime); every one restored. A tree-wide
      text edit in rho needs a lexer-aware rewriter, not
      find/replace. OUTPUT-NEUTRAL BY CONSTRUCTION: both
      canaries byte-STABLE through the whole landing (the
      register's "bytes move, both canaries re-pin" was the
      prediction — the self compiler's emitted bytes for the
      seed are algorithm-determined, and the cast spend
      changes the compiler's own source, not its emission
      rules; no re-pin was needed). Verified: selftest 2096/0,
      suites 188/188, battery + superdiff green, fmt fixpoint
      on every touched file.]
- [x] **W.next (0.2.2)** std productivity wave (Vec/Map API +
      private fields, ByteBuf, sort/binary_search/parse/to_text,
      fold/map/filter, std.fs/process/encoding/hash, std.wasi
      completion) — plan §2.2 governs. **W.R16 rides FIRST**, ahead of
      every std item: the std packages are where the casts and the
      counters live. [CLOSED 2026-10-07 evening, session 15: the
      KERNEL wave lands as slices H/I/J over the EXTERN route
      (R10's surface — no new kernel tails, canaries never moved):
      std.fs (metadata/exists/is_dir/is_file/size, mkdir/rename/
      remove_file/remove_dir/remove, read_dir with the cookie
      pagination loop, append_file, seek/tell), std.process
      (args/environ/getenv/exit/stdio consts; the deterministic
      EMPTY shims interpreted, real under external runtimes),
      std.wasi (fd_stat/fd_size/poll_read over fdstat/filestat/
      poll_oneoff; ONE extern owner per syscall name — time owns
      the clock, rand owns entropy, process owns argv/env, fs owns
      the path set). Both interpreted hosts grew the syscall
      shims: boot's interp.c (wasmtime-layout tight-packed dirents,
      the rewind law — fdopendir inherits the dirfd's read-ahead
      position and the cookie skip compounds without it, caught by
      fs3's 200-file pagination pin) and the self runner's VFS
      (directories with fd-stable node indices, subtree rename,
      implicit top-down ancestors). New laws the wave taught: the
      errno folds use WASI's own table (Err texts agree across
      runtimes), the host-out ALIGNMENT law (u64 out-pointers
      round to 8 — wasmtime refuses unaligned), the portable
      append idiom (seek END precedes the write; fdflags APPEND is
      not honored uniformly — wasmtime writes at 0). Defects 101
      ('{:x}' in a float-free module emitted an invalid module —
      sprint_bits wrongly parked behind the float gate) and 102
      (walkers hardcoded tyidx 2 under extern-shifted type tables
      — invalid modules, KIds.walker_type) filed and closed
      same-session. Pins: tests/std/{fs,fs2,fs3,process,
      process_exit,wasi} + tests/print/fmt_base_nofloat; every
      std file verified IDENTICAL under the self compiler's own
      binary (fs/process/wasi rows ride RHO_FUEL above the self
      interpreter's per-run instruction ceiling — the known
      self-infra limit, the props/props2 law); tools/fs_crossrt.sh
      pins boot-vs-wasmtime agreement as the gate's 6c leg.
      0.2.2 is COMPLETE per plan §2.2 — the release tag rides the
      next session's hygiene pass.]
- [ ] **W.next (0.2.3)** the big three: fixed ABI (§3, D29–D34),
      threads + capability gating (§4), traits/resources/Drop/
      Default/marker traits/derive (§5), `Clone` (moved here from the
      register: §3.4 keeps the ABI free of a generic deep copy and
      D11's vtable pointer is user-registered, so `Clone` is not an
      ABI dependency — but shipping `Drop` without it leaves every
      copy site hand-written), method-level type parameters (already
      promised by freeze-audit.md for the generic-`E` tail of
      `ok_or`; associated types sit on it), `become` + Iterator,
      intrinsics.v128 (intrinsics.native moved to 0.3.0, D6) —
      plan §2.3 governs. Expanded into slices 2026-10-07 evening
      (the working protocol's expand-before-start law); order is
      smallest-unblock-first. The ladder is `W.0.2.3a`–`j`, and its
      second slot is **tuples** — the 0.4.0 register's item 1, pulled
      forward (plan §2.3, D35):
- [x] **W.0.2.3a** method-level type parameters, both compilers.
      [landed 2026-10-07 night: boot's graft law prepends the
      owner's parameters before the method's own (shadowing
      refused, targeted text both compilers); the method-call
      unify law mirrors the free-fn path (arg_matches types, unify
      decides — a tvar want binds instead of rejecting); self's
      method-call loop gained the free-fn inference (pt_is_var
      bind + unify_into) with receiver-first owner binding and
      BOUND-only ret substitution, instantiate_with slices the
      bare receiver to the OWNER's count, and the lowering's
      registry key grew the method's own args (rebuilt by the
      same inference — the checker/lowering drift the first cut
      hit). The impl-method dedup: an impl method's f.gparams
      carry the IMPL's graft — own-parameter counting excludes
      owner names or the registry key doubles and every impl
      method's instance goes missing (superdiff caught it live:
      collections_test's Vec.to_str). The unbound refusal fires
      only in the CHECK phase (emit_ladder gate — the lowering's
      re-walk re-resolves with an empty cur_gps and must not
      refuse). Prelude ok_or/ok_or_else grew [E]; both canaries
      re-pinned same-commit. Pins: method_gparams_test (incl. the
      template-body E=T pass-through) + diag shadow/unbound, all
      green under BOTH runners; superdiff 206 pass with the three
      PRE-EXISTING kernel-wave native failures (see the open
      superdiff tail below) — zero new. Spec: type-system §21,
      syntax's method paragraph, freeze-audit entry.]
      The grafting law change: an owner method's own `[E]` rides
      BESIDE the owner's grafted params (owner's first, own
      appended; a method param may not shadow the owner's —
      refusal), the bare receiver still defaults to the owner
      instance over the owner's vars only, call sites infer E from
      the arguments (boot's unify path already threads it once
      gparams carry both; self's method-call loop gains the
      unify_into treatment the free-fn path has, and
      instantiate_with must slice self's instance to the owner's
      count). Impl-methods keep today's refusal (own gparams on
      an impl method — separate slice if a consumer appears).
      Prelude: `ok_or`/`ok_or_else` grow the generic E (the
      freeze-audit promise); prelude growth re-pins BOTH canaries
      in the same commit. Spec: type-system §12's parenthetical
      becomes the landed law + a §21 method-gparams section;
      syntax.md's method paragraph gains the `[E]` form. Pins:
      tests/lang/method_gparams_test (owner+own mix over Option
      and a struct owner, E from arg, E in ret) + diag rows
      (shadow refusal, cannot-infer refusal).
- [x] **W.0.2.3b** TUPLES — the register's item 1, PULLED FORWARD
      (2026-10-07 evening, plan §2.3 + D35; §2.5 #1 now points here).
      **WHY IT SITS HERE AND NOT IN 0.4.0**: (a) it has NO
      prerequisite and needs no pin reopened — it is pure **A2**, so
      zero existing program changes, which means it can land BEFORE
      the two migration-heavy slices below (the ABI header layout and
      the counting-law amendment) instead of after them; (b) it is the
      HEAD of the 0.4.0 chain — tuples → `#[repr(C)]` by-value →
      `dyn` — so delaying it delays the item that needs a T1
      revision; (c) the friction is DAILY and is already visible in
      the landed 0.2.2 API: `Map` has `keys()` and **no `entries()`**,
      because an entry IS a `(K, V)` pair, and (d) `W.0.2.3i`'s
      Iterator protocol is pair-shaped throughout (`next() ->
      Option[(K, V)]`, `zip`/`enumerate` yielding `(i, T)`) — an
      Iterator without tuples is a protocol bolted onto parallel
      iteration.
      NOT a value-model change: multi-field inline values already
      exist as enum payload slots (`type-system.md §15`: "tag, then
      payload slots"), so this needs a TYPE IDENTITY (Eq/Hash/Show
      slotwise defaults ride §15 unchanged; `Ord` stays
      non-derived on D27), generics, walker demand (R4/T2's registry
      already carries user-type walkers), and the tuple literal as a
      new expression kind.
      **DECISIONS — SETTLED 2026-10-08 night (session 18), spec
      written before the first line of code** (each was a spec
      question, not an implementation detail):
      1. ELEMENT ACCESS: **`t.0`** — a non-negative integer after
         the dot, a new postfix grammar form (an identifier stays
         the only field/method name form, so `x.0` on a non-tuple
         is a compile error, never a field lookup; `t[0]` was
         rejected — it collides with slice indexing).
      2. DESTRUCTURING + PATTERNS: **both** — `let (a, b) = t;`
         (irrefutable pattern required; per-binder `mut`, whole-head
         `let mut (…)` does not parse; annotation form legal) and
         tuple patterns in match arms, nesting inside variant
         payloads and struct-pattern fields; exhaustiveness for a
         tuple scrutinee = `_` or one irrefutable tuple-pattern arm
         (the struct law).
      3. `(e)` DISAMBIGUATION: `(T,)` / `(e,)` trailing comma is
         the 1-tuple; `()` never parses (the unit is unnameable);
         `(T)`/`(e)` without a comma is the parenthesized form (a
         bare type is written alone — there is no parenthesized
         type).
      4. COMPTIME: **refuses BY NAME** — `a tuple literal is not a
         comptime value` (the fold pass substitutes Const nodes
         only; folding may arrive later as an additive change).
      5. FMT/DUMP: one-line literal law (formatting §5.1b) —
         `(a, b)` no trailing comma, EXCEPT the 1-tuple keeps
         `(a,)`; same law in patterns and type printing; both
         printers byte-identical.
      6. WHERE THE CODE LIVES: boot's row engine (emit_enum.c —
         the payload-lane layer IS the tag-less tuple row); the
         SELF side in NEW files `parse/tuple.rho` + `check/
         tuple.rho` (the file-size law — check/lib.rho and
         ir/lower.rho stay unwed).
      Spec: type-system §22 + syntax §3/§5/§6.2/§7 + formatting
      §5.1b + freeze-audit entry (landed docs-first, the decisions
      commit).
      PINS (both compilers, mandatory before the checkbox flips):
      parse/print/dump/type round-trips for every shape above, the
      four operator-trait defaults (`==`/`hash`/`{}`/no `Ord`),
      walker-on-demand (a tuple in a float-free, never-compared module
      emits no k.walk), a comptime row, the refusal rows, and
      `portmap` registration. **BOTH canaries re-pin in the landing
      commit** (emission changes).
- [x] **W.0.2.3c** ARRAY TYPES `[N]T` — a language gap found by
      the 2026-10-07 review, **NOT a register item** (no version ever
      carried it) and, on the evidence, the most load-bearing
      aggregate feature still missing. [landed 2026-10-08 (session
      19), docs-first then both compilers in one commit: the type
      `[T; N]` (N a comptime integer literal, u32, >=1; named
      lengths and `[T; 0]` refuse by name), the list literal typed
      by context, the repeat `[v; N]` (fill evaluates once),
      COMPTIME indexing (literal k; OOB is a compile error naming
      the bound; computed k refuses pointing at .as_slice(), the
      builtin heap-copy view), the 512-byte/128-lane inline cap
      (refusal names both + the heap path), the §22 operator
      defaults applied positionwise (slotwise == never rescued,
      congruent FNV hash with floats in their own kind, the
      '[e0, e1, …]' {} rendering, no Ord, never-list inheritance),
      the enum-value borrow law on copies, and every aggregate
      seat a tuple sits in (struct fields with engine flattening,
      enum payloads, generics Vec[[i32; 4]], slice cells, tuple
      elements; element STORES target local bindings only — the
      copy-vanish law). Boot rides the row engine (payload_lanes
      N-repeats + the array emitters in emit_enum/emit_eq/
      emit_str); self mirrors across ty/parse/check/ir/fmt/dumps
      (NodeKind.ArrayRep; row_lanes_of repeats element lanes in
      their OWN kinds — the i64-lane fallback was the hash-parity
      catch; lay's elem_lane_row/payload_slots/payload_lane;
      lower's lit/rep/ix/ix-store/eq/hash/show/as_slice + field
      and ctor seats + the cmp flatten through the synthetic
      1-tuple wrap). Pins: tests/lang/array_test (25 out-rows) +
      7 diag rows, both runners byte-identical; astparity 159/159,
      typarity 117/117, suites 239/239, self battery 220/220;
      NEITHER canary moved (no existing construct's emission
      changed — the re-pin law's condition did not fire). Element
      access is `a[k]` comptime + `.as_slice()` dynamic; dynamic
      lane-index ladders and named lengths ride later waves.] The spec has **zero** array
      types: no `[N]T`, and `make(T, n, fill)` is the only
      fixed-size allocation **and it lives on the heap** — so there is
      no way to put a buffer in a frame slot by type, and every
      fixed-size thing pays a heap allocation plus a bounds-checked
      access. For a language that calls itself systems-level, "data
      on the stack" is the capability, not a nicety.
      **Same placement reasoning as tuples** (`W.0.2.3b`, one slot
      earlier): pure **A2** (no existing program changes), a value-
      aggregate identity change, and it must land BEFORE the two
      migration-heavy slices (`W.0.2.3g` ABI header layout,
      `W.0.2.3h` counting-law amendment) rather than after them. It
      also shares their implementation surface, so the two waves are
      cheaper together than apart.
      **FREE SYNERGY WORTH NAMING**: W.R5's cut-6 const-width pass
      already proves constant-index accesses on a literal-backed
      value; a `let buf = [0; 4]` is exactly that shape, so `buf[0]`
      elides its check the day arrays exist.
      **OPEN DECISIONS — SETTLED 2026-10-08 (session 19), spec
      written before the first line of code** (each was a spec
      question, not an implementation detail):
      1. WHERE DOES AN ARRAY LIVE? **inline lane rows** — the
         enum-payload law applied to N identical elements: the
         value IS its lane row (locals in boot, vreg rows in
         self), exactly a tuple whose elements all have one type.
         On wasm that IS the frame (locals are the only frame
         there is); `let mut b: [16]u8` is stack data with zero
         allocs. The CAP: N × element width ≤ 512 bytes AND total
         lanes ≤ 128 — beyond it the TYPE refuses by name, naming
         both caps and the heap path (`make`/slices stay the
         large-buffer story; a compiler-managed memory frame
         rides the ABI wave W.0.2.3g, which owns the revisit).
      2. REPEAT LITERAL + comptime N: `[0; 4]` — **N is an
         integer literal** (a named const length refuses BY NAME
         in 0.2.x — no const-generic surface yet); the lowering
         fills the lanes (a lowering-time fill, NOT a comptime
         value: comptime refuses array literals with the tuple's
         text shape).
      3. SYNTAX: the TYPE is `[T; N]`; the LIST literal rides the
         slice-literal node typed by context (an array-typed want
         makes it an array — the Rust comma law, no parser change
         for the list form); `[v; N]` parses as the repeat form
         (the semicolon disambiguates). `[T; 0]` refuses — no
         empty array (the unit-stays-unnameable twin).
      4. N's DOMAIN: u32 integer literal, 1 ≤ N, cap per 1.
      5. COPY OR REFERENCE: **the enum-value row law** —
         assignment and argument passing copy the lanes; managed
         elements ride borrows (exactly the tuple law of §22-6).
      6. EQUALITY/HASH/SHOW: slotwise recursive in element order
         (§15's law elementwise — the tuple law); float elements
         compare FEq; **no Ord** (D27); a never-X element disables
         X for the array (the inheritance law). `{}` prints
         `[e0, e1, …]` — the slice-literal rendering law.
      7. WHERE THE CODE LIVES: boot rides the row engine
         (emit_enum.c's payload-lane layer IS the array row);
         self lands `parse/array.rho` + `check/array.rho` (the
         file-size law) with the IR additions kept inside the
         existing row engine files (lay/lower own the lane
         helpers; a third file would fragment them).
      8. INDEXING IS COMPTIME in 0.2.x: `a[k]` requires an
         integer-literal k; OOB refuses AT COMPILE TIME naming
         the bound N (better than a runtime panic — there is no
         runtime check to elide, which is W.R5 cut-6's synergy
         realized); a dynamic k refuses BY NAME pointing at
         `.as_slice()` — the builtin array method producing a
         heap slice COPY (the slice literal's +1 ownership law).
         Iteration rides `as_slice()` + `len` + the existing
         while forms; `for x in arr` arrives with W.0.2.3i's
         protocol (it does not exist today for any type).
      PINS (both compilers, mandatory before the checkbox flips):
      construction (list + repeat), the lane-row copy on
      assignment/passing/return, const-index reads + stores, the
      OOB compile refusal, the dynamic-index refusal, the cap
      refusal, Eq/Hash/Show round-trips, no `Ord`, struct fields
      of array type (layout + engine flattening), enum payloads
      of array type, generic instantiation (Vec[[4]i32]),
      as_slice round-trip, comptime refusal, the fmt one-line
      law, and dump rows; `portmap` registration; BOTH canaries
      re-pin in the landing commit (emission changes).

- [x] **W.0.2.3d** traits/resources I: `Drop` (plan §5.1 — the RAII
      gap). [docs-first settled 2026-10-08; type-system §24 is the
      law: ten laws — the hook seats in the WALKER before the field
      releases (hook-not-replacement, the deliberate opposite of
      Eq), exactly-once at the DEATH CHECK (never at a non-final
      owner's scope exit; overwrite/container/closure deaths all
      route through it), scope-exit order = defers LIFO then
      binding deaths LIFO inner-scopes-first, panic paths SKIP it
      (the defer law), NO-RESURRECT enforced syntactically (self
      appears only as field-access base or method receiver inside
      the body) + the negative-rc SENTINEL while the body runs
      (transient retains never re-fire the walker; weak views read
      the dying block as dead — aliveness becomes `rc > 0`, the
      one kernel byte change, weak_get's test) + transitive escapes
      are the contract's business (Eq's stance), targets = user
      structs in the home module (the §15 twin; enums/builtins/
      slices refuse by name), the SHAPE is sealed (`drop(mut
      self)` only in the prelude trait and Drop impls), `drop`
      CANNOT be called (explicit x.drop() refuses by name — write
      a second ordinary method for explicit close), a panicking
      drop body traps mid-hook, and death recursion rides the call
      stack (the iterative walker stays with the ABI wave). CUTS:
      d1 = concrete targets on both compilers (the prelude trait,
      the checker laws, the walker sentinel hook, the weak_get
      aliveness widening re-pinning BOTH canaries — a kernel byte
      change fires the re-pin law); d2 (registered follow-up, same
      wave) = GENERIC targets (impl[T] Drop for Box[T] — forces
      drop-method instantiation off struct instances, not calls:
      boot's ck_inst recording + self's decl cloning). Pins:
      tests/lang/drop_test (order: LIFO deaths, parent-before-
      child fields, exactly-once under shared owners, overwrite
      deaths, container deaths, defer interleave, the panic skip,
      weak-reads-dead-during-drop) + diag rows (enum target,
      builtin/slice target, non-home module, generic target→d2,
      the sealed shape on a user trait, explicit call, the
      no-resurrect positions, missing member) — green under BOTH
      runners byte-identically.] [d1 landed 2026-10-08 session 20:
      the prelude trait, the checker laws on both compilers
      (targets/home/concrete/shape/call-refusal — owner-keyed so
      a same-named owner-method refuses too, convergently on
      both — the seal on trait declarations, the no-resurrect
      syntactic walk), the walker hook with the rc=-2 SENTINEL
      (boot: the walker body prepends sentinel/call/restore with
      the fn_idx lookup; self: gen_walker_fn pushes a DropHook
      patch task whose Call immediate resolves after the user
      fns register — walkers generate BEFORE user fns on self,
      and the patch indexes m.funcs by wfn MINUS imports), the
      weak_get aliveness widening (rc == 0 → rc <= 0; the one
      kernel byte change — both canaries re-pinned same-commit),
      and the W.R3 frame-slot exclusion (a Drop struct never
      parks in frame slots — the death check needs the block).
      TWO PARITY-GAP fixes rode along: DEFECT 106 (boot's
      concrete owner-method receivers leaked +1 — emit_fn now
      falls back to the param LOCAL's resolved type; the seed's
      stdout verified identical pre/post) and self's node_
      diverges missing the ExprStmt case (a trailing `panic(..);`
      statement now diverges like boot's law). Pins:
      tests/lang/drop_test (25 out-rows: LIFO deaths incl. the
      main-exit reverse tail, parent-hook-before-field-release,
      exactly-once under shared owners, overwrite deaths, defer
      interleave, closure-capture deaths, weak post-death) +
      drop_panic_test (the panic skip, exit 101) + 9 diag rows
      (enum target, escape-arg, escape-let, explicit call,
      sealed shape, missing member, generic target→d2, bad impl
      shape, foreign home) — ALL green under BOTH runners
      byte-identically, and drop_test agrees under wasmtime. The
      weak-reads-dead-DURING-drop law pins white-box (kerneltest
      weak_sentinel: rc=1 alive / rc=-2 dead / rc=0 dead) — the
      language surface cannot build a weak-to-self field (the
      bootstrap hole: a weak[W] field of W needs a W to exist
      first), recorded here so the d2 review remembers why.
      Slice/Vec CELL deaths pin nowhere (defect 107, open).]
      [d2 landed 2026-10-08 session 20: GENERIC targets. Boot:
      the refusal removed; ck_drop_method_of takes the INSTANCE
      (a generic impl instantiates through the idempotent
      ck_instantiate; the bare template decl keeps no hook); the
      check side pre-records the instantiation when a struct
      instance is recorded (ck_drop_inst_for at ck_record_
      struct_inst — the walker's demand is the instance, not a
      call, so nothing else would trigger the clone, and the
      emitter reserves instances before bodies emit); the
      frame-slot exclusion passes the literal's own instance.
      Self: mint_generic_drop (the mint_generic_show precedent)
      fires at the generic struct literal's typing when every
      targ is concrete; find_drop_clone resolves the minted
      clone in the ginsts registry (name+owner+home+targs — no
      node identity: Node carries slices and never == compares);
      layout_of_inst sets drop_m + the walker flag on the
      instance layout (the suffixed decl clone hides the name,
      so the lookup is explicit). Pins: tests/lang/
      drop_generic_test (two instances of one impl, the bounded
      impl[T: Show], the nested generic owner with the
      field-release order, the multi-field count) — green under
      BOTH runners byte-identically and under wasmtime; the d2
      diag row (generic-target refusal) REMOVED with the refusal.
      Both canaries unmoved (no existing fixture rides a generic
      Drop impl). Defect 107 closed before d2 landed — the
      container-death rows re-joined drop_test in the same
      session, so the wave closes complete.]
      The walker-engine sketch under wip/ remains the design
      input for the RELEASE-walker side (iterative, per-variant
      enum walkers — §24 law 10 parks it with the ABI wave).
- [x] **W.0.2.3e** traits/resources II: `Default` (§5.4), the
      `derive Eq, Hash` opt-in (§5.3 — changes no default; Ord
      stays non-derived), marker traits (§5.2, compile-time only).
      [docs-first settled 2026-10-08 session 20; type-system §25:
      Default is the SELF-LESS associated constructor
      (`trait Default { fn default() -> Self }`, called as
      `T.default()`, shape sealed like the operator shapes,
      targets = user aggregates in the home module, and NOTHING
      runs it implicitly — no walker, no zero-init change);
      derive Eq, Hash is the EXPLICIT DEFAULT (a `derive Eq,
      Hash for T;` declaration materializing the §15 defaults as
      §4 satisfactions while the operators keep the native
      slotwise emission — a derived impl has no body to call;
      refuses by name on any never-listed/disabling slot, derive
      Ord never parses, and a derived trait may not also be
      hand-implemented in the module); markers are member-less
      traits whose empty impl blocks satisfy §8 bounds and
      generate NOTHING (no vtable, no emission — the prelude
      declares none until W.0.2.3h's thread family). Pins:
      tests/lang/default_test (T.default() shapes, generic
      owners, Self binding, the sealed-shape and non-home
      refusals) + derive_test (a derived type satisfies [T: Eq]
      bounds and ==/hash stay byte-identical to the underived
      default; the never-slot refusal; the Ord never-parse; the
      duplicate-impl refusal) + marker_test (an empty trait
      bound-checks, an empty impl satisfies it, the emission
      carries nothing new — canaries unmoved) + diag rows.]
      [landed 2026-10-08 session 20: all three surfaces, both
      compilers. Default: the prelude trait + the shape seal +
      aggregate/home targets; the LATENT SELF-SUBSTITUTION GAP
      fixed under it (declared impl methods never substituted
      Self — params/rets stayed TY_SELF into call sites and the
      emitter; the pin-the-node stamp now lands in
      check_impl_bodies/check_impl_decl on BOTH compilers, and
      sig_matches accepts Self-on-both-sides). derive: the
      contextual-keyword parse (desugars to one derived impl node
      per trait — fmt re-prints them as N one-line derives, the
      fixpoint holds), the admission laws (Eq/Hash only,
      aggregate+home, default-safe slots via the byte-law walks,
      derive-Hash-beside-hand-Eq refuses),
      ck_impl_visible_hand/has_visible_impl_hand (the retire law
      and the .hash() routing look THROUGH derived impls —
      satisfaction keeps the plain predicate so bounds see them),
      and no dispatch changes for == (a derived impl has no
      method to find). Markers: the §4 machinery already carried
      them — pins only. DEFECT 108 CLOSED (pre-existing, surfaced
      by the wave): self refused x.hash() on a hand-impl'd type
      ("never-hashable slot") and its LOWERING routed every
      no-arg .hash() through the engine fold — the hand-written
      hash method was never called (h=engine-FNV under self vs
      (self.a*10) as u64 under boot); the checker's intercept now
      routes HAND-written impl Hash to method resolution and the
      lowering consults impl_method_for("Hash","hash") first;
      plus low_method's enum-receiver path unconditionally took
      the variant-ctor lane (Mode.default() errored "has no
      variant 'default'") — gated on variant_index_of now; and
      self's duplicate-impl message aligned to boot's "duplicates
      every method" wording. Generic Default impls registered as
      the wave's open follow-up (needs assoc-fn bound dispatch on
      tvars — T.default() with [T: Default]); nothing in §25's
      law depends on them. Pins: default_test (struct+enum
      targets, Self binding) + derive_test (bounds satisfied,
      byte-identical defaults, enum derive) + marker_test (the
      gating composition) + 6 diag rows — green under BOTH
      runners byte-identically, wasmtime agrees; suites 259/259;
      battery 220/220; tokparity 160/160, astparity 165/165,
      typarity 122/122; superdiff 254/0/5; BOTH canaries unmoved
      (the Default trait DECL emits nothing). Spec: type-system
      §25.]
- [x] **W.0.2.3f** `Clone` (A2 rider on the traits wave).
      [docs-first settled 2026-10-08 session 20; type-system §26
      (five laws): the sealed shape `fn clone(self) -> Self` (no
      mut — a copy does not mutate its source), user-aggregate
      targets in the home module (builtins refuse by name), no
      derive and no compiler default (the impl body IS the copy),
      no operator/walker interaction, and generic impls ride §4.
      LANDED 2026-10-08 session 21 on both compilers: the prelude
      declares `trait Clone { fn clone(self) -> Self }` (one
      source of truth, both embeddings regenerated); boot's
      check2 carries is_clone_shape/is_clone_trait with the
      trait-decl seal, the aggregate+home target laws, and the
      member-shape seal; self's check/lib.rho mirrors all three
      (the home law rides its generic trait-impl law). NO
      dispatch or lowering work: the §25 pin-the-node stamp and
      the defect-108 method-resolution intercept already carry
      `x.clone()` (struct and enum receivers), the bound call
      `self.a.clone()` inside `impl[T: Clone]` rides §4's bounds,
      and the copy's death rides the existing walker counting.
      Pins: tests/lang/clone_test (managed-field deep copy with
      the shallow-share CONTRAST row, enum target, the generic
      bound, Clone-beside-Drop independence, the recursive list
      with mutation isolation) + 4 diag rows (sealed shape on a
      user trait, bad member shape, builtin target — the parse
      door, non-home module). Green under BOTH runners
      byte-identically and wasmtime; suites 264/264; battery
      220/220; tokparity 161/161, astparity 166/166, typarity
      123/123; superdiff 259/0/5; BOTH canaries unmoved (the
      Clone trait DECL emits nothing — no existing fixture rides
      a Clone impl, the re-pin law's condition did not fire).
      Spec: type-system §26.]
- [x] **W.0.2.3g** the fixed ABI (§3): rho_obj header first-field
      law, the 7-entry vtable (walker table widened), the exported
      runtime surface, `--emit-header`, the FFI whitelist refusals.
      [docs-first settled 2026-10-08 session 21: spec.md §1.1's
      header-layout sentence is now LAW (rc@0, wrc@4, vt@8 —
      everything after is implementation); spec.md §1.6 "the
      object ABI" holds the rho_obj/rho_str/vtable C shapes, the
      wasm repr (vt = 4-byte data-section offset; entries = u32
      table indices, 0 = absent; the stride seat carries the
      payload size directly — no per-type thunk), the 8-entry
      record (7 runtime-owned seats + the user-registered clone
      seat, which W.0.2.3f's Clone impls fill; 0 when none), the
      exported runtime names (rho_abi_version/rho_alloc/
      rho_retain/rho_release/rho_size_of/rho_pin/rho_panic), the
      borrow-until-next-allocate law (rho_pin), and C-never-frees;
      syntax.md §4.3 carries the FFI whitelist — params: scalars,
      enums, ptr[T], string, []T, struct refs; REFUSED: variadics
      (parse-level, standing), tuple params/results (rho's
      by-value aggregate), multi-lane results, fn/weak either
      side. Session 21's probes found the standing divergence
      the whitelist closes: the checker accepted tuple-returning,
      fn-param'd, weak-param'd externs silently. SLICES: g1 =
      docs-first (this); g2 = the whitelist refusals + the
      variadic pin + --emit-header (rho/abi.h text; NO emission
      change, canaries unmoved); g3 = the header law in emission
      on BOTH compilers (walker id@8 → vt data offset, the vtable
      records in the data section, k_release routing through the
      record's drop seat; canaries REFRESH in the same commit by
      the re-pin law) + the wasm-side structural conformance leg
      (header offsets + record shape asserted on an emitted
      binary; the C gate leg waits for native 0.3.0).
      [g2 LANDED 2026-10-08 session 21 on both compilers: the
      kind refusals (tuple/fn/weak, param and result sides) in
      boot's check_module_annotations ND_EXTERN arm and self's
      check_all mirror (byte-identical messages); the LANE
      BACKSTOP — one lane per boundary seat, string/[]T crossing
      as the block pointer — in boot's emit_stmt import walk and
      self's ffi_seat/ffi_lanes checker counter (self's message
      names the same N); the probes' finds recorded: the old
      import walk mapped EVERY param to one ValType so a tuple
      or payload-enum seat SILENTLY DROPPED its tail lanes, and
      string/slice seats lowered to the pointer alone (now law).
      --emit-header on boot: rho_abi_header() writes <stem>.abi.h
      beside the artifact (temp+rename, the wat law); the emitted
      header compiles under clang -std=c11 -Wall -Wextra -Werror
      and carries the plan §3.7 static asserts (rc@0, wrc@4,
      vt@8, rho_str = 2 ptrs) — verified green. Pins:
      tests/lang/extern_whitelist_test (the accepted surface on
      REAL preview1 signatures, declare-only, green under the
      interpreter AND wasmtime instantiation) + 6 diag rows
      (tuple param, tuple result, fn param, weak param, the
      payload-enum lane law, the variadic parse refusal). The
      first cut of the positive pin (env.* declare-only) broke
      superdiff — wasmtime refuses unsatisfied imports; the wasi-
      signature reshape fixed it. Verification: selftest 2099/0;
      suites 271/271; battery 220/220; tokparity 162/162,
      astparity 167/167, typarity 124/124; superdiff 266/0/5;
      conformance + portmap clean; fmt fixpoint both printers;
      BOTH canaries unmoved (the whitelist adds refusals only,
      the emission path is byte-identical).
      [g3-boot LANDED 2026-10-08 session 21 (the self mirror is
      g4, still open): the header law in emission — word 2 of
      every block header is now the VTABLE RECORD's data offset
      (K_VT_BASE 8192 + 32*walker_id; the all-zero record 0 for
      walker-less blocks), the records segment emitted by
      kernel_install_f (1+nwalkers records, drop seat = the
      record's own walker id — the identity the old header word
      held; the other seats read 0 this cut, stride/clone fill is
      the emitter follow-up), k_release dispatching through the
      record's drop seat (one extra load on the death path), the
      k.alloc/buf_alloc fresh+recycle paths stamping vt=8192 so
      no block ever carries an invalid 0 record pointer, the
      three stamp sites (struct literal, slice buffer, closure
      box) writing record offsets, POOL_BASE dynamic
      (K_POOL_BASE_OF; the statics walk MOVED after the prescan —
      the walker count is final there and statics pool
      constants). The boot
      canary REFRESHED per the re-pin law (seed.wasm + sha256);
      the SELF canary unmoved (the self compiler's emission is
      g4). tools/abicheck.py + gate leg 9b: the records law
      asserted on emitted binaries (records at 8192, drop seats
      hold ids, pool shifted past) — the wasm cut of plan §3.7;
      the C leg waits for native. Verification: selftest 2099/0
      (post-refresh); suites 271/271; battery 220/220; superdiff
      266/0/5; wasm-validate + wasmtime green on the walker-heavy
      set; boot-built behavior byte-identical to pre-change.
      [g4 LANDED 2026-10-08 session 21 (the self mirror — W.0.2.3g
      COMPLETE): the self kernel templates (kernel_core/buf)
      carry the same three stamps + the record-mediated dispatch;
      the records segment in kernel_install_f sized 1 + the
      struct/closure walkers + the slice-elem family (the TOTAL
      the codegen assigns — the first cut counted only
      ls.walkers, the slice stamps wrote past the region into
      the pool, trapping on garbage table indices); the pool
      base dynamic on Gen; the IR gains WalkStampId(Val, u32) —
      an EXPLICIT walker id for the struct-literal and
      closure-box stamps (final at lower time), so every header
      stamp flows through a dedicated op the codegens own —
      model/print/passes/irgen_base all carry the case; the
      slice codegen and WalkStampId write K_VT_BASE + 32*id. The
      SELF canary REFRESHED (rebuild deterministic); abicheck
      green on self-built artifacts + wasmtime runs them — the
      records law holds on BOTH compilers' output. Verification:
      battery 220/220; superdiff 266/0/5; selftest 2099/0;
      suites 271/271; typarity 124/124; astparity 167/167; self
      fmt fixpoint over every edited file. OPEN follow-ups: the
      records' stride/clone seats read 0 this cut (the
      emitter-side fill); the exported rho_* runtime surface
      (module exports) + the C gate leg wait for native 0.3.0.]
- [ ] **W.0.2.3h** threads + capability gating (§4): Shared[T]/
      Atomic[T], weak thread-affinity, `// concurrent: true`
      protocol, capability consts + the named host refusal.
      [docs-first settled 2026-10-08 session 21: type-system §27
      (eight laws — Shared[T] the atomic-counting wrapper over
      struct refs with Shared.from/get, Atomic[T] the scalar slot
      with new/load/store/fetch_add/fetch_sub/cas, weak's
      thread affinity as a COMPILE error at spawn boundaries,
      the never-list seat + zero-safety split, the have_threads
      capability const with dead-branch pruning + the
      'thread: spawn refused by host' named panic, the
      thread_spawn PRELUDE ANCHOR (inert on wasm32-wasi where
      atomics fail validation — the surface desugars per
      target), the D19 profile table, and the
      outside-the-deterministic-floor law); spec.md amended in
      FIVE places (§1.4 the shared amendment — atomic RMW at
      shared points, counts stay exact; §3 the panic row; §6
      the capability const; §8 the concurrent exclusion; §12 the
      // concurrent: true + // final: repeat-run protocol);
      §1.6/syntax §4.3 whitelist gains Shared/Atomic refusals.
      SLICES: h1 = docs-first (this); h2 = the checker surface
      (Shared/Atomic type formers + their never-list seats +
      the spawn-boundary weak refusal + capability const) with
      NO emission (the types refuse to emit on wasm32-wasi by
      the profile law — a clean named diagnostic, not a
      validation failure); h3 = the concurrent test-protocol
      runner leg (// concurrent: true + // final: repeats);
      h4 = the wasi-threads profile (shared memory + the atomic
      lanes) — may ride native 0.3.0's timeline.
      [h2 LANDED 2026-10-08 session 21 on both compilers (95f174a):
      the contextual type formers parse on both; the ELEMENT LAWS
      (Atomic one integer/bool; Shared a struct reference); the
      §27 never-list seats with their own messages; zero-safety
      (Atomic iff its scalar, Shared never); the FFI whitelist
      refusals; the EMISSION GUARD in payload_lanes (unreachable
      today — no constructor expression — the h4 backstop); the
      fmt printers render both. THE SELF SIDE GAINED A
      DECL-ANNOTATION WALK (struct fields, enum payloads, fn
      sigs under the decl's OWN gparams + the owner-generics
      graft) — closing a PRE-EXISTING gap: self silently
      accepted unknown field types where boot refuses. Pins:
      shared_atomic_decl_test + 4 diag rows. Verification:
      selftest 2099/0; suites 278/278; battery 220/220 (after
      the owner-generics graft fix); superdiff 273/0/5; typarity
      125/125; astparity 168/168; BOTH canaries unmoved; fmt
      fixpoint both printers. h3 DEFERRED with rationale: the
      // concurrent: true runner has nothing to run until h4's
      spawn surface exists; the protocol text is law (§12).]
- [x] **W.0.2.3i** `become` + the Iterator protocol with for-in.
      [docs-first settled 2026-10-08 session 21: type-system §28
      (become's six laws — self-recursion reuses the frame via the
      tco loop, cross-fn refuses at emission in this cut riding
      the wasm tail-call proposal follow-up, the scope's death
      path runs first, tail-position-only, no value, §17 counts
      it a definite exit; the Iterator protocol — trait
      Iterator[T] { fn next(mut self) -> Option[T] }, the shape
      sealed, for-in desugars to the next() loop, the iterator
      moved into the loop, T rides §4's ordinary machinery, no
      default/derive, no next-after-None) + syntax.md's become/
      for-in rows. THE DISCOVERY: GENERIC TRAITS did not exist —
      the prerequisite surface.
      i1 LANDED 2026-10-08 session 21 on both compilers: generic
      trait DECLS parse (trait Feed[T] — the trait's own
      gparams), impls bind them (impl Feed[i32] for C; the trait
      targs as TYPES, an impl-level tvar legal), member sigs
      validate under the trait's tvar context (boot's annotation
      walk gained the ND_TRAIT arm — members were never walked;
      in_decl_self finally SET, it was a dead flag), boot's
      satisfaction substitutes the trait's targs in the shape
      compare (sig_matches carries the subs), self's arity
      checks both ways (missing args, args on a parameter-less
      trait), both fmt printers round-trip the new forms.
      Pins: generic_trait_test (concrete targ, the generic
      impl[T] Feed[T] for Wrap[T], dispatch through both, the
      exhausted None) + 2 diag rows. Verification: selftest
      2099/0; suites 281/281; battery 220/220; superdiff 276/0/5;
      typarity 126/126; astparity 169/169; BOTH canaries unmoved;
      fmt fixpoint both printers. OPEN: trait
      DEFAULT members referencing T (the materialization
      substitutes Self only — boot side); bounds carrying trait
      targs ([T: Iterator[i32]]) — deferred with the associated-
      types wave.
      i2 LANDED 2026-10-08 session 22 (the for-in desugar): the
      prelude's `trait Iterator[T] { fn next(mut self) ->
      Option[T] }` (one source of truth, both embeddings); a
      visible Iterator impl takes the protocol desugar
      (`loop { match it.next() { Some(x) => body, None => break
      } }`) — boot probes the operand's type with diagnostics
      HELD (diag_hold_begin/end, the new probe channel; the real
      check through the temp reports each error exactly once),
      self's pre-type IS the probe (bail short-circuits); the
      advancement SHAPE seals to the prelude's trait (§26's twin
      — generic_trait_test's Feed renamed next->take, the law's
      own consequence); the operand MOVE law (§28.2-2): Local
      gains 'consumed' — reads after the for refuse, a store
      rebinds and clears, an alias taken before the for still
      reads the shared object. Pins: for_in_iterator_test +
      2 diag rows, both runners byte-identical.
      i3 LANDED 2026-10-08 session 22 (become, §28.1's six laws):
      the parser grows T_BECOME (a RETURN carrying is_become —
      every existing walk treats it as the return it desugars
      into); the operand-is-a-call law + the TAIL-POSITION law
      (the tail-set walk: the body's last statement, through
      if/else blocks, match arms, blocks, unsafe windows, and an
      if/match tail EXPRESSION's branches — a become-ending
      branch never yields); self-recursion lowers through the
      TCO machinery — boot: the become path takes the
      park/cleanup/rebind/branch sequence WITHOUT the defer
      guard (§28.1-4 makes the death path first the law's own
      order); self: the lowering rewrites the trailing self-Call
      to Term.Br(0, args) DIRECTLY (the block law — the call
      dropped by its dst register AFTER the unwind appended the
      defer replays; the first cut dropped the last instruction
      and the defer pin caught it); cross-fn refuses at
      emission/lowering with the named cut (the tail-call
      proposal follow-up) — the checker accepts the shape so
      libraries can carry it. fmt round-trips become (statement
      + arm forms), the ast dump names it, tokparity carries the
      keyword. Pins: become_test (the M5 10^6 depth verified
      under boot AND wasmtime; the suite pins 2*10^4 — a depth
      every runner completes, far past the stack-overflow line;
      the self interpreter's per-instruction overhead is the
      known self-infra limit, the fs/process props law) + 3 diag
      rows (cross-fn, not-tail, not-call), both runners
      byte-identical. **W.0.2.3i is COMPLETE** (the generic-trait
      prerequisite, i1, landed session 21).]
- [x] **W.0.2.3j** intrinsics.v128 (the SIMD minimal set).
      [docs-first settled: type-system §19.1 — v128 is a builtin
      REGISTER VALUE (the lane arrangement is the operator's,
      never the type's), born only from the intrinsics.v128
      table inside unsafe, zero-safe, bitwise-copying, never
      printable/hashable/Eq, refused by the FFI whitelist; in
      this cut it lives only in bindings, params, results —
      struct fields, array rows, tuple lanes, slice elements
      refuse with a named diagnostic (16-byte alignment rides the
      layout wave). The table: splat/extract/replace over four
      lane widths (i32x4, i64x2, f32x4, f64x2 — the narrow
      i8x16/i16x8 lanes ride the follow-up wave), lane-wise
      add/sub/mul (integer wraps, float IEEE), shape-free
      bitand/bitor/bitxor, load/store of 16 bytes through a raw
      ptr (the §1.2 panic law); the lane index is a comptime
      literal; the set is closed (no comparisons, no any_true,
      no shuffle, no conversions — lanes come out as scalars and
      compare there).
      LANDED 2026-10-09 session 23 on both compilers: boot — the
      T_V128TY keyword, TY_V128, the INTR_V128_* id block
      (append-only, ids 16..44), the §19.1 typing walks (splat
      wants its lane type, extract/replace want v128 + a literal
      lane in range, arith/bitwise want (v128,v128), load wants a
      ptr, store (ptr,v128)->unit), the placement refusals
      (annotation walk: slice/array/tuple/struct-field; the FFI
      whitelist rows), never-comparable/never-printable, the
      OP_SIMD emission family (0xFD + LEB subopcode, the lane
      immediate rides t1, 0xFFFFFFFF = none) and the interpreter
      mirror (a v128 rides the u64 stack as an index into Exe's
      pair pool — every arity walk stays width-1); self — the
      Ty.V128/TokKind.V128Ty rows, the same typing/placement
      walks, IrTy.V128 + IrOp.Simd(sub, lane, ops)/
      SimdV128Load/SimdV128Store, the v128_subop table (boot's
      calibrated numbers), the WOp family with the 0xFD
      encode/decode paths, run.rho's step_simd mirror.
      DEFECT FOUND + FIXED AT LANDING (the session's own catch):
      self's lane_k domain (the row-lane int 0 i32/1 i64/2 f32/
      3 f64) had no v128 arm — every v128 register's reg_lanes
      recorded 0, so the emitted wasm seated v128 locals as i32
      and the module FAILED wasm-validate (~60 type mismatches);
      the lenient self interpreter (u64 stack) ran it happily,
      and gate leg 2c only validated eqengine — the bug class
      "self emission invalid, interpreter green" had no leg. Fix:
      lane_k 4 = v128 threaded through vt_of_k/ty_of_k/ty_of_lane
      + emit_lane_conv_w's V128 no-op (boot's emit_lane_conv
      mirror); gate leg 2c now parameterizes its driver (--set
      path) and validates the self-built v128 module too.
      Pins: v128_test (all four widths through splat/extract/
      replace/add/sub/mul/bitand/bitor/xor, fn params +
      results, load/store round-trip through a raw block; green
      under boot + self runners BYTE-IDENTICALLY, and under
      wasmtime on BOTH builds) + 9 diag rows (gated, lane range,
      never-compare, placement x4, ffi, never-print), the
      differential floor grows the v128 row, suites 298/298.]

- [ ] **N1.0/N1.x (0.3.0)** the native backends become a scheduled
      release (plan §2.4) — see Phase N above.
- [ ] **W.register (0.4.0)** the breaking register, now ordered and
      scheduled after native (plan §2.5, D35; promoted from the old
      unscheduled 0.3.0 register). **Item (1) tuples was PULLED
      FORWARD into 0.2.3 on 2026-10-07 evening — it is now
      `W.0.2.3b`** (pure A2, chain head, `Map` has no `entries()`
      without it, and the Iterator protocol is pair-shaped); it is
      still the chain's first link, so the items below keep waiting on
      it. In dependency order: (2) associated types (on
      the 0.2.3 gparams wave), A2; (3) `#[repr(C)]` by-value
      aggregates — needs #1 plus a D30/D34 opening (pointers-only
      today), A2 + D34 revision, and **recommended to move into
      0.2.x too** (2026-10-07 night: it is additive, its prerequisite
      is landing, the ABI is pointer-based by design so nothing waits
      on it, and it unlocks the most common C-interop shape after
      strings — pending an explicit D30/D34 revision);
      (4) `dyn`/trait objects — needs #3
      plus a **T1 revision** (T1 pins "no `call_indirect` outside the
      kernel", landed 84ebf23; §5.5 records static dispatch as an
      asset), A2 + T1 revision, and it **stays after native**: the
      T1 story is easier to argue once a second backend constrains
      indirect calls by a real ABI, and nothing in 0.3.0's remaining
      path needs `dyn`; (5) `std.regex`/`std.net`/`std.term`
      — after native, A3. NOT SCHEDULED: automatic `Ord` derivation
      (D27 keeps `Ord` non-derived, type-system.md §15 states "no
      lexicographic auto-derive"; a reconsideration item).

## TEST VELOCITY (registered 2026-10-11, session 36)

The wall-clock ledger of the feedback loop (measured on this
machine, unloaded):

- `make` + boot selftest: ~30s
- `rho test tests` (suites + corpus): ~9s
- `rho test libs/compiler` (the six battery files, gate leg 2b):
  ~297s SERIAL — battery_selfrun alone ~200s (67%); the rest:
  native 29s, wasm 26s, stmt 19s, front 16s, ir 8s
- `tools/native_diff.sh`: ~4:30 (docker run churn dominates —
  ~50 sequential container invocations at 3-5s each)
- full `tools/gate.sh`: rebuild + all legs

DONE (this session): gate leg 2b runs the six battery FILES
CONCURRENTLY (independent processes, no shared state — the
selfcli.txt collision is a rho-self-only law) — ~4:55 → ~3:20
wall; the floor is battery_selfrun itself.

THE LEDGER'S OWN ANSWER: 0.3.0's native target — the day the
self compiler compiles ITSELF natively, the interpreter tax on
every selfrun block disappears. Do not fight the interpreter;
finish the native path.

TODO items (in rough value order, none scheduled yet):
- W.TV1 — split battery_selfrun: ~200s in one file starves the
  parallel leg (the floor). Splitting its 78 blocks into 3-4
  files by theme (pipeline/managed/enums/folds) drops the leg
  toward ~80s wall. Mechanical, zero risk, needs a name-law
  for the split (gate glob already picks up battery_*.rho).
- W.TV2 — native_diff batching: one container per ARCH with a
  driver script running every fixture inside it (the fixtures
  share nothing but the mount); saves ~50 cold docker starts
  (~2-3 min). Careful: keep the per-fixture rc/stdout capture
  format byte-identical for the log reader.
- W.TV3 — a checked-graph cache for `rho test` invocations:
  every battery invocation pays ~9-10s loading + checking the
  same libs/compiler graph. A serialized check-graph cache
  keyed on input mtimes/hashes removes it — a driver feature
  (graph serialization does not exist yet; NOT cheap).
- W.TV4 — per-block timing in the test harness (a `--timing`
  flag printing ns per block): makes the NEXT hotspot visible
  without external bisection. Cheap, additive.
