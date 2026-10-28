# Status log — 2026-10-24 … the native child's first flight

**LIVE** — the newest sessions land here, newest entry first. Covers the
Fn2 seat arc: the function-value family on both native isels, the first
self-compiled native child (wasm byte-identical, native-on-native execs
under codesign), the six latent native defects its flight caught, and
the measured memory wall beyond the 2GiB window law.

Session log of the rho roadmap: newest entry first. Cut at the
session-87 boundary out of
[2026-10-21--10-22-n1x-native-close.md](2026-10-21--10-22-n1x-native-close.md)
on 2026-10-24 (the 1,000-line archive law — the file sat at 916). The
index is [docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).

---
### 2026-10-24 (sessions 88–89) — the Fn2 family seats on the native isels: the FIRST self-compiled native child flies, its own flight catches SIX latent native defects whole, and the self-compile runs 116s to a LOUD out-of-memory — the wall is memory, not correctness

The user's hard two-tier speed targets (boot builds the compiler ≤10s:
MET at 0.38s, C-speed; the native compiler self-compiles ≤2s: the
staged arc) drove the whole day. The trigger for the seat cut: the
child build died at isel — `CloRef(libs/compiler/backends/wasm/run.rho.load$cl0)
not in the integer slice` — the privacy migration's callback closures
(run.rho's each_type family) put the first capturing fn VALUES through
the native road, and the isels had zero Fn2 seats (fn values were
wasm-only since the model's birth).

THE SEAT (the pair is a 2-vreg ROW, the code's own R1 law — not heap
cells, not the walker-table design): lane0 = the fn's runtime address
(ADRP+ADD far pair on mac — 9f57bdb's own widths 22/12; bare ADR on
linux; lea rip-rel rel32 on amd64 — Asm.rel32 already was the fixup),
lane1 = the capture box (CloRef) or 0 (FnRef). CallFn rides the Call
arm's discipline verbatim with the box as PARAM 0 (wasm's gen_call_fn
convention — every fn value takes the box; capture-free fns go through
`native_synth_fntramps`, a new driver pass mirroring wasm's
gen_fnref_tramp: every FnRef over a plain fn rewrites onto a synthesized
k.fnt$<name> trampoline that drops the box; reachability follows
FnRef/CloRef edges — 12 trampolines in the child). The mac widen arms
(model.rho, mac path only) flip BOTH Fn2 lanes to lane 1 — the 64-bit
fn address and box cannot survive the lane-0 W-form law's sxtw. The
interval walks generalized from the Buf2 second-lane special cases to
full row_w walks (a plain Call carrying a pair arg left the box lane's
home unmarked — a recycled register clobbered it into k.retain(2)).
NO lower change: the wasm road stayed byte-identical at every step
(hello.wasm f561697c…74835 held from the first cut to the last).

THE FIRST CHILD, AND THE SIX DEFECTS ITS FLIGHT CAUGHT (every one
invisible to the wasm road; four pre-existing at HEAD, two born with
the ceiling raise — all found the same day the child first ran):
1. THE DARWIN TRAP TWIN — the OOM/division lanes rode the linux
   x8/64/93 syscall seats: foreign on darwin (the write goes MUTE,
   the "exit" RETURNS, execution falls through into the next rt fn —
   k.alloc — an x30-pushing storm to the stack guard with zero
   output). emit_arm64_trap_seq_mac: write 0x2000004 / exit 0x2000001
   on the x16 seat.
2. THE WALKER-TABLE BAND OVERFLOW — the privacy tree's hash registry
   passed the 512-slot table and the fill walked over the eq/hash
   engine state, the nalloc bump cell and the gcells (a text pointer
   in the cell). Bands doubled: walkers 1..2047, eq 2048..3071, hash
   3072..4095; state/cells to 32768..32904; the registry caps now
   check the fixpoint-grown children.
3. THE NALLOC CELL SEAT — mn_add_imm's imm12 SILENTLY overlapped the
   sh bit past 4095 (the old pinned word was itself the overflow):
   the cell read landed on walker slot 16 and real images read a FN
   POINTER as the heap head — every alloc died "out of memory" at
   startup. movz + add_rr (the eq engine's IMM12-CEILING law).
4. k.fnv_str'S STALE POOL GUARD — the mac normalizer still tested the
   retired 64MiB bound while pool literals ride as window-relative
   1GiB+off consts: literal-derived pointers skipped the x27
   reconstruction and read ABSOLUTE 1GiB+off ("abc".hash() hung; the
   checker's hashed Map keys hit it at scale — the self-compile's
   parse/check SEGV). Bound to the 2GiB law.
5. THE ISEL-EMITTED reflw RECONSTRUCTION rode the same stale 64MiB
   bound (arm64_isel's dual test on every ref-width mac load): any
   program whose heap passes 64MiB mis-reconstructed pointers — the
   SECOND self-compile crash site. Bound to the 2GiB law. (The sweep
   law: `mn_movk16(mut a, X, 1024)` where the bound means a pool/heap
   limit is a retired-law smell; x16's 512 is the syscall class —
   never touch.)
6. THE PM RESOLVERS PARKED ONE CYCLE PER CALL — pm_amd64/pm_arm64
   resolved at most ONE register cycle per parallel-move edge and
   returned Ok with the remaining disjoint cycles' moves SILENTLY
   DROPPED (sha_block's loop-entry edge carries a 4-cycle plus two
   2-cycles; the middle four lanes arrived swapped — e = c's IV at
   native round 0). Park per cycle until the pair set drains, with a
   bound refusal. Downstream: the Mach-O writer RUNS std.hash.sha256
   natively for its page hashes, so the defect forger-signed every
   child-built binary (codesign rejects; exec wedges UE). Fixed: the
   child's native hello VERIFIES (codesign --verify, DR satisfied)
   and EXECS — sha256("abc") natively = ba7816bf…15ad, the standard
   vector. Plus the eprintf fd-2 string seat (nprint_str_err — the
   hole EFAULTed mute on window-relative pool ptrs) and the 1GiB heap
   ceiling with the LOUD OOM lane (the session-84 silent exit 8).
The "child refuses native93" fidelity scare was a STALE SANDBOX
ARTIFACT (a 12:00-snapshot child): the differential IR trace matched
407/407 lines; a fresh child compiles the fixture clean. Re-mint
after syncing sources.

THE MEMORY WALL, MEASURED HONESTLY: the wasm module's self-build peaks
at 2.09GiB RSS under wasmtime (wasm32 grows toward 4GiB); the native
child OOMs LOUDLY at the 1GiB window (3.1s), at a rebalanced 1.94GiB
window (116s of real work — roughly half the build; the module needs
3:50 wall whole), at 2.03GiB (114s — 48MiB more ceiling bought 2 more
seconds). The i32-lane law caps the window below 2GiB (bit 31
sign-extends under every W-form read — PROVEN by flight at exactly
2GiB). The rebalance (pool at the 2GiB top-band, 0x7C000000/0x7F000000)
is PROVEN for normal builds — hello byte-identical at every layout —
and is HELD with all numbers recorded: it lands with the memory arc,
because the squeeze alone cannot bridge the wall. The registered next
arcs, in order: (a) the compiler's memory reduction (~19KB per source
line live — free IR per fn after isel, AST after check); (b) the
unsigned-offset re-base (uxtw on pointer lanes — the 4GiB window);
(c) 64-bit pointer lanes; then the SPEED arc (RC elision — 71-93% of
self-build samples are retain/release traffic) toward the 2s warm bar.

battery_macho re-pinned whole (24/24): all 9 red rows were 9f57bdb's
LAWFUL page-alignment drift; the signature builder PROVEN sound
externally — codesign --verify passes on a fresh binary and the
one-byte-flip negative control in the final partial page makes codesign
REFUSE (the kernel really checks the raw tail page). The "all-zero
last-page hash" sighting was the zero FILL at the old read position
(cd+154), not the hash (cd+186, recomputed independently, byte-exact).

THE GATE'S OWN FIND: leg 12 (truncation fuzz) was red at HEAD — the
privacy migration made fuzzleg's GENERATED driver illegal
(`Vec[string] { buf: [], n: 0 }` touches private fields); the tool now
rides the §29 constructor surface (Vec.default()); heap_law.sh carried
the same stale idiom and rides with it. The same law family that
triggered the seat cut — the migration's reach went through tools too.

Fixtures + rows: tests/ir/native93.rho (the Fn2 shapes — named fn as
value, capturing closure, two live closures, callback;
r1=5 r2=15 r3=15 r4=5 r5=42 on mac-arm64 + amd64 exec and wasm),
native94.rho (the pool-law pins: the fnv guard + the fd-2 twin's
bytes), native95.rho (the pm cycle shapes — 8 struct-slice-loaded u32s
live across calls, exit 1..8 on a wrong lane).

Verification: the gate green whole on this tree — legs 1–11 in the
first run (selftest, suites 432/432, the white-box batteries:
battery_native 138/138, battery_macho 24/24, battery_ir 10/10, the
rest whole; both canaries byte-pinned; fmt fixpoint tier A+B; 230+
validated binaries; the wasmtime corpus; cross-runtime std.io/std.fs;
the conformance map; dump determinism; the port map; the seat law;
the ABI records; tokparity 206/206; astparity 211/211), leg 12 green
after the tool fix (fuzzleg 495/495 — a tools/ change only, no
compiler source moved), legs 13–15 re-run on the same tree: typarity
162/162, docs structure, and the native ring CI form over the PARKED
child (build/ring/zz_selfcli.mac-arm64, minted from this tree: leg 3
the child's wasm bytes == the mirror, leg 4 the child's own NATIVE
hello execs — output + exit == boot). The wasm byte law held at every
step of the arc. The parked child rides the next release cut.

---
### 2026-10-25 (sessions 90–91) — the ring closes: the FIRST COMPLETE native self-compile (7:49.44, codesign-valid, the grandchild rebuilds hello byte-identical) — the wall's root cause was the bump road never recycling; the free-list ladder lands LIVE; and the orchestrator's own two finds after the subagent quota died: the Bin-operand recon's integer poisoning and its mute-print twin

The day opened on the memory wall's honest ledger (OOM at 1GiB/3.1s,
1.94GiB/116s, check-completing at 2.03GiB) and closed with the ring
whole. The arc: E measured the root cause — the native rt's k.free was
a bare `ret`, nalloc a pure bump, so the heap held the TOTAL
ALLOCATION FOOTPRINT (the wasm kernel has recycled since session 58 —
that asymmetry was the entire wall; the true live set is ~1.66GB); the
cuts (empty-slice null pairs, the decl-identity law replacing check's
two quadratic deep-eq scans) brought check whole; F landed the RC
elision's lawful tiers (and rejected the 1.38x substitution class with
its two isel seat laws — the elision is LOAD-BEARING for the mint
since the empty-slice pairs widened the monster fns past the 32KB
slot ceiling); G ported the 0x7F000000 window and the class ladder
(quarantined behind MAC_FREE_LIST until H's find); H root-caused the
io-path UAF with hardware watchpoints — k.release's arm64 twins parked
the dying block in x19 ACROSS the walker blr, the nested release
reused it, the last cell's block was freed twice and the class list
self-linked — the STP/LDP x30,x19 pair park heals it and the ladder
went LIVE.

The quota died mid-H; the orchestrator flew the rest by hand. The
9-hunk git-apply bisect (every variant minted and flown against the
HEAD-green oracle) found: the Bin-operand ref-const reconned ANY
positive integer (lengths became 61M monsters — the 43s burn), and
narrowed to the pool band it poisoned the driver's own pool-base
arithmetic (the movk #3,lsl32 slice — x27 rides at 12GiB — the
child-built native hello ran rc=0 printing NOTHING). The producer-side
recon cannot tell construction from use; the class belongs to the
consumers (the load-base law, the lane-0 SlotGet recon) — the Bin
recon is gone. The `false &&` orphan on the SlotGet feed-class guard
was restored with it.

THE NUMBERS: boot -> module 0.38s (<=10s MET); module -> child 3:53
(wasmtime); child -> child 7:49.44 (the first-ever completion 7:00.34),
codesign-valid; grandchild -> hello 0.452s, byte-identical (f561697c),
runs. The churn probe: 562.7MiB bump vs 138.5MiB ladder. The speed
ledger toward the 2s bar: the elision's classes measured 1.1-1.2x on
generated code; the registered next arcs are the substitution class's
frame work, module parallelism, and the warm incremental cache.

Verification: the gate green whole on the final tree (the parked child
re-parked from it; the native ring's leg 4 — the child's own native
hello — prints and matches boot). corpus 432/432; battery_native
138/138; battery_macho 24/24 (the nalloc row re-measured at 464); both
canaries byte-pinned, no refresh; seatlaw; fmt fixpoint everywhere.

---
### 2026-10-26 (session 92) — the 32KB ceiling falls: the split-frame law (the far seat through x28) opens the substitution-class elision's registered blocker

The speed ledger's next registered arc was the substitution-class
RC elision (measured 1.38x on generated code) — rejected whole
because its frames cross the isels' 32KB slot ceiling, and the
elision itself is LOAD-BEARING for the mint (WIN=0 cannot mint).
This session cut the ceiling itself.

THE LAW: on mac-arm64 every frame-slot access past the STR/LDR
imm12 reach (32760 = 4095 scaled words) now seats through the FAR
SEAT — x28 = sp+off materialized per access (movz; ADD X28,SP,X28;
the register-base access). x28 is the callee-saved register the
allocator never touches (the pool is caller-saved x0..x9,x12..x15
only), never a scratch, never written by the rt — dead between
its accesses by construction. The far arms live in the isel
helpers themselves (arm64_spill_store/load_r, the dspill twins,
the dflt S/D dispatch), so every site that routes through them —
the call parks, the reloads, the param landings, the LR park and
its epilogue reload (now helper rides) — is far-seated whole. The
amd64 twin dropped its 4096-slot sanity cap (emit_slot_modrm's
mod=10 disp32 tail already seats every offset; nothing else
capped). The arg-window reads keep their named refusals (the
S-compensated window is its own deferred law), with one real fix:
the landing-read guard now fires only when window params EXIST (a
paramless monster fn was refused by dead conservatism).

THE CUT'S OWN CRASH, found by the first exec: `ADD X28,SP,X28`
must ride the EXTENDED-register form (8b3c63fc, option=011 UXTX)
— the shifted-register twin reads Rn=31 as XZR, not SP, so the
first draft silently added ZERO and parked x30 at absolute
0x85d0 (= lr_at itself, SIGSEGV in the prologue). mn_add_sp_rr
now carries the clang-pinned word; every far form (str/ldr x/d/s
register-base over x28) is pinned against the system assembler
and asserted in battery_native's white-box row, beside the NEAR
byte law (under the reach the words are the pre-cut era's own —
existing frames' bytes unchanged; the self canary
byte-identical).

THE PIN: tests/ir/native96.rho (generated, 8.6k lines) — main
seats 4284 slots (34272 bytes): 4200 i32 + 60 f64 + 20 f32 lets
all live across one barrier call, then summed. RED on the pre-cut
module: "frame over the 32KB slot ceiling ... wanted 34272
bytes". GREEN on the cut: all three native roads build, the
mac-arm64 artifact (3310 far adds, the LR park among them) execs
byte-identical to the wasm road — i=26457922 d=2655.0 f=285,
exit 0. The battery carries the fast white-box pins (seam 70b
rewritten — the hand-built 4200-seat fn now BUILDS on both isels,
each artifact carrying its class mark: the disp32 tail on amd64,
the far-seat ADD on arm64; +1 byte row, 139/139) — the full-
fixture E2E cannot ride the interpreted battery (one build runs
minutes under rho run, past the 45s case cap), so the gate grows
leg 2h: the self MODULE on the wasmtime road (the sandbox method,
own cwd + request file, no selfcli-lock contention) builds
native96 on all four roads and scans the mac artifact for the
far-seat ADD in mass (3310, the arc's own flight number).

The seat is open: the substitution-class elision re-flies on it
next (the 1.38x prototype's two isel seat laws), toward the 2s
bar.

The re-flight flew the same evening (sandbox, tree untouched
beyond the commit): RC_ELIDE_WIN_MAX 24 -> unlimited. Both mints
green — the unlimited mint is the FAR SEAT'S FIRST REAL FLIGHT
(the compiler's own monster fns seat through x28, 3:44.8) — but
the verdict is NEUTRAL: cuts 5890 -> 6706 (+816), child proxy
(compiles the compiler to wasm) 4:32.8 vs 4:33.4 same-day
baseline — inside noise. THE INSTRUMENTED MINT'S MAP: 103,969 RC
ops seen, 6,706 cut — 6.4%. The budget was never the binder; the
LAWS are (the window scan is BLOCK-LOCAL, plain Refs and Weaks
refuse outright, borrowed anchors close windows). The
substitution class's 1.38x territory is real but it lives in the
97k uncut ops — the next class needs cross-block windows or an
ownership-transfer analysis, not the knob. The budget stays 24 in
the tree (neutral knob, no landing); the split-frame seat it
blocked is open for whoever designs that class.

---
### 2026-10-26 (session 92, later) — the next RC class flies and hits its own law: the A-class profile (47,286 plain-Ref ops, 14,723 window-eligible), a 3.35x cut measured — and TWO defects, one fixed, one standing

THE PROFILE (instrumented mint, the honest map of the 97k uncut
ops): A=47,286 retains refused by the TYPE gate — ALL plain Ref,
ZERO Weaks — with G=44,952 stayed releases as their twins (92k of
the 97k mass; cross-block D=1,971 and ownership B=2,551 are
sideshows). The window law holds for 14,723 of them (Aelig, a
read-only probe). THE CLASS: the Ref window — same window+owns
laws, the substitution reproducing k.retain's OUTPUT contract
minus the count traffic (k.rn_norm on mac — the normalize leaf
with k.retain's own dual test; the bitwise +0 copy on
linux/amd64 where k.retain is bitwise). The mint: 22,470 cuts vs
6,706 (3.35x), 1,237 fns, the child 425KB smaller — and the
child dies at its first request parse (collections_test rc=139,
the walker-recursion cascade on corrupted counts).

DEFECT 1 (FOUND AND FIXED — the W-form truncation): the bitwise
copy emitted as ADD W3,W0,W17 — the 32-bit W-form — because the
retain's dst rides a PADDED I64 reg_tys entry (native_lower_rc's
pad law) and the isel's ref-width guard checks reg_tys[dst]==Ref;
the truncated copy = the raw window offset without x27 = wild
loads. THE RETYPING LAW: the elide seats the copy's dst row as
Ref outright (f.reg_tys.set(d, Ref)) so the guard fires; on mac
the rn_norm call replaces the copy outright (the call seats x0
whole). Byte-level forensics: the module dumps each's image bytes
via label_offset; the W-add was visible in the prologue diff.

DEFECT 2 (STANDING — the shared-anchor loop interaction): with
the fix in, a TWO-WINDOW loop kills it. Vec.each$i32's shape: the
loop header's receiver-borrow (retain(self)→6; load self.n;
release) and the body's element borrow (retain(self)→13; loads;
sretain(elem); slotsets; release) — EACH WINDOW ALONE CUTS GREEN
(the WSEL selector matrix, verified twice), BOTH TOGETHER = the
cascade (xmini: 3 pushes + each(fn{printf}) — rc 139, no output,
first iteration). The IR streams dump clean (retain r1→11 kept,
its release kept; r0's pair cut; counts balanced on paper); the
emitted bytes differ only in the two call substitutions. The
mechanism is unidentified after IR dumps, byte diffs, the WSEL
matrix, and lldb walks (the crash is a walker storm 32KB-deep in
a corrupted heap — the first corruption site was not reachable
before the stack died). The repro chain lives in /tmp/rcx (the
xmini fixture, the WSEL selector, the window/operand dumps, the
EACHIMG byte dump); the class is NOT landed — the tree stays at
3f45e41. The next session's entry: find the first-corruption
site (a watchpoint on the Vec's count word at the first each
call), or bisect the two windows' EMITTED code against the
stock's by substitution order.

The honest speed ledger: the A-class is the real territory (the
only lever measured to move the cut count at scale), it is one
defect away from measurable — and the split-frame seat it needed
is landed and proven.

THE SECOND DEFECT'S FULL MECHANISM (chased to the word, same
evening): the crash is NOT recursion — it is `str x3,[sp,#0x7ff8]`
emitted INSIDE Vec.each's callback park, executing every loop
iteration, marching nothing — writing 32KB past a 96-byte frame
until the guard page. The chain: sel.slot_of is pre-filled -1
(arm64_isel:1141); the copy's dst vreg 13 parks at the CallFn
with slot -1; off = -1*8 = -8; the near form's mask
`(-8/8 & 4095)` = 4095 → imm12 4095 → [sp,#0x7ff8]. VREG 13 =
LANE 1 OF THE FN2 CALLBACK ROW (11,12)+(12,13) — the CallFn's
args park row tails unconditionally, and stock assigns slot 8 to
the same vreg 13 (verified by trace: SSTOCK13 slot=8) through a
path the cut disturbs — the needs-scan's CallFn arm (1315-1348)
should mark it and every gate checks green on paper; the precise
law that stock's 13 rides and the cut's 13 loses is the one open
question (next probe: slot_needs[13] + the coloring's order
membership at 2870 in both builds). The tools that cracked it,
all in /tmp/rcx: the WSEL selector (per-window cut control), the
window/operand IR dumps, the EACHIMG image-byte dump via
label_offset, the NEGSLOT/PARK13/ARGPARK isel traces, and the
lldb watchpoint (the Vec's count NEVER moved — the object was
never the victim; the stack was). THREE genuine laws recorded
for whoever finishes: (1) the W-form retyping law (landed in the
sandbox, correct); (2) A HOMED VREG THAT PARKS MUST HAVE A SLOT —
the R5 pre-pass pattern extended to every park clause is the
likely fix; (3) the mask `& 4095` on negative offsets is a
silent-corruption seat — a named refusal (or the far seat's
`off > 32760` extended to `off < 0`) belongs in the helpers.

AMENDMENT (the same evening, the last probe): the W-form
RETYPING law recorded above is itself the row-breaker — d=13 was
LANE 1 of the Fn2 callback pair at 12, and reg_tys.set(d, Ref)
dissolves the pair the needs-scan's row-walk relies on (the
grouping that carries lane 1 to its slot). THE CLEAN NEXT MOVE:
drop the retyping entirely and substitute via a CALL on ALL roads
— k.rn_norm on mac (the normalize leaf, already built), a 2-byte
bitwise twin (mov rax,rdi; ret) on linux/amd64 — a call dst
seats x0 whole (no ref-width guard needed) and never touches
reg_tys, so the row structure and its slot law stay intact. That
plus the park-needs-a-slot guard (the R5 pattern) is the class's
landing shape.

THE SECOND DEFECT'S LAST THREAD (the session's final probes, the
hard stop): the causal chain is now complete to the marking. The
cut drops Release(13) -> vreg 13's interval shrinks [20,27] to
[20,22] -> the live-across marking at the mid-window sretain call
(stock's accidental slot source) vanishes -> the coloring never
seats 13 -> slot_of[13] stays -1 (the pre-fill) -> the CallFn
park's row-tail clause stores at the masked -1 (-8 & 4095 = 4095
-> [sp,#0x7ff8]). The attempted fixes: the row-tail slot law
(marking args' tails unconditionally in the needs-scan) did NOT
take — because the needs-scan sees the CallFn's args as (11, 27)
while the walk's park sees (11, 12, 27): **AN ARG IS GAINED
BETWEEN THE PASSES** — the elem row's Reg(12) joins cargs after
the needs-scan ran. Where that insertion happens (the params
landing's pm? the walk's own arg materialization? a second
pass over a rewritten stream?) is the next session's entry
point — one probe: dump cargs at BOTH passes with the block/inst
index, and bisect the pass order in isel_one_mac_arm64's head.
The call-form substitution (k.rn_norm on every road, the
identity twins built for linux/arm64 and amd64) is in the sandbox
and correct; the WSEL selector, the dumps, and every trace ride
/tmp/rcx. THE LAW for landing: whatever pass inserts the row arg
must ALSO mark its lanes in slot_needs (or the park must grant a
slot on demand BEFORE the frame is sized — impossible mid-walk;
the pre-pass is the seat).

---
### 2026-10-26 (session 93) — THE A-CLASS LANDS: the Ref window class cuts 22,516 ops (3.36x) and the native self-compile drops 7:49.44 -> 5:41 (1.37x user time, 1.40x in the best run) — three laws en route, one of them a latent HEAD defect the landing heals

The registered entry (an arg joins cargs between the passes)
unraveled in one probe: nothing joins — the PARK's set is
[Reg(pr), Reg(pr+1), ...args] (BOTH pair lanes as bases; the tail
rule off lane 1 drags ITS row tails into the park) while the
SCAN's set carried only the pair base. THE PAIR-LANE MIRROR: the
scan now pushes the second lane too — it marks exactly what the
park parks. Vreg 13 seated at slot 8 (stock's own seat), the
xmini stack smash gone. THE SAME ASYMMETRY IS A LATENT HEAD
DEFECT: algorithms_test and props_test SEGFAULT at pristine HEAD
(the live-across interval accident that seated their tails does
not hold there) — std fixtures never rode a native gate lane, so
nothing ever saw it; the mirror heals both (the differential
scan's only remaining "diffs" are those two rows, patched green
vs stock crashing).

THE SECOND LAW (the allocator exception): clone_test still
crashed — the dmini strip printed orig=0 (should be 1). k.alloc
returns rc=0 blocks; the +1 comes from the retain at the binding,
NOT the call — but rc_def_owns's Call arm marked alloc results
owned, so a window anchored on one opened with no count of its
own and the interior release fired the walker at 0 mid-window
(the read raced its own drop; the full clone_test poisoned the
free lists — the x11=9 freelist pop). rc_def_owns now excludes
k.alloc/k.buf_alloc/nalloc. THE THIRD LAW (the call-form
substitution, from the prior session): k.rn_norm on every road —
mac's leaf is k.retain's own dual-test boundary minus the count
ops (word-for-word pinned in the battery, finish_branches — the
raw finish() leaves the branch offsets zero, the artifact pins
ride the resolved form), linux/amd64 are the identity twin.

THE MEASURED ARC (all on this tree's own module, the sandbox
method): mint 3:42.2 green, cuts 6,706 -> 22,516 (1,236 fns);
the differential scan across print/std/lang fixtures IDENTICAL to
stock everywhere stock runs; the child proxy (compiles the
compiler to wasm) 4:32.27 -> 3:39.67 same-day pair (1.24x); THE
FULL NATIVE SELF-COMPILE 7:49.44 -> 5:41.07 (465.76s -> 339.76s
user = 1.37x; the best run 325.18s = 1.43x) — F's 1.38x prototype
number CONFIRMED; codesign valid; THE GRANDCHILD SEED CANARY
BYTE-IDENTICAL (the ring law holds through the elided child).
F's number was real; the budget knob was never the binder.

Pins: tests/ir/native97.rho (the allocator-exception shape —
the clone chain, the shallow alias, the mutation through it) +
battery_native +2 rows (the E2E build row x3 roads + wasm; the
three leaves' bytes — mac word-for-word, the twins ret-only /
mov rax,rdi;ret), 141/141. Verification: the gate green whole in
this commit's own run. The <=2s ledger: 5:41 cold; the next
levers stay module parallelism and the warm cache, and the A-class
frame is proven — deeper classes (cross-block windows, D=1,971)
now have both the seat and the method.

---
### 2026-10-26 (session 93, later) — the post-A-class profile: the remaining 5:41 lives in the RT KERNEL BAND (the rc dual-test pair, the string builders, the normalizers), and the x26 hoist attempt (its own honest break)

THE PROFILE (timestamped phase timeline + slide-corrected raw-byte
decode of the sample PCs — trace-time offsets drift from the final
layout, so byte-level decode of the SAMPLED binary is the only
truth): lower = 226 of 228 seconds (99% of wall; per-module cost
uniform, ~26ms/fn); inside it the hot code is NOT user fns but
the RT BAND — the top shapes by raw bytes: the 2GiB DUAL-TEST
PAIR (movz x10,#0; movk x10,#0x8000,lsl16; cmp) riding EVERY
remaining rc boundary call (retain/sretain/release/rn_norm/
srelease — ~81k uncut ops each paying 2 instructions + fetches
to rebuild a constant), the k.alloc ladder/scrub loops, and the
string-append family. An earlier fn-map mapping that named
hash_fold_row 59.5% was WRONG (the map came from a differently-
laid-out traced child — the zero-call probe disproved it in one
run; the raw-byte decode is the correction).

THE x26 HOIST (attempted, NOT landed): x26 = the free callee-
saved register (the x28 far seat's twin), 2GiB set once at the
entry head, every dual test becomes a single cmp — 21 sites
replaced (18 rt triples + 3 cbz-variants + 2 isel recons).
xmini/clone/drop_generic green; collections_test dies at rc=139
in a byte-copy loop reading a bad string pointer, x26 correctly
holding 2GiB at the crash — the break survived the systematic
sweep (no leftover cmp sites, no x26 clobberers in the pool or
rt, the cbz-variant order preserved). The experiment rides
/tmp/hx for the next session (the candidate nobody checked: the
ISEL's 2 replaced recons — revert just those two and retest;
their load-path normalize may interact with the load's OWN x10
usage downstream).

THE STRATEGIC MAP for the <=2s ledger: the remaining cost is
per-OP rt overhead on an ~81k-op mass — the levers in yield
order: (1) the ownership-transfer class (the 32k window-closed
Refs — the real next elision), (2) the x26 hoist (once the break
falls), (3) cross-block D (+2k), (4) module parallelism (the
structural 2-4x, multi-session). The A-class's 1.37-1.43x was
the proof the method scales; the seat and the toolchain are all
in the tree or the sandboxes.

AMENDMENT (the same evening): the x26 hoist's break fell — nmemcpy
and k.strcat2 run TWO normalizer cmps off ONE const setup, and
the blind triple-replacement deleted the setup leaving the second
cmp on stale x10 (the exact wild-src crash; the sweep missed it
because the leftover grep keyed on the first operand). With the
multi-cmp sites fully converted (22 sites total) everything runs
green — AND THE MEASUREMENT KILLS IT: the self-compile 6:04.57
user (363.66s) vs the A-class baseline 5:41.07 (339.76s) — a NON-
WIN, likely noise-negative. The 2GiB pair rides the I-cache for
free; the dual test's cost is the cmp+branch, not the constant
materialization. The hoist is NOT landed (the tree keeps 278e70b;
/tmp/hx carries the working version for the record). THE HONEST
LEDGER: the A-class (1.37-1.43x) remains the session's win; the
remaining levers by expected yield: the ownership-transfer class
(the 32k window-closed Refs), module parallelism, cross-block D.

---
### 2026-10-26 (session 93, night) — the ownership-transfer class's first cut measured: THE SIBLING CROSSING IS A ZERO-YIELD NON-WIN (the histogram counted interior namers, not breakers)

THE CUT (implemented whole in /tmp/ox, differential-clean, then
measured): the window law's tier-3 scan breaks on ANY inst naming
r — but a namer that is itself Retain(r) RAISES the anchor's
count; the proof only needs closure on count-DROPPING shapes, so
crossing sibling retains is strictly SAFER. The instrumentation
histogram said 83% of named closures (10,824 of 13,040) were
exactly Retain(r) namers — the chained-copy idiom. The crossing
was applied at the tier-3 gate (only IrOp.Retain(Val.Reg(r3))
with r3 == r crosses; Release(r)/stores/slotsets keep breaking),
instrumentation stripped, the module rebuilt (0 errors), quick
fixtures green, and the FULL DIFFERENTIAL vs the landed A-class
module byte-identical on collections_test/clone_test/
drop_generic_test/native96/native97.

THE MEASUREMENT KILLS IT: the fresh child's full native
self-compile cuts 22,512 (1,236 fns) vs the A-class baseline's
22,516 — ZERO within source drift (the crossing's own code in
driver/lib.rho shifted a handful of windows). The 10,824
histogram population was INTERIOR namers — retains sitting inside
windows whose scan STILL dies at a later release/store/breaker —
not first-breaker populations; crossing them only extends dead
scans deeper into the fn. The wall time 6:10.61 (369.15s user vs
339.76s) is contention-suspect (a second zz_child was visible
mid-run; load 2.5) but irrelevant: zero yield means NOT LANDED
either way. THE REACHABLE breaker classes stay what they always
were: N:release 2,073 + N:store/slotset ~137 (count-dropping and
aliasing — the law itself keeps them closed) and blkend 7,182
(the cross-block class, the harder dominance proof). THE HONEST
LEDGER RE-RANKS: module parallelism is now the top lever (lower
= 99% of wall, ~26ms/fn uniform, 12 cores idle); cross-block D
second (~+32% cuts ceiling, ~1.1x); the x26 and the crossing are
the session's two measured dead ends. /tmp/ox carries the
crossing for the record; the tree keeps 278e70b.

THE PIVOT (per the registered plan): the module-parallelism arc
begins — threads/Shared/Atomic are in the language since
0.2.3h h3/h4 (the concurrent protocol, the threads profile, the
allocator lock); the lower phase walks modules SEQUENTIALLY
today (the run.log order: io, collections, driver, lex, parse,
ty, pexpr, modsys, check/*, ir/*, backends/*, ~2339 fns whole).
The seam: check stays sequential (the graph's dependencies),
lower goes per-module parallel (each module's IR is independent
once the checked graph + layouts exist), emit stays sequential
in module order — the artifact stays byte-identical to the
sequential build (the same emission order, the same bytes; the
wasm road keeps its byte law untouched, the native road gains
the parallel lower only).

---
### 2026-10-26 (session 93, night cont.) — THE NATIVE THREADS SEAT IS IMPOSSIBLE RAW (the kernel forces _pthread_start): the module-parallelism arc rides FORK instead

THE PROBES (C, syscall(2) + lldb, this machine, macOS 26 arm64):
the threads profile's spawn lowers to a WASI import (wasm-only);
a native seat would need raw bsdthread_create. SYS number is 360
(0x168 — 331 is the intel-era number, returns 0 silently). The
kernel ACCEPTS the call (thread port returned) with x2 == x3 ==
an attr struct (readable neighborhood; with CUSTOM the 3rd param
is the attr pointer too) and flags 0x090008ff (TSD_BASE|CUSTOM|
QOS) — but the thread's ENTRY is always _pthread_start in
libsystem_pthread.dylib (lldb: thread #2 stops at
_pthread_start+68's brk #0xc473, the cookie check), even with
TSD_BASE dropped: the kernel boots bsdthread_create threads
through libpthread's entry unconditionally, and _pthread_start
validates the pthread struct (cookie x16 vs x0) before running
any user fn — a hand-forged image with no libSystem cannot
satisfy it (the struct is private/versioned; faking it is
OS-fragile). Threads on the native road are DEAD without a
libSystem link lane (a whole writer arc: LC_LOAD_DYLIB, dyld
fixups, GOT/stubs — registered as the far-future alternative).

THE ROUTE THAT LIVES: PROCESS PARALLELISM VIA FORK — fork/pipe/
read/write-fd/wait4 are plain BSD syscalls (2/42/3/4/7), no
libSystem anywhere; the rt already writes fd 2 raw (eprintf).
THE DESIGN (registered, the arc's shape): the fork-parallel
native build. Parent: load+check+layouts serial (the graph is
checker-complete before lower — ck.ginsts is the checker's own
instance list, so the WHOLE fn work list is enumerable pre-lower
with deterministic ordinals: modules' plain fns+methods, prelude
plain fns, then ginsts). fork K workers (COW shares the checked
graph free); worker k lowers fns k, k+K, ... (lower_into_native
is per-fn pure over ck/ls/es), runs the per-fn pipeline, isels
into its own Asm, and pipes back (ordinal, bytes, labels, fixups,
branch notes) — the Asm builder already expresses EVERY cross-fn
reference as a label (rel32 fixups; branch notes width 26/19/21/
22/12 incl. the ADRP+ADD far pair), so no IR serialization ever
crosses the pipe. Parent reassembles fragments IN ORDINAL ORDER
(byte-identical to the sequential build by construction — same
fn order, same bytes, the same finish_branches math at global
coordinates), then the writer runs once. Two known seams to mind:
the callee sigs table (built from lowered IR today — workers need
it check-derived or two-wave), and the cross-fn rewrites (mac
print's pstrs pool + the kcall rewrite must be per-fn-local or
parented). Expected yield: lower = 99% of the 5:41; K=8-12
workers → ~3-10x on the wave, ceiling set by the serial
load+check head.

---
### 2026-10-26 (session 93, night end) — THE FORK SEAT LANDS: the proc family (fork/getpid/pipe/wait/exit + the io ride) whole on the mac road, the parallel build's foundation proven by exec

THE CUT (cut 1 of the module-parallelism arc): five raw-syscall
leaves in the mac rt band — k.fork(2), k.getpid(20), k.pipe(42),
k.wait(7 = wait4 any-child), k.exit(1) — each the |0x2000000 x16
class, the negate-under-C error law (the io family's own), the
exit leaf bare svc (the nexit noreturn law). Seven prelude
anchors (native_fork/getpid/pipe/wait/exit/read/write) ride a
native-only interception at the lower's anchor block (road 3
only; the wasm road lowers the plain dummy bodies — compiles,
never runs; the linux native roads REFUSE BY NAME — the mac
window heap is the seat's own, the twins join with the arc's
port); native_read/native_write reuse the k.io_read/k.io_write
leaves with the slice's data lane (the dual test heals the
window ptr in-leaf). The driver links the family conditionally
(wants_proc: fork/getpid/pipe/wait/exit travel together) and the
kcall whitelist names all five.

THREE MAC LAWS THE FIRST EXEC CAUGHT (each a probe under lldb,
each now pinned in the leaf/anchor comments): (1) THE RAW FORK
LAW — darwin's kernel hands the CHILD its own pid in x0 too
(observed at the svc return: child x0=0x116ef = its own pid);
the POSIX return-0 is libSystem's wrapper work, invisible to a
raw-syscall image — getpid() == the fork return names the child
(k.getpid's reason to exist). (2) THE SNAPSHOT LAW — Vec.items()
hands a SNAPSHOT: the first pipe leaf wrote the fd pair through
an out-slice ptr and the live Vec read zeros (lldb: the stores
landed at the snapshot's data, fds.get(0) stayed 0); the fix is
NO out-cell — pipe composes rfd | wfd<<32 into the x0 return
(lsl/orr), and read/write anchors document that a READ INTO a
snapshot must be consumed THROUGH THE SAME VIEW (the fixture's
law). (3) svc errors return POSITIVE errno under C (the io
family's law, inherited — every leaf negates under b.hs).

THE PROOF: tests/ir/native98.rho (the full worker protocol —
pipe, fork, the getpid side test, the child builds 16 bytes,
ships them through the pipe, exits; the parent reads THROUGH THE
VIEW, waits, compares — "frag ok", 3x stable) and native99.rho
(the isolation probe: the child branch taken, exit sticks,
"reaped true"). Battery_native +2 rows (141 -> 143): the five
leaves' byte pins (rt_emit_pt_arm64_mac + finish_branches, whole
leaves pinned — fork 28B, wait 44B, exit 12B, pipe 36B incl. the
composed pair's d3 60 7c 21 / aa 01 00 00) and the roads row
(mac builds the fixture, wasm compiles it, BOTH linux roads
refuse the exact named text). THE CANARY RE-PINNED in the same
commit (the prelude's seven dummy fns shift every wasm artifact;
two fresh builds byte-identical, the new sha rides the tree).
The ring's parked child re-minted through the fast wasmtime lane
(3:46; the interpreted leg-2 path stays the CI form).

Verification: GATE GREEN whole in this commit's own run (27
legs: selftest + suites + 143/143 battery_native incl. the new
rows + canary on the fresh pin + fmt fixpoint + 230 validated
binaries + the corpus + the parities + the native ring with the
re-parked child: grandchild wasm == the mirror's bytes,
native-on-native runs). CUT 2 (the fork-parallel lower itself)
rides the registered design above — the seat it needs is now in
the tree.

---
### 2026-10-26 (session 93, the cut-2 night) — CUT 2a LANDS (the IR codec, inert) + THE LAZY-REGISTRATION LAW fully diagnosed: cut 2b is the renumbering

THE MEASURED SPLIT (timestamped phases, the sequential self-build):
load+check ~2s; LOWER 265.4s (68%); rewrites+rc 23.8s (6%); isel+
write ~100s (26%). The hybrid architecture (wave-1 ships IR,
wave-2 ships Asm fragments; the parent keeps the cross-fn middle
tail verbatim) stands; the expected yield ~4.3-4.8x (~1:25).

BUILT AND PROVEN (the /tmp/fx record): the IR codec (driver/
irser.rho — all 33 IrOp variants, every Val/Ty/Term shape; the
decode side rides OUT-PARAMS — the wide-row seat law refused
rd_irfn returning IrFunc by value; f64 rides std.wasm.f64_bits +
the local inverse, round-trip pinned over both zeros, inf,
subnormals, and nan's canonical fold), the Asm fragment codec +
merge (parasm.rho), the module-isel head/tail extraction
(isel_par_head/one/tail_arm64 — VERBATIM seams, byte-neutral:
native96/97/98 artifacts byte-identical through the refactor),
the full two-wave orchestration (work-list flattener mirroring
the sequential walk, fork/reap/read/reassemble, the PARK:n knob
in zz_selfcli), and THE PAR PROOF: PARK:4 == PARK:0 byte-for-
byte on every closure-free fixture, and the ALL-SERIAL mode
(PARK:99) byte-exact including closures.

THE BLOCKER, FULLY DIAGNOSED — THE LAZY-REGISTRATION LAW: the
lower registers walker layouts into ls.walkers LAZILY with
GLOBAL-SEQUENTIAL ids in first-encounter order — closure capture
boxes (low_closure: wid = len+1 at each push) AND GENERIC-
INSTANCE layouts (lay.rho's layout_of_inst, the same lazy law).
A strided fork's private COW registrations collide, and the
interleaved NON-closure items shift the ids (a closure-only
serial pre-phase is NOT enough — the instance registrations ride
every generic-using fn, nearly all of them). The propagation
sub-mystery also fell: rho's Vec is {buf, n} with n INLINE — a
push mutates the struct copy it runs on; the sequential driver's
ls grows through the lower's INTERNAL mut-lw chain (every hop
mut, copy-out at each return) — a helper-frame serial phase
cannot grow the driver's binding, the DRIVER-FRAME inline loop
can (proven by the wasm fallback's counters), and a
lower_fn_all_t2 write-back (ls = lw.ls) works on the module but
SIGBUSes boot's interpreter (the scaffolding was reverted — the
inert cut needs none of it).

CUT 2B — THE RENUMBERING (the design, ready): workers ship their
walkers-delta KEYS (the closure fname / the instance signature)
in encounter order beside each fragment; the parent replays the
registrations in (ordinal, encounter) order against its own ls —
idempotent by key, the ids match the sequential build's own —
and remaps every WalkStamp/WalkStampId/WalkStampReg id in the
decoded fragments local->global. Then un-gate. The parked record
(/tmp/fx) carries the whole body — the gated par_wave1 in the
driver, parasm, the backends extraction, the knob — every piece
compiles and the proofs above hold.

LANDED THIS CUT (inert, byte-neutral by the gate's own run): the
IR codec + its battery row (battery_irser.rho — split from
battery_ir at the interpreted-memory cliff; a synthetic fn
exercising every op shape round-trips byte-for-byte), the
closure fixture (tests/ir/native100.rho — the two-phase law's
probe), and the boot prelude's seven anchor decls (the forward
sync of 97f501a's self-side prelude — boot's own canary re-pinned
in the same commit per the law; cut 2b's driver code needs them
the moment it lands).

---
### 2026-10-27 (session 94, the cut-2b night) — THE RENUMBERING WORKS (all fixtures byte-exact incl. closures + generics); the self-compile's last blocker is THE PARENT-SIDE MEMORY CEILING (the sequential build rides <3MB under the window wall)

BUILT AND PROVEN (all in /tmp/fx, unparked and LIVE): the full
cut-2b renumbering — the wlog/slog/clog delta logs (Lower fields,
written back through bare-Vec mut params, the funcs-accumulation
copy-out law; the wasm road rides dummy logs, zero change), the
Ty codec (26 variants incl. the nested Fn/App/Array forms) and
the CmpSlot codec (incl. CEnum rows), the driver-side REPLAY
(keyed idempotent by (ordinal, encounter) — the ids match the
sequential build's own) with the stamp remaps (WalkStampId/Reg =
walker ids, WalkStamp = the SLICE-ELEM registry id, EqStep/
HashStep = the compare-registry id), and THE PROOF: PARK:4 ==
PARK:0 byte-for-byte on native96/97/98/**100** — the closure
fixture and the generic-heavy fixture both GREEN. The full fork
ran: 8 workers at ~270% CPU (PARK:8 dies at 8×COW footprint —
PARK:4 fits), all fragment files written with pid-unique names
(the stale-file trap killed — io_open lacks O_TRUNC), all four
streams parsed whole, the replay ran, ordinals 3..416 replayed.

THREE DEFECTS THE NIGHT CAUGHT (each found by probe-bisection,
each a law now): (1) THE DOUBLE LOWERING — the seq loop ran
after a successful par wave (24+24=48 fns; cut 2a's gate never
needed the wrapper) — the seq lower is now fenced behind
park2==0. (2) THE WORKER-GLOBAL ID LAW — the slice/cmp registry
ids are WORKER-STREAM-GLOBAL (continuous across items), not
ordinal-local: the CRef children (ix=8,9 in a 7-entry segment)
proved it — the deltas now ship their ACTUAL local ids
(SDelta/CDelta.local_id) and the replay pairs ride them. (3) THE
STDERR-OFFSET RACE — forked children inherit the parent's file
offset: concurrent eprintfs overwrote each other (the vanishing
panic lines) — child prints stripped.

THE LAST BLOCKER (fully localized, the next cut's first move):
"panic: out of memory" in the PARENT during fragment-file parse
— the sequential self-build rides <3MB under the 2GiB window
ceiling, so even ONE read_file copy (2.6MB) + the out-vecs
overflows it (the string-backed reader saved two copies and it
still died at the same ordinal 416 — the txt itself is the
straw). THE FIX (design ready): per-RECORD fragment files —
each worker writes its item's fragment as its OWN small file
(build/parw1_<k>_<pid>_<ord>, ~1-5KB each; the parent's peak
extra = one item's txt + its decoded IR); the parent opens/
parses/discards per record, never holding a whole stream. The
directory entry count (~2316/worker) is the only new cost. The
alternative (a chunked streaming reader with a reused window +
partial-record carry) is registered as the fallback.

THE HONEST LEDGER: no parallel self-compile timing yet (the OOM
walls it); the fixtures prove the renumbering's CORRECTNESS
completely (PARK:K == PARK:0 on every shape class incl.
closures, generics, the proc anchors). The 5:41.07 baseline
stands. /tmp/fx carries the whole body (gated off in the repo;
the repo rides e4b2b94).

---
### 2026-10-27 (session 94, 02:40) — THE PARALLEL SELF-COMPILE FLIES: 3:01.77 wall vs 6:55.52 sequential (2.3-2.4x); the byte law needs one more divergence class (the IR-dump bisect is the registered next move)

THE BREAKTHROUGH: the per-record fragment files (build/
parw1_<k>_<pid>_<ord>, each ~1-5KB, the parent opens/parses/
discards per record) broke the OOM wall — the parent's peak
extra dropped to one record's text + its IR. THE PARALLEL
SELF-COMPILE COMPLETED, TWICE: 2:52.93 wall / 312.80s user
(pre-es-replay) and 3:01.77 / 297.91s (with the es replay) vs
6:55.52 / 412.15s sequential SAME-TREE — **2.3-2.4x wall, and
the USER time dropped 27%** (the fork+COW+per-record pipeline
does less total work than the sequential single walk). exit 0,
the artifact runs, 2447 fns.

THE FOURTH LAZY REGISTRY (es): the enum-row registry (lay's
elayout_of_inst → es.push) is ALSO lazy and per-worker — the
EDelta stream (tag 7; ser_elay lives inside lay — the ELay
fields are package-private; a mk_elay constructor + a lay-side
Ty serializer bridge the package line) rides home and the parent
replays it into its own es, keyed idempotent. All four fixtures
stay PARK:4 == PARK:0 byte-exact through the whole stack.

THE REMAINING DIVERGENCE (the honest ledger): the parallel child
vs the sequential child still differ ~7.9MB of 9.8MB (same
length — pervasive renumbering, not corruption; the child RUNS).
The suspects, in order: ls.entries (layout_of's lazy cache —
consulted by the parent's post-phases?), the pool/rt band
ordering, or a fifth registry. THE REGISTERED NEXT MOVE (30
minutes): the IR-dump bisect — `rho build --dump-ir` (or the
driver's dump path) on the SAME tree with PARK:0 vs PARK:4,
diff the two IR texts; the first divergent fn names the
registry. /tmp/fx carries everything (the probes, the persisted
fragments, the bisector skeleton in driver/zz_rp595.rho).

---
### 2026-10-27 (session 94, 03:20 close-out) — THE FIFTH LAW (the bisect's verdict): THE LOWER IS REGISTRY-WARM-UP-ORDER-DEPENDENT — 27 fns' IR differs structurally; wave-0 pre-warming is the registered design

THE BISECT CASCADE (three digests, all decisive): (1) the fn
digest (name + inst count over the reassembled funcs) — 2347/2347
IDENTICAL; (2) the rc-elision cut totals — 23,404 == 23,404;
(3) THE STAMP DIGEST (per-fn rolling hash over WalkStampId/
WalkStamp/EqStep/HashStep ids) — **27 fns DIVERGE** (first:
check_impl_decl 28 vs 307; variant_ctor_ty seq=0 par=9 — a fn
with NO registry ops in sequential HAS one in parallel at the
same inst count). Wave-2 exonerated (wave-1-only builds show the
same divergence).

THE LAW: the lazy registries do not just NAME things — they feed
BACK into lowering behavior. A generic instance's layout_of_inst
CREATES the layout (assigning walker = len+1, stamping the IR)
when absent but REUSES silently when present; the cmp registry's
marker/plan dance likewise. Sequential at ordinal N has every
registration from ordinals 0..N-1; worker k at its ordinal N has
only ITS OWN stride's — so the worker lowers a STRUCTURALLY
different IR for fns whose behavior crosses the warm-up state.
The renumbering remap cannot heal an IR that differs in shape.

THE REGISTERED DESIGN (cut 2c): WAVE-0 PRE-WARMING — a first
parallel wave lowers every ordinal DISCARDING the IR but
collecting the four delta streams; the parent replays them into
its tables (every key now known); the REAL workers then fork
against the fully-warmed tables and their lowering becomes
lookup-only (order-invariant, deterministic IR). Cost: 2x the
parallel lower (~2x90s) — still ~2x total vs sequential. The
alternative (making the lower warm-up-invariant at the source:
layout_of_inst stamping the walker at USE when absent) is a
compiler-semantics change with its own determinism proof. The
session's ledger: the parallel self-compile FLIES (3:01 vs 6:55,
user -27%), all four fixtures byte-exact, and the last law
between the fork and the byte-perfect child is now named and
costed. /tmp/fx carries the whole body with every probe.

### Session 94 final datum (03:50): wave-0 ATTEMPTED same-night — fixtures 97/96 stay green, 98/100 REGRESS (the warm table changes the real wave's lowering vs the cold sequential walk — the fifth law cuts BOTH ways); the stamp-digest bisect on native98 (seconds per cycle) is the next session's first move. /tmp/fx carries wave-0 live; the repo stays docs-only.

---
### 2026-10-27 (session 95, dawn) — THE COMPLETION LAW LANDS IN THE SANDBOX + the idempotent box law; fixtures ALL GREEN; the last 11 divergences named: the CHECKER-RE-ENTRY fns (the cmp/eq registry's own warm-up law)

THE CUT 2C STACK (all in /tmp/fx, all fixture-proven): (1) THE
COMPLETION LAW — assign_layouts pre-registers every generic
STRUCT instance from ck.ginsts (its own deterministic check
order) and assign_es every generic ENUM instance; the lazy
first-use registration retires and the table is COMPLETE before
any fn lowers. (2) THE IDEMPOTENT BOX LAW — low_closure reuses
a seated capture box by its unique fn-name key on re-lower (the
bug the WK-probe caught was a one-line overwrite: `wid = reuse`
immediately clobbered by the unconditional `wid = len+1`).
(3) Wave-0 rides fresh tables (the warm workers lower against
assign-layouts-fresh state; the four delta streams ride home
through bare mut Vecs — the reliable copy-out law — and the
DRIVER replays them in its own frame: instances REBUILT via
layout_of_inst with the real ck, closure boxes seated as
projections).

PROOF: all four fixtures (97/96/98/**100**) PARK:4 == PARK:0
byte-exact. THE SELF-COMPILE: 3:53.19 wall / 349.37s user (par)
vs 7:26.90 / 443.42s (seq) — 1.9x wall, user -21%.

THE REMAINING ELEVEN (identical before and after the completion
law — the law correctly retired the INSTANCE registries, these
are a different surface): check_impl_decl 28→307,
variant_ctor_ty 0→9, field_ty 0→342, stmt_check 0→9,
match_exhaustive 0→9, payload_slots 10→16, low_method 28→307,
fmt_hole 0→9, tuple_show_parked 0→9, low_generic_target 63→342
(+1 more) — ALL CHECKER-RE-ENTRY fns (expr_ty paths the lower
re-enters) whose LOWERING OUTCOME differs: seq emits NO registry
op, par emits ONE (ids 9/307/342 = the cmp/eq band) at the SAME
inst count — the compare registry's own warm-up law (a pre-
planned cmp entry makes the lower emit an EqStep/HashStep
directly; cold it emits a different op of the same count). THE
REGISTERED FINAL MOVE: complete the cmp registry the same way —
pre-register every impl-Eq type's layout in the completion pass
(the checker knows the Eq impls; cmp_plan_of is deterministic
given the layout) — or accept the warm cmp table as the
SEQUENTIAL default (run the same warm pass before the seq loop;
both roads see identical tables, the byte law closes by
construction).

---
### 2026-10-27 (session 95, morning) — THE SYMMETRIC WARM closes the fifth law: ZERO divergent fns (2263/2263 identical IR digests); the byte law stands at 34 BYTES (two movz pool offsets +1, the signature cascade)

THE SYMMETRIC WARM (the byte law's closer): the sequential road
now runs the SAME wave-0 warm pass (fork 1 warm worker, collect
the four delta streams, driver-frame replay — instances rebuilt
via layout_of_inst with the real ck, boxes seated, slices/cmps/
enums keyed) BEFORE its own loop — both roads lower against
IDENTICAL tables from fn 0. THE PROOF CASCADE: all four fixtures
PARK:4 == PARK:0 byte-exact; THE FULL SELF-COMPILE: **zero
divergent fns** (the per-fn stamp digest over all 2263 — every
WalkStampId/WalkStamp/EqStep/HashStep id identical). THE BYTE
LAW: 34 bytes remain (was 7,969,848) — TWO movz x2,#imm pool
loads at 0x201b0/0x20314 differing by exactly +1 (imm16 2054→
2055, 2048→2049: one pool ENTRY before offset 2048 is one byte
longer on the par road) plus the 32-byte code-signature cascade.
The remaining suspect: the value pool's first-use seat — the
worker lowers with a PER-WORKER pool and the parent's
lower_native_pool re-seats; a one-entry dedup drift between the
worker's pool and the parent's rebuild is the named next probe
(dump the pool table both roads — the builder's own table, one
print, minutes).

THE TIMING (honest, probes still compiled in): par 4:20.39 wall
/ 367.67s user vs seq 16:36.27 / 987.93s (the seq road now pays
the symmetric warm's 2x lower — the PAR road is the artifact
road; its fair baseline vs the OLD seq 7:26.90/443.42s is
1.71x wall / 1.20x user with the warm included, and the warm is
removable from the par road now that the completion law retired
the instance registries — the next cut trims wave-0 to the cmp/
box surface only). The probes ride stderr and add image bytes;
the landed cut strips them.

### Session 95 final probe: THE POOL TABLE IS IDENTICAL (2421/2421 entries, every offset+length equal) — the 34 remaining bytes are TWO movz-low16 immediates differing by +1 (not pool offsets; adjacent address pairs in early fns) + the signature cascade. The IR digests: zero divergent fns of 2263. The next probe (registered): locate the fn containing 0x201b0 by scanning for the fn-label map in the writer's debug form, or dump the Const operands feeding those two movz sites (a +1 in an address constant's low half — the macho_pool2 ADRP+ADD far-pair seat or a stack/walker-table base). /tmp/fx carries the full body with every probe; the repo rides docs-only (7e6bfc5).

**THE LANDING'S OWN TWO FINDS (the same day)**: (1) boot's
test-runner children SEGFAULTED on every `use driver` battery —
battery_stmt's `use driver` pulled the par body (~1,938 lines)
into every battery closure and the forked interpreter children
crossed an arena cliff (0/24 signal-11 blocks, deterministic on
a clean machine; the pre-reboot "wedges" were the same fault on
a degraded host — 16 unkillable UE processes, 7.7GB swap, fixed
by the reboot). THE CURE IS ARCHITECTURAL: the par body moved to
its own module — libs/compiler/par.rho (the knob, the waves,
the replays, the remap, the workers, the dummies) — and the
driver kept the ORIGINAL sequential build_native_os (restored
verbatim from the tree, its lower_into calls lifted to the mut-ls
form). Every `use driver` closure is the historical weight again;
zz_selfcli is the sole importer of the par lane (`use par;` +
par.build_native_os_par). THE PARK SENTINEL (-1 = cold
sequential, 0 = the pair's warmed road, K = the waves) keeps the
batteries' byte pins on the historical cold-lane artifacts and
the self-build pair on its warmed law. (2) the selfrun lane's
clean-return law: a wasm main returning 0 never rides proc_exit,
so the runner reports its -1 sentinel — the native101 exec row's
exit assert rode that law (out1 equality is the pass condition).
Post-reboot gate: front 47/47, ir 10/10, irser 1/1, macho
24/24, native 144/144 (the native101 row in), floor 21/21.

The extracted form's pair re-proof rides the next native mint
(the interpreted lane is 3h; the parked child predates the _w
twins and cannot check the current sources) — the extraction is
pure code motion of the proven monolith; the byte law's proof
record (zero-diff pair, 225/81/17 tables) stands for the code
as landed.

**THE ELISION HISTOGRAM (the same evening's measured redirect)**: the
cross-block RC-elision class was prototyped in a sandbox (the full
report + diff held in the flight record) and the verdict is an honest
near-negative that REDIRECTS the arc: over 9 rc-heavy fixtures (113
fns, 293 RC ops, 90 cut by the landed pass), the uncut retains split
67% borrow-anchored (the anchor-ownership law refuses) / 30% true
escapes into consuming call args and returns / **3% cross-block —
exactly one instance**. The structural find: THIS IR HAS NO PHI JOINS
(block params exist only on multi-flight loop headers; if-arms flow
by dominance), so the cross-block class is not "release in block B"
but "ONE owning retain, releases duplicated per exit arm" — the
prototyped all-releases single-owner cut fires exactly once and is
correct (9/9 artifacts byte-output-identical, exit-identical), a
marginal lever not worth its complexity (not landed, the neutral
law). The mass lives elsewhere: **173 unpaired scope-exit releases
(85% of uncut ops)** — the named next class is release-side
ownership-transfer analysis (the scope-exit law plants a release at
every arm; a def whose +1 crossed a call boundary could transfer
ownership instead), then enclosing-object pin analysis for the
borrow-anchored 67%. More window geometry has no constituency in
this IR.

**THE VEC-DEFAULT FIND (the debt's premise retired)**: the standing
"Default for Vec[T] missing" debt dissolved under investigation —
the impl EXISTS (W.0.3.0a's §29 constructor surface, std/collections
line 28) and there is no derive(Default) in the language (§25 grows
Eq/Hash only). The residue is a BOOT-ONLY checker divergence, proven
by instrumentation: inside any trait-impl member body, Vec.default()
(the self-less associated ctor) refuses under boot ("field 'items'
is 'Vec[i32]' but the initializer has type 'Self'") while the
SELF-HOSTED compiler accepts and runs every probed shape. Root
cause: boot checks impl bodies for all modules BEFORE std's
graft/pin pass reaches the node (check_module_annotations' owner-
gparam merge), so pick_overload's want lane sees gparams=0 with a
raw SelfT ret and its arity gate (keyed on the MEMBER's gparams)
never fires; the self twin keys the same lane off the OWNER STRUCT's
declared gparams (static information, check/lib.rho:4430-4460, with
instantiate_method binding Self inside the clone) and so never
diverges. Two fix proposals registered (the pass-order split —
structurally honest; the lane fix — mirrors the twin but must not
re-run the unguarded gparam merge, which doubles on a second pass);
the battery row is drafted red-on-boot-today. Banked: the fixture
(tests/diag/vec_default_impl_body_test.rho) and the full report
(docs/status-log/2026-10-27-vec-default-boot-divergence.md); the fix
is its own boot arc (trust-root surgery + the canary law), not a
side-quest. Second wave noted: generic-fn bodies fail in BOTH
compilers at default$T lowering — a separate, larger surface.

## Session 95 (Oct 27, night): the flip's first full compile — the ARM-EDGE ORDER defect, mint #3's death and the 0.76s repro

The wave-2 gate flip (`if park2 > 0`, par.rho's isel dispatch) was
fixture-proven but never WHOLE-compiled: fixtures don't compile
par.rho, and pre-flip the `if false &&` constant-fold removed the
expression subtree before isel ever saw it — the flip's own shape
had zero compile mileage. The first two builders to attempt it
refused identically:

- the build/ring parked child (Oct 26 vintage, no PARK line in its
  parser) died at `isel_arm64: a block edge must move a row whole
  (reg 8151 -> param 8069)` — first blamed on vintage (it predates
  the split-frame and A-class commits), then
- the 0.76s BOOT-INTERPRETED repro proved TODAY's compiler refuses
  the same shape: `let r: Result[[]u8, string] = if c { fb = true;
  produce_row } else { produce_row };` — mint #3 (2h27m into its
  lower phase) was doomed to die at isel on the same fn and was
  killed to save the hour.

THE DEFECT (ir/lower.rho, low_if + low_arm): the join block's
PARAM order is carried-names-first (carry_params runs before the
value param is seated — a 1-lane i64 param for every name assigned
inside an arm), value-last; low_arm fed the edge VALUE-first,
carried-after — with both present, the row value landed on a
1-lane carried param and the isel's row-whole edge law
(iselh.rho:3134 `term_edge_pair_ok`, pinned white-box in
battery_native rows 1509/1517) refused the width mismatch. The
trigger needs all three of: a row-typed if-EXPRESSION value, a
side-effect statement in the producing arm (the statement makes
the assigned name carried — without it the join has no extra
param and the single value edge is aligned), and a non-comptime
cond (comptime_bool folds the if inline — no join at all; this
masked the shape in every small fixture). low_match was audited
and is CLEAN (its value param seats before carry_params, both
sides consistent — the mirror that exposed low_if as the lone
defect).

THE FIX: low_arm feeds the edge carried-first, value-last —
matching the join's own param order (the missing-else path's
carried-only args stay prefix-aligned exactly as before; the
want-without-else shape remains checker-forbidden). Proofs: the
red/green ladder on /tmp probes (edge1 = the flip's exact shape,
edge8/9 the isolated pair — non-comptime cond with/without the
side effect; red re-proven by stashing the fix, green with it);
tests/ir/native102.rho lands the shape as the standing fixture
(all four roads build, mac execs 0 — the fallback flag's 108 mark
rides the carried param); battery_native +1 row (145); canary
BYTE-IDENTICAL (the fix is provably additive — every previously
accepted program had aligned edges, the misordered IR was always
isel-refused, and the wasm road walks the AST so it never saw
the join); battery_ir 10/10, battery_irser 1/1 unchanged.

Method notes for the ledger: (1) a parked child's VINTAGE bounds
what it can compile — the request-channel PARK line postdates the
build/ring child, and "refused" there says nothing about today's
compiler until the same shape is probed through boot (0.76s, the
sandbox-cwd channel method); (2) the flip's proof obligation was
always the SELF-build, which is why mint #4 (RHO_FUEL=2^42 — the
fuel gate killed mint #4's first attempt in seconds) rides the
fixed tree; (3) interpreted-mint failures are informative, not
wasted — mint #3's doomed hour bought the isolation of a real
language defect no wasm-road test could ever see.

## Session 95 (Oct 27, night): the release-side transfer class CLOSED no-go — the 85% histogram's own decomposition

The elision histogram's named next class (85% uncut = unpaired
scope-exit releases -> ownership-transfer analysis) was built,
measured, and honestly retired in one arc. THE LAW: reads always
retain (low_path), so a bind's +1 never moves to a consumer; the
only transfer seats are call args/params, the return tail, field
stores, and GSet's retained rhs — the fn-value receiver is a
BORROW by law, killing the largest idiom from the class. THE
MASS (119 fixtures, 293 fns, 5,271 RC ops dumped): the transfer-
dead pairs number NINE (~0.4% of uncut) — the 85% decomposes
instead into ~50% retain-dst temps whose elision windows broke on
SIBLING retains (679 receiver/element borrows — the enclosing-
object pin analysis is the real next class) and ~50% owns-def
scope deaths that are LEGITIMATE, never transfer-dead (the
caller-side interprocedural pair analysis is their only road).
THE PROTOTYPE (RC_XFER_RET, const flag, default OFF): correct on
the whole corpus — fires on exactly the 4 predicted fns, +8 ops,
all artifacts byte-identical, batteries green — and is NOT
landing: ~0.2% of uncut releases sits far below the measured
neutral floor. Banked: build/rc-bank/ (report + diff), the
prototype commit rides the rcwt worktree (91fc264, durable in
.git). The negative result is the deliverable: it redirects the
RC campaign to the two named real classes with their risks
pre-assessed.

## Session 95 (Oct 28, early hours): THE BOOTSTRAP LADDER — the 3h mint demoted to audit path, and the chain that closed wave-2

THE WASMTIME FIRST-MINT (the session-85 experiment finally flown):
boot compiles the compiler to wasm in ONE SECOND (2.2MB module,
C speed), wasmtime JITs it, and the FULL native self-build (2501
fns, sequential — the wasm road has no fork) runs in 4:16 —
**42x under the 3h interpreted mint**. tools/bootstrap.sh lands
the ladder as law: parked child -> wasmtime first-mint ->
interpreted mint (audit only, zero-tools from-zero). A fresh
machine is ~5.5 minutes to a parked toolchain: make (1 min) +
build (1s) + wasmtime (4:16) + park.

THE CHAIN (child7 := the wasmtime-minted child, today's sources
whole): fixture pair BYTE-EQUAL + exec; full par (wave-1+2)
206s exit 0 — the flip's fork-isel road runs the whole tree;
full seq 717s; **THE WAVE-2 BYTE LAW: ZERO DIFF** (PARK:4 ==
PARK:0); gen-3 PARKED to build/ring (the pre-wave2 child kept
beside it). All three timings rode a machine sharing a core with
mint #4 — honest contention, stated. The flip's whole-tree
compile now holds across THREE provenances: the wasmtime-minted
child (this chain), the boot-interpreted mint #4 (in flight,
past lower+rewrites at press time), and the lower fix's own
red/green ladder. When mint #4 lands its child must be
byte-identical to the wasmtime child (same sources, same compiler
logic, hosts differ) — the cross-host parity check the byte law
predicts; a diff there is a finding, not a nuisance.

## Session 95 (Oct 28, ~01:40): CUT B'S E2E GREEN — and THE GENERATION-LAG LAW

The native run lane's end-to-end proof ran against a child minted
through the wasmtime lane from the landing tree: the fixture
executed THROUGH THE CHILD'S RUN VERB on the native row (dispatch
stderr: 'run: native mac-arm64 via macho (signing: ad-hoc self
(in-writer))'), under env -i PATH=/nonexistent — no tool could
have been invoked; the exit code 42 and stdout both relayed; the
content-addressed run-cache cell (sha256-16 of the source)
exists, codesign -v VERIFIES it (the external tool verifies
only), and it execs to 42 standalone. The script's own set -e
killed it at the child's rc=42 — patched in the banked copy
(build/natrun-bank/e2e_cutB.sh); the manual assertions completed
the ladder.

THE GENERATION-LAG LAW (the gen-4 lesson): a child's EMISSION
LOGIC comes from the BUILDING compiler's vintage, not the target
sources' — gen-3 (pre-NATRUN) building today's sources produced
a gen-4 with NO exec seats (run_host probed -1, the run lane
silently fell back to the VM — exit codes identical, only the
missing dispatch line and run-cache told the truth). The toolchain
ladder therefore advances one generation per hop: a new backend
feature reaches the parked child only when a NATRUN-era compiler
builds it (the wasmtime lane or a boot mint — both interpret
TODAY's sources; the parked child alone lags one behind).

## Session 95 (Oct 28, 03:4x): mint #4's fuel death — the audit path's own fuel law

mint #4 (boot-interpreted, 2^42 fuel, the fixed tree) died at
~5h with 'wasm trap: instruction budget exhausted' — inside the
isel tail, the one segment no prior mint had ever reached (mint
#3 was killed at lower; #1/#2 died at 30min) — so its duration
was uncharted and the 2^42 estimate inherited the blind spot.
Loss contained: the wave-2 proof had already closed through the
wasmtime child (the chain, gen-3 parked, the commits landed);
mint #4's only remaining value was the full-tree cross-host
parity, which the fixture scale now carries: **zz_pareq and
native102 built through BOTH hosts — boot's interpreted self
road and the wasmtime module road — byte-identical artifacts**
(same compiler sources, same logic, hosts differ; the parity law
holds at every scale testable tonight). THE FUEL LAW: the audit
path rides 2^46 (64x the burn observed before death), stated in
tools/bootstrap.sh with the measurement — bump again if an
audit ever traps there. The interpreted self-build's true total
cost stands at >5h: the audit path's price, never the
bootstrap's.

## Session 95 (Oct 28, morning): the RC campaign's fn-local road closes — the pin class refuted by its own law

The second named real class (the enclosing-object pin analysis, the
679 sibling-broken borrows) closed NO-GO with the mass decomposing
under the law: 684 of 686 are read-into-TRANSFER temps (reads
whose +1 legitimately MOVES into field stores or call args — real
ownership, uncuttable fn-locally; receivers ARE transfers by
lower.rho:6182-6197, elements are owns-defs), leaving 2 borrows —
pin yield +2 ops = 0.05% of uncut, ~42 ops of the self tree's
~81k RT band. The naive sibling admission REGRESSES (−6); the
bounded-scan guard is load-bearing (an unbounded body re-walk is
unsound — the crossing-window splice, demonstrated); the +38 body-
re-walk lever is named but not prototyped. The prototype
(RC_PIN_ELIDE, flag-off commit 8041099 in /tmp/rcpinwt) fires in
exactly two fns, +12 calls, all 22 artifacts exec-identical,
batteries green — and does not land. VERDICT: the fn-local road
is EXHAUSTED; the interprocedural class (CalleeSig consume-vs-
borrow table, field-store pairing, all-exit-arm proofs — spec'd
whole in build/rcpin-bank/REPORT.md) is the RC campaign's only
remaining road, an arc of its own.

## Session 96 (Oct 28 evening): I-2 THE TABLE REPLAY lands — the warm wave's read cut, and the seat law it forced

The second speed-arc cut (incremental.md §6): the par build's warm
pass — a second FULL lower whose only product is the four delta
streams — now replays CACHED streams on a gated hit, and the real
lower still runs whole. The mint: `build/inc/warm` (the manifest's
own fence law around schema 1 — VTAG, road, stride, item count,
THE GRAPH DIGEST over every module's path + file digest in
g.modules order, the warm digest the streams rebuild — then per
ordinal the wave's four segments verbatim, the trailer). The read:
`inc_warm_try` gates every header field, decodes the streams, and
the caller replays them through THE SAME `par_warm_replay` — the
block extracted from the two inline copies the symmetric warm
landed (one seat for both roads now; the extraction is the
refactor this cut owed the tree, and the format law went structural
with it: the delta-row codecs live once in irser.rho, the wave
writer, the warm reader, the store builder and the store scanner
all calling them). The belt: a hit whose rebuilt tables drift from
the stored warm digest REFUSES LOUDLY (a gated drift is an
implementation bug, never a miss). The knob: `INC:0` on the
selfcli request pins the warm-lower road (the pair's cold column).

**THE SEAT LAW (the cut's own find)**: the cache rides fork-capable
seats only (`inc_fork_ok` — one probe fork). The interpreted and
wasmtime seats' `native_fork` is the stub; their park=0 road has
ALWAYS silently fallen back to the COLD sequential lower (the
symmetric warm never ran there), and their artifacts are the cold
tables' bytes — pinned nowhere but honest. Probing the find:
hash_law built interp(cold) vs native(warm) DIVERGES (char 20586,
the checker-re-entry class — the eleven divergences live on any
lazy-registration fixture); letting a stub seat read a native
store would flip its tables cold→warm and MOVE its bytes. The
gate makes that unrepresentable: no fork, no store.

**The witness law the battery taught**: the production roads never
lower against the live warm walk's tables — BOTH roads replay the
streams, and the replay's kind-1 instance REBUILDS carry nested
registrations (a cmp key can seat at an earlier ordinal than its
delta rode: same set, table-local order). The replay digest, not
the live digest, is the warm state; I-2's battery row (3/3 in
battery_irser) mints the streams, takes the REPLAY digest as the
witness, and proves the store's read replays to exactly it — plus
the negative ladder: wrong stride, drifted graph (the same tree
rooted at another path), corrupt body byte, truncated tail, empty
store — every one a silent miss. tools/inc-pair.sh carries the
native-seat E2E (three builds per fixture: INC:0 / mint / hit, all
byte-identical, the hit printing `warm-from-cache`; plus the
stride gate — a park=0 build never reads a park=4 store).

**THE TIMING ROW** (the fresh child, the whole self tree,
PARK:4, three builds): warm-lower 210s / mint 214s / **hit 174s**,
all three children BYTE-IDENTICAL. The hit deletes the warm wave
— a parallel lower, ~36-40s of wall (~19%) — and that is the
honest ceiling of the whole-graph gate: an edit anywhere misses
(the graph digest) and re-warms; narrowing the warm gate to the
changed surface is I-3's rebase work, and the tail (rewrites,
isel, write) is I-4's. Foundation cut, measured.

Recorded not fixed: I-1's omission note named per-item closure
digests for I-2; they move to I-3's key work — no reader exists
until records are read, and the warm gate's whole-graph digest is
strictly stronger for everything I-2 reads. The parw0/parw1 wave
files accumulate in build/ untidied (io has no remove seat) — a
hygiene row for its own cut. INC_VTAG 1789749135945244355 (96
files); the canary re-pinned in-landing (the compiler's own bytes
moved with the sources).

## Session 96 (Oct 28 evening, II): N1.d1 PANIC BACKTRACE lands — the banked delivery integrated over I-2

The session-95 agent's banked row (built in /tmp/panicwt on the
pre-I-1 base, /tmp/panic-report) applied to the I-2 tree TEXTUALLY
CLEAN (the promised disjoint regions held — par.rho's tail and
driver's build fn against I-2's warm sections), re-verified whole
at integration: selftest 2277/0, battery_native 151/151 (the
re-measured pins hold — I-1/I-2 moved no native bytes, so the
agent's numbers carried straight over), battery_macho 24/24,
battery_irser 3/3, ir/front/stmt green, the CANARY byte-identical
(the row touches native backends only; the wasm road never sees
it), and the E2E re-flown: panicbt built through the interpreted
road, exit 101, the header + fp-chain walk resolving l11..main
through the runtime symtab, text deterministic across runs, the
build byte-deterministic.

The surface: the runtime symtab (module tail, both writers — the
macho LC_SYMTAB twin inside the ad-hoc signature's hash band, the
ELF section-header twin), the panic runtime (k.sigaction, rt.panic,
rt.sig, rt.btw — every image carries them), the unified trap seqs
(raw message + call rt.panic — the OS split retired), the
SIGILL/SIGTRAP handler for the unreachable traps, and THE FP-CHAIN
LAW (arm64): every isel'd fn's frame grows the x29 pair at its top
— every native artifact's bytes moved (native102.mac-arm64
re-pinned: same 49152, differing from char 217).

Integration riders: the delivery's five files sat off the boot-fmt
fixpoint (elf, rt_amd64, rt_arm64, battery_native + parasm — the
last a PRE-EXISTING drift the tier-B glob never covered, backends/
native escaping both `*/*.rho` tiers); all formatted to fixpoint.
INC_VTAG 7386590184484335154 (the store's law: the compiler's
sources moved). The ring's parked child is one vintage stale —
re-parked at landing; leg 15's divergence check owns the next drift.

### Session 96 (Oct 28 evening, III): the panic row's own integration find — THE LINKEDIT UNDERSIZE (large images died at the signature check)

The integrated row's one real defect, found the moment the
self-build child was re-parked: the child (10.5MB, ~2,600 symtab
rows ≈ 150KB of symbols) died instantly at exec — SIGKILL — and
`codesign -v` said "failed strict validation". THE CAUSE: le_len
(the __LINKEDIT segment's declared size, and the LC_CODE_SIGNATURE
datasize's base) was computed as align16K(16 + sb_len) — the
function-starts blob plus the superblob — a form that predates the
symbol seat and NEVER COUNTED the symtab + strtab between them:
sig_off landed past the declared segment end, the datasize went
negative (u32 wrap: 4294849888), and the kernel refused the image.
Small images fit inside the 16KiB rounding slack — the delivery's
48KB panicbt E2E passed, every battery row passed, and the defect
sat waiting for the first symbol-heavy build. THE FIX (one line,
macho.rho): le_len = align16K((sig_off − le_off) + sb_len) — the
segment spans everything it actually contains. Verified: the
re-minted child codesign-VALID, execs, builds native102 byte-equal
to the re-measured pin; panicbt through the child's own road
prints the same backtrace; inc-pair GREEN whole; battery_macho
24/24 and every small image BYTE-IDENTICAL (the 16K slack absorbed
them before and after); native102's pin unmoved. INC_VTAG
337153159437296043. The delivery's report never ran codesign on a
panic-vintage image — the acceptance for any future writer change
grows a codesign row at scale (registered below).

## Session 97 (Oct 28 late): I-3 cut 1 — THE LOWER SKIP lands (fragments from the store, the inheritance belt)

The wave-1 lower gains its read cut. `inc_frag_try` (par.rho, the
fork-capable seat + the par road alone) resolves each item's content
key — name + source digest + `INC_VTAG` + the warm digest — against
`build/inc/manifest` (the I-1 mint's own fence: body length + body
fnv), reads the record, checks its whole-record fnv against the
manifest row's `rsum`, decodes it with `inc_rec_scan`, and runs the
new **`inc_inh_check`** (irser.rho): the tag-8 inheritance list
re-zipped against the decoded fragment site by site, every inherited
stamp's key looked up in the LIVE tables at its positional id, and
every worker-local id required to be covered by the record's own
deltas (the raw-id hazard named and closed). A hit fills the wave's
slots in place of lowering — the skip mask rides `par_wave1` (the
workers never see a cached ordinal; an all-hit build forks nothing)
and the row carries into the re-mint. Every refusal is a silent
miss (THE MISS-BY-DEFAULT LAW): drifted warm digest, stale row,
rotten checksum, corrupt manifest fence, inheritance drift.

Cut 1 is deliberately WITHOUT the tag-8 rebase: under the symmetric
warm the tables are seated before any wave-1 item lowers, so a hit's
ids are inherited ids and the digest in the key already pins the
state — the inheritance check is the belt that proves it per site.
A warm-key-set change still misses the tail whole (the key's warm
element); narrowing that is cut 2's rebase work, as designed.

Proofs landed: `battery_inc.rho` (split into its own file — the
single-block proof measured past the interpreter's per-block shape
ceiling, the panic riding an early call far from its cause; and the
blocks run in no dependable order, so every consumer block mints
the store itself through the shared witness/wave-1 helpers) — 5/5:
the wave-1 mint's own shape (a witness walk, a fresh warm rebuild,
a second walk against THOSE tables — the worker's exact context;
minting from the witness's grown tables was the first find: the
bases classify inherited vs local, and the reader's rebuilt bases
disagree with the walker's grown ones — "inh kind at HashStep"),
the gated read (every item hits, the skip mask all ones, the last
ordinal's decoded fragment re-serializes to a fresh lower's bytes),
the refusal arms (drift → 0 hits; a rotten checksum → exactly its
item misses and the healed record hits again; a corrupt manifest
fence → the whole-store miss), and the inc_inh_check unit matrix
(kind, id drift, absent key, uncovered local seat, leftover rows,
the cmp shape). `tools/inc-pair.sh` grows the record-hit line (the
second default build must print `lower-from-cache`) and the
single-fn-edit column: a body literal tweaked in a COPY of the
fixture — the edited tree's incremental build (every record hits
but the edited item's, the warm re-runs under the moved graph
digest) must equal the cold INC:0 rebuild byte-for-byte, and must
DIFFER from the unedited artifact (the harness proves itself).
Two interpreter finds on the way, both now law: `eprintf` takes
`string` variadics — an i64 in the second seat checks clean and
panics at the format walk ("index out of bounds", placeholder vs
argument count — `format` enforces it at check, `eprintf` cannot);
and a `let _ =` rebinding in one scope is a double declaration.

THE EXTENT LAW (the edit column's own catch, fixed in the same
landing): a decl node's span is its HEAD TOKEN — the parser's
spans are start marks, never extents — so I-1's source digest,
hashing the span text, hashed two constant bytes and was blind to
EVERY body edit: the edit column's incremental build happily
served the stale fragment (byte-equal to the unedited artifact,
the cold rebuild the honest witness). `inc_src_digest` now hashes
the decl's whole EXTENT — head token to the next sibling
declaration's head (the next method of the owning impl for
methods, the next top-level decl otherwise, the file's end last):
over-broad is sound (a neighbor's edit invalidates), under-broad
never again. The harness law it forced: the edit must ride IN
PLACE at the fixture's own path (the record key embeds the module
path — a copy at another path is a different graph whole, every
key misses), a trap restoring on every exit path.
