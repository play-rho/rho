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

- [x] **N1.0** Backend internals land per the H1.1 interface: shared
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

      NEXT (the live view): THE ROW ARC IS CLOSED — R1 (rows as
      values), R3 (io syscalls + the cross-module `use std.io`
      call), R4/R5 (the walker width + the row seats' slot
      counting — `io.read_file` runs whole on both ISAs), R6
      (the aggregate fmt walk, with the tuple-materialization
      parking fixes folded in; the one named refusal left inside
      aggregates is Show elements) — and the W.TV
      velocity ledger rows (TV1/TV2/TV4 DONE). N1.0's registered
      surface is landed; the close-out review and the N1.x row
      below are next (Mach-O + ad-hoc codesign for arm64-mac,
      the static-ELF linux pair, own assemblers, the ring as a
      time-capped CI step). F4 CLOSED THE F32 SEAT (below).
      [CUT F4 LANDED 2026-10-13 session 44: THE F32 SEAT, both
      ISAs — lane 2 rides the SAME xmm/V file as f64, every
      float site dispatching the width: movss/addss/subss/
      mulss/divss/ucomiss/cvtss2sd/cvtsd2ss/movd on amd64 (the
      F3-0F-op family shares f64's opcode bytes, the F2 prefix
      swapped for F3); the FADD/FSUB/FMUL/FDIV-S bases, FCMP-S,
      FCVT D,S/S,D (0x1E22C000/0x1E624000 — the assembler-
      corrected pair), FMOV-S/W<->S, LDR/STR-S on arm64 — every
      base battery-pinned against the system assembler BEFORE
      use. THE SURFACE: Bin/Cmp (all six kinds incl. the eq/ne
      arithmetic law's 32-bit tail), Cast f32<->f64 (gates +
      emits, the folded-literal sources bridged at the DST
      width), Const (F64v consts truncate through f32_bits),
      Load/Store (the S-width memory), fn args/results/the stack
      window (f32 slots are FOUR bytes — movss store/load, never
      an 8-byte movsd read of the neighbor's garbage), the pm
      (PmPair grew a lane field), the fmt holes UNREFUSED in
      both lanes (the promote: cvtss2sd then F3's composites
      whole — the double-rounding note: the promote IS the wasm
      reference law). THE DRIVER LAW: the const-arg fixup types a
      float const by the CALLEE's param lane (the CalleeSig
      table) — the old hardcoded lane 3 built f64 bits for f32
      args. FIVE first-exec catches: (1) mn_movd_gpr_xmm's
      modrm fields REVERSED (0F 7E seats the xmm in reg, the gpr
      in rm — the eq-lit probe printed nothing; the F4a pins had
      not run yet, the const-type break — the pin-first law's
      own lesson); (2) THE LITERAL WIDTH CLASS, three seats: a
      Bin operand, a compare operand, and a Cast source all
      built F64 bits through the generic sel_opnd bridge — an
      f32 consumer read the low half as garbage (a+1.1 chained
      to 5.4e23); every literal site now bridges at its own
      width; (3) THE XOR-UOCOMISS LAW: a non-fused ordered
      compare's `xor reg,reg` zero ran BETWEEN the ucomiss and
      the setcc — xor sets ZF itself, seta read ZF=1 and the
      verdict was ALWAYS false (the &&-chain's second compare
      materializes — its dst also feeds the join; the f64 lane's
      OWN latent defect, its fixtures always fused; the zero now
      runs BEFORE the ucomiss); (4) the arm64 Ret's float branch
      hardcoded the D move (an f32 return read "not a GPR");
      (5) the callee-sig table's name carried a doubled fn_
      prefix (the lookup never hit, the fallback lane 3 built
      f64 bits). native36 REBORN as the f32 suite (11 rows: fmt
      bare/{.N}/width/align + the format verb, arith, the
      six-compare &&-chain, fn seats, the 9-float window, cvt
      both ways), byte-identical on all three roads; int<->
      float casts keep the integer slice's named refusal.]
      [the native ROW SURFACE REGISTERED 2026-10-13 session 43
      (docs-only): the aggregate fmt holes are NOT a fmt-surface
      cut — their blocker is the ROW itself. The isel seats only
      the 2-lane Buf2 pair (slot_set gate: both vregs Buf2-typed,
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
      [CUT R1 REGISTERED 2026-10-13 session 45 (docs-only — the
      row arc's isel cut, (a) above): THE ROW LAW, both ISAs.
      The empirical probe (session 45): the cross-module std.io
      call is NOT blocked at the "outside the module" gate — the
      callee lowers and reaches fine (`io.write_file` refuses
      inside std.io's body at slot_get kind 0); the row IS the
      only blocker, and THE SHARED LOWER ALREADY SPEAKS ROWS —
      the whole enum discipline is SlotGet/SlotSet pairs over
      N-adjacent-EnumAs(n)-typed vregs (the tag rides slot 0;
      copy_row/zero_row_span emit slot moves; TagOf/EnumCtor are
      boot-era ops the shared lower never emits). SO R1 = the
      Buf2 pair's ~40 isel special cases generalized by ONE row
      width helper (lane_count of the reg's type: EnumAs(n)→n,
      Buf2/Fn2→2, scalar→1): the pre-flight slot gates (idx <
      width, tails adjacent same-typed), the liveness tails (a
      slot_set/call-arg/edge-arg/ret row rides ALL its lanes),
      the seat walks BOTH sides (landing + call site: each lane
      seats by its OWN class, GPR for 0/1, xmm/V for 2/3 — the
      invariant: the two walks agree per class), the ret seats
      (rax,rdx,rcx,r8,r9 / x0..x7, the float lanes in xmm0../
      v0.., the n-seat permutation resolved park-through-scratch
      — the buf2 swap law generalized), the pm edges (lanes =
      row width in BOTH expansion walks), and THE LANE PARK
      CONV at slot moves (the wasm law's native mirror —
      slot_get's dst mirrors the slot lane by lower construction
      so it stays a plain move; slot_set's value lane → the
      slot's unified lane dispatches: same class the width convs
      movsxd/32-wrap (SXTW/W-move), cross class the bit bridges
      movd/movq (FMOV W/S, X/D) — the emit_lane_conv_w table
      ported). EnumCtor/TagOf KEEP the honest refusal (the
      default op gate — nothing emits them on the native road).
      THE PROOF: battery rows over hand-built N-lane IrFuncs
      (seat/emit/refusal pins) + the exec suite (a native row
      test: enum builds, tag reads, payload slot reads/writes,
      rows crossing fn edges and block edges, byte-identical on
      all three roads). ALSO folded in: the three pm-edge class
      stragglers F4 left (the shome float store amd64:5250 +
      arm64:5528 store 8 bytes for an f32 lane, and arm64:5529's
      both-spilled `== 3` walks the GPR scratch — byte-correct
      today by the 8-byte-slot law, wrong class; the row cut
      rewrites exactly these walks). R1 lands enums/tuples as
      VALUES; the fmt walk (c) and the lower's tuple-literal
      materialization (b) ride their own cuts; the io syscall
      family the std.io arc needs rides R3 (k.io_open/read/
      write/close in both rt tables + the driver pushes).]
      [CUT R1 LANDED 2026-10-13 session 45: THE ROW LAW, both
      ISAs — enum rows are VALUES on the native road. The width
      helper row_w/is_row/row_tails_ok/slot_row_ok replaced the
      pair gates; the liveness def/use tails, the pdst park
      walks, the pm edges (both walks), and the seat walks
      (pre-flight count, landing, call site) ride the width with
      per-class GROUPS (a row's GPR lanes and float lanes seat
      separately, each group contiguous-or-whole-to-window,
      never split within the class; arm64's landing gi=8 law
      kept, mirrored at the call site). THE RET AND CALL-RESULT
      SEATS: rax,rdx,rcx,r8,r9 + xmm0.. / x0..x7 + v0.. through
      THE SLOTS LAW — park every homed lane (or seat) to its
      slot first, then load each seat/home from its slot (each
      written once, zero permutation hazard); every lane gets a
      slot on demand; the Buf2 pair keeps its byte-exact
      hand-rolled paths (pair_tail_ok law untouched); past the
      seats refuses by name (5+8 amd64, 8+8 arm64). THE LANE
      PARK CONV rides BOTH slot ops (slot_set value→slot AND
      slot_get slot→dst — the match's payload bind reads the
      PAYLOAD's type out of a differently-unified slot: Bag.W's
      f64 out of an i64-ranked slot, for lane_rank puts i64(1)
      ABOVE f64(3)): conv_mov_amd64/conv_mov_arm64 port the wasm
      emit_lane_conv table — same-class movsxd (48 63 /r — THE
      FIELD LAW: dst in REG, src in RM, REVERSED from 89 /r; the
      assembler pin caught the first draft's swap, the movd
      lesson again) and the 32-bit wrap; cross-class the movd/
      movq / FMOV bridges; the two-step parks ride r10/x17; v128
      refuses by name. THE SLOT_SET ROW COPY gates on the dst
      BEING a same-width row — the buf2 make path's dst is the
      pair, but an enum ctor's slot_set carries a DISCARDED
      scalar dst (the lower returns the BASE row; the first
      draft copied dst+q regardless and clobbered the adjacent
      vregs — the f64 const next door, "not an xmm: r10"). ALSO
      FOLDED: the three F4 pm-edge class stragglers (the float
      shome stores + arm64's both-spilled `== 3` GPR-scratch
      walk now dispatch the width), and ONE MORE F4 STRAGGLER
      FOUND AT THE PRE-FLIGHT: arm64's window-count walk still
      said `lane == 3` — an f32 arg counted GPR while the real
      walk seated it float (masked only under the cap; the row
      count walk fixed it). TagOf/EnumCtor refuse by name (the
      boot lane's ops). native41 = THE ROW SUITE: rows as params
      and rets (tag_of/rebuild/make_note), tag reads + payload
      binds through match, the mixed-lane Bag (i64/f64 unified
      slot — the conv both ways at exec), the loop-carried Pick
      (rows across block edges), the string payload Note.Bad
      (the Buf2 pair parking into row slots — the std.io
      Result[bool,string] shape) — byte-identical on all four
      roads (interpreter = wasm = native-amd64 = native-arm64),
      exit 0, riding native_diff's differential list; the
      suite's printfs keep pure args (side-effecting calls
      hoist — the roads differ in ARG-EVALUATION order, the
      suite's own first draft caught it). The battery's row
      block: the movsxd/SXTW pins (assembler-cross-checked at
      birth), 3-lane and mixed-class row BUILDS on both isels,
      the row edge, and the refusal names (idx beyond width,
      tails missing, seats exceeded). NEXT: R3 — the io syscall
      family (k.io_open/read/write/close in both rt tables + the
      driver pushes), then the std.io cross-module exec proof.]
      [CUT R3 LANDED 2026-10-13 session 45: THE IO SYSCALL
      FAMILY, both ISAs + THE CROSS-MODULE CALL — `use std.io`
      runs natively. The rt tables grow k.io_open/io_read/
      io_write/io_close (read/write/close ride their args in
      place — rax=0/1/3, x8=63/64/57; io_open = openat(2) with
      the path copied onto a stack window and NUL-terminated —
      a rho string is (ptr,len), never terminated; flags
      O_WRONLY|O_CREAT|O_TRUNC : O_RDONLY, mode 0644, the
      4096-byte path cap refusing by fd -1) + k.slice_copy
      (str_from_bytes' counted copy — the wasm kernel's
      buf_alloc+buf_fill composition, tail-jmp'ing through
      nmemcpy). THE DRIVER grows wants_io/wants_scopy in the
      conditional-link walk. FOUR first-exec catches: (1) THE
      RBX LAW — rt fns may clobber ANY register at will (the
      isel parks its live homes before every call — buf_alloc's
      first move takes rbx); slice_copy parks EVERYTHING on its
      stack window, no callee-saved trust; (2) THE ALIGNMENT
      LAW — the window's push+sub must sit rsp at 0 mod 16 at
      each call (24 misaligned it — k.alloc walked off); (3)
      THE SP-STABILITY LAW (arm64) — moving sp by 4104 (8 mod
      16) across the svc delivered SIGBUS under qemu on EVERY
      io_open; the buffer now rides [x5+i] with x5 = sp-4104
      and sp NEVER moves (amd64 may move rsp — syscalls do not
      police it, and its window is 16-aligned anyway); (4) the
      ORR-alias mov cannot seat SP — `mov x1, sp` read XZR (the
      7a/7c ADD-immediate law, again). native42 = THE IO SUITE:
      write + truncating rewrite through std.io.write_file, the
      absent-file read through the Result row's Err arm —
      byte-identical on all four roads, RELATIVE paths (the
      wasm road's io_open seats on the cwd preopen, dirfd 3 —
      absolute paths are the host roads' law only), riding the
      smoke's leg 3 with asserted rows (the diff's wasmtime
      lane runs without --dir — the io suite cannot ride the
      differential list until it grows a preopen). THE KNOWN
      TAIL, REGISTERED AS R4 BELOW: read_file's happy path.]
      [CUT R4 REGISTERED 2026-10-13 session 45 (docs-only): THE
      WALKER-OVER-SLICE DEFECT — the first exec of a struct
      whose field is a LIVE managed slice crashes at the drop
      (SIGSEGV amd64 / SIGBUS arm64, AFTER the body prints —
      the construction, the field reads, and the empty-slice
      struct all run clean; plain structs and structs-carrying-
      structs exec'd since native14). THE REPRO (min8):
      `use std.collections.ByteBuf; fn main() -> i32 { let mut
      b = ByteBuf.with_capacity(8); printf("n={}\n", b.n);
      return 0; }` — ByteBuf { buf: []u8, n: usize } with a
      make()'d buf: the scope-end release walks the block,
      srelease's the slice field through the bss walker table,
      and dies somewhere in that path (the walker body's slice
      field load, or the srelease through the indirect call).
      read_file's accumulator is exactly this shape — its happy
      path rides this cut. THE DEBUG ENTRY: dump the synthesized
      walker's IR (native_synth_walkers), walk it against the
      isel by hand, then the qemu trace if the bytes lie.]
      [CUT R4 LANDED 2026-10-13 session 45: THE WIDTH LAW — the
      synthesized walker's field Load now mirrors the STORE
      width per field kind. The defect: the walker loaded EVERY
      managed field as i64 (8 bytes), but Str/Slice/Fn fields
      park their ptr/box halves as 4-byte i32 lanes (the ctor's
      Store(I32) at the pair's off) — the load swallowed the
      adjacent len half and srelease/k.release walked a wild
      pointer at the drop (min8's first exec; wasm survived by
      its 32-bit memory, and native14's structs-carrying-structs
      walked 8-byte Ref fields — the width classes differ and
      the old code only ever met the second). THE FIX, in
      native_synth_walkers: k.release targets (struct-ref
      fields, the full-width Ref store) load I64; the srelease
      targets (Str/Slice ptrs, the Fn capture box at boff+4)
      load I32. THE PROOF LADDER: min8 (ByteBuf.with_capacity,
      the original repro) rc=0 BOTH ISAs; min13 (push_bytes
      through the realloc path); min3 (io_read of a real file);
      min14 (the read-loop shape: slice-range pushes +
      to_string); min18 (the walker firing inside a CALLEE fn);
      m19 (a heap string returned from a walker'd struct) — all
      green both ISAs, and amd64's read_file WHOLE now runs
      (min5 amd64 rc=0, "read: seed content").
      [CUT R5 REGISTERED 2026-10-13 session 45 (docs-only): THE
      ARM64 ROW-STRING DROP — a HEAP string crossing a fn edge
      INSIDE an enum row crashes at main's epilogue drop, ARM64
      ONLY (amd64 clean): THE REPRO (m20): `use
      std.collections.ByteBuf; fn get() -> Result[string,string]
      { let mut b = ByteBuf.with_capacity(8); b.push_bytes(
      make([]u8,4,0)[0..4]); return Result.Ok(b.to_string()); }
      fn main() -> i32 { match get() { Result.Ok(s) => {
      printf("[{}]\n", s); }, Result.Err(e) => { return 1; }, }
      return 0; }` — the string PRINTS, then SIGSEGV at the
      scope-end release. NOT the ownership (a literal payload
      runs clean — native41's Note.Bad; and a DIRECT heap-string
      return runs clean — m19; and the interpreter+wasm+amd64
      roads all pass m20). The arm64-only suspects: the match's
      slot_get pair release path, the row's parked-lane srelease
      at the epilogue, or k.srelease's free tail under the
      row-shaped caller. read_file's full happy path on arm64
      waits on this cut (native42's read row can then grow the
      round-trip back). DEBUG ENTRY: disassemble the arm64
      epilogue's release sequence for m20 (the drops after the
      printf), compare against the amd64 twin byte-for-byte,
      then the qemu trace.]
      [CUT R5 LANDED 2026-10-13 session 46: THE SLOT-COUNTING
      LAW, both ISAs — read_file's arm64 happy path RUNS. THE
      DEFECT (narrower than registered — not the match's pair
      release nor k.srelease's free tail): R1's call-result and
      ret parks grant row-lane slots MID-WALK, past the pre-pass
      that sizes the frame, so those parks wrote OUTSIDE the
      sized slot area — on arm64 the slots run UP from sp into
      the LR slot at the frame top (`str x30,[sp,#fs]`): a
      3-lane write row clobbered saved x30 and main's epilogue
      `ldr x30` jumped to garbage (Bus error/Segfault AFTER a
      clean body); amd64 survived the same writes BELOW rsp
      through the red zone (signal-unsafe by accident). m20 no
      longer crashed (R4's width fix had covered it) — the
      deterministic repro is the MINIMAL main: ONE match over a
      bool/string row with an EMPTY Ok arm (the f1/p1 shape; a
      second match grows the frame past the boundary and the
      parks land in-bounds — the 2-match shape runs clean
      pre-fix, verified while landing). THE FIX: both isels'
      pre-passes pre-grant every lane the walk will park (each
      Call whose dst is a row; each Ret of a row, gated
      row_tails_ok) — the walk's own `slot < 0` guard no-ops and
      the frame carries the lanes BEFORE the prologue is sized.
      THE PROOFS: native43 = THE MINIMAL CRASHER PINNED (red
      pre-fix arm64 rc=135 — verified by stashing the fix; green
      post-fix; empty stdout, rc 0 — riding the smoke's leg 3
      AND native_diff's differential list); native42 GREW the
      read round-trip row (write "hi\n" → read_file → print —
      the ByteBuf accumulator through the realloc growth, the
      heap string crossing the fn edge inside the read row,
      main's epilogue drop after the parked row) — byte-
      identical on all FOUR roads (interpreter = wasm = native-
      amd64 = native-arm64), rc 0; the ad-hoc ladder (m20, e2 =
      read_file whole, e3, rf) green on BOTH ISAs. Pins:
      battery_native 96/96, rho test tests 331/331,
      native_smoke PASS (+native43, native42's round-trip row
      asserted).]
      [CUT R6 LANDED 2026-10-13 session 46: THE AGGREGATE FMT
      WALK (the row arc's cut (c)) — tuples and arrays render in
      BOTH native fmt lanes, byte-identical on all four roads.
      THE WALK: ntuple_show — tuple_show_parked's twin over the
      nb composites (the elements append into a SUB-BUILDER
      seeded k.buf_alloc(0,16); nb_append_lit the brackets and
      separators; nb_appbool/nb_appflt/nb_appi/nb_appu the
      elements — u64 and the unsigned widths print UNSIGNED, the
      wasm road's observed law; f32 promotes; the 1-tuple closes
      ',)'; arrays walk '[e0, e1, …]' at the element stride;
      Show elements keep the NAMED refusal). The hole tails:
      printf rides the STRING tail (pads / nprint_str or nwrite /
      pads — aggregates default LEFT), the format verb appends
      the (sub,len) pair through nb_pads/nb_append; k.srelease
      frees the sub after. THE PARKING FIXES IT NEEDED (the row
      arc's (b), folded in): (1) vmove's SPILLED-FLOAT branch —
      both isels assumed a GPR src when the dst was spilled; the
      mixed-lane tuple (4.5, 6) refused "not a GPR: v0" /
      "not a gpr: xmm0" — the store now dispatches by the dst
      vreg's lane (the D/S-width stores; this ALSO closed the
      mixed-CLASS enum variant Two(i64, f64), both ISAs);
      (2) THE DEGENERATE ROW — EnumAs(1) (the 1-tuple (T,) and
      the tag-only enum) is a legal row base at idx 0; the emit
      walks already ride it through the scalar paths.
      THE SBL-0 LESSON: the sub-builder's len must seed as a
      CONST-0 VREG — sbl:0 names VREG #0 (the tuple row's base,
      width 3!), and the call-site seat walk seated SIX args for
      a 4-arg k.append (the disassembly caught it in one look).
      THE PROOFS: native34 REBORN (the pre-registered aggregate
      suite — 13 stdout rows + the eprintf stderr row: mixed
      elements, tuple-arrays, nested aggregates, the 1-tuple
      close, width/align/center directives, the format verb's
      builder lane — byte-identical on all four roads, riding
      the smoke's leg 3 with six key-row assertions AND
      native_diff's differential list); native40 unrefused with
      it (the format verb's own aggregate hole); native44 = the
      MINIMAL BUILD GATE (the native37 fuel precedent — the full
      suite's build outruns the battery interpreter's per-block
      fuel; two battery rows point at it, 98/98); the ad-hoc
      ladder (17 shapes: mixed float/int tuples, string
      elements, two-level nesting, u8/u64 unsigned renders,
      element arithmetic, the mixed-class enum payload) green on
      BOTH ISAs. THE ROW ARC IS CLOSED: (a) R1, (b) folded here,
      (c) here; the one named refusal left inside aggregates is
      Show elements — native45 pins it (the wasm lane runs the
      to_str call through the parked row; the native build
      refuses by name, riding native_diff's refusal block).]
      [N1.0 CLOSE-OUT LANDED 2026-10-13 session 46: the row
      marked done — the registered surface is whole. THE REVIEW:
      the four gates green at R6 (battery_native 98/98, rho test
      tests 331/331, native_smoke PASS, native_diff 88/0), the
      named-refusal inventory swept — ONE DEFECT FOUND AND
      FIXED: the float->INT cast sailed through the pre-flight
      gate (it checked only the TARGET's class) and died in the
      emit walk's class confusion ("not a GPR: v30") instead of
      refusing by name — both isels' gates now verify the SOURCE
      class for int targets; native46 pins the float->int gate
      (the catch) and native47 its int->float twin (always
      clean), both riding the diff's refusal block. THE NAMED
      REFUSALS THAT REMAIN (surface for later cuts, all pinned
      or intrinsic to the design): Show elements inside
      aggregates (native45); the int<->float cast boundary
      (native46/47 — the sub-32 truncation classes ride the same
      gate); v128's lane law; the ret-seat caps (5+8 amd64,
      8+8 arm64); the 4096-slot frame ceiling; the walker
      table's 1024 ids. N1.x below is the open row: arm64-mac
      (Mach-O + ad-hoc codesign — the object format does not
      exist yet), own assemblers, `std.native…` through
      rho-pkg, the self -> native ring as a time-capped CI
      step.]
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
- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg
      (registered as **N1.0 slice 9**, whose 9c carries this row's
      wording; the cross-module Call it needs is not registered yet).
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step. `std.regex`/`std.net`/`std.term` wait
      for this wave and are then the 0.4.0 register's last row.
      THE LANDED RECORD — one pointer per slice; the full text,
      verbatim, lives in the N1.1 slices archive
      ([2026-10-13--10-15-n1.1-slices.md](../status-log/2026-10-13--10-15-n1.1-slices.md)):
      [CUT N1.1a LANDED 2026-10-14 session 47: THE MACH-O64 WRITER — full record in the slices archive
      [CUT N1.1b LANDED 2026-10-14 session 47 (cut 1): THE DARWIN TAILS — full record in the slices archive
      [CUT N1.1c LANDED 2026-10-14 session 47: THE PRINTER LANE — full record in the slices archive
      [CUT N1.1d REGISTERED 2026-10-14 session 47 (docs-only): THE MAC ALLOCATOR TAIL — full record in the slices archive
      [CUT N1.1d LANDED 2026-10-14 session 48: THE COUNTED-BLOCK KERNEL — full record in the slices archive
      [CUT N1.1e LANDED 2026-10-14 session 48 (third slice): THE CONCAT FAMILY + THE POOL-IN-WINDOW LAW — full record in the slices archive
      [CUT N1.1f-1 LANDED 2026-10-14 session 49: K.STREQUAL — full record in the slices archive
      [CUT N1.1f-2 LANDED 2026-10-14 session 49: THE PAD/DIRECTIVE FAMILY — full record in the slices archive
      [CUT N1.1f-3 LANDED 2026-10-14 session 49: THE FORMAT VERB — full record in the slices archive
      [CUT N1.1f-4 LANDED 2026-10-14 session 49: THE FLOAT FAMILY — full record in the slices archive
      [CUT N1.1f-5 LANDED 2026-10-14 session 49: THE IO FAMILY (the row closes) — full record in the slices archive
      [CUT N1.1f-6 LANDED 2026-10-14 session 50: THE FNV HASH FAMILY + FIVE LATENT MISCOMPILES — full record in the slices archive
      [SEAM LANDED 2026-10-15 session 51: the fnv.rho pure-move split — full record in the slices archive
      [THE REF-WIDTH LAW LANDED 2026-10-15 session 51 — full record in the slices archive
      [THE CALLEE-SAVED EXCLUSION LAW LANDED 2026-10-15 session 51 — full record in the slices archive
      [CUT N1.1g-1 LANDED 2026-10-15 session 52: THE EQ ENGINE'S AMD64 SEAT — full record in the slices archive
      [THE UNALIGNED-WIDE LAW + THE F32 MEMORY SEAT + THE STAMP SEAT LAW LANDED 2026-10-15 session 52 — full record in the slices archive
      [CUT N1.1g-2 LANDED 2026-10-15 session 52: THE EQ ENGINE'S ARM64 SEAT — full record in the slices archive
      [THE AMD64 BOUNDARY AUDIT LANDED 2026-10-15 session 53 (the strict bound + the inclusive count + the rebase store; native64 the boundary suite) — full record in the slices archive
      [CUT N1.1h REGISTERED 2026-10-15 session 53 (docs-only): THE … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1h-1 LANDED 2026-10-15 session 53: THE HASH … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1h-2 LANDED 2026-10-16 session 54: THE HASH … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1i-1 LANDED 2026-10-16 session 54: THE STATIC … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1f TAIL CLOSED + N1.1j LANDED 2026-10-16 session 54: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i CUT 2 ATTEMPTED + REVERTED 2026-10-16 session 54 … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i COVERAGE EXTENSION LANDED 2026-10-16 session 54: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1j COVERAGE EXTENSION LANDED 2026-10-16 session 55: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE WEAK FAMILY LANDED 2026-10-16 session 55 (third … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE RING'S CHECK BLOCKERS CLOSED 2026-10-16 session 56: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE FROZEN-LITERAL WIDTH BRIDGE LANDED 2026-10-16 session 56 … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i CUT 2 LANDED 2026-10-16 session 55: THE PAIR CELL'S … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [SESSION 57 (2026-10-16), THE UNSIGNED HEAP LAW + THE RING'S … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE MANAGED SLICE-ELEMENT WALKERS LANDED 2026-10-17
      session 59 — full record in the live log: the walker ids
      continue the struct band (the wasm 7b law), the WalkStamp
      rewrite (data-24 onto the block-base WalkStampId), the
      synthesized per-kind cell loop, the empty-stamp guard;
      native74 execs byte-identical on all four seats. THE
      CHILD'S NEXT BLOCKERS, both probed to root and REGISTERED:
      (1) THE PAIR-CELL ELEMENT SURFACE — the lowering's two
      single-typed Buf2 Retain dsts (the retain-row defect) and
      the Str-only parking paths gate the []string/[][]T element
      class behind the named row-surface refusal, and behind
      THEM sits an ARM64-ONLY park/reload defect (two full
      pair-element reads in one fn silently feed garbage to the
      first read's pair; amd64 and the wasm lane byte-correct on
      the same IR — repro + byte trace in the log; the fix's own
      cut precedes the surface); (2) THE FLOAT→U32 CAST — the
      compiler's own source casts a float to u32 and the whole
      float→int truncation family has no native seat (the N1.0
      close-out's named refusal; cvttsd2si/cvttss2si amd64 +
      FCVTZS arm64, pinned against the system assembler — the
      pin-first law).]
      [THE PAIR-CELL ELEMENT SURFACE LANDED 2026-10-17 session 60
      — blocker (1) above retired; full record in the live log:
      the ARM64 park defect was the stamp's DEAD DST (dst 0
      dragged vreg 0's interval start through the interval walk's
      generic arm — a fresh dead vreg owns the slot), the fill's
      per-cell retain seats on a fresh 2-lane row (the third
      retain-row site), and THE RETAINED-POINTER LAW (the mac
      chained-read fault-loop's root: a cell lane holds the
      window OFFSET and only the rt's dual test rebuilds it — the
      pair read now parks the k.sretain RESULT in lane 0, the
      field read's own shape). []string and [][]i32 — literals,
      reads, fills, clones, stores, packs — exec byte-identical
      on all six roads (native75); the row-surface refusals are
      gone. THE CHILD'S REMAINING NAMED BLOCKER: the float-to-u32
      cast family, unchanged.]
      [THE FLOAT<->INT CAST FAMILY LANDED 2026-10-17 session 60's
      second cut — the child's LAST named blocker retired; full
      record in the live log: float->int is the SIGNED saturating
      truncation regardless of the target's sign (boot's own
      law), arm64 rides FCVTZS alone (ARM's saturation IS
      trunc_sat, empirically pinned), amd64 rides cvtt + the
      ucomis fixup (NaN->0, +overflow->MAX); int->float keys on
      the source's sign (SCVTF/UCVTF; amd64's u64 carries the
      halving fixup); THE SIGN-EXTENSION LAW — an i32 lane rides
      its 64-bit home sign-extended (movsxd/SXTW after the 32-bit
      cvtt). RIDE-ALONG: a latent mac-lane defect — pure
      float-print programs never seeded the formatter's k.append
      rt chain (dangling label; the wants_nflt seeding now rides
      it, deduped). native76 execs byte-identical on all six
      roads; battery_native 117/117 with the byte-pin rows. THE
      CHILD'S NEXT BLOCKERS ARE NOW UNREGISTERED TERRITORY — the
      native_ring leg 2 (the interpreted native child, cap 3h)
      re-flights on this stack.]
      [THE FLOAT-EQ HYBRID LAW + THE R-BIT CLASS LANDED 2026-10-18
      session 62's second slice — full record in the live log:
      amd64's arithmetic eq law was INFINITY-UNSAFE (inf−inf is
      NaN, so bits(a−b)<<1==0 read inf==inf FALSE); the hybrid
      keeps term 1 whole and adds TERM 2, the infinity pair
      (same raw bits AND sign-dropped magnitude == INF_PATTERN —
      0x7FF0000000000000 / f32 0x7F800000, never the all-ones
      mask). The finish's own find: BOTH movq mnemonics built
      REX without the R bit — every xmm8-15 operand encoded as
      its low twin; the eq literal bridge parked into xmm7 (not
      xmm15), the subsd read the stale seat, and native3 execed
      rc 7 (caught by the smoke's rhoflt leg, NOT by the battery
      — the 7a pins never touched y-as-literal; the coverage
      law: the pin matrix must cover reg/literal/spill on each
      side). conv_mov_amd64's two f64 slot bridges also called
      the wrong-direction helper (latent since R1). native78
      (the float-slot eq E2E, +0.0==-0.0 / NaN / ±inf / the
      denormal / the enum payload / the literal seats) green on
      all six roads; the "arm64 eq twin's residual refusals"
      phrase below was STALE — session 62's probe found the
      seats already agree, nothing refuses for this class.]
      [THE TAGOF LEAK CLOSED 2026-10-18 session 63 — full
      record in the live log: the ring's 10-17 leg-2 flight died
      at 'tag_of is the boot lane's op' — the shared lower's
      enum-as-i32 seat still emitted IrOp.TagOf (the refusal's
      own comment names the row law) and fmt's `kind as i32`
      walk is the mass consumer. The one emit now rides the
      match lowering's law (SlotGet(0,row,0)); wasm bytes
      identical (the native79 module + the seed canary prove
      it); corpus 100 + native79 (all five seats) + the battery
      build rows close the coverage gap. The ring re-flights on
      this stack.]
      [THE SUB-32 TRUNCATION FAMILY LANDED 2026-10-19 session 69
      — the ring's 10-19 leg-2 blocker retired; full record in
      the live log: `x as u8/i8/u16/i16` seats as ONE
      instruction per isel (movzx/movsx r32, r/m8|16 amd64;
      uxtb/uxth/sxtb/sxth arm64 — the wasm lane's emit_wrap law
      natively, every encoding pinned against the system
      assembler), the SIGN-EXTENSION LAW rides the family (a
      signed target widens through movsxd/SXTW; the i8/i16->i32
      widening pair keeps the sign-extended home — the old
      fall-through zero-extended signed widens, `(-1 as i8) as
      i32` read 255), and THE BYTE-FORM REX LAW is the review's
      own find (without a REX the byte file's rm 4..7 reads
      ah/ch/dh/bh — sil/dil are allocatable and demanded a bare
      0x40; pinned row-by-row against clang's own bytes). The
      float source under a sub-32 int target keeps its named
      refusal; native80 E2Es byte-identical on all five seats
      (boot-wasm, self-wasm, mac, docker amd64/arm64); the smoke
      owns the row (probe list + the mac lane).]
      [THE SLOT-REUSE COLORING LANDED 2026-10-20 session 71 —
      the ring's 10-19 leg-2 ROOT blocker retired (the frame
      ceiling itself, not another missing seat); full record in
      the live log: every slot-granting walk (the slot-only
      rows, the spilled assigns, the call parks, the row-seat
      lanes) funnels into ONE need-set and seats by LINEAR
      INTERVAL — owner's end < next start frees, first-fit
      lowest (linear_scan's own expiry law; the min_end lower
      bound keeps the all-live fn off the O(slots) scan) — so
      the frame is the MAX SIMULTANEOUS parked set, not the
      total distinct vregs ever parked (the child build wanted
      79,008 bytes / 9,876 seats under the old total-count law,
      ~99% dead at any point). THE EDGE-HANDOFF LAW rides it: a
      slot-homed block param's seat is written by EVERY incoming
      edge's pm, so the param's effective interval spans all its
      block's edge positions both directions (the backedge's
      write is linearly AFTER the param's own last use). The
      honest ceilings still fire and now name the fn + the
      wanted size; the row-surface refusals name the base vreg,
      its type (compound variants self-named now), and its
      defining op. RIDE-ALONG: THE CALL-PARK ARGS HOIST — the
      args loop out of the per-candidate vreg sweep (args park
      unconditionally; their lanes take the need-set directly,
      once per call); the rescan was the isel's own quad on the
      format chains (native81's 600-row build died on the
      interpreter budget inside it; ~361s after, byte-identical
      battery pins both sides of the hoist). native81 — 600
      sequential format rows, each parked at its compare and
      reused by the next, value-checked — execs 42 on the mac
      host AND docker amd64; the smoke carries it on DEDICATED
      legs (cap 500; the build outruns the shared probe loop's
      120s). NAMED DEBT (the N1.x ledger): the live-across park
      sweep is still O(calls × vregs) — the linear fix is an
      active-set sweep (interval bucketing + amortized
      compaction), its own cut; measured shape in the live log.]
      [THE SCALAR-TOP MATCH LAW LANDED 2026-10-20 session 71's
      second cut — the ring's 10-20 leg-2 blocker retired at the
      LOWER; full record in the live log: the pattern-lit read
      emitted SlotGet(0, scrutinee, 0) unconditionally — the lane
      read for an enum row, but a top-level literal pattern's
      scrutinee is a SCALAR by the checker's law, and the child
      build's own `match g.m.elems.len() > 0` (a Cmp-defined
      bool) was the first native consumer; the wasm lane's
      local.get had satisfied the read silently all along (the
      divergence was hidden by the lenient lane). low_pat_lit's
      direct arm compares the scrutinee's own register for the
      top-level scalar contexts (low_pattern's PatLit arm,
      low_pat_or's scalar alternatives); row contexts keep the
      slot read; the IR carries no slot op over a non-row
      anywhere the surface can build one, and the honest gates
      stay whole (a hand-built scalar slot_get still refuses —
      H1a's pin). native82 — the full scalar family (bool both
      arms, int hit + wildcard, or-alternatives, float FEq,
      u32) — execs 42 value-checked on docker amd64 AND the mac
      host; battery seam 71 (124/124); corpus 372/372 unchanged
      on the wasm road.]
      [THE RING's 10-21 second flight (ring76, 05:59->08:09):
      leg 1 green; leg 2 flew ON the markers stack itself and
      died WITH its session ~50 min short of the cap (no FAIL,
      no cap message — the orphan kill, the lock healed by the
      stale-owner law). The markers placed the child for the
      first time: the whole lowering walk (56 modules, 1597
      fns) AND the rewrites (2017 fns) completed in ~2h10m,
      the last marker is 'isel mac-arm64 (2154 fns)' — the
      final heavy phase ENTERED, unfinished at the kill. So
      ring75's cap death is half-answered: no phase wedges,
      and lowering+rewrites fit; the open question is only
      the tail — whether isel (+ emit/write) fit what remains
      of the 3h. The re-flight answers it.]
      NEXT (the live view): the self → native ring as a
      time-capped CI step — leg 2 re-flights on the session-76
      stack (the sub-32 narrow discipline, the literal-field
      store law, the type-file invariant, THE PROGRESS
      MARKERS), then the N1.x close-out review — std.native
      surface through rho-pkg (its registered prerequisite,
      cross-module Call, landed with seam 8h/R3).
      [THE CLOSE-OUT REGISTERED 2026-10-21 session 77
      (docs-only; ring77 in the air while the review's probe
      work was read-only): the std.native arc expands into
      three cuts + the review, each its own commit.
      **9c-1 — THE SELF VENDOR BASE**: the self modsys's
      resolve_use carries bases [m.dir, root.dir] ONLY — boot's
      mods.c has had vendor/ as a first-segment base after the
      root since Phase P, so a rho-pkg package (a vendored
      second module) consumed by a NATIVE build does not
      RESOLVE on the self lane today; the port walks the
      ancestors of the root's dir, each d/vendor as a base
      AFTER the two (the nearest ancestor whose vendor resolves
      the use), plus boot's vendor/std collision arm of the
      reserved-name refusal. Acceptance: a temp fixture tree
      (rho.toml + vendor/<dep>/lib.rho) whose program consumes
      the dep, built on BOTH roads — boot wasm (green today)
      and rho-self native (the new seat) — same program, both
      lanes resolve; the smoke grows the leg; refusal pins:
      the vendored-std collision, the unresolved-missing-dep
      (vendor never masks a bad use).
      **9c-2 — intrinsics.native (D6, plan §2.4's second
      surface move)**: spec §19's table grows its third target
      split, naming NATIVE facts the wasm twin's way —
      native.isa() -> i32 (0=amd64, 1=arm64),
      native.os() -> i32 (0=linux, 1=darwin),
      native.page_size() -> i32 (4096 linux both ISAs, 16384
      darwin-arm64): compile-time constants of the TARGET (a
      cross compiler knows them; each native backend folds
      them, they are never runtime calls); the wasm road
      REFUSES all three by name (the split's own law, the
      memory_grow twin's mirror). Both compilers' checkers
      grow the ids; the wasm refusal pins on the unsafe
      window's test; the native folds pin in the battery's
      byte rows + a native88 E2E asserting the values per
      seat. **9c-3 — std.native + THE PKG E2E**: a
      std/native/lib.rho facade wrapping the intrinsics (the
      unsafe window is lexical; std code may open it) —
      pub fn isa()/os()/page_size() — consumed by a fixture
      package built natively through the vendor discipline
      (riding 9c-1) on the mac + docker seats; the std reach
      map (which std components run on each native seat
      today, each refusal named) lands with it. THE REVIEW
      then closes the row the N1.0 way: the named-refusal
      inventory re-verified, gates whole, the ring's cap
      question answered, the map + the record in this file
      and the live log.]
      [9c-2 LANDED 2026-10-21 (session 78) — intrinsics.native
      whole: the self checker's road flag (Ck.road, the native
      driver marks its seat before check_all), ids 56..58
      appended (boot's enum reserves the block), the mutual
      refusal BY NAME at check on each wrong road, the per-seat
      fold at lowering (isa/os/page_size; never runtime calls).
      Pins: native88 E2E on all three seats (value-checked per
      seat — the smoke's docker arch legs + the mac lane),
      native89 + the battery's mirror rows (wasm.* refuses on
      both native arches; its wasm lane builds + runs), the diag
      pair under both runners (the wasm side's refusal + the
      closed-set name law), the smoke's arity probe. The canary
      stayed byte-identical. 9c-1 (the self vendor base) is
      next, then 9c-3 (std.native + the pkg E2E).]
      [9c-1 LANDED 2026-10-21 (session 78) — THE SELF VENDOR BASE
      whole: the self modsys's resolve_use grows the ancestor
      vendor walk (each ancestor's vendor/ a first-segment base
      AFTER [m.dir, root.dir] — the nearest ancestor whose vendor
      RESOLVES the use wins; no is_dir primitive on these roads,
      so the resolution itself is the existence test) plus
      boot's vendored-std collision arm (a vendor/std anywhere
      above the root names the reserved law's refusal). Seats:
      the suite's wasm fixture (tests/modsys/vendor_base_test +
      the vendor/geomx tree — module AND item imports), the
      battery's both-arch build rows, the smoke's mac exec leg
      (twice=42 six=6) with the two refusal pins on a dynamic
      tree (the bad use vendor never masks; the vendored-std
      collision) — boot's own Phase P refusals re-probed green.
      modsys 6/6, std 30/30, the canary byte-identical. 9c-3
      (std.native + the pkg E2E) remains.]
      [9c-3 LANDED 2026-10-21 (session 78) — std.native + THE PKG
      E2E whole: std/native/lib.rho (isa/os/page_size as plain
      library fns over the unsafe window — the module seat, not
      indirection), consumed by tests/ir/native90 (all three
      seats value-checked: the smoke's docker arch legs + mac
      lane) and THE PKG E2E (a fixture package under the VERB
      discipline — rho pkg init/add/lock — whose program consumes
      BOTH the vendored geom dep and std.native, built natively
      by the self compiler: twice=42 seat=11 page=16384, plus the
      transitive wasm refusal + the vendored-std collision on
      the verb tree). The gate's wasm-validate leg passes
      std/native/lib.rho by (a wasm build refuses it BY LAW,
      transitively — the battery's transitive row pins the
      refusal). THE STD REACH MAP (probed on the mac-arm64 +
      amd64-linux seats, 2026-10-21; arm64-linux shares both
      proven classes): GREEN whole — collections (ByteBuf,
      exec-proven native87), encoding, hash, io (print/eprintf
      exec-proven every E2E; read_file exec-proven R5), json,
      utf8, wasm (the binary-format lib), native (this cut);
      GREEN pure-path with the wasi path refused by name — rand
      (new/next_u64 green; seed_from_os → wasi random_get), time
      (from_unix* green; now() → clock_time_get); REFUSED — fs
      (path_filestat_get), process (args_sizes_get), wasi
      (fd_fdstat_get): the shared named refusal "ext:wasi_
      snapshot_preview1:* is outside the module (the wasm kernel
      fns are not native fns)" — native seats for these ride
      later 0.3.x cuts. THE REVIEW closes the row next.]
      [NAMED DEFECT (2026-10-20 session 73, native83's find):
      THE SUB-32/INT NEGATIVE-PAYLOAD SLOT LAW — a negative
      payload value parked in a lane-0 slot loses its sign in
      the upper word on BOTH isels (the park's 32-bit move; the
      read and the 64-bit compare then read 0x00000000FFFFFFFF
      ≠ -1). Positive values always passed, so no prior E2E had
      ever matched or bound a negative payload on the native
      roads. Repro staged with native83 (tests/ir/native83.rho,
      held out of the smoke until the fix lands;
      /tmp/negmin.rho is the minimal shape: boot 42, self-wasm
      42, native 16). The wasm-road value landed as
      tests/lang/pat_row_lit_test.rho. The fix settles the
      lane-0 slot law (sign-extend at the park, or width-correct
      read+compare) — its own cut, before the native83 smoke
      legs.]
      [LANDED 2026-10-20 (session 74) — THE LANE-0 FORM LAW, the
      defect's settlement and the SWEEP BEYOND IT. The cut's own
      ground-truth probe (runtime-opaque negatives through fn
      boundaries — the const folder had masked the arithmetic
      class in every earlier repro) found the registered defect
      was ONE INSTANCE of a whole missing discipline, four
      divergences deep on arm64, two on amd64: (1) THE MADD
      SF-BIT — arm64's register mul emitted sf=0 MADD
      unconditionally: EVERY i64 product past 2^32 truncated
      (2^40*4 read 0; no prior E2E had ever multiplied big i64s
      natively); (2) THE LANE-0 ARITHMETIC FORMS — a lane-0 op
      computed in mixed widths (arm64's mul was W-form zeroing
      the top while add/sub ran X-form; amd64 all X-form), so
      wasm's mod-2^32 semantics diverged on wrap (INT32_MAX +
      INT32_MAX read 4294967294 ≠ -2) and on negative canonical
      forms; (3) THE I64->I32 CAST zero-extended its truncation
      ((0-1i64) as i32 compared ≠ -1, both isels); (4) THE
      REGISTERED SLOT PARK (the payload bind class). THE SETTLED
      LAW: a lane-0 int value's CANONICAL GPR form is the
      extended 64-bit form of its 32-bit bits — sign-extended
      for the signed class (I32/I8/I16 — the loads' own movsxd
      law, generalized to every producer), zero-extended for the
      unsigned kinds and the row lanes; lane-0 ARITHMETIC
      computes in the W forms (exactly wasm's mod-2^32 domain,
      the shift-count mask to 31 included) then canonicalizes
      (sxtw/movsxd for signed dsts; the W write itself
      zero-extends the unsigned); the I32 cast target is
      wrap-then-sign-extend for EVERY source; a parked slot's
      upper dword is don't-care bytes — every lane-0 READ
      normalizes to the reader's own canonical form (slot_park's
      sgn0 seat); int compares stay 64-bit over canonical forms.
      Seated: arm64_bin (lane+sign aware, the MADD sf fix),
      amd64's Bin op forms (32-bit + movsxd), Neg (W-form + extend),
      both cast emitters' I32 tail, both slot_park twins.
      Battery pins updated to the law (the ct cast row, the
      u8-widen row — one law now, not a per-source exception).
      E2Es: native86 (the form-law family, all roads 42),
      native83 UNSTAGED into the smoke (its negative rows were
      the probe's exact purpose); the wasm-road value landed as
      tests/lang/int_form_test.rho (both roads byte-identical).
      [NAMED DEBT (session 74): the canonicalize instruction is
      UNCONDITIONAL per lane-0 op — a smarter isel could elide
      the sxtw/movsxd when the dst feeds only low-dword
      consumers (32-bit stores, w-form reads); measured and
      seated only if a real workload shows the cost.]
      [THIRD FIND of the same cut — THE ADDRESS-TYPE LAW (mac51's
      segfault, the form law's own correction): elem_addr and the
      fill loops type the element-address chain IrTy.I32 (the
      wasm32-compat fiction), but the native roads carry FULL
      64-bit pointers in those lane-0 vregs — the W-form law
      truncated one at the dword and strb'd through the wild
      address (rc 139, the counted-block kernel's store loop).
      The lower now types the address chain IrTy.Ref end to end
      (twelve sites; wasm bytes unchanged — Ref's lane is 0) and
      both isel Bin dispatches carry the REF-WIDTH GUARD (a
      ref-touching Bin parks in the 64-bit domain). native51
      green again on all roads.]
      [SECOND FIND of the same cut — THE INT SCRATCH LAW (the
      smoke's own catch, PRE-EXISTING at 24ec927): the arm64 int
      Cmp seated both literal operands on the one literal
      scratch x17 (cmp x17,x17 — always equal); the amd64 twin's
      r10/r11 law never had its arm64 port, and W.0.2.5b's
      const struct scrutinee put a literal-vs-literal compare in
      an E2E (native85's `Pt { x: 0 }` arm matched everything,
      rc 10). Fixed with the collision law (y seats through the
      other park — x10 for literals, x17 for spilled reloads —
      BEFORE any colliding write; the both-spilled class rode
      the same gap); battery-pinned (the int-scratch row's exact
      bytes) and E2E-pinned (native85 all roads 42). Session
      73's "legs 3+4 green for native84/85" claim could not be
      reproduced at HEAD — its final re-flight must have been
      partial; the lesson is recorded in the live log.]
      [SESSION 75 LANDED 2026-10-20 — THE WIDEN PROPAGATION, the
      form law's mac correction (session 74's own smoke claim
      was partial AGAIN: the from-scratch re-flight caught mac74
      — the walker family — segfaulting rc 139 before any
      output, past every leg session 74 had recorded). The class
      whole: the mac road's LANE-0 WIDENING flipped the pointer
      PRODUCERS (buf_alloc/sretain/builder dsts) to lane 1, but
      every lane-0 CARRIER of those pointers stayed lane 0 — and
      the W-form law then truncated the full >4GiB pointer at
      the dword. Three seats of the same defect: (1) the stamp
      rewrite's data-24 adjust (a driver-appended Bin whose vreg
      sits PAST the type file's end — measured in mini's main:
      reg_tys.len() 124 < next_reg 132 — so no dst-keyed isel
      rule can even see it); (2) the slice fill loop's DATA
      PARAM (loop-carried across br edges — the producer lists
      never see phis) and its data+off add; (3) k.slice_copy's
      dst (absent from the producer list entirely) feeding the
      clone's stamp and cell walk. THE FIX, two layers: THE
      WIDENED-FEED SEAT — both isels' ref-width guards now park
      a lane-0 dst FED by a lane-1 int operand in the 64-bit
      domain (the type-hole tail's only possible cover, since
      the pass cannot reach untyped vregs); and THE WIDEN
      PROPAGATION — widen_buf_lane0_mac sweeps to a FIXPOINT:
      the producer lists (grown by the pointer-producer
      predicate: slice_copy, strcat2, realloc, sb_cat, alloc,
      retain join buf_alloc/sretain/append/nb_*), a lane-1-fed
      Bin dst, and a block param fed by a lane-1 edge arg all
      flip monotonically 0->1 until stable (pointer chains ride
      2-3 sweeps); honest i32 lanes (counters, byte-count muls)
      stay lane 0, Ref-typed dsts keep their own guard. Pinned:
      the battery's white-box propagation row (the loop shape's
      flips AND stays, plus the Buf2 lane-only law), mini/mini3/
      mini5 + native74 + native55 green on the mac host, corpus
      378/378, battery 126/126, the full smoke PASS (the third
      flight: 1 caught mac74, 2 caught the propagation's own
      row-surface bug at mac55 — a Buf2 param must flip its LANE
      ONLY, never its type — 3 green end to end).
      NAMED DEBT (session 75): the driver rewrite's appended
      vregs land OUTSIDE reg_tys/reg_lanes (the type file stops
      at the lower's last recorded vreg while next_reg grows) —
      every dst-keyed isel rule silently defaults on that tail
      (lane typing, the ref guard's dst arm, lane0_signed); the
      honest fix records the tail's types at the rewrite — its
      own small cut. Full record in the live log. SETTLED
      2026-10-21 (session 76's second cut — see the landed
      entry below): every materialization records both files,
      and the fixup guards the invariant by name.]
      [SESSION 75's SECOND CUT LANDED 2026-10-20 — THE ACTIVE-SET
      SWEEP, the O(calls × vregs) live-across named debt RETIRED
      (session 71 registered it after the args hoist; session 73's
      full-cap ring flight named it the prime suspect for the
      child build's patience death). The reg-homed candidates now
      ride START order (a counting sort over the position space —
      the block/inst walk's own domain, no comparison sort), and
      the per-call scan holds only UNFLAGGED live vregs: every
      survivor of a call's fused scan flags and leaves (slot_needs
      is sticky), so each vreg rides a scan O(1) times and the
      whole sweep is linear — the flagged set provably the old
      nr-scan's set (start <= cpos < end over reg-homed, the
      birth call's own dst + row tails excluded, keeping their
      chance at the later calls they survive). Both isels' twins
      seated. PROOF: the differential driver (the boundary shape
      — a param live across a call, a const live between two
      calls, a call dst surviving its birth call) byte-identical
      pre/post on BOTH isels; the battery pins the shape's exact
      bytes (127/127 — the frame size is the slot set's
      observable); corpus 378/378; native81's 600-row build 361s
      -> 343s (the shape's fn is small; the payoff scales with
      calls × vregs — the ring child's big fns were O(10^8)
      checks under the old law); the full smoke re-flown whole.]
      [SESSION 76 LANDED 2026-10-21 — THE SUB-32 NARROW
      DISCIPLINE + THE LITERAL LANE BRIDGE, landed whole. THE
      TRIGGER: session 75's staged edge seats (the coverage
      sweep's native86 rows + the int_form_edge_test wasm value)
      met their first native verification — add8(127i8, 1i8)
      read 128 (wasm -128), and the probe ladder widened the
      find to FOUR defect classes: (A) both native isels lacked
      the wasm irgen's emit_wrap twin (every int Bin's
      sub-32-typed dst must fold back to its OWN width — the
      i32-domain computation truncates through the sub-32 CAST
      family's own encodings: movsx/movzx r32,r/m8|16 amd64,
      sxtb/sxth/uxtb/uxth arm64, the signed kinds then widening
      to the 64-bit home); (B) the SELF compiler's Neg had no
      narrow wrap (boot's UN_NEG is mul-(-1) WITH the wrap; the
      self's 0-x read 128 for -(-128i8) on every self road);
      (D) the SELF unsigned Not left the lane's -6 where boot
      zeroes the top back (~5u8 = 250); (E) NO self road masked
      the shift count by the OPERAND'S width (spec §4: 1i8 << 8
      shifts by 0, << 9 by 1 — the shared lower now seats
      narrow_shift_count, a same-typed And on the count, both
      backends carrying it). The review's own: amd64's Neg had
      an UNCONDITIONAL lane-0 movsxd (an unsigned 32-typed neg
      mis-canonicalized for 64-bit consumers). THE SEATS:
      arm64_bin's sgn param became the dst TYPE (the wrap
      displaces the bare sxtw/movsxd tails; the divrem paths
      and the Neg arms wrap too; the unsigned Not arms gate the
      wrap); ty_at reads the dst type with the U32
      out-of-table default (no wrap — exactly the old bytes for
      the driver-appended tail). THE SECOND FIND, superdiff's
      own on the re-flight: pat_row_lit_test's BOOT artifact
      had been INVALID WASM since 24ec927 — the row-context
      literal compare under a MIXED unified lane pushed the
      literal unbridged (i32.const 1 under f64.eq; the
      f64-under-i64 mirror too); boot's lenient interpreter
      compared the bits and passed (rho test green), and
      session 73's superdiff claim never covered the file's
      final landing — the partial-re-flight lesson's FOURTH
      instance. THE LITERAL LANE BRIDGE (emit_enum.c): the
      literal emits in its OWN lane (the pattern's static
      type), then the existing emit_lane_conv bridges
      bit-exactly to the slot's unified lane; the self compiler
      already bridged (native83's landing). E2Es: native86 grew
      the wrap/mask/park family's mirror seats (returns 20-37)
      — green on boot-wasm, self-wasm, mac, docker amd64 AND
      arm64; the wasm value landed as
      tests/lang/int_form_edge_test.rho (20 stdout rows,
      boot==self byte-identical). Gates: corpus 379/379, diag
      164/164, selftest 2267/2267, battery_native 127/127 (the
      byte pins held), superdiff 370/0/9, the full smoke
      re-flown whole. THE RING's 10-21 FLIGHT (ring75,
      00:44->03:44): leg 1 green; leg 2 ran its FULL 3h cap at
      ~100% CPU with no diagnostic — the active-set sweep did
      NOT bring the interpreted child under 3h (patience, not
      defects); the orphan killed, the lock healed. The cap
      question stays open for the row. Full record in the live
      log.]
      [SESSION 76's SECOND CUT LANDED 2026-10-21 — THE
      LITERAL-FIELD STORE LAW + THE TYPE-FILE INVARIANT. THE
      FIND: the reg_tys byte-delta check segfaulted on
      linux-amd64 — a PRE-EXISTING defect (9ae47c0 green,
      21395d5 red, no single commit pinnable through the era's
      mid-edit trees): `Box { buf: make([]u8, N, 0), n: 0 }`
      INLINE crashed before any output (the staged local ran
      clean; 1-field structs clean; mac + arm64 clean). THE
      DEFECT: the amd64 Store arm's spilled base and the
      literal value's movabs bridge BOTH seat in r10 — the
      value clobbered the base and `n: usize = 0` wrote
      through NULL+0x18 (ByteBuf.with_capacity IS this shape).
      THE FIX: the spilled-base-with-literal-value shapes seat
      the value first (an int literal's r10 survives to the
      store, the base rides the def-free r11; a float
      literal's r10 dies into xmm14, the base's reload follows
      it back into r10). PINNED: native87 (the family E2E,
      smoke legs 3+4) + tests/lang/struct_lit_store_test.rho
      (the wasm value, boot==self identical). THE REG_TYS
      DEBT SETTLED with it: all eleven native_fixup_calls
      materializations record reg_tys beside reg_lanes — the
      stamp rewrite's vreg() types land at their TRUE indices
      (they used to land on the consts' indices, silently
      mistyping the hole) — and the fixup refuses BY NAME if
      the walk breaks next_reg == reg_tys.len() ==
      reg_lanes.len() (proved red/green by removing one push).
      Byte-neutral on both ISAs (cmp'd; the stamp-adj class
      rides the widened-feed/Ref-operand arms). Gates: corpus
      380/380, diag 164/164, selftest 2267/2267,
      battery_native 127/127, superdiff 371/0/9, the full
      smoke PASS with native87. Full record in the live log.]
      [SESSION 61 LANDED 2026-10-17, three slices — full records
      in the live log: (1) test 61's negative side completed
      (both named refusals pinned on BOTH isels, each by isel
      prefix); (2) THE INT->F32 CAST FAMILY — a spec-§3
      miscompile on every road closed (boot had NO i64->f32 emit
      arm: invalid modules + silent low-bits garbage; the self
      compiler refused the pair; the opcodes 0xB4/0xB5 pinned
      against wat2wasm; corpus 099 + battery_wasm execution row;
      THE PHANTOM LESSON: hand-decimalized bit constants chased a
      nonexistent miscompile — constants are computed with a
      tool); (3) THE INT->F32 NATIVE SEAT — cvtsi2ss/SCVTF-S both
      isels (the fall-through guard defect; the F15 constant law
      re-hit), native77 E2E on all seats incl. the float->int
      edge tail.]
      [THE SIGNATURE THREAD CLOSED 2026-10-18 session 62 — full
      record in the live log: `codesign --verify` passes on every
      rho-built mac image. Session 61's registered root cause was
      a MISREAD — the code-page hash slots were always written
      (page 0's stored hash verifies against the image bytes);
      the true defect is a CONVENTION TWIN: (1) THE LAST-PAGE
      RAW LAW — codesign hashes the final partial page at its raw
      length, NO zero padding (the padded form is exactly what
      --verify refused: 'code or signature have been modified');
      (2) THE 12-BYTE REQUIREMENTS SET — the empty set is magic +
      length 12 + COUNT 0, not an 8-byte blob declaring length
      12 (that form --verify refuses: 'invalid or unsupported
      format for signature'), and special slot -2 hashes the
      12-byte shape. Both laws pinned against codesign's own
      ad-hoc output on this host (the ground-truth binary parsed
      field by field); the kernel's exec gate accepted BOTH the
      old and new forms, so execution was never the witness —
      codesign --verify is. battery_macho 24/24 (two new rows:
      the requirements shape + slot -2, the last-page raw law);
      the smoke's mac leg grows the codesign --verify row.]
