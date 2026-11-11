# Phase H — the self-hosted compiler (0.2.0; rewrite; boot as the oracle)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Strategy: the self-hosted side is a **complete compiler**: front-end
packages (lex, parse, check, comptime) → **SSA IR with a pass
pipeline** (fold, TCO, …) → **pluggable backends, one subdirectory
each**. wasm32-wasi is the first backend, not the shape of the
compiler. boot keeps its flat C layout — the restructure is self-side
only. boot retires to reference/trust-root when H is done.

Two 0.2.0 laws up front:

- **Strictly 0.1.0 rho.** The self-hosted compiler is written in the
  frozen dialect — rho-boot must compile it. Language growth (0.2
  surface) happens only after self can compile itself, and only in
  self.
- **One artifact, and it is wasm.** boot compiles the self-hosted
  compiler to a single wasm module (`rho.wasm`); no native backend
  is built for self-hosting. The module runs under rho-boot's
  in-process interpreter — the gate's default leg stays
  external-runtime-free — and under any wasm runtime.

- **Port the tests, not the code.** Every case in boot's suites
  (lextest, parsetest, checktest, modtest) gets exactly one rho
  counterpart — white-box `test` blocks and `*_test.rho` fixtures —
  expectations transcribed verbatim. Porting is selective, driven by
  the port map: boot-internal assertions do not transfer; cases the
  corpus already covers are marked and skipped.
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
  observable behavior, so generalizing TCO is a post-0.1.0 language
  change, not a compiler change.
- **Targets & deliverables.** A target = OS × arch, or wasm. The
  0.1.0 language has exactly one backend (spec §7); the self-hosted
  compiler still ships the whole architecture: backend interface,
  per-target run/test story, target-parameterized differential
  (`--target` from day one).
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

## H0 — enablers (boot side, small, may land during Phase B)

- [x] **H0.1** Dump verbs, landed 2026-09-30: `--dump-tokens`
      (one token per line over the parse: VALUES not spellings —
      0x10 prints as 16, floats as exact hex bit patterns, strings
      escaped with lengths; the stream ends at eof) and
      `--dump-types` (the post-check type map over the module
      graph in BFS order: resolved signatures, aggregate shapes,
      impl targets, and every param/let binder in source order).
      dumptest pins determinism + content; gate leg 8 runs both
      over every suite fixture twice, byte-compared.
- [x] **H0.2** Differential runner `tools/diffself.sh`, landed
      2026-09-30: floor manifest tests/self/floor.txt (seeded with
      six corpus programs), stdout+exit comparison through boot
      and the self binary, `// expect:` substring checks, `--target`
      parameter (wasm only until Phase N), every leg time-capped,
      exit 1 on divergence, exit 2 while the self compiler does
      not exist (pre-H1.15, so the gate can grow the leg in).
      Both the green path (boot as self: 6/6 agree) and the
      divergence report path are exercised.
- [x] **H0.3** Port-map tool `tools/portmap.py`, landed 2026-09-30:
      counts every boot selftest case (161 rows over 15 suites),
      emits tests/self/portmap.md deterministically; gate leg 9
      refuses count drift, and once a suite's porting wave lands
      (LANDED table) it refuses empty counterpart rows for that
      suite. Counterpart marks land with the H1.x waves.

## H1 — the rewrite, package by package

- [x] **H1.1** Skeleton & layout: `libs/compiler/{lex,parse,check,
      comptime,ir,backends,driver,fmt,test}` as rho packages; backend
      interface trait + pass-pipeline skeleton declared up front;
      verb dispatch (build/check/fmt/run/test), exit codes 1/2
      exactly as boot; diag catalog with spans, deterministic order;
      value model (Ty, AST kinds) documented; first white-box test
      blocks green under the boot-built binary.
      Landed 2026-09-30 (commit 7a5c5d0): nine packages behind the
      facade, 18 white-box blocks green; rider fix 19 (the enum
      recursion law — see the status log).
