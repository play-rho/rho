# Phase W.ulc — the user-level concurrency code window

Registered 2026-11-29 (session 205; the profile row went green
2026-11-23, session 187). This file is the code window's TODO map
— the ladder the surface RFC registered
([`../design/ulc-surface.md`](../design/ulc-surface.md) §"The cut
order"), expanded into cuts with their seats, laws, and tests.
The row this map expands lives in TODO.md (`W.ulc`); the
phase-file law's backlink is this line.
Nothing here starts before its prerequisites row below is green;
every cut is one commit-sized landing with its own tests, and a
cut that cannot finish whole in one landing splits further rather
than skipping.

## Prerequisites — all three seat finds, landed

The profile's own law: *every ulc parking seat rides a working
wake*; the finds were the profile's price of admission and all
three are in the tree:

| find | the find | the landing |
| --- | --- | --- |
| A (P1) | the mac `k.futex_wake` emitted `UL_UNFAIR_LOCK`'s op word while waiters parked in `UL_COMPARE_AND_WAIT`'s — the wake never delivered, every blocked §27-2 wait paid its full 50ms bound | landed: `rt_arm64_mac_sync.rho` emits the class-matching `UL_COMPARE_AND_WAIT \| ULF_WAKE_ALL` word (the 257 immediate; the file's own comment carries the class-must-match-the-wait law and the wrapper's re-check loop) |
| B | the mac spawn table is 64 births per process LIFETIME (slots claim monotonically, join never frees) — the settled law, empirically confirmed; the two missing pins were the over-limit refusal itself and the many-thread fan-out shape | landed: `tests/threads/spawn_slots_limit_test.rho` (the 65th birth refuses by name, exit 101, deterministic by construction) + the spawn leg's must-fail judging carrying the `// exit:`/`// err:` inversion law |
| C | `std.time` refused on the mac native road — the clock anchor rode linux-only svc numbers | landed: `k.clock_get` in `rt_arm64_mac_sync.rho` (libSystem's `clock_gettime_nsec_np` through the module's own stub band; the fold to the caller's timespec pair rides udiv/msub; native158's RFC3339 fixture judges the seat E2E, both docker twins through the same fixture) |

The recycle ROW Find B recorded (clear-at-join + generation bits)
stays what the settled law says it is — a recorded
reconsideration item for the OS-thread spawn table; the ULC handle
law adopts recycling by design (cut 3 below), not as a repair.

## The profile record (the five answers, one line each)

The numbers and their reasoning live in
[`../design/ulc.md`](../design/ulc.md) (measured: a cooperative
switch parking the complete AAPCS64 set is 6.6ns — call-class;
spawn+join through the shipped seats ~94µs; work-stealing
rejected by the profile's own table; a switch is NOT a release
point, a task DEATH is; native fuel answers yield-points-only;
compile lanes stay fork; wasm-threads refuses ulc by name). The
surface's every open point — `Task[T]` generic, the panic and
stack laws, the structured exit, the refusal matrix's mechanism,
the Mailbox/timer seats — is settled in
[`../design/ulc-surface.md`](../design/ulc-surface.md). This file
does not re-argue either; it sequences the work.

## The cut ladder

### CUT 3 — the runner (FIFO, birth/death tails, the exit protocol, recycling handles)

**THE FIRST FLIGHT SUSPENDED 2026-12-01 (session 209, session day
one)**: the runner's kernel family was written whole
(k.task_spawn/yield/join/count/death over the cut-2 switch seat,
the mac lane's window band, the lower's intercept, the
std.task raw surface, the E2E fixture) and flew to ONE named
refusal short of green: the E2E answers `panic: task: the spawn
mark vanished` — the spawn's RESERVED re-find misses its own
mark post-k.alloc, deterministically (5/5 runs), while an lldb
step-trace of the same first iteration reads the mark back as
5 and takes the match. The suspicion set: the allocator's
seed/grow path interacting with the band (the mark's window
page vs the seed fill's reach), or a register the k.alloc
clobbers that the seat trusts. THE SESSION'S ABI LAWS,
discovered the hard way and STANDING for the resume:
- **THE BASE-RELATIVE KERNEL ABI (the mac lane)**: window
  addresses in kernel registers ride 32-bit window OFFSETS;
  every memory access reconstructs with the base
  (`add x1, x27, x0` — rt_wr's own shape). The band sits at
  [x27+0x7EF00000, 0x7F000000) — 1MiB below the heap
  ceiling, demand-zero like every fresh window cell.
- **THE ALLOCATOR'S RETURN = THE ABSOLUTE POINTER** (the big
  class rides whole 64-bit lanes: k.alloc answered
  x27+0x10548 for 256KiB) — k.free takes it back verbatim;
  the size word at [p+12] re-derives the class.
- **THE ENTRY CROSSING = RAW**: fn_sym hands the fn's
  ABSOLUTE code address and the extern crossing passes it
  raw — a code address is not a window pointer; no base
  rides it (the birth park's x30 stores x0 straight).
- **THE WINDOW MAPPING's OWN SPAN VARIES WITH ASLR** (the
  D2e wide-law class live at the plain exec): one
  4GiB+64MiB mmap, x27 aligned up — the usable-from-x27 span
  = 4GiB+64MiB minus the align-up distance; a band at
  +0x7EF00000 is mapped on kind rolls and out on cruel
  ones. THE RESUME'S FIRST QUESTION: is the runner's state
  band in a mapping-provable span, or does it need its own
  mmap (the thread seat's own pattern)?
- **THE BYTE-LADDER CLASS STRUCK THE STREAM ONCE**: the join
  seat's handle mask rode mn_and_r_imm — the AMD64 helper
  (7 bytes) — desyncing the arm64 stream (the next seat's
  label landed mid-word, nm vs the bytes disagreed by 4).
  The masks ride shift pairs (lsl/lsr, the seated helpers)
  until an arm64 AND-immediate encoder lands pinned.
- **THE HARNESS'S INLINE-ASM CLASS** (registered under cut
  2's record, the same session): explicit-register operands
  let the compiler keep its own live values across declared
  clobbers — the parks and calls live in ONE noinline asm
  block fed by one plain pointer operand; a basic
  (operand-less) asm takes no %% escapes; a global read
  only by basic asm gets its stores dead-stripped.

The work product reverted whole (the tree clean, no red
riding); the resume order: the seat bytes re-derived (the
probes' assembler references survive in the session note),
the alloc's seed/grow ABI documented to the line (the mark's
vanish reproduces under a debug seat with the alloc's own
writes traced), THEN the flow re-flies. Nothing here is
guesswork: every law above carries a measured repro.
**THE ALLOCATOR'S SEED/GROW ABI, DOCUMENTED TO THE LINE
(2026-12-01 session 210, the resume order's second act, read
off the standing tree — `rt_arm64_mac.rho`'s nalloc/k.alloc;
the mark-vanish triage table at the end):**
- **The static region** (below the bump): the raw bump head
  `[x27+32896]`, the classes table `[x27+32904, +35*8)` (the
  wasm kernel_base C0..C34 byte-for-byte), the class heads
  `[x27+33184, +35*8)` (33184 = 32904+280) — demand-zero.
- **THE SEED FILL'S EXACT REACH**: the first alloc's seed
  branch writes ONLY the 35-entry classes table
  (`[x27+32904, x27+33184)` — 280 bytes). The heads stay
  zero; every other window cell is untouched by it. The fill
  CANNOT be the mark's clobberer unless the mark sat inside
  those 280 bytes (the handle table must not).
- **THE BUMP LANE**: the block address is `cell+bump`
  (cell = `[x27+32896]`); the seat-baked ceiling constant is
  `0x7EFF8100` (the `0x7F000000` ceiling MINUS the cell
  offset, plus the slack the CELL-OFFSET HALT law demands) —
  the heap stays strictly under the pool band
  `[x27+0x7F000000, +0x80000000)`. The first alloc answers
  `gseed`'s cell (measured `x27+0x10548`); a spawn-time bump
  is nowhere near the runner band at `+0x7EF00000` — the
  band is demand-zero mapped window, reachable only by a
  ~2 GiB bump.
- **THE POP'S SCRUB LAW** (the clobberer class that CAN
  reach): every free-list pop "scrubs the block whole to its
  class size" and zeroes the count/walker words — anything
  the runner parks INSIDE a recycled span dies at the pop.
  The class-span law makes the scrub stay in-span, so a mark
  outside every recycled span is safe from it. The pop's
  validation loop reads `[p+8]` (the `0x7E12D00D` tombstone)
  and `[p+12]` (the class size) before handing memory out.
- **THE SCRATCH SET ACROSS k.alloc**: `x0, x1, x9, x10, x11,
  x12` are kernel scratch; `x13` carries the caller's total
  and `x14` the class size ACROSS the nalloc call — all
  eight are dead for the caller on return. The lock seat
  (`rt_alock_acq`, E2 native cut 3's futex/ulock form) adds
  the syscall lane's `x16-x18` on darwin. A runner seat that
  trusts ANY of these across `k.alloc` is the second
  clobberer class — the triage's first read.
- **THE TRIAGE TABLE** (the vanish's live candidates, in
  the order the resume checks them): (1) the re-find's
  address arithmetic — a trusted-across-alloc scratch in the
  seat's own addressing (the x13/x14 law above) — the
  tracer's first watchpoint settles it (the write hit's
  frame vs the read miss's frame name the seats); (2) a mark
  parked inside a recycled span (the scrub law) — settles by
  the mark cell's address against the classes' spans; (3)
  the seed fill — ELIMINATED by its 280-byte reach unless
  the handle table sat at `[32904, 33184)`; (4) the band's
  mapping under a cruel ASLR roll — the WRITE would fault
  first, so a fault-free vanish eliminates it. The resume's
  tracer run walks this table in order; nothing here is
  guesswork either.
- **THE BAND-SEAT DECISION (2026-12-01 session 210, the
  resume's first question ANSWERED docs-side)**: the far
  band at `[x27+0x7EF00000, 0x7F000000)` is NOT
  mapping-provable and the resumed runner must not seat
  state there. The mapping law (the D2e wide-law class): one
  mmap of 4GiB+64MiB with x27 aligned UP inside it — the
  usable-from-x27 span is the remainder, and the align-up
  distance varies with the ASLR roll, so a ~2GiB offset is
  mapped on kind rolls and out on cruel ones. The PROVABLE
  region is the static x27-cells band the E2 seats already
  reserve: the allocator lock `[x27+33464]`, the thread
  table `[33472, 33992)`, `GCELL_BASE` 33992 — small fixed
  offsets the fresh mmap's zero-fill always covers (the
  align-up distance is page-grained; `x27+34KB` is inside
  every roll). The thread seat's own pattern is the
  precedent: fixed state in the static cells, per-thread
  windows established from the base cell at entry. THE
  RESUME'S DESIGN STEER: the runner's fixed tables (the
  handle table, the ready-queue head, the current-task word,
  the generation bits) ride the static cells past the
  gcells' base (one reservation, the same repayment law the
  lock's seat records); per-task CONTEXT BLOCKS and STACKS
  ride k.alloc (absolute pointers, the heap's own law — the
  class-span law bounds their spans), and the far band
  retires unless a future profile demands multi-MiB stacks
  the heap cannot carry — at which point the own-mmap form
  (the fresh zero-filled mapping the sync module's comment
  names) is the pattern, never a bare offset off x27.
**THE DEBUG SEAT LANDED 2026-12-01 (the same session, the
tools band)**: `tools/ulc_mark_trace.sh` — the watchpoint
tracer, the resume's first step automated: given a binary
and a cell's FILE address (nm's value; lldb rebases at the
stop-at-entry launch), it runs the proven sequence
(launch -s; the WRITE watchpoint; bounded continue+bt
rounds) and reports every write hit's frame IN ORDER — the
clobberer's identity, read from the binary's own symbols.
The self-test (`tools/ulc_mark_trace_test.sh`, 5/5, 4.7s)
proves the mechanics on a synthetic fixture: the victim's
write named first, the clobberer's second, the order law,
the honest hit count, and the refusal shapes. The next
session's resume: rebuild the reverted fixture
(lock-blocked during the ring's flight), run the tracer on
the mark cell, and the writer between the mark and the
miss names itself.

### CUT 2 — the switch seats (arm64 one seat, two OSes; amd64 its own)

**LANDED 2026-12-01 (session 209)** — the seat the runner will
call exists on all three lanes, probe-pinned per the cut's own
acceptance:

- **The seats**: `emit_task_switch_arm64` in
  `rt_arm64_os.rho` (the shared-leaf file — ONE body serves
  arm64-mac and arm64-linux, both dispatchers arm
  `k.task_switch` through it; the switch runs no syscall, so
  no OS-conditional byte exists, proven byte-identical
  mac==linux by the probe) and `emit_task_switch_amd64` in
  `rt_amd64_os.rho` (the SysV park; the resume point rides
  the STACK — SysV parks the return address at [rsp] on
  entry — so the seat parks rsp pointing AT the parked
  return address and the restore's `ret` pops it; no
  separate lr slot and no xmm rows, every xmm caller-saved
  per the D2d thunk's own law). The arm64 park: x19–x28 at
  0..79, fp/lr at 80..95, d8–d15 at 96..159, sp at 160, the
  limit word at 168 — the RFC's 176-byte head; the swap
  moves no limit (a switch runs no check — the exhaustion
  law stays the runtime's per-current-stack read, the
  publish wiring rides the runner cut where the window cell
  exists). Four new mn encoders (mn_str_d_imm/mn_ldr_d_imm,
  mn_mov_x_sp/mn_mov_sp_x), each word pinned against the
  system assembler before landing.
- **The pins**: `battery_ulc.rho` (4 rows, the gate's
  battery_* glob picks it into leg 2b as its own process) —
  the seats' structural words (the arm64 stream's 45
  instructions: the sp park E9 03 00 91, the x30 store, the
  d-lane twins' FD-base words, the sp restore, the ret; the
  amd64 stream's 55 bytes: the no-disp prologue 48 89 1F,
  the rsp park/restore, the C3), the mac==linux
  byte-identity law, and the four new encoders'
  assembler-derived words.
- **The probe** (`tools/ulc_seat_probe.sh`): dumps the seats
  through the compiler's own byte getters (a generated zz
  fixture, written and removed around the leg), byte-compares
  the arm64 seat against the system assembler's fresh
  reference .s whole, then round-trips the EMITTED bytes:
  a sentinel fill parks in task A, switches to B (B writes
  its ran-mark on its own stack), switches back; every
  callee-saved cell reads back, A's rows are word-identical
  across two identical call sites (the re-park law), and the
  task's marker persisted. The cost leg measures ns/switch
  median-of-5 interleaved against the C twin. The amd64 lane
  rides the same harness under docker (linux/amd64 via qemu,
  the smoke's alpine law; the rho-ulc-probe toolchain image
  builds once beside the probe — `--platform linux/amd64` on
  the BUILD too, the first draft's arm64-tagged image was
  the run leg's own find). THE AMD64 ROUNDTRIP'S OWN FIND
  (2026-12-01, the leg's first flight): THIS docker's
  qemu-user refuses anonymous executable pages whole — an
  `mov eax,42; ret` sanity page segfaults under both the
  mprotect RW→RX transition and the /proc/self/mem loader
  write (the kernel only executes loader-mapped .text here).
  The probe now carries the exec-sanity gate IN the amd64
  container leg: the byte-truth still flew binding (the
  emitted amd64 seat byte-matches the linux assembler's
  reference, `bytes-ok`), the roundtrip leg SKIPs with the
  named reason and rides a real linux box (the register's
  own pending-lane convention — the same seat the ELF DWARF
  rows wait on). THE HARNESS'S OWN LESSONS (the inline-asm
  class, registered for every future park-probe): operands
  bound to explicit-register variables got clang keeping its
  own live values in x19–x28 ACROSS declared clobbers — the
  round trip's parks and call now live in ONE noinline asm
  block fed through a single plain pointer operand (an
  operand the template never references is dead and clang
  deletes the feed — the stale-x0 crash); a basic
  (operand-less) asm takes no %% escapes; and a global read
  only by basic asm gets its stores dead-stripped — the
  trampoline's back lane now rides the task's OWN context
  block (offset 176/64), which is the runner's design
  anyway.
- **The numbers** (median-of-5 interleaved, the probe's own
  A/B, the native arm64 lane): the C twin answers 5.7–6.4
  ns/switch (the STP/LDP pair form, 13 instructions); the
  emitted seat answers 7.1–9.5 ns/switch (the
  single-transfer form, 45 instructions — the mn module had
  no pair encoders and the single-transfer encoders' words
  were provable against the assembler without adding the
  byte-ladder surface; the ~2 ns delta is the form's own
  cost, the profile's call-class band either way). The
  runner cut owns any revisit (a pair-form seat if a profile
  ever shows the switch on a wall).

One asm seat per ABI class, not per OS: arm64-mac and arm64-linux
share the PCS parking set (x19–x28, x29/x30 — the dylib thunk's
callee-saved law is the precedent for what a park must carry);
amd64 parks the SysV set. The context block is the task struct's
head: the switch swaps SP + the callee-saved set + the limit word
(the per-task stack law's one limit word, §"The per-task stack").
The seat is probe-pinned: the 6.6ns call-class number re-measured
through the rho-emitted seat (the probe's own method —
`tools/ulc_probe_c.sh`'s switch leg against the emitted twin;
median-of-N interleaved, the same A/B discipline the PERF probes
law down). Tests: the assembly battery rides
`battery_native*.rho`'s conventions (byte-pinned prologues where
the class history demands it — the byte-ladder class struck the
fnv constants and the 1e9 divisor both); a round-trip fixture
parks in task A, switches to B, switches back, and proves every
callee-saved cell and the stack contents byte-identical.

### CUT 3 — the runner: FIFO, birth/death tails, the exit protocol, recycling handles

The scheduler is the profile's DECIDED shape: cooperative,
deterministic, single-runner-per-thread, thread-affine tasks, FIFO
ready queue. The runner loop, the birth tail (first dispatch), the
death tail (the release point — cut 5's table lands its
semantics), and main's return joining in spawn order (the surface
RFC's exit protocol). The handle table recycles at join with
generation bits in the handle word — a stale join on a recycled
slot refuses by name (Find B's lesson adopted by design; the
64-lifetime shape is explicitly not carried over). Tests: the
spawn/join/yield E2E fixture family under the `// concurrent:`
marker law (repeat-run verified by final state — yield-point
determinism makes most ulc fixtures canary-eligible, the profile's
own gift); the stale-join refusal, the join-once law (a second
join refuses), the exhaustion refusal (a LIVE-tasks refusal, never
a lifetime cap).

**CUT 3 LANDED (2026-12-05, session 217 — the resume; the first
flight's refusal named, fixed, and flown green)**: the runner family
re-derived whole per the resume order — the five kernels
(k.task_spawn/yield/join/count/death) over the cut-2 switch seat,
carved into `backends/native/rt_arm64_mac_ulc.rho` (the file-size
law's repayment; the dispatch arms stay beside the mac seed), the
FIXED band seated per the band-seat DECISION:
`[x27+33992, 33992+3136)` one reservation past the thread table's
claim word, `GCELL_BASE` moved to 37128 (the lock's repayment law
again — the mark and the tables sit outside the seed fill's 280-byte
reach and outside every allocator class span by construction),
per-task CONTEXT BLOCKS (k.alloc(176)) and STACKS (k.alloc(16368))
as absolute pointers, the spawn mark's RESERVED canary, the lower's
task-anchor intercept (`ir/lowcallsite.rho` — mac native road; the
other native roads refuse by name; wasm lowers the plain bodies),
the `std.task` raw surface, and the E2E family.
**THE MARK-VANISH NAMED BY THE TRACER** (`tools/ulc_mark_trace.sh`
on the mark cell — the window cell has no nm symbol, so the load
address came from the deterministic lldb-disabled-ASLR x27,
3/3 identical launches, + the band offset): two write hits, both
the spawn seat's own store, ZERO intervening writers; at the vanish
the true cell held 5 while the re-find's address register read
`x27+ULC_LIVE` — **triage row 1** (a trusted-across-k.alloc scratch
in the seat's own addressing; the x13/x14 dead-scratch law live),
reading the live-count word instead of the mark. The fix is the
base-relative kernel ABI's own law: every access reconstructs with
the base; the magic rides x12 (x11 feeds the handle). FOUR MORE
scratch-class defects fell out of the flight and were fixed with it:
the row-ladder helper's x9/x48 collision, the birth x27 seed's row
offset (`[x13]` → `[x13,#64]` — a zero birth x27 faults the body's
first window access), the yield publishing the new head instead of
the popped slot as CURSLOT, and the join trusting x11 across its
yield bl (now re-derived from the parked handle each pass).
**THE REAP LAW** (documented at the ULC_REAP seat): deaths strictly
serialize in a single-runner FIFO — only the current task runs and a
death runs to its switch — so at most one ctx is ever pending reap,
drained by the next death; the pending block is never pushed to a
free list (no pop can hand it out mid-wait); the only residue is the
final death's ctx at process exit, one unreferenced 192-byte block
that dies with the window. **THE NUMBERS**: the E2E answers
`ulc ok 66` byte-stable 30/30 runs; the registered refusal family
flies whole — the recycling proof (same slot re-claimed, generation
+2, two lifetime spawns through one slot — the LIVE-tasks cap's own
witness, no lifetime cap exists), the stale-join refusal by
generation (`task: stale join (the handle's generation is gone)`),
the join-once law (the second join rides the same stale arm), the
exhaustion refusal (`task: the live task table is full (64)` — a
LIVE-tasks refusal, never a lifetime cap) and the death-outside-a-task
honesty backstop (main calling `std.task.death` with no current task —
`ulc_death_outside.rho`, forceable, the catalog row's anchor) — six
fixtures, five
byte-stable runs each under `tools/ulc_e2e_fly.sh` (boot-driven
builds through `zz_ulc_e2e_build.rho`, the machos reassembled and
executed natively); every fixture carries the `// concurrent: true`
marker. battery_ulc grows 5 → 6 rows (the four cut-2 seat pins
untouched-green; the new row builds the whole family in-process and
pins each artifact's own pool texts — a fixture that lost its
refusal wiring names itself) and rides gate leg 2b, whose wave now
ends with the fly (cap 300). Suite 764/764; fmt fixpoints on all
touched files. **THE NAMED REMAINDER** (the ladder's next cells):
cut 4's `Task[T]`/panic/stack laws, cut 7's spec rows; the
selfcli cache re-mints per the staleness law on the next self-road
consumer.

**THE AMD64/LINUX LANE LANDS (2026-12-05, session 218 — the
remainder's first cell closed)**: the five kernels re-derived for
the SysV road in `backends/native/rt_amd64_ulc.rho` (547 lines,
twinned against the mac file — the band offsets are THAT file's
own consts, `GCELL_BASE` untouched; the addressing is the road's:
BSS_BASE 0x600000 + offset, every access a fresh imm32 load, the
re-find law's absolute form). THE BAND SEAT IS PROVABLE HERE: the
bump's cell seeds gcells at 37128, so the first heap block lands
at 70024+gbytes — the band [33992, 37128) rides ~33KB below it in
demand-zero bss no allocator class can reach (the linux bump never
reuses; the spawn mark's canary cannot be clobbered). THE ABI
DIFFERENCES NAMED AT THE SEAT: SysV parks the resume ON THE STACK
(the synthetic return slot carries fn_sym's raw entry — the birth
ctx seeds ONE row, the parked SP = top−16, the body enters at
rsp ≡ 8, every nested call lands aligned) and there is NO window
base register — the mac lane's x27 twins all became imm32 cells.
The scratch/dead-across table re-derived (the sharp difference:
only rax/rcx/rdx/rsi/rdi die across k.alloc here — but the LAW
stands, every band address re-derives fresh), the call-frame law
(≡8 entry, the prologue reaches ≡0, calls naked), the join's
parked-handle stack slot (the mac x11 law's amd64 twin), the
reap/death tail whole (k.free the honest no-op, the shape kept).
THE LOWER'S ROAD GATE: `road == 3 || road == 1` (the arm64-linux
road refuses by name — the runner joins it with its own cut, the
refusal text names the landed lanes). TWO ENCODER SEATS: the IMM32
imul form `mn_imul_r64_imm` (the row ladder; the imm8 form would
silently wrap) and THE LATENT SIB FIX — `mn_mov_r_mr`'s rm=100
arm never emitted its SIB byte (the load twin of the store's H3
cut-7c fix; the next instruction's bytes were eaten as the SIB —
latent since the form was written, first hit by the kernels'
[rsp] scratch reads, pinned at `48 8B 04 24`). THE JUDGMENT:
battery_ulc 6 → 9 rows (the family's structural pins at the symtab
anchor + the E2E's byte-identical double-build + the arm64 road's
named refusal); the fly builds the six amd64 artifacts through the
vehicle and judges them AT BUILD LEVEL always (ELF magic,
EM_X86_64, the pool texts byte-pinned) and EXECUTES them when a
warm linux/amd64 lane exists (cold SKIPs by the probe's
convention — the exec law is the tier-2 smoke's
`native_smoke_dlnx.sh` ulc leg: rc + stdout + the named refusal
texts per fixture); the mac streams' bytes and order unchanged.
THE SCRATCH FILE LAW HELD: the session's probe file
(`zz_bnv2_probe.rho`) left the tree before the commit; the empty
stub test row the lane's first draft carried was removed — the
arm64 refusal row stands alone and pins the refusal text. **THE
EXEC LANE FLEW AT THE LANDING AND CAUGHT A REAL RUNTIME DEFECT**
(the build-level pins' own blind spot, the mac lane's first-flight
class again): the birth SP seed stored `top` where the switch's
resume rets THROUGH the parked row (`rsp = [ctx+48]; ret` pops
`[rsp]`) — every byte pin passed and the first exec SEGV'd, the
ret reading demand-zero `[top]` and jumping to 0. The heal is the
seed's `-16` (`lea rsi,[rdx-16]; mov [ctx+48],rsi` — the row must
name the qword the entry rides), re-pinned at
`48 8D 72 F0` + `48 89 71 30` (spawn grows +4 B; the family
total stays 2152 — the extractor's pad-to-8 tail absorbs it).
Green-after:
the fly's exec lane 5/5 byte-stable on ALL SIX fixtures on BOTH
roads (mac native + amd64 under docker/qemu, rc + stdout + the
named refusal texts), `ulc ok 66` answering on the SysV lane —
the tier-2 smoke's ulc leg owns the standing release-time exec.

### CUT 4 — the `Task[T]` surface

`task.spawn/join/yield/count` with `Task[T]` generic (results ride
the join — the RFC's type rows), the panic law (printed at the
death, surfaced at the join as the task's result), the
`RHO_TASK_STACK`/`RHO_TASK_FUEL` knobs (test seats in testrun's
precedent shape). Tests: the result plumb both directions (a task
returning a value, a task panicking), the count seat's honesty
under nested spawns, the stack-overflow law (one limit word per
task, the host's own page-guard class).

**THE EXECUTED DESIGN (registered 2026-12-05, docs-first off the
RFC's decided rows and cut 3's landed kernels; the code follows in
its own commit):**

- **The surface**: `Task[T]` is a struct wrapping the handle word
  (`std.task`'s own type, one field). `task.spawn_t[T](f: fn() ->
  T) -> Task[T]` mints the closure pair's plain entry (the RFC's
  "+1-move carrier law": the +1 the mint pays is the +1 the
  join's move consumes) — the generic fn's monomorphized entry
  crosses `fn_sym` whole; `Task.join(t) -> T` joins ONCE and
  moves the result out. `task.yield()`/`task.count()` keep their
  raw faces. The cut-3 raw surface (`task_spawn/join/death` over
  i64 words) STAYS — it is the kernels' own ABI, not a second
  user surface.
- **The result cell**: the row's exit lane (+16) carries a
  k.alloc'd slot for T (`i64`-shaped T may ride the lane raw —
  the boxed form is the only shape this cut lands, one law both
  roads); the task body's RETURN is the death tail's write
  (`*slot = result` then `task_death(flag)`), the join moves the
  slot out and frees it. The task body for `spawn_t` is a minted
  wrapper fn (the closure call + the death write), the same mint
  shape the closure pair already has.
- **The panic law**: the row's state lane gains DEAD-PANICKED
  (state 4) beside DEAD (2) — the task body's panic prints its
  own frame chain at the death (the trampoline's fp = 0, the
  walker's task-root stop — cut 3's shape) and the death tail
  marks the row; `Task.join` on a DEAD-PANICKED row panics at the
  join seat — `panic: task: joined a panicked task`, exit 101,
  the join site's frame in the print, the runner continuing.
  Deterministic, defined, no catch (the RFC's own wording).
- **The stack law**: cut 3's ctx already carries the limit word
  (+56) — cut 4 wires the SWITCH to publish the incoming task's
  limit into the runner's current-limit cell (the mac lane's
  window, the amd64 lane's absolute cell), so the runtime's
  exhaustion check reads the CURRENT task's limit by one
  indirection; main's limit seeds at the runner's start. Overflow
  inside a task is the catalog's own `panic: stack overflow` with
  the task's frame chain; the death tail cannot run past a blown
  stack (the runner reclaims; the blown-stack exception is the
  RC table's registered fallback). `RHO_TASK_STACK` rides the
  startup init seat (the module's own `__init_offsets` face
  reads env once and writes the band's stack-size cell — the
  kernels read the cell at every spawn; unset keeps the default),
  `RHO_TASK_FUEL` the testrun precedent's fuel seat.
- **The band deltas**: the row gains the result-slot lane (+40 in
  the handle table's 48-byte rows — the next lane beside next) or
  the slot rides the ctx; the spawn kernel writes it, the death
  kernel writes `*slot`, the join kernel moves + frees. Both
  lanes (mac + amd64) land in the same commit, byte pins
  re-derived, the fly's family extended by the result fixture and
  the panicked-join fixture (the RFC's three-shape family).

**THE CODE LANDS (2026-12-06, session 220 — the typed face whole
on both native roads, one uncommitted landing reviewed docs-side
with every delta from the registered design named where the
checker or the road taught it)**: the seats are the lower's typed
intercept beside the raw five (`ir/lowcallsite.rho` — the two
mint fns at the file tail), `std/task/lib.rho`'s typed face, the
kernels' cut-4 deltas in `rt_arm64_mac_ulc.rho` +
`rt_amd64_ulc.rho`, the panic family in `rt_arm64_os.rho` +
`rt_amd64_os.rho` + `rt_amd64_bt.rho`, and the three new catalog
rows in BOTH catalogs (`docs/panics.md` + spec §3) with
`tools/panic_cov.py`'s allow entries riding the same tree.
**THE FACE SHAPE DELTA**: the register wrote `Task.join(t) -> T`
— the associated-generic face — and the rho checker refuses it:
the associated pick fits its owner vars SHALLOWLY (a Var nested
in the param's App never fits — callty's afits walk) where the C
mirror unifies deep and accepts; the landed face is the FREE
generic fn `task_join_t[T](t: Task[T]) -> T` — the vec_of law's
own shape — while `Task[T]` itself lands exactly as registered
(the one-field struct over the handle word). **THE RESULT SHAPE
DELTA**: the register wrote "the boxed form is the only shape
this cut lands"; the landing seats the slot as RAW BYTES packed
lane-wise (8-byte and 4-byte lanes — the unbox walk's own
arithmetic, no LHDR) for the ret-seats' simple rows, and the wide
rows the native roads would unbox REFUSE BY NAME this cut (the
ret-seats hole is cut 5's row); `spawn_t` takes `fn() -> T`
returning a value (the unit task rides the raw surface).
**THE TAG LAW**: the minted wrapper crosses the raw `k.task_spawn`
kernel tagged — the mac road tags bit 0 (arm64 entries
4-aligned, a plain entry is even), the linux/amd64 road tags
BIT 63 (byte-aligned entries are often odd; the shift pair
untags) — one kernel serving both faces. **THE PANIC LAW**:
`rt.panic` gains the task lane on BOTH roads (the
ULC_CUR/ULC_CURSLOT in-task reads; `rt.btw`'s no-exit flag —
parks at [sp+40]/[rsp+48], returns past the walk; the indirect
death through the ULC_DEATHV parked entry — the panic walk lives
in every module, the death kernel only in the runner-carrying
ones); the row reads DEAD-PANICKED and the typed join refuses
`task: joined a panicked task` at the join site (exit 101 on the
classic lane). **THE STACK LAW**: the switch PUBLISHES the
incoming task's limit into the current-limit cell on both lanes
(arm64 x27+ULC_LIMIT; amd64 the absolute ULC_AMD64_LIMIT seat);
the yield's entry checks read it (exhaustion trips `stack
overflow`, the catalog's own row) and burn RHO_TASK_FUEL;
`RHO_TASK_STACK` rides the init seat's env scan. **THE BAND**:
ULC_RESERVE 3136 → 3168 — four cells ride the table's tail
(ULC_LIMIT 37128, ULC_STKSZ 37136, ULC_FUEL 37144, ULC_DEATHV
37152; GCELL_BASE 37128 → 37160, synth's derivation whole).
**THE LOWER**: `low_task_spawn_t` mints the wrapper fn
(`k.taskw$<fn>$<n>`, deterministic — the byte-stable answer law)
over the closure pair, allocs the result slot + the 32-byte
carrier (wrap@+16 entry@+24 env@+32 slot@+40 — the slot lane
rides the carrier as I64-RAW, the window-offset truncation hazard
named in the code), tags the spawn, answers `Task[T]{h}`;
`low_task_join_t` decodes the panic bit (And 1), traps at the
seat, moves the lanes out, frees the slot. **THE E2E FAMILY**:
the fly grows six → eight → (in this landing) TEN fixtures —
`ulc_result` + `ulc_panic_join` landed with the code, `nest`
(nested spawns + the count seat's honesty) + `ovf` (the live
stack-overflow run) completing the register's test list; the
fly's first ten-fixture flight flew this landing's tree — five
byte-stable runs each on the mac lane AND the warm docker
linux/amd64 lane (the amd64 exec leg green on the pair, not just
build-judged); battery_ulc 10/10 (the new cut-4 row pins the
typed image's words and the typed build's byte-identical
double-build).
**THE P8 DEBT CLOSED**: battery_native_v6's session-75b row
re-pins measured (amd64 1087 → 1279 (+192), arm64 1007 → 1167
(+160) — the module panic walk's task lane rides every module;
the fn's own seats byte-identical at their old offsets), and the
row's shape heals (each isel now builds a FRESH fn through
`swp75b_func()` — the shared-fn value let the first isel's
in-place IR passes alias into the second's input and measure the
mutation, not its own law).

### CUT 5 — the RC interaction + the refusal matrix

The profile's RC table lands in code: a switch point releases
NOTHING, a task DEATH releases the task's own frame (the release
table's rows pinned by differential counts — `RHO_CALL_PROFILE`'s
k.release census over a yield-heavy vs a death-heavy fixture, the
delta pinned). The refusal matrix rides the checker's task-body
reach walk: every §27-2 blocking seat (`wait`, `Mutex.with`,
`Channel.recv`) reachable from a task body refuses AT BUILD (the
capability interlock's shape — the named refusal beats the hang).
Tests: the reach walk's fixture family (direct call, through a
helper fn, through a closure — the call-graph law's own shapes;
the refusal text byte-same on both compilers where the checker is
shared, boot's own seat if the walk lands there first — one text,
both roads, the B-batch's two-consumer law).

**THE RC TABLE'S DIFFERENTIAL COUNTS (2026-12-06, session 220 —
the cut's probe-first half; the refusal matrix's own record rides
another landing)**: the register's named instrument cannot count
this lane, and the probe records that before measuring anything —
`RHO_CALL_PROFILE` is boot/src/interp.c's interpreted-execution
seat (one increment per CALL/CALL_INDIRECT per callee while the C
interpreter walks wasm), and the runner exists only in NATIVE
machos the interpreter cannot execute (the task anchors lower only
on the mac/amd64 roads; the wasm/plain bodies are inert), so no
interp census can see a runner artifact's k.release; the P8
lever-1 probe's instruments are dead here too (the WAT-patch A/Bs
are wasm-only, the perfmap is wasmtime-only — neither exists on a
macho). THE CHOSEN INSTRUMENT, a two-legged census the probe owns
end to end: (i) the STATIC bl census (tools/probe-ulcrc/census.py)
— parse each artifact's LC_SYMTAB + `__text`, decode every arm64
BL word (the fixed 4-byte form; exact, no instruction-stream
ambiguity), count caller→kernel edges: a kernel with zero
bl-to-release rows executes ZERO releases per event, whatever the
dynamic mix; (ii) `sample` leaf windows over the two live fixtures
with the PCs self-symbolized against each artifact's own symtab —
this host's OS symbolicator returns cross-fixture stale names for
these machos (every runner artifact of a size class shares one
symbolication-cache key and the gate's fly flights poisoned it;
the samples' PCs and tree counts are truthful, the names are not —
the probe's own find). THE FIXTURES (the probe's own family, the
standing vehicle pattern reduced to two mac rows —
libs/compiler/zz_probe_ulcrc_build.rho; the vehicle and the fly
untouched, the names not added to either; fixtures beside the fly
family because the runner's only build lane, boot's in-process
`driver.build_native_mac`, resolves module deps from the source
path's root and a tools/-rooted vehicle cannot resolve the driver
package): ulc_rcy_yield — the RAW face, ONE task whose body loops
N=100000 cooperative points (task_yield between 35000-step RC-free
LCG pads — register arithmetic, no heap object, so no
retain/release can ride the loop; the pad only stretches the wall
into the window), main joins once (~2e5 switch executions, 1
birth, 1 death); ulc_rcy_death — the TYPED face, N=2000
spawn_t/task_join_t cycles (2000 births + 2000 deaths: ctx +
stack + slot + carrier each), the body answering through the
capture-free static pattern ulc_nest proves — THE CAPTURE FIND,
recorded not ridden: the task-text's closure form (`return i`)
refuses at check ("cannot capture the mut value binding"), and the
immutable-copy form SEGFAULTS (rc 139 on one immutable i64
capture — the mint's env lane has never flown with a live env;
the fly's ten closures are all capture-free), so the typed mint's
capture lane is the probe's defect find — THE HEAL lands in the
same tree below. Both
fixtures byte-stable x3 ("ulc rcy yield ok 100000
-488977355733140735", 3.1-3.4 s; "ulc rcy death ok
6194191450558062744", ~3.3 s). THE COUNTS, exact — rows × events,
not estimates: k.task_yield's body is the single switch bl
(k.task_switch's tail) and k.task_switch carries ZERO bl rows of
any kind, so A SWITCH RELEASES NOTHING — rate exactly 0 per
switch, the battery_ulc 196-byte switch pin's no-bl law named
from the other side; A TYPED DEATH RELEASES THE TASK'S OWN FRAME —
the minted wrapper `k.taskw$…` carries k.release ×2 (the
env+carrier pair, the null-env zero-guard making the call a no-op
when the closure captures nothing, the CALL still paid) then
tails into k.task_death, whose body frees the dying stack and
reaps the previous dead ctx (k.free ×2); the join site moves the
slot lane out with k.release ×1 on main's side — per cycle 3
release-class calls + 2 frees, per 2000-cycle run 6000 k.release
+ 4000 k.free against the births' 10000 k.alloc (spawn kernel ×3:
ctx + stack + trampoline seed; spawn site ×2: result slot +
carrier) + 4000 k.retain (the +1 moves); the yield artifact's
whole-text release rows = 1 (k.srelease's own tail — never
executed on the loop path). THE DYNAMIC LEG, honest about its
resolution: at the pads that seat both runs in the ~3-6 s band the
per-death kernels hold ~0.4% of wall and sit under the sampler's
≥5-sample display fold, so the leaf census corroborates the QUIET
leg only — 0 release/retain/free/alloc-family leaf samples in
~15.5k sampled leaves across six windows (the pads hold ~100% of
every window; the one switch-family leaf, k.task_join, appears in
the yield windows), and the physical footprints stay FLAT across
the runs (928-960K yield, 1200-1248K death — 2000
ctx+stack+slot+carrier cycles recycle inside a constant
footprint; a per-death leak would climb with the cycles); no
per-death leaf counts are reported because the instrument cannot
resolve them at honest pads — the census rows above ARE the
per-death release table. THE PROBE'S HOME: tools/probe-ulcrc/
(assemble.py reassembles the machos from the vehicle's
decimal-line stream, census.py counts the rows, measure.sh flies
build → assemble → stability ×3 → sample windows ×3 → census end
to end, re-runnable: `sh tools/probe-ulcrc/measure.sh [ROOT]`;
today's flight rode a clean HEAD worktree because
ir/lowcallsite.rho carried the concurrent refusal-matrix work's
in-flight edits — the vehicle graph checks against HEAD only).

**THE REFUSAL MATRIX + THE THREE HEALS + THE COVERAGE FAMILY
(2026-12-06, session 220 — the cut's code half and the coverage
sweep that made the env levers honest)**: THE WALK — the task
anchors' gate grows a reach walk over the body's AST (a worklist
BFS: every same-module non-generic free-fn call expands through
`syms_of(ck, ck.cur_mod)` — the call lane's own route; nested
closures join the worklist; a visited set keyed by body span folds
cycles; kind-agnostic descent over every Node payload), riding
BOTH intercepts — the typed spawn's closure expr and the raw
`task_spawn`'s `intrinsics.native.fn_sym(body)` argument (intrinsic
62, bare-path arg) — and refuses at build when any seat in the
blocking table is reachable: `Mutex.with`, `RwLock.read`,
`RwLock.write`, `Channel.send`, `Channel.recv`, `Atomic.wait`
(intrinsic 59, scope-free). THE SEAT SET WAS CLASSIFIED, NOT
ASSUMED: the hypothesis that Channel.send answers a bool on full
is FALSE for this code — the bool answers CLOSED; on a full ring
it spins its 64 budget then parks on the slot's sequence word, so
it seats beside recv. THE TEXT, one stable string (the seat
spliced): `the task body reaches <seat> — a blocking seat would
hang the single cooperative runner (the capability interlock);
the yield surfaces are the task's only waits`; name-based match
with a veto — only a receiver resolving CLEANLY to a non-seat
`Ty.App` owner stands down; an unresolvable receiver keeps the
seat. THE ALIVE-BAND LAW (named in the walk's header, not
hidden): P8 lever 4 frees every fn's AST body the moment its own
lower completes (rho structs alias), so the walk verifies the
bodies still alive at the gate — spawned closures (the typed
face's canonical shape) and fns declared after the spawner — and
a released body lowers unverified rather than falsely refusing;
early-declared bodies riding released is the registered hole, a
future row. Boot's C native verb refuses the whole ULC family by
name already, so the register's both-compilers clause holds
through the wholesale refusal; boot/src untouched. THE FIXTURES:
six single-seat shapes (direct Mutex.with, helper-mediated, nested
closure → Channel.recv, helper→helper → RwLock.write, the raw
fn_sym body → Atomic.wait with the body declared after main per
the alive band, and the negative control ulc_blk_ok) — the five
refusal shapes battery-pinned on their Err texts, the negative
control joined the fly as the 11th fixture (a positive control
proving the walk's non-overreach every flight); battery_ulc 11/11.
THE THREE HEALS the coverage sweep forced (each found by driving
the seat live): (1) THE CAPTURE SEGV — the immutable-copy
capture's rc 139 diagnosed in the mint: the pair rebuild parked
the env (a Ref lane) through the generic SlotSet park whose sxtw
passes the 32-bit view and drops the base rebase, the carrier's
env cell was stored IrTy.Ref (a 32-bit store truncating the
absolute heap pointer), and CallFn handed the env as a phantom
declared arg (the box rides param 0 implicitly; declared args
start at x1) — the heal: the env cell rides I64-RAW beside the
+40 slot lane's own law, CallFn args default; "ulc t2 env 42"
green 5/5. (2) THE MAC ENV SCAN'S LADDER — the movk carried 0x7EF
building 0x07EFFFF8, a dead demand-zero cell one nibble-class
below the entry stub's 0x7EFFFFF8 capture seat: the scan walked
nothing and BOTH levers (RHO_TASK_STACK, RHO_TASK_FUEL) kept
their defaults silently, every build, from the seat's landing —
movk 32511. (3) THE SCAN'S RADIX — the decimal parse's madd rode
the DIGIT as multiplier and xzr as addend: every value parsed to
0 and the bounds rejected everything, the levers dead a second
way; the heal holds 10 in a register (the amd64 twin's imul-10
shape — checked, correct there). LIVE PROOFS: `RHO_TASK_FUEL=1`
trips `panic: task: the task fuel is spent` rc 101 byte-stable
5/5 (the catalog's env-lever row now has its forceable flight);
`RHO_TASK_STACK=1024` provably sizes the birth stack (the armed
overflow's frame chain 29 lines vs 72 at default — measurement
evidence, the pinned row is the ovf stability law). THE COVERAGE
FAMILY (the survey's gaps healed): battery_ulc 15/15 (the typed
road-gate twin on linux/arm64 asserting the shared gate text; the
typed lower's refusal lanes pinned — unit body, the ret-seats row
via `[i64; 9]` (a struct row reads scalar at row_lanes_of, so the
six-field struct fires the scalar-lane text — the honest
pin-flips recorded), the checker-first refusals
(task_join_t of a non-Task, mut capture) pinned as they fire;
the env knobs' texts); the fly 15 fixtures + THE ENV-JUDGMENT
SECTION (the fuel trip, the STACK floor's green hold, the ovf
stack pin — each byte-stable 5/5; the amd64 env twin wired behind
the ELF env-seat's availability); the wasm/interp backstop pinned
on both roads (tests/threads/task_join_typed_test.rho — `// exit:
101` + `// err:` riding wasmtime_leg's must-fail law; the threads
suite 13/13, the suite 765/765); the tier-2 dlnx smoke's ulc leg
grows the four cut-4 typed fixtures (standalone-verified on the
leg's exact pattern; the script's own run on this host dies
earlier at the pre-existing n140 amd64 fault — pristine-base
verified). THE CARVE: the heal pushed ir/lowcallsite.rho past the
2,000-line law (2,003), so the whole task-call lane (the reach
walk + both typed mints, 736 lines) moved VERBATIM into new
libs/compiler/ir/lowtaskcall.rho (777 lines; blk_resolve_fn and
blk_gate_refuses pubbed; the lowfnval precedent, no use cycle);
lowcallsite back to 1,277; the 30-build vehicle outgrew the
default fuel so the fly's vehicle line carries
RHO_FUEL=274877906944 (the harness knob, not a language law).
THE REGISTERED HOLES (named, next lanes' row): the amd64 ELF
road's env seat is not the mac capture seat — the fuel twin
SKIPs there with the named reason until its own leg lands; the
amd64 EXIT TEARDOWN faults for a slot-lane local riding a pooled
string (all work completes, then exit SIGSEGVs — the mint's own
comment registers the managed lanes' walkers/stamps as this cut's
RC interaction; t2_str pinned mac-green, amd64 SKIPped with the
reason); and the pre-existing amd64 env-family exec faults
(the gate's own native113/114 crash at rc 139, pristine-base
verified under docker — a focused lane with the qemu-user/docker
lanes owns them, not this cut). VERIFIED: battery 15/15,
selftest 2792/0, the fly exit 0 (15 mac fixtures 5/5 + the env
section + the amd64 build judgments + 13 amd64 exec green + the
2 named skips), the threads suite 13/13, fmt fixpoints byte-clean
on every touched file, every file under the 2,000-line law
(largest: battery_ulc 961).

THE ELF SEATS HEAL (cut 5's registered holes closed, 2026-12-06
session 221): all three holes were ONE defect class wearing three
hats, plus one more of the same class the heal's live drive
surfaced. (1) THE ELF POOLTOP LAW: the death-tail fold
(ir/lowhelp.low_srelease_fast, landed 53d6a0ec) guards the inline
release with the wasm kernel-header's pooltop cell —
Load(I32, Val.I64(K_POOLTOP=12), 0). The wasm road owns that
header; the mac arm64 road reaches its window twin through the
const-base law ([x27+12]); the ELF roads map NOTHING at 12, so
the raw load faulted the FIRST folded death — any make()/string
local's scope death — which is exactly what native113/114's rc
139 and t2_str's "exit teardown" were (the "RC interaction"
reading is retired: the load faulted before any walker ran; the
pooled string local dies at main's scope exit, so the fault
landed at exit). Both isels now answer the guard's exact shape
(I64-const 12, off 0, I32) on their ELF lanes with the CONSTANT
BSS_BASE 0x600000 — the ELF layout already pins the boundary the
guard wants (literal pool [0x500000, 0x600000), the bump's first
block at 0x608080 + seed), so p >= it is heap (release), below
is literal-or-null (skip), and the compare never dereferences;
the arm64 ELF check rides behind the existing mac window branch
so the mac road's bytes are untouched. THE CARVE: the arm pushed
isel_emit_arm64.rho past the 2,000-line law after the fmt
fixpoint (it landed at 2,022 — HEAD was 16 lines under), so the
whole Load arm (239 lines, the arm the law joined) moved
verbatim into new backends/native/isel_load_arm64.rho (268
lines; one pubbed fn, `isel_arm_load_arm64`, the isel_arms
sibling shape — leaf uses only, no cycle); the walk delegates
and answers 1,792. THE CARVE IS BYTE-NEUTRAL, proven not
assumed: native113 + native114 rebuilt on the carved module are
byte-identical to their pre-carve artifacts on darwin/arm64,
linux/arm64 AND linux/amd64 (the whole Load lane's output — the
mac window loads, the ELF pooltop seat, the ref reconstruction,
every width law — unchanged), and battery_ulc's byte pins stay
15/15. (2) THE ENV SCAN'S SCRAP
ZERO LAWS (three registers, one class): the amd64 scan parks one
BYTE per load — the match loop's al/r11b, the parse's cl digit —
while every test that reads them is FULL 64-bit; the caller's
scraps rode the high halves, every entry mismatched on the high
bits alone, and every parsed value failed the digit range so the
value answered 0 and the floor's jb skipped the write —
RHO_TASK_FUEL/RHO_TASK_STACK NEVER engaged on the ELF road, at
any commit, byte-cmp healed or not. The scan now zeroes eax,
r11d (strictly after its name copy to rsi) and ecx (the parse's
own scrap seat) once each; the mac twin's W-register loads
zero-extend in hardware, so only the amd64 lane needed it. THE
SKIPS LIFTED: the fly's t2_fuel + t2_str amd64 rows now exec live
(5/5 byte-stable each) and the amd64 env twin rides whole — the
fuel trip (rc 101, the named panic), the STACK floor's green
hold, the ovf stack pin, all under docker (the fuel lever
linux-wide). THE LIVE PROOFS on the ELF roads: native113 answers
both oracles on linux/amd64 AND linux/arm64 ("n=0 fuel=none" /
"n=1 fuel=68719476736" under env -i), native114 answers its argv
walk, t2_str's exit is clean. ONE NEW PRE-EXISTING FIND
REGISTERED (the heal's own drive surfaced it): the MAC env/args
seat faults rc 139 on any non-empty walk — native113's
RHO_FUEL=… row dies before its print, native114 dies at exit
after printing "n=1 last=" with an EMPTY argv[0] — the crash
seat is an ldrsw through a garbage pointer (0x214d38-class, no
high bits) near the env-get walk; the darwin artifacts are
BYTE-IDENTICAL pristine-base (HEAD worktree A/B), so the fault
predates this heal whole and a focused mac lane owns it (next
lanes' row, the mac twin of what the ELF law just closed).
VERIFIED: the fly exit 0 with every skip lifted (15 mac + 15
amd64 fixtures 5/5 byte-stable, both env sections green),
battery_ulc 15/15, native113/114 green on linux/amd64 +
linux/arm64 under docker, native113/114 darwin exec
byte-identical pristine-base, fmt fixpoints clean on every
touched file (--fmtbatch --check — the bare-fmt stdout trap
named in session 220's gate find).

THE MAC SEAT HEAL (the registered find closed, 2026-12-06 session
221's second arc): the mac rc-139 was NEVER the env seat — it was
the death-tail fold's own seam on the darwin lane, TWO lowering
holes the env family merely surfaced first (native106 — readdir,
no env use — was ALSO rc 139 at pristine HEAD; any executed
counted-buffer death faulted). (1) THE LANE-0 RAW DEREF: the
fold's hdr arithmetic (hdr = p - 24) rides an I32-lane Sub dst —
an Option row's payload extracts through a plain slot read, no
Buf2 base for the widening's rule to flip — and the isel's
Load/Store REGISTER-base lanes reached the deref RAW: `ldrsw x6,
[x5]` with x5 = the 0x211de8-class window offset, x27 =
0x300000000 beside it. The Load arm's own comment had NAMED the
seat ("the LANE-0 BASE LAW") without emitting it. THE MIRROR
(sel_lane0_base_arm64, both arms): below 2GiB the base rebuilds
through x27 in a scratch register (idempotent for full pointers,
cbz-guarded for the null lane — zero stays raw zero), the seat's
own register untouched (the header offset stays raw for the
release call — k.release's dual test normalizes it); the Store
arm resolves the VALUE first so the mirror knows the value's
claim (a const value parks x17 — the make fill's zero byte — and
the mirror takes x16; the first flight caught the collision as
strb w17,[x17], x17 = 0, environ's own first fill byte). (2) THE
PHANTOM GUARD: the mac window does NOT mirror the kernel header
at +12 — the cell is walker 1's stamp word (the walker table
rides [x27, id*8]), so the guard read 1 and every non-null
payload classed heap. THE MAC POOLTOP LAW: in fns carrying a
lane-0 memory seat (the per-fn scan lane0_memseat_arm64, computed
once per fn), Load(I32, I64(12), 0) answers the CONSTANT
0x7F000000 — the k.sretain/k.srelease leaves' own membership
ceiling (p >= it is literal-or-null/skip, below is heap/release,
null folds into the same unsigned compare) — the darwin twin of
the ELF road's 0x600000 from b995a698. THE GATE BUYS
BYTE-INERTNESS FOR THE PLANE THE MIRROR NEVER TOUCHES: lane-1
bases pass the mirror with zero new words, and a lane-1 STORE
whose value needs no materialization keeps its exact sequence —
the standing artifacts do not move. The one deliberate reorder
rides INSIDE the store arm (the LEA now sits after the value's
seating so the mirror knows the value's claim): a lane-1 store
whose value materializes (a const's x17 ladder, a spill's x10
reload) emits the same words in a new order — those artifacts'
bytes move by design, the seat's own comment names it, and the
panic census re-point (1622 → 1650) is that reorder's receipt —
and THE REGISTERED RESIDUAL rides that gate honestly: a green fn
(no
lane-0 seats) still answers its guard from the walker stamp
(1), so a literal-pool pointer's folded death in such a fn
mis-releases (should SKIP) — silent, rare (the corpus is green),
and the ungated ceiling law + the byte re-pins own the class as a
E2E without the env family (the scope-death rc==1 arm, the
shared-pair store-back arm, the literal SKIP arm), the
interpreter and the mac artifact answering the same deterministic
line — wired as gate leg 2t (the wasm oracle + the mac exec,
tier 1; the ELF roads build-judge — the offset plane is not
theirs). THE LIVE PROOFS (all rc 0, the gate's own rows):
native113's three rows (empty env, the fuel lever, the 4KiB
edge), native114's argv rows (argv[0] the REAL path now),
native106 — rc 139 at pristine HEAD — answering its readdir
walk. VERIFIED: the exec matrix green under the caps, the suite
765/765, fmt fixpoints clean, every file under the law, the
panic census re-pointed (the trap seat's line moved again with
the Store arm's reorder: 1622 → 1650, the same row).

### CUT 6 — `Mailbox[T]` + `sleep_ns` + the timer wheel

The ulc-aware seats the §27-2 refusal names as its alternative: a
channel receive that YIELDS the runner (the deadlock class
retires), the timer wheel behind `sleep_ns`. One runner, no locks
(the RFC's own words). Tests: the mailbox E2E under the marker
law, the timer's ordering law (FIFO at equal deadlines), the
fuel-parity fixture (yield points burn their parity — two ops two
burns holds across a switch).

THE DESIGN (authored 2026-12-06, session 221, docs-first — the
implementation slices land against this text):

THE MAILBOX IS A HEAP OBJECT, THE KERNELS ARE BYTE-COPYING. A
`Mailbox[T]` handle is a k.alloc'd block: {cap, head, tail,
waiter-head} over a value ring the block owns, plus the waiter
slot-number list (a singly-linked list THROUGH the block — the
slot rows gain nothing, the parked task is simply not re-enqueued
on the ready ring and the mailbox's list is the only record of
it). The kernel family — `k.mb_new() -> id`, `k.mb_send(id, src,
size)` (copy the value bytes into the ring; if a waiter is
parked, pop its slot number, copy the bytes into the dst that
waiter's recv registered in the mailbox's wdst table, mark
READY, enqueue at the ready tail — THE WDST LAW, LANDED: the
row's +40 lane is the typed join's own slot pointer (cut 4), and
a wake value parked there would corrupt that join, so the wake
copies into the waiter's registered dst — the one-copy law
whole, no new row lane, the row's +40 untouched),
`k.mb_recv(id, dst, size)` (non-empty: pop the ring, copy out,
return; empty: state=5 WAITING, register this task's dst in the
wdst table, push its slot number on the waiter list, switch —
the value arrives through the registered wdst lane at the
send's wake). The generic face lands as FREE GENERIC
fns exactly like cut 4's spawn_t pair (`mailbox_send[T](m:
Mailbox[T], v: T)`, `mailbox_recv[T](m: Mailbox[T]) -> T`) —
with ONE LANDED SHAPE DELTA at the constructor: the design's
`mailbox_new[T]()` free generic became the associated
`Mailbox.new()` (the Vec.default law — the checker cannot bind a
zero-arg free generic's T and refuses "cannot infer the type
argument(s)", so the owner-prefixed shape rides, the owner's own
T binding from the annotation; the cut-4 associated refusal does
not apply — that hole was a fn's OWN var nested in a param's
App); the ginst mints know T's size and pass it whole. T'S LANE LAW: scalar T (i64/u64/f64/bool/
i32-class) rides the ring whole; WIDE T refuses by name at build
(`the mailbox value's type is a wide row — the scalar lanes are
this cut's ring law`) — the cut-4 ret-seats hole is NOT reopened
here, it is the same row. THE STATE LAW: 5 WAITING joins the
runner's states beside 1 READY/RUNNING and 2/4 DEAD — a stale
join of a WAITING task answers the stale-join refusal as today
(the generation bits never move on a park).

THE TIMER WHEEL IS A HEAP ROW LIST BESIDE THE RUNNER'S OWN CLOCK.
`sleep_ns(ns: i64)` computes deadline = the runner's clock cell +
ns, appends a {deadline, slot} row to a k.alloc'd wheel array,
marks the task WAITING-TIMER, and switches. THE RUNNER'S IDLE LAW
(the determinism's own seat): the switch, finding the ready ring
empty, (a) wakes every due timer row (deadline <= the clock) and
enqueues their slots; (b) if rows exist but none is due, reads
the host monotonic clock, publishes it into the clock cell, and
re-scans — the busy-poll idle is the PROFILE-FIRST v1 (named in
the row, the power-shaped park is a revisit-condition, not a
promise); (c) if NO timer is armed and a task sits WAITING on a
mailbox, the runner checks the deadlock law — no ready task, no
armed timer, a waiter parked on a mailbox no live task can ever
send — and trips the named panic `panic: the runner is deadlocked
(no ready task, no armed timer)` rc 101 (the deadlock-by-wait
class retires by NAME, the §27-2 refusal's runtime twin). THE
CLOCK: one band cell, the host monotonic nanoseconds, read ONLY
at the idle scan and at sleep_ns's deadline computation — the
yield points never read it (the fuel/limit checks stay
clock-free), so a program's ANSWER stays independent of timing
(the marker law's repeat-run verification holds; the ordering
pins ride FIFO-at-equal-deadlines and the one-runner
yield-point determinism).

THE REFUSAL MATRIX STAYS CLOSED: Mailbox.send/recv are YIELDING
seats — they join NEITHER the blocking table NOR the refusal
walk; the walk's non-overreach control grows a fixture (a task
body that calls mailbox_recv BUILDS while the same body with
Channel.recv still refuses — the pair proves the seat table's
edge). THE WASM/INTERP BACKSTOP: the raw Mailbox kernels join
the ULC family's refusal class on the roads without a runner —
a wasm/interp run of a mailbox program answers the named refusal
through the same must-fail law the typed test rides (the
threads-suite pin grows the row).

THE SLICES (each lands whole with its tests before the next
starts): SLICE 1 — the mac arm64 road whole (the band grows the
clock cell — ULC_TIME — and the re-pins ride the measured deltas
with attribution; std/task's surface; the three fixtures: the
mailbox E2E under the marker law — two tasks, one sends i64s one
recvs, the count seat pins the wake; the timer's ordering law —
three sleeps of equal deadline answer FIFO; the fuel-parity
fixture — two ops two burns holds across a mailbox switch; the
fly grows the rows; battery_ulc pins the new band words and the
kernel bytes); SLICE 2 — the amd64 + arm64 ELF twins of every
kernel and the fly's docker exec legs (the ELF seats heal's
lanes carry this now); SLICE 3 — the wasm/interp backstop rows,
the spec §9 symbol rows riding cut 7's close, and the panic
catalog's deadlock row.

SLICE 1 LANDED (2026-12-06, session 221's review pass — the
implementation arrived delegated, the review + the live drive
owned it into the tree). THE KERNELS (rt_arm64_mac_ulc): the
mailbox block {cap 64 ring, the waiter table, the wdst table,
the links} with k.mb_new/send/recv — the send's wake copies into
the REGISTERED DST (the design's +40 lane was the typed join's
own pointer; the wake value would corrupt it — the wdst-table law
amended into the design above), recv parks state 5 WAITING; the
wheel births at cap 8 and DOUBLES on the ninth concurrent arm
(the count rows copy whole, both fields each); sleep_ns arms
{deadline, slot} rows and parks; the idle law rides the drained
queue at the PARK seats and the death's dispatch-to-main seat —
(a) the cell-scan wakes due rows (the cell holds a PAST
monotonic reading, so cell >= deadline implies now >= deadline:
never early, maybe late — the determinism law's own arithmetic),
(b) none-due reads the stub, publishes, re-scans, (c) wheel
empty + MAIN'S OWN ROW at state 5 = the named deadlock rc 101.
THE ROW-0 GATE (the review's own find, landed): a waiter parked
while main is merely yielded-out is NOT a deadlock — main is the
dispatch-to-main fallback; only main parked (row 0 state 5)
names the panic. THE TIGHT-STACK STAND-DOWN guards the stub:
sp within 4KiB of the limit skips the libc call (its frames
would descend past the task's reserve band) — verdict 0 when
main is dispatchable, the deadlock when main itself is parked
(the armed-timer corner rides the same text; the catalog's prose
names it). THE QUEUE LAW (the review's biggest find, the ovf rc
139's own seat): the yield re-enqueues the current BEFORE the
head test — cut 3's order restored — so a lone task's yield pops
ITSELF and the drained state is never a lie at the yield seat;
the yield's idle intercept retired (the park seats own the
drained law whole); the first flight's enqueue-after-pop order
made every sole-task yield read the queue drained and stole the
run into a main↔child dispatch ping-pong whose stale-ctx resume
faulted at pc 0 — ovf (no mailbox in sight) named it. THE FACE:
Mailbox[T] handle + Mailbox.new()/mailbox_send/mailbox_recv +
sleep_ns — the SHAPE DELTA the design records above (the
zero-arg free generic cannot bind T; the Vec.default law); the
plain bodies (wasm/interp) all panic by name (the slice-3
backstop's interim form). THE MINTS: per-site T from the
checker's own stamp on the call node (e.texprs[0]) — the
registry last-match scan answered the last instantiation's T for
every site (the dual-T sizing corruption; ulc_mb_dual + the
battery's block-size pins own the counterfactual). THE BAND:
ULC_TIME 37160 + ULC_WHEEL 37168 (ULC_CELLS 32 → 48, RESERVE
3168 → 3184, GCELL_BASE 37160 → 37176) — re-pinned measured, the
stale comments healed. THE FIXTURES: mb_e2e (the count seat),
mb_timer (FIFO at equal deadlines — "ulc timer 9 8 1 2 3"),
mb_fuel (the park/wake parity — RHO_TASK_FUEL 1/2/3 trip at the
join, the park, and the wake byte-stable), mb_dead (the deadlock
live), mb_recv_ok (the ready fast path), mb_wheel (the GROW
live — ten concurrent arms, "ulc wheel 1 2 3 4 5 6 7 8 9 10"),
mb_dual (the two instantiations, each block its own esz — "ulc
mb dual ok 17"), ulc_blk_mbchan (the walk's non-overreach pair);
the fly 22 mac fixtures + the amd64 fifteen, the battery pins
the band cells and the kernel texts (18 blocks). THE CARVE THE
LAW FORCED: the registration growth pushed driver/native_dl.rho
past the 2,000-line law (2,023) — build_native_os_dl_s moved
verbatim into driver/native_dl_s.rho (one pubbed fn, the
write_exit/native_so sibling shape; the re-export through
driver/lib.rho — the pub-use law: the facade only — native.rho's
import re-pointed; the macho-dylib battery's pins proved the
move byte-neutral). THE CATALOG: three rows in both tables (the
ring full, the surface backstop, the deadlock) — panic_cov ok,
the self-test 20/20. VERIFIED: the fly exit 0 whole (22 mac
fixtures 5/5 byte-stable + the env section + the amd64 build
judgments), battery_ulc 18/18, selftest 2792/0, the suite
765/765, the threads suite 13/13, ovf's named verdict live
(rc 101, the chain in stderr), leg 14 green, leg 2t green at
tier 1, fmt fixpoints clean, every file under the law.
REGISTERED FOR SLICE 2: the amd64 + arm64 ELF twins (the road
gate refuses the anchors today), the stale-cell stand-down's
early-wake residual (the cell-scan wakes a row whose deadline
passed the CELL but not now — answers unchanged, the wake may
lag one poll), and the 912-byte stub-risk window inside the
stand-down's margin when the idle must read the clock on a
parked-main image.

SLICE 3's BACKSTOP ROWS LANDED EARLY (2026-12-06, the same
session — independent of the ELF twins, so they did not wait):
tests/threads/mailbox_wasm_refusal_test.rho (the send/recv pair
trips the plain body's named panic on the wasm road) and
tests/threads/sleep_wasm_refusal_test.rho (the sleep anchor's
twin) — the cut-4 typed row's own must-fail pattern (the
exit/err headers, wasmtime_leg's judge, gate legs 5+6 pick the
fixtures up by their markers with zero wiring). Proven on BOTH
roads: the interp judges 101 + the text (the suite grew 13 →
15), and the plain-wasm build + wasmtime run answers rc 101 +
"panic: task: the mailbox surface needs the runner's native
roads" byte-for-byte; exit_oracle_lint clean. Slice 3's
remainder rides cut 7's close (the spec §9 symbol rows) + the
catalog's formal close (the rows already sit in both tables).

SLICE 2 LANDED (2026-12-06 — the amd64 SysV + arm64 ELF twins of
the Mailbox/timer/idle kernels, whole). THE TWINS: rt_amd64_ulc.rho
grew the cut-6 delta — the idle law's kernel (emit_task_idle_amd64:
the wheel scan waking due rows off the PAST cell reading, the
busy-poll re-scan, the row-0 gate at both the dispatch and the
tight-stack stand-down seat, the named deadlock), the mailbox triple
(emit_mb_new/send/recv_amd64: the 1064-byte block {cap, head, tail,
waiter head, waiter count, wdst, wnext, ring}, the wdst direct
hand-off, the waiter FIFO push, state 5 WAITING waited-on by the
join's ==2/==4 law), sleep_ns (the wheel birth at cap 8, THE GROW —
the cap doubles, the count rows copy whole, both fields — the row
arm at payload+16+count*16, the park dispatch, the wake burn), and
the clock (ulc_clock_now_amd64: the raw svc 228 CLOCK_MONOTONIC
fold, secs*1e9+ns in the imul form) — the yield's cut-6 queue law
(the re-enqueue precedes the head test; the OUR ctx re-read fresh at
the publish: mov rdi, imm32 cell_cur; mov rsi, [rdi]), and the
death's dispatch-to-main seat calling fn_k.task_idle (the asm's
ulc64_sd_hq label at the head-dispatch read). rt_amd64_pt armed the
five dispatch arms. THE ARM64 ELF TWIN — THE WINDOW-PLANE RECEIPT
FIRST (rt_arm64_ulc.rho's own record): the linux/arm64 exec road has
NO x27 window (the entry stub is the plain bl-tail/exit pair,
nothing seeds x27, the body addresses absolutely), so the mac
kernels cannot serve the road — the serving shape is the FULL
absolute twin: rt_arm64_ulc.rho (the whole runner family — switch,
spawn (the ADR x16 deathv park, the width-21 notes the far-pair law
forces on the unaligned ELF CODE_OFF), yield, join, count, death,
idle, the clock fold's movz/movk ladder, the mailbox triple,
sleep_ns — birth lr/sp seeded, the x27 seed dead, the typed carrier
in the ctx's +96 d8 lane, the tag on BIT 0), rt_arm64_pt re-armed
k.task_switch + ten arms, and emit_rt_panic_arm64's three band reads
branched (mac keeps the byte-identical x27-relative sequence; the
ELF roads load 0x600000+off absolutely — rt_arm64_os.rho). The tag
law (ir/lowtaskcall.rho): arm64 entries are 4-aligned on BOTH arm64
roads — bit 0 tags roads 2/3, bit 63 stays the amd64's. THE GATES:
the task anchors, the sleep/mailbox seats, and Mailbox.new ride
roads {3,1,2} now (ir/lowcall.rho, ir/lowcallsite.rho — the wasm/
interp roads keep the plain bodies and their named refusals, the
slice-3 fixtures' own proof). THE REGISTRATION: par_main.rho +
driver/native_dl_s.rho push k.task_idle unconditionally inside the
ktasks gate (the death's dispatch-to-main seat leans on it — every
task image carries it now), kcut6 carries the mb/sleep family and
re-pushes switch/yield/idle only when ktasks did not (the band
refuses duplicates). THE VEHICLE + FLY: zz_ulc_e2e_build.rho's
amd64 section grew the seven yielding-seat fixtures (22 per stream,
both roads 22), tools/ulc_e2e_fly.sh grew the amd64 names/texts/
expect rows and the env judgments (RHO_TASK_FUEL 1/2/3 trip the
burn seat, RHO_TASK_STACK=1024 the deadlock). THE BATTERY (20/20):
the amd64 family row grew k.task_idle (3848) with the cut-6 shape's
re-pins (the ==2/==4 join law, the fresh [cur] re-read 48 8B 3E
replacing the retired dispatch pair), and the yielding seats' rows
flipped to the family/emitter level on the ELF roads — the AMD64
family row (5696: the clock cell 0x609128 in r9, the wheel 0x609130
in r11, the svc, the imul 1e9 fold, the mint's x64 stride, the
grow's shl, the texts) and the ARM64-ELF rows (the absolute twins'
band ladders + the 3576-byte family; the yielding kernels' 5272-byte
family with the svc/113/1064/552/1e9 needles; the typed face's +40
slot words). THE LANE LAW THE BATTERY TAUGHT (registered, the
file's own comment): block cases ride the interpreted runner (the
fuel metering pins them), and an interpreted fixture build's
instruction count inflates past the file's budget for the ELF-road
mb kernels — measured: the arm64 E2E build exceeds 300 CPU-seconds
under the interp (the wasmtime vehicle does it in ~2), the amd64 mb
builds blow the file's fuel whole — so the ELF roads' fixture-level
proofs live in the fly (the wasmtime vehicle + the docker execs)
and the battery pins the KERNELS at the extractor level. THE
CLOCK-FOLD FIND (the battery's own needle law's catch): the lx fold
carried movk #15226 (0x3B7A) where 1e9's high half is 0x3B9A =
15258 — the arm64 deadline math multiplied by 997,902,848 (0.21%
slow); the fixtures never crossed the drift (equal-deadline FIFO
answers stay ordered; the env oracles tolerate it), the needle miss
named it, the fix landed (rt_arm64_ulc.rho), and the docker
linux/arm64 flight re-flied the family whole: 22 fixtures + 4 env
rows green with the fixed bytes. Two stale battery pins healed with
it (the fixture pins named 0x6086C8/0x6086D0 — a pre-band-growth
measurement no run had ever reached; today's artifacts carry the
shared constants 0x609128/0x609130, measured fresh). VERIFIED (the
final wiring pass): the fly whole — 69 artifacts per the vehicle's
three streams (23 mac + 23 amd64 + 23 lx, sleep_main aboard), 83
judgment rows green (the lx exec legs through docker
linux/arm64 5/5 each, the env sections on all three roads, the
mac byte-inertness receipt riding), battery_ulc 20/20, the suite
767/767, selftest 2792/0, threads 15/15, spec_cov ok, panic_cov
20/20, fmt fixpoints clean, all files under the 2,000-line law.
REGISTERED: (a) HEALED (the review follow-up, same day) — the
never-stood-up main's real-sleep corner was a LIVE CRASHER: main's
first anchor a real sleep_ns with no prior spawn dispatched to a
main whose ctx never stood up (the cell reads 0), answering rc 139
at pc 0, live-proven on mac. The heal hoists each road's CUT-4 INIT
SEAT into a shared helper (ulc_main_standup_arm64_mac / _amd64 /
_arm64_lx, guarded by [ULC_CUR] == 0) called from the spawn's main
branch AND the sleep_ns entry AND the mb_recv entry — all three
roads; ulc_sleep_main (concurrent) is the fixture, riding all three
fly lists, rc 0 "sleep main ok" byte-stable. THE RECV TWIN'S OWN
CATCH (the standing fly's first lx leg named it): the recv entries
took the hoist WITHOUT the sleep's arg stash — the helper's env
scans, clock call, and k.alloc kill the caller-saved set whole, so
main's recv read dead id/dst/esz registers and the pop path's copy
loop wrote [x1 = 0] (mb_dead rc 139 on mac, live-proven). The fix
rides the three recv emitters (the sleep's own stash shape, the
three-arg twin: the id/dst/esz frame stashes + the stood-label
restores + the ret unwinds) — mb_dead keeps its deadlock verdict
(rc 101, the row-0 gate) and sleep_main answers rc 0 on all three
roads, live-proven. THE FRAME LAW THE CATCH TAUGHT: the arm64
stashes must sit BELOW str_x30_pre's own return slot (the frame
top) — the first cut's 32-byte sub put the esz stash ON the x30
slot, and the typed face's wake resume rets through the esz
(pc 0x8, mb_e2e/mb_recv_ok rc 139) — the 48-byte sub keeps
[sp+16..32] clear; (b) the
panic-without-kernels ELF fault — an image with no runner kernels
maps no runner band, so rt.panic's absolute band read faults
(rc 139) on both ELF roads; pre-slice the same road read the
unseeded x27 and faulted wilder — the class is old, the address is
now honest; a kcalls-image band carve is the healed shape, parked;
(c) the battery lane law above (the ELF fixture builds' interpreted
cost — the fly owns the build proofs); (d) slice 1's registered
pair rides on (the stale-cell stand-down's early-wake residual, the
912-byte stub-risk window).

### CUT 7 — the spec cuts land LAST

`spec/syntax.md` §27-9 (the task surface), the §9 symbol rows for
every name the window added (`task`, `Task`, its methods,
`Mailbox`), the never-list row — the window's first spec act
landing last, when every name has its implementation (the
register's own close-order law). The wasm-threads interlock
refusal lands here too: ulc programs refuse `--target=wasm32/
wasi-threads` by name (the profile's answer, one text, the CLI's
refusal family). The docs-consistency gate leg refuses grammar
growth without the §9 rows — this cut is what makes the window
close lawful.

## Acceptance

The window is green when every cut above has landed whole with its
tests, the tier-0 gate holds its band with the ulc legs aboard,
and the profile's revisit conditions are still un-triggered
(work-stealing stays rejected; a multicore ulc demand re-opens the
question against the profile's own table).
