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
