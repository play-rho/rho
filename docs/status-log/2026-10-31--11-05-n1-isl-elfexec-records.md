# Status log — 2026-10-31 … 11-05: the native register's closed subsections (N1.isl-lane, N1.elf-exec, the elf-exec tail rows)

The N1.x file's CLOSED subsection records, moved verbatim from
[../roadmap/phase-n-native.md](../roadmap/phase-n-native.md)
at the 2026-11-23 cut (the file rode the ~1,000-line protocol
line through the 0.4.0 window): N1.isl-lane (the lane-0 form
law at tree scale — registered 2026-10-31, CUT 2 landed with
its canary green; the live row's own pointers stay in the
phase file), N1.elf-exec (the ELF roads exec again, reds 1-3
CLOSED 2026-11-04/05), and the elf-exec tail's three closed
rows (the amd64 weak-elem defect, the smoke's isel-image legs,
rt.btw's walk crash). The N1.x live row body — the running
slice-pointer narrative — stays whole in the phase file; it
archives when the row closes. The index is
[docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).

### N1.isl-lane (registered 2026-10-31, session 105): the lane-0 form law fires on an i64 shift at tree scale — every native child is born corrupt in the immediate cascade

THE FIND (the C-4 probe's own catch, chased to the instruction):
a freshly minted child miscompiles every u64 constant whose low
32 bits carry the sign — `1152921504606846975` loads as `-1` —
and the corruption SELF-REPRODUCES (a clean wasmtime-lane mint of
the current tree yields a child with the same defect; the ring's
byte laws cannot see it — the corruption is deterministic, so
child-rebuild == child holds). THE SEAT, CORRECTED TWICE (session
105 blamed the fold's spill lanes; session 106's matrix pinned
the flow): the corruption is the child reading a u64 vreg's
LANE/TYPE at lane 0 on THE CONST->BINOP DIRECT FLOW, and it
fires on NINE-LINE fixtures — the "tree-scale pressure" law of
the first registration was wrong (see the matrix). THE TRIGGER
MATRIX (tools/islprobe.sh, every row through the parked child):
`let mut p: u64 = 1152921504606846975;` + `printf(p)` alone —
CORRECT; + any binop on ANOTHER var — CORRECT; + one READ of p
between init and `p = p + 1` — CORRECT (the read HEALS it); but
`p = p >> 32` straight-line — prints sign_extend_32(low32(v)) =
-1 (the fold collapses with dst_ty read as i32: count 32 & 31 =
0, operand masked to low32, wrapped signed — the artifact's main
is a bare `mov x0,#-1`, the whole computation VANISHED);
`p = p * i` with runtime i — -1 (a mul, NOT a shift: the op kind
is irrelevant); the same const feeding a binop inside a loop —
the INITIALIZER materializes as `mov x0,#-1` while the loop's
runtime `lsr x` seat is X-FORM CORRECT (the two shapes name two
seats of one root: the fold's dst_ty read, and the initializer's
materialization lane, both keyed on the same vreg's narrowed
record). THE DISCRIMINATION: the WASMTIME lane (the road that
minted the child) builds the SAME nine-line fixture CORRECTLY
(268435455), and the interpreted road agrees — so the tree's
backend SOURCE decides correctly; the child's OWN MACHINE CODE
(minted at tree scale) misexecutes the decision — the defect is
a deterministic miscompile INSIDE the child, seat among the
const-inline ("the real lowering inlines consts — 8c"), the
lane/type table write (lower's reg_tys push, model.rho's widen
fixpoint), or the lane read feeding load_imm's wrap — the
folds' own arithmetics were each eliminated by disassembly
(try_fold's shifts X-form, wrap_bits' mask `lsl x`, mask_shift,
imm_i64's Val.I64 arm full-width, ty_at a plain table read).
THE CUT-1 INSTRUMENT, LANDED AND SHARPENED (sessions 105-106):
tools/childcanary.sh — the parked child vs the interpreted self
compiler over the TWO-FIXTURE FAMILY (the loop trigger and the
collapse trigger), artifacts byte-compared (the ring cannot see
this class; the interpreted road is the correctness reference);
tools/islprobe.sh carries the trigger matrix (one fixture, one
expected value, the child road alone — seconds per row). RED
TODAY by design — the red-pin law keeps it out of the gate until
it turns green; it wires into the gate in the same commit that
lands CUT 2. THE SEAT, FOUND AT THE INSTRUCTION LEVEL (session
106 cont., the lldb catch — the warm-cache recipe unlocked it:
build the fixture once normally to MINT build/inc, then the
debugged child rides warm-from-cache and NEVER forks its warm
worker — the fork was what killed every earlier lldb flight):
the corruption enters at the ENUM INLINE-ROW COPY — the parked
child's fold_func stages the operand Val's slot words through a
MIXED-WIDTH copy (fold_func+0x1c54..: words B and E full-width
`str x`, words A/C/D/F through `mov w` — the 32-bit truncating
move — with SXTW canonicalization at the read seats), and
IrFunc.emit's own payload packing carries the same class (three
words through `sxtw`+`str w`, the rest full-width). A union
slot shared by an i32 field of one variant and the i64 payload
of another copies at the NARROW lane, truncating the wide
payload — `Val.I64(0x0FFFFFFFFFFFFFFF)` arrives at the fold as
-1, the fold collapses per the (now-consistent) i32 reading,
and the initializer shape materializes the same corrupted value
through load_imm. THE LAW THE SOURCE ALREADY WRITES:
lay.rho elayout_of's per-slot unify takes the MAX lane rank —
the copy emission DISOBEYS it (the per-slot move bakes a
narrower lane than the unified row's). THE CROSS-ROAD SPLIT,
EXPLAINED AT LAST: the wasm road's enums ride memory cells
(copies are whole) — the native road's INLINE LANE ROW copies
per-slot — so the wasmtime lane (wasm backend) builds the
fixture CORRECTLY while the child (native backend) corrupts it,
and the defect is DETERMINISTIC at any scale, not a
register-pressure miscompile (the first registration's
"tree-scale context" law was the phantom; the nine-line matrix
killed it). THE REGISTERED CUT LADDER, RE-RANKED: CUT 1 DONE in
the canary family (the nine-line repro killed the "battery-scale
pressure" requirement — the row IS the canary); CUT 2 THE COPY-
LANE FIX: **LANDED (this session) — THE SEAT, FOUND AND HEALED**:
NOT a native-backend emission seat at all — the corruption's root
is `payload_lane`'s outright refusal of GENERIC-INSTANCE payloads
(lay.rho: "generic … rides H1.20"), while `payload_slots` (the
width consult) always consulted `elayout_of_inst` — so the SLOT
COUNT was right but the per-slot LANE consult errored and
`elayout_of`'s unify dropped the Err silently (`Result.Err(_) =>
{}`): every enum whose payload is an instance — `Option[Option[T]]`,
EVERY `Vec[T].get` ret, the fold's own `Vec[Option[Val]]`
substitution array — unified its payload slots at LANE 0 and the
native slot parks (conv_mov's 32-bit `mov w` at the park, `sxtw`
at the lane-1 read) moved the wide payload words through the
narrow lane: `1152921504606846975` read back `-1`
(sign_extend_32(low32)). The repro ladder that named it: the
child's WASM artifact ALSO printed -1 (the IR itself held the
truncated constant — the fold's sub-array round trip), fmt
printed the literal whole (parse clean), a const-decl and a
let-local arg were whole (only the fold-inlined immediate
corrupted), an instrumented mint (sentinel prints through
lower→fold→subst→isel) caught the flip between the fold's park
and its read-back, `Vec.set$Option[Val]`'s disassembly showed
the 20-byte stride (the width consult working) beside the
truncating park, and `elayout_of_inst`'s own dump printed the
botched row: `Option$Option[V] -> [0 0 0 0]` where the law says
`[0 0 0 1]`. THE FIX: `payload_lane`'s App arm now consults
`elayout_of_inst` for instances (mirroring `payload_slots`' own
law, the closure fallback included). A TREE-LEVEL repro existed
all along (no child needed): `Vec[Option[V]].set/get` with a
u64 payload — boot printed whole, the self-native road printed
-1; the whole trigger matrix (ctor-arg literal, boundary consts,
struct-field seat, join seat, pressure shape) is green on both
roads and pinned by `tests/lang/enum_instance_payload_lane_test.rho`;
the canary family grows CUT 2's own enum-row fixture and the
canary WIRES INTO THE GATE (leg 15b) in the same commit, GREEN
over the re-minted child; INC_VTAG re-keyed
(14557055887599573143); CUT 3 the tree-scale
differential RAN at the landing (session 107) and DID ITS JOB —
IT OPENED A NEW FIND: the child-built grandchild (the child
building the whole tree natively, its first full flight since
c61f27f) DIVERGES from the wasmtime-lane child — 10,221 bytes,
the whole divergence inside the `k.cmp.N` eq-step walker family
(walkers 1–9 reorder wholesale, 11–16 shift; every OTHER symbol
sits at the identical address) — i.e. the walker table's
registration ORDER differs between the two roads. The bounds,
pinned: each road is SELF-DETERMINISTIC (grandchild #1 ==
grandchild #2 across cold/warm/cache states — the divergence is
not store state, and neither mint rode warm rows); the
divergence is TREE-SCALE ONLY (the fixture family builds
byte-identical, correct artifacts on both roads); the child is
functionally whole (the repro family + the ring legs green over
the re-minted child); and the shape names the seat candidates —
the wasm road lowers SEQUENTIALLY (a fork-stub falls back to the
warm-sequential lane) while the CHILD forks real posix_spawn
workers, so the walker-table growth (or the delta merge that
replays it) is order-sensitive across the sequential/forked
boundary somewhere CUT 2C's completion law does not cover (the
struct-walker pre-pass or the forked waves' delta merge). THE
SELF-REPRODUCTION LOOP STAYS OPEN on this row: the root hunt
(the walker registration order under forked lowers) is the next
flight; the differential recipe — child builds the tree
natively (~11 min), `cmp` vs the wasmtime-lane child, `nm`-diff
to localize — is the standing instrument. NOTE the two fixes
that already landed beside it (session 105): the tree's own
bare-literal masks (passes.rho wrap_bits/ShrU, lex's f64 round-up
constants) now ride the annotated `1 as i64 <<` form — unambiguous
under both typers — and `tests/lang/shift_mask_law_test.rho` pins
the language-side law.

**CUT 3 LANDED (session 108, 2026-10-31): the walker-registration
find closed at the layout law — and the differential, re-flown at
the landing, peeled the next layer.** THE ROOT (the registered
find): `cmp_register` seated eq-step layout keys LAZILY at first
use during the lowering, so the table's id order followed the
walk order — and the fork-parallel child (its workers'
registrations replaying in wave order) grew a DIFFERENT table
than the sequential wasm road at tree scale: the 10,221-byte
grandchild divergence, the whole divergence inside the `k.cmp.N`
family. THE FIX (two seats, one law): `assign_layouts`
pre-registers EVERY layout entry into the cmp registry, in the
pre-pass's own deterministic entry order (prelude-then-BFS decls,
source order, then the instance registry) — the walker-id law of
the struct table, applied to the cmp table; and BOTH fork
replays (`par_warm_replay`, the W1 merge) resolve their deltas
against the LIVE TABLE instead of replay-local dedupe vecs — a
delta for a pre-seated key maps to THAT seat and fills its plan
(`cmp_set_plan`), never pushes a second row. The second seat was
the landing flight's own catch: the replays' local dedupe
assumed an empty table at fork (true for walkers — `layout_of`
early-returns on a pre-seated key, so no delta ships — and for
the enum rows; the cmp registry alone re-fires on pre-seated
keys because its `planned` check reads the PLAN, empty at a
pre-seat), so the first flight double-seated every
pre-registered key and the walker synth's block-count refusal
named it (`eq step N block count drift`) — reproduced in SECONDS
on the two-struct probe built `PARK:4` through the child (the
sequential probe stayed green: THE FORK ROAD IS ITS OWN PROBE
SURFACE — inc-pair's PARK:4 columns and leg 16 carry the
standing watch over that seat). The probe that shows the order
law moved: `struct A` (declared first, never compared) beside a
compared `struct B` built `k.cmp.0` pre-fix (first-use table
`[B]`) and `k.cmp.1` post-fix (the entries image `[A, B]`).
PINNED: battery_ir's white-box row (the registry is the entries
image — same length, per-index key agreement, all plans empty
before any fn lowers, decl-order seating, idempotence by key,
the lazy fill surviving) — red pre-fix (10/11), green post-fix
(11/11). THE VERDICT AT TREE SCALE: the fork-built grandchild's
symbol table is now ORDER-IDENTICAL to the wasmtime-lane
child's (every `k.cmp.N` at the same relative order — the
registered find is dead), and the SEQUENTIAL roads are
byte-identical across engines (the wasmtime-lane child == a
park-0 native grandchild, byte-for-byte). THE NEXT LAYER, named
by the same flight and REGISTERED as CUT 4: the park-4
grandchild still differs from the sequential child by +16,384
bytes (4 pages of `__TEXT`) with EVERY function size identical,
every symbol identical in name and order — the whole growth in
UNSYMBOLIZED inter-function regions (gap-diff: +1,380 after
comptime's `parse_set_value`, +1,000 after irgen's
`ext_import_of`, +708 after ckcache's `gi_off_num`, ... sum
+11,884 rounded to pages) — i.e. the fork merge emits/pads more
unnamed code (trampolines, closure bodies, pool padding) at
tree scale; `nm`-diffing cannot see this class (the pre-fix
differential's "every other symbol identical" was blind to it
too — the 10,221-byte attribution lived half in this layer).
The discriminator: park-0 vs park-4 through the child —
byte-identical at fixture and 128KB std scale, divergent only
at tree scale. The wasm road's cmp table now seats every struct
(the native synth emits referenced indices only, the wasm gen
emits the whole table): a never-compared struct costs one
trivial empty-body step fn — measured +57 bytes on the
seed.self canary (25,132 → 25,189, output byte-identical);
boot's own minimal-set law (`emit_cmp_prescan`'s demand seeds +
closure) is the registered follow-up if the size debt ever
wants it. THE DISCIPLINE: INC_VTAG re-keyed (8650258454988812003);
the child re-minted from the fixed tree through the wasmtime
lane (codesign valid), parked at build/ring; tests/canary/
seed.self refreshed (+57B, digest re-pinned); the five tracked .mac-arm64 artifacts re-checked over the new
child — byte-stable under this landing (the fixtures carry no
eq-step seats on the native road, which emits referenced
indices only; the harness-managed bytes stand); childcanary
GREEN whole; inc-pair GREEN whole over the parked child. The differential stays the standing instrument.

**CUT 4 CLOSED-NOT-REPRODUCED (2026-11-01, session 109)** — the
fork merge's unnamed-region growth (+16,384 bytes, every symbol
identical, the growth in unsymbolized inter-function regions)
was re-registered above as the next flight, and the flight has
now flown it three ways at tree scale under CUT 2's staging law
(both roads, one staged path): the PROBE TREE (pool digest and
code len printed at the two build seats — both roads IDENTICAL,
artifacts byte-identical, the fork real by worker-pid evidence),
the PRISTINE HEAD pair (park-0 == the parked child byte-for-byte;
park-4 through it byte-identical), and the IN-REPO arm over the
real stores (park-4 through the parked child: the only drift is
the working tree's own probe block, +1,260 inside
`build_native_os_par` — the differential's positive control).
The store-key fences leave no mixed-road seat (the asm-fragment
key folds the vtag beside the fdig). The growth is NOT a
standing property of the fork road on the standing tree; the
original observation's condition is unidentified (the honest
limit — nothing in three arms reproduces it). The discriminator
is now **tools/parkdiff.sh** (the staging law, the cold columns,
the byte-pair verdict, gap-drift attribution on RED) — the
standing watch over every landing that touches the merge; the
row's next flight is the perf queue's (session 106's re-rank:
the edit cycle's parent-side IR decode), not this hunt.
[Session 110 flew that queue's top two items to landings — I-6
(the warm identity, f6bdb35: the peak −146MiB, the wall honestly
flat) and I-7 (the wave seats, ac5b38c: the edit cycle 92s → 23s
at tree scale, byte-law-proven twice) — with parkdiff GREEN over
each commit; the queue's live head is now the 23s split's two
levers (incremental.md §10: the ck replay's dry+apply
undo-journal, the isel reads' serialization).]

### N1.elf-exec (registered 2026-11-04, session 121; reds 1–3 CLOSED session 122): the ELF roads exec again — and the silent rot the same proof keeps finding

**THE OPEN TAIL — CLOSED same session**: the smoke's 212 green
legs ended at mac65 — the mac-road hash-engine probe (native65,
the x27 BSS seat) segfaulting at rc 139 at clean HEAD. lldb
forensics: k.hash_memo_grow faulted reading [x12] with x12 = a
small int; a git bisect over the 140-revision window (ffd1a97,
the probe's last green, to HEAD) named c61f27f first bad — but
the free-list theory was the bisect's CONFOUND (c61f27f is also
where the run stamp stopped being pointer-shaped): THE ROOT,
found against the wasm twin's keep law (`keep = stamp != 0 &&
(stamp == run || color == grey)` — the entry's word0 is the RUN
STAMP, an integer), is that the arm64 grow parked `x12 = [x6]`
— THE STAMP VALUE — as the old entry's address, then copied
[x12+0..24]; the amd64 twin parks r11 = rsi (the entry ADDRESS,
a mov) and never had the bug. One word cures it (mov x12, x6):
native65 prints `hash ok` rc 42 on the mac host and BOTH linux
roads; native66's cycle panic intact. The wrong-park was LIVE
from the seat's birth (ffd1a97) — the stamp just happened to be
pointer-shaped until c61f27f's era made it a small int, and the
smoke's leg had never been reached in between.

The ret-seats trio's docker exec-proof found EVERY isel-built ELF
image segfaulting at start — pre-existing at HEAD, invisible
because the smoke (not a gate leg) rotted silently red at its own
leg 1 before any image could run. THREE cures landed with the
batch: **(1) the SIB twin** — `mn_mov_mr_r` with base=rsp(r12)
emitted no SIB byte (ModRM rm=100 means SIB follows), so the
entry stub's [rsp] stores ate the next instruction's bytes as the
SIB and wrote through (rax,rcx,2) — every amd64 image died at the
sigaction zero-fill; **(2) the sigaction number** — arm64's
k.sigaction rode syscall 139 (pwrite64 in the asm-generic table);
rt_sigaction is 134, so the trap handler never installed and the
first SIGILL died uncaught (strace: the first syscall after
execve was rt_sigreturn); **(3) the smoke's own rot** —
zz_native_demo's four bare-int vec_of literals inferred i32
against u32 lane fields (the u32 widening of b9e7701), and the
mac image size pin moved 32768 → 49152 (W.weak's rt rows +
N1.d1's symtab tail; the exec still proves 42). After the cures:
exit-only, ret_row_box_test, and weak_none_aggregate_test run
CORRECT under linux/arm64; exit-only and ret_row_box under
linux/amd64; the mac road never regressed. THE THREE STANDING
REDS the same proof registered:

- [x] **the amd64 weak-elem defect — CLOSED same session** (the
  IR dump was the in-repo instrument the forensics needed):
  Vec.push stores `k.wretain(elem)`'s RETURN into the elem slot
  (the retain's result is a moved value), and amd64's wretain
  ZERO ARM was a BARE RET — stale RAX (the previous call's
  return, a heap pointer) rode into the slot and every null elem
  read Some. The fix mirrors k.retain's own zero law (mov eax,0;
  ret — pinned in v5's weak-family row); the arm64 twin returns
  x0 = the arg, correct by its own form. After the cure the full
  weak_none_aggregate fixture runs its six golden rows CORRECT
  on linux/amd64 (mac/arm64/wasm unchanged).
- [x] **the smoke's isel-image legs red past wtprobe — CLOSED
  same session**: the demo images already carried the RW bss
  segment; the fault was the SIB cure's own tail — once the
  entry stub's [rsp] stores were legal, all 51 isel-image exec
  legs went green, and the newly-reached probe-build legs found
  ONE more silent rot: tests/ir/native87.rho read ByteBuf's
  package-private `n` (predates W.0.3.0a; the smoke was its only
  runner and had been red long before) — migrated to the
  published len().
- [x] **rt.btw's walk crash — CLOSED same session, and refined
  to the amd64 half** (arm64's walk was green once the trap
  handler installed): TWO cures — (a) the stub zeroes rbp/x29
  before the entry fall (the PROCESS BASE FRAME — a
  deterministic chain end; arm64 had reached a null terminator
  by entry-register luck; the zero sits OUTSIDE the walkers
  guard — the walkerless fall-through path needs it as much as
  the jmp form); (b) THE ROOT, found by nop-bisect (a
  loop-bypassed binary exiting 101 proved the crash lived in the
  loop body): `mn_mov_r_mr` base=rbp/r13 emitted mod=00+rm=101 —
  RIP-RELATIVE — so the walk's `[r13]` fp read loaded
  `[rip+<the next instruction's bytes>]` and the fp cursor
  chased an image word off the stack (the SIB cure's sibling in
  the mod=00 escape family; mod=01 disp8=0 is the plain form).
  A code-span guard flew between the two and was WITHDRAWN:
  redundant once the disp0 cure landed, and its first-symbol
  bound rode the mac symtab layout wrong — the mac panicbt E2E
  resolved 0 frames under it. After the cures: panic fixtures
  exit 101 with the frame chain on BOTH ELF roads, and the mac
  panicbt resolves its full l11..main chain again; the smoke's
  cli9 legs green.
