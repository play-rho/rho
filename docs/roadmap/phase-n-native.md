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
      [CUT N1.1a LANDED 2026-10-14 session 47: THE MACH-O64 WRITER —
      the object format exists. `backends/native/macho.rho` (a new
      file, 406 lines): `macho_static(code)` mirrors the ELF writer's
      seam and emits a kernel-runnable arm64-mac executable. THE
      macOS 26 CONTAINER LAW (probed empirically, three probe
      generations): the bare static shape (LC_UNIXTHREAD, no dyld —
      the ELF mirror) is SIGKILLed on arm64 macs EVEN WHEN PROPERLY
      SIGNED (system `codesign -s -`, verify-on-disk clean — still
      killed); the stripped dyld shape (no SYMTAB/DYSYMTAB/UUID/
      BUILD_VERSION) WEDGES dyld4 at exec in uninterruptible state.
      The kernel-accepted shape: PAGEZERO(4GiB) + __TEXT(RX, header
      and the full 12-command table) + __LINKEDIT(signature), with
      LC_LOAD_DYLINKER and LC_MAIN — dyld starts the image, libSystem
      is NEVER linked, the program's own surface stays raw syscalls
      (macOS: x16 = nr | 0x2000000, svc #0). THE AD-HOC SIGNATURE IS
      IN-LANGUAGE (std.hash's SHA-256 — the compiler cannot shell out
      to codesign): CS blobs BIG-ENDIAN (the byte order that cost
      three probe drafts), CodeDirectory v0x20100 (the shape codesign
      itself writes for ad-hoc: 48 fixed bytes, ident, TWO special
      slots — the requirements hash, then the zero info-plist word —
      then one SHA-256 per 16KiB page of [0, codeLimit)), SuperBlob =
      CD + the 12-byte empty requirements + the 8-byte empty CMS
      wrapper. `codesign --verify` still refuses (stricter than the
      kernel); AMFI accepts and EXECUTION is the gate. THE PROOFS:
      battery_macho.rho 7/7 (the new battery file — header bytes,
      the command walk with pinned sizes, the __text section and
      LC_MAIN entryoff, the signature's self-consistency against
      std.hash's own sha256, byte-identical determinism, the
      larger-image page-count growth, the named refusals); the demo
      driver's =macexit section byte-pinned SHA-256-equal to the
      probe reference; native_smoke.sh's LEG 1b execs it DIRECTLY on
      the darwin host — exit 42, no docker (the first native proof
      at host speed). NEXT: N1.1b — the darwin tails (the mac
      syscall-number rt variants + the `--target=native-mac-arm64`
      CLI routing + the first end-to-end rho program for the mac
      host).]
      [CUT N1.1b LANDED 2026-10-14 session 47 (cut 1): THE DARWIN
      TAILS — `rho-self build f.rho --target=native-mac-arm64`
      produces a Mach-O executable that RUNS on this host. THE
      WIRING: build_native delegates to build_native_os(path,
      arch, mac); the mac lane rides the SAME arm64 isel (the ISA
      is OS-uniform) through isel_module_rt_mac_arm64 — a thin
      wrapper threading one flag to the rt emission site — over
      rt_emit_pt_arm64_mac (nwrite/nexit with the macOS syscall
      seat: x16 = nr | 0x2000000, the class riding movk's upper
      half; every other rt fn REFUSES BY NAME until its mac
      variant lands), entry_stub_arm64_mac (the same bl-tail
      shape, the exit pair on x16), and macho_static. THE CUT-1
      GATES, by name: string literals (a non-empty pool IS the
      literal surface after the pool rewrite — and the pool rides
      absolute addresses the mac kernel's ENFORCED PIE slides;
      non-PIE was probed and is SIGKILLed — the pool cut N1.1c
      re-homes them PC-relative) and the k.* kernel family (the
      allocator's mmap flags differ on mac). THE PROOFS:
      tests/ir/native48.rho (work(3,10) through a loop, the right
      answer gates exit 42) — the first rho program compiled for
      the mac host, exec'd DIRECTLY: rc 42; battery_macho.rho
      grew to 11/11 (the mac stub's movz/movk/svc bytes, the rt
      table's nwrite/nexit bytes + the k.alloc named refusal,
      build_native_mac determinism over the real file, both
      cut-1 gates); native_smoke's LEG 4 (the CLI lane + the
      host exec + the refusal name through the seam); the
      determinism canary byte-identical (the compiler changes
      are semantically inert for the wasm lane). NEXT: N1.1c —
      the PC-relative pool (BufLit over adrp or a parked base
      register under forced PIE) + the mac allocator tail
      (mmap's MAP_ANON flags) + the printer family unrefuses on
      mac.]
      [CUT N1.1c LANDED 2026-10-14 session 47: THE PRINTER LANE —
      printf/eprintf RUN on the mac host (whole-string shapes).
      THE POOL LAW UNDER FORCED PIE: the pool rides INSIDE the
      emitted image at the tail under the macho_pool label, and
      the new rt pair mac.print/mac.eprint(off, len) makes the
      pointer at runtime with an ADR note (the walker fill's own
      PC-relative machinery — +-1MiB reach, the image-size law).
      THE DRIVER REWRITE (native_mac_print_rewrite, riding BEFORE
      the rc pass so the deleted Releases' k.srelease calls never
      exist): the exact literal-run shape the lower emits —
      BufLit(base), its two lane SlotGets, nprint_str (stdout) or
      nwrite(2,...) (stderr) — becomes ONE mac.print/mac.eprint
      call over Const args (the const fixup materializes them);
      the pair's Release drops by vreg set (position-independent
      — the pipeline may place it); any OTHER literal consumer
      (holes, directives, the format verb, concat) still refuses
      by name through the rt table ('rt_arm64_mac: ...' — the
      first-name diagnostic also names the k.* offender now).
      THE PROOFS: tests/ir/native49.rho — printf + eprintf +
      printf, all three lanes byte-exact on the host, exit 7;
      tests/ir/native50.rho — the holed printf refusing by name
      (the negative pin); battery_macho 13/13 (the printer build
      deterministic over the real file, the pool bytes found at
      the image tail, the refusal's name pinned); smoke leg 4
      grew both rows (stdout asserted row-wise + the refusal).
      The k.* gate's error now names the first offender (the
      diagnostic that found the Release-ordering catch).]
      [CUT N1.1d REGISTERED 2026-10-14 session 47 (docs-only): THE
      MAC ALLOCATOR TAIL — the design is settled by probe, the
      asm arc waits for its own session. THE PROBED LAWS: (1) NO
      FIXED ABSOLUTE ADDRESS IS GRANTABLE — mmap(MAP_FIXED) at
      1TiB returns ENOMEM(12), and plain ANON lands at a
      kernel-chosen randomized spot in [4GiB, 8GiB) (the
      placement byte probed stable in RANGE only, the low bits
      slide with ASLR) — the whole absolute POOL_BASE/BSS_BASE
      design cannot cross to mac; (2) THE INODE-POISONING LAW —
      a wedged exec poisons the KERNEL's per-inode signature
      cache: byte-identical bytes under a fresh path run clean
      (cost the session three false-negative probe rounds before
      the copy-to-fresh-name control isolated it — ALWAYS run
      the fresh-name control before believing a mac binary
      wedges); (3) the mmap syscall itself works with the mac
      seat (197 | class, ANON|PRIVATE = 0x1002) — the zz
      probe driver (zz_mac_mmap_probe.rho) carries both probes.
      THE DESIGN (the arc): the entry stub parks TWO reserved
      registers — x26 = TEXT base (the bl-pc trick, x30 minus
      the stub's known offset) and x27 = the 64MiB heap window
      (one anon mmap at startup) — the walker table moves INTO
      the window's head (the isel's mac walker fill stores
      [x27, #id*8], the str imm12 scales by 8 so the 1024-id
      table fits exactly), every rt bss reference becomes
      [x27 + off], and the pool guards compare ptr - x26
      unsigned against the image size (one subtraction, one
      constant compare). The rt fns needing mac variants:
      nalloc, k.alloc/free/retain/release/buf_alloc/sretain/
      srelease/append/strcat2/buf_fill/slice_copy, the io
      family.]
      [CUT N1.1d LANDED 2026-10-14 session 48: THE COUNTED-BLOCK
      KERNEL RUNS ON THE MAC HOST — `make([]u8, n, 7)` + fill +
      index + drop through the parked window, native51 exec'ing
      rc 42 directly on darwin/arm64. THE REGISTERED DESIGN WAS
      INSUFFICIENT and the landing found the law it missed: THE
      I32-LANE LAW — pointer VALUES ride I32 lanes through the
      whole IR (the wasm ABI's blood: buf pairs are (ptr:i32,
      len:i32) at 4-byte field lanes and i32 slot lanes), so
      every 32-bit park, conv (sxtw) and seat TRUNCATES a
      pointer; linux never noticed because its bss sits at 6MiB
      (< 2^31, lossless), but PAGEZERO owns the mac's low 4GiB
      (the hint probe at 256MiB is refused outright) so ANY
      window is >= 4GiB and the truncation is real — the first
      draft (the registered x27 design) crashed at the first
      retain and its crash-reporter wedged as UE zombies (the
      wedge is the CRASH's symptom, not a kernel mystery — lldb
      under the fresh-name control showed EXC_BAD_ACCESS at the
      truncated arg within minutes). THE SETTLE, three laws
      working together: (1) THE 4GiB-ALIGNED WINDOW — the stub
      mmaps 4GiB+64MiB once and aligns the base UP with
      add+bic (movz/movk16 build the zero-extended 0xffffffff
      mask — movn's -1 is 64-bit all-ones and would zero x27
      outright, the first-align bug caught by lldb at
      [x27+0x800]), so EVERY 32-bit truncation of a window
      pointer equals exactly the window OFFSET (< 64MiB,
      deterministic); two loud diagnostics (high-word cbz for
      NULL/low, bit-63 cbnz for the -1 error) exit 9 instead of
      wedging. (2) THE LANE-0 WIDENING (driver-side, mac lane
      only, `IrFunc.widen_buf_lane0_mac` riding inside the mac
      isel entry AFTER every rewrite): the Buf2 pair's lane-0
      slot vreg, the SlotGet-0 dsts and the k.sretain/
      k.buf_alloc call dsts flip to the i64 lane — register
      values then travel FULL everywhere (64-bit parks, no
      sxtw, x-reg seats); cross-fn slice args and record-field
      slices are green through it (the nb1 shape). (3) THE
      DUAL-TEST NORMALIZER at the rt boundary — k.sretain/
      srelease accept EITHER form: < 64MiB unsigned is an
      offset (add x27 reconstructs), >= is already full, NULL
      no-ops — because the 4-byte struct-field lanes still
      truncate (the shared wasm layout), and every field read
      crosses sretain (the retain-on-read law) which heals the
      offset back to a full pointer. THE GUARD INVERSION the
      draft shipped was fixed with it (members take the
      refcount path — b.hs OUT to the pool no-op, not b.lo).
      THE PROOFS: tests/ir/native51.rho (the e2e — make/sum/
      drop, exit 42 on the host); tests/ir/native52.rho (the
      negative pin — concat refuses naming k.append through
      the k.* allowlist gate); battery_macho 14/14 (the stub's
      window bytes re-pinned incl. the movk_hw 4GiB ask and
      the add+bic align, nalloc's [x27,#0x800] cell, the
      sretain normalizer's add x0,x0,x27, k.strcat2's named
      refusal, native15's wall MOVED — the kernel un-refusal
      walks it past the k gate to the nprint_str rt miss, the
      new determinism row over native51); native_smoke leg 4
      grew the native51 exec + the native52 refusal + the
      refreshed native15 row. THE SMOKE DEFECT FOUND AND FIXED
      on the way: cli34 asserted anchored rows over the MERGED
      stdout+stderr capture and the interleaving (the native16
      law) split a padded row mid-line nondeterministically —
      the cli18 settle (a stdout-only second run) applied.
      NEXT: N1.1e — the concat family's darwin tail (strcat2/
      append/buf_fill/nmemcpy) + nprint_str (the runtime
      string print — the format verb's string hole), the io
      family, then the registered x26 pool-guard law when the
      printer outgrows whole-string shapes.]
      [CUT N1.1e LANDED 2026-10-14 session 48 (third slice): THE
      CONCAT FAMILY + THE POOL-IN-WINDOW LAW — `"abc" + "def"`,
      greet's runtime concat, and the format verb's SIMPLE HOLES
      (string/int/bool — the whole native15 refusal pin from
      N1.1b's cut 1 now RUNS, rc 42 on the host). THE LAW: literal
      VALUES ride window-relative Consts (32MiB+off) and the
      module head copies the VALUE POOL into [x27+32MiB, +len)
      before anything else runs — the copy lives in the module's
      own Asm (the macho_pool2 label is local to it, the ADR note
      resolves in-builder; the stub stays untouched, its battery
      pins with it). TWO CEILINGS now govern the window: the
      RECONSTRUCTION test (<u 64MiB — window-relative, +x27) and
      the MEMBERSHIP test (<u 32MiB — a counted block; the pool
      copy sits outside it so literal pairs no-op the rc guards
      exactly like linux's below-pool-top law), and nalloc grew
      the 32MiB heap ceiling with a loud exit-8 on overrun. THE
      RT SURFACE: nmemcpy/k.buf_fill/k.strcat2/k.append (the
      linux twins byte-close, the ptr args dual-test normalized —
      literal operands arrive as pool consts, heap lanes as
      offsets or fulls), nprint_str (the mac seat + the
      normalizer — the runtime string print), nprint_i64/u64 and
      their fd-2 twins (the shared emit cores with the syscall
      seat threaded mac — stack-only digits, no bss). THE DRIVER:
      native_lower_pool threads the base (linux 5MiB absolute,
      mac 32MiB window-relative); the rt table pushes the concat
      family for BOTH lanes; the k.* allowlist grows
      strcat2/buf_fill/append. THE TWO-POOL TRUTH: the image tail
      carries macho_pool (the print rewrite's pstrs ordering, the
      ADR law for mac.print) AND macho_pool2 (the lower-pool's
      full first-use ordering — the copy's source); the regions
      are deliberately separate (unifying them means re-mapping
      the print rewrite's Const offsets — registered as debt).
      THE WALLS NOW (all named): string equality (k.strequal —
      native53), the pad/directive family (npad — native28), the
      float lane (the isel row-surface refusal on native17), the
      fmt composites (nb_*). PROOFS: tests/ir/native52.rho (the
      concat + string-hole E2E — prints "abc!", exit 42 on the
      host); tests/ir/native53.rho (the equality wall pin);
      battery_macho 15/15 (the rt row's nalloc/strcat2/npad pins,
      the moved gates row — k.strequal + npad, the holed-printf
      row FLIPPED to a determinism pin, the NEW pool-in-window
      row — the copy loop's strb [x27,x10] bytes + the value
      pool's literal run at the tail); battery_native 98/98
      (linux bytes untouched — the emit cores thread mac=0);
      rho test tests 331/331; both canaries byte-identical;
      native_smoke leg 4 grew the concat/fmt/holed EXEC rows +
      the k.strequal refusal (three former refusal pins flipped
      positive in one cut). NEXT: N1.1f — the pad/directive
      family + the float lane on mac (emit_npad/ndig/bits twins),
      k.strequal, then the io family and the registered x26 law
      retires (the window subsumed it).]
      [CUT N1.1f-1 LANDED 2026-10-14 session 49: K.STREQUAL —
      STRING EQUALITY ON ALL THREE NATIVE SEATS — native53 execs
      rc 42 on the mac host. THE FIND: the wall was never
      mac-only — linux refused the same program at the isel gate
      ("call to 'k.strequal' is outside the module") because NO
      native test had ever exercised string equality; the wasm
      kernel's twin landed on rt_amd64 + rt_emit_pt_arm64 +
      rt_emit_pt_arm64_mac in one cut. THE SHAPE: a LEAF (no
      parks, no nested calls — the caller-saved scratch file is
      free; lens differ -> 0, else bytewise — movzx byte pairs
      on amd64, ldrb pairs on arm64, 1/0 in w0/eax); the mac seat
      runs the dual-test normalizer on BOTH ptr lanes first (the
      reconstruction test < 64MiB -> +x27: the concat result
      arrives full, the pool literal as a 32MiB+off const, a
      truncated field lane as a bare offset). THE LINK LAW:
      wants_streq pushes the fn only when a compare rides — the
      kernel-free images stay byte-identical, every existing
      linux byte pin green untouched. PROOFS: tests/ir/native53
      .rho flipped to the positive E2E (five branches: equal
      content, len mismatch, literal-left, same-len prefix
      mismatch, the empty pair; the wasm lane rc 42 too);
      battery_macho 16/16 (the NEW equality row: the 92-byte rt
      pin with both normalizer cells 8B1B0000/8B1B0042 + the ldrb
      pair + twice-build determinism); battery_native 99/99 (the
      NEW kse row: the movzx/ldrb cells + build-green +
      determinism on both arches); rho test tests 331/331; both
      canaries byte-identical; native_smoke leg 4's equality row
      flipped to an exec row (rc 42). NEXT: N1.1f cut 2 — the
      pad/directive family (npad/ndig/zfill, native28), then the
      float lane and the io family.]
      [CUT N1.1f-2 LANDED 2026-10-14 session 49: THE PAD/
      DIRECTIVE FAMILY ON THE MAC SEAT — native28 (width/align/
      zfill on ints) and native29 (the x/X/o/b base family + the
      mask law) both EXEC on the mac host, every stdout row
      byte-identical to the wasm lane. THE SHAPE: the four
      syscall-bearing arm64 cores (emit_npad/p64z/pbits/pbitsz)
      grew the `mac: i32` seat param — the emit_pi64_arm64
      precedent (linux callers pass 0, their bytes untouched,
      battery_native 99/99 green WITHOUT re-pinning; mac = movz
      x16,#4; movk x16,#0x200,lsl#16 instead of movz x8,#64);
      ndigits_i64/u64 + ndigits_base are pure compute, shared
      as-is. THE NORMALIZER LAW: the pooled runs — npad's spaces
      run (x0), the decimal zfill's zeros run (x2), the base
      zfill's zeros run (x4) — arrive as 32MiB+off window consts
      on mac, so each mac dispatch arm runs the reconstruction
      test at FN ENTRY, before the core parks or reads the run
      (nprint_bits itself rides no pooled ptr — digits build on
      the stack). The parks-before-normalize hazard (pbitsz
      parks x4 at [sp,#0] as its FIRST act) is why the
      normalizers live in the dispatch arms, not the shared
      cores. THE FRAME LAW carried from linux: p64z's 64-byte
      park frame keeps sp 16-aligned; digits (max 20) live above
      the parks. PROOFS: native28 + native29 exec rc 0, stdout
      cmp-identical vs `rho run` (the wasm reference); battery_
      macho 17/17 (the NEW directive row: npad's normalizer cell
      8B1B0000 + the seat cell D2800090, the x2/x4 zero-run
      normalizer cells 8B1B0042/8B1B0084, twice-build
      determinism; the gates row now pins the FLOAT wall —
      native17's isel row-surface refusal "slot_get rides the row
      surface", the first wall that is NOT an rt miss);
      battery_native 99/99 (linux bytes untouched); rho test
      tests 331/331; the self canary byte-identical; native_
      smoke leg 4 grew the native28/29 exec rows (the leg-3
      goldens). NEXT: N1.1f cut 3 — the float lane (the isel row
      surface first, then the F3 rt family), then the io family.]
      [CUT N1.1f-3 LANDED 2026-10-14 session 49: THE FORMAT VERB
      RUNS ON THE MAC HOST — native54 execs rc 42 (every hole
      kind the lane carries: strings, ints with width/align/
      zero, bools, escapes, the empty format, equality and concat
      over the builder's result). THE ROOT CAUSE the cut-2
      bisect found: the "float lane's isel row-surface refusal"
      was NOT about floats at all — format("x") with NO holes
      refused; low_fmt_call_native types k.buf_alloc's dst as a
      Buf2 ROW (vregs_typed + SlotGet-0) while low_make types it
      scalar, and the mac widening's scalar treatment
      (reg_tys[dst] = I64) clobbered the row base so the
      subsequent SlotGet(0) failed slot_row_ok. THE WIDENING LAW
      (ir/model.rho, the fix): a Buf2 ROW dst keeps its row
      surface — only the lane-0 slot widens; a scalar dst flips
      whole to i64. AND the widening grew the builder-ptr list:
      k.append + nb_appi/appu/appb/pads/appbool — their scalar
      I32 dsts are pointer lanes (the len reload derefs [np-8]
      after every append; un-widened they would truncate and
      fault at the reload). THE RT SURFACE: the composites hold
      no syscalls and no pooled ptrs (renders in their own
      frames, "true"/"false" ride immediates, x16/x17 scratch is
      free — no svc inside), so the shared arm64 cores seat
      DIRECTLY on the mac seat (npadb/nsprint stay unported —
      the lower never emits them: npadb was transitional, the
      nsprint twins are demo-IR only). PROOFS: tests/ir/
      native54.rho (the E2E — wasm lane rc 42, the mac host exec
      rc 42 with byte-identical stdout, both linux lanes build);
      battery_macho 18/18 (the NEW format-verb row: nb_appbool's
      't'/'f' immediates D2800E8E/D2800CCE + twice-build
      determinism; the gates row now pins the plain rt miss
      "nflt_sprint" — the float wall is the LAST fmt wall);
      battery_native 99/99 (the widening runs ONLY on the mac
      lane — linux bytes untouched); rho test tests 331/331;
      both canaries byte-identical; native_smoke grew native54 in
      BOTH legs (the leg-3 probe list + goldens, the leg-4 mac
      exec row). NEXT: N1.1f cut 4 — the float rt family
      (nflt_sprint/nflt_sprint_fix/nb_appflt/nflt_print + the
      bn_* kernels), then the io family.]
      [CUT N1.1f-4 LANDED 2026-10-14 session 49: THE FLOAT
      FAMILY RUNS ON THE MAC HOST — native17 (the full float
      suite: the bare {} shortest-roundtrip law, the {:.N}
      exact-expansion half-even law, the width/align/'0'
      directives, the specials, the 309-digit windows, the
      prec-99 cap, BOTH fmt lanes) execs rc 0 with stdout
      byte-identical to the wasm lane. THE SHAPE: the whole
      arm64 float band (the bn_* bignum kernels ~235 lines, the
      two sprint cores ~870, the two composites) holds ZERO
      syscalls and ZERO absolute refs — thirty inter-fn BLs only
      (the bn siblings, k.append, nwrite — all present on the
      mac seat), the renders live in the callers' frames over
      FULL pointers — so every core seats DIRECTLY (dispatch
      arms with rt_m* prefixes, no normalizers, no seat
      threading). The float VALUE rides d0 (the FP seat — the
      isel's arg walk already seats float lanes, proven on
      linux); nb_appflt joined the widening's builder-ptr list
      (its [np-8] len reload); nflt_print's dst is discarded.
      PROOFS: native17 exec rc 0, stdout cmp-identical vs rho
      run; battery_macho 19/19 (the NEW float row: bn_set64's
      str w1,[x0] = B9000001 first cell + twice-build
      determinism; the gates row now pins the IO wall — native42
      names k.io_open through the k.* allowlist gate, the LAST
      named darwin wall); battery_native 99/99 (linux bytes
      untouched); rho test tests 331/331; the self canary
      byte-identical; native_smoke leg 4 grew the native17 exec
      row (the leg-3 goldens: the fix/zfill/center/specials
      rows + the prec-99 length awk + the format-verb float
      row). NEXT: N1.1f cut 5 — the io family (darwin syscall
      numbers write=4/read=3/close=6/open=5 each |0x2000000 in
      x16; io_open = the path-copy loop over the normalized path
      + PLAIN open, no AT_FDCWD, flags 513/0 matching linux
      577's no-trunc semantic; slice_copy = a direct share), and
      with it the N1.1f row closes: every named darwin wall
      down.]
      [CUT N1.1f-5 LANDED 2026-10-14 session 49: THE IO FAMILY
      RUNS ON THE MAC HOST — native42 (the io suite: write/
      rewrite/absent/round-trip over the cross-module `use
      std.io` + the ByteBuf accumulator) execs rc 0 with the
      leg-3 goldens — AND WITH IT THE N1.1f ROW CLOSES: every
      named darwin wall is down (kernel, concat, equality,
      directives, the format verb, floats, io). THE DARWIN
      ERROR LAW (the first exec's catch, TWO defects): (1) a raw
      darwin svc returns x0 = the POSITIVE errno with the C flag
      set — the absent-file open came back fd=2 and a pool-const
      write EFAULTed as n=14, and read_file's n>0 loop read fake
      progress off stderr (fd 2!) until nalloc's exit-8 ceiling;
      every io stub now negates x0 under b.cs (sub x0,xzr,x0 =
      CB0003E0) so the callers' <0 guards see the linux
      convention. (2) the BUF PTR rides the dual-form — a pooled
      literal's window-relative const reaches the kernel as an
      UNMAPPED 32MiB address and EFAULTs; io_write/io_read run
      the reconstruction test on x1 first. THE OPEN LAW: darwin
      open(5) takes the path directly (no AT_FDCWD), the
      stack-copied NUL-terminated path rides the linux twin's
      SP-NEVER-MOVES window (4095+4096 sub pair), flags 513
      (O_WRONLY|O_CREAT — the linux 577's own no-trunc semantic)
      / 0, mode 0644. THE SHARE: k.slice_copy's body became the
      seat-shared emit_kcopy_arm64 (no duplication — the ptr
      args arrive full through the widening, buf_fill's
      normalizer heals the slices); the driver's k.* allowlist
      grew the five io names. PROOFS: native42 exec rc 0 in a
      temp cwd (absent/round-trip rows exact); the minimal fd
      probe (absent fd=-2, present fd=3, a 1-byte pool-const
      write n=1); battery_macho 19/19 (the io row: the close
      stub's seat cell D28000D0 + the negation cell CB0003E0 +
      twice-build determinism; the gates refusal row RETIRED —
      no named wall remains); battery_native 99/99; rho test
      tests 331/331; both canaries byte-identical; native_smoke
      leg 4 grew the native42 exec row (cd $TMP — the suite
      writes rho_io_suite.txt). THE ROW'S REMAINING TAILS
      (registered, not walls): the demo-only twins npadb/
      nsprint_* have no lower-side consumer; the two-pool debt
      (macho_pool vs macho_pool2) from N1.1e stands; the
      registered x26 pool-guard law retires (the window
      subsumed it).]
      [CUT N1.1f-6 LANDED 2026-10-14 session 50: THE FNV HASH
      FAMILY + FIVE LATENT MISCOMPILES. The six k.fnv_* seats
      (bool/i32/i64/f32/f64 scalars + str content bytes — the
      wasm kernel_eq twin) land on all three native seats;
      hashed collections run (native55: Map over EVERY key kind
      incl. the ±0.0 fold, a rehash past the 8-slot table, rc 42
      byte-identical on all four roads; native57: the minimal
      one-Map pin for the battery's interpreter fuel budget).
      The driver's wants_fnv rides the family law (one Map user
      links all six); the mac allowlist grew the names; the str
      twin's mac arm carries the dual-test ptr normalizer
      (add x1,x1,x27 = 0x8B1B0021). THE FIVE CATCHES the first
      execs exposed, all fixed with their own laws: (1) the
      draft's amd64 xor bytes 4C 31 FB decoded `xor rbx, r15`
      (clobbering callee-saved rbx) — the REX.WB law: r11 rides
      the R/M field, 49 31 FB; the draft also never moved acc
      to the RAX return seat. (2) Neg/Not were MISSING from
      both native isels entirely (`-x`/`~x` on a variable
      refused; the folder folds only immediates) — landed on
      both: amd64 mov+F7 /3 and /2 (the new mn_not author),
      arm64 SUB Xd,XZR + MVN (ORN with XZR, AA2003E0); float
      lanes ride x*-1.0 — the EXACT Bin(FMul) literal bridge,
      bit-exact for ±0.0 and NaN signs. (3) THE I32 SIGN LAW:
      Load(I32) zero-extended (LDR W / mov r32) while the
      recorded reg_tys carry the sign — a slice-loaded negative
      i32 compared unequal to its const twin under the 64-bit
      compares (the i32-key Map miss); I32 loads now ride
      LDRSW (0xB9800000) / movsxd (48 63), U32/Bool keep the
      zero-extending forms. (4) THE CHAINED-NEG LAW: the
      interval scan's use whitelist missed Neg/Not operands —
      the allocator retired the source's register between two
      negs (Neg(Neg(x)) read the first neg's result back);
      operand-first seating (Bin's own order) + the interval
      uses landed together on both isels. (5) THE HIGH-BYTE
      SETcc LAW: a no-REX setcc into regs 4..7 names AH/CH/DH/
      BH — docker's amd64 translation layer (Rosetta on arm64
      hosts) MIS-EXECUTES the high-byte SETcc form (sete %dh
      read stale flags; the al-patch binary proved it) — regs
      4..7 now ride a 0x40 REX (sil/dil), the merge32 comment's
      own disease class; regs 0..3 keep the historical bytes.
      ALSO: the isel fallbacks refused NAMELESSLY ("op not in
      the integer slice") — the new ir_op_kind_name (ir/model)
      names the op in both isels' errors (the bisect that paid
      for it). PROOFS: native55/56/57 exec rc 42 on mac +
      amd64-linux + arm64-linux with byte-identical stdout vs
      the wasm lane; battery_native 101/101 (the NEW fnv row:
      the PRIME movabs/ladder + the xor + the LDRB cells; the
      NEW Neg/Not + I32 row: the authors pinned against the
      system assembler + the movsxd/LDRSW cells); battery_macho
      20/20 (the fnv row: twice-build determinism + the PRIME
      ladder + the normalizer add); rho test tests 331/331;
      both canaries byte-identical; native_smoke legs 3+4 grew
      the three exec rows. NEXT: N1.1g — the hash WALKER engine
      (struct/enum keys — HashStep has no native consumer yet)
      and the eq engine's native seat audit; the demo-only
      npadb/nsprint_* twins and the two-pool debt stand.]
      [SEAM LANDED 2026-10-15 session 51: the fnv.rho pure-move
      split — cut 6's registered follow-through (the
      new-surface-in-new-files law). backends/native/fnv.rho
      (281 lines) carries rt_emit_fnv_amd64 (the amd64 family's
      one wire — returns 1 when the name was an fnv kernel, the
      dispatcher position preserved) + emit_fnvs_arm64 +
      emit_fnvstr_arm64; mn_movd_gpr_xmm moved WITH it from
      lib.rho into mn.rho (the mnemonic layer's own — it had
      stayed behind the 9a cut), lib.rho re-exporting per-symbol
      so the facade surface (battery_native's
      backends.native.mn_movd_gpr_xmm import) is unchanged.
      PROOFS the split is inert: battery_native 101/101 (the
      fnv row's exact rt byte pins — the emitters emit identical
      bytes from their new home), battery_macho 20/20 (native57
      twice-build determinism), rho test tests 331/331, BOTH
      canaries byte-identical, fnv.rho + mn.rho fmt-clean.
      lib.rho: 17,142 → 16,915 lines.]
      [THE REF-WIDTH LAW LANDED 2026-10-15 session 51: a
      struct-ref field parks in a 4-BYTE lane — the wasm-shaped
      layout (the checker's Layouts pack refs at 4, wasm32's own
      law), carried into native where it WORKS because the whole
      native heap sits under 4GiB by construction (linux: the bss
      window at 6MiB; mac: the 4GiB-ALIGNED window makes the
      lane hold the OFFSET). The isels' old 8-byte Ref forms broke
      EVERY multi-ref struct: an 8-byte store at a 4-packed
      offset ran past the block into the neighbor's header
      (amd64: a bare Two{a: Kid, b: Kid} SEGFAULTED; the first
      probe crashed INSIDE the first printf), and arm64's imm12
      alignment gate refused the build outright — the surface
      had NO test row, which is exactly why it survived N1.0's
      whole row arc (native14's lone ref at an 8-aligned offset
      worked by luck). THE LAW, three seats: (1) Load(Ref)/
      Store(Ref) ride the 4-BYTE forms — amd64 40 8B/89 (no
      REX.W), arm64 LDR W/STR W — zero-extending into the
      register file where refs live full-width; (2) THE MAC
      RECONSTRUCTION: the mac Load(Ref) runs the dual test
      (k.sretain's own law — < 64MiB → +x27) BEFORE any use (a
      chained field load through an offset faults), and the mac
      k.retain/k.release boundaries normalize on entry (the
      walker's field loads arrive as offsets); (3) the walker
      synthesis loads App/Fn fields as Load(Ref) (the 4-byte
      width, reconstructed on mac) and keeps the Str/Slice
      halves as plain I32 (k.srelease's own dual test). mem_scale
      admits Ref into the 4-byte class (the alignment gate now
      MATCHES the packing). PROOFS: native58 (the E2E: two/three
      -ref structs, refs interleaved with wide scalars, nested
      structs carrying two refs, reassignment over a packed slot,
      a Drop impl through the walker) execs rc 42 on mac +
      amd64-linux + arm64-linux, stdout byte-identical to the
      wasm lane ('sums 33 4 200 4'); the NEW battery row pins
      the exact 4-byte cells both ISAs (mov eax,[rax+20] = 40 8B
      50 14; LDR W1,[X0,#20] = 0xB9401401) and the NEW macho row
      pins the reconstruction add x0,x0,x27 (0x8B160000) +
      twice-build determinism; battery_native 102/102,
      battery_macho 21/21, rho test tests 332/332, both canaries
      byte-identical; native_smoke grew the native58 exec rows
      (leg 3 both arches + the mac leg-4 row). ALSO caught on
      the way: statics (GSet) have no native consumer yet (a
      registered N1.1g-adjacent tail), and the F6 class (the
      amd64 isel's unchecked callee-saved file) stands.]
      [THE CALLEE-SAVED EXCLUSION LAW LANDED 2026-10-15 session
      51: rbx/r12..r15 LEAVE the amd64 isel's reduced file — the
      arm64 isel's own law (its filter always carried
      !callee_saved), the two now agreeing. THE DISEASE: the isel
      emits no prologue saves, and the rt fns park their state in
      those regs unsaved across the calls they make — k.release
      parks the block pointer in rbx across the walker dispatch
      (and k.alloc/buf_alloc park rbx/r12 the same way); a
      high-pressure isel fn seated in rbx clobbered the park and
      the post-walker wrc read faulted or misread. The exec
      repro is nondeterministic (the leftover rbx value happened
      to be readable — the pressure drop hook passed by luck
      both ways), so the LAW's proof is the BYTE pin: the new
      battery row builds an eight-call-result pressure fn
      (548 bytes) and scans the whole image — NO REX-prefixed
      89 /r names rbx (3) or r12..r15 in either field (pre-fix
      the 5th call seated a5 in rbx = 48 89 C3, the 6th/7th in
      r12/r13); the E2E (native59: the pressure drop hook
      through the walker) execs rc 42 on all three seats as the
      standing behavioral guard. COST: the pool drops to six
      caller-saved GPRs (minus the div pair when a divide rides)
      — high-pressure fns spill more; the three drifted 7a/8i
      spill rows re-pinned in the same commit (the slots moved:
      the cmp bool -8 → -32, the both-spilled seat rax → rdx,
      native7b's param store/cmp [rbp-48]/[rbp-128], native7's
      disp32 cell [rbp-0x148]). PROOFS: battery_native 103/103
      (the new row + the three re-pins), battery_macho 21/21,
      rho test tests 331/331, both canaries byte-identical
      (wasm-only, untouched), native_smoke with the native59
      exec rows (both legs). This also unblocks N1.1g's engine
      register plans (the eq/hash engines park their loop state
      in callee-saved regs across the indirect step calls).]
      [CUT N1.1g-1 LANDED 2026-10-15 session 52: THE EQ
      ENGINE'S AMD64 SEAT — struct == on native, the wasm
      kernel_eq twin as hand-asm rt fns (backends/native/eq.rho,
      947 lines, the new-surface-in-new-files law). THE ENGINE:
      the worklist {step, a, b} as 24-byte entries (sp points at
      the last pushed; a run's bottom = entry sp + 24, nested
      runs stack above); the memo an open-addressed table of
      32-byte entries {stamp u64, a, b, color} with a monotonic
      run counter (stale entries read free); grey marks
      in-flight pairs, black settled ones; a SENTINEL entry
      (step 0, the memo entry as its a) pops after every
      descendant settles; a grey re-probe is the CYCLE PANIC —
      the wasm lane's exact stderr line + exit 101 (native61);
      the worklist doubles (copy + re-base), the memo at
      half-full (keeping the current run's and every grey
      entry). REGISTER LAW: helpers clobber only caller-saved
      regs; the engine parks its loop state in rbx/r12..r15
      across the indirect STEP calls (the callee-saved exclusion
      law's own consumers — the isel fns never touch those
      regs). THE SYNTHESIS (driver): native_synth_eqsteps
      rewrites every EqStep op onto its table-id Const (the
      ids ride EQSTEP_BASE 1024 over the walkers' 1..1023, the
      bss table now 2048 slots — the fill's full-address ladder
      replaces the old id*8 add_imm that would truncate past
      511) and synthesizes k.cmp.<n>(a, b) per comparison plan:
      scalar/string checks close blocks into the fail chain,
      CRef slots k.eq_push their child (THE CHILD CLOSURE: a
      plan's recursive children ride the image even when no
      EqStep names them — fixpoint over the added plans), enum
      slots compare the tag then guard each non-empty variant
      into its body (THE AFTER LAW: the block past the enum's
      whole emission — the draft rode the next-slot block and
      looped forever on a mid-plan enum with empty + non-empty
      variants), a trailing push-only tail closes to the rejoin.
      The nalloc cells moved past the engine state blocks
      (+16384..16512 → the cell at 16520/6307968 — also closes
      the old arm64 hazard where +2048 sat INSIDE the table
      region). THE OTHER TWO LAWS this cut carried: (1) THE
      WALK-ACT HOIST (F10): the walker field classification now
      lives in ONE place — Layout.acts (lay.rho's walk_acts_for)
      — and both walker synths (self wasm + self native) replay
      the act list; the draft re-derived it per lane and BOTH
      self lanes released enum-field tag words as refs (boot's
      ty_is_rc guard skips them — a parity drift with no test
      row over it; the Weak case rides with it, the self wasm
      lane never released weak fields at all). (2) THE
      MATERIALIZE ZERO LAW (F11): the amd64 isel's materialized
      integer bools rode xor-then-setcc — the zeroing xor ran
      AFTER the producing cmp and clobbered its flags (every
      materialized int compare was wrong since the isel's
      birth; the float lane's own zero law caught the class for
      ucomiss earlier); setcc then movzx r32, own low byte —
      flag-free (the 7a row re-pinned). THE TWELVE-DEFECT DEBUG
      ARC is the ledger's F9-F12 (development.md): an rt fn
      without an exec row is untested by definition; a law
      re-derived per lane drifts; a flag-safety law must be
      grepped across sibling lanes the same cut; hand-asm needs
      the disassembler in the loop. SEATS: amd64 only — the
      arm64 twin is cut 2 (the dispatcher refuses by name);
      native60 (the E2E: scalars, strings by content, nested
      refs, enum tags + payloads, DAG-shared substructure, the
      90-ref worklist growth, the 100-deep memo doubling) execs
      rc 42 on amd64-linux (stdout 'eq ok'); native61 (the
      cycle panic) execs rc 101 with the wasm lane's line; the
      smoke rows run amd64-only until cut 2. The isel's
      alignment-gate errors now NAME the fn and the width/
      offset (the F12 diagnostics). PROOFS: battery_native
      104/104 (the NEW eq row: the worklist/memo/growth byte
      pins — the sub operand seats, the SIGNED jl, the pop
      order, the sentinel black-mark, the probe budgets — plus
      the three drifted rows re-pinned), battery_macho 21/21,
      rho test tests 331/331, both canaries byte-identical (the
      self wasm lane changed only in the walker acts + the weak
      release — the seed holds no weak walker fields and no
      enum-tag release sites, verified byte-identical), fmt
      legs ride the widened RHO_FUEL (the tree grew past 2^32;
      testrun's CASE_CAP_S 45s under the parallel battery
      load). NEXT: cut 2 — the arm64 twin of the engine, the
      native60/61 rows on all seats; REGISTERED ON THE WAY: the
      arm64 isel REFUSES any materialized struct whose enum
      field carries a wide payload (the payload lane parks at
      tag+4, a 4-mod-8 offset the imm12-scaled STR X/LDR X
      cannot encode — amd64 tolerates unaligned; the E2E rows
      dodge it only because non-escaping structs stay in
      virtual regs) — the unaligned-wide law is its own cut.]
      [THE UNALIGNED-WIDE LAW + THE F32 MEMORY SEAT + THE STAMP
      SEAT LAW LANDED 2026-10-15 session 52: registered while
      verifying the eq engine's E2E rows — three sibling latent
      defects of the same class (the wasm-shaped layout packs
      lanes the native memory forms could not reach), all closed
      in one cut. (1) THE UNALIGNED-WIDE LAW: an enum field with
      a WIDE payload parks the payload lane at tag+4 — a 4-mod-8
      offset the arm64 imm12-scaled STR X/LDR X cannot encode
      (and off/8 TRUNCATES toward the tag word, so the old gate
      was load-bearing, refusing the build). Any MATERIALIZED
      struct of that shape refused on both arm64 seats while
      amd64 ran it (unaligned moves legal there) — the E2E rows
      had dodged it because non-escaping structs stay in virtual
      registers (align3 built, ran 'correctly', and contained
      ZERO Store ops — the dodge that hid the gap). THE LAW: a
      wide access at a misaligned offset LEAs the address into
      an excluded scratch and rides the zero-offset form (plain
      LDR/STR over normal memory is alignment-free); loads LEA
      into x10 (the base consumed by the read-then-write — even
      a base reloaded INTO x10), stores LEA into x11 (the def
      park) BEFORE the value materializes — the value's spill
      reload claims x10, so a late x10 LEA would destroy the
      value's seat (the m1-reassign segfault). imm12 ADD up to
      4095, the movz/movk ladder beyond; the validation gate now
      exempts the wide class from the alignment demand (the
      4/2/1-scale demands stay — their scaled forms are the only
      path). (2) THE F32 MEMORY SEAT: an f32 STRUCT FIELD is a
      4-byte lane — the store paths keyed the width on the
      VALUE's lane, so an f64-lane const (every literal) wrote 8
      bytes through the D forms (amd64: movsd clobbering the
      neighbor lane; arm64: the D form at off/8 truncating), and
      the arm64 f32 LOAD always rode the D form (correct only
      at 8-aligned seats by the low-half luck). The F4 rows had
      covered f32 locals/args, never a field — a field read
      back garbage on BOTH seats (fs1: rc=2 on both). THE LAW:
      a Store(F32) with a D-lane value narrows through the
      excluded scratch (cvtsd2ss xmm14 / FCVT s31) before the
      S-width store; Load(F32) rides movss / LDR St; mem_scale
      admits F32 into the 4-byte class. (3) THE STAMP SEAT LAW:
      the walk-stamp materialized its id into x9 — a base HOMED
      in x9 under pressure was overwritten by the MOVZ and STR
      W9,[x9+8] wrote the id word to ADDRESS id+8 (a stack-
      layout-dependent segfault — passed under gdb, faulted
      direct; native62's ninth ctor was the first fn to seat a
      stamp base in x9). The id now rides x11 (the def park — a
      stamp has no dst); the amd64 twin is immune (the id rides
      a mem-immediate). ALSO closed on the way: THE BOTH-
      SPILLED STORE LAW — sel_opnd reloads every spilled int
      operand through one scratch (arm64 x10 / amd64 r10), so a
      spilled base + spilled value clobbered each other on every
      store; the base now rides the second scratch (x17 / r11)
      when both are spilled (the Bin law's memory twin, both
      isels). PROOFS: native62 (the E2E: i64/f64/string payload
      enums, enum-at-offset, nesting through refs, reassignment
      over the payload lane — the pressure row that caught the
      stamp + both-spilled seats) execs rc 42 on arm64-linux +
      amd64-linux + mac (stdout 'wide ok', both stack layouts);
      native63 (the f32 seat E2E: the 4-mod-8 field, adjacent
      f32s, mutation, nesting, field arithmetic, the f64
      payload twin) execs rc 42 on all four roads (wasm lane
      included, 'f32 seat ok'); battery_native 107/107 (the
      THREE new byte-pin rows: the LEA pair both ISAs, the f32
      narrowing + S-load cells, the stamp seat words; the old
      unaligned-refusal row FLIPPED to the LEA encoding); the
      smoke legs 3+4 grew the native62/63 exec rows (both
      arches + the mac host). NEXT: the eq engine's arm64 twin
      (cut 2) — the rows it needs now build on every seat.]
      [CUT N1.1g-2 LANDED 2026-10-15 session 52: THE EQ
      ENGINE'S ARM64 SEAT — the amd64 twin over the arm64
      mnemonic layer (backends/native/eq_arm64.rho, the
      new-surface-in-new-files law; linux + the darwin seat).
      REGISTER PLAN: the engine parks x19..x25 (the callee-saved
      band the isel's reduced file never touches); the helpers
      use only x0..x17; LR parks at [sp,#-16]! (aapcs64's BL
      does not push). SEAT LAW: linux addresses the state and
      the step table absolutely (movz/movk + 0x600000); mac
      routes both through the parked window base x27 (the state
      at +16384 through movz+add — THE IMM12 CEILING: a bare
      ADD #16384 truncated to #0 and the state landed on the
      walker table's zeros); the trap tail rides ADR + the
      seat's syscall convention (x8=64/93 linux, x16 with the
      0x200 class bits on darwin). THE FIVE DEFECTS the first
      execs exposed, each with its own law: (1) mn_ret is the
      X86 one-byte RET — every arm64 fn desynced 3 bytes behind
      it (the first SIGILL); eqa_ret emits 0xD65F03C0. (2) THE
      STATE RELOAD LAW: x9 is caller-saved and nalloc leaves
      its own cell address in it — memo_grow's stores ran
      through the garbage base (the mbase/mcap corruption, the
      eternal grow loop); every helper reloads its state base
      after every BL. (3) THE EOR CONSTANT: the draft's 0xCB..
      decoded SUB (the disasm showed 'eor x0, x0, x3, ror
      #61' — hand-computed decimals betrayed the encoding
      twice); the mix now rides the verified 0xCA000000. (4)
      THE CLAIM LAYOUT: a@+8/b@+16 — the draft's offset-0
      stores overwrote the stamp, so find never matched a live
      entry (the re-claim runaway; n<=60 settled by luck, n=64's
      first memo grow exposed the loss). (5) THE LR PARK LAW:
      grey and push BL the grow on overflow paths — the
      unparked BL's x30 made their RET re-enter their own tails
      (the duplicate claims, the worklist corruption). PLUS THE
      STRICT BOUND + THE INCLUSIVE COUNT on the worklist: the
      entry needs [new_sp, new_sp+24) inside the region (the
      old start-only check permitted a 24-byte tail past stop,
      into the next nalloc block) and the grow's copy runs
      through the entry at sp ([sbase, sp+24) — the w90 hole at
      offset 2040: the pop of the boundary entry read zeros and
      the sentinel black-marked NULL). REGISTERED: the amd64
      twin's boundary arithmetic carries the same start-only
      bound and exclusive count — its native60/w90 rows stand
      green (the layout absorbed the window); the audit is the
      registered follow-up. PROOFS: native60 execs rc 42 on
      arm64-linux (BOTH stack layouts) + amd64-linux + the mac
      host ('eq ok'); native61 (the cycle panic) rc 101 with
      the wasm lane's line on all three seats; the 30/64/100
      chains, the w90 90-ref burst, and the m1/m2/m3 minimal
      probes all green; battery_native 108/108 (the NEW arm64
      byte-pin row: the LR parks, the state ladder, the EOR
      mix, the claim layout, the strict bound + inclusive
      count); the smoke's native60/61 rows now run BOTH arches
      (the cut-1 amd64-only guard removed) + the mac leg-4
      rows. NEXT: the hash WALKER engine (HashStep has no
      native consumer), the statics (GSet) consumer, the
      npadb/nsprint_* demo twins, the two-pool debt.]