- [x] **H1.2** `lex` (B1.1/B1.2 behavior scope): ported token-fixture
      + diag batteries; `--dump-tokens` byte-parity vs boot.
      SLICE 1 landed 2026-09-30 (commit 255867b): the scanner over
      the frozen model — keyword table + identifiers, every
      punctuation lexeme longest-match-first, integer literals
      with hex/bin/underscore placement/u64 ceiling, comments and
      whitespace skipping, named refusals. SLICE 2 landed
      2026-09-30 (commit 1afb639): float literals end to end —
      trigger shapes, underscores across int/frac/exp, the
      saturated exponent, the 127-byte cap, boot's refusal
      precedence, and f64_of_decimal: correctly-rounded
      decimal→f64 in pure 0.1.0 rho (bignum rational → one
      half-even rounding; subnormals straight into the 2^-1074
      grid), anchored bit-for-bit against strtod at every
      boundary. Riders: boot's zero-mantissa underflow bug
      ('0e1' refused — exponent digits fed the check) and the
      silent >127-char truncation, both fixed and pinned; slice-1
      divergences closed (bare '0x' message name, adjacency
      outranks range). SLICE 3 (commit bb39d99): strings — the
      escape set, \u scalars with the full validation law,
      verbatim triples (Token.triple), every refusal named as
      boot names it. SLICE 4 (commit c2e9503): the comment
      side-table {line, off, len} behind scan_full, and the
      stream law closed — Eof-terminated, embedded NUL ends
      early, lone \r is stray, stray diagnostics in boot's
      three forms. SLICE 5: the --dump-tokens byte-parity
      harness (tools/tokparity.sh, gate leg 10) — driver renders
      boot's exact dump format (kind names, decimal ints, hex
      float bits via std.wasm, escaped length-prefixed strings)
      and the two compilers' dumps are byte-compared over the
      77-fixture sweep: 77/77 identical. 30 white-box blocks
      green; H1.2 COMPLETE.
- [x] **H1.3** `parse` — declarations (B2.1 scope), ported battery,
      `--dump-ast` byte-parity.
      Landed 2026-10-01, two slices. Slice 1 (bf2b5f9): the AST
      model (one kind-tagged Node, zero-safe optional payloads) and
      the full declaration surface — fn/struct/enum/trait/impl/
      const/static/extern/use (all forms; brace sugar expands)/test,
      the type grammar riding check.Ty grown to carry Weak and
      full fn signatures (both behind the fix-19 slice
      indirection), generics with the §4.1 bounds law, params with
      mut/variadic/bare-self. Bodies parse the minimal statement
      floor the battery exercises; every other form refuses BY NAME
      with the owning wave. Two boot bugs found and fixed on the
      way: fix 20 (fmt drifted member comments — fields/variants
      now stamp real spans) and fix 21 (statement-position branch
      blocks leaked their value tails — invalid wasm that still
      ran; emit_block_void). Slice 2: driver.g17 — C's %.17g from
      scratch (exact N*2^p*5^q decimal, half-even at 17 digits, the
      %g shaping law), pinned against clang over the boundary zoo —
      and driver.dump_ast, byte-identical to boot's dump_file.
      tools/astparity.sh (gate leg 11) byte-compares the two
      compilers' --dump-ast over tests/self/astparity: 5/5. The
      corpus-wide sweep joins when H1.4's expression floor closes.
      White-box 44/44.
- [x] **H1.4** `parse` — statements & expressions (B2.2 scope),
      ported battery, parity; comment/end-line stamping for fmt
      (B2.3 law).
      Landed 2026-10-01: the full §6.1 precedence ladder as a
      table-driven rung climb (bin_level_of maps each operator to
      its rung; `as` chains between mul and unary exactly as
      boot's parse_as_chain), postfix (call/method/field/index/
      slice with open ends/?), unary, every primary (panic, make,
      weak.from, closures, parens, slice literals, blocks,
      if/match-as-expression, struct literals with explicit
      generics and the no_struct_lit condition law), the complete
      statement set (let, if/else-if chains, while/loop + labels,
      match with or-patterns/guards/variant/struct patterns,
      return, defer both forms, break/continue + labels, block
      statements, assignments, tail expressions), and the B2.3
      stamps — every construct carries its end_line and the
      comment side-table rides ParsedFile. The astparity leg
      widened to the full corpus: 84/84 fixtures byte-identical
      through --dump-ast (first run). White-box 51/51; portmap
      parse rows landed.
- [x] **H1.5** Module loader (B3.1/B3.2 scope: two bases, std
      segment, lib.rho facades, privacy, ambiguity naming, prelude,
      four pub-use forms), ported mod suites.
      Landed 2026-10-01: the modsys package (libs/compiler/modsys)
      — Module/Binding/Graph over read_file readability probes
      (intermediate segments descend virtually, in boot's priority
      order; a directory reads as empty since fix 24 — the one
      documented divergence from boot's stat-ordered walk: a
      same-named dir+file at an intermediate segment where the
      directory branch binds nothing). The \r\n normalizer landed
      as lex.normalize (UTF-8 byte-exact + CRLF fold) and now
      fronts the loader AND driver.dump_tokens/dump_ast (boot's
      dump paths normalize; parity sweeps stay \n-only by law).
      The reserved std/ base = the nearest cwd ancestor carrying
      std/io/lib.rho (self has no argv). All ten mod battery cases
      ported as white-box blocks over committed fixture trees
      (tests/self/modfix, 45 files — static trees, no test-time
      writes; run from the repo root), 62/62 blocks green first
      run; portmap mod rows landed + the lex crlf row filled.
      Riders on the way: fix 24 (fd_read host trap).
