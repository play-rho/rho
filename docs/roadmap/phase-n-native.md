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
      [slice 1 landed 2026-10-04: libs/compiler/backends/native —
      the target descriptors with the ABI tables as data (aapcs64,
      sysv, win64's structurally different row, linux-arm64 as the
      matrix combination; the register files in canonical allocation
      order with reserved/callee-saved roles), the linear-scan
      register allocator (deterministic: intervals by start+vreg,
      first-free in canonical order, pressure spills the furthest
      end), and the asm emission infra (a Vec[u8] builder with
      labels and rel32 fixups, patched deterministically, unknown
      labels refuse by name). 8 white-box rows: the table laws, the
      scan (canonical order, expiry reuse, the float class, the
      spill law), the fixup math. [slice 3 landed 2026-10-07
      (e7f734d): the amd64 integer ISel — isel_amd64 lowers
      Const (mov/movabs), Bin (add/sub/imul/and/or/xor and the
      rcx-counted shifts), Cmp (FUSED into a following BrIf when
      its dst feeds nothing else — no setcc; else xor+setcc),
      and the empty-arg control flow over GLOBAL live intervals
      through linear_scan on a REDUCED file (rcx/r10/r11 never
      reach vregs — the shift count and the spill scratchs);
      spills ride [rbp-8k] behind a 16-aligned sub rsp; params
      land from the SysV argregs; everything else refuses BY
      NAME (floats, i32 lanes, calls, loads/stores, block args,
      >6 params). Pins: battery_native's five isel rows (the
      add's 21 exact bytes, movabs+sub, the 48-byte fused
      branch where a materialized cmp would run 52, the refusal
      family, the 13-live pressure row growing sub rsp) + the
      zz_native_demo =amd64isel (exit 43, hand-decoded) and
      =amd64iselbr (exit 7) images; native_smoke.sh execs both
      under docker amd64 (a DOWN daemon SKIPs leg 2 — the
      execution proof rides the next docker-up run; leg 1's
      byte images are already green). STRUCTURE LAW: a module
      importing package-absolute names (use ir.*) cannot host
      block cases (the as-root load fails) — its inline rows
      moved to battery_native.rho; reg_of went pub.]
      [slice 4 landed 2026-10-07: the arm64 integer ISel —
      isel_arm64, the amd64 twin over aapcs64: Const rides
      MOVZ/MOVN + MOVK 16-bit slice ladders, Bin covers
      add/sub/madd(and-xzr)/and/orr/eor + LSLV/LSRV/ASRV, Cmp is
      SUBS XZR (fused into the BrIf, else CSET via CSINC with
      the inverted cond), the empty-arg control flow is B/B.cond
      patched through the builder's new note_branch/
      finish_branches (rel26 for B, imm19<<5 for B.cond/CBNZ —
      the patch must hand back the POST-patch view, items()
      snapshots); the reduced file keeps caller-saved x0..x15
      (x16/x17 the intra-call scratch, x18 the platform
      register); spills ride [sp,#8k] behind a 16-aligned sub
      sp with no FP/LR save (leaf fns only); params stay in
      x0..x7. Pins: battery_native's four arm64 rows (the
      two-param add's three exact words, the MOVZ+sub shape,
      the fused-branch with PATCHED displacements +2/+3
      verified byte-exact, the refusal family) + the
      zz_native_demo =arm64isel image (11 words, hand-decoded:
      MOVZ/MOVZ/MADD/MOVZ/ADD/MOVZ/ADD/MOV/RET/MOVZ X8,#93/
      SVC #0 = exit 43) exec'd by native_smoke under
      linux/arm64 (docker daemon down at landing — leg 2
      SKIPs, the byte images pin green, the execution proof
      rides the next docker-up run). RHO TYPING: every arm64
      instruction word >= 0x80000000 must ride an i64 let
      (int literals default i32 and refuse), and every
      shift-composed operand needs its own (expr as i64). TAIL
      (ef5b21a): the wide-constant MOVZ+MOVK ladder byte-pinned
      (0x0123456789ABCDEF -> four exact words, the hw bits 1/2/3
      verified), the arm64 branch demo image =arm64iselbr
      (SUBS/B.GT+2/B+3/RET arms, exit 7), and smoke legs for all
      four ISel images (amd64+arm64 × straight+branch; docker
      daemon down at landing — leg 2 SKIPs, byte images green).]
      [slice 5a landed 2026-10-07 (f9738e3): ISel Load/Store on
      BOTH ISAs — amd64 disp8/disp32 with the SIB law (rsp/r12
      bases), arm64 8-aligned imm12 LDR/STR (misaligned or huge
      refuses by name); a Store DEFINES NOTHING (its dst field
      is unused — the interval filler skips it); byte-pinned
      store/load round-trips on both. slice 5b (09b6a91): Br
      block args — the parallel-move resolver (independent-pair
      sweep, cycles broken through the r11 scratch — amd64 side;
      arm64's twin still refuses Br args, x16 breaker pending),
      block params def at the block base, term args use at the
      term position, the per-edge arity law; CONDITIONAL edges
      still refuse args (the landing pads are the next slice —
      the then-moves cannot run before the branch). Rho gotchas
      added to the pile: Result[[], string] does not exist (use
      i32); `a.emit8((0xNN | expr) as u8)` types the literal AS
      u8 in context — park in a let.]
      [SLICE 5+ DESIGN NOTES (written 2026-10-07 morning, for
      the next session — zero code, planning only): (a) ISel
      widening, the order that pays: 1. Load/Store over the
      EXISTING spill helpers (amd64: 48 8B/[basereg+disp8/32]
      with the SIB discipline for rsp bases; arm64: LDR/STR
      Xd,[Xn,#imm12<<3] — the imm12 cap forces a MOVZ scratch
      past 504 bytes, refuse-by-name first) — this unlocks demo
      shapes over a static .data region without any heap;
      2. block ARGS via parallel-move resolution (the arm64
      cycle-breaker is MOV X16; amd64 leans on r10/r11 — both
      already excluded from allocation, by design); 3. Call —
      the wasm kernel fns are NOT native fns; the native runtime
      needs its own tiny lib (exit+write first, syscalls
      direct: amd64 write=1/exit=60, arm64 x8=64/93; printf
      later); 4. floats (SSE2/NEON lane-table driven off
      CLS_FPR — the allocator already carries the class).
      (b) Mach-O (arm64-darwin): the ad-hoc codesign makes it
      the HARDEST slice (LC_CODE_SIGNATURE = a SHA-256 over the
      linkedit) — do ELF linux-arm64 end-to-end FIRST (the
      writer exists, the docker leg exists), Mach-O after.
      (c) Driver wiring: build --target native-amd64|native-
      arm64 behind the SAME request protocol; the differential
      native leg extends superdiff.sh with a native column once
      Call lands.]
      [slice 2 landed 2026-10-05: the static ELF64 writer
      (backends/native/elf.rho) — one PT_LOAD carries
      ehdr+phdr+code, entry 0x400078, file offset 120;
      machine-conditional bytes are e_machine only. 4 battery rows
      + tools/native_smoke.sh, which execs two demo images under
      docker alpine (amd64 under qemu, arm64 native) and requires
      exit 42. THE DEMO BYTES ARE HAND-WRITTEN, not compiler output
      — no real rho program has been compiled natively yet, and
      native_smoke is NOT a gate leg (it SKIPs without docker), so
      nothing guards slices 1-2 automatically.]
      [DOCKER-UP EXECUTION PROOFS landed 2026-10-09 session 23
      (645e029): docker came up and native_smoke leg 2 ran for the
      first time since the ISel slices — TWO LATENT DEFECTS fell
      out, both the byte-pinned-never-executed class. (1) the
      four ISel demo images appended the exit tail AFTER the fn's
      leave/ret — a bare ret at the ELF entry pops argc as its
      target, SIGSEGV; the demos now wrap ISel output in a CALL
      STUB (amd64 call rel32 + tail, the fn after the whole
      17-byte stub so rel32 = 12; arm64 bl +3 with x30 landing on
      the MOV X8,#93; SVC tail) — the prologue/epilogue now run
      as a real call frame. (2) isel_amd64's Mul encoded 0F AF /r
      with the destination in r/m — the 0F form carries the DST
      in reg, so the product landed in the source's home (the
      2*3+2+35 demo exited 39); pinned by battery_native's mul
      row (the 0F AF F2 byte law). All six images exec: PASS.]
      [slice 5c landed 2026-10-09 session 23 (523d620): Br block
      args on arm64 — pm_arm64 (the pm_amd64 twin; MOV Xd,Xs as
      ORR Xd,XZR,Xs, cycles parked in x16, excluded from
      allocation beside x17/x18). The slice-5b surface is now
      symmetric; CONDITIONAL edges still refuse args on both
      (the landing pads are the next slice). Pin: the nine-word
      byte law (MOVZ/MOVZ, park 0xAA0103F0, chain 0xAA0003E1
      then 0xAA1003E0, B +1, SUB, ret tail). Exec proof: the two
      swap images ((v0,v1) crossing into (p2,p3), exit 255)
      under linux/amd64 + linux/arm64.]
      [slice 6a landed 2026-10-09 session 23 (c1db3ee): in-module
      Call on both ISAs — isel_amd64/isel_arm64 refactor into
      isel_one_*(shared Asm, fn, known-fns, label-prefix) +
      isel_module_amd64/arm64 (fns sequential, stamped fn_<name>,
      first fn = entry, duplicates refuse). The Call lowering:
      args <= argregs (6 SysV / 8 aapcs64), Reg-only, the
      THROUGH-MEMORY discipline — args and live-across values
      park in pre-assigned frame slots (before the prologue sizes
      the frame), argregs load from memory (no source/target
      collisions), call rel32 / BL, dst seats from rax/x0,
      live-across reload. Calls outside the module refuse by
      name. arm64's NON-LEAF LAW: a calling fn parks x30 at
      [sp,#fs] and restores it (its own bl else eats the caller
      return — infinite loop at exit, caught by hand-trace).
      THIRD latent defect (slice-4 vintage): arm64 ADD/SUB
      immediates are RAW bytes — the spill prologue encoded
      fsz/8 (sub sp,sp,#4 for a 32-byte frame) misaligning every
      spill access (SIGBUS at the first frame execution); fixed
      with the 4095 raw cap; STR/LDR imm12 is the scaled one.
      Exec: four module images (h(20,22)=42; the live-across
      chain t=h1(2,3); u=h1(t,4); t+u=14) both ISAs.]
      [slice 5d landed 2026-10-09 session 23 (0a89474):
      conditional-edge block args via LANDING PADS on both ISAs —
      the conditional targets the true pad (a patched label); the
      false pad falls through with its parallel move then jumps;
      the true pad runs its move then jumps (amd64 jcc/jmp, arm64
      B.cond/CBNZ + B through the pm resolvers). FOURTH latent
      defect of the session (slice-4 vintage): arm64 B.cond
      carried cond at bits 15:12 — the encoding wants bits 3:0
      (imm19 owns 23:5); the slice-4 pin's 7>9 operand choice
      masked it (false condition == mis-encoded EQ), 5d's 1<2
      exposed it (true pad never ran, exit 1). Fixed at both
      sites; the slice-4 pin re-pinned (0x5400004C). Pins: two 5d
      battery rows (the 74-byte amd64 law, the 15-word arm64 law);
      exec: =amd64cswap/=arm64cswap exit 255 under real kernels.
      battery_native 34/34; native_smoke SIXTEEN images PASS.]
      [slice 6b landed 2026-10-09 session 23 (d484fd8): the tiny
      native runtime — rt_fn_bytes_amd64/arm64 (nwrite: mov eax,1
      / movz x8,#64 + svc + ret; nexit: 60 / 93, never returns)
      + isel_module_rt_* appending declared rt fns after the user
      fns and opening the Call surface to them. The write demos:
      main calls nwrite(1, msg, 3) then returns 42; the message
      rides the image tail (two-pass emission — movabs fixed
      width on amd64; the arm64 probe keeps the MOVZ+MOVK ladder
      shape so both passes emit equal lengths). FIRST STDOUT-
      PRODUCING native images ('Hi' + exit 42, both ISAs, real
      kernels). native_smoke: fourteen images exec, PASS.
      DEFECT OBSERVED (filed, unfixed): a struct-returning
      CLOSURE at the tail of a very large main traps OOB under
      boot's interpreter (zz_native_demo at ~420 lines); hoisting
      the fn to top level sidesteps it — size-dependent, not yet
      minimized; the self runner untested for the same shape.
      CLOSED AS UNREPRODUCIBLE 2026-10-10 session 31: the tree
      moved under it. The demo itself grew to 1382 lines (9b
      cuts 3+ kept appending legs) and runs GREEN end to end;
      a synthetic ladder — capturing closures returning
      structs with managed lanes, at the tail of mains sized
      50 to 16000 locals, plus 40-deep nested-match tails —
      holds green under `rho run` (boot's interpreter), the
      self runner, and wasmtime; interp.c/emit.c/kernel.c
      carry ZERO diffs since the filing, so the fix rode the
      checker generation between (slice 10's index rewrite is
      the candidate — the filed repro no longer checks). The
      shape class stays pinned: tests/lang/
      closure_big_tail_test.rho (1500 filler locals in the
      checksum, the capturing string-lane closure called
      through the fn-value path in a loop, exit + golden).]
      [slice 7a landed 2026-10-09 session 24: the F64 lane on
      amd64 — SSE2 ISel driven off the reg_lanes row (1 = i64, 3
      = f64). Const bridges movabs r10 + movq; Bin rides
      movapd-seat + F2 0F scalar ops (add/sub/mul/div); the
      ordered compares SWAP the ucomisd operands (a<b as b>a) so
      ja/jae carry the NaN law and FUSE into brifs; eq/ne never
      fuse and ride THE ARITHMETIC LAW (subsd, movq rcx, shl 1,
      setcc over INTEGER flags — NaN never lands ±0, -0.0-+0.0
      loses its sign to the shift); params/args seat per class
      (each class counts its own argregs); spills/reloads/parks
      ride movsd through the xmm14/xmm15 scratch pair (the
      r10/r11 twins); pm resolves float pairs through movapd
      with the xmm14 cycle park; ret seats xmm0. The
      both-spilled-operand law: the SECOND operand rides its own
      slot in memory (cmp [rbp-8k], r10 / ucomisd xmm14, [slot])
      — the old load-load-op shape silently clobbered the first
      reload through the shared scratch. The load-at-use law:
      x seats in dst BEFORE y's reload (Bin, both classes). The
      >15-slot frame refuses (the spill disp8 ceiling). FOUR
      LATENT DEFECTS the landing caught: (1) the int setcc path
      wrote NO REX for a spilled dst parked in r11 — the xor
      zeroed ebx and the setcc wrote bl, clobbering a callee-
      saved register into the bargain; (2) emit_spill_store/load
      set REX.B for a REG-field operand (r13's slot store
      addressed [r13-8] through the wrong rex leg); (3)
      amd64_regcode's naked default returned Ok(15) for ANY
      unknown name — every xmm name silently decoded as r15; (4)
      the draft's emit_movapd preset the REX.R bit (a low-dst/
      high-src move landed in xmm8). TWO EMULATOR DEFECTS the
      exec proofs surfaced (both recorded here for the later
      slices): docker's amd64 layer on arm64 hosts (Rosetta)
      mis-executes AND/OR over REX-extended BYTE registers
      (or(0,0) computed 1) and translates ucomisd's unordered
      PF/CF position-dependently; qemu-user clears CF on the
      unordered ucomisd — hence the integer-flags arithmetic law
      for eq/ne (real-silicon-exact, emulator-clean). Pins:
      battery_native 43/43 (the nine 7a rows: params/consts, the
      eq/ne law, the swapped fused compare, movsd spills, the
      r11-REX cmp dst, both-spilled int and float forms, the
      float pm cycle). Exec: THREE new images under real
      kernels — =amd64fadd (hf(2.5,1.5)*call path + addsd +
      eq, exit 42), =amd64flt (the fused swapped ja, exit 42),
      =amd64fnan (FNe(NaN,4)=true AND FEq(NaN,NaN)=false, exit
      42 — the NaN law at runtime). native_smoke SEVENTEEN
      images PASS.]
      [slice 7b landed 2026-10-09 session 24: the F64 lane on
      arm64 — the 7a twin over NEON/aapcs64. The V file
      allocates v0..v7 + v16..v29 (v8..v15 the callee-saved low
      halves, never touched); v30 the reload scratch, v31 the
      def park. Consts ladder into x17 then FMOV Dd, X17; Bin
      seats FMOV + the scalar D-ops; spills ride the D-width
      STR/LDR over the same [sp,#8k] slots; params/args seat per
      class (v0..v7 counted apart from x0..x7); ret seats v0;
      the pm resolver moves float pairs through FMOV with the
      v30 cycle park. THE NaN LAW IS NATIVE on arm64: unordered
      FCMP sets N=0 Z=0 C=1 V=1, so EVERY condition (eq reads
      Z, ne reads Z, gt/ge read N==V) is the IEEE verdict
      directly — no swap fixups, no arithmetic law; the lt/le
      SWAP keeps encoding symmetry with 7a; all six kinds may
      fuse into brifs. Two UNDEFINED-encoding defects the FIRST
      NATIVE exec caught: FMOV Dd, Xn's base is 0x9E670000 (the
      drafted 0x9E6704xx bit-10 form SIGILLs on real silicon),
      and FCMP's REGISTER form carries ZERO low bits (the 31
      pattern belongs to the #0.0 form — 0x1E6020xx1F is
      undefined; a truncation/NOP bisect over the running image
      isolated both). Pins: battery_native 49/49 (the six 7b
      rows). Exec: =arm64fadd/=arm64flt/=arm64fnan under
      linux/arm64 NATIVE on this host — the NaN law verified on
      REAL HARDWARE. native_smoke TWENTY images PASS.]
      [slice 8 landed 2026-10-09 session 24: the driver seam —
      the first REAL rho source compiled natively.
      driver.build_native(path, arch): load + check + the
      default pass pipeline, then the native-side fixups — const
      call args materialize as Const insts (the isel's
      args-are-registers law), the reachability filter from the
      entry (the prelude's plain fns lower into every program;
      only what main reaches rides the image), the entry orders
      first, the entry stub (moved into backends.native as a pub
      fn — the demo driver dedupes onto it) wraps, and
      isel_module_rt + elf_static emit the executable. Anything
      richer than the isel's op surface refuses BY NAME (the
      honest gate while the surface grows: a string-using main
      refuses "the slice is i64/f64-only"). Fixtures:
      tests/ir/native1.rho (fn add + fn main -> add(20,22) = 42
      — the IR prints as pure bin/call/ret, fully in-surface)
      and native2.rho (the refusal). Pin: battery_native's seam
      row (the ELF magics, both machines, the stub's first
      bytes, the two refusals). Exec: =rhosrc-amd64 and
      =rhosrc-arm64 under real kernels, exit 42 — the milestone
      the slice-2 note dreamed about ("no real rho program has
      been compiled natively yet"). native_smoke TWENTY-TWO
      images PASS.]
      [slice 8b landed 2026-10-09 session 24: the f64 memory
      tails — Load/Store over the float lane on BOTH ISAs
      (amd64: movsd [base+disp] with the SIB law and the
      conditional REX; arm64: the D-width LDR/STR over a GPR
      base; the Load's dst lane and the Store's VAL lane govern
      the class). battery_native 51/51.]
      [slice 8c landed 2026-10-09 session 24: the literal
      surface + the float lane through REAL source. The lane law
      accepts 0 (bools — they seat whole GPRs); literal operands
      (I64/F64v) materialize into the class's scratch AT THEIR
      USE on both ISAs (the real lowering inlines consts into
      Bin/Cmp operands — the hand-built battery IR always
      pre-materialized them); const RETs materialize into
      rax/x0 (and xmm0/v0 via the bits bridge) instead of
      silently returning garbage. The FIRST FLOAT PROGRAM from
      real source: tests/ir/native3.rho (scale(2.5,1.5)+2.5 ==
      6.25 -> 42 — f64 params, fmul/fadd over literals, the eq
      law, const rets, bools in brifs) execs exit 42 under real
      kernels on BOTH arches (=rhoflt-amd64/=rhoflt-arm64).
      battery_native 52/52; native_smoke TWENTY-FOUR images
      PASS.]
      [slice 8d landed 2026-10-09 session 24: loops through
      REAL source. The seam's literal materialization extends
      to the TERM args (Br/BrIf — the while-header's entry edge
      carries the initial counter values as const block args);
      native_fixup_calls grew the term walk. tests/ir/
      native4.rho: while i <= 10 { sum += i } -> sum(1..10) = 55
      — the back edge, the loop-header param cycles (the pm
      resolvers), and the fused le compare all reached from
      rho source; exit 55 under real kernels on BOTH arches
      (=rholoop-amd64/=rholoop-arm64). battery_native 53/53;
      native_smoke TWENTY-SIX images PASS.]
      [slice 8e landed 2026-10-09 session 25: the integer
      divide family — DivS/DivU/RemS/RemU on BOTH ISAs. amd64:
      cqo|xor edx + F7 /7 idiv (or /6 div), mov dr,rax|rdx; a fn
      that divides excludes rax/rdx from allocation (fn_has_div
      — the rcx/r10/r11 discipline's cousins). arm64: SDIV/UDIV
      three-register (no fixed file) + the MSUB rem tail (q
      seats x16, free mid-block; MSUB Xd,Xq,Xm,Xn = n - q*m,
      reads before the write so q==d is fine). FOUR DEFECTS the
      review+first-exec caught (the draft sat uncommitted and
      byte-verified but never run): (1) amd64 read the dividend
      from xr — STALE through r10 when both operands share the
      literal/reload scratch (the both-literal `17/5` shape
      computes y/y); the dividend now reads the dst SEAT
      (emit_amd64_divrem's mov rax,dr); (2) arm64 int
      both-literal collision — x17 is BOTH literals' scratch,
      y's ladder clobbers x's copy; the int else-branch seats x
      in dst first (ORR Xd,XZR,X17 — the float path's fmov law,
      latent since 8c, every prior fixture had a register x);
      (3) arm64 x10/x11 (the reload scratch + def park) were
      ALLOCATABLE homes — excluded from the reduced file (the
      float side already excluded v30/v31 at 7b; the int twin
      was missed — a spill reload would clobber an x10 home
      under 11+ pressure); (4) a div fn's param LANDING
      collision: rax/rdx leaving the file shifts the homes ONTO
      the argregs (v0->rsi while rsi still holds v1's incoming
      value — the landings destroyed args before seating them);
      the register landings now ride the pm resolver with the
      spill stores FIRST (a store only reads its argreg);
      identity pairs emit nothing (the two idempotent-movapd
      pins refreshed — dead bytes gone). Fixture:
      tests/ir/native5.rho — idiv/irem/udiv/urem fns called
      from main (the checker const-folds literal-literal bins,
      so a brif on `17/5==3` sees a const condition and the
      isel refuses "brif needs a register condition" — the divs
      route through fns, which also exercises the const-call-arg
      materialization and the div-fn landings); signed trunc
      (17/5=3, 17%5=2, -17/5=-3, -17%5=-2) AND the unsigned
      view over 2^63+1 ((2^63+1)/5 = 1844674407370955161 rem 4
      — idiv would read the dividend negative). Pins:
      battery_native 57/57 (the four 8e rows: the three amd64
      byte laws incl. the pm-broken landing (mov r11,rdi park),
      the three arm64 word laws incl. the both-literal ORR seat
      word, the 11-live pressure row (the 11th home pins X12,
      0xD280016C — never x10/x11), the seam row (ELF law + the
      cqo|idiv and xor|div byte pairs present in the amd64
      image, the SDIV/UDIV words in the arm64 one). Exec:
      =rhodiv-amd64/=rhodiv-arm64 exit 42 under real kernels on
      BOTH arches. native_smoke TWENTY-EIGHT images PASS.
      Honest boundary, filed: /0 and MIN/-1 SIGFPE natively
      (the wasm side maps the trap to a panic; the trap->panic
      runtime mapping rides a later slice), and the u32-lane
      div question (wasm's u32 word vs the 64-bit div over a
      whole GPR) rides the i32 cut. FIFTH DEFECT — BOOT-side,
      caught by the plugin leg's WebAssembly.compile (the
      lenient interpreter and every validation leg missed it):
      fn_has_div's NESTED ENUM-CONSTANT patterns (IrOp.Bin(
      BinKind.DivS, _, _) — the first use of the shape in the
      tree) emitted INVALID wasm: the nested tag's parent slot
      is UNIFIED (a sibling variant's i64 payload owns the
      lane — rank promotion), the ctor seats the tag WIDENED
      (emit_slot_load_conv, bit-exact), but the pattern test
      read the slot RAW into a fixed i32.eq ([i64, i32] for
      i32.eq). Fix: emit_enum.c's ND_PAT_VARIANT converts the
      slot back (emit_slot_load_conv(sb, row[0], VT_I32) — the
      ctor's inverse; ND_PAT_LIT already adapted to the lane,
      the variant test now does too). The SELF compiler is
      clean (its IR lowering converts lanes before wasm
      emission — the minimal repro built+validated through
      rho-self). Pin: tests/lang/nested_enum_pat_test.rho —
      i64- and f64-unified slots, all nested arms, exit 0
      through run + wasm-validate + wasmtime.]
      [slice 8f landed 2026-10-09 session 25: the CLI target
      seam — `rho-self build x.rho --target=native-amd64|
      native-arm64`. The request protocol grew a TARGET: line
      (the Makefile wrapper translates --target=; the wasm
      default and --target=wasm keep the old lane byte-for-
      byte); zz_selfcli's build verb routes TARGET:native-<arch>
      to driver.build_native, the artifact <stem>.<arch> (a
      static ELF; the exec bit is the runner's chmod — the io
      surface has no mode call), g/w/export ride the wasm lane
      only, unknown targets refuse BY NAME. The FIRST native
      images built through the real CLI verb (not a zz driver).
      Proof: native_smoke's new leg 3 — native5 through
      rho-self --target on BOTH arches, exit 42 under real
      kernels; the riscv refusal names its target. Pre-existing
      boundary observed, not caused: the self WASM backend
      refuses main->i64 ("gen: irgen: main returns a non-i32")
      — native1's shape builds natively but not as wasm through
      self; boot's wasm lane is unaffected.]
      [slice 8g landed 2026-10-09 session 25: the differential
      native leg — tools/native_diff.sh, N1.0's own definition
      made executable ("same corpus -> same stdout + exit,
      binary spawned instead of interpreted"): the in-surface
      corpus (native1/3/4/5), the wasm lane (boot build +
      wasmtime) vs the native lane (rho-self --target + docker
      exec), exit codes compared per arch — EIGHT parity rows
      green (42/42/55/42 on both arches), plus native2's honest
      gate (the wasm lane RUNS the string program, the native
      build REFUSES with the surface substring). LANDING FIX:
      the fixtures native1/3/4 carried i64 mains — BOTH wasm
      backends' entry law refuses those ("main returns a
      non-i32"), so the differential premise forced the i32
      conversion; native1/4 went all-i32 (the first lane-0
      params/bins/rets through REAL native source — the 8c
      bool-class law now covers i32 locals too), native3 just
      the main signature; the seam pins are header/stub-level
      and held unchanged (battery 57/57). The stdout column
      activates when the native print runtime lands;
      wasmtime/docker/rho-self absent = SKIP (the smoke law).]
      [slice 8h landed 2026-10-09 session 25: the cross-module
      fixture + the CLI target's negative edges. tests/ir/
      native6.rho + native6lib.rho: a `use`d module's pub fn
      (twice), an UNREACHED pub fn (thrice — the reachability
      filter drops it), and a same-module helper — OBSERVED: the
      seam ALREADY lowers every module's plain fns into the one
      image and the isel's "in-module" Call surface is per-IMAGE,
      not per-source-module (the remaining-rows note's
      "cross-module Call" was about the hand-built isel demos);
      native_diff grew the corpus row (12/12 — the runner copies
      the fixture's module siblings beside the importer, a `use`
      resolves beside the file) and battery_native the seam row
      (58/58). The request protocol's TARGET: law tightened: a
      bare TARGET: (the wrapper's --target= typo) refuses "target
      needs a value", and a TARGET line with run/test/fmt refuses
      "the target rides the build verb only" (both were silent
      ignores before — the wrapper translates --target= for every
      verb).]

      [slice 8i landed 2026-10-09 session 26: the spill
      slots under real source — the edge pm's frame law + FOUR
      defects the first execs caught (the 8h tail left the seam
      one Br wiring short of honest). THE EDGE PM: pm_edge_amd64/
      arm64 now ride ALL FOUR arg-carrying sites (Br terms + both
      BrIf landing pads, both ISAs — the draft had wired amd64's
      Br only; arm64's Br and every pad still fed the register pm
      EMPTY names: a both-empty pair hit the identity skip — the
      move SILENTLY never happened — a one-sided empty name
      refused "not a gpr/an xmm: ''"). The law: spilled DSTs
      store first (slots are per-vreg unique — a store never
      clobbers a source), the register pm rides between, spilled
      SRCs load into their homed dsts LAST (loads overwrite homes
      the pm already consumed); slot-slot bridges ride r10/x10
      (gpr) and xmm14/v30 (f64) — all excluded from allocation.
      THE FOUR DEFECTS: (1) arm64 Bin both-spilled — the branch
      read (x10, x17) but y's x17 LOAD WAS MISSING: every
      both-spilled int op read x17 STALE (the loop compare's
      literal ladder); fixed with the explicit LDR (the arm64
      exec went 7 -> 42). (2) amd64 Cmp's literal shapes — a
      spilled reload and a literal bridge BOTH seat r10, the cmp
      compared r10 with ITSELF (always equal): the loop compare
      `i <= 4` with i spilled SPUN FOREVER (the first amd64 exec
      wedged its container; killed at 7min). Fixed: x rides its
      slot in memory (cmp [rbp-d8], r10 — the existing 0x39 mem
      form), the literal-x mirror through the NEW 0x3B form
      (emit_cmp_rmem), the both-literal shape seats y in r11 (the
      park). (3) FEq/FNe y-literal — the literal bridged through
      xmm14, the SAME register holding x's seat: subsd y-y, eq
      ALWAYS TRUE (native3 passed by luck — both sides were
      6.25); the literal now bridges through xmm15. (4) the
      ucomisd mixed shapes (spill-or-literal on EITHER side —
      both seat xmm14): ucomisd xmm14,xmm14; now x seats xmm14,
      y xmm15 whenever either side is spill-or-literal (the
      both-homed shape keeps its exact old bytes — native3's
      pins held). FIXTURES: tests/ir/native7.rho (SIXTEEN
      loop-carried lives — every header param spills on arm64's
      fourteen homes; the entry edge's sixteen consts hold the
      file, the exit pairs and body temps take it back) and
      native7b.rho (nine lives over amd64's NINE div-free homes
      — the furthest-end law parks the div's operands sum/g in
      their slots; the closing div reads BOTH from spill slots);
      the interpreter agrees 42 on both. Exec: =rhospill-amd64/
      arm64 exit 42 under real kernels (native_smoke THIRTY-TWO
      images PASS); native_diff 15/15 (native7b both arches,
      native7 arm64); battery_native 59/59 (the 8i row: the
      frame, the entry-edge pm store, the mem-cmp bytes 4C 39 55
      B8, the slot-bridge word pair F9405BEA+F9004BEA, the
      both-spilled SDIV word 9AD10D40 = sdiv x0,x10,x17 — NOT
      native5's homed-operand word — and the ceiling refusal).
      HONEST BOUNDARY, pinned: native7's sixteen lives exceed
      amd64's 15-slot disp8 frame ceiling — the build REFUSES BY
      NAME ("frame over 15 slots", the disp32 frame rides a
      later slice); the arm64 twin carries that pressure.]
            [slice 9 REGISTERED 2026-10-09 session 26 (docs-only — the
      plan's "own assemblers" row (docs/production-plan.md §2.4,
      TODO.md N1.x) carried NO numbered slice, the same gap
      W.0.2.3c closed for arrays: a delivery named by the plan and
      reachable by nobody. Zero code landed with this
      registration.]: THE ASSEMBLER. Slice 1's byte-level encoder
      emits bytes; slice 6b's runtime fns are HAND-AUTHORED BYTE
      ARRAYS (`v.push(0xB8); v.push(1); …` — lib.rho's
      rt_fn_bytes_amd64/arm64, the entry stubs). That is viable for
      two syscalls and dies at the third: the allocator (native
      code has NO linear memory — there is nothing to malloc over),
      memcpy/memset (a memcpy fold in the compiler will want one),
      printf, abort/panic (spec §7's defined-panic law needs real
      code), the FPU helpers, the h4 wasi-threads primitives.
      CUTS: **9a** = the mnemonic layer — per-ISA opcode tables
      over slice 1's labels/rel32/rel26 fixups, NO new relocation
      kinds (the assembler is a FRONT end; the ISel stays the back
      end). Its FIRST acceptance is the ZERO-BEHAVIOR REWRITE:
      nwrite/nexit/the entry stubs re-authored as mnemonics with a
      BYTE-IDENTICAL ELF on both arches — both canaries unmoved
      (the re-pin law's condition does not fire), so "is the
      assembler right" never shares a commit with "is the backend
      right". **9b** = the runtime lib proper — the allocator over
      mmap/brk, memcpy/memset, printf, abort — each refusal BY
      NAME until its own cut lands. **9c** = `std.native…` as
      std-library components through rho-pkg (plan §2.4's own
      wording), WHICH HAS A HARD PREREQUISITE NOBODY HAS
      REGISTERED: slice 6a is IN-MODULE Call and the backend
      carries no import handling today (slice 8's reachability
      filter walks one module's fns) — a component consumed through
      rho-pkg is a SECOND module, so cross-module Call lands before
      9c or 9c has nothing to consume. Self-hosted side only.]
      [slice 9a landed 2026-10-09 session 26: the mnemonic
      layer — the assembler FRONT end's first cut, per-ISA opcode
      spellings over slice 1's Asm builder (labels + rel32/rel26
      fixups, NO new relocation kinds; the ISel stays the back
      end): mn_mov_r32_imm/mov_r64_r64/mov_r64_imm32/call/syscall/
      ret (amd64) and mn_bl/movz/svc/ret64 (arm64). THE
      ZERO-BEHAVIOR REWRITE, its first acceptance: nwrite/nexit
      (rt_fn_bytes_*) and BOTH entry stubs re-authored through
      the mnemonics — the stubs' call/bl now target a TAIL LABEL
      (where the wrapped fn bytes begin) and ride REAL fixups
      (rel32 patches to +12, bl's imm26 to +3 — the exact
      positional constants the hand-pushed bytes carried); the
      stubs return Result (the Asm finish can refuse — the demo
      legs grew dump_r, the driver's seam matches the Err). Proof
      of byte-identity: the demo driver's full output
      (thirty-two sections) diffed EMPTY against the pre-rewrite
      tree; battery_native 60/60 (the 9a row pins the WHOLE stub
      bytes — 17 amd64 / 12 arm64, the patched fixup constants
      included — plus the existing "rt bytes pin exactly" row now
      verifying the rewrite); native_smoke re-execs every image
      (32 PASS — behavior unmoved). The layer grows per-need from
      here (9b's allocator/memcpy/printf author against it).]
      [slice 9b cut 1 landed 2026-10-09 session 26: the runtime
      lib's first fns — nmemcpy/nmemset/nabort on BOTH ISAs,
      authored through 9a's mnemonic layer (which grew the
      authoring set: movabs, lea[rsp+disp8] — the stack scratch,
      the byte-lane mov, rep movsb/stosb, and arm64's cmp/
      b.cond/b/ldrb[strb]-indexed/add-imm/sub-imm/movk16).
      nmemcpy: amd64 rep movsb (rax=dst contract, rcx=len);
      arm64 the byte-index loop (x3 counts, cmp/b.hs, the
      indexed ldrb/strb). nmemset: amd64 rep stosb (r8 parks
      dst, al=sil); arm64 the store-only loop (w1 stores
      direct). nabort: exit(101) — spec §7's panic code, no
      message yet (the message rides the print/strings cut;
      the shape mirrors nexit's proven bytes, only the
      immediate differs — white-box pinned). EXEC PROOF: the
      demo driver's new =amd64rt/=arm64rt legs — a PURE-MNEMONIC
      caller (no isel) driving copy→write→memset→write→exit
      over a stack scratch (the segment is R+X; [rsp-24]/[sp-32]
      is the writable window), two-pass msg addressing: stdout
      "ABC\nZZZ\n" + rc 42 under real kernels on BOTH arches;
      the smoke grew the legs — AND A LATENT SMOKE DEFECT
      CLOSED: the exec loop carried its OWN section list (the
      extraction list was the only one edited) — the 8i
      rhospill legs had been EXTRACTED but never EXEC'd by the
      smoke (their proof was the manual docker runs; the smoke's
      "PASS" was vacuous for them). Both lists now carry the
      legs (34 images EXEC, the rt legs asserting stdout
      line1=ABC line2=ZZZ — the newline survives the 3-byte
      memset). battery_native 61/61
      (the 9b row pins every fn's bytes; the arm64 words include
      the loop's fixed instructions — the branch immediates ride
      their labels). The fns await their compiler consumers (the
      memcpy fold, the panic mapping) — the seam's rt list still
      carries nwrite/nexit only.]
      [slice 9b cut 2 landed 2026-10-09 session 27: the bump
      allocator + the RW bss segment. nalloc(size) on BOTH ISAs
      over elf_static_rw's second PT_LOAD (R|W at BSS_BASE
      0x600000, memsz only, kernel zero-filled; bsssz==0 keeps
      the historical one-segment shape byte-identical; a 64MiB
      sanity cap refuses by name): the bss cell's first qword IS
      the next-free offset, zero means uninitialized (lazy-init
      to 8, past the cell itself), the block = base+offset, the
      new offset = align8(offset+size), returned in rax/x0.
      THREE DEFECTS the review+first-exec caught (the draft sat
      byte-verified but with a single-call aligned-size demo
      that masked every one): (1) amd64's align mask ran
      (offset+size)&-8 — DOWN, not up: an unaligned size walked
      next-free BACKWARD onto the block it just returned (size=4:
      two calls give the same address); the fix adds rdi,7 (the
      new mn_add_r_imm8) before the lea+and. (2) mn_cbnz's
      encoding: base 0xB4 is CBZ (the INVERTED test; CBNZ is
      0xB5) AND rt rode <<5 — smeared into imm19, the word read
      CBZ x0 with a garbage displacement; the law is Rt RAW at
      bits 4:0. (3) the SAME 0xB4|hr<<5 shape in isel_arm64's
      TWO unfused-brif sites (slice-4 vintage, latent since —
      every exec'd brif was cmp-fused onto B.cond): fixed at
      both, pinned by a new battery row (Const + BrIf(Reg) ->
      0xB5000040), the exact defect class 5d closed for B.cond.
      THE DIFFERENTIAL DEMO (rt9c): a THREE-block caller —
      p1=alloc(16) 'Q'*8, p2=alloc(12) 'Z'*12 (UNALIGNED), p3=
      alloc(8) 'W'*8, all writes AFTER all memsets so a clobber
      shows in the bytes — defect 1 would print line2
      ZZZZZZZZWWWW, defect 2/3 would re-serve p1 and print
      line1 ZZZZZZZZ; the smoke asserts all three lines
      (QQQQQQQQ/ZZZZZZZZZZZZ/WWWWWWWW) on BOTH arches under
      real kernels. The mnemonic layer grew: mn_mov_r_mr/
      mov_mr_r/test_rr/jne/lea_rr/and_r_imm/add_r_imm8 (amd64),
      mn_ldr_x/str_x/cbnz/strb_imm/bic/add_rr (arm64), and
      mn_movb_mr_imm8 (the planted newline, the SIB law for
      the r12/r13/r14 demo parks). battery_native 63/63 (the
      9b-cut-2 row: both fns' exact bytes, the RW phdr law —
      phnum 2, entry +176, p_flags 6, BSS_BASE, memsz 4096 —
      the bsssz-0 byte-identity, the cap refusal); native_smoke
      THIRTY-SIX images EXEC, PASS. The allocator awaits its
      compiler consumer (the seam's rt list still nwrite/nexit;
      the rho heap over the bss window rides a later cut). + the
      native8 TAIL: the unfused-brif fixture (a bool-local while
      condition — the CBNZ path through REAL source; wasm=5
      native=5 both arches, native_diff 18 rows).]
      [slice 9b cut 3 landed 2026-10-09 session 27: nprint_i64 —
      the decimal i64 formatter on BOTH ISAs, authored through
      the mnemonic layer. THE ALGORITHM: reverse-fill over the
      caller's [rsp-1]/[sp-1] DOWNWARD (leaf fns, no calls; the
      21-byte worst case sits inside the red zone), do-while
      digit loop (amd64 mov edx,0/div rcx — the 32-bit mov
      zero-extends, perfect for div's rdx=0 law; arm64 UDIV +
      MSUB, the 8e words), '-' plant when the sign flag set,
      MSB = cursor+1, len = sp-cursor, one write(1,..). MIN64
      PRINTS RIGHT BY THE NEG-WRAP LAW: 0-MIN64 wraps back to
      2^63 and the UNSIGNED div loop prints the true magnitude
      with the '-' (the demo pins -9223372036854775808). The
      mnemonic layer grew again: amd64 je/jns/neg/div_r64/
      add_r8_imm8/movb_mr_r8/dec_r64/lea_r_disp8/sub_r64_r64,
      arm64 sub_x (rn=31 is NEG in the shifted-register form —
      the SP/ZR split: SP only in immediate+extended forms and
      load/store bases)/udiv/msub/cbz (the CBNZ twin)/movk_hw
      (the ladder rung at any of the four halfwords).
      THE DEFECT HARVEST — six, all caught before landing by
      the review + first exec + a qemu -strace bisect (the
      byte pins alone blessed three of them; the lesson re-
      learned: DECODE THE PINS AGAINST THE ISA TABLE, and an
      exec proof is the only proof): (1) mn_lea_rsp_off's REX
      law — the destination rode REX.B, which extends the SIB
      BASE: lea r10,[rsp-1] emitted lea rdx,[r12-1], a garbage
      cursor that trapped at the first store (latent since 9b
      cut 1 — every prior call site used r<8, byte-identical
      before and after the fix); the destination rides REX.R.
      (2) rsi is register 6 — the draft seated the buffer
      pointer in rdi (7), which the fd load clobbered one
      instruction later; the first write went out with rsi=0
      (EFAULT). (3) mn_neg emitted F7 /4 — that is MUL; NEG is
      /3: -12345 printed its own SQUARE (152399025 = 12345²,
      the qemu trace's smoking gun), MIN64 printed "-0" (MUL's
      low word = 0); positive values survived — the jns skips
      the sign block. (4) arm64's newline cell sat at [sp-1]
      INSIDE print's digit window — arm64's bl pushes NOTHING
      (x30), so print's sp IS the caller's sp; the newlines
      printed the LAST DIGIT of each number. (5) amd64's twin:
      the cell at [rsp-1] is the HIGH ZERO BYTE of every call's
      pushed return address — each newline printed 0x00. Both
      demo cells moved BELOW every callee footprint (arm64
      sp-32, amd64 sp-48 — print's digits reach sp-37).
      (6) native_smoke's TWO-LIST defect AGAIN (the extraction
      list grew the print legs, the exec list did not — the
      9b-cut-1 class repeating; the lists must become one).
      EXEC PROOF: =amd64print/=arm64print — the five shapes 0
      (single-digit do-while), 42, -12345 (the sign), MAX64,
      MIN64, newline writes between, exit 42 — under Rosetta
      AND qemu AND real arm64 hardware. battery_native 64/64
      (both fns' exact bytes, the loop back edges' patched
      displacements — jne -26 / CBNZ -6 — and the /3 NEG byte).
      native_diff's stdout column still waits for the string/
      data surface (real-source print); the panic-message
      nabort consumer rides the next cut.]
      [slice 9b cut 4 landed 2026-10-09 session 27: Term.Trap
      lowers INLINE on both ISAs — spec §7's defined-panic law
      reaches native code. The message "panic: " + msg + "\n"
      rides the image inline behind a jmp/B-over (arm64 pads to
      the 4-alignment B demands; the padding never prints — the
      write's len covers the real bytes); the address rides the
      one PC-relative form that needs NO image-offset
      knowledge: amd64 lea rsi,[rip+disp32] over the SAME rel32
      fixups the branches ride; arm64 ADR Xd,label — the Asm
      builder's new width-21 patch (byte-granular to-at, immlo
      at 30:29, immhi at 23:5, +-1MiB). Then write(2, msg, len)
      + exit(101) inline — the wasm lane's EXACT bytes (the
      passes' envelope law turns a named const-zero divisor
      into Term.Trap; runtime-zero divisors still SIGFPE on
      both roads — the signal-handler mapping stays open).
      ONE defect the first exec caught (arm64, strace showed
      write(24,"",0)=EBADF): the len movz never OR'd its Rd —
      both movz wrote w0; the Rd rides bits 4:0 (the session's
      register-numbering lesson a THIRD time). Fixtures:
      tests/ir/native9.rho (the const-zero divisor) — native
      rc=101 + the byte-identical stderr line on BOTH arches;
      native_diff grew the panic row (21 pass: rc AND stderr
      compared across lanes); native_smoke leg 3 builds+execs
      native9 through the CLI seam on both arches. battery_native
      65/65 (the cut-4 row: both fns' exact bytes — the jmp +24,
      the rip-disp -0x1f, the ADR 0x10FFFF41, the two movz with
      their Rd fields, both exit sequences).]
      [slice 9b cut 5 REGISTERED 2026-10-10 session 28: the
      RUNTIME-ZERO divisor — cut 4's own open tail ("runtime-zero
      divisors still SIGFPE on both roads"). The wasm lane checks
      inline before every div/rem (emit.c: "division by zero",
      rc 101); the native lane SIGFPEs. THE CUT: the native
      DivS/DivU/RemS/RemU sites gain the wasm lane's twin —
      cmp/cbz the divisor, branch around cut 4's INLINE TRAP
      SEQUENCE (factored into a shared helper; Term.Trap's
      emission is the extraction's first caller and must stay
      byte-identical), then the division. One check per SITE
      (labels bi+ii-keyed — a block may carry several divs);
      division-free images byte-identical (both canaries
      unmoved). The signal-handler route is SUPERSEDED by this
      — the inline check is the wasm lane's own shape, no
      kernel-dependent semantics. Acceptance: a real-source
      runtime-zero fixture (tests/ir/native10.rho — the divisor
      rides a loop-carried value, invisible to the const
      envelope) execs rc 101 + the byte-identical stderr line
      on BOTH arches under the smoke; native_diff grows the row;
      battery_native pins the check+trap bytes on both ISAs.]
      [slice 9b cut 5 LANDED 2026-10-10 session 28: the runtime-
      zero divisor panics definedly on BOTH roads — cut 4's own
      open tail closed. Cut 4's inline trap sequence factored
      into shared helpers (emit_amd64_trap_seq /
      emit_arm64_trap_seq; Term.Trap's emission is the first
      caller and stayed byte-identical — the trap-row pins held
      untouched), and every DivS/DivU/RemS/RemU site in both
      isels gains the wasm lane's inline-check twin: cmp the
      divisor / jnz-or-CBNZ around the trap, then divide
      (labels bi+ii-keyed — several divs per block sit clean);
      amd64's one emit_amd64_divrem covers every seating, the
      arm64 twin rides three sites through the shared
      emit_arm64_divcheck. Division-free images byte-identical
      (both canaries unmoved). Fixtures: tests/ir/native10.rho
      (the loop-carried divisor — invisible to the const
      envelope) execs rc=101 + the byte-identical stderr line on
      BOTH arches; native_diff's row tripled (24 pass); smoke
      leg 3 covers both panic probes; battery_native 66/66 (the
      8e div rows re-pinned — the check rides inside every
      pinned shape; the new cut-5 row pins the dz image: the
      check, the message, the write/exit tail, the division
      after). THE CUT'S DEFECT HARVEST (defect 108, found at
      the FIRST exec of the fixture): arm64_cond's LtU and GeU
      rows were SWAPPED — LtU carried 2 (HS = unsigned ≥) and
      GeU carried 3 (LO = unsigned <), so EVERY unsigned
      brif-able compare branched inverted on arm64: a usize
      loop (`while i < 3`) never entered its body (v6 probe:
      a body-written flag never landed; the wasm road and the
      i32-counter arm64 road both right — every prior fixture's
      condition was signed or a bool local, the exact blind
      spot), and the lower's own bounds checks (Cmp GeU) would
      have trapped IN-bounds reads. One-line swap to the true
      codes (LtU=3/LO, GeU=2/HS; LeU=9/LS and GtU=8/HI were
      already right). The amd64 cmp_cc table was correct
      throughout. THE LESSON (the third encoding-law catch of
      the native wave): a condition-code TABLE is law — the
      re-pinned rows now carry CBNZ over the divisor seat; a
      dedicated unsigned-brif battery row rides the next cut.]
      [slice 9b cut 6 REGISTERED 2026-10-10 session 28: the
      INTEGER CAST surface — the native isels refused every
      IrOp.Cast ("op not in the integer slice"; any native
      program writing `i as i32` or accumulating `x as i64`
      died at the build). THE CUT: both isels lower the integer
      casts — same-lane a plain move; lane 1 → lane 0 a 32-bit
      move (the truncation); lane 0 → lane 1 extends by the
      SOURCE's recorded IrTy sign (i-class sign-extends:
      amd64 movsxd / arm64 SXTW; u-class zero-extends: amd64
      32-bit mov / arm64 the W-form ORR whose write zeroes the
      top). Float/vector casts and the sub-32 TRUNCATION targets
      (I8/I16/U8/U16 — the wasm lane truncates there, the native
      reg class does not exist yet) refuse BY NAME. Acceptance:
      tests/ir/native11.rho exercises all four shapes through
      real source and execs on both arches (wasm road compared);
      battery_native pins the cast bytes on both ISAs; the
      defect-108 unsigned-brif regression row rides this cut
      (the cut-5 landing's promise).]
      [slice 9b cut 6 LANDED 2026-10-10 session 28: the INTEGER
      CAST surface on both isels. The law: a same-lane cast is a
      plain move (amd64 mov / arm64 MOV); a lane-1 target from
      lane 0 extends by the SOURCE's recorded IrTy sign — the
      i-class through amd64 movsxd / arm64 SXTW (SBFM #0,#31),
      the u-class through the top-zeroing 32-bit move (amd64
      mov r32 / arm64 the W-form ORR whose write zeroes Xd's
      top); a lane-0 target truncates through the same 32-bit
      forms. Float/vector targets and the sub-32 truncation
      classes refuse BY NAME ("...ride later cuts" — the wasm
      lane truncates there, the native reg class does not
      exist). Fixtures: tests/ir/native11.rho — the branches are
      TUNED to make the encodings observable ((n as i64) < 0
      fires only under a true sign-extend; (u as u64) > 4e9 only
      under a top-zero) and the constants land got=84 inside the
      wasm proc_exit law's [0..126] window (the draft's 67416
      wasmtime-errored outside it — the wasm roads mask, the
      external engine refuses); rc 84 on all three roads,
      native_diff 27/27, smoke leg 3 tripled. battery_native
      68/68: the cut-6 row pins movsxd 48 63 /r, SXTW 0x93407C00,
      the W-ORR 0x2A0003E0, and both by-name refusals; the
      defect-108 unsigned-brif regression row (cut 5's promise)
      rides here too — B.LO/B.HS masked-pin over the fused brif.
      ONE first-exec catch: the hand-built battery fns carry
      empty reg_tys — the emit path now guards ty_of by the
      vec's own length (the lower always records; the literal
      constructor does not).]
      [session-28 audit row (same day): the coverage audit's
      catch — cut 5's check had NO row forcing SPILLED div
      operands (the 8i reload law's div shape); a 20-live
      mid-body div row now pins the behavioral property (the
      CBNZ exists on the path whatever the seat, the trap
      message pools). battery_native 69/69.]
      [slice 8j landed 2026-10-09 session 26: the disp32 frame
      — amd64's 15-slot disp8 ceiling LIFTED. Every slot-addressing
      helper (spill load/store, f64 load/store, ucomisd/subsd
      mem forms, cmp mem/reg-mem) now rides ONE shared tail
      (emit_slot_modrm): mod=01 disp8 while -8(slot)-8 >= -128
      (the bytes IDENTICAL to the old emission — every existing
      pin held untouched), mod=10 disp32 beyond; the refusal
      moved to a 4096-slot sanity cap (32KB — far past anything
      the surface builds). The unlock: native7 (sixteen lives)
      now BUILDS and EXECS on amd64 too — it was the arm64-only
      spill fixture (its slots ride past 15 through the mod=10
      tail: 4C 89 9D D0 FE FF FF = mov [rbp-0x130], r11, pinned
      in the battery row that used to pin the refusal); the
      demo/smoke grew =rhospillw-amd64 (35 images EXEC);
      native_diff unskipped native7/amd64 (17 rows). arm64
      needed nothing — its sp-relative imm12 scaling never had
      the ceiling.]

      [slice 10 REGISTERED 2026-10-09 session 26 (docs-only — the
      same unregistered-row gap as slice 9: the plan names it, no
      slice claimed it. Zero code landed.):] the index TIGHTENING
      (plan §2.2 step 4 / §2.4 / D35) — the SINGLE BREAKING
      WINDOW of the 0.2.x line. W.R16's ADDITIVE half is CLOSED
      (steps 1+3 landed both compilers: §20's `usize`-currency law,
      the checker's `usize` index wants on BOTH sides, defect 93's
      i64-domain check, and 172 casts spent across the corpus); step
      4 was never taken ("never this wave's to take"). It removes
      BOTH transitional acceptances (§20's second bullet, both
      defined-behaviour today, both 0.3.0-expiring): a string
      receiver's any-lane index (a float saturating onto the i32
      lane) and unchecked slice bounds saturating the same way.
      Index AND bounds alike demand `usize` exactly, one refusal
      text, both compilers; the corpus migration rides the same
      cast-spend ledger W.R16 used. It rides WITH the native wave
      because that is the only moment the breaking cost is already
      being paid (D35's own reason). Both compilers land it in one
      commit — a one-sided breaking window is not a window, it is a
      bug report.]

      [slice 10 LANDED 2026-10-10 session 28: index AND bounds
      alike demand `usize` exactly — §20 rewritten to the tightened
      law, both compilers in the one commit. The checker halves:
      boot's ND_INDEX/ND_SLICE sites take `i->kind != TY_USIZE`
      (the want still adapts literals), self's Index/Slice rows
      the `same(it, Ty.Usize)` twin; the refusal texts — `index
      needs usize, got '<t>'` / `slice bound needs usize, got
      '<t>'` — byte-identical on both sides. The corpus migration
      spent ~380 `as usize` casts across std/, libs/compiler
      (every battery and zz_ root included), tests/ (the
      cast-spend ledger W.R16 used); the trap twins moved to
      the `usize` edge itself: 4294967295 traps
      under the UNSIGNED lane check, never wraps to -1
      (index_lanes_trap / slice_lanes_trap; the 2³²+k class no
      longer compiles), and a NEW lang trap row pins the
      explicit-cast wrap — a negative i32 through `as usize`
      becomes the huge lane value and traps under the same
      unsigned check (the cast is the programmer's, the trap is
      the law's; index_cast_wrap_trap, verified through both
      roads). Four new diag rows pin the window's
      refusals (i64 index, f64 string index, i64 slice bound,
      f64 slice bounds). THE W.R5 SIGN-INDUCTION FAMILY RETIRED
      WITH THE IDIOM IT POLICED: cuts 3/5's signed `as i32`
      guard forms can no longer reach a proof (a signed counter
      cannot sit at an index site), so the migrated fixture
      matrix re-pins the guard law's ORDER rule over the retyped
      usize shapes — the negative-init class became refusal rows
      (the type law subsumes it), the +2-step/defer/pre-loop-
      write shapes FLIPPED to check-free (their old keeps were
      the sign induction's stricter write discipline, not the
      guard's), the nested-write/body-shadow/write-first shapes
      keep their checks, and the cut-5 param/region/+2/nested
      shapes moved to the frees (none falls between a guard and
      its access; the if-guard is its own one-shot proof point).
      The unreachable machinery itself (guard_pair_of's signed
      branch, the block-pass sign scans, cut 5's sign sources —
      both compilers) stays as inert defense-in-depth, REGISTERED
      BELOW as the wave's N1.x hygiene row. if_guard_fuzz's
      generator rides the usize forms (`len(p)` vs `len(p) + 0`
      twins — it had been passing VACUOUSLY, two refusals
      comparing equal). battery_selfrun's cut-2/3/5 rows mirror
      the C migration (the signed probes now assert the refusal
      text through build_full; the usize canonical still runs
      `6\n`/exit 0 through self_run — the migration's own
      behavior-preservation proof). selftest 2095/2095; suites
      304/304 (the cast-wrap trap row included).]

      [REMAINING UNREGISTERED ROWS of this wave, named here so the
      gap is deliberate rather than invisible (each still rides
      N1.0/N1.x prose until it is registered like slices 9/10): the
      FULL-CORPUS differential column (superdiff's native lane over
      the whole suite — the in-surface parity images are a separate,
      smaller thing), the ring CI step (N1.x's "self build → native
      hello → ring child rebuilds corpus"), cross-module Call
      (slice 9c's prerequisite — OBSERVED WORKING 2026-10-09: the
      seam lowers every module's plain fns into the one image and
      reachability filters from main, so a `use`d module's pub fn
      calls exec (rc=42 under linux/arm64); the row is about the
      hand-built isel's `known` surface, not the seam), `intrin-
      sics.native` (D6 — still consumerless), and Mach-O + ad-hoc
      codesign (N1.x's head, the LC_CODE_SIGNATURE SHA-256 over
      linkedit, the hardest slice by its own design note), and
      the slice-10 HYGIENE row: the W.R5 sign-induction machinery
      both compilers still carry (guard_pair_of's signed branch,
      the block-pass sign scans, cut 5's sign sources) is now
      unreachable by type — a signed counter cannot sit at an
      index site — kept as inert defense-in-depth by slice 10's
      own landing; its removal (or its re-arming behind an
      explicit register opt-in) is N1.x cleanup, NOT language law.
      [cross-module Call CLOSED 2026-10-10 session 32, as the
      pin the row asked for: the isel's module surface builds its
      `known` list over the WHOLE concatenated fn list by con-
      struction (the seam's own observation), so the property to
      hold is GROUPING-INDEPENDENCE — two source modules' lists
      concatenated emit BYTE-IDENTICAL bytes to the single-list
      build of the same fns in the same order (grouping carries
      no information), both ISAs, plus the duplicate-across-
      modules refusal by the image's own law. Pin: battery_
      native's grouping row (70/70).]
      [NATIVE HEAP REGISTERED 2026-10-10 session 32 (docs-only —
      the wave's own "the rho heap over the bss window rides a
      later cut", now with an owner and slices; zero code.): the
      managed object over nalloc — the unlock for the FULL-CORPUS
      differential column, ring CI, 9c's std.native consumers,
      and every real rho program natively (strings, slices,
      rc-structs all ride it). THE SURFACE TODAY: the isel takes
      in-module Calls + the declared rt list (nwrite/nexit +
      9b's nmemcpy/nmemset/nabort/nalloc/nprint_i64); the seam
      refuses anything richer BY NAME ("the slice is i64/f64-
      only" — a string-using main dies at build). WHAT THE HEAP
      NEEDS, in dependency order: **H1** = the kernel block ops
      natively — k.alloc/k.free/retain over nalloc with the
      counted-block HEADER law (rc/wrc/walker/size) laid in the
      bss window by the runtime, the walker PTR read from the
      header, and release's walker CALL as an INDIRECT call —
      the first indirect call the native side ever needs (T1's
      "no call_indirect outside the kernel" holds: this IS the
      kernel, natively); a real-source fixture allocating one
      block (make([]i64, n) + a sum loop) execs 42 on both
      arches. **H2** = the walker discipline — drop/defer/weak
      release paths through the same indirect walker, fixtures
      with structs carrying structs (the walker-of-walkers
      shape), rc assertions through refcount probes (a debug
      intrinsic reading the header). **H3** = strings + print:
      the str block (ptr,len) pair, nprint_str over nprint_i64's
      shape, printf's {} format walk calling it — THE STDOUT
      COLUMN of native_diff activates (same corpus, same stdout
      + exit, three roads). **H4** = the corpus differential:
      superdiff's native lane over the whole suite (SKIP-able
      per-leg like every external), the ring CI step, and 9c's
      std.native through rho-pkg on top. SIZING: H1 is the hard
      one (the indirect call + the header ABI table); H3 is
      mostly wiring; H4 is legs, not law.]
      [slice H1a REGISTERED+LANDED 2026-10-11 session 33: the buf
      pair — H1's own substrate, split out because the header
      ops need it whole. A Buf2 VALUE occupies two adjacent
      Buf2-typed vregs (r, r+1), the shape every two-word object
      rides (the slice's (ptr,len), later the header's fields).
      THE SURFACE, both ISAs: SlotGet/SlotSet over the pair
      (slot_pair_ok — base and tail both Buf2, idx <= 1, the
      enum-row slot ops with their parking conversions refuse BY
      NAME); a Buf2 PARAM consumes TWO adjacent argregs and
      lands both lanes (arm64's register landings now ride the
      PM RESOLVER with the spill stores first — the amd64 law
      since 8e's landing-collision defect; a pair's lane-0
      landing must never clobber the argreg lane-1 still reads,
      and the pre-existing single-lane hazard closed with it —
      byte-stable for every non-colliding shape, all 70 pins
      held); a Buf2 ARG parks BOTH lanes for the argreg load
      (the needs-scan assigns the tail's slot, the park scan
      stores it); a Buf2 CALL RESULT seats BOTH lanes off
      (rax,rdx)/(x0,x1) — and its tail lane is NEVER parked or
      reloaded (the reload scan would otherwise restore the
      pre-call garbage OVER the just-seated rdx/x1 — the defect
      the review caught before any exec); a Buf2 RETURN rides
      the same pair. THE HONEST GATES: a buf2 pair cannot cross
      a block edge in this slice (the edge pm moves one lane —
      pair-shaped edges ride the cut that needs them), a buf2
      call result/return without its adjacent tail lane vreg
      refuses, a slot_set value must be a register. PINS:
      battery_native 74/74 (the H1a module — mkpair(111,222)
      builds the pair through two slot_sets and RETURNS it,
      pairsum's buf2 param lands both argregs and slot_gets —
      hand-decoded against the ISA tables, 147/132 bytes with
      the seat/park/load/ret bytes asserted on both ISAs; the
      four refusal rows). EXEC PROOF: the demo driver's
      =h1apair-amd64/=h1apair-arm64 legs — main = pairsum(
      mkpair(111,222)) = 333 -> exit 77 under real kernels,
      BOTH arches (amd64 under Rosetta, arm64 native); the
      smoke grew the legs (FORTY-ONE images); every pre-existing
      demo section byte-stable (the canary law, all 39 sections
      diffed EMPTY). NOTE: amd64's i64 Term.Ret seat emits a
      dead identity `mov rax, rax` when the home is already rax
      (3 bytes, pre-existing since slice 3 — visible in the H1a
      image's hand-decode; the identity guard ride the next
      cut's cleanup, not this one).]
      [slice H1b LANDED 2026-10-11 session 33: the kernel block
      ops — H1's registered acceptance MET ("a real-source
      fixture allocating one block (make([]i64, n) + a sum loop)
      execs 42 on both arches"). THE NATIVE KERNEL, kernel-named
      (the lower's own call targets — k.alloc/k.free/k.retain/
      k.release/k.buf_alloc/k.sretain/k.srelease), authored
      through 9a's mnemonic layer: the counted-block header law
      [rc][wrc][walker FN PTR][size] (32 bytes) then payload —
      buffers add [len@32][cap@40], data at +48; k.alloc wraps
      nalloc (total = align8(size+32), stamps rc=1/walker=0),
      k.release's WALKER DISPATCH is the first INDIRECT call the
      native side ever emits (amd64 CALL RSI behind a sub/add
      rsp,8 alignment pair; arm64 BLR X10 with the x30 pre/post
      park — both byte-pinned), the wrc check pins dead blocks
      for weak views, and k.free is the honest no-op (the bump
      never reuses; a free list rides the cut that needs one).
      The sretain/srelease pool guards carry the 0 bound (dead
      compare today; H3's string pool swaps the imm for the real
      pool top — the byte site is pinned so the swap is a LAW
      change, not a rewrite). THE RT LAYER REFACTOR: rt_fn_bytes
      split into rt_emit (into a SHARED builder — the kernel
      fns call each other through fn_<name> labels, resolvable
      only when the whole rt list sits in one Asm) + the solo
      wrapper + the rt_fns_bytes LIST form (the battery's pin
      path); isel_module_rt_* emits through rt_emit (byte-
      identical for every existing rt fn — the solo pins and
      all 41 smoke sections held). THE SEAM: native_lower_rc
      rewrites Retain/Release onto the surface the isel already
      owns BEFORE the const fixup — Ref operands become plain
      k.retain/k.release calls; a buf2 pair's data pointer
      extracts through slot_get, k.sretain returns it, and the
      retained pair REBUILDS through two slot_sets over the
      original dst pair (low_make's own shape — zero new isel
      ops for refcounting); fn-value/weak refusals by name
      (H2's rows). The fixup also materializes literal slot_set
      VALUES (the pipeline folds make's count into the pair's
      len lane). THE CONDITIONAL LINK LAW: the k.* set + nalloc
      join the rt list ONLY when a k.* call rides the final fn
      list, and then the image grows the RW bss window
      (elf_static_rw, 64MiB memsz at 0x600000, entry +176) —
      kernel-free programs (native1..11) keep the historical
      one-segment image BYTE-IDENTICAL. TWO LATENT DEFECTS the
      first execs caught, both pre-existing: (1) THE CAST USE
      GAP (9b-cut-6 vintage) — the interval walk had no Cast
      arm, so an operand whose ONLY use was the cast died at
      birth and its home was reused under the value (native13's
      `xs[0] as i32` returned the data pointer; every prior
      fixture's cast operand had other uses); the arm exists on
      both ISAs now and the four cut-6 byte pins re-pinned (the
      cast result now seats a SECOND register — rdx/x1 — since
      the param stays live). (2) THE BACK-EDGE KEEP-ALIVE
      (slice-4 vintage) — position-linear intervals died a
      loop-invariant vreg at its first in-loop use, so the body
      reused its home under the value (native12's sum read the
      loop counter as the slice pointer on iteration 2 and
      trapped; every prior loop fixture threaded cross-
      iteration values through block params, so no pre-loop
      vreg was ever used inside a loop); a vreg live at a loop
      header's entry per the linear walk now extends to the
      back edge — every Br to an earlier-or-equal block, both
      ISAs. Fixtures: tests/ir/native12.rho (make + store +
      store + a sum loop through a fn arg — the whole rc
      surface) and native13.rho (the alloc/store/load round-
      trip); rc 42/40 on all three roads. Pins: battery_native
      73/73 (the kernel byte row — 297/284 group bytes, every
      stamp sequence and both indirect-call encodings; the seam
      row's H1b half — phnum 2, the RW phdr's flags/vaddr, and
      native1's phnum 1). native_smoke leg 3 grew native12/13
      (FORTY-THREE exec legs); native_diff grew native12 (30
      rows). The remaining H1 tails (real walkers through the
      indirect call, rc probes) are H2's own rows.]
      [slice H2a LANDED 2026-10-11 session 34: the walker
      discipline's first half — REAL WALKERS through the indirect
      call, H2's registered acceptance opening. THE HEADER LAW
      REVISION: the native counted block mirrors the WASM-SHAPE
      header exactly (the layout offsets bake LHDR=16 into every
      struct field, so a 32-byte native header would force an
      offset translation layer at every field access): [rc:i32@0]
      [wrc:i32@4][walker id:i32@8][size:i32@12], payload@16;
      buffers add [len@16][cap@20], data@24. THE TABLE: the bss
      window's head becomes the WALKER TABLE (1024 slots at
      BSS_BASE, fn ptrs), nalloc's cell moved to +8192 — the
      dispatch reads the id at [p+8], hops [BSS+id*8], and calls
      (amd64: movsxd rsi / movabs rax,BSS / mov rsi,[rax+rsi*8] /
      the aligned CALL RSI; arm64: LDRSW X10 / the BSS ladder /
      LDR X10,[X9,X10,LSL #3] / BLR X10). THE SYNTHESIS: the
      driver's native_synth_walkers collects every stamped
      WalkStampId across the fn list, resolves each id's layout,
      and appends the walker as a plain IrFn over the surface
      the isel already owns — §24's death hook first (rc parked
      at -2 while the body runs, the restore rewrites rc to
      exactly 0), then each managed field through k.release /
      k.srelease / the fn-capture box — BEFORE the reachability
      walk so the drop hooks pull their user fns into the image;
      the walkers seed the reachability queue themselves (no
      Call edge ever names them — they ride the table). THE
      FILL: isel_module_rt_w_* emits the table fill at the image
      HEAD (lea rax,[rip+fn] / ADR X9 + the bss store per
      walker, then a jump to the entry fn — the entry stub's
      call lands on the fill); the walkers ride the image's
      INDIRECT-call surface by construction. THREE FIRST-EXEC
      DEFECTS, all in the hand-authored kernel asm, all now
      byte-pinned: (1) amd64's mov r64,[base+idx*8] modrm hard-
      coded reg=000 — the fn ptr landed in RAX while CALL RSI
      dispatched the RAW ID (segv at address 1); (2) arm64's
      table-hop LDR carried S=0 — the unshifted [X9+X10] read
      the wrong slot; (3) THE CALLEE-SAVED LAW: the walker is an
      ordinary fn and returns with the caller-saved regs
      clobbered (rax/x0 = its return value) — k.release's wrc
      read after the dispatch must see p, so p parks in
      RBX/X19 across the call (callee-saved, never in the
      isel's reduced file — k.alloc's own parking law; the
      amd64 twin of this defect read the WRONG BLOCK's wrc and
      happened not to fault), and arm64's k.alloc parks its
      total in X19 too (nalloc scratches x9/x10/x11 with its
      bump math — the draft's x11 stamp wrote the NEXT-FREE
      offset as the size). Fixtures: tests/ir/native14.rho
      (structs carrying structs — Outer{Inner,i64} shared by two
      outers, a Drop hook whose body reads a field through the
      raw block; rc 43 = 20+1+20+2 on all three roads) — the
      walker-of-walkers shape walks Outer's hook then releases
      the shared Inner once. The demo driver's =wtprobe legs
      (BOTH ISAs — the fill lands and reads back inside the
      text segment's bounds, exit 43; the layout-invariant
      range-check shape so the smoke pins the exit). Pins:
      battery_native 73/73 (the H2a kernel row — 284/288 group
      bytes, the park + hop + parked-wrc byte lanes on both
      ISAs; the seam row's phnum-2 half; 9b-cut-2's bump rows
      re-pinned for the cell's +8192 move). native_smoke grew
      wtprobe-amd64/arm64 + native14 (FORTY-FIVE exec legs);
      native_diff grew native14 (33 rows). H2's remaining tails
      (weak views through WalkStamp, defer paths, the rc probe
      intrinsic) ride H2b.]
      [slice H3 LANDED 2026-10-11 session 35: strings + print —
      the registered acceptance MET ("printf's {} format walk
      calling it — THE STDOUT COLUMN of native_diff activates").
      THE POOL: literals ride their OWN read-only PT_LOAD at
      POOL_BASE 0x500000 (elf_static_pool; the file pads past the
      code to the 4096 congruence; 1MiB budget — the [0x500000,
      0x600000) window — refuses by name past it). A BufLit
      rewrites AT THE SEAM into two plain Consts — the ABSOLUTE
      pool address (POOL_BASE+off) and the byte length — into
      the pair's own two lanes, so the isel's existing Const
      machinery seats the pointer and NO label threading rides
      the image; the isel never sees a BufLit. First-use order
      over the REACHED fn list is the pool's determinism; dupli-
      cates pool once; the EMPTY literal seats at offset 0 (its
      zero-length write never dereferences, but its RELEASE
      still reads the guard — one-past-the-end fell to the
      counted-block path and faulted on garbage: the native16
      first-exec catch). THE GUARD LAW: k.sretain/k.srelease's
      H1b dead compare (cmp 0 / cmp zr) became the real pool top
      — ONE unsigned compare (jb/LO), pool_top 0 keeping the
      pool-free kernel bytes byte-identical; arm64 seats the top
      in x9 first (cmp's imm12 cannot hold it). THE FMT LANE:
      Lower grew a `native` flag (build_native's lowering twin,
      lower_fn_all_t) and printf/eprintf desugar PER CALL SITE
      (B7.3's own law) onto the write surface — literal runs
      pool and write (nprint_str(p,l) on stdout, nwrite(fd,p,l)
      on stderr), i64-family holes through nprint_i64 (the
      Cast-to-i64 ride), bool holes two pooled arms around a
      branch, str holes through nprint_str with the retain/
      release pair riding the pool-guarded kernel — nothing
      routes through the wasm string-builder kernel (it is wasm
      bytecode, not rho IR). THE HONEST GATES, each refusing BY
      NAME (native17..23 pin the texts): the f64 hole, the u64
      hole, the directives ({} only), the format verb, the
      eprintf int hole (nprint_i64's bytes pin fd 1), the
      concat (k.strcat2 is not a native fn), and the sub-32
      load/store widths (a byte lane would silently read wide —
      the neighbors' bytes ride in; i32/u32/bool/i64/u64/f64/
      ref only, the width law in BOTH isels). THREE DEFECTS the
      first execs caught: (1) THE PAIR-SEAT CLOBBER (both ISAs,
      call-result AND ret arms) — a buf2 result seats lane 0 off
      rax/x0 and lane 1 off rdx/x1, but lane 0's home could BE
      rdx/x1: its move clobbered the length before lane 1 read
      it (len(t) printed the POINTER; the seat-ORDER law landed
      — endangered lane first, the full rax<->rdx / x0<->x1 swap
      parks through r10/x10; every non-colliding shape keeps its
      exact bytes, all existing pins held); (2) THE PASS-USE GAP
      — op_uses counted a slot op as a use of the ROW only, so a
      pair-tail def whose only reader was SlotGet(b,1) died to
      DCE (the len Const vanished and its home was reused under
      it); the use law now counts the row+idx lane (a Set reads
      the row and its tail — conservative keeps-alive); (3) the
      empty-literal offset (above). FIXTURES: tests/ir/
      native15.rho (printf through real source — str/len/bool/
      esc/int holes, two strings in one call, the checksum exit;
      byte-identical stdout + rc 42 across ALL THREE roads) and
      native16.rho (the stderr lane, a conditional string
      return, the empty-string edge; stdout+stderr+rc asserted
      across the lanes). native2 — the slice-8 string REFUSAL
      fixture, "the first program the seam ever refused" —
      UNREFUSED: it builds and execs 42 natively now (the
      battery row and the diff row both flipped; the honest
      gate moved to the fmt/width family). NATIVE_DIFF's STDOUT
      COLUMN ACTIVATED: every corpus row compares the streams,
      not just exits (the generic loop + the native15/16 probe
      rows assert stdout, stderr, and rc against the wasm
      lane's). Pins: battery_native 77/77 (the seam pool row —
      phnum 3, the pool phdr's flags/vaddr/filesz/align/
      congruence, the first-use literal bytes at p_offset, the
      bss-third law, the pool-free canaries native1=1/native12=2
      phnum; nprint_str's exact bytes both ISAs; the guard-law
      row — cmp rdi,imm32 with the REX.W prefix / the movz+movk
      x9 ladder + cmp, the pool_top-0 byte-identity, the 1MiB
      cap refusal; the seven refusal rows). native_smoke leg 3
      grew native2/15/16 with stream assertions (FIFTY-ONE exec
      legs). REMAINING H3 TAILS, registered for the next cuts:
      the u64 printer (nprint_u64), the native float text (the
      f64 hole — the exact-roundtrip bignum kernel is wasm
      bytecode today; porting its algorithm onto the isel's IR
      surface or a hand-authored mnemonic twin is the lift), the
      directives, byte indexing (the sub-32 loads), and concat
      (k.strcat2/buf_fill over nalloc).]
      [slice H3 cut 2 LANDED 2026-10-11 session 35: the sub-32
      width arms + the unsigned printer — two of cut 1's
      registered tails closed. THE WIDTH ARMS: Load/Store over
      U8/I8/U16/I16 on BOTH isels — amd64 movzx/movsx (0F
      B6/B7/BE/BF over the same SIB/REX law the word loads ride)
      and the low-byte/66-prefixed stores (88 /r, 66 89 /r);
      arm64 LDRB/LDRH zero-extend through the W dest, LDRSB/
      LDRSH sign-extend into X, STRB/STRH store; the imm12
      scaling law is now width-keyed (mem_scale: 1/2/4/8 — the
      old 8-alignment demand relaxed to the width's own scale,
      the refusal re-texted "width-aligned"). String byte
      indexing execs: native24 sums "Hello, bytes!" through
      s[i] (rc 44, byte-identical stdout on all three roads) —
      the first native program reading string BYTES. THE
      UNSIGNED PRINTER: nprint_u64 on both ISAs (nprint_i64's
      digit loop WITHOUT the sign block — amd64 xor edx/div
      rcx; arm64 UDIV/MSUB), the u64 fmt hole wired through it
      (the Cast ride is the width-preserving move). native19 —
      cut 1's u64 REFUSAL fixture — UNREFUSED: MAX64 itself
      prints (18446744073709551615, the 2^63 seam, zero, one;
      rc 42 on all three roads), exactly as native2 was un-
      refused by the pool. ONE first-exec catch: ALL SIX arm64
      byte/half encoding constants were hand-converted to
      decimal WRONG (the STRB base off by 0x6B680 — a byte
      store landed as strb w1,[x3,#0xe52], the single-index
      fixture segfaulted at the first access); the lesson
      re-learned a THIRD time (defects 108 and the B.cond bits
      before it): COMPUTE encoding constants, never hand-convert
      — the battery rows pin the true bytes (40 0F B6 50 00 /
      0x39400001 LDRB / 88 50 00 / 0x39000001 STRB). Pins:
      battery_native 79/79 (the width-law row + the nprint_u64
      shape row; the u64 and byte refusal rows FLIPPED to
      positive); native_diff grew native19/23/24 as differential
      rows (55 pass); the smoke's leg 3 grew them with stdout
      assertions. REMAINING H3 TAILS: the directives, the
      native float text (the f64 hole), the eprintf-int fd-2
      twin, the loop-carried builder (a buf2 pair crossing a
      block edge — native26 pins the refusal).]
    - H3 CUT 3 (2026-10-11 session 36): THE CONCAT FAMILY LANDED
      (both ISAs) — nmemcpy joined the emitted rt list (amd64
      rep movsb / arm64's byte loop, both pre-existing emitters
      now reachable), k.strcat2 (buf_alloc(len, len+1) + two
      memcpys), k.buf_fill (a tail jmp into nmemcpy), k.append
      (the amortized builder: cap@data-4, in-place memcpy + the
      len@data-8 stamp when the cap holds, need*2+1 grow other-
      wise). FOUR first-exec catches, the session's harvest:
      (1) the amd64 epilogues popped rbx TWICE (5 pushes, 6
      pops) — ret to garbage; (2) THE MID-CALL PARK LAW: k.buf_
      alloc parks its args in rbx/r12 / x19-x20, and callee-
      saved only holds vs the OUTSIDE world — strcat2/append
      saved the file at entry but their LIVE parks were de-
      stroyed mid-fn by the nested call (the p1/l1 values were
      gone before the first memcpy); law: values that must
      survive a nested rt call ride the STACK (amd64 push/pop
      around the call; arm64 the frame's free tail sp+0x30/38);
      (3) arm64 k.alloc itself borrowed x19 — its own CALLER
      buf_alloc parks len there (the header stamped the ALIGNED
      SIZE 48 as the len); k.alloc now scratches x13 (x9..x12
      belong to nalloc); (4) k.append's cap read faults on a
      POOLED left (no header) — the sretain guard law rides the
      append too (need computed first, then cmp/jb grow; pooled
      appends always grow). AND THE ISEL LAW: a vreg with no
      defining inst (the slot-area pairs — rc-rewrite retain/
      release dsts, the concat out-pair) kept interval start=0,
      so the scan seated it from the fn head and every call
      park snapshotted the UNWRITTEN home (entry garbage) into
      its slot; the concat's srelease then loaded the poison.
      LAW: such vregs ride MEMORY ONLY (a slot, no home) — both
      isels; the fn params (start=0 too) are excluded. Pins:
      battery_native 80/80 (the concat kernel row — the mid-call
      parks, the pool guard, the new mnemonics mn_ja/mn_cmp_r64_
      r64/mn_subs_rr; the H1a slot row re-pinned to the
      through-memory pair law; the 9b divisor fixture now
      DECLARES its params — the paramless shape relied on the
      old start=0 seating); native_diff 58 rows (native22/25
      stdout rows, native26 the refusal gate).
      MACH-O RESEARCH (2026-10-09 session 25, python-prototyped
      on darwin 25.2 arm64 — recorded here for the slice, ZERO
      rho code): (a) STATIC binaries are DEAD on arm64-mac — ld's
      own -static LC_UNIXTHREAD output is SIGKILLed even after a
      codesign(1) ad-hoc signature; the dyld route is mandatory.
      (b) dyld's hard laws (each isolated by bisecting a reduced
      clang image): LC_LOAD_DYLINKER required (name.offset = 12
      — the string starts AFTER the 3-u32 command head), at
      least one LC_LOAD_DYLIB (libSystem), LC_SYMTAB with a real
      string table, LC_UUID, __LINKEDIT, __TEXT with nsects
      consistent with its section structs, flags 0x200085
      (PIE|NOUNDEFS|DYLDLINK|TWOLEVEL); droppable: BUILD_VERSION,
      SOURCE_VERSION, FUNCTION_STARTS, DATA_IN_CODE, DYSYMTAB,
      DYLD_CHAINED_FIXUPS, DYLD_EXPORTS_TRIE. (c) THE AD-HOC CODE
      SIGNATURE, fully reverse-engineered and VERIFIED (codesign
      -v green over a self-written blob): the CS blobs are
      BIG-ENDIAN; SuperBlob count=3 (CodeDirectory, requirements
      [the 12-byte empty set fade0c01..], info [the 8-byte empty
      fade0b01..]) with the CD AFTER the 12+8*count index; CD
      v0x20400, flags=2 (CS_ADHOC), identOffset=88, nSpecial=2
      (slot -1 = sha256(empty-requirements), slot -2 = 32 zero
      bytes); the hashSize/hashType/platform/pageSize byte-quad
      packs hashSize in the HIGH byte (32<<24|2<<16|0<<8|14 —
      getting this backwards reads as "digest algorithm not
      supported"); execSegBase=0, execSegLimit=__TEXT vmsize,
      execSegFlags=1 (CS_EXECSEG_MAIN) — the kernel rejects zeros
      here; pages are 16K (pageSize log2=14), each SHA256'd, the
      LAST page hashed RAW at codeLimit with NO zero padding;
      codeLimit=dataoff (the blob, 16-aligned in linkedit).
      (d) THE REMAINING BLOCKER: even codesign-signed, the
      hand-built container WEDGES THE KERNEL — the exec leaves an
      unkillable UNE-state zombie (stuck in the kernel's exit
      path), so the last container delta vs the known-good
      reduced-clang image (symtab entry count, section set) needs
      isolation under a VM/kernel trace — NOT on a dev host; each
      wedged process leaks kernel state. The raw darwin syscalls
      themselves are fine (exit=0x2000001/write=0x2000004 via x16
      + svc #0x80 execs 42 from a C test).]
    - H3 CUT 4 (2026-10-11 session 37): THE EPRINTF-INT TWINS —
      the fmt surface's last INT hole unrefused, cut 3's
      registered tail. THE FD-PARAMETERIZED CORES (both ISAs):
      emit_pi64_amd64/emit_pu64_amd64 and emit_pi64_arm64/
      emit_pu64_arm64, factored out of the fd-1 emitters with the
      fd-1 BYTES IDENTICAL (the existing shape rows pin them);
      the _err twins pass fd 2 and their OWN label prefixes
      (rt_pe/rt_qe beside rt_pi/rt_pu — one asm builder binds
      labels GLOBALLY, so two cores in one image need distinct
      names). THE DELTA IS THE LAW, pinned as its own battery
      row: an _err twin differs from its fd-1 twin in exactly
      ONE byte/word — the fd seat's low immediate (1 vs 2) —
      amd64 mov rdi,2 + mov eax,1 + syscall (48 C7 C7 02 00 00
      00 B8 01 00 00 00 0F 05), arm64 movz x0,#2 + mov x1,x9 +
      movz x8,#64 (0xD2800040 / 0xAA0903E1 / 0xD2800808 —
      computed, never hand-converted, the cut-2 lesson). THE
      LINK law extends: wants_nprint scans all five printer
      names and the conditional rt list pushes the twins beside
      their fd-1 elders (the same conditional-link shape). THE
      LOWER's fd law: only fds 1|2 exist on the native fmt
      surface — fd-2 int holes route nprint_i64_err/nprint_u64_
      err (the u64 sign-domain rule keeps its Cast ride; any
      other fd refuses by name). NATIVE21 UNREFUSED: eprintf
      ("n={} m={}\n", 3, -7) + eprintf("u={}\n", MAX64) — the
      sign block and the unsigned domain print on stderr, rc 0,
      byte-identical stderr across all three roads (native21
      moved from native_diff's fmt/width GATE loop to its probe
      loop, where the stderr column compares; 58 rows holds —
      the gate loop lost two checks, the probe loop gained two
      rows). THE SMOKE's two-run stream law: native16's merged
      2>&1 capture interleaves the fds nondeterministically (the
      native_diff law; first observed flake: the stderr warning
      landing mid-chunk inside a stdout print's three-write
      walk) — both streams now assert over docker's OWN stdout
      in two runs (2>/dev/null, then 2>&1 >/dev/null), the
      closing "done" stderr line pinned with them. native21
      rides the merged capture (stderr-only output — no cross-fd
      interleaving exists to flake). Pins: battery_native 81/81
      (the twin-law row — the fd-2 syscall seat both ISAs, the
      single-delta law, the arm64 fd word); native_smoke leg 3
      grew native21 (73 exec legs). REMAINING H3 TAILS: the
      directives, the native float text (the f64 hole), the
      loop-carried builder (native26 — a buf2 pair crossing a
      block edge).
    - H3 CUT 5 (2026-10-11 session 37): THE LOOP-CARRIED BUILDER
      — the pair edge, cut 3's registered tail, unrefused on both
      ISAs. THE LANE-EXPANSION LAW: a Buf2 block arg moves BOTH
      its lanes across the edge — the head into the target
      param's head, its adjacent tail vreg into the param's OWN
      tail — at every pm_edge site (the Br term, both BrIf
      landing pads; both ISAs; the slot-aware store-first law
      rides per lane: spilled dsts store first, the register pm
      between, spilled srcs load last). THE EDGE VALIDATION law
      (term_edge_pair_ok, replacing H1a's blanket refusal): the
      two sides must agree LANE FOR LANE — a pair arg needs a
      pair param ("a block edge must move a buf2 pair whole"),
      and each side must carry its adjacent tail vreg (the arg's
      and the param's own refusal rows). THE INTERVAL GAP the
      review caught before any exec: the term-arg walks extended
      only the HEAD's interval end — a pair arg's tail could die
      at its last inst use INSIDE the block, its home be reused
      under it, and the edge pm would move the reuse's garbage;
      the walks now extend the tail's end to the edge (both
      term shapes, both ISAs). NATIVE26 UNREFUSED: s = s + "y"
      through nine iterations prints len 10, rc 0, byte-identi-
      cal stdout on all three roads (the row moved from
      native_diff's gate loop to its probe loop — 58 rows
      holds). NATIVE27, the stress fixture: TWO loop-carried
      builders, so one pair lives ACROSS the other's strcat2
      call every iteration (the mid-call park law riding the
      pair edge) and two pairs cross the back edge together —
      "6 6", rc 7 on all three roads (native_diff 60 rows; the
      smoke's leg 3 grew native26/27 — 77 exec legs). Pins:
      battery_native 81/81 (the H1a edge row RE-PINNED: the
      well-formed pair edge builds on both isels, the two
      malformed shapes refuse by the new names; the native26
      seam row flipped positive). REMAINING H3 TAILS: the
      directives, the native float text (the f64 hole), and the
      format verb (the string-builder kernel is wasm bytecode).
    - H3 CUT 6a (2026-10-11 session 37): THE TEXT DIRECTIVES —
      width/align land for STRING and BOOL holes, both ISAs.
      THE PAD CORE: npad/npad_err (emit_npad_amd64/arm64, the
      fd-parameterized law) — npad(base, len, cnt) writes the
      TAIL SLICE of a pooled spaces run (cnt bytes ending at
      base+len), clamped by ONE unsigned compare (cnt >u len
      returns: a negative diff reads huge unsigned, an over-run
      is impossible past the width parser's own 1024 cap but is
      guarded anyway); amd64 cmp rdx,rsi / ja, arm64 cmp x2,x1 /
      b.hi. THE POOLED RUN: ONE 1024-space literal per image (the
      pool's content dedup — every pad site emits the same
      run), the call sites passing its two lanes + the count.
      THE DESUGAR (nfmt_hole grows the FmtSpec param; the walk
      parses the directive with the checker's own fmtd_parse —
      the anchor law already confines '0'/prec to numbers and
      base to ints, so a TEXT directive is align+width by
      construction, a defensive arm refusing the rest by name):
      strings compute diff = width - len on the LEN LANE and pad
      before (right), after (left), or half-and-rest (center,
      DivS — the wasm lane's own laws, width below the text
      length padding NOTHING through the clamp); bools count at
      COMPILE time (the texts are "true"/"false", lengths 4/5)
      and skip the core entirely at count <= 0. THE PRE-EXISTING
      DEFECT the bool LITERALS exposed: the copy-prop pass folds
      a single-use Const into Term.BrIf's condition seat (a
      literal bool hole lowers Const(1) → the fold seats
      Val.I64(1) where the term law wants a register), a shape
      the wasm backend always tolerated and the native isels
      refused — bool-literal holes had NEVER built natively
      (native15's bools are comparisons; no fixture had caught
      it). LAW: a BrIf condition may be the bool immediates 0|1
      (validation, both isels) and the emission materializes the
      literal into the scratch then runs the same cmp-0/CBNZ
      test (amd64 sel_opnd's literal law; arm64 sel_opnd64's
      twin, both the argless and the landing-pad shapes).
      NATIVE18 UNREFUSED — rewritten as the text-directive
      suite: three aligns on strings, width-below-len (no pad),
      three aligns on bools, and the STDERR directive lane —
      byte-identical stdout+stderr+rc on all three roads.
      NATIVE28 pins the MOVED gate (the INT directive family:
      width/'0'/base on ints — "the native fmt int directive
      rides a later cut ({} only on ints)"). REGISTERED TAIL
      (same class, not triggered by any fixture today): the
      copy-prop fold can equally seat a Const into a Br TERM
      ARG — the native pm wants registers there too; the day a
      fixture folds one, the edge pm materializes it (the wasm
      lane tolerates it today). [Session 38 CLOSED the tail's
      ambiguity: the materialization lives in the DRIVER's
      native_fixup_calls — every I64/F64v literal in a Br or
      BrIf-pad arg seat becomes a Const inst + fresh vreg
      before the isel (a law the loop headers' literal counter
      edges have ridden all along); the edge pm itself still
      wants registers. native30 pins the seat end-to-end —
      if/match arms with literal values fold `br b3(7)` (proved
      by the post-pipeline dump) and build + run byte-identical
      on all three roads.] Pins: battery_native 82/82 (the
      npad law row — the full byte/word sequences COMPUTED from
      the mnemonics' own laws, the cut-2 lesson: the clamp
      compare, the lea/add tail-slice seat, the fd-2 delta in
      the one imm/word); native_diff 62 rows (native18's probe
      row moved up from the gate loop; native28 the gate — the
      gate loop's checks moved with it);
      native_smoke leg 3 grew native18 (79 exec legs).
    - H3 CUT 6b (2026-10-11 session 37): THE INT DIRECTIVES —
      width/align and the '0' flag land for INT holes, both ISAs
      (the base family x/X/o/b stays the gate — native29). THE
      DIGIT-COUNT CORES: ndigits_i64/ndigits_u64 — the decimal
      text length (the i64 twin counts the '-'), one div-by-10
      walk (amd64 r11/rax/rcx; arm64 x11/x10/x13); the
      width/align desugar rides it: cnt = w - ndigits(v), ints
      defaulting RIGHT, npad before/after/half-split — the
      string arm's own laws. THE ZFILL CORES
      (nprint_i64_z/nprint_u64_z + the _err twins, fd-
      parameterized): digits into the red zone (the printer
      law), then THREE writes in order — the sign byte, the ZERO
      TAIL SLICE of the CALLER'S POOLED 1024-zero run (the width
      cap bounds every pad; a dynamic in-buffer fill would smash
      the 128-byte red zone, so the zeros ride the pool exactly
      like npad's spaces), the digits — w counting the sign in
      the total (the sb_zfill law). THREE first-exec catches,
      the cut's harvest: (1) THE PARK-ON-DIGITS bug (both ISAs'
      first draft): the parks (amd64 pushes, arm64 str imm)
      wrote straight INTO the red-zone digit buffer — rsp/sp
      must move BELOW the digits before parking (amd64 sub
      rsp,32 then the pushes; arm64 a 64-byte frame); (2) THE
      sp-ALIGNMENT LAW, the deeper one the amd64 lane cannot
      see: the arm64 draft's 56-byte park frame left sp 8 mod
      16 and THIS EXEC ENVIRONMENT (docker's arm64 VM) SIGBUSes
      any stack access at a non-16-aligned sp — isolated with a
      hand-written minimal ELF (sub #64/#48 pass, #56 faults;
      the isel prologues' own align-to-16 law, now the rt
      cores' law too); (3) THE '-'-IN-THE-PAD-SLOT bug (arm64):
      the dash byte seated at [sp,#30] — INSIDE the pad park
      slot's [sp,#24..32) high byte, so a negative value's own
      sign write clobbered its pad to a huge value and the
      unsigned clamp skipped the zeros (positives were fine —
      the cbz skipped the byte store); the byte now seats at
      [sp,#32], clear of every slot. NATIVE28 rewritten as the
      int-directive suite (three aligns, width-below-len, the
      signed zfills -0000042/-007, the u64 MAX domain at width
      20 and 022 — byte-identical on all three roads; session
      38's review pass added the MIN64 rows, the neg-wrap law
      in both ndigits and the zfill digit walk — the literal
      needs an i64-typed binding, a bare -9223372036854775808
      defaults to i32 and refuses — plus the signed center
      row); native29 pins the moved gate. Pins: battery_native
      83/83
      (the ndigits shape rows both ISAs; the zfill rows — the
      register seating, the clamp+slice, the park law; every
      constant computed from the mnemonics' laws); native_diff
      64 rows; native_smoke leg 3 grew native28 (81 exec legs,
      the MIN64 zfill + signed-center greps).
      REMAINING H3 TAILS: the base family (x/X/o/b — native29
      the gate), the native float text (the f64 hole), and the
      format verb (the string-builder kernel is wasm bytecode).
    - H3 CUT 6c (2026-10-12 session 38): THE BASE FAMILY —
      x/X/o/b land on both ISAs (the fmt surface's int holes are
      now COMPLETE). THE LAWS: the DECLARED width's two's-
      complement pattern rendered UNSIGNED — no prefix, no
      leading zeros, zero prints "0" (the wasm kernel's own
      law); the MASK rides IR ops in the lower (And over
      (1<<bits)-1; bits==64 passes as-is — the mask would
      overflow the shift), so sub-32 negatives render their
      pattern (i8 -1 → "ff"), not sign-extended garbage. THE
      CORES: ndigits_base(v, base) — the divisor rides the
      SECOND arg (not the baked 10; one div walk, count starts
      1); nprint_bits(v, base, upper) + the _err twin — the
      letter-offset law: d>=10 seats 'A'/'a' at '0'+10+7/'0'+10
      +39, picked by a test/branch on the upper flag BEFORE the
      walk (amd64 r11 the offset; arm64 x14; the rem<10 test
      rides SUBS #10 + b.lt — SIGNED, the difference goes
      negative); nprint_bits_z(v, base, upper, w, zp, zl) + the
      _err twin — the sb_zfill law over base text: NO sign
      byte, the zeros sit before ALL the digits, TWO writes
      (the pooled zero tail slice with the unsigned clamp, the
      digits), the parks in cut 6b's shapes (amd64 sub rsp,32 +
      the four pushes = 64 bytes; arm64 a 32-byte frame at
      16-aligned sp). THE TWO LATENT-DEFECT CATCHES, both
      first-exec: (1) mn_subs_imm's base constant was GARBAGE
      (0xdcf6d800, an illegal word — SUBS imm12 is 0xF1000000);
      the helper had NO caller until this cut's digit walk
      fired it and the arm64 VM SIGILLed — pinned as a battery
      row (0xF100296B); (2) the ORR mov alias seats XZR (not
      sp) in its register operand — "mov x2, sp" must ride ADD
      x2, sp, #0 (p64z's own law, honored in the draft's
      heat). NATIVE29 rewritten as the base suite (four bases
      bare, zero prints "0", width/align/center rows, the
      zero-fill rows, width-below-len, the i8/i16/i32 MASK
      rows, i64 -1, u64 MAX hex, the 64-bit binary boundary
      {:064b}, the stderr twin "beef") — byte-identical on all
      three roads (stdout AND stderr legs). Pins: battery_native
      85/85 (the ndigits_base shape rows — the divisor-from-arg
      law; the letter-offset rows; the park/frame rows; the
      SUBS latent-defect row; every constant computed from the
      mnemonics' laws; plus the Const-term-arg must-build rows,
      the cut-6a tail note below); native_diff 66 rows (native29
      AND native30 in the probe loop; the gate loop down to
      native17/native20 — the f64 hole and the format verb, the
      remaining H3 tails); native_smoke PASS (native29 +
      native30 ride leg 3; cli18 and cli29 now assert their
      stdout rows over a stdout-only SECOND run — the merged
      docker capture interleaves fds nondeterministically, the
      native16 law, and an eprintf row can split a stdout line
      mid-grep — cli18 flaked exactly so in this cut's first
      smoke run with a byte-correct binary); suites 331/331
      (two new diag rows close the fmt-refusal coverage gaps:
      a precision and a base are exclusive, and the precision
      needs digits).
      REMAINING H3 TAILS: the native float text (the f64 hole)
      and the format verb (the string-builder kernel is wasm
      bytecode).
      [slice 11 REGISTERED 2026-10-10 (docs-only — nothing here
      is A2-classified yet; cut 11a below is. Zero code.): the
      COUNT TYPE + the INDEX-CURSOR AUTOMATION, the two rows §20
      names and no slice claimed. §20's law covers the BUILTIN
      `len()` only; the USER half has no owner to this day:
      `Vec.n: i32` / `Vec.len -> i32` / `Vec.get/set(i: i32)` /
      `Map.len -> i32`, plus the library cursors (std.utf8.at,
      std.json.at, std.wasm.pos …). A non-negative quantity typed
      signed is why slice 10's migration had to SPEND ~380 casts
      rather than delete them — the corpus now carries 440 (libs)
      + 103 (std) + 34 (tests) `as usize` (libs+tests move with the
      in-flight 11a; std has not moved), and the RATIO is the
      finding: they come from a few cursor DECLARATIONS, not from
      use sites — `i` alone accounts for 92, then `z` 24 / `k` 23 /
      `at` 16 / `r` 15. On the declaration side libs holds 18
      explicit `let …: i32` bindings AND 1,210 bare
      `let mut x = <integer>;` bindings, every one of which infers
      i32 under §2.2's default (not all of them are cursors — but
      the suffix targets exactly that shape). So the real cost is
      ONE character per cursor, paid once at the declaration instead
      of at every use. Measured 2026-10-10:
      `let mut i: usize = 0` then `xs[i]` compiles with ZERO
      casts (verified).]

      CUT 11a — **A2, 0.2.x** (11c is cheaper and independent; either may
      go first — 11a unbreaks `for i in 0..n`, 11c unbreaks the
      bare `let mut i = 0` cursor): the range/for-in index
      idiom is BROKEN as slice 10 left it. `for i in 0..len(xs)`
      and `for i in 0..n` (n: usize) both refuse with FOUR
      errors — "a range's bounds must have the same type ('i32'
      vs 'usize')", then `i` lands i32, then "index needs usize,
      got 'i32'". The canonical index loop needs a cast. FIX (one
      sentence of law, no new conversion): a BARE LITERAL range
      bound adapts to the other bound's type — the want-adaptation
      §20 already grants at index sites, extended to the range
      position; `0..n` then types 0 as usize, `i` is usize, and
      `xs[i]` compiles. TWO REFINEMENTS the in-flight 11a
      implementation showed the registration missed, recorded here
      so the landing note does not have to rediscover them:
      **(a) ADAPTATION IS SUBJECT TO §2.2's FIT RULE, in the
      ADAPTED type** — a literal that does not fit its consumer is a
      compile error, so `0..255u8` refuses rather than wrapping (the
      `for_range_lit_too_big` row). **(b) THE NEGATED FORM IS ALSO
      A LITERAL** — `-1..n` must adapt as a unit, so the literal test
      covers `ND_UNARY`/`UN_NEG` over an `ND_INT`, not just a bare
      `ND_INT`. And note the fix reaches the DESUGAR, not only the
      checker: `desugar_for` must thread the bound's annotated type
      into the synthetic `let` it emits for the loop variable, or
      the retype never reaches `i`.
      PURELY ADDITIVE under plan §0.2 (programs
      refused today start compiling; nothing that compiles
      changes meaning) — so it is 0.2.x-legal, unlike 11b. Do NOT
      widen the accept to i32 AT the index site: `xs[i]` with
      i: i32 is what slice 10 removed on purpose, and re-admitting
      it would un-retire the W.R5 sign-induction family that
      slice 10's landing note retired WITH the idiom it policed.
      The automation the corpus wants is the RANGE FORM, not a
      second index width.

      CUT 11a LANDED 2026-10-10 session 29: the bare-literal range
      bound adapts to the other bound's type — both compilers, one
      law, both registered refinements included. The shape: when
      exactly ONE bound is bare-literal (the integer literal or its
      negated UN_NEG form — refinement (b)) and the OTHER bound's
      probed type is an integer type, the literal's desugared temp
      let carries the other bound's type as its annotation — the
      want flows into the literal exactly as at index sites, the
      re-check through the temps types lo/hi/i identically, and §
      2.2's fit rule rides the ADAPTED type (refinement (a):
      `300..k` with k: u8 refuses "integer literal 300 does not
      fit 'u8'"). boot (check_stmt.c): the annotation computes via
      a HELD probe of the non-literal bound (the iter-mode probe's
      own idempotence law) and rides desugar_for's two new Ty*
      params — the desugar threading the registration's own note
      demands; self (check/lib.rho): the For handler pre-types the
      non-literal bound (the slice-mode st0 probe's own pattern)
      and passes the Ty through mk_let_1's ty_ann — the same
      annotation shape the slice-mode counter temp already carries.
      BOTH directions open (`0..n` AND `n..5` with n: usize — the
      self side's pre-rewrite Some(lt) want on the hi bound was
      cosmetic: the desugared temp re-typed the literal to the i32
      default, so both compilers refused both directions before);
      both-literal ranges keep the i32 default (11a-r2's window);
      a negated literal under an unsigned other bound follows §3's
      wrap (`-1..n` is the empty range — the `let x: usize = -1`
      law, unchanged, verified). Spec: syntax §5's one-type
      sentence + type-system §20's range-position paragraph.
      Fixtures: tests/lang/for_range_adapt_test.rho (EIGHT rows —
      the len idiom, the usize binding, the mirror direction, the
      empty range, the i64 lane, the negated literal, the §3 wrap,
      u8 — exit 0 through all three roads: boot's interpreter,
      wasmtime over the built module, self's build+run),
      tests/diag/for_range_mixed_test.rho RE-AUTHORED (its old
      shape `0..n as u64` is the additive window working as
      designed — that program now compiles; the row re-pins the
      SURVIVING law: two computed bounds of different widths),
      tests/diag/for_range_lit_too_big_test.rho (the fit rule's
      text, both compilers byte-agreed), battery_selfrun's CUT 11a
      row (self build+run "6\n2\n" + both refusal texts through
      build_full). dump-types parity hand-verified on the new
      fixture BEFORE the gate (the annotated temps render
      byte-identically — `__for841_lo: usize` on both sides);
      gate green: selftest 2095/2095, suites 306/306 at the gate's
      run (307/307 re-verified after the companion row below
      landed), self batteries 265/265, 195 validated binaries,
      typarity 133/133 — the full 17-leg run, zero drift anywhere.

      [WHY LITERALS CANNOT DISAMBIGUATE OVERLOADS — measured
      2026-10-10, and the reason no i32 overload exists above.
      With `fn g(x: usize)` + `fn g(x: i32)`: `g(0)` is
      `ambiguous call to 'g' — 2 overloads match`, while
      `g(0 as usize)`, `g(0 as i32)`, `g(v)` with v: usize, and
      `g(v)` with `let v = 0` all resolve. §5 applies literal
      adaptation PER CANDIDATE ("against each candidate … two
      distinct signatures both exact-match after literal adaptation
      ⇒ ambiguous"), so adaptation can only CREATE ambiguity, never
      break it — the only disambiguator is a NON-LITERAL argument's
      exact type. That is a deliberate safety property (no silent
      candidate picking), and it is why overload sets and literal
      calls cannot coexist: every literal call to an overloaded fn
      is ambiguous by construction.]

      [RANGE DEFAULT, two cuts — 11a as registered does NOT cover
      the both-literals case, and that gap was found by asking what
      `1..10` means (measured: `for i in 1..10 { s += i }` with
      s: i32 COMPILES today; `for i in 1..2 { … xs[i] … }` REFUSES
      with "index needs usize, got 'i32'"). **11a (A2, 0.2.x)**
      covers ONE bare literal against a typed bound (`0..n`, n:
      usize ⇒ 0 becomes usize). It cannot cover `1..10`: both
      bounds are bare, there is no typed bound to adapt to, and both
      fall to §2.2's `i32` default. **11a-r2 (BREAKING, 0.3.0,
      needs its own landing note)**: when BOTH bounds are bare
      literals the range defaults to `usize`, not `i32` — breaking
      because every `for i in 1..10 { s += i }` with an i32
      accumulator stops compiling, which is the same A2-break the
      rest of 11b pays. Escape hatch, and the reason the suffix is
      worth its cut: `1..10i32` stays available. FINAL RANGE
      SURFACE under 11c + 11a + 11a-r2: `1..10usize` ✓ usize range
      (the zero-ceremony index loop, works on 11c alone); `1..10` ✓
      usize range once 11a-r2 lands, i32 range before; `1..10i32` ✓
      explicit i32; `1..10u8` ✓ u8 range — and `xs[i]` correctly
      REFUSES (u8 is not an index type; widths never mix).]

      CUT 11c — **A1, 0.2.x, the cheapest lever, ONE CHARACTER.**
      The root cause is one sentence of §2.2: "with no consumer an
      integer defaults to **`i32`** (and must fit `i32`)". So
      `let mut i = 0` types the cursor `i32` and EVERY index use
      pays `as usize` — 440 cast sites in libs from a few cursor
      declarations, i.e. the tax is entirely a DECLARATION-side
      default, never a use-site problem. Fix: an explicit width
      SUFFIX on integer literals (`0usize`, `0i64`, `0u64`). The
      grammar today is `int_lit := dec | hex | bin` — no suffix,
      and `1usize` is currently `malformed number literal`, so the
      token sequence is IMPOSSIBLE today: §0.1's A1 test passes on
      its own terms ("new syntax may only consist of token sequences
      that are impossible today"), no identifier is reserved
      (`usize` is already a builtin type name), and nothing that
      compiles today changes meaning. `let mut i = 0usize;` then
      deletes every `i as usize` on that cursor.
      **WHY NOT A TRAIT, recorded so it is not re-litigated**: traits
      dispatch on the RECEIVER, never on an argument's width.
      `trait Indexable[T] { fn at(self, i: i32) -> T }` is today's
      `Vec.get` renamed — it removes no cast, it only moves the
      same i32 parameter behind a nicer name. The one trait-shaped
      mechanism that WOULD work — making the index operation
      GENERIC over the index width (`fn index[I]` bounded to the
      integer widths) — fails three ways: rho has no integer-width
      trait (the widths are builtin types, not impls), every index
      site would monomorphize an instance per width, and it KEEPS the
      i32 index alive — which is exactly what slice 10 removed on
      purpose, reviving the `if at < 0` runtime checks and the
      sign-induction family its landing note retired. No trait. The
      cast is a symptom of the DECLARATION; fix it there.

      CUT 11c LANDED 2026-10-10 session 29: the width suffix, both
      compilers, syntax §2.2's nine laws whole. THE LEXER: the run
      after the digits must be empty or one of the nine names —
      anything else refuses BY NAME (law 8:
      `unknown integer suffix 'i33'` — the float tail keeps the
      malformed text; the run scan rides BOTH int paths and runs
      BEFORE the overflow check on both sides, the adjacency order
      the `999…z` row pins). The suffix rides t->ident (boot) /
      t.text (self) — INT tokens have no other use for the field;
      the AST node carries it (boot LitNode.isuff / self Node.name
      on Int kinds) and the parse plumbs it through. THE CHECKER:
      the suffix IS the type (law 1 — no default, NO want-adaptation;
      `f(0usize)` at an i32 site is a width refusal; law 4's
      unique-overload property falls out — a typed expr exact-matches
      one candidate), fit rides the suffix as its own consumer (law
      2, the annotated-let text verbatim), and law 3: an unsigned
      suffix has no negative value to name — `-1usize` refuses
      (`a negated literal cannot be 'usize'`), and the ADAPTIVE arm
      refuses the negated BARE literal adopting an unsigned type at
      the RANGE position — 11a's own `-1..n` window, hours old and
      corpus-empty, closes here (the negwrap row in
      for_range_adapt_test FLIPPED to the refusal row
      for_range_neg_unsigned_test; make's count arm rides 0.3.0 with
      11b per the production-plan note — `let x: usize = -1` keeps
      §3's wrap until then). THE FOLD: a suffixed literal carries
      its BIRTH WIDTH (boot: CVal.vt from the literal + the arith
      eff law already in place; the missing piece was the CONST
      INFERENCE — ck_const_ty mapped every CV_INT to i32, so
      `const K = 1usize + 2usize` typed K i32; now the folded
      value's birth type infers, boot via ck_const_val_ty_public
      and self via suffix_ty_of — the left-chain walk mirroring
      fold_eff_ty's operand-first law, threaded into eval_ibin's
      want so `4294967295u32 + 1u32` folds 0 on both sides). THE
      RENDERERS: dump-tokens/dump-ast print `int 3 usize`; fmt
      round-trips the suffix at every int site (the expr printer,
      the array-type length, the tuple index); hex/bin still
      normalize to decimal (the pre-existing bytes-not-spellings
      law — the fixture writes 255u64 and the lexer battery holds
      the 0xFFu64 shapes). PINS: battery_front's 11c row (values,
      suffix spellings, spans covering digits+suffix, the three
      refusal texts) + the four existing refusal pins re-texted
      (0b12 → '2', 5x → 'x', 999…z → 'z', 1e → 'e' — law 8's
      mechanics, boot's lextest twins re-pinned); battery_selfrun's
      11c row (the zero-cast cursor + const inference + u32 wrap
      through self build+run "6\n42\n0\n", the range-mixed and
      negated-suffix and fit refusals); tests/lang/
      int_suffix_test.rho (the headline cursor idiom, K, hex/bin
      decimal forms, the u32 fold wrap, -3i64, the suffixed range
      lo, xs[2usize] — three roads); three diag rows (the law-8
      text, the law-3 suffixed text, the law-3 range arm — all
      byte-agreed). The selftest's embedded suites row grew its
      output buffer past 16k (the suites count crossed 300; the
      truncation read as 6 failures — harness, not law). Gate
      green: selftest 2095/2095, suites 313/313, batteries 267/267
      — the full 17 legs, zero drift.

      [OVERLOADING, decided 2026-10-10 — NO i32 overloads on any
      count-shaped signature, for a MECHANICAL reason, not taste.
      rho has function overloading (§5 exact-match-unique), so the
      question is real; measured: `fn g(x: usize)` + `fn g(x: i32)`
      then `g(0)` is `ambiguous call to 'g' — 2 overloads match`,
      because a bare literal EXACT-matches every integer width and
      §5 says two exact matches after literal adaptation are
      ambiguous. Adding an i32 overload therefore makes EVERY
      literal call ambiguous — `v.get(0)`, `v.set(0, x)`,
      `make([]i32, 4)` — while the single-signature form resolves
      today by the consumer rule (verified). Two more reasons line
      up: it re-opens the negative hole (`v.get(-1)` compiles again,
      caught at runtime by `if i < 0` — the exact thing 11b
      deletes), and a count's whole meaning is that a negative is
      UNREPRESENTABLE; an overload hands that back to a runtime
      check. FINAL SURFACE, all six faces:
      (1) integer literal — `int_lit := dec suffix? | hex suffix? |
      bin suffix?`, `suffix := i8|i16|i32|i64|u8|u16|u32|u64|usize`
      (A1, 0.2.x — 11c); (2) range bounds — a bare literal bound
      adapts to the other bound's type, so `0..n` types 0 as n's
      (A2, 0.2.x — 11a); (3) index + slice-bound SITES — `usize`
      exactly, no overload (slice 10, landed); (4) `make`'s count — want
      `usize` as PRIMARY with the `i32` compat LANE kept (§20), a
      negative count a §7 runtime panic in either lane, message
      `the make count needs usize, got '<t>'` for a type that is
      neither (corrected 2026-10-10: an earlier version of this line
      said the i32 acceptance was STRUCK — the lane decision came
      after it, and a want-set costs no §5 change);
      (5) std's eight count surfaces — `usize`; (6) NOT counts —
      `fs.seek/tell(fd: i32, pos: i64)`, `process.exit(code: i32)`,
      `utf8.cp_to_str(cp: i32)`, `wasi.fd_*(fd: i32)`, errno,
      read/write ssize_t counts — untouched.]

      CUT 11b — **A2-BREAKING BUT IT LANDS IN 0.2.x, under the DEFECT
      CARVE-OUT** (plan §0.2, amended 2026-10-10; spec.md §10
      promise 2a). Scheduled as 0.3.0 first, then moved: it IS a
      defect fix, and the carve-out's test — "was this value ever
      legal?" — answers no. The never-legal value is a negative
      count. The argument is NOT ergonomics; it is that the type
      law should SUBSUME a runtime check. `Vec.get(self, i: i32)`
      compiles for `v.get(-1)` — the negative case is caught by a
      RUNTIME `if i < 0` in the body (lib.rho:122-126), because a
      length typed SIGNED admits a value no length can have. This
      is the SAME class slice 10 closed two days ago: its landing
      note records the negative-init guard family "became refusal
      rows (**the type law subsumes it**)". A signed length is the
      identical argument — prohibitions live in types and refuse-by-
      name in this project, and `n: usize` turns a runtime check
      into an UNREPRESENTABLE value. (Secondary: `self.buf[self.n
      as usize]` becomes `self.buf[self.n]` — 34 of collections'
      casts go, and `next_cap(self.n)` stops straddling a width.)
      `Vec.n: i32` types a length signed, and the sign propagates
      through EVERY count-shaped surface in std — not just Vec.
      FULL INVENTORY, measured 2026-10-10 (`^pub fn .*\(.*: i32`
      over std/*/lib.rho, 15 hits, classified):
      **COUNTS (→ usize, all ELEVEN)** —
      std.collections, eight: `Vec.n` (the field), `Vec.len -> i32`,
      `Vec.get(i: i32)`, `Vec.set(i: i32, v)`,
      `Vec.insert(at: i32, v) -> bool`, `Vec.remove_at(at: i32)`,
      `Map.len -> i32`, `Map.reserve(want: i32)`; plus three outside
      it: `rand.fill(r, n: i32) -> []u64` (a pure count of values to
      produce); `utf8.step(s: string, at: i32)` (a byte OFFSET into a
      string — §20's index law in spirit, just not at an index site);
      `wasm.Rd.take(n: i32)` (how many bytes to read).
      **THE LANGUAGE-LEVEL SITE, `make`, IS THE TWELFTH AND THE
      LOUDEST**
      (measured 2026-10-10, both compilers agree): `make([]T, n)`
      takes an **i32 want that additionally accepts `usize`** —
      `i32` compiles, `usize` compiles, `i64`/`u32` refuse — and the
      refusal text names the WRONG type: `the make count needs i32,
      got 'i64'`. Four of each string on each side (index needs usize
      ×4, slice bound needs usize ×4, the make count needs i32 ×4) —
      so after slice 10 tightened the two SITES to `usize`, `make`
      is the one count position still TYPED i32, and its diagnostic
      actively teaches the type the law rejects. Under the positional
      law above there is nothing to narrow: the want becomes `usize`
      exactly, and the 2026-10-05 i32 acceptance is struck from §20.
      The TEXT rides the TYPE — a message saying `needs usize` while
      the i32 acceptance still lived would be wrong the other way, so
      neither half lands without the other. **AND IT MAKES 11a
      MANDATORY, NOT OPTIONAL**: range bounds are counts, so both are
      `usize`, so `0..n` REQUIRES the bare-literal adaptation 11a
      registers — the two cuts are one change seen from two ends.
      **A COMPAT LANE IS AVAILABLE HERE, AND IT IS THE ONLY ONE IN
      THE SET** (measured 2026-10-10): `make`'s count is already a
      dual-accept WANT-SET, not an overload set — `i32` and `usize`
      both compile today — so flipping the PRIMARY to `usize` and
      keeping `i32` accepted costs no §5 change and introduces no
      literal ambiguity (a want-set adapts a bare literal to its
      primary; only overload SETS make `0` ambiguous). It needs one
      addition, though, and that addition is a REFUSAL: measured, a
      negative count is silent today — `make([]i32, -1)` compiles,
      runs instantly and yields a slice whose `len()` is **0**. An
      i32 lane that keeps that behavior hands a caller who passes a
      computed negative an empty buffer and no diagnostic, so the
      lane must refuse negatives by name. Adding a refusal IS breaking
      under §0.2 as written — and lands in 0.2.x anyway, under the
      defect carve-out, because a slice of length 0 returned for a
      count of -1 is not a program anyone was RIGHT about. The
      SURFACE compat the lane buys is still free.
      **DECIDED 2026-10-10, in the same thread: the count's minimum is
      0, and a NEGATIVE count is §7's runtime panic.** The first
      draft of this row said `>= 1`, on the theory that the `[]`
      literal "owns" the empty slice; that reading is REFUTED by the
      tree — `make([]i32, 0)` compiles and runs today, and
      `Rd.take(0)`'s own guard admits 0 and hands back an empty slice.
      A zero-length slice is a real value here, so `make([]T, 0)` is
      a second CONSTRUCTION of it, not a different request. Negative
      stays a runtime panic and is deliberately NOT a compile error,
      because the language settled the sibling case that way already:
      `1/0` panics at exit 101 rather than refusing to compile, so one
      runtime check covers the `usize` lane, the `i32` lane, and the
      comptime-known case alike. The hole this closes is measured:
      `make([]i32, -1)` used to compile, return instantly and hand back
      a slice whose `len()` was 0 — silent, no diagnostic, no panic.
      **NOT COUNTS (stay as they are, for the reasons recorded)** —
      `fs.seek(fd, pos: i64) -> i64` / `fs.tell(fd) -> i64` (fd is a
      handle, pos an OFFSET), `process.exit(code: i32)`,
      `utf8.cp_to_str(cp: i32)` (a code POINT, not a count),
      `wasi.fd_stat/fd_size/poll_read(fd: i32, …)` (fd handles).
      THREE of the eight are TOTAL functions whose negative branch
      becomes DEAD CODE under `usize` — `get`/`insert`/`remove_at`
      each open with `if at < 0 || at >= self.n`, and the `< 0`
      half is unrepresentable once the parameter is usize. That is
      the literal form of "the type law subsumes it": the branch is
      deleted from the source, and `Option.None` / `false` then
      means exactly ONE thing (index >= len). Name that in the
      landing note — it is the cleanest evidence the cut is right.
      PRE-EXISTING ASYMMETRY, surfaced not fixed: `Vec.set(i, v)`
      is PARTIAL (no check — `self.buf[i as usize] = v` traps
      through the slice bounds check) while `get`/`insert`/
      `remove_at` are TOTAL. The type change does not decide that;
      a landing note must say whether `set` stays partial.
      LAW, proposed with the cut (the point is to stop the NEXT
      `n: i32` from appearing, not only to fix this one): type-
      system §20 grows "**a count OF things is `usize`**" beside
      the existing index-currency law, carrying the inventory table
      above — index site, slice bound, `make` count, `len`, and
      every length/capacity/byte-count a library hands back. §20 is
      already three-quarters implemented (index sites, bounds,
      `make`, `len`); std is the holdout, and the two rows that
      keep i32 are exactly the two rows §20 must name as NOT
      counts. SURFACE SIZING, measured: rho has NO field visibility
      — the grammar is `field := ident ':' type` (syntax.md §struct)
      and module-system.md's two tiers cover ITEMS (fn/struct/enum/
      trait/const/impl) plus always-private statics, not fields — so
      every struct field is PUBLIC and frozen. `Vec.n` is readable
      from any importer, and every USER struct following the `n:
      i32` idiom is in the same window. Hence §0.2's bar and the
      0.3.0 slot. PERMANENTLY EXCLUDED (POSIX contracts, never
      usize): fd, errno, exit code, read/write ssize_t counts — a
      negative write count is an error and `usize` cannot hold it.

      [companion to 11b, decidable now (docs-only either way): §3
      gives `as` between integers wrap/truncate, and §20's third
      bullet traps the huge lane value — so the NEGATIVE-i32
      through-`as usize` shape slice 10 pinned is covered. The
      uncovered sibling is the IN-BOUNDS wrap: `let n: i64 =
      4294967297; xs[n as usize]` reads `xs[1]` and returns 20
      (verified, this tree). It is documented by §3, not UB — but
      it is the one shape where a cast, no trap, and a wrong
      element coincide. Either widen slice 10's
      `index_cast_wrap_trap` to it, or record it as a named sharp
      edge. DECIDED 2026-10-10 (session 29, with cut 11a): widened
      — pinned as its own row, tests/lang/
      index_cast_wrap_inbounds_test.rho (exit 20 through boot,
      self, and wasmtime; fmt-stable): a pinned §3 behavior beats
      a named edge — the row holds the law the day someone makes
      casts trapping.]

      CUT 11b-1 LANDED 2026-10-10 session 30: the make lane
      completes — the negative-count panic + the text flip, both
      compilers, byte-agreed. THE PANIC (§7's catalog row, which
      the docs commit had already pinned): the i32 lane emits the
      sign check at the make site — `cnt < 0` branches to the
      "make count negative" trap (boot: emit_make, the
      emit_panic idiom; self: low_make, the oob_trap/BrIf idiom);
      the usize lane cannot name a negative and carries no check,
      and a comptime-known negative still PANICS at runtime (the
      1/0 law — never a compile refusal). THE LANE RULE the
      landing had to add, found by probing the tree: a NEGATED
      bare literal at the count KEEPS i32 — the usize adoption
      would §3-wrap it into a giant count (measured pre-landing:
      `make([]i32, -1)` ran silently with `len()` reading
      4294967295, worse than the len-0 the registration had
      recorded), and §7's sentence demands the panic, so the
      check-side want threads i32 for exactly that shape (both
      compilers, the range_bound_is_literal twin inline at the
      make handler); a negative too large for i32 then has no
      lane and refuses by §2.2's fit rule ("integer literal
      -3000000000 does not fit 'i32'", the annotated-let text).
      THE TEXT: the count refusal names the PRIMARY — "the make
      count needs usize, got '<t>'" (boot check_expr + self check,
      byte-agreed; the i32 acceptance itself is untouched — the
      lane is §20's and stays). CANARIES BYTE-STABLE (both): the
      emission change rides only i32-typed counts, and both
      seeds' counts are bare literals (usize). PINS: tests/lang/
      make_negative_test.rho (the comptime lane: exit 101 + the
      stderr pin, with zero/literal/usize legal rows before it),
      make_negative_var_test.rho (the computed i32 lane, the
      len-4294967295 hole it closes), tests/diag/
      make_count_type_test.rho + make_neg_unfit_test.rho (the new
      text and the fit refusal), checktest's two re-texted rows,
      battery_selfrun's 11b row (self_run both lanes → exit 101 +
      stderr, build_full both refusals).

      CUT 11b LANDED 2026-10-10 session 32: the eleven count
      surfaces are `usize`, both the std signatures and the whole
      corpus, and the dead `< 0` branches are DELETED — the type
      law subsumes them, the registration's own cleanest evidence:
      `Vec.get/insert/remove_at` lose their `if at < 0 ||` half
      (`Option.None`/`false` now means exactly ONE thing, index ≥
      length), `utf8.step` its `at < 0`, `Rd.take` its `n < 0`,
      `Map.reserve` its `want <= 0` → `want == 0`, and Vec's
      `pop/first/last` their `self.n <= 0` → `self.n == 0`. THE
      SURFACES (the registration's eleven, all landed):
      collections' `Vec.n`/`len`/`get`/`set`/`insert`/`remove_at`
      + `Map.count`/`len`/`reserve(want: usize)`, `rand.fill(n)`,
      `utf8.step(s, at: usize)`, `wasm.Rd.take(n: usize)`. TWO
      ROWS THE INVENTORY'S REGEX MISSED (`^pub fn .*\(.*: i32`
      catches parameters, not returns) and §20's own sentence
      caught at spec-writing time: `utf8.cp_count -> usize` and
      `utf8.Step.width: usize` (`Step.cp` stays i32 — a code point
      is a VALUE, not a count); both landed with the eleven. THE
      CORPUS MOVE, cursor-native the way the in-flight worktree
      had already taken libs: json's `Parser.at` and `esc_into`'s
      cursor go usize (`self.src[self.at]` — the `as usize` casts
      delete), Map's probe indices go usize with `cap` itself as
      the unset-hole sentinel (probe indices stay below cap — no
      negative sentinel exists to keep), `Rd.pos` and the decode
      path's section/body sizes (`size`/`esize`/`csize`) go usize
      with `take`'s check rewritten to the underflow-free form
      `n > len(self.b) - self.pos` (pos ≤ len is Rd's invariant,
      both operands real lengths, no wrap window; a malformed
      uleb's huge count — the old negative-i32 path — refuses with
      the SAME "slice out of range", and `uleb as usize` truncates
      bit-identically to the old `as i32` reinterpreted). SET
      STAYS PARTIAL, named per the registration's demand: `set`
      keeps no check (the slice bounds check traps) — the type
      change does not decide the asymmetry. FIXTURES: tests/std/
      usize_counts_test.rho (all surfaces, len() in usize
      arithmetic with ZERO casts, take's over-read still the
      defined Err), tests/diag/count_vec_i32_test.rho +
      count_utf8_step_i32_test.rho (the negative i32 argument is
      now a compile refusal — "no overload … matches", the dead
      branch's type-law proof); TEN test files adapted cursor-
      native (q_pair_payload's take2 keeps its i32 param and
      widens the guard; walker_word_zero casts at the i32 return;
      the `has`/find cursors go usize; props' descending i32
      counter KEEPS its width — `i >= 0` guards it — and casts at
      the one len compare; props2's count delta rides an
      annotated usize temp). §20 GREW THE SENTENCE: "a count OF
      things is usize", the inventory table beside it, and the
      NOT-counts rows named (fd handles, offsets, exit codes,
      errno, ssize_t, code points).
      THE DEFECT HARVEST — THIRTEEN malformations of TWO classes
      the in-flight tree carried, all in the SELF compiler's
      libs, all caught by leg 2b's batteries or the probes they
      forced (the worktree adapted the call sites but never
      re-ran them). CLASS A (nine sites), the descending WRAP:
      a len()-derived walk written `let mut i = x.len() - 1;
      while i >= 0 { …x.get(i)…; i = i - 1; }` silently becomes
      an unbounded walk the moment `len()` flips to usize —
      `i >= 0` is ALWAYS true, i underflows to 2³²-1, and the
      access panics (probed: 0usize - 1 renders 4294967295; the
      wrap is defined, the panic is the trap). The eight: lex's
      big_as_u64 + big_cmp (EVERY float literal panicked at
      scan — f64_of_decimal never returned), lower_state's
      lookup_bind + rebind (a miss walked past zero), fmt's two
      bignum renders + the chunk join (self-fmt's integer
      printer), run.rho do_call's IMPORT-LANES fill — the
      loudest: EVERY self_run row died "index out of bounds"
      (the lanes slice, not a Vec .get), while the self-built
      module ran CLEAN under wasmtime — the codegen was right,
      the runner was the defect — and check/clone's capture_scan
      SECOND loop (the carried index, not a len()-1 init: the
      first loop was already lawful, the tail loop still read
      `while i >= 0` — the sweep lesson: carried indexes need
      the eye, not just len()-1 inits). CLASS B (four sites), the
      DOUBLE DECREMENT: the migration inserted the lawful head
      decrement but left the original tail one, so the walk
      SKIPS every other slot — check/clone's capture_scan (a
      mut value binding on an odd slot slipped the capture
      refusal), ir/lower's scope-release walk (an unreleased
      managed bind on odd slots — a silent RC leak), loop_target
      (a labeled break's target one slot off from the top fell
      invisible), and lower's cs_pop_scope — the capture scan's
      own decl-blanking walk (a popped scope kept every OTHER
      name live, the scan misread shadows, the capture table
      mislaid its slots: EVERY self-compiled closure with a
      nested scope trapped OOB under wasmtime itself — the
      codegen proof, not the runner). ALL re-authored to the one
      lawful form `let mut i: usize = x.len(); while i > 0 {
      i = i - 1; …x.get(i)… }` — the decrement LEADS, and a
      loop body carries exactly one. THE LAW, for every future
      migration: a usize walk may never compare `>= 0` — that
      shape is a bug report about its own width — and a sweep
      for both classes (len()-1-init + `>= 0`; two decrements
      of one variable inside one loop body) now rides the
      landing's review, mechanical and cheap. (The descen-
      ding i32 counters KEEP their width — the sign is their
      sentinel, `i >= 0` on a SIGNED i is the legal form.) ALSO SWEPT: the batteries' own cursors
      (battery_native/front/stmt/wasm/ir/selfrun, kernel_battery
      — the worktree never finished them; ten sites cursor-
      native), backends/wasm/run.rho's interpreter indexes
      (GlobalSet, do_call's target/idx seats, the entry-frame
      locals, the return path's keep row, str_from_bytes's i32
      count anchor), Diags.len -> usize (§20's sentence reaches
      the compiler's own facade), and fmt's canonical form re-
      applied where the hand edits had drifted (battery_front,
      run.rho — the fmt law is the tree's, not the editor's).]
      THE PARITY LEGS' OWN HALF of the tail: the four tools that
      GENERATE rho drivers (tok/ast/typarity, fuzzleg) carried
      the old `let mut i = 0` idiom — the drivers refused to
      compile against the new std — and the self legs' whole-
      fixture sweeps now ride the H2.1 fuel law (RHO_FUEL=2^36,
      diffself/ring's own precedent): the count migration grew
      the interpreted sweep past boot's default 2^32 budget,
      first tripped by tokparity's 176-fixture dump.
      Gate: selftest 2139/2139, suites 325/325, self batteries
      271/271, 200 validated binaries, tokparity 176/176
      + astparity 181/181 + typarity 137/137 byte-identical,
      fuzzleg 407/407, the 22-leg gate GREEN.]
- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign — the object
      format does not exist yet; ELF64 covers linux only), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg
      (registered as **N1.0 slice 9**, whose 9c carries this row's
      wording; the cross-module Call it needs is not registered yet).
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step. `std.regex`/`std.net`/`std.term` wait
      for this wave and are then the 0.4.0 register's last row.
