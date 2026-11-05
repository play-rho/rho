# Status log — 2026-11-05 … the S1.3 conversion arc + the file-size repayment (live)

**LIVE** — session 116 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Covers the S1.3
enum-payload conversion arc (the dispatch-tower proof, the boot
road, the self-road port, the operand-park law). Sessions 108–115
moved verbatim to
[2026-10-31--11-02-read-arm-s13-boot.md](2026-10-31--11-02-read-arm-s13-boot.md)
at the 2026-11-03 cut (the ~1,000-line protocol boundary, D1's
law); sessions 101–107 to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
at the 2026-10-31 cut.

Session log of the rho roadmap. The cut chain: born 2026-10-24 out
of [2026-10-21--10-22-n1x-native-close.md](2026-10-21--10-22-n1x-native-close.md);
sessions 98–100 cut to
[2026-10-29--10-31-ck-arc-98-100.md](2026-10-29--10-31-ck-arc-98-100.md)
on 2026-10-31 at the session-101 boundary; sessions 101–107 cut to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
on 2026-10-31 at the session-108 boundary. The index is
[docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).


---


### Session 127 (2026-11-06, night): the register re-measured — the "every other source file under the law" claim FALSE, nine unregistered overage files named, the backlog repayment begins

The window opened with the working tree clean (nothing to
review) and the staged-modernization wave's register in hand.
The re-measure: `wc -l` over every source tree found the
session-126 ledger's closing claim — "every other source file in
the tree is under the 2,000 law" — false in both directions it
could be checked. Seven rho files were over (ckcache 2,905,
check/wr5 2,822 — the split window's own product, landed over,
wasm/run 2,703, zz_native_demo 2,624, parse/pexpr 2,374,
wasm/irgen_base 2,129, battery_native 2,067), and the boot side
carried interp.c 2,689 + emit.c 2,138 beside the named
check_stmt.c 5,427. The correction landed docs-first
(development.md's register section), the nine named as the
repayment's backlog: pure-move candidates pending each file's
DAG check, the no-cycle ceiling law applied before every cut.

The backlog's first cut followed at once: **the wasm irgen
knot-out** — irgen_gen.rho (1,415) takes gen_one/gen_body/
gen_inst + the call family and their body helpers verbatim
(irgen_base 2,129 → 756, the file back at its original charter),
a one-way DAG (the knot imports irgen_base's Gen/emit seats;
irgen_base holds no glue at all — irgen.rho's use block loads
the knot directly, its lines placed ahead of `use irgen_base;`
so the knot emits ahead of the base block). Witnesses: the
embedded wasm relocated same-total (4,651,715 bytes both sides,
ab8975a4 → 5e6eba9f — the wr5 class), the seed and seed.self
canaries byte-identical, battery_irgen 7/7 + battery_wasm 15/15
+ battery_wasm_v2 12/12 + battery_selfrun 29/29, fmt fixpoint
on all three touched files.

The second cut followed: **the parse head-carve** —
pexpr_model.rho (787) takes the AST model, the P cursor
plumbing, and the type/generics/params grammar verbatim
(pexpr.rho 2,374 → 1,617, the parser families alone), a
ZERO-BACK-EDGE head cut loaded by the facade ahead of pexpr
with the deps pre-loading from the facade's own use block —
the tymap recipe, and it held again: the embedded canary
BYTE-IDENTICAL (5e6eba9f, no relocation at all), typarity
183/183 through --dump-types (boot vs self parser parity),
battery_front 54/54 + battery_stmt 50/50 + battery_selfrun_opt
10/10, the facade's pub-use belt re-aimed.

The window's next four cuts, each its own commit, all green:

- **2138ef3 — run_host**: the interpreter's host surface out of
  run.rho (2,703 → 1,867 + run_host 874) — the executor state
  (Label/Frame/Exe), the value/memory primitives, and the WASI
  preview-1 family whole. THE TYPE-EDGE LAW, the cut's own find:
  Exe embeds Vec[FileEnt], so the state structs must ride WITH
  the host family — a host-only cut leaves the type-level cycle
  the loader refuses; 17 private seats gain pub. Same-total
  relocation (8142544c), both canaries byte-identical,
  wasm 15/15 + wasm_v2 12/12 + selfrun 29/29 + selfrun_tail
  26/26.
- **bad0412 — ckcache_replay**: the check-cache's replay engine
  out of ckcache.rho (2,905 → 1,790 + 1,146) — the record rows,
  the C-3.1 undo journal, stamp_rows, the ginst key family, the
  rec_replay walk. ZERO back edges both directions. THE
  FACADE-BELT LIMIT, the flight's find: pub use is legal ONLY in
  a package facade — the moved pub seats re-point at their ONE
  outside importer (battery_ckcache) instead. battery_ckcache
  17/17 (its use lines and qualified calls re-aimed), inc 9/9,
  front 54/54.
- **dd85bfb — the fmt tier-B blind spot closed one level up**:
  the TOP-LEVEL compiler files matched no glob but battery_/zz_
  and drifted the parasm way (ckcache's ty_enc arms,
  nbat_builders) — both formatted (canary byte-identical through
  the reformat) and the tier-B glob grows libs/compiler/*.rho.
- **2c87f77 + 490031d — wr5's own second and third cuts**:
  wr5_oin (659, the open-init freeze family — ZERO edges either
  way) then wr5_cw (725, the const-width window — one-way DOWN
  into wr5's pair-analysis seats, seven private seats gaining
  pub); wr5.rho 2,822 → 1,478, UNDER the law it itself landed
  over. THE SYMS LAW, wr5_oin's find: a check sibling imports
  shared types from the DEFINING module (syms.Ck), never the
  facade — the facade loads the siblings, so the sibling's
  facade import is the cycle the loader names. stmt 50/50,
  front 54/54, both canaries byte-identical, same-total
  relocation throughout (fe43fc14 at 4,651,715).

Cuts seven (81695fa) and eight (f0e2887) closed the backlog
WHOLE: zz_native_demo_bodies (2,624 → 1,468 + 1,254; the smoke
contract proved by 108,217 output lines byte-identical) and
battery_native_v7 (2,067 → 1,709 + 519; 36/36 + 5/5). The
close-out measure: the rho tree now carries exactly the six
REGISTERED walls over the law — every other rho file under it;
the nine unregistered files the re-measure named are all
repaid, in one window, eight cuts, each its own commit with
its witnesses green.

Then THE REGISTERED DECISION fell to measurement: the isel
twins' emission walks extracted whole (isel_emit_amd64 /
isel_emit_arm64 — the blocks loop and every IrOp arm, one fn
each on the alloc cut's pattern), and the ctx struct the wave
registered is RETIRED — the walk reads a/f/sel/base/ivs/tgt/lp
(+ the arm64 frame locals mac/any_call/lr_at/fp_off/fsz), all
plain params under the struct-by-reference law; the arms'
return-Err sites thread through the fn boundary unchanged. The
drivers land UNDER the law whole: amd64_isel 4,996 → 1,849,
arm64_isel 4,824 → 1,886 — two of the wave's six walls repaid
(the isel twins at 4,958/4,775 in the register). Two micro-
laws on the flight: the bare-use law (use mod; binds qualified
calls only — a bare call needs use mod.fn;) and the mut-call
law (a mut param takes mut at the call site). The emit modules
themselves ride staged over the law (3,299 / 3,059) — the
per-arm grind (Cmp/CallFn/Call by size) is the registered
next cut — and it landed the same hour (b36d02c): both twins'
biggest arms ride isel_arms_amd64 (1,655) / isel_arms_arm64
(1,281), the whole isel family under the law (six files:
1,849/1,829/1,655 amd64, 1,886/1,933/1,281 arm64), the
machine-code pins green (native 36/36 + v7 5/5 + macho 30/30)
and both canaries byte-identical on the final tree. THE
LIFTED-BLOCK LAW: a trailing scoped block inside a match arm
needs its ';' once a fn's return follows it. The wave's
register now: lower 14,846, check/lib 7,004, par 4,517,
iselh_sel 2,321.

The boot C side followed the same hour: interp.c 2,689 → 1,379
+ interp_host.c 624 (the WASI family through the NEW interp_i.h
seam — VStack/Frame/Exe ride the header, trap/cap_append/
call_import are the whole cross-TU contract, cap_on/g_trace_host
extern) + interp_load.c 692 (the loader family whole); emit.c
2,138 → 1,937 + emit_row.c 214 (the layout family through
emit_i.h's existing seam, POOL_BASE's define promoted to the
header). Selftest 2285/0, front 54/54 + stmt 50/50 through the
rebuilt interpreter, wasm 15/15 through the re-split emitter,
both canaries byte-identical — the C refactors are behavior-
invisible. Boot's remaining overage: check_stmt.c 5,427
(registered) and checktest.c 3,218 (test driver).

Then THE PAR WALL FELL (four commits): the continuation method
(ea39156), the worker family (d8539d0), the build main phase
(688edc9), the isel/link tail (81a8fc2) — par.rho 276 under
the law whole, a five-module family, the mac-arm64 artifact
byte-identical through the whole chain, the ctx question
resolved by measurement twice over (seven values: plain
params; twenty-four: the build-state struct returns,
registered for par_main's remainder with the out-row pattern).

The seam map (registered session 125, development.md §"session
125") resolved in one window. FIVE pure-move cuts, each its own
commit with its batteries green:

- **ae00eaf — lower_tymap**: the Ty→IrTy map family out of
  lower.rho's head (15,103→14,848). BYTE-INERT (the wasm sha
  unmoved, 5fb28d07) — the proof cut for the completed law.
- **b00ad80 — par into par_types + par_mint + par_skip**
  (7,656→4,517+331+1,817+1,486). Three cycle refusals taught the
  shared-leaf layout (every shared shape and leaf in the base;
  one direction only). Canary walked to 4e53832d. battery_inc
  9/9, battery_irser 9/9 (qualified par.X calls re-pointed),
  native 41/41, selfrun 29/29.
- **d3cdf6f — synth into synth_walk + synth_pool**
  (3,950→1,503+1,976+919; all under the law). BYTE-INERT — zero
  cross edges (Tarjan), tail glue in original family order, sha
  unmoved. macho 30/30, native 41/41.
- **644c4c8 — irser_codec** (2,921→1,067+1,926): the payload
  codecs (Ty/CmpSlot/ELay/delta rows/the I-1 store). The needless
  tail glue named as a cycle by the loader; dropped, the facade's
  re-pointed lines discover the codec after irser. Canary
  04c0c5a4 (fn count UNMOVED 3384). irser 9/9, inc 9/9.
- **ce0b643 — passes into base+fold+tail-with-table**
  (2,318→274+437+477+1,285). THE TABLE LAW: run_pass references
  every pass, so under the no-cycle rule the table lives in the
  LAST-loaded module (passes_tail). Canary 4ce91ae6. ir 14/14,
  selfrun 29/29.
- **0b5fa76 — the ledger registration**: the law, the ceiling,
  the table law, the remaining wall named (giant fns — the
  3,437-line build_native_os_par entry — not module layout).

**THE MODULE-ORDER LAW, COMPLETED** (three measured experiments:
a glue move inside check/lib.rho changed bytes; a seam-glue cut
moved the seats anyway; a filename rename moved nothing): the
loader is a **pre-order DFS — a module's fns emit as one
contiguous block the moment its load STARTS, before its own use
lines process**. Only head cuts are byte-inert; mid-file cuts are
always lawful byte-visible relocations (the wr5 423k move,
finally explained); the new module's use block must be minimal
(only already-loaded seats); filename sort is irrelevant.

**THE NO-CYCLE CEILING** (rho refuses use cycles): the Tarjan
sweep — lower's largest SCC is 62 fns / 8,577 lines with 221 of
230 fns reachable from low_expr; check's is 20 / 4,646. The seam
map's remaining lower/check seams are DEAD for pure moves; that
debt belongs to the staged-modernization wave (real refactoring).
par/synth/irser/passes/lay are DAGs — split, or next (lay 2,010).

**The window's second half — the native package and the driver
facade** (six more cuts, the same pipeline): driver/lib →
driver_dump (2,685 → 1,225 + 1,710; the dump renderers —
battery_front's qualified driver.kind_name named the
facade-re-export belt: a moved pub seat reached QUALIFIED from
outside needs its own facade pub use line); rt_arm64 → five
emitter families (4,963 → 209 + 1,571 + 556 + 671 + 987 +
1,506; THE CLUSTER TEST born here — the dispatcher+seed+mac_seed
cluster measured 2,246 before any cut, so the layout separates
the seeds along their one edge and parks MAC_FREE_LIST at the OS
leaf); rt_amd64 → four (3,735 → 151 + 1,152 + 1,188 + 649 +
1,028, first flight green); iselh → f32/row/sel + base (4,464 →
457 + 1,635 + 282 + 2,322 — the selector/resolver/arm64-helper
web is ONE SCC by three cycled flight boundaries, landing WHOLE
as its own registered wall); the loader's module-cycle refusal
pinned by tests/diag/mod_cycle_test.rho (the coverage gap the
cuts' own refusals exposed; suites 479/479). Canary walk whole:
5fb28d07 → 4e53832d → (synth inert) → 04c0c5a4 → 4ce91ae6 →
a0aeef64 → 95ab6f66 → 67aef8af → acac4c64 → dae57c54. Every
cut's witnesses: the owning batteries green, fmt tier B at the
fixpoint, the seed canary byte-identical throughout (the splits
move the compiler's own bytes, never a compiled child's). The
tree's remaining over-2k files are SIX walls, all giant fns or
SCCs: lower 14,846, check/lib 7,004, par 4,517, amd64_isel
4,958, arm64_isel 4,775, iselh_sel 2,322 — the
staged-modernization wave's register; every other source file
under the law.

**The wave's own first three cuts flew before the window
closed** (the pure-seam method, proven on both twins):
isel_precheck_amd64 (499 ln) + isel_intervals_amd64 (435) out of
isel_one_amd64, then the arm64 twins' pair (493 + 434) — every
cut a PURE EXTRACTION with battery_native 41/41 + battery_macho
30/30 as the emitted-machine-code pins (isel_one_amd64 4,754 →
4,041; isel_one_mac_arm64 → 3,678). The wave's next decision
registered: the remaining seams share a dozen top-level locals
the emission references bare — a context struct, the deliberate
design step. The window's close: the FULL GATE GREEN on the
final tree (17 legs — the mid-run reds were a stale portmap pin,
regenerated in-commit, and one transient where the gate's leg-1
rebuild raced the window's own edits; the clean no-edits run is
the standing verdict). Twenty commits, one session, every cut
carrying its batteries and its canary step.

elf_static_syms_w: the impl form beside the macho arm — the
empty payload byte-identical (the existing elf rows green
untouched, the empty twin byte-compared), the payload appending
the name only when it rides, the bytes 8-aligned after shstrtab,
the sixth PROGBITS header non-alloc, e_shnum counted. battery_
macho's twenty-seventh row pins the law. Both writers now carry
the seat; DEBUG:1's threading and the lldb script are the
registered remainder.

### Session 124, part 8 (2026-11-05, late): the macho __DWARF seat lands — the writers' half's first arm (empty payload byte-identical, the knob's law whole)

macho_static_syms_w: the impl form (the public fn delegating
with an empty vec — one body, no copy), the __DWARF segment
after __LINKEDIT at the page-rounded file end, read-only and
outside the ad-hoc signature's hashed band, one __debug_line
section. battery_macho's twenty-sixth row holds the law whole:
the empty-vec twin BYTE-IDENTICAL to the plain road, the payload
growing the image with ncmds counting the command (the header's
hardcoded twelve was the flight's own find — sizeofcmds was
already dynamic). The ELF twin and the driver threading stay
the registered remainder.

### Session 124, part 7 (2026-11-05): the debug chain composes — battery_debug's own band; fmt's superlinearity closed at the root (31x)

The chain end-to-end in one row: source lowered with the DEBUG
twin (marks), the Asm armed, the isel walked, the DWARF body
built — battery_debug.rho, its own file by the ceiling law (the
row's whole-module imports overgrew battery_native past the
window; the first flight's signal 11 named it). The join's own
law found: a statement that emits no insts (the trailing return)
owns zero extent and drops its row. The emitter's unit_length
had subtracted four twice — the first fixture pin encoded the
bug; both re-pinned. BESIDE IT, the night's perf close: fmt's
superlinearity closed at the ROOT — fmt.c's line_of rescanned
the whole source per span lookup; the newline index
(owner-guarded, binary-searched) takes par.rho 0.94s -> 0.03s
with the fixpoint byte-identical over every tracked .rho. The
ledger's fmt row reads CLOSED.

### Session 124, part 6 (2026-11-05): N1.d2 CUT 3's first half — the .debug_line emitter, byte-pinned whole; the parked session-120 stash dropped (its content landed with feb68e3)

The DWARF 2-form emitter lands as backends/native/dwarf.rho:
the minimal state machine lldb reads (version 2, one file entry
naming the .rho source, standard opcodes only), one row sequence
per fn — set_address, the line notes as advance_line/advance_pc/
copy, end_sequence. A pure function of its inputs; battery_
native's new row pins the whole 76-byte two-fn fixture. The
flight's own find: the header_length patch first wrote six bytes
late (the dump probe named it). The writers' seating and the
driver threading stay CUT 3's registered second half. Beside it:
the parked session-120 stash (lower/rt_amd64/rt_arm64) verified
landed via feb68e3 and dropped — the stash stack is clean; the
coverage audit's shape recorded (218 diag rows against 309
positive suite files, 23 heap-probe fixtures, the batteries all
standalone-green after the fuel pins and the v3 closure).

### Session 124, part 5 (2026-11-05, the small hours): N1.d2 CUT 2 landed — the isel line maps, the join whole on both ISAs; the tier sweep finds the battery bands' standalone fuel debts

The Asm carries the line-note seats (marks, cursor, the pub
notes map, the knob); set_lines arms it, Asm.note_inst is the
per-inst hook, and BOTH isels' emission walks call it with the
walk's ordinal — a mark opening its line region at the current
emission position, same-line marks compressed. battery_native's
new row pins lines 5/9 at ascending offsets on both ISAs and the
knob-off form byte-identical (finish() compared); the canary
seed held. The tier sweep beside it found the battery bands'
STANDALONE debts: v2/v6 red alone under the 2^31 default (the
enumstr2 class, hidden by the gate's ambient) — both now
self-declare their budget; v3's runtime-zero-divisor row is red
standalone AT HEAD under ambient too (an assertion failure, not
fuel — registered for its own flight).

### Session 124, part 4 (2026-11-04): N1.d2 CUT 1 landed — the lower's line sidecar (the ladder's first rung, registered and flown the same night)

The debug-lines sidecar: the Lower carries the module source's
newline offsets beside the DEBUG knob and the caller's marks vec
(the wlog law verbatim — the first cut's two-level wrapper broke
on the copy-out and the tail-write probe named it: the shared-ref
append is the law, a ref reassignment is not). One mark per
statement (the whole-blocks inst ordinal at entry, the 1-based
span line); dbgl stays false on every production wrapper so the
emitted bytes cannot move — the canary seed HELD byte-identical
at the landing, the zero-cost-off law proven by the byte law
itself. battery_ir's twelfth row pins it whole (marks 2-5,
ascending ordinals, the off-form recording nothing). The ladder's
next rungs registered docs-first beside (the isel line maps, the
one-form DWARF emitter, the lldb script, the DEBUG:1 request
knob).

### Session 124, part 3 (2026-11-04): the W.weak accessor flown and reverted green — blocked on the var-nested wall exactly as registered, and the Map twin found structurally impossible

Shape (a)'s second cut (the zero-value accessors) flew: the
free-generic get_weak[T](v: Vec[weak[T]], i) -> weak[T] (the
miss answering weak.none) plus its fixture (the hit read, the
null-handle miss, the scoped target's death naming the view
dead — wrc keeps the block, rc names the life — the overwrite
seating a live view, drops=1, boot bump 66384) ran CLEAN on
boot; the self road refused at the overload pick — unify_into's
missing Weak arm, the rung-(3) coupling the var-nested wall's
own register named. Both sides reverted green (the wall's own
law); the register now carries the flight (the accessor is the
rung's simplest live probe). The second find is structural: THE
MAP TWIN CANNOT EXIST — Map's storage is []Option[V] and
Option[weak[T]] is the refused enum, so the weak-valued map
shape belongs to shape (b)'s dedicated family. The dev-efficiency
ledger's fmt row re-measured beside (the superlinearity debt
repaid ~200x at working sizes; 321.7k in 0.91s).

### Session 124, part 2 (2026-11-04): session 120's registered follow-up closed — the self runner learns the `// fuel:` header (the both-runners law)

The self runner was fuel-blind: case_fuel hardcoded 2^31 while
boot learned §12's header law in session 120. The parity seat
lands whole: the pin_u64 parse (plain digits 1..2^64-1, the
overflow belt before every multiply — the B2 law's shape, a
visible refusal on a typo), the `// fuel:` arm in
collect_headers (files), the FUEL-ONLY PRE-SCAN over the source
for block files (one scan per file, the pin riding every row;
§12: a block case takes exactly this one header), and §12's
precedence whole — a set-and-valid RHO_FUEL in the environment
WINS (read through environ; under the interpreter's
deterministic shim environ answers EMPTY, so the lever rides
the native-child road only — which is also what keeps the
battery row deterministic under the gate's ambient export), the
declared pin otherwise replacing the 2^31 default. THE WITNESS,
battery_selfrun_tail's twenty-fifth row: a generous pin runs
green, a pin of 8 traps 'instruction budget exhausted' (the pin
REACHED the engine — under the default the trivial main is
green), a '2^33' typo refuses visibly, and a fuel-declared
BLOCK file rides the pre-scan. The low-pin fixture lives under
testdata/runner (a deliberately-red-standalone file cannot ride
the suite scan — exit_typo's own precedent); the green fixture
joins the suite (out.txt 477/477, ambient and standalone both
green by the precedence law). TIERS: battery_selfrun_tail 25/25,
battery_selfrun_floor 41/41, battery_inc 9/9 (the cross-vtag
belt), selftest 2285/0, suites 477/477 with out.txt synced,
fmt canonical; vtag re-keyed 14084201699323567464 ->
10242593568088585009.


### Session 124 (2026-11-04): W.rm's store half lands — the mint sweep (§4's registered-but-unbuilt law), the both-roads remove seat, and the struct-return reseat found and registered

The uncommitted tree opened the session (out.txt's overdue
476/476 sync — verified byte-identical against a fresh run, and
the rcrm-bank's 9.8 MiB of raw dumps retired; the findings stay
banked in the session-119 record, the prototypes stay tagged).
The row's work: THE MINT SWEEP. The store's rows key on content,
so every source edit orphans the superseded row's files — the
record, its wv_ twin, its rw_ sidecar — and nothing removed
them. The manifest's schema moves 6→7, the header carrying the
mint's own coarse (the old-side anchor for re-deriving dead
sidecar paths); the sweep retires every path the old manifest
anchored that the new rows no longer own, through std.process
.unlink — which now answers on BOTH roads: the native roads'
k.unlink interception unchanged (the body is dead code,
reachability prunes it — the argv-externs' precedent), the
wasm-road plain body delegating to the preview1 twin (proven
live: unlink=0 file-gone on the interpreter, and the native
probe build + exec green with the extern pruned at isel).
battery_inc's ninth row is the witness (the plan's shape, one
real removal against a kept live trio, the coarse-change arm).
THE FLIGHT'S OWN FIND, kept honest: the first cut returned an
IncRead struct by value and the gated-read row trapped OOB at
entry through inc_row_map (Vec.get → retain on garbage, 17
pages, RHO_TRAP_DEBUG's path); standalone probes of the same
shape run green — the corruption is module-scale-dependent.
The landed shape keeps HEAD's Vec-returning rows-reader and
adds a scalar coarse walk; the reseat registers OPEN behind
feb68e3's ret-seats family. TIERS: battery_inc 9/9, irser 9/9,
ckcache 17/17, selftest 2285/0, suites 476/476 (out.txt
HOLDS), wasm-validate green on the rebuilt modules, fmt
canonical; vtag re-keyed 7629568997049732865 →
14084201699323567464, the store wiped (schema 7's plain-miss
law). The child-mint flights (inc-pair, parkdiff) wait on the
next child window — ships_sweep.sh stays the belt; the par
waves' per-record unlink and the asm-fragment index row ride
with them.


### Session 123 (2026-11-04): THE OPEN TAIL CLOSED THE SAME NIGHT — mac65's one-word cure (the stamp is not an address); the free-list theory was the bisect's confound

The mac65 open tail closed inside the hour. The bisect named
c61f27f (the free-list ladder) first bad — but that was the
CONFOUND: c61f27f is also where the hash run stamp stopped being
pointer-shaped. THE ROOT, found against the wasm twin's keep law
(`keep = stamp != 0 && (stamp == run || color == grey)` — the
entry's word0 is the RUN STAMP, an integer): the arm64 grow
parked `x12 = [x6]` — THE STAMP VALUE — as the old entry's
address, then copied [x12+0..24] into the new table; the amd64
twin parks r11 = rsi (the entry ADDRESS, a mov) and never had
the bug. One word cures it (mov x12, x6): native65 prints
`hash ok` rc 42 on the mac host and BOTH linux roads;
native66's cycle panic intact. The wrong-park was LIVE from the
seat's birth (ffd1a97) — the stamp just happened to be
pointer-shaped for three weeks, and the smoke's leg had never
been reached in between. The 75b row's arm64 pins stand at their
ORIGINAL offsets (the module-path emitter never carried the
session-121/122 stub bytes — a measurement taken mid-guard
misled the +4 re-pin; re-verified after the cure).


### Session 122 (2026-11-04): N1.elf-exec CLOSED WHOLE — all three registered reds cured in one session (wretain's stale rax; the process base frame + the code-span guard + THE MOD=00 DISP0 CURE); the smoke's 51 exec legs green and one more silent rot found beneath

The session-121 register closed whole, three cures deep. RED 1,
THE AMD64 WEAK-ELEM DEFECT: the in-repo instrument the forensics
needed was the IR dump itself — `Vec.push` stores
`k.wretain(elem)`'s RETURN into the elem slot (the retain's
result is a moved value), and amd64's wretain ZERO ARM was a BARE
RET: stale RAX (the previous call's return, a heap pointer) rode
into the slot and every null elem read Some. The fix mirrors
k.retain's own zero law (mov eax,0; ret — v5's weak-family row
pins the juxtaposed bytes); the arm64 twin returns x0 = the arg,
correct by its own form. The full weak_none_aggregate fixture
runs its six golden rows CORRECT on linux/amd64.

RED 2, THE SMOKE'S ISEL LEGS: already cured by the SIB byte —
all 51 exec legs green once the stub's [rsp] stores were legal;
the newly-reached probe-build legs found tests/ir/native87.rho
reading ByteBuf's package-private `n` (predates W.0.3.0a; the
smoke was its only runner and had been red long before) —
migrated to the published len().

RED 3, THE PANIC WALK, two cures and one withdrawal: (a) the
stub zeroes rbp/x29 before the entry fall — THE PROCESS BASE
FRAME, a deterministic chain end (arm64 had reached the null
terminator by entry-register luck; the walkerless fall-through
path needed the zero as much as the jmp form — the first
attempt sat inside the walkers guard and never emitted); (b)
THE ROOT, found by nop-bisect (a loop-bypassed binary exiting
101 proved the crash was IN the loop body): `mn_mov_r_mr`
base=rbp/r13 emitted mod=00+rm=101 — RIP-RELATIVE — so the
walk's `[r13]` fp read loaded `[rip+<the next instruction's
bytes>]` and the fp cursor chased an image word off the stack.
The SIB cure's sibling in the mod=00 escape family; mod=01
disp8=0 is the plain form. A code-span guard flew between the
two and was WITHDRAWN — redundant once disp0 landed, and its
first-symbol bound rode the mac symtab layout wrong: the mac
panicbt E2E resolved 0 frames under it (12 + ?? after the
withdrawal). After the cures: panic fixtures exit 101 with the
frame chain on BOTH ELF roads.

THE SMOKE ITSELF: 212 legs green end to end for the first time
in its rot era — and the newly-reached mac65 leg (the mac hash
engine, x27 BSS) segfaults at clean HEAD, with and without the
base-frame zero: REGISTERED as N1.elf-exec's open tail (the
next rot layer; the smoke's unrun tail behind it unproven).

PROOFS: v5 20/20 (the wretain zero pin), v6 28/28 (the 75b row
re-pinned across the arc's byte moves: amd64 1051→1059 with
in-head offsets +2, arm64 979 whole with in-head words +4), all six lang
artifacts + the six tracked mac artifacts re-minted and
exec-proofed (mac + linux/amd64), vtag re-keyed →
3814874444225030956. Laws re-learned: the mod=00 escape family
is now whole in mn.rho (SIB for rm=100, disp0 for rm=101);
binary-patch probes that clobber live bytes lie — nop-bisect at
real jump targets is the honest instrument; a bare `use ir.x`
import cannot feed `Vec[ir.x]` type arguments (the qualified
path refuses in brackets — bare imports or module-qualified
calls).


### Session 121 (2026-11-04): THE NATIVE BATCH LANDS — the ret-seats law's fn-value hole cured by its own fixture; THE ELF ROADS EXEC AGAIN (a two-byte SIB cure and a wrong syscall number); the smoke's silent rot healed; vtag re-keyed

The session-120 native batch, completed and landed whole. THE
RET-SEATS LAW (defect 30's registered shape): a row wider than
the target's result registers (5 GPR on amd64, 8 on arm64) moves
through a HEAP BOX — the callee k.allocs a block lane-packed from
the header, Ret carries the box Ref alone, the caller reloads the
lanes and k.releases the box; the lanes move as-is (counts stay
with the row). The flight found the law's OWN HOLE before it
landed: `low_fn_value_call` — the closure/fn-value call seat —
had no unbox gate, so `ret_row_box_test.rho`'s closure row
refused at isel ("a row call_fn result exceeds the ret seats")
while plain, method, and wasm shapes ran green; the seat now
mirrors unbox_call_row (CallFn res=1 → the box Ref → lane loads →
k.release → the pair's own release). The fixture seats FOUR call
shapes (plain, trait method, closure, managed-lane with a Drop
counter — drops=1 pins the count law) plus the mixed-lane control
(2 GPR + 1 float never boxes); the v6 row pins the box bytes:
k.alloc 88 = movabs rax (amd64 ×3) / movz x0 (arm64 ×3), the
managed 84 on both. The box's kind-0 ref lane parks 4 bytes —
sound under the native bss heap (<4GB, the round-trip truncates
and re-extends whole).

THE `_at` WALKERS (the native walk refusals' cure): the aggregate
ref walks folded field offsets into the walked row's vreg number
(a row+off pseudo-base) and the native recon gate refused the
mid-row is_row query; low_agg_ref_walk_at /
low_enum_ref_walk_at keep the base a true row head with the
offset riding the IDX — weak_none_aggregate joins whole on every
road (the committed trio + the floor row's self bump 66704).
The weak_get PEEK LAW both native rts adopt: Some is a peek under
the wrc pin — NO retain at the probe (the consumer's keep owns
it; the retain-on-peek form leaked +1 at every tag-only
consumer); v5's byte rows re-pinned. The Weak WIDTH LAW: the
handle is 8 bytes on native (the full pointer) vs 4 on wasm (the
pool offset) — elem stride and the match payload lane both ride
the road's own width.

**THE ELF ROADS EXEC AGAIN.** Exec-proofing the ret-seats trio
under docker found EVERY isel-built ELF image segfaulting at
start — pre-existing at HEAD, invisible because the smoke (not a
gate leg) had rotted silently red before the demos could prove
it. THREE cures: (1) `mn_mov_mr_r` base=rsp emitted no SIB byte —
ModRM rm=100 means SIB follows, so the entry stub's [rsp] stores
ate the next instruction's bytes as the SIB and wrote through
(rax,rcx,2) — every amd64 image; (2) arm64's k.sigaction rode
syscall 139 (pwrite64!) — rt_sigaction is 134 in the asm-generic
table, so the trap handler never installed and the first SIGILL
died uncaught (found by strace: the first syscall after execve
was rt_sigreturn); (3) zz_native_demo's own four bare-int
vec_of literals inferred i32 against u32 lane fields and u8 byte
pushes (the checker reports one at a time — all four fixed), and
the mac image size pin moved 32768 → 49152 (W.weak's rt rows +
N1.d1's symtab tail; exec still proves 42). After the cures:
exit-only, ret_row_box, and weak_none_aggregate run CORRECT under
linux/arm64, and exit-only + ret_row_box under linux/amd64; the
mac road never regressed.

REGISTERED (the amd64 weak-elem exec defect, found by the same
proof): on linux/amd64 only, a Vec[weak] elem read through items()
answers wrong (a null view reads Some; the full fixture segfaults
at the elem section) while mac and linux/arm64 run the same image
logic green — the wasm road is byte-clean. Binary-patch forensics
 narrowed it to the push/items path (the loaded elem is a heap
pointer 0x610338 where 0 was stored; the loop's index register
was observed holding the buffer pointer); it needs in-repo
tooling (a battery row bisecting the amd64 isel on this IR), not
container forensics. ALSO REGISTERED: the smoke's isel-image exec
legs still red past wtprobe (the walker-table fill writes into
the R+X text segment — the ELF road has no writable data segment
for it; elf_static_rw exists and is not yet seated in
build_native), and the panic backtrace walk itself segfaults on
linux/arm64 (rt.btw's fp-chain walk — visible now that the trap
handler installs). vtag re-keyed → 5130609484233551828 after the
batch bytes settled; all six artifacts reminted and exec-proofed
on the mac road; floor 40/40, selfrun 29/29 (session 120), v5/v6
green with the two new rows.


### Session 120 (2026-11-04): THE `// fuel:` HEADER LANDS — the enumstr2 canary's closure; both self_run batteries self-declare their budget; vtag re-keyed

Session 119's two standing reds were one fuel pen: the floor
battery's enumstr2 canary (and its battery_selfrun twin) interpret
the whole bootstrap compiler to build tests/ir/enumstr2.rho, and
that interpreted cost crosses the harness's 2^31 per-case default
— green under the gate's ambient 2^36 export (tools/gate.sh:37),
red standalone with `wasm trap: instruction budget exhausted`
(reproduced at HEAD state before the fix, both rows). The law is
now written (spec §12, beside the // probe: law): `// fuel: <u64>`
declares the file's own per-case instruction budget — plain
digits 1..2^64-1, anything else a VISIBLE refusal (the B2 pin
law); file tests parse it as a header, block files take the
FUEL-ONLY PRE-SCAN (a block case takes exactly this one header);
precedence is total, never a max() blend — a set-and-valid
RHO_FUEL (the operator's lever, the gate's ambient) WINS, the
declared pin otherwise replaces the default. The harness seats:
testrun.c's pin_fuel/case_fuel/scan_fuel_headers, two selftest
rows (the malformed refusal for file and block alike; the budget
reaching a block case with the knob beating the pin). The founding
declaration: both batteries carry `// fuel: 68719476736` beside
their banners — floor 40/40 and selfrun 29/29 STANDALONE
(env -u RHO_FUEL), the canary ok under ambient too, fmt canonical
on both files, selftest 2285/0, boot suite 475/475 with
tests/out.txt untouched. vtag re-keyed 9579182756837245614 →
16484349811734704122 after the battery bytes settled (the
session's native-batch edits to lower.rho/rt_amd64.rho/rt_arm64.rho
ride their own flight, stashed out of the keying window).
REGISTERED follow-up: the self runner is // fuel:-blind — its
case_fuel hardcodes 2^31 (libs/compiler/runner/lib.rho:99) —
unobservable today (no declared file crosses the self road) but
the both-runners law (cf75fa1, 9ace9f6) says it learns the header
when one does.


### Session 119 (2026-11-04): S1.3 CUT 4 CLOSED WHOLE — the fn-return tail audit, the cycle fixtures' Option move, the weak/release-aware RC re-measure banked, the null empty slice; the interpreter rider; the battery/vtag closure

Six commits. ITEM 1, THE FN-RETURN TAIL AUDIT (audit-only, no
compiler seat moved): tests/lang/agg_return_audit_test.rho pins
six return shapes — the binding move, the fresh literal, the
tail-expression block, the enum return, the projection SELECT,
the match-arm return through a scrutinee park — with drops1..6=1..6
computed by hand and bump 67120 on BOTH wasm roads; the return
tail already obeys §22-6/§23-6, this cut pins it. ITEM 2, THE
CYCLE FIXTURES' OPTION MOVE: Parent.kids Vec[Child]→Option[Child]
in weak_cycle_test.rho and strong_cycle_leak_test.rho — the Vec
construction hole retired alongside its header note (the S1.3
enum-row ownership law closed the premise), boot pins 66496→65760
and 68224→66624, the roads CONVERGE on the shape (the Δ48/Δ480
Vec divergences vanish here, no first Vec buffer; strong−weak =
864 bytes, the §1.1 red witness re-anchored). ITEM 3, THE
WEAK/RELEASE-AWARE RC RE-MEASURE banked at build/rcrm-bank/
(REPORT.md, instrument.diff, 153 fixture dumps, the 113,799-op
self-tree band dump, the 13-wat weak census — force-added past
build/'s ignore; the instrumentation itself never left /tmp/rcrm):
both no-gos re-flown on 8df725e via clean cherry-picks HOLD in the
new world (RC_XFER_RET 6 fns +12 ops, 7/7 exec-identical;
RC_PIN_ELIDE the same two fns with the same +2s, 15/15;
battery_ir 11/11 and battery_native 36/36 under both flag
states), the new-world buckets established (weak-refused 197 ops,
walker-routed 360 corpus / 1,005 self-tree stamps, select-moved
14 projections all tuple-side, the transfer class 0.07% of the
band), the prototype commits pinned by tags rc-proto-xfer-91fc264
/ rc-proto-pin-8041099, two pre-existing native isel refusals
found for the register (weak_none_aggregate_test,
tests/ir/enums.rho). ITEM 4, THE NULL EMPTY SLICE: boot's
emit_slice_lit gains the cnt==0 early exit — the (0,0) pair rides
two const lanes, no buf_alloc, no walker stamp, ptr 0 no-ops
through the pooltop guards — curing the 48-byte Vec buffer
divergence's seat A with the walker table prescan-driven (a
program with no empty literal builds the exact bytes it always
did); spec.md §1.3 writes the two-ways allocation law (the []
literal is the null pair, make([]T,0) allocates a counted block);
tests/lang/empty_slice_null_test.rho pins the law's five rows at
66640 on both roads, six fixtures re-pinned (three converged,
three named road-local residuals of seat B — boot's boxed
whole-binding struct-literal overwrites beside enum_slice_cell's
walker-pool shape). THE INTERPRETER RIDER: both call paths drop
the whole-Frame memset for explicit field assignment — the
indirect path's silent nf->pc dependency (the memset was its only
zeroing; the dispatch head reads pc first) made explicit — and
ALEN(m->imports) cached once at Exe init; zero emitted bytes
move, and the release-thunk stays held by its own gate (no
battery or gate leg carries json-class interpreted compilation;
the emission change's re-key surface exceeds a no-full-gate
pass). THE CLOSURE: four battery seats — the audit's row flipped
to assert(r.heap_bump == 67120) per the red-pin law, the
null-slice row new at 66640, the cycle pair re-pinned 65760/66624
with re-anchored comments (the leak delta 1296→864, the stale
48-byte-divergence wording replaced by the convergence wording)
— the style pass banked (five heap_bump rows unified to the
assert idiom with pins unmoved; the // probe ordering, spec §1.3's
paragraph tail, and weak_none's registered parser-coverage
struct in fmt form rode their most-related commits), and vtag
re-keyed 12548432844430327749 → 9579182756837245614 after the
battery bytes settled. The final tree: selftest 2277/0, boot
suite 475/475 with tests/out.txt byte-identical to the fresh run,
floor battery 39/40 — the sole red the enumstr2 canary, proven
pre-existing by two controls (the round's edits reverted: still
red; a pristine-HEAD worktree rebuild: still red); make test
green whole is the round's recorded run.


### Session 118 (2026-11-03), part 6: S1.3's SPEC RETIREMENT — the pre-S1.3 borrow law leaves spec.md and type-system.md; the ownership law written where the deferral note stood

CUT 4's own first item, docs-only: spec.md §1's managed-values
bullet gains the inline-aggregate carrier class (a tuple, an
array, or a managed-payload enum is headerless but owns +1 per
managed element — reads of the whole row retain, deaths release,
the projection a SELECT, the containing object's walker carries
the row inside fields, cells, and captures); type-system §11's
value-copy law names the carried counts; §22-6 and §23-6 — the
two "borrows its managed elements / copies the lanes" laws whose
deferral sentence ("the walker-engine work owns the revisit")
stood for two years of roadmap — now write the LANDED law in
place. The phase file's S1.3 register gains the ladder's flown
record (CUT 1–3 whole, the enum root's true cause named, CUT 4's
remaining items enumerated: the fn-return tail audit, the cycle
fixture's Option move, the weak/release-aware RC re-measure, the
48-byte Vec buffer divergence). The walker family's every seat
now has its law in spec/ — the binding law and the
implementation agree again.


### Session 118 (2026-11-03), part 5: THE []ENUM ELEM-WALKER ROOT LANDS — the json tree-scale corruption was the slice-copy seat's copy-aliasing hole; the family closes whole on all three roads

The registered root, reproduced and closed in one arc. THE
REPRODUCTION: opening only the two boot gates (the checker's enum
refusal + slice_walker_of's) made props2 OOM at its json section
within seconds on wasmtime ("panic: out of memory" right past
"utf8 100 ok") and grind the interpreter for thirteen minutes
into the same panic — the record's own "props2 budget-exhausted,
garbage tags in the encoder," live again. THE ROOT, found by
reading the corrupting path: json.parse builds its trees through
Vec[Json] and calls items() — A SLICE COPY — and the copy seat
admitted only rc and aggregate kinds: the fresh block stamped
nothing and retained nothing, its cells aliasing the source
buffer's payloads; the source's death walked and released those
payloads while the copy still referenced them — the encoder then
read garbage tags through the stale alias (and the parse-shaped
leaks pinned the arena until the OOM). The walker body the
original flight had verified line-correct was never the defect —
the UNSTAMPED, UNRETAINED COPY was. THE FIX is one seat widened
on each road: the copy gate admits managed-payload enums with a
per-cell tag-dispatched retain walk (emit_enum_ref_walk_mem /
low_enum_ref_walk_mem in retain flavor) and the stamp the loop
head already emits; props2's json section went green on wasmtime
in the same breath — and the interpreter that had ground for
thirteen minutes through the corruption cascade now runs the
whole fixture in 0.6 seconds.

THE SEATS BESIDE IT: boot's slice_walker_of opens for
ty_is_managed_enum kinds under the ONE-FILTER law (the prescan
and the emission loop skip a registered but NON-managed enum the
same way they skip a non-managed aggregate — no id, no fn, no
byte for the all-scalar kinds); self's stamp_slice_walker admits
managed enums through the SAME STEPS MACHINERY the aggregate
kinds ride — the cell walk IS one ERelEnum step at offset 0
carrying the plan, so the wasm gen's agg arm (wgen_enum_walk in
the loop) and the native synth's agg arm (ns_enum_plan's
diamonds inside the body block) need NO distinct enum arm at
all; the agg walker's wasm locals grow to seven (the enum
steps' plans nest from local 4 — the struct walker's own
one-local-per-depth law; the four the agg arm declared left
every nested plan reading out of bounds, wasmtime refusing with
"unknown local 5"). ACCEPTANCE: tests/lang/enum_slice_cell_test.rho
— five rows (literal death with a walked-Nothing cell, the
overwrite, the make-fill's shared-object rc arithmetic, THE COPY
SEAT through Vec.items(), and the json-parse shape with copies
stacked through two Vecs) GREEN and byte-identical on boot wasm,
self wasm (the floor battery row, heap 67248), AND self native
(the mac-arm64 artifact exec'd directly); json_test and props2
green on all three roads (props2's interpreted time 0.6s — the
cascade was the corruption, never a walker cost); both roads'
modules wasm-validate; seed.wasm HOLDS; vtag re-keyed; fmt
canonical. THE WALKER FAMILY IS CLOSED: struct fields (WAggRel),
closure captures (WEnumRel), tuple/array slice cells, and enum
slice cells all die through their walkers on all three roads —
the S1.3 conversion's last registered deferral.


### Session 118 (2026-11-03), part 4: THE SLICE-CELL FAMILY LANDS — a managed tuple element kind owns its cells' +1s on ALL THREE ROADS; the registered gap closed, and opening the stamp exposed TWO latent defects the gated-off state had been hiding

The counting law, whole: the LITERAL's element reads move their
+1s into the cells (the conversion's read law — no retain at the
store seat), the MAKE-FILL retains per cell past the first (one
fill +1 cannot serve N cells — the rc and enum fills' own arm,
now the agg arm beside them on both roads), the OVERWRITE
releases the replaced row through the memory walk before the new
lanes move in, the SLICE COPY retains per copied cell at the row
stride and stamps the fresh block, the READ projects with its own
+1s (landed in the value conversion), and the BLOCK DEATH
releases every cell through the stamped per-kind walker. THE
STAMP: self's stamp_slice_walker registers the kind's
PRECOMPUTED steps and packed lane stride beside the id (the
SDelta carries both; ls.slice_agg/slice_strides feed the wasm gen
and the native synth); boot's slice_walker_of opens for
ty_agg_managed kinds under the ONE-FILTER law — the prescan and
the emission loop skip a registered but NON-managed aggregate
kind in lockstep (the checker's pure probe over-registers; the
emit-side classification is the authority, the ids stay exactly
the walkers the table emits). THE NATIVE ARM: synth_slice_walker's
agg walker built through the shared NsWalk machinery — the cell
pointer threads as a REF through the loop's block params (the
struct walker's addressing discipline), the steps running through
the ONE emitter the WAggRel act arm and the cell body now share
(ns_agg_steps; enum steps open their diamonds inside the body
block, the advance landing in the walk's last block). The fork's
warm replay pushes the steps/stride beside the rebuilt registry
(par_warm_replay's slice table).

THE TWO LATENT DEFECTS THE OPENING EXPOSED — both pre-dating this
cut, both invisible while the stamp was gated: (1) BOOT'S AGG
SLICE WALKER WAS INVALID WASM — `nlocals_alloc = 3` pre-seeded
two phantom slots (the field means ALREADY-ALLOCATED, not a
capacity; the rc arm's own value is 1), so i/n landed at locals
3/4 against a declared 3 — wasmtime refused the module outright
("unknown local 4") and the lenient interpreter read n as 0, the
walker looping zero times: the fixture's no-read rows dropped
nothing; the fix is the one-word 1, and the walker was never
validated before because no corpus module emitted it. (2) SELF'S
INDEX-STORE TUPLE ARM SKIPPED THE RECEIVER RELEASE — the early
arm's `return` branched past the tail's `Release(base)`, pinning
the block's rc one high: the stamped walker NEVER FIRED after any
tuple-cell store (the two-cell probe read drops=1 against boot's
3 — only the store's old-row release firing); the fix releases
the borrow before the arm returns. THE FLIGHT'S OWN THIRD FIND,
caught by the standing discard row the moment the copy gate
touched it: the copy arm's nested if/else initially left the
original rc load+retain in place after the new agg branch — every
[]rc slice copy retained TWICE per cell (the WAT showed the
doubled body back to back; Vec.items() over one Inner pinned rc
at 2 and the walker's single release left it alive) — the
per-hunk bisect that isolated it ran each candidate revert
against a wiped store, the WAT diff naming the doubled emission
where source reading had looked clean.

ACCEPTANCE: tests/lang/tuple_slice_cell_test.rho — five rows
(the literal death, the overwrite, the make-fill's shared-object
rc arithmetic, the read projection, the nested enum-payload cell
through the plan's diamonds inside the slice walker) GREEN and
byte-identical on boot wasm, self wasm (the floor battery row,
heap 67104 — the roads converge on the bump), AND self native
(the mac-arm64 artifact exec'd directly); both modules
wasm-validate clean (the If type-index class's own lesson); boot
suite 472/472; the batteries green whole (ir 11, irgen 7, native
36, selfrun-floor 37, selfrun 29, inc 8, irser 9, ckcache, stmt,
front, wasm, opt, tail, kernel); seed.wasm HOLDS; vtag re-keyed;
fmt canonical on every touched file. THE REGISTER now carries one
open root: the []Enum elem-walker (the json tree-scale
corruption) — the family's last deferral.


### Session 118 (2026-11-03), part 3: the walker family's first half — the STRUCT tuple/array field walker (WAggRel) lands on all three roads; the []Tuple slice chain EMITS with the stamp gated off; the review round found the fork's stale SDelta reader

The registered open half's first cut: a struct field of MANAGED
tuple/array type dies through the STRUCT's own walker — the new
WAggRel act carrying the PRECOMPUTED unconditional steps at byte
offsets (no tag dispatch — a tuple has no tag; arrays unrolled at
plan-build time, N comptime; nested managed-payload enums riding
ERelEnum steps through the plan's diamonds, the WEnumRel shape at
the step's own address). The seats: lay's `agg_field_managed` +
`arel_steps_of` (the plan builder, `agg_field_width` the lane-row
packing the layout itself uses), walk_acts_for's aggregate arm,
layout_of's walker flag twin, irser's wdelta tag 5 + the SDelta
grown steps/stride fields, par's digest arm, the wasm irgen's
WAggRel emission, and the native synth's act arm restructured so
the agg steps emit BEFORE the enum/plain arms (each act sets
exactly one of target/enum_plan/agg_steps — the `target == ""`
guard the draft needed is gone). Boot: emit_stmt's walker seat
(emit_agg_ref_walk_mem over the field row — the same walker the
field-store's old-row death rides), the emit-side classification
ty_agg_managed, and the checker's pure probe. ACCEPTANCE:
tests/lang/tuple_field_walker_test.rho green on boot wasm, self
wasm (the floor battery row, heap-pinned 66192), AND self native
(the synth's act arm); the witness fixture's drops move 1→2 / 4→5
/ 4→5 with the struct's own death now firing (heap 66672→66624);
the GATE GREEN whole (selftest 2277/0, boot suite 471/471, every
battery wave, 259 validated binaries, the incremental pair, seed
pins HOLD on both roads); vtag re-keyed (12223586943829532985).

THE REVIEW ROUND'S OWN FIND — the fork's stale SDelta reader:
ser_sdelta grew its steps/stride fields, but par_wave1's tag-5
reader still hand-parsed the OLD three-field shape (key, el,
local_id) — every fork record with a non-empty slice segment
would misparse from the stride word on (the wave-0 twin and all
four later readers already rode rd_sdelta; only this one had been
hand-rolled). The batteries never caught it because no inc row's
fixtures stamp slice walkers into a fork record with nsd > 0. The
fix is the shared reader — the hand-parse is gone. The native
synth's plain-arm restructure beside it (the WAggRel act fully
handled in its own match arm, the R4 width-law comment intact).

THE REGISTERED GAP, carried whole: the []Tuple slice-cell family
CHAINS but does not COUNT — ck_record_slice_elem registers managed
tuple kinds (the checker's pure probe) and emit_slice_elem_walker
emits the per-kind agg walker (the stride loop over the block's
cells, shape-verified in the WAT), while slice_walker_of still
refuses the kinds and self's stamp_slice_walker returns before
registering — the stamp never fires on either road, so the
runtime counts stay exactly today's (no cross-road drop
divergence; the emitted-but-uncalled walker changes no pinned
byte — seed and suite hold). The counting seats the flip needs
are mapped for the next cut: the literal's element reads already
move their +1s in (the conversion's read law), but the OVERWRITE
on self never released the replaced tuple row (boot does — the
cross-road leak this round's probe class found, unexercised by
every standing fixture), the make-fill retains per cell past the
first on neither road for tuples (rc and enum fills both have the
arm), and the slice copy retains per copied cell for rc elements
only. The []Enum elem-walker root (the json tree-scale
corruption) stays registered behind it.

The spec's own registered revisit (type-system law 6 still spoke
the pre-S1.3 borrow law — "a tuple borrows its managed elements…
the walker-engine work owns the revisit for all inline aggregates
alike") — the enum conversion's tag-less twin, landed whole on
BOTH roads in one cut: a tuple/array VALUE owns +1 per managed
element; READS retain (path, field, index — and the projection is
a SELECT: the projected element's +1 passes to the consumer bare,
the row's OTHER counts die at the selection — the law the first
cut's double-retain find taught: the receiver read owns the whole
row, so the projection's own old per-element retain would put two
+1s on one object with one release); DEATHS release (scope ends
and param deaths through the widened scope tracking, overwrites,
discards, match scrutinee parks through the widened KeepEnt, eq
operand rows through the operand-park law, the struct
field-store's old row); the ARRAY-REP FILL retains per cell past
the first (one fill +1 cannot serve N cells); the slice-cell
stores walk the old row's memory. THE CLASSIFICATION: rc refs
(the keep/drop twins), buf pairs (the ptr lane's kernel calls),
managed-payload enums (the tag-dispatched walk), nested
aggregates recursing — weak[T] and fn elements refuse at the
checker, so they cannot appear; NON-MANAGED aggregates emit
nothing anywhere (the byte law — the suite's 469 rows and every
battery pin held untouched). THE SELF FLIGHT FIND: the fast-path
projections (single-lane elements) skipped the SELECT's
other-elements release — `return t.1` in a callee leaked the
read's +1 on t.0 (drops=0 where 1 owed; boot has no fast path,
so only self showed it); the select hoists ABOVE both paths.
ACCEPTANCE: tests/lang/tuple_agg_release_test.rho — rows across two fixtures (the split the 120-char golden cap forced: tuple_agg_release_test — let-copy, eq, scrutinee park, param death + return move, discard; tuple_agg_witness_test — the struct field store, the slice-cell overwrite + block death, the closure capture)
(let-copy, eq, scrutinee park, param death + return move,
discard, the struct field store's old row, the slice-cell
overwrite + block death) GREEN on boot AND self, the roads
byte-convergent at every row; the floor battery's new row pins
both fixtures on the self road (73952 / 66672). TIERS: selftest 2277/0; boot
suite 469/469; the battery wave GREEN whole (ir 11, irgen 7,
native 36, selfrun 29, floor 35 with the new row, inc 8, ckcache
17, stmt 50, front 54, wasm 15, opt 10, tail 24, irser 9);
seed.wasm and seed.self both HOLD (the canary seed carries no
managed-element tuples — no lawful re-pin needed); vtag re-keyed
(15308561656378966541); fmt canonical on every touched file.
THE CAPTURE SEATS, found by the family's own probe and healed in
the same cut: self's low_cap_read/cap_widths/cap_store had NO
tuple arm — the fallthrough loaded/sized ONE lane, so a captured
tuple misread every element past lane 0 (a SCALAR tuple too —
(5,6) captured, t.1 read 0 on self against boot's 6; a
pre-existing defect the conversion's probe surfaced); the arms
land lane-by-lane with the read owning +1s. BOOT'S COPY-IN LAW
healed beside it: the tuple capture copied its row into the box
BARE (the enum arm retains — "the copy-IN owns its payload +1s")
— a latent dangle the moment an escaping closure outlives the
bind; the copy-in now retains, the closure's box walker (the
family's registered cut) releasing at death. THE REGISTER that
stays open (the walker family — CUT 3's other
half): the struct WALKER's tuple/array fields (layout_of's walker
flag + walk_acts_for's classification — a struct holding a
tuple-of-managed fields leaks at ITS death today, the field read
and store now balanced around it), the []Tuple slice cells
(slice_walker_of returns 0 for TY_TUPLE), and the []Enum
elem-walker root (the json tree-scale corruption — the family's
registered investigation).


### Session 118 (2026-11-03): CUT 3's second half opens — THE OPERAND-PARK LAW lands (eq + as, both roads), self's enum `as` surface heals to parity

Opened clean at 66cb392 (session 117 committed everything). The
first flight of CUT 3's second half found a LIVE LEAK in the
CUT-1-landed surface: `==` on managed-payload enums parked both
operand rows (whose reads RETAIN under the conversion) and
released NOTHING after the compare — the leaked retain pinned the
payload's rc above 0 forever and the Drop hook never ran (probe:
drops=0 where 2 were owed, byte-identically on both roads). THE
LAW: an operand park consumes the row's own +1s — the eq releases
both rows after the result is computed (the walk is stack-neutral
above the pushed i32), PEEK-GATED: w.get() rows own nothing (the
032 masked-death law — the get's Some is a peek under the wrc
pin; the match scrutinee's keep is the one owner), so the gate
skips them — weak_during_drop_test caught the ungated first cut
RED (the drop ran inside the printf's argument evaluation,
flipping the output order). THE SELF FLIGHT FIND: the first
rho-side cut matched `NodeKind.Call` — but method calls parse as
`NodeKind.Method`, so the peek gate never took and the battery's
IN-PROCESS road over-released while the CLI check (exit-code
only, output discarded) read green — the floor battery row was
the one instrument that saw it; the fix is the one-word kind.
BESIDE IT: the `as` seat joins the same law on BOTH roads (`x as
i32` parks the row and pushes the tag — the row's +1s died at
nobody's seat; boot AND self leaked, fixed with the same
managed-gated, peek-gated walk over the parked row). HEALING THE
PARITY GAP the first as-probe found: self's checker refused the
whole instantiated-enum surface (`Option[Inner] as i32` — the old
args-empty guard; boot accepts per the spec's "enum_value as i32
yields the tag") — the guard drops to the EnumDecl check alone
and the typarity leg re-pins 176/176; self's LOWERER already
carried the tag-read row code, so the heal is the one guard plus
the operand-park walk. ACCEPTANCE: tests/lang/enum_eq_release_
test.rho (binds eq, literals ne, the non-managed byte-law row,
the read-then-die row) and tests/lang/enum_as_release_test.rho
(the tag-cast row) GREEN BOTH ROADS. TIERS (the gate GREEN
whole): selftest 2277/0; boot suite 467/467 (both fixtures'
rows); the floor battery 34/34 (the weak rows re-verified through
the in-process road after the gate fix); typarity 176/176;
battery_ir 11/11, irgen 7/7, native 36/36; seed.wasm HOLDS (the
canary seed carries no managed-enum eq); the seed.self pin HOLDS
at dba3cf17… (a false re-pin was caught and reverted — the leg-2f
canary is zz_canary over tests/canary/seed.rho, NOT the selfcli
mirror; the seed program carries no managed-enum eq either); vtag
re-keyed (9668332565083028946 at the landing). THE CUT 3 REGISTER
after this flight: the tuple/array inline-aggregate conversion
(the spec's law-6 revisit — type-system still speaks the
pre-S1.3 borrow law and hands the revisit to "the walker-engine
work for all inline aggregates alike"; the seats are sited: reads
retain (path/field/index/projections), deaths release (scope
ends, param deaths, overwrites, discards, scrutinee parks), the
array-rep fill's per-cell retain, the eq operand rows) — the
WALKER family ([]Enum elem-walker root, []Tuple cells, struct
tuple-fields) stays the registered second half beside it.

### Session 117 (2026-11-03 night): S1.3 CUT 1's self road LANDED whole — the port rebuilt seat-paired, the registered corruption never appeared, the JOIN POP LAW and a stale-vtag find fixed live

The tree opened clean at 5d2536a (the tower proven sound, the
hunt re-aimed at the port's own vreg-row discipline). The port
was REBUILT from the sited inventory in one session, landed
green: the walk (joinless per-variant diamonds, SlotGet's lane
bridge, ptr-lane kernel calls — no 2-lane dst by construction),
the pure guard (answered STRUCTURALLY: assign_es pre-registers
every enum layout before any fn lowers, so the key-only lookup
never misses and never registers — the registry-order root
cannot arise), all copy seats paired with their death seats (the
half-converted intermediate state is the LEAK direction —
verified live when the probe read drops=0 before D1 landed), the
scrutinee park on the widened KeepEnt (ety), and the JOIN POP
LAW (nkeeps retires at the match join — a pre-existing latent
double-release for stale peek keeps at every post-match
divergence). TWO LIVE FINDS fixed in the landing: the CLI
self road's first verification round mixed PRE-PORT warm inc
fragments into port builds (the un-rekeyed vtag; re-keyed
16797124669144770694 — the in-process battery road exposed the
contradiction), and with the fresh vtag the roads CONVERGE on
the probe fixture at boot's exact pin (66144). The corruption
canary never fired: enumstr2 reads `items 10 3` whole. TIERS:
selftest 2277/0; boot suite 465/465; floor re-host 25/25 (CLI,
fresh vtag) + the battery 33/33 (two new rows: the probe's self
pin + the enumstr2 canary); battery_ir 11/11, irgen 7/7, native
36/36, inc 8/8, ckcache 17/17; seed.self.wasm re-pinned once
(25188→25603, sha cacca9c8…, double-build deterministic),
seed.wasm holds. Compile-cost measured: json through the
interpreted self road 22.6s→34.3s (1.52x) — the thunk stays
registered for CUT 3. THE WINDOW'S TAIL: THE WALKER-FAMILY JOIN
LANDED (CUT 3's first half) — WalkAct.WEnumRel carries a
PRECOMPUTED release plan (the backends resolve nothing at gen
time), lay.elay_managed becomes the one classification law, the
wasm walker emits boot's walk_mem shape (byte-identical in the
WAT), the native synth restructures to multi-block walkers, and
FOUR flight finds fell on the way (the missed walker FLAG in
layout_of; the closure path's two gates; the native diamond's
BrIf overwritten by the body's exit Br — caught by the synth's
own IR dump, the fix one line; and the wasm walker's If encoding
0x40 as a type index — caught by the gate's wasm-validate leg
after the lenient interpreter passed everything, healing the
wasmtime mint's same-hour refusal). The fixture is green on ALL
THREE ROADS byte-identically (boot wasm, self wasm, self
native — the roads converge at 66016); suite 466/466; the
floor battery 34/34 with its new row; native 36/36; seed.self
re-pinned (2912eb48…), seed.wasm holds; vtag re-keyed
(113619283426086184). The full record lives in the W.weak row
(phase-w-production.md).

### Session 116 (2026-11-02 night): the irgen row flown — the dispatch tower proven sound under every inserted-block shape, the S1.3 hunt re-aimed at the port's vreg-row discipline

Opened clean (session 115 committed everything; the tree green at
81dcb27 with THE ROOT registered as the irgen's block-nesting
accountancy). The row's own flight: libs/compiler/battery_irgen.rho
— seven white-box rows over hand-built IrFuncs (gen through
gen_module, run on the in-process interpreter, values pinned): a
diamond threaded mid-chain into a match-style arm chain; a
22-block CFG with diamonds on every other arm (the 10→16 seam
class the corrupted fn rode); a loop back-edge through an appended
diamond; a diamond feeding a param'd header (the self-tail
rebind); a four-level tag-compare walk under a match arm with a
nested release diamond; early returns before a join; and a
byte-determinism row. ALL GREEN — and structurally they could not
have come out red: the tower's derivation is POSITION-UNIFORM
(loop_depth = n−bi per body, br_table arms 0..n at the head,
set_args per edge, nothing baked that an inserted block could
shift), so the registered mechanism (inserted blocks shifting a
pre-existing branch's depth or index) cannot occur in this irgen.

The re-flight's WAT evidence re-reads against the verdict: a
POSITIONAL diff of WATs whose bodies renumbered aligns different
bodies (the `const 5` vs `const 1` shift is the port's own
renumbered edge, both legal), while is[0] = the selector is the
CLOBBERED-VREG signature — the Buf2 dst row law's family (a lane
parked in the wrong slot of a multi-lane row, the neighbor vreg
holding the tag), not a CFG seam. REGISTERED in the W.weak row:
the re-flight hunts the port's own vreg-row discipline (the walk
helpers' emit_at sites over multi-lane rows) with dump-ir and a
BLOCK-KEYED wat diff, then lands the port whole with the pure
guard and the release thunk. TIERS: battery_irgen 7/7;
battery_ir 11/11 beside; fmt canonical on the new file.