- [x] **H1.6** `check` I — symbols (B4.1 scope), ported cases.
      Landed 2026-10-01: the check package's symbol layer — per-
      module tables (overload sets by name, types, consts), the
      prelude installed from check/prelude_text.rho (the embed tool
      now writes both embeddings from one source), the module-level
      resolution ladder (module fns → consts → item imports → root
      consts → prelude fns/consts), qualified paths through import
      bindings and facade re-exports, and method candidate sets
      (owner-named fns across the use closure + prelude). The Ty
      model lifted into the new ty package (boot's ty.c precedent)
      so parse and check never import each other. Six B4.1 rows
      ported as white-box blocks over tests/self/checkfix fixtures
      (68/68 first run); portmap marks filled (the check suite
      flips LANDED when H1.6-H1.9 all land). Scope note: scopes/
      locals and the call-typing overload law are H1.7's expression
      checker — the ladder here resolves module-level names.
- [x] **H1.7** `check` II — types (B4.2 scope), ported cases,
      `--dump-types` parity.
      Slices 1-3 landed 2026-10-01 (the B4.2 battery ports whole —
      literals/fit, same-type, as, §17 value laws, calls, methods/
      fields, variant ctors, the Eq/hash walks, make/Q-channel —
      86/86 with the B4.3/B4.4 waves). Closed 2026-10-01 by the
      parity leg: driver.dump_types (whole-graph check_all + the
      node-pinned type map) is byte-identical with boot over the
      std-free fixture sweep — tools/typarity.sh, gate leg 13
      (77/77). The leg surfaced and fixed seven checker holes:
      generic free-fn calls substituted their vars before unifying
      (Pair[T,U] params erased to Err), impl methods never entered
      the module fn tables (they only "resolved" inside unchecked
      variadic args), trait-default members did not materialize
      (clone with Self bound, appended to the impl's list, boot's
      §4 law — clone_subst_node + ty_self_subst in check), method
      receivers bound Ty.Err instead of the owner instance (fields
      on self poisoned lets), bare pattern names never refined
      against the scrutinee enum (Red|Blue read as binders), pattern
      payloads rode the enum's raw T instead of the scrutinee's
      instance, and module-qualified calls (m.f(args)) had no
      resolution path. Plus the bare-ctor CALL fallback by consumer
      with boot's "cannot infer the enum" diagnostic, and
      pub use re-exports of parse.node/gparam (plain use kept for
      the facade's own calls — pub use does not bind locally).
- [x] **H1.8** `check` III — mut view, captures, `?`, match laws
      (B4.3 scope), ported cases.
      Landed 2026-10-01, two slices: (1) match/patterns/binders/
      exhaustiveness — patterns type against the scrutinee (variant
      paths name the enum, tuple/struct subpats recurse, or-patterns
      share one binder set), exhaustiveness closes by scrutinee kind
      with named missing-pieces and guards never close; the scope law
      corrected en route (nested shadowing LEGAL — same-scope dups
      refuse; scope_floor on Ck); (2) the mut view law — stores root
      at a mut binding, mut receivers, handles-only mut params, no
      mut self on enum owners, marker pairing inside overload
      selection, closure capture scan (mut value locals refuse;
      managed locals share).
- [x] **H1.9** `check` IV — traits (B4.4 scope), ported cases.
      Landed 2026-10-01: satisfaction is the impl block (missing
      members refuse, defaults fill, (trait,target) unique per
      module, non-traits refuse, operator shapes sealed to the
      prelude); impl Eq replaces the disabled default ==, impl Ord
      requires impl Eq, impl Eq retires the default hash (impl
      Hash restores), the home-module law over the graph (the
      checkfix/oth fixture); generics — call-site inference (T :=
      the arg's type, substitution into params and ret), struct-
      literal instance inference from field values, explicit-type-
      arg arity checks on annotations and literals, bounds verified
      at the site, bounded-tvar methods dispatch through the bound
      trait's members (§8). check_all runs the whole-graph pass.
      Parser rider: trailing commas after impl members (boot's
      grammar; self refused them). White-box 86/86; portmap check
      rows filled through B4.4 (LANDED flips when H1.10's comptime
      rows land).
- [x] **H1.10** `comptime` (B5.1 scope: folding fixpoint, `--set`,
      dead-branch pruning), ported folding + params cases.
      Landed 2026-10-01 in the check package: CVal-typed const
      evaluation (literals, cross-const references with the
      visiting-set cycle refusal, wrapping arithmetic at the
      consumer width, as-truncations, string content ==, named
      div-by-zero refusal), --set through check_src_set (root-const
      name law, per-width range checks, bool/int/float/string
      parsing), and comptime-bool pruning in BOTH the expression
      and statement if paths (the dead branch parses but never
      checks). White-box 89/89; the check suite flips LANDED in
      the port map (H1.6-H1.10 complete).
- [x] **H1.11** `backends/wasm` — binary writer + in-process
      interpreter (B6.1 scope); hand-written module round-trips
      writer → interpreter; ported round-trip cases.
      Landed 2026-10-01: the package interiors are ops.rho (the
      opcode enum + spec-byte tables both directions, 51-row pin
      table in the battery), model.rho (the semantic module model),
      code.rho (instruction encode/decode + load-time control-
      target resolution + the exact-arithmetic f64/f32 bit
      reinterpretation — pow2 stepping, no intrinsic), run.rho
      (the loader + the flat-frame executor: never host recursion
      per frame, depth cap 2048 trips as `panic: stack overflow`
      exit 101 on captured fd 2, fuel cap, wasi fd_write (captured
      fds 1/2) + proc_exit), and the facade writer (semantic module
      → std.wasm's byte skeleton, deterministic; locals as runs).
      All seven boot wasm rows ported to the white-box battery
      (102/102): roundtrip_add, loop_factorial, wasi_hello (fd
      capture asserted, stronger than boot's row), depth_cap,
      malformed_refused, indirect_call, opcode_pins (boot's 53-row
      table incl. its harmless dup, name-keyed to 52). portmap
      LANDED["wasm"] flips. Found and fixed red-first along the
      way: defect 26 (boot's 16-bit memory ops omitted their memop
      immediates in writer AND loader — spec-invalid binaries only
      external validators caught; tests/lang/u16_slice_test.rho
      pins it) and defect 27 (boot's module-qualified calls
      m.f(args) checked only arity, so a mismatched argument — f64
      into an f32 param — emitted invalid wasm;
      tests/diag/module_call_arg_type_test.rho pins the law; the
      self checker's own module-qualified path was already strict
      through unify_assign).
- [x] **H1.12** Kernel runtime (B6.2 scope) emitted into every
      program: the reclaiming allocator, rc/weak glue, panic,
      printers, string primitives, accumulation tails, syscall
      tails; same embedded prelude source (so `format`/`to_str`
      accumulation parity is inherited, not re-implemented).
      [landed as the kernel library in four slices — every named
      family emitted and tested through kernel_install; the
      install-into-the-compile-path clause closes with H1.15's
      lowering, the first compile path that builds user programs
      over the kernel; sprint_bits/sprint_f64_fix defer to their
      format-era consumers (H1.18)]
- [x] **H1.13** `ir` core: op set, **SSA via block parameters**
      (structured control flow lowers directly; no phi/dominance
      machinery), virtual registers, deterministic text printer with
      goldens. Lowering from checked AST decides rc insertion, defer
      LIFO, match lowering, closure boxes, monomorphization — here,
      once. [landed with the H1.14–H1.20 waves, marking rides this
      commit: ir/model.rho (the op set, block-param SSA, typed
      vregs), ir/print.rho (the deterministic text printer; the
      driver's --dump-ir/--dump-ir-after=<pass> verbs with the
      white-box golden block in libs/compiler/lib.rho), ir/lower.rho
      (the one lowering door: the rc counting law, defer LIFO,
      match, closure boxes, the monomorphization registry)]
- [x] **H1.14** `ir/passes`: pipeline framework + constant folding
      (under the pass-envelope law) + TCO as an IR pass (boot's
      scope) + concat-chain flattening as a named pass (envelope-law
      clean: no traps, rc-order unobservable); `--dump-ir` /
      `--dump-ir-after=<pass>` debug verbs with own goldens.
- [x] **H1.15** wasm backend, lowering half — IR → wasm (B6.3
      behavior scope: main/_start, calls/ABI, literals, arithmetic
      with panic checks, comparisons, control flow, format
      desugaring). **The pipeline closes:** hello world through self
      (compile → own interpreter → run) behaves identically to boot;
      the floor starts and enters the gate.
- [x] **H1.16** Emitter II — references, rc, defer (B7.1 scope),
      through the IR; construct battery graded through both
      compilers; floor growth.
      Landed 2026-10-02: struct references end to end through the
      self pipeline. The layout pre-pass (ir/lay.rho — the file
      renamed away from "Layout" so the module-vs-item ladder
      can't shadow the type): header = the kernel's 16 bytes (the
      battery pins LHDR == K_HDR_BYTES), 8-byte lanes align at 8,
      struct-typed fields are 4-byte references (embedding never
      inlines), size rounds to 8, walker ids assign prelude-then-
      BFS decl order (id 0 = the table's dummy). The IR's Load/
      Store carry static byte offsets (field access bakes the
      layout offset); Retain/Release lower to the kernel rc glue;
      k.release grew its walker dispatch (call_indirect on table
      0, nwalkers-gated) and irgen emits the walker fns + the
      dummy-headed elem segment. THE COUNTING LAW in the lowering:
      every rc-typed expression owns exactly one count (a path/
      field read retains; a literal's alloc self-retains; a call
      result arrives with the callee's moved +1); consumers move
      it (let slot, call argument, field store, return transfer)
      or release it (discard); scope death runs defers LIFO then
      the owned slots in reverse bind order; return/break/
      continue EMIT the unwound scopes' effects without
      destroying the emit-time binding state (boot's saved-
      nscopes law — the paths that flow on still resolve through
      the same binds); rebinds release the old +1 first; field
      stores release-old-then-store-new with the receiver's read
      as a temporary borrow. Methods lower as owner-qualified
      plain calls (self binds the owner instance; T.f associated
      calls take the args directly); ir_fn_name rides the owner.
      The tco pass keeps the epilogue release run between the
      self call and the ret and refuses any_defer fns (boot's
      frame-reuse law). printf grew the minimal directive floor:
      literal pieces through the builder tail, each bare {} slot
      with an integer argument one k.print_i64/print_u64 call
      (the directive grammar beyond {} rides H1.18). Foreign
      field kinds refuse BY NAME: enums H1.17, strings/slices
      H1.18, fn values H1.19, weak + generic instances H1.20.
      Defect 30 found red-first (an interpreter bug boot's own
      corpus could never hit): the fn-return and branch-value
      transfers capped their keep buffers at 8 lanes — any enum
      whose uniform slot row exceeded 8 (IrOp's widened Store row
      = 9) silently dropped lanes and the caller parked garbage;
      the buffers now size to the arity (tests/lang/
      wide_enum_row_test.rho pins an 11-lane row; suites 122/122
      in the three count places). Rider: the test runner shares
      the load+check per block file (landed with H1.15's commit).
      Floor: tests/ir/structs.rho — literals, field read/write,
      methods, associated fns, 1000-iteration live-and-die churn
      (the allocator reclaims), nested struct fields, defer LIFO
      — byte-identical stdout through boot and self. White-box
      133/133; selftest 1654; gate green.
- [x] **H1.17** Emitter III — enums & match (B7.2 scope), same
      laws.
      Landed 2026-10-02: enums end to end through the self
      pipeline. An enum value is a uniform slot row [tag: i32,
      payload slots...] shaped by the widest variant (ir/lay.rho's
      ELay table; lane unify i64 > f64 > i32 > f32 with bit-exact
      parking both directions — boot's exact conversion pairing).
      The row travels as ONE value: the base register spans nslots
      adjacent vregs whose backend locals carry each slot's
      unified lane (IrFunc.reg_lanes + ret_lanes; params, rets,
      block params, and call args/Results all expand rows
      slot-by-slot — wasm multi-value). Lowering: variant ctors
      through every call shape (Enum.V(args), bare Variant(args)
      by consumer want, named struct-form args, nested enum
      sub-rows copied slot-by-slot, zeroed tails); match with
      binders/wild/literal/nested-variant subpatterns, or-patterns
      (one ok join param set, each alternative feeding its own
      registers — the checker's same-names law), guards that
      never close the dispatch, match as expression (row join
      params), scalar scrutinees by literal patterns, and the
      refutable last-arm fallthrough trapped (boot's
      OP_UNREACHABLE). Enum ==/!= by the span law: tags first,
      then the LIVE variant's payload slots in that variant's own
      lanes (never the unified row); nested enum payloads recurse;
      struct-ref payloads ride H1.20, strings H1.18. `e as i32`
      reads the tag (the checker's as-matrix grew the enum row).
      '?' through non-generic channels converts rows lane-exact
      (generic Option/Result ride H1.20's monomorphization).
      Rows are borrows in 0.1.0 — no counts move (boot's law).
      THREE LATENT DEFECTS found red-first and fixed: (31) the
      fold pass substituted per-block, deleting Consts whose
      registers later blocks still read — now a def-block/
      ext-used pre-pass keeps them materialized; (32) irgen's
      tower put the trailing unreachable INSIDE the loop —
      invalid wasm (the loop's fallthrough edge stays reachable;
      lenient interpreters then misrun towers of 11+ blocks) —
      it now sits after the loop and self-built modules validate
      past the kernel templates; (33) statement if/match with
      assignments inside arms lost the rebound register (boot
      writes locals; the IR now carries assigned names through
      the join as params, each arm snapshotting the entry state
      so later arms never read earlier arms' rebinds). Defect
      30's rho-side twin: run.rho's in-process interpreter still
      kept branch/return transfers in fixed keep[8] buffers —
      sized to the arity now (12-lane rows through fn returns
      pinned in the floor). Floor: tests/ir/enums.rho — ctors,
      guards, or-patterns, literal patterns, struct-form,
      nested enums, mixed-lane bit-parking (f64-in-i64,
      u8-in-i64), 12-lane rows, enum ==/!=, as i32, match as
      expression, loop-carried reassignment — byte-identical
      stdout through boot and self. White-box 137/137; suites
      122/122; selftest 1654; gate green.
- [x] **H1.18** Emitter IV — slices & strings (B7.3 scope), same
      laws; format/accumulator battery in the floor, including the
      loop-accumulate idiom `s = s + piece` at scale. DONE
      2026-10-02: the Buf2 row model (data ptr, len as two
      adjacent i32 vregs, sretain/srelease managed) — literals in
      the pool, params/rets/call args as multi-value rows,
      len/index (bounds panic)/open-end slicing, `+` concat
      (left-spine flattening, all-literal pool folding, the
      pairwise k.strcat2 shape), content ==/!=, `[]T` make both
      forms + slice literals + element stores, string struct
      fields through the walker; the format directive walk
      (widths, aligns, zero-pad, x/X/o/b bases, float precision,
      {{ }} escapes, format() as a value) in kernel_flt
      (sprint_bits/sprint_f64_fix). BOTH append shapes — `s = s +
      piece` and `s += piece` — route through k.append (in-place
      when heap-resident rc==1 with slack; the O(total) law
      pinned at 60- and 40-iteration scale in the floor). Numeric
      compound assignment (the S5 family) refuses with H1.19's
      name. Floor: tests/ir/strings.rho (boot-identical; the
      floor manifest grew). White-box 139/139; selftest 1654;
      gate green.
- [x] **H1.19** Emitter V — closures, variadics, labels, TCO,
      if/match as expressions (B7.4 scope), same laws; plus the
      S5 numeric compound-assign family (`+=` beyond buffers,
      `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=` on
      every lvalue shape — boot's load/op/store ladder with the
      shift-amount mask; tests/lang/compound_test.rho +
      tests/lang/labels_test.rho join the differential floor).
      Slices: (1) S5 + value-position if/match/block + named fn
      values [landed 2026-10-02, b7b1fc1]; (2) closure literals
      — the counted capture box: scoped capture scan at the
      lowering door (first-use order, shadowing-exact), box
      alloc + width-aware lane stores (managed captures retain),
      one synthetic walker Layout per managed box (rides
      ls.walkers; gen_walker_fn loops ftys), the closure body as
      an IrFunc with box param 0 and capture reads as box loads
      (+1 per read — the counting law), IrOp.CloRef(name, box),
      table entries direct for box-carrying targets (no
      trampoline), 051_closures_test.rho boot-identical through
      self [landed 2026-10-02 — see the status log: defects
      34-38, the nested-capture chain, tests/ir/closures.rho];
      (3) variadic packing + the labels floor row
      (tests/lang/labels_test.rho in, tests/ir/labels.rho
      pinned) [landed 2026-10-02 — value-element rest slices;
      managed ELEMENT kinds ride H1.20's walker family]. DONE.
- [x] **H1.20** Emitter VI–VII — generics, trait dispatch, weak,
      statics, intrinsics (B7.5/B7.6 scope), same laws. Slice 1
      (generic free fns) DONE: the checker instantiates at the
      call site (first-use order, targs-keyed clone names, dedupe
      by decl+args), the driver lowers the registry after the
      module walk (nested instantiations grow it mid-walk), the
      lowering replays the inference to route calls to clones,
      and gen_module pre-reserves every fn index + result count
      (forward calls — the registry trails its callers). Slices
      2-3 (generic structs/enums at use + generic-owner methods)
      DONE: field projection substitutes the receiver's instance,
      enum ctors route per-instance at every ctor shape (call,
      method, field, path — the instance from the checker's
      want-driven type), low_variant_ctor reads payloads off the
      instance clone, and a generic-owner method (the prelude's
      Option.get family) instantiates per receiver into the same
      registry (the bare self binds at the owner instance); the
      driver skips generic-owner decls. Slice 4 (weak views)
      DONE: weak.from, exact wrc counting, w.get() through the
      Option instance row, masked death (the 032 row's row-
      equality compare rides the comparison slice). Slice 6
      (statics + intrinsics) DONE: static mut as mutable globals
      with comptime inits, module-private; the intrinsics window
      gated (both checkers). Slice 5c (operator-trait dispatch)
      DONE: a visible impl Eq replaces the default entirely
      (a == b is a.eq(b), the operands' +1s moving into the call;
      enum receivers pass raw row operands), != negates, and a
      visible impl Ord carries < with its three derivations —
      only plain impls dispatch (ImplSym.generic skips the generic
      family until the registry waves cover it). Slice 7a (managed
      payloads in enum rows) DONE: string/slice payloads park as
      lane pairs under the borrow law (rows carry no +1; boot's
      ty_is_pair), the ctor/binder pair branches copy two lanes,
      == compares content in the live variant's own lanes through
      k.strequal, .hash() folds through k.fnv_str, the engine plans
      grew two-offset CStr slots, and generic instances carry
      managed payloads (Opt[string] through the GInst row). Slice 7b
      (managed slice ELEMENT kinds) DONE: []string literals park
      (ptr, len) pairs in 8-byte cells (the borrow law — no walker,
      the counts leak until 0.2, boot's law), rc struct-reference
      elements stamp the per-kind walker (a new WalkStamp IR op —
      the table id assigns at gen, EqStep's law; the walker releases
      each cell at the block's death), managed slicing retains per
      copied cell, managed fills retain beyond cell 0, string rest
      packs ride the packer, index reads own their +1 (rc retain /
      string sretain), and index stores retire the old cell (rc) or
      the old pair (string) before writing both lanes. Slice/fn
      ELEMENT kinds still refuse (nested managed pairs ride later).
- [x] **H1.21** `fmt` (B8.1 scope): canonical printer, comment law,
      fixpoint, round-trip identity; the mirror formats its own
      source. DONE: fmt/lib.rho mirrors boot's fmt.c law-for-law
      (2-space indent, one stmt/line, trailing aggregate commas,
      the block-tail law, precedence-aware parens with the
      struct-lit-in-condition and as-receiver laws, the comment
      side-table replay with per-field/variant line stamps, the
      exact runtime float text — the digit core moved from the
      driver and g17 rides it back through a re-export). The verb
      (driver.fmt_source) enforces re-parse + fixpoint as hard
      errors; fmt_file_out splits the two rounds across processes
      for files beyond one instruction budget (the 5.2k-line
      facade). The gate's leg 2e formats every compiler/std source
      twice and byte-compares (the mirror formats its own source);
      boot fmt gained defects 52-55 fixes on the way (an unfoldable
      block expression doubled its `;`, the variant binder
      shorthand dropped every binding, an `as` receiver lost its
      parens, and the mirror's impl body accepted a trailing comma
      spec §4.2 refuses), the fmt battery grew tests/ir, and the
      mirror's NUL/invalid-UTF-8 string bytes escape as \xNN
      (content survives; boot's C strings drop NULs silently).
      White-box 171/171 (8 new: canonical goldens captured from
      boot, the comment law, float text, fixpoint, NUL, UTF-8).
- [x] **H1.22** `test` package (B8.2 scope): file tests + white-box
      blocks, isolation, name-sorted collection, filter, honest
      zero-match exit 1; self re-hosts its own suites under its own
      runner.
- [x] **H1.23** Determinism + symbols (B8.3 scope): byte-identical
      rebuild canary, symbol policy, `--emit-wat`.

## H2 — exit gates

- [x] **H2.1** Full floor: the differential runner over every suite —
      lang, modsys, eq, print, params, strops, multiline, diag,
      robust — plus the corpus; identical stdout + exit everywhere;
      the conformance map covered by both compilers, no empty rows.
      (DONE 2026-10-04: floor.txt 26/26 + floor-full 130/130 green;
      031 and std.wasm cut to Phase N as interpreter-throughput
      rows — their loops need >2^36 outer fuel under double
      interpretation, the inner program budget never moved. Waves:
      the // set: overrides, the fmt anchor law, Show routing,
      slice fields, the generics emit ladder, impl-Eq dispatch,
      the RHO_FUEL knob, the six-defect set — see the status log)
- [x] **H2.2** Self chain: mirror → child → grandchild, graded
      behaviorally; the ring (boot → self → hello → run) pinned and
      time-capped; boot retires to reference/trust root.
      (DONE 2026-10-05/06: both roads green and byte-identical —
      the wasmtime road (tools/ring.sh: boot == mirror ==
      child/grandchild on hello bytes + the defect-80 500k
      eq-abort row + the closure-lanes native row, all capped) and
      the interpreter road (the in-process child completes in
      ~35 CPU-min post-d78/d80 — the >6h deaths were the defect-80
      memo leak amplified inside the interpreter's own kernel;
      the interp-built child is BYTE-IDENTICAL to the wasmtime
      child, 1980861 bytes, verified on the final post-defect-83
      tree). boot now serves as the reference/trust root; the
      self compiler carries the language forward.)
- [x] **H2.3** The 0.2.0 release: prebuilt `rho-boot` binaries for
      **darwin/aarch64** (Apple Silicon — macOS is aarch64-only; no
      darwin/amd64 artifact), **linux/arm64**, and **linux/amd64**,
      plus the compiler as one wasm module. Release gate: the full
      suite green on every platform and the determinism canary
      byte-compared across all three; SHA256SUMS; English
      RELEASE.md.

      (DONE 2026-10-05/06: dist/ carries rho-boot-0.2.0-{darwin-aarch64,
      linux-arm64, linux-amd64} + rho-0.2.0.wasm + SHA256SUMS, built by
      tools/release.sh. The amd64 artifact builds inside alpine's
      native musl gcc under qemu (the host musl cross is a broken
      install); the arm64 through the messense cross; the wasm
      determinism double-built byte-identical + wasm-validates.
      VERIFICATION on every platform: hello smoke + the FULL suites
      (154/154 under docker linux/amd64-qemu AND linux/arm64-native,
      canary byte-compared against the committed pin on all three
      builds). Getting there forced the portability set (musl GCC's
      stricter analysis: format-truncation math, the negative-left-
      shift UB in the sleb decoder, POSIX symbol visibility) and the
      distributed-layout std/ fix (mods_std_dir probes beside-then-
      parent). RELEASE.md documents the artifacts + the ring.)

### H.ty.shift-lit (registered then CLOSED-PHANTOM, 2026-10-31, session 105): the "shift-typing divergence" was the corrupted child, not the law

Registered on the C-4 probe's evidence (mask constants folding
differently per road), then REFUTED by direct probes the same
day: the two compilers AGREE on every shift-typing form — bare
`1 << 62` masks to 2^30 on BOTH roads ({} passes no integer
want: `printf("{}", 3000000000)` refuses 'does not fit i32' on
both), `let a = 1 << 33` = 2 on both, and the operator want-chain
propagates identically (`m: u64 | 1 << 60` = 2^60|5 on both,
`q: u64 >> 32` exact on both). The observed per-road differences
were N1.isl-lane's fold corruption misread as a typing law —
the probe's masks folded through the child's corrupt const-shift
seat. CLOSED with the law PINNED in
tests/lang/shift_mask_law_test.rho (extended the same session:
the {}-arg masked forms and the |-chain's want propagation ride
the row) — any future true divergence now has a red seat. The
row stays in the file as the record: registrations are refutable,
and this one was refuted the honest way.

### H.emission.direct (landed 2026-11-11, session 149): the dispatch tower's forward edges become direct branches — and the 6x self-vs-boot gap is measured for the first time

The self backend's lowering is a DISPATCH LOOP by design (irgen.rho's
own words: "correct for every reducible or irreducible CFG … with
structured emission a later optimization"): one wasm block wrapper per
IR block, a `br_table` on the current-block local, every edge setting
the state and branching back to the loop head. That deferral had never
been priced. MEASURED, with the arithmetic held identical and only
the control-flow shape varied (20M iterations, two f64 ops each):
structured loop 32.4ms vs the same work behind a two-block dispatch
tower 311.4ms — **9.6x for the dispatch alone**. On real artifacts:
a_sum 12.0ms (boot) vs 78.8ms (self); the n-body inner loop 312ms
(boot) vs 1873ms (self).

THE LANDED CUT (this row): a FORWARD edge needs no tower at all — from
body bi the wrappers B(bi+1)..B(n-1) are still open, so `br t-bi-1`
lands exactly on body t (bodies follow their wrapper's end). Term.Br
and both Term.BrIf arms now emit the direct branch when the target is
ahead and keep the state+dispatch for back edges (where the header
sits outside every body, so no label encloses it). ~40 lines, no
analysis pass, and the fallback is unchanged: anything odd still
dispatches.

MEASURED AFTER: a_sum 78.8 -> 39.8ms (2.0x), the n-body inner loop
1873 -> 584ms (3.2x) — the self road's gap to boot falls from 6.0x to
1.9x (pat) and 3.4x (a_sum). The rest is the per-iteration BACK-EDGE
dispatch (the loop header is only reachable through the tower) plus
the tower's own block-boundary spills.

Witnesses: diffself green floor 59/59 (wasm target, boot vs self
byte-equal stdout + exit), suite 608/608, selftest 2325/0,
battery_wasm 15/15, battery_wasm_v2 12/12, the self canary rebuilt
byte-identically and wasm-validated, the pinned self canary refreshed
in this commit (a deliberate emission change: seed.self.wasm +
seed.self.sha256), fmt fixpoint on the touched file, INC_VTAG
re-keyed (8581796623498146545, 192 files). The boot canary
(seed.wasm) is untouched — boot's emission does not move.

REGISTERED NEXT (the rest of the gap): structured frames — emit a
natural loop's body inside `block(exit){loop(header){…}}` so the back
edge is `br $header` and exits are `br $exit`, with a label stack for
multi-level breaks and a bail-out to the tower for anything that does
not fit; then the if/else joins. That is the general relooper-lite and
it is what turns the remaining 1.9x/3.4x into parity.
