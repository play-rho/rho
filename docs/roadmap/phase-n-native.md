# Phase N — native backends (0.3.0; after Phase E; self-hosted side only; the language never changes)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Scheduled as the 0.3.0 release on 2026-10-07 (plan §2.4, D35); until
then this phase carried only the "0.2.x+" label and no date, which is
why the pre-split roadmap carried it ABOVE Phase W — the position is
historical (the 2026-10-01 re-order directive is logged in
[`docs/status-log/2026-09-30--10-03.md`](../status-log/2026-09-30--10-03.md)),
the version is 0.3.0. Two surface
moves ride the wave (plan §2.2 step 4, §2.4): the index **tightening**
to `usize`-exactly — the single breaking window of the 0.2.x line —
and `intrinsics.native` (D6).

- [ ] **N1.0** Backend internals land per the H1.1 interface: shared
      regalloc + ABI tables + asm infra extracted from the wasm
      backend's shape; darwin/arm64 = arm64 codegen + darwin tails;
      linux/amd64 = amd64 codegen + linux tails; linux/arm64 is then
      the matrix combination, nearly free. The differential runner
      grows a native leg: same corpus → same stdout + exit, binary
      spawned instead of interpreted.
      THE LANDED RECORD — one pointer per slice; the full text,
      verbatim, lives in the two slice archives — slices 1–11 in
      [`2026-10-04--10-10-n1.0-slices.md`](../status-log/2026-10-04--10-10-n1.0-slices.md),
      H1a through the H3 cuts in
      [`2026-10-11--10-12-n1.0-slices.md`](../status-log/2026-10-11--10-12-n1.0-slices.md):
      [slice 1 landed 2026-10-04: libs/compiler/backends/native — full record in the slices archive
      [slice 4 landed 2026-10-07: the arm64 integer ISel — full record in the slices archive
      [slice 5a landed 2026-10-07 (f9738e3): ISel Load/Store on — full record in the slices archive
      [slice 2 landed 2026-10-05: the static ELF64 writer — full record in the slices archive
      [slice 5c landed 2026-10-09 session 23 (523d620): Br block — full record in the slices archive
      [slice 6a landed 2026-10-09 session 23 (c1db3ee): in-module — full record in the slices archive
      [slice 5d landed 2026-10-09 session 23 (0a89474): — full record in the slices archive
      [slice 6b landed 2026-10-09 session 23 (d484fd8): the tiny — full record in the slices archive
      [slice 7a landed 2026-10-09 session 24: the F64 lane on — full record in the slices archive
      [slice 7b landed 2026-10-09 session 24: the F64 lane on — full record in the slices archive
      [slice 8 landed 2026-10-09 session 24: the driver seam — full record in the slices archive
      [slice 8b landed 2026-10-09 session 24: the f64 memory — full record in the slices archive
      [slice 8c landed 2026-10-09 session 24: the literal — full record in the slices archive
      [slice 8d landed 2026-10-09 session 24: loops through — full record in the slices archive
      [slice 8e landed 2026-10-09 session 25: the integer — full record in the slices archive
      [slice 8f landed 2026-10-09 session 25: the CLI target — full record in the slices archive
      [slice 8g landed 2026-10-09 session 25: the differential — full record in the slices archive
      [slice 8h landed 2026-10-09 session 25: the cross-module — full record in the slices archive
      [slice 8i landed 2026-10-09 session 26: the spill — full record in the slices archive
      [slice 9a landed 2026-10-09 session 26: the mnemonic — full record in the slices archive
      [slice 9b cut 1 landed 2026-10-09 session 26: the runtime — full record in the slices archive
      [slice 9b cut 2 landed 2026-10-09 session 27: the bump — full record in the slices archive
      [slice 9b cut 3 landed 2026-10-09 session 27: nprint_i64 — full record in the slices archive
      [slice 9b cut 4 landed 2026-10-09 session 27: Term.Trap — full record in the slices archive
      [slice 9b cut 5 REGISTERED 2026-10-10 session 28: the — full record in the slices archive
      [slice 9b cut 5 LANDED 2026-10-10 session 28: the runtime- — full record in the slices archive
      [slice 9b cut 6 REGISTERED 2026-10-10 session 28: the — full record in the slices archive
      [slice 9b cut 6 LANDED 2026-10-10 session 28: the INTEGER — full record in the slices archive
      [slice 8j landed 2026-10-09 session 26: the disp32 frame — full record in the slices archive
      [slice 10 REGISTERED 2026-10-09 session 26 (docs-only — the — full record in the slices archive
      [slice 10 LANDED 2026-10-10 session 28: index AND bounds — full record in the slices archive
      [slice H1a REGISTERED+LANDED 2026-10-11 session 33: the buf — full record in the slices archive
      [slice H1b LANDED 2026-10-11 session 33: the kernel block — full record in the slices archive
      [slice H2a LANDED 2026-10-11 session 34: the walker — full record in the slices archive
      [slice H3 LANDED 2026-10-11 session 35: strings + print — full record in the slices archive
      [slice H3 cut 2 LANDED 2026-10-11 session 35: the sub-32 — full record in the slices archive
      - H3 CUT 3 (2026-10-11 session 36): THE CONCAT FAMILY LANDED — full record in the slices archive
      - H3 CUT 4 (2026-10-11 session 37): THE EPRINTF-INT TWINS — full record in the slices archive
      - H3 CUT 5 (2026-10-11 session 37): THE LOOP-CARRIED BUILDER — full record in the slices archive
      - H3 CUT 6a (2026-10-11 session 37): THE TEXT DIRECTIVES — full record in the slices archive
      - H3 CUT 6b (2026-10-11 session 37): THE INT DIRECTIVES — full record in the slices archive
      - H3 CUT 6c (2026-10-12 session 38): THE BASE FAMILY — full record in the slices archive
      [slice 11 REGISTERED 2026-10-10 (docs-only — nothing here — full record in the slices archive

      NEXT (the live view): the NATIVE ROW SURFACE (registered
      below — session 43's finding: the aggregate fmt hole's real
      blocker); the cross-module `Call` surface both isels still
      refuse; f32's isel seat
      (native36; F3 closed the f64 hole below) — and the W.TV
      velocity ledger rows (TV1/TV2/TV4 DONE); then the N1.x row
      below.
      [the native ROW SURFACE REGISTERED 2026-10-13 session 43
      (docs-only): the aggregate fmt holes are NOT a fmt-surface
      cut — their blocker is the ROW itself. The isel seats only
      the 2-lane Buf2 pair (slot_pair_ok: both vregs Buf2-typed,
      idx <= 1); a tuple past two lanes cannot exist in native
      code at all today (even unprinted — `let t = (1,2,3);`
      refuses at the isel's slot_set gate), and the wasm lane's
      whole aggregate rendering (fmt and beyond: tuple binds,
      element access, tuple returns) rides multi-lane register
      rows. THE ARC: (a) the isel's row law — SlotGet/SlotSet
      over N-lane rows, row-typed vreg groups in the regalloc
      (or the per-lane discipline the buf2 pair already uses,
      generalized); (b) the lower's row materialization for
      tuple literals/vars on the native road; (c) THEN the fmt
      walk (the walker design is drawn: the wasm lane's
      tuple_show_parked twin over the nb composites — nb_append
      literals, nb_appbool/nb_appi/nb_appu/nb_appflt elements,
      the sub-builder law with the pads/append or pads/write/
      pads tails; u64 elements print UNSIGNED — the wasm road's
      observed law; Show elements keep a named refusal, f32
      elements ride the isel's own f32 gate). native34 = the
      suite (byte-identical on all three roads once landed),
      native40 pins the format verb's gate until then.]
      [slice SA — the stack-args slice, LANDED 2026-10-13
      session 43: args past the seats on BOTH ISAs — the isels'
      "stack args are a later slice" refusals are gone. The
      landing seats per class (amd64 rdi..r9 + xmm0..7, arm64
      x0..x7 + v0..v7; a Buf2 takes two GPR seats whole, never
      split across the edge) and the overflow rides the caller's
      OUTGOING WINDOW: amd64 [rsp] stores, disp8-capped at
      ARGWIN_CAP=12 slots, sub/add imm32 16-aligned around the
      call, landing at [rbp+16+8si] through the r10/xmm15
      shuttles AFTER the pm (both outside allocation); arm64 the
      reg loads PRE-sub, then sub S (16-aligned), the S-
      compensated stores through x11/d31, landing at [sp+fsz+8si]
      after the pm. THE REVIEW CATCHES (the inherited draft's
      audit): (1) THE D16 SHUTTLE — v16 is ALLOCATABLE and the pm
      may land a float param's home there; a d16 landing read
      would clobber it — d31 (the def park) shuttles now; (2) THE
      imm12 REACH — the 32760 frame cap bounds slot reads but NOT
      the window reads (the landing at fsz+8si, the call-site
      s+off): mn_ldr_x_imm smears past imm12 into Rn (a corrupt
      encoding) and arm64_dspill_load MASKS (a silent wrong
      slot) — both paths refuse by name now; (3) native34's
      printf-first rewrite orphaned the format verb's aggregate
      gate — native40 re-pins it; (4) the ARGWIN_CAP refusal was
      unpinned — native39 (21 int params) refuses on both ISAs.
      native38 = the suite (the int edge 7, the float edge 9, the
      mixed spread, cap12, cap18 — amd64's 6+12 building edge —
      a nested call feeding a window arg, values live across),
      byte-identical on all three roads via native_diff; battery
      93/93. THE COLLISION LESSON, AGAIN: native_smoke and
      native_diff (any two rho-self users) must run SERIALIZED —
      build/selfcli.txt is one shared file.]
      [f64 hole REGISTERED 2026-10-12 session 38 (docs-only):
      sprint_f64/sprint_f64_fix ride the bn_* bignum kernel
      family (the R/S big-rational long division — bn_set64,
      bn_shl, bn_mul10, bn_cmp, bn_sub, bn_is_zero over a
      320-bit scratch); a hand-authored mnemonic port is a
      multi-cut lift. CUT F2: the R/S walk — X scaling, the
      shortest-roundtrip digit generation (sprint_f64's law), a
      render-to-buffer twin. CUT F3: the fixed-precision law
      (sprint_f64_fix: the kept window + guard digit, half-even,
      the 9-carry chain) and the f64 hole unrefuses — {:.N}
      first, then bare {}; native17 becomes the float suite. The
      wasm lane stays the reference; every row byte-identical on
      all three roads.]
      [CUT F1 LANDED 2026-10-12 session 40: the bn_* cores
      natively, both ISAs — the wasm kernel_flt lane's exact
      algorithms hand-ported over its own memory law (40 u32
      limbs little-endian, the top count in the u32 word at
      base-4, ops iterate [0, top]; the registration's "five
      64-bit words" was the estimate, the lane's own 40-limb
      layout is the law). Registered in the rt tables both ISAs,
      leaf fns, caller-saved seats only. The exec proof: the
      smoke's amd64bn/arm64bn rows — a 15-line walk over all six
      kernels (tops, cmp's three verdicts across equal/differing-
      limb/differing-top slots, shl's limb-move + within-limb
      carry chain through a 68-bit shift, sub's borrow chain
      proven by re-deriving 3 from 2^68-(2^68-3), mul10's top
      extension, is_zero on zero and nonzero, set64's stale-range
      clear — an uncleared limb1 flips the verdict), one value
      per line, byte-identical on both ISAs, exit 7. The walk's
      helper set (11 new mnemonics) battery-pinned against the
      system assembler. THREE first-exec catches: (1) the r32
      disp8 twins lacked the rsp/r12 index-none SIB — a [r12-4]
      top-word read ate the NEXT instruction's first byte (the
      7a/7c lesson, third occurrence); (2) MOVN W clears the
      high half — the cmp's -1 printed 4294967295 through an i64
      consumer until MOVN X seated it full-width; (3) the arm64
      LSL immediate moves BOTH UBFM immediates (#(64-s),#(63-s) X,
      #(32-s),#(31-s) W) — the X draft pinned imms at 63 and only
      the assembler cross-check caught it. THE F2/F3 SURFACE IS
      UNBLOCKED: the kernels exist on both roads, battery-pinned
      and exec-proven.
      [CUT F2 LANDED 2026-10-12 session 41: the float text law
      natively, both ISAs — nflt_sprint(v, out) -> L, the wasm
      lane's print_f64/sprint_f64 law in one rt fn (the specials,
      the R/S walk over the bn kernels — X scaling, leading-zero
      skip, 17 significant digits + guard, half-even with the
      9-carry chain, trailing-zero trim — and the notation render,
      fixed iff 0 <= exp10+4 <= 24 else scientific with the
      three-digit exponent), plus bn_digstep, the digit-step twin
      (R *= 10; while R >= S: R -= S, dig++ — kf_next_dig's port,
      the pointers on callee-saved seats across the nested kernel
      calls). THE EXEC PROOF: the smoke's amd64f64/arm64f64 rows —
      20 lines, the wasm sprint goldens (0/-0, 1.0/-1.5, 0.1, 0.3,
      pi, 1e-4, 1e-5, 1e21, 1e22, 5e-324, min-normal, max,
      1.2345678901234568e20, 0.6561, 1/3, inf/-inf/nan),
      byte-identical on both ISAs, exit 0. SEVEN new mnemonics
      battery-pinned against the system assembler (amd64
      shl_r64_imm / the movq xmm<->gpr pair / the byte idx
      ldrb8/strb8 pair with the rbp/r13 disp8-0 escape; arm64 the
      FMOV Xd,Dn / Dd,Xn pair), 92/92. THE DEBUG STORY — FIVE
      first-exec catches on the amd64 draft, the deepest found by
      qemu -d cpu/exec traces + sentinel bisection (gdb ptrace is
      dead inside the emulated container): (1) THE PARK ALIAS —
      the i/guard park at [rsp+56] ALIASED R's count word at
      [60..63]: every i write zeroed R's top (mul10 silently
      degenerated to limb0-only math — right digits, wrong law),
      and mul10's extension store wrote count=1 into i's high
      half → i ≈ 2^32 → the wild [rbx+i] dig store — the 0.1
      segfault at iteration 11, exactly when R's limb0 crossed
      2^32 and fired the first extension (0.5 survived: R was 0,
      no extension ever); the park moved to +48, the gap between
      out and the slot headers, and the frame comment now carries
      the law; (2) THE FRAME OVERFLOW — DIG[24] at +400 ends at
      +424, one byte past a 416 frame into saved r13's low byte
      (dig[16] silently corrupted it) — the frame is 432;
      (3) THE UNZEROED SLOTS — the wasm lane rides zeroed STATIC
      memory, a stack slot arrives with the previous call's
      garbage, and bn_set64 reads the count word at base-4 as its
      stale-range TOP — a garbage top walks the clear loop off
      the frame, and garbage limbs above a real top break
      bn_cmp's zeroed-slot invariant — the prologue now zeroes
      [rsp+60, rsp+396) whole (42 qwords, out parked FIRST: the
      zero loop's cursor clobbers rdi); (4) THE EXPONENT'S ZERO
      TENS — e308 rendered e38: once the hundreds digit rode, the
      draft fell into the two-digit form's <10 skip and dropped
      the zero tens — the wasm law's three-digit form is
      hundreds, tens UNCONDITIONAL, ones; (5) the arm64 twin's
      own — the save block (x30 pre-store + 32 more) originally
      let x21 land ON x30's slot (epilogue read x30 from x20's
      slot), mn_movabs is AMD64-ONLY (it emitted 48-B8 garbage —
      SIGILL on first exec; arm64 constants ride the movz/movk
      ladder), and the newline write's sp seat rode the
      REGISTER-MOVE form (reads XZR — write(1, NULL, 1), silent
      EFAULT; sp seats ride ADD-immediate — the 7a/7c law, again).
      F3 UNBLOCKED: sprint_f64_fix + the f64 hole unrefuses,
      native17 becomes the float suite.]
      [CUT F3 LANDED 2026-10-13 session 42: the fixed-precision
      float text + THE F64 HOLE UNREFUSED, both ISAs. THE CORE:
      nflt_sprint_fix(v, prec, out) -> L, the wasm lane's
      sprint_f64_fix law — the R/S walk extended past the
      significant window (needed = X+prec+1 digits), the kept
      window A (intc = max(X,1) integer digits then prec
      fractional digits, zeros where the exact digits ran out),
      the guard at idx = X+prec, half-even (the tie broken by
      dig[idx-1]'s parity, idx 0 rounds down), and the 9-carry
      chain (a full window carries into a leading '1'; prec 0
      prints no point; inf/nan as-is; -0.0 keeps its sign).
      SIZED AT THE DIRECTIVE DOMAIN, NOT THE GOLDED WALK'S
      REACH: the checker caps prec at 99 and X runs to 309 (max
      f64), so DIG[416]/A[416] (needed <= 409, total <= 408) —
      the inherited draft's DIG[48]/A[48] wrote past the frame on
      any {:.N} over ~1e47 (the previous session's unfinished
      state: its own probe table carried the max-f64 row that
      smashed the 48-byte window). TWO FIRST-EXEC CATCHES ON THE
      AMD64 DRAFT: (1) THE PHANTOM CARRY — the '1' flag cell
      kept `up`'s 1 through a chain that STOPPED on a digit
      (0.3{:.17} printed "10.29..."): the chain now RESETS the
      cell, only the full-window walk-off rewrites 1; (2) the
      probe's own out window was 96 bytes for a 411-byte render.
      THE ARM64 TWIN (first-exec clean): the sprint's own save
      block/frame law, prec as the +56 WORD (mn_str_w_imm — a
      qword there aliases R's count word at [60..64), the amd64
      +56 lesson), idx RELOADS from its park after the
      half-even's bn_is_zero call (the bn kernels clobber
      x9-x12), work frame 1248. THREE mnemonics battery-pinned
      against the system assembler (mn_add_rr — pre-existing,
      first pins now; the mn_str_w_imm/mn_ldr_w_imm pair), plus
      the F3 pooled-build rows (the composites' dep set: the
      bn_* family, k.append's nmemcpy/nalloc/k.alloc/k.free
      chain), 92/92. THE UNREFUSE — BOTH fmt lanes: the format
      verb rides nb_appflt(sb0, sbl, v, prec, width, zalign)
      (prec < 0 = the bare {} hole), printf/eprintf ride
      nflt_print(fd, v, prec, width, zalign), both ISAs, over
      the SHARED nbapp tail — which grew a frame PARAMETER and a
      print_mode emit (nwrite vs k.append) and lost its
      frame-top assumption: the LEFT/CENTER space fills now ride
      the value-move's src END (P+L, still in the cursor
      register after the loop; the int cores' render happened to
      end at the frame top, the float composites' does not — out
      sits below the top by a runtime L), and the CENTER fills
      SWAPPED (top first — the bottom fill used to destroy the
      src end). The parks ride [sp+0..40), the render at the
      frame top-416, pads reaching down at most the 1024 width
      cap (bottom >= sp+43). THE ISEL GREW: arm64 frames past
      the 4095 raw imm12 split into 4095-byte sub/add chunks
      (the 32KB STR-reach ceiling; the float suite's main() was
      the first past the cap). F32 keeps a NAMED refusal (the
      isel's lane law has no f32 seat — native36 the gate; the
      gate sits BEFORE the expression walk, the f32 vreg's own
      birth). THE PROOFS: the smoke's amd64f64fix/arm64f64fix
      rows — 35 lines, the wasm fix goldens (the specials, the
      ties 0.25/0.75/0.125/0.5/1.5/2.5, the 0.35 non-tie, the
      9-carries 0.999/9.9999, the tinies 1e-10 at prec 30/2,
      the 309-digit max rows bare and padded, prec 99),
      byte-identical on both ISAs, exit 0; native17 REBORN as
      the float suite (23 rows over printf's bare/{}/.N/
      width/align/'0'/specials/stderr + the format verb's
      builder lane, byte-identical on all three roads, riding
      native_diff's differential list + the smoke's leg 3 with
      its key-row assertions); native37 the minimal build gate
      (the suite's build outruns the interpreter's per-case fuel
      inside rho test). THE H3 TAIL IS CLOSED for f64: the fmt
      surface's remaining gates are f32's seat and the aggregate
      holes.]
      [format verb — CUT 7a LANDED 2026-10-12 session 38: the
      render-into-buffer cores, both ISAs, battery-pinned and
      exec-proven (the smoke's sprint sections print -42,
      18446744073709551615, ff byte-identically on both ISAs);
      unused by the lower until 7b. THE CORES: nsprint_i64/
      nsprint_u64(v) -> (P,L) — the printer law's digit walk
      into the red zone with NO write (the caller appends the
      slice immediately; one push of margin), the sign seating
      BELOW the digits (P = cursor+1-sign; the first draft
      dec'd TWICE leaving a garbage gap — the od -c catch);
      nsprint_bits(v, base, upper) -> (P,L) — the letter-offset
      law, no write; npadb(pair_p, pair_l, cnt, sp, sl) — npad's
      clamped-append twin TAIL-JMPing into k.append (cnt >u sl
      passes the pair through; the standalone probe refuses on
      the dangling fn_k.append label — the pin rides the pooled
      multi-fn image with the driver's full k-set). TWO MORE
      ALIAS LESSONS, both caught at first exec: (1) Asm.finish
      does NOT patch arm64 branch notes — finish_branches() does
      (a body built with finish() silently emits zero-displacement
      branches — an infinite self-loop under docker; the amd64
      rel32 finish refuses honestly); (2) Rn=31 in SUB-IMMEDIATE
      reads SP, not XZR (the register form reads XZR) — a
      hand-authored `sub x0, xzr, #1` materialized sp-1 (whose
      decimal render was the 15-digit red herring); wide negative
      constants ride the register-form NEG idiom (movz scratch;
      sub xd, xzr, scratch).
      CUT 7b LANDED (2026-10-12 session 38, SCOPED TWICE): the
      format verb's PLAIN STRING holes + literals — k.buf_alloc
      seeds the row, literal runs and string holes APPEND
      (k.append), the len riding the buffer header (Load np-8
      after every append — the native buf_alloc returns ONLY the
      ptr, its rdx lane carries nothing, so the len seeds as
      Const 0); the scanner is the printf walk's own grammar
      with the flush swapped (one scanner, no duplication);
      native20 is the suite (both ISAs byte-identical with wasm:
      two-string holes, the {{}} fold, the empty form, the
      past-cap GROW row, the nested format feeding another).
      THE SECOND FIRST-EXEC CATCH: the BOOL hole's SECOND arm
      (the false arm — code-symmetric with the true arm) faults
      on amd64 while the true arm and every string shape ride
      clean on both ISAs (the park law is through-memory, so
      the callee-saved borrows are not it; the dump verb shows
      only the wasm lane — the native IR walk needs its own
      dump hook); the bool hole REFUSES BY NAME pending that
      debugging.
      THE FIRST-EXEC LESSON — THE RED-ZONE LIFETIME LAW: the
      nsprint cores' slices die under k.append's own prologue
      pushes (a printf-lane consumer is a syscall writer that
      never touches the stack; a builder consumer nests frames
      immediately) — int holes REFUSE BY NAME pending the
      COMPOSITE APPEND CORES (one rt fn per shape: scratch in
      its own frame ABOVE the nested append — nb_appi/nb_appu/
      nb_appb + the zfill twins, which also internalize the
      pad/zfill paths; npadb-in-lower was transitional and its
      grow path faults under the tail-jmp — the pad folds into
      the composites); directives inside format() refuse by
      name the same way (one refusal per fixture — a build stops
      at the first — so the bool/int/directive/aggregate gates
      ride native31/native32/native33/native34 — the aggregate
      gate is the 7b-polish defect fix: nfmt_hole_b lacked
      nfmt_hole's catch-all tail, so a tuple hole fell through
      SILENTLY and died in the isel under an unrelated slot_set
      message; the gate loop is down to native17 + those four).
      THE DRIVER LAW: npadb
      pushes only itself — a builder user always trips the k.*
      detection, and pushing the deps twice duplicated fn
      names.]
      [format verb's REMAINING CUTS REGISTERED: 7c — the
      composite append cores (the scratch law above), int holes
      + directives unrefuse inside format(), npadb retires or
      folds; the f64 hole stays gated inside format() until
      F1-F3 land.]
      CUT 7c-1 LANDED (2026-10-12 session 39): nb_appi/nb_appu
      (sb0, sbl, v, width, zalign) -> k.append's return — the
      whole padded render (digits, zfill zeros, space pads)
      assembles in the callee's OWN ~1.1KB frame and ONE nested
      k.append CALL reads it while the frame lives (the scratch
      law); zalign packs bits0-1 the align code + bit2 the '0'
      flag; the sign under zfill detected from the RENDERED byte
      (one code path serves both cores); center floors before /
      ceils after with zero-count guards. native32 = the suite
      (both ISAs byte-identical with wasm). FIVE first-exec
      catches, all encode-or-discipline: (1) emit_movsxd's modrm
      REVERSED (63 is a load form — reg=dst; the standalone
      widen never fired before because the cast fixture's widens
      all fed FUSED compares — a call-arg seat exposed it,
      printing a stale pool pointer); (2) mn_mov_mr/r_mr_disp8
      lacked the rsp-SIB (7a's lesson class); (3) mn_lea_rsp_off32
      wrote mod=00+16 instead of mod=10+128; (4) the SHR helper
      hallucinated a C8+rd short form — REX.W+CA is LRETQ (the
      center path executed a far return; the real form is C1 /5,
      and /4 is SHL — the third draft doubled the pad); (5) THE
      REGISTER DISCIPLINE on arm64: the P computation seats into
      x0 — k.append's first arg must arrive as the BUFFER, not
      the scratch (a one-digit render "worked" by copying the
      digit onto itself; the builder pair parks in x8/[sp+8]);
      and the zero-flag test rides a SCRATCH — the in-place
      subtract wraps codes below 4 into huge negatives and every
      '<'/'^' fell through to right-align. Remaining 7c gates:
      the bool hole's fault (the second-arm segfault).]
      CUT 7c-4 LANDED (2026-10-12 session 39): nb_appbool(sb0,
      sbl, v) — THE 7b SECOND-ARM FAULT'S CLOSURE, and the dump
      hook never needed: "true"/"false" render INSIDE the
      callee's frame with the branch in hand-written asm — the
      first draft's IR arms made the builder pair cross block
      edges (the isel's pairs-never-cross-edges law, the H1a
      honest gate's own text); owning the shape in rt dissolves
      the join entirely. native31 = the suite, both ISAs
      byte-identical with wasm. THE FORMAT VERB IS NOW FULLY
      NATIVE for scalars and strings on both ISAs — the
      remaining holes inside format(): aggregates (the
      nested-builder tuple/Show walk) and the f64 family
      (F1-F3).]
      CUT 7c-3 LANDED (2026-10-12 session 39): nb_pads(sb0, sbl,
      cnt) — the string directives inside format(): the value is
      an EXISTING pair (its len is an IR lane), so the pads
      count rides IR (width minus len) and only the clamped FILL
      belongs to rt (its own frame, one nested k.append — the
      scratch law; a nonpositive count passes the builder
      through unchanged). npadb RETIRES in spirit (its only
      would-be callers ride nb_pads; the dormant tail-jmp twin
      and its HS/JA boundary divergence go unlinked). native33 =
      the suite, both ISAs byte-identical with wasm. ONE more
      first-exec catch: the arm64 cursor seat read sp through
      the REGISTER-MOVE form — Rn=31 is XZR there (the 7a alias
      lesson's own class; sp reads ride ADD-immediate). THE
      FORMAT VERB'S INT/STRING/BASE SURFACE IS NOW FULLY NATIVE;
      the remaining gates inside format(): the bool hole and
      aggregates (the f64 hole rides F1-F3).]
      CUT 7c-2 LANDED (2026-10-12 session 39): nb_appb(sb0, sbl,
      v, bspec, width, zalign) — the base family (x/X/o/b) rides
      the same scratch law: bspec packs base + upper*256, the
      letter-offset walk (emit_sprintb's law, no sign lane —
      zfill's zeros start AT newP) over the SHARED pad/zfill/
      emit tail both composites now factor (the register
      contract documented at the tail). native35 = the suite,
      both ISAs byte-identical with wasm. TWO more first-exec
      catches: the amd64 decode's JAE rel32 wrote 0F 93 (SETAE's
      opcode half — a byte store through rbx) instead of 0F 83;
      the arm64 bspec compare repeated the zalign wrap lesson
      (the in-place subs destroys the fallthrough's code — every
      compare rides a scratch).]
- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign — the object
      format does not exist yet; ELF64 covers linux only), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg
      (registered as **N1.0 slice 9**, whose 9c carries this row's
      wording; the cross-module Call it needs is not registered yet).
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step. `std.regex`/`std.net`/`std.term` wait
      for this wave and are then the 0.4.0 register's last row.
