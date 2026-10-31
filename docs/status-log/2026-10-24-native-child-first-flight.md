# Status log — 2026-10-31 … the N1.isl-lane close and the CUT 4 hunt (live)

**LIVE** — session 108 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Covers the
N1.isl-lane row's CUT 3 landing (the cmp registry's entries-image
law + the fork replays' live-table resolution) and the CUT 4 hunt
(the fork merge's unnamed-region growth). Sessions 101–107 moved
verbatim to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
at the 2026-10-31 cut (the 1,400-line soft cap's approach, D1's
law).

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

### Session 108 (2026-10-31 night): N1.isl-lane CUT 3 — the walker-registration find closed at the layout law; the differential peeled the next layer

Opened on session 107's uncommitted CUT 3 fix (the lay.rho
pre-registration + a stale-keyed vtag). The review pass ran the
mechanism to ground before touching anything: `cmp_register` is
idempotent by key (linear dedupe), the entries order is the
pre-pass's own law (prelude-then-BFS, source order, then
`ck.ginsts` — CUT 2C's completion set), every `cmp_register_for`
call site feeds it a layout out of `layout_for` (struct refs →
entries; tuples/arrays recurse into the same seats), and the
native walker synth emits REFERENCED indices only while the
wasm gen emits the whole table — so the pre-registration's one
real cost is a trivial empty-body step fn per never-compared
struct on the wasm road: measured +57 bytes on the seed.self
canary (25,132 → 25,189, output byte-identical, wasm-validate
clean). Boot's own table law (`emit_cmp_prescan`: demand seeds +
a fixpoint closure, ids in prelude-then-BFS order — never
first-use) is the registered minimal-set follow-up if the
file-size debt ever wants it; superdiff's law is behavior, not
artifact bytes, so nothing standing breaks.

The white-box pin: battery_ir's new row asserts the registry IS
the entries image — same length, per-index key agreement, all
plans empty before any fn lowers, decl-order seating, re-
registration idempotent, and the lazy fill surviving (lowering
`B == B` fills B's plan alone; the never-compared A keeps its
empty plan — a seat is not a use). Red pre-fix (10/11), green
post-fix (11/11). The end-to-end probe: `struct A` (declared
first, never compared) beside a compared `struct B` built
`k.cmp.0` pre-fix (first-use table `[B]`) and `k.cmp.1`
post-fix (the entries image `[A, B]`) — behavior identical.

THE LANDING FLIGHT'S OWN CATCH — the fix needed its second seat,
and the differential found it. The first re-mint flew green
through the sequential roads (probe, battery, suites 453/453),
but the differential's grandchild flight refused loudly: `eq
step 21 block count drift (1 vs 0)` — and the same refusal
reproduced in SECONDS on the two-struct probe built `PARK:4`
through the child (the sequential probe had stayed green: THE
FORK ROAD IS ITS OWN PROBE SURFACE — the session's method law).
The root: BOTH fork replays (`par_warm_replay`, the W1 merge)
deduped their cmp deltas against REPLAY-LOCAL vecs, an
assumption that held only while the table started empty. The
walker table never trips it (`layout_of` early-returns on a
pre-seated key — no delta ships), and the enum rows neither,
but the cmp registry's `planned` check reads the PLAN, empty at
a pre-seated seat — so every pre-registered key re-fired its
plan-fill delta, and the replay double-seated it: a dummy tail
row beside the real head seat, the fragment stamps riding the
head id while the plan sat at the tail, the synth's block-count
refusal catching the inconsistent seat. THE SECOND SEAT: both
replays resolve against the LIVE TABLE (`ls.cmp_keys`) — a
delta for a pre-seated key maps to that seat and fills its plan
in place (`cmp_set_plan`), never a second row; the old inline
W1 plan remap extracted to `w1_remap_cplan` (the found-fill
branch shares it); the `>= cbase` fragment-stamp gate keeps its
law (ids below the fork base are the table's own and ride
as-is).

THE VERDICT AT TREE SCALE, three flights: the park-4
(fork-built) grandchild's symbol table is ORDER-IDENTICAL to
the wasmtime-lane child's — every `k.cmp.N` at the same relative
order, the registered find dead; the SEQUENTIAL roads are
byte-identical ACROSS ENGINES (the wasmtime-lane child == a
park-0 native grandchild, byte-for-byte — determinism's purest
form held whole); and the differential, exactly as it did for
CUT 3, peeled the NEXT layer: the park-4 grandchild still
differs from the sequential child by +16,384 bytes with every
function size identical and every symbol identical in name and
order — the whole growth in UNSYMBOLIZED inter-function regions
(gap-diff: +1,380 after comptime's `parse_set_value`, +1,000
after irgen's `ext_import_of`, +708 after ckcache's
`gi_off_num`; sum +11,884 rounded to 4 pages of `__TEXT`) — the
fork merge emits/pads more unnamed code (trampolines, closure
bodies, pool padding) at tree scale, invisible to `nm` (the
pre-fix differential's "every other symbol identical" was blind
to this class too — the 10,221-byte attribution lived half in
it). REGISTERED as CUT 4 on the row; the discriminator is
park-0 vs park-4 through the child (byte-identical at fixture
and 128KB std scale, divergent only at tree scale).

The landing discipline: INC_VTAG re-keyed twice (the battery
row, then the replay fix — final 8650258454988812003, the
one-shot law each time: the tag folded against HEAD's par.rho);
the child re-minted from the fixed tree through the wasmtime
lane (the fork-stub road, sequential lower — codesign valid) and
parked at build/ring; tests/canary/seed.self.wasm + digest
refreshed; the five tracked .mac-arm64 artifacts re-checked over the
new child — byte-stable under this landing (the fixtures
carry no eq-step seats on the native road; the harness-managed
bytes stand); childcanary GREEN whole (loop + collapse +
enumrow); inc-pair GREEN whole over the parked child
(byte law x18, the park gate, every cache-hit line, the edit
harness, the interface columns); boot's suites 453/453 through
the landing.
