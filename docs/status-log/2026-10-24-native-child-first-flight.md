# Status log — 2026-10-30 … the incremental arcs' landings (live)

**LIVE** — sessions 101 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used; the header's old
newest-first law described the pre-101 file). Covers the check-cache
arc's landings (C-2 whole, C-3, C-3.1, C-4) and the speed arcs I-5's
fragment-direct flip whole. Sessions 98–100 moved verbatim to
[2026-10-29--10-31-ck-arc-98-100.md](2026-10-29--10-31-ck-arc-98-100.md)
at the 2026-10-31 cut (the 1,400-line soft cap, D1's law).

Session log of the rho roadmap. The cut chain: born 2026-10-24 out
of [2026-10-21--10-22-n1x-native-close.md](2026-10-21--10-22-n1x-native-close.md);
sessions 98–100 cut to
[2026-10-29--10-31-ck-arc-98-100.md](2026-10-29--10-31-ck-arc-98-100.md)
on 2026-10-31 at the session-101 boundary. The index is
[docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).


---

### Session 101 (2026-10-30): C-2b-gate's review commit, C-3's landing, and THE CEILING MAP

The session opened on the uncommitted C-2b-gate: the full battery
set re-flown green first, then a review pass that tightened three
seams — the ckdigest verb now mints under the SAME fresh-key rows
as the build road (its post-walk write_records form deleted with
the law it violated; battery_ckcache's verb row pins a fresh gate
HITTING the verb's own store), a dry/apply divergence refuses the
build loudly instead of walking a half-stamped tree, and the pair
harness's cold-column comment states the INC:0 store independence
it actually pins. Landed as c900f3c.

C-3 flew next (f8bf7bf): the per-module gate + the ginst rebind,
forced into shape by the first pair death — the whole-graph
replay held ALL the records across its three sweeps and the hit
column OOM'd in the entry stub. ONE RECORD AT A TIME became the
law and the design: replay_rows is THE MIXED ROAD (each module's
row compares independently; a hit reads one record, dry/apply
pairs it, drops it; a dry refusal rolls the registry back to the
module's mark; a miss cold-walks exactly that module through
check.check_module — check_all's extracted loop body — minting
per-module, the store self-healing; the manifest rewrites whole
only when something missed); the ginst rows became ENCOUNTERS
whose mint-or-inherit is DERIVED against the live registry (the
two false-miss refusals of the whole-graph form are gone).
battery_ckcache 13/13 with the granularity, rebind and
reversed-rebind rows (root-first order taught them: MAIN mints,
the dep inherits; the debug flight found the battery's own
slice-count slip — 'ckt_dep.rho' is eleven bytes — and the clone
name convention get$i32).

The second pair death opened the real map: the hit column OOM'd
again, one phase later (asm_frag_merge). RSS curve measurement,
phase-aligned by timestamped stderr, named the stack: the COLD
road peaks 1.40GiB; the MINT road 1.23GiB; the ALL-MISS mixed
road (NO replay at all!) 1.79GiB — the inc cache's parent-side
IR decode (I-3's gate slot-fill, 2632 records) is a ~815MB
standing floor, the ck replay's marginal is ~240MB, and the mac
runtime's heap ceiling is 0x7F000000 ≈ 2.03GiB baked into every
child: any two of the three weights collide at tree scale, and
the ck cache pushed an already-heavy road over. The standing
child's own ckdigest verb served as the isolation probe (gate +
cold walk = 990MB).

C-3.1 (the ceiling cut, cheap seats first): the artifact merge's
exact reserve — Vec.reserve_exact (std) + Asm.reserve + the
wave-2 merge block that sizes ONE block from every fragment's
own leading byte count plus 1MiB of tail slack, before the tail
interleaves (byte-invisible: the content is identical, only the
doubling law's late ~24MiB ask with the old copy alive is gone)
— and the ginst seat scans went NUMERIC (gi_off_num; the
format-per-entry form built hundreds of thousands of transient
strings). The child re-minted (wasmtime lane) and THE HIT ROAD
PASSED: ck-from-cache (66 of 66 modules), peak 1.75GiB, ~290MB
of headroom under the ceiling. The pair re-flown whole behind
it. The registered next levers if the tree outgrows the window
again: the dry-pass undo-journal (halves the replay's
transients) or raising the ceiling itself (a kernel-constant
change; every artifact's bytes move, the whole ring re-flights).

### Session 101 (2026-10-30, later): C-4 cut 1 — the handshake's data seat + the edit-cycle timing row

The manifest grew the GINST-SEQUENCE DIGEST line (C-4's joint
handshake seat): name+owner+home+targs per registry entry in
growth order — the span offset deliberately does NOT ride (the
fixture's own probe caught it: a body edit one byte above idf's
decl shifts 258->259 without touching the instance; the class-3
gate cares about set and order, never the byte seat). The honest
note landed with it: the inc gate's class-3 compare already rides
the warm digest over tables that must be built anyway — the
line's value is the data seat for I-3's future rebase, not a
saving today. battery_ckcache 14/14 (determinism, the line, a
no-instance edit standing, a new instance moving — the row's own
debug found the checker's cross-module aggregate-targs limit on
idf[Vec[string]] and moved to Option[i64], the already-supported
shape).

tools/inc-tree-edit.sh joins the harness family — THE EDIT CYCLE
at tree scale: warm, a one-token body edit of the root's
split_lines (restored by trap), the timed cycle, and the cold
column over the edited tree with both stores wiped. FIRST FLIGHT
GREEN: ck 65 of 66 (exactly the root missing, re-minting,
everything else re-binding), lower 2636/2637 (the source-digest
key), the isel fragment HITTING (the cast folds to the same
constant — the IR-digest key — the caches differing by design),
bytes identical over the edit. THE ROW: warm 138s (a re-mint) /
cycle 80s / cold 208s — the edit cycle 2.6x over cold, and the
floor it names is the parent's ~815MB IR decode plus the artifact
write, not the check seat: the AST codec stays ungated.


### Session 101 (2026-10-30, the close): THE REGISTERED BOOT DEFECT CLOSED — the never-block match arm in a value seat

Reproduced in twenty lines (a let-position match whose arms only
return), root-caused to TWO seats, not one: (a) the MIXED shape
(a never-block arm beside a value arm) — emit_match's single-lane
arm path emits the block and leaves NOTHING where the outer block
declared the match's result lane; (b) the ALL-DIVERGING shape —
ck_match types every-arm-diverges matches as err and flags
diverges, the emitter takes the void path, and the CONSUMER (the
let's local.set) starves ("expected [i32] but got []"). The fix,
both seats in emit_enum.c: the arm with no tail block emits an
explicit UNREACHABLE (its stack goes polymorphic, the dead
cleanup/br after it validate, the arm's return already exited),
and the diverging value-seat match emits one unreachable AFTER its
block — for the consumer. The canary moved by EXACTLY ONE BYTE
(the seed's own describe fn carries the all-diverging shape — the
disassembly diff shows the single insertion at the match's end);
re-pinned per the deliberate-emission-change law (seed.wasm +
seed.sha256 in the same commit). The defect's fixture joins the
corpus (0xx_never_match_test.rho: all-div, mixed-div, mixed-val —
exit and stdout goldens, riding gate legs 2/5/6) and both probe
shapes validate + run correct under wasmtime. The SELF emitter's
twin of this seat (backends/wasm) is NOT covered by this cut —
the corpus rides boot's lanes; the self twin registers only if a
parity leg ever catches it. Proofs: selftest 2277/2277 (the
re-pinned canary green), tests 443/443, the whole battery set
re-flown green.


### Session 101 (2026-10-30, the bookends): N1.d1 marked landed, I-5 registered docs-first, and CUT 0 in the same breath

The TODO pass found N1.d1's checkbox unmarked — the row LANDED
in session 96 (the runtime symtab, the panic runtime, the
fp-chain law, the mac E2E whole); marked, with the open tail
named honestly (the ELF roads' live E2E rides the pending linux
box). C-3.1's ceiling map then became I-5's registration
(incremental.md §8, docs-first): the ~815MB parent-side IR
decode floor on the all-caches road, its four consumers (the id
remap, the isel, the emit tail, and — found scoping — THE
REACHABILITY BFS, the design's real center: ordered is built
from the Call/FnRef/CloRef edges of every fn's instructions, so
the manifest must carry edge lists), and the warm-digest
mint-identity law the whole cut rides. CUT 0 landed in the same
breath: the remap walk's no-op law — on a warm-digest hit a
cached ordinal's ids already are global, the per-inst walk is a
provable no-op, skipped whole (the delta replay stays; the maps
it feeds serve the later fresh ordinals' remaps).


### Session 102 (2026-10-30, the review pass): CUT 0 re-verified from a FRESH child, the block made fmt-canonical, the tag re-keyed

The review could not establish the parked child's vintage (the
vtag constant rides the child as movz/movk immediates — no byte
fingerprint), so the whole discipline re-flew from a child
RE-MINTED through the wasmtime lane over the CUT 0 tree
(4:16, codesign-valid): inc-pair GREEN whole (byte law x18 —
the warm/lower/rewrite/isel hit columns are CUT 0's own road),
the TREE-SCALE PAIR GREEN BESIDE IT — bytes identical x4, the
timing row cold 234s / mint 91s / hit 49s / noscar 103s (the hit
road 4.8x over cold, every cache riding whole: lower 2637/2637,
rewrite 2637/2637, isel 2838/2838) — battery_inc 6/6,
battery_ckcache 16/16 and the corpus 443/443 re-run green. One
hygiene find: the CUT 0 wrapper landed without re-indenting the
walk it wraps — legal (the gate's fmt law is the fixpoint
fmt(fmt(x)) == fmt(x), which held; the tree carries a pre-
existing paren drift at the rd_u32 fold the same way), but the
canonical form is the standing quality — the 86 lines
re-indented to fmt output (leading whitespace only, line count
identical, semantics untouched) and INC_VTAG re-keyed per the
recipe (the tag keys source BYTES; whitespace moves it).


### Session 102, the I-5 hour (2026-10-30, cuts 1-4a): four landings, two belt catches

CUT 1 (a76e06d) — the edge lists ride the manifest, the BFS
dual-source, and the ordn re-key law (the belt's first catch:
addfn edits shift ordinals; read-back rows re-key to the
CURRENT hit position at every read). CUT 2 (e1a6168) — the
composable asm key fnv(fdig‖namesdig‖VTAG‖seat) + the rows'
per-fn ser digests; the fdig belt ARMED ONLY on the warm
identity (the walkshift column's catch: id re-seats
legitimately move a record-hit fn's digest — the remap's own
work), rows refresh to today's off-warm. CUT 3 (30a78b8) — the
superseded decode skipped: a sidecar-hit ordinal's tag-1
payload is cursor-bumped whole (inc_rec_scan's decode 0, the
fn count through the nir out-param; the tag-8 belt rides the
sidecar's own id rows); the hit road's peak RSS measures
1.58GiB (every cache riding whole), down from C-3.1's 1.75GiB
map — the tag-1 share gone, the SIDECAR decode the floor's
remaining body. CUT 4a — the pool seat's row side: per-fn
BufLit lists (schema 4) + the rows-pool belt on every par
build — whose own first flight caught the pool pass's IN-PLACE
BufLit rewrite (the belt's live walks moved BEFORE the body
pool). Every cut: the full battery set + corpus + selftest
re-flown, the pair discipline whole from a fresh wasmtime-lane
child (inc-pair x18; tree-pair x4 with the timing row). CUT 4b
's design registered in §8 (the fdig fill moves past the pool
— the worker's ser is post-pool; the sidecar body skip;
row-seated stubs; on-demand decode on asm miss).

### Session 103 (2026-10-30, 22:18-): CUT 4a's review + landing

The standing 4a diff reviewed whole before landing. ONE find:
the tree's INC_VTAG was a STALE intermediate fold (a later edit
moved the bytes after the constant was cut) — the recipe
(tools/inc-vtag.sh, the pre-constant-edit convention verified
against CUT 3's own landing) re-keyed it. The verification
chain, all green: selftest 2277/2277, tests 443/443, the full
battery set 14/14 (irser 7/7 with the new lits round-trip row),
a fresh wasmtime-lane child minted over the tree (codesign
valid), inc-pair GREEN (byte law x18 — the rows-pool belt rode
every park=4 column without a drift), the tree-scale pair
(timing row in the commit). Next: CUT 4b-1 (fdig fill past the
pool pass, schema 5) per §8's registered design.

### Session 103 (cont., ~23:00): CUT 4b-1 — the fdig fill past the pool

The mint's row walk splits: edges+lits belts stay at the
wave-close seat (lits need pre-pool fns), the fdig fill + belt +
the manifest WRITE move past native_lower_pool (the worker's ser
is post-pool — the row must mint the same form). Rows fill by
name over first-occurrence maps (ordered for reached, funcs for
BFS-pruned fns); the belt keeps CUT 2's warm-identity arming.
Schema 5 (old manifests refuse whole); every literal-carrying
fn's asm key moves once — the store self-heals. The write-seat
law: a pool-refusing build mints no manifest.

### Session 103 (cont., ~00:00): CUT 4b-2 — the fragment-direct flip

The full-hit road never materializes item IR: the sidecar read
skip-scans bodies (rw_rec_scan_skip), row-stubs seat from the
manifest (name + takes_box flag), gated on the WARM identity
(edit roads keep the decode+rebase road). THE SCOPING FIND: the
eq/hash synth passes discover their used-index sets from insts
— stubs would shift the step tables; schema 6 rows carry the
per-fn flags + used EqStep/HashStep indices (minted at a
pre-synth capture), the _w variants pre-seed. The tramp road
merges live FnRefs with the rows' k.fnt$* edges; stubbed
targets' shapes ride the on-demand sidecar decode; the pool
flips to native_lower_pool_rows; wave-2 composes keys in the
parent, forks only misses (the full-hit road forks NOTHING),
and a stub miss decodes + replays (native_replay_stub) with
CUT 2's registered decode belt. The seq fallback refuses on
stub roads (it would isel stubs). Two batteries grew (skip-scan
+ replay rows).

### Session 104 (2026-10-31, 01:33-): the stray split_lines edit reviewed — reverted, the CRLF law pinned

The tree carried one uncommitted byte: zz_selfcli's split_lines
strip compared against 10 instead of 13 — a dead condition by
construction (a piece cut at the \n can never end in 10), so
every CRLF-written request would misparse whole (the verb
arrives "build\r", the driver refuses as unknown verb). Never a
lawful form in history (the tree-edit harness's needle wants
"== 13 {" exactly once — the stray edit broke that too);
reverted to f181751's landed bytes. The coverage hole the
incident exposed, closed: the strip had ZERO tests (every
in-tree writer ends lines \n), so
tools/selfcli_crlf_test.sh joins the harness family — the LF
baseline through the interpreted self road, then the same
request written \r\n whose artifact must be byte-identical and
exec 7; proven both directions (red on the stray edit, green
after the revert). Registered in development.md beside the
collision proof.

### Session 104 (cont., 01:50-): THE STORE-DIRECTORY LAW — the mints own their roots

Scoping the post-4b-2 hit road started it: a tree build over a
standing store printed 66 ck-miss lines and took the heal road —
build/ck was GONE, and nothing in the tree could re-create it.
THE FIND, three layers: (1) the compiler never mkdirs its store
roots — every store write is all-soft, so a missing directory
means a SILENTLY DEAD cache (the ck cache after every make
clean, which takes build/ck while keeping build/inc by name; the
inc cache on any tree built without make); the harnesses'
mkdir -p was the only thing keeping the caches alive; (2) the
battery's own comment admitted it — "the harness made it" —
and battery_ckcache run standalone on a clean tree DIES at its
first wipe row ("mkdir build/ck first"), a standing gate red
from C-2b; (3) check-cache.md §5 CLAIMED "make clean preserves
build/ck" — the Makefile's find never listed it. THE LAW: the
mints own their roots — replay_rows and mint_store mkdir
build/ck before any store write rides, and both par road gates
(the fork wave's and the seq road's) call one inc_store_root()
right after the seat probe for build/inc — EEXIST the
non-error, all-soft the tail, interpreted mkdir refuses by value
so nothing moves off the native seats. The gate pre-makes
build/ck at leg 2b (the interpreted battery's own harness
dependency, structural now); the Makefile joins ck under the
cache law with ring and inc. INC_VTAG re-keyed per the recipe.
PROOFS: selftest 2277/2277, tests 443/443, the full battery set
re-flown green (front 54/54, irser 9/9, inc 6/6, ckcache 16/16,
ir 10/10, stmt 50/50, wasm 27/27, macho 24/24, native 151/151,
selfrun family 29/24/10/24, kernel 2/2 — the native re-flight rode the gate's own fuel law: a default-budget run trips exactly the four razor-edge whole-source build rows, the battery's documented law, not a tree defect), the child re-minted
through the wasmtime lane over the landing tree (codesign
valid), inc-pair GREEN whole (byte law x18 + the NEW FRESH-ROOT
COLUMN: both roots wiped with no harness mkdir, the child mints
anyway, the second build hits every cache whole), and the
tree-scale payoff: rm -rf build/ck alone, build one self-mints
the store BY THE LAW, build two rides ck-from-cache 66 of 66 +
warm 2684 + lower/rewrite 2684/2684 + isel 2892/2892 — the
post-clean second build never rode the ck cache before this law.

### Session 104 (cont., 02:20-03:0x): THE STAMP SEAT INDEX — the check span's hidden quadratic, the hit road halved

Profiling the post-4b-2 hit road (macOS sample over the native
child, symbolized against its own symtab with the ASLR slide
corrected — the first pass forgot it and every bucket was
garbage; the second pass named the truth): the 50s full hit
carried ~36s in the check span, and 51-60% of the span's frames
sat in ONE function — ckcache.stamp_rows, the replay's
texprs/pins stamping walker, which scanned EVERY record row at
EVERY AST node (a string compare per row per node), O(nodes ×
rows) per module, twice (the dry/apply law), across 66 modules.
THE INDEX: rows_of_decl filters the module's rows to the decl
being walked — one O(rows) string scan per decl up front, the
per-node match a u32 offset compare, a row-less decl's body (the
common case) walks free; the seats list preserves ascending row
order (the same order the whole-table scan visited), the applied
mask and the never-seated refusal unchanged in law. MEASURED:
the same full hit rides 25s wall (2.0x), every cache whole (ck
66/66, warm/lower/rewrite 2685, isel 2893); the mint road
unchanged (~240s, its floor is the forked lower). The re-profile
re-ranks the levers, registered in check-cache.md §4: the
load/parse family is now the check span's biggest body (~44% of
the post-fix samples — try_base/resolve_use/load_module), so
C-4's parked AST codec half moves to the front of the queue; the
dry+apply doubling is now a memory lever first; the brood wait
is mint-road only. ALSO FOUND, registered in phase-n (N1.x's
record): the macho writer emits LC_LOAD_DYLINKER cmdsize 28 —
not a multiple of 8; dyld and codesign tolerate it, nm refuses
the binary whole, and lldb reads load commands before symbols
(N1.d2's seat). Proofs: selftest 2277/2277, tests 443/443, the
full battery set green (front 54/54, irser 9/9, inc 6/6,
ckcache 16/16, ir 10/10, stmt 50/50, wasm 27/27, macho 24/24,
native 151/151 on the gate's fuel, selfrun 29/29 + floor 24/24
+ opt 10/10 + tail 24/24, kernel 2/2), the child re-minted
through the wasmtime lane (codesign valid), inc-pair GREEN whole
(byte law x18 + the fresh-root column over the new child), the
tree-scale pair GREEN (bytes identical x4; TIMING ROW cold 278s / mint 80s / hit 25s / noscar 85s — the hit road 11.1x over cold, up from 4.1x at CUT 4b-2's landing). INC_VTAG re-keyed
per the recipe.

### Session 104 (cont., ~03:2x): THE DYLINKER ALIGNMENT LAW — the binary the toolchain can read

The registration landed in the same breath: macho_cmds' dylinker
seat wrote 12 header + 16 string bytes = cmdsize 28, off the
ABI's 8-byte grid — dyld and codesign tolerate it, nm refuses the
binary whole, lldb reads commands before symbols. THE FIX: the
string area pads to 20, cmdsize 32; text_off's page fixpoint is
unmoved (the table ends at 592, still pages below the 16384
seat). battery_macho re-pins the walk (sizes, sizeofcmds 560,
LC_MAIN 520) and grows the GENERAL law row — every load command
positive and 8-aligned, the walk landing exactly at 32 +
sizeofcmds. PROOF, the finding tool itself: the re-minted child
(through the wasmtime lane, codesign valid) symbolizes through
`nm` clean — ByteBuf.items and friends where "malformed object"
stood. Every native artifact's bytes moved 4 header bytes: the
INC_VTAG re-key carries the store, the byte laws are within-tree
as always, and the profiling loop that found the defect now runs
on binaries nm can name.

### Session 104 (cont., ~04:0x): THE PROBE CACHE — the load path read every facade once per use statement

The same-shape sweep after the stamp index (the lesson generalized:
find the per-element whole-cost hides) looked at the load span the
re-profile named — and modsys.readable() read the ENTIRE file to
test existence (the io surface has no stat), while the use-path
walk probes the same facade paths once per use statement: every
'use std.collections.…' re-read std/collections/lib.rho WHOLE and
discarded it — tens of MB per tree build. THE LAW: a probe's
answer is immutable within a build (the loader never writes
sources mid-build), so the Graph carries them (probes: Map[bool,
string]; readable_g at every g-in-scope site — try_base,
resolve_use, resolve_pub_use; the once-per-build seats
find_pkg_dir/std_base/the entry stay on the plain read).
MEASURED: the full hit 25s → 21s (the day's arc 50 → 21s, 2.4x),
every cache riding whole; the load span's remaining body is the
parse itself — C-4's AST codec half owns that seat from here.
Proofs: selftest 2277/2277, tests 443/443, the full battery set
green, inc-pair GREEN whole (byte law x18 + the fresh-root
column), the tree-scale pair re-flown (TIMING ROW cold 321s / mint 88s / hit 21s / noscar 123s — the hit road 15.3x over cold, the day's arc 4.1x -> 11.1x -> 15.3x), the child re-minted
(codesign valid). INC_VTAG re-keyed per the recipe.

### Session 104 (cont., ~05:4x): THE S1.3 RETIREMENT REGISTERED — and cut 1's first flight found the argument's own hole

The W.weak CUT 2 enum-payload half registered docs-first with
the ownership lattice and the cut ladder; then cut 1 (the
binding-death release, boot side) flew — the probe green
(drops=1, the bump fell 65856→65712), three bump pins moving
lawfully — and TWO SUITES TRAPPED: json (unreachable) and
props2 (out of bounds). THE FIND: the one-consistency argument
holds per VALUE but copies ALIAS the value — let copies, param
passes, and return moves are raw LANE copies under S1.3 (no
retain anywhere), so one absorbed +1 serves two bindings and
both death sites release; the free list corrupts exactly where
the corpus copies enums. THE LAW THE FLIGHT TAUGHT, written
into the registration: the retirement is ATOMIC — retain-on-
copy lands in the SAME cut as release-at-death on both roads,
or not at all; the ladder re-cut (CUT 1 = the conversion whole;
the scrutinee/overwrite seats follow as CUT 2+). The emission
changes reverted green the same hour (selftest 2277/0, tests
443/443 re-flown); the probe parks at /tmp until CUT 1 lands —
a red pin cannot join tests/. The registration is the
deliverable: the next session opens the arc with the trap class
named, the acceptance fixed (json/props2 as the conversion's
own canaries), and the canary re-pin scoped once.

### Session 104 (cont., ~07:0x): THE FILE-SIZE LAW'S WORST TEST FILE SPLIT — battery_native 9,846 → lib + six bands

The audit's file-size sweep found battery_native.rho at 9,846
lines (the doc's own violator list, still growing); lower/check
are registered NOT pure-movable (the ck/lw state threads — the
modernization wave's work) but a TEST file's rows are independent
blocks: the split is pure moves. THE SHAPE: the 32 module-level
builders moved verbatim to battery_native_lib.rho (one visibility
edit, fn→pub fn, the iselh precedent at battery scale) and the
151 rows split into six files of ≤1,755 lines importing the
builders per-symbol by bare stem (the split laws' own form).
THE SPLIT'S OWN FIND, first flight: the original interleaved
MID-FILE use blocks (line 1789's isel_module_rt_amd64 among
them) — a preamble cut at the first non-use line starves later
bands; the fix hoists the WHOLE use-list into every file (an
unused binding is harmless where a missing one is a refusal).
Proofs: the six bands 36+35+19+15+20+26 = 151/151 green on the
gate's fuel, selftest 2277/0, tests 443/443, the child re-minted
(INC_VTAG re-keyed — battery files fold the tag), inc-pair GREEN
whole, and the battery set re-flown. development.md's violator
list drops battery_native (lower.rho 13.1k now the worst, its
split still the registered modernization wave's own).

### Session 104 (cont., ~04:2x): battery_wasm joined the split — the size law's second test-file violator

The same pure-move discipline, the smaller case: battery_wasm.rho
at 2,152 lines (over the law, never named in the doc's list —
the sweep's own catch) split into 1,083 + 1,158: the kernel-test
builders were already pub and import by bare stem from the first
band (ktest_fn's family, wkld, wrun_one); the second band keeps
its own sprint-wrap and has_seq helpers private; rows moved
verbatim, the use-list hoists whole. 15+12 = 27 rows green, the
child re-minted, INC_VTAG re-keyed, inc-pair GREEN, the battery
set re-flown. The size law's remaining violators are all
compiler sources whose splits the docs register as the
modernization wave's REAL refactoring (lower 13.1k, check 9.3k,
driver 7.3k, check_stmt.c 5.4k, the isel siblings) — no
pure-movable file remains over the law.

### Session 104 (cont., ~04:3x): THE WEAK COMPANION REGISTERED — the Option[weak] boundary and the missing null view

CUT 2's stdlib-companion half scoped by probe: `Vec[weak[T]].get`
refuses to COMPILE (Vec.get answers ?T, and Option[weak[T]] is an
enum with a weak payload — B7.5 part 3's law since 0.1.0), so the
natural companion shape is impossible and the API must never
route a weak view through an Option. The SECOND probe confirmed
the storage laws stand (push/vec-death/target-overwrite frees
whole, drops=1) — and surfaced the deeper gap: the surface has NO
NULL VIEW (weak.from is the only constructor, spec §9), so the
miss answer needs `weak.none` — the 0 handle the lanes already
carry — as an ADDITIVE language surface before any std accessor.
Registered in the W.weak row: the shape candidates (zero-value
accessors vs a dedicated lifecycle container), the pick (a first),
and (a)'s prerequisite chain (spec §9, both compilers' seats, the
zero-safety law, then the accessors).

### Session 104 (cont., ~04:2x): THE AST CODEC REGISTERED — C-4's parked half moves to the queue's front

check-cache.md §4's correction named the load/parse family the
post-fix check span's biggest body; the C-4 row's own decision
gate ("the codec stays ungated until the dev-seat ledger says
otherwise") is now answered by the ledger. The registered shape:
CUT 0 the measurement the section always gated on (decode-vs-
parse over the closure, the irser precedent's ~3x the bar, both
seats); CUT 1 the codec — ParsedFile serialized per module beside
the ck record, content-addressed on the source digest already in
the key, decode on hit / parse on miss, astparity as the
equivalence proof; CUT 2 the joint handshake incremental.md §3's
class-3 gate was waiting on.

### Session 104 (cont., ~04:3x): THE GATE'S OWN CATCH — the battery lib sat in the suite glob

The full gate run (the close-out validation) redded at leg 2b:
the KBAT glob battery_*.rho swept up battery_native_lib.rho —
the split's builders library, no test blocks — and 'no tests
matched' fails the leg's own count law (n > 0). THE FIX: the
library leaves the battery namespace whole — nbat_builders.rho
(the repo's short-stem convention; a battery LIBRARY is not a
suite, and the glob is the suite's own definition) — the six
bands' per-symbol imports rewrite with it, INC_VTAG re-keyed,
the child re-minted, the bands 151/151 again, inc-pair GREEN.
The gate re-flies whole below. THE LAW: the split laws gain
their seventh — a helpers library for a battery never sits in
the battery_ namespace (the glob is a contract).

### Session 105 (2026-10-31, ~06:4x): THE CLOSE-OUT GATE'S SECOND CATCH — tier B had accrued drift the interrupted flights never saw

The rename fix (leg 2b's glob catch) let the full gate re-flight
past the batteries — 437/437 — and leg 4's tier B redded TWELVE
files: check/lib.rho, check/syms.rho, driver/lib.rho,
battery_ckcache, battery_irser, the six native bands,
battery_wasm_v2. THE DIAGNOSIS: landings since the last full
gate flight (the I-6 cuts, C-3, the size-law splits) proved
batteries + inc-pair + selftest but never tier B — the close-out
flight that would have caught it redded at 2b (the glob catch)
BEFORE tier B ever ran, so whitespace drift landed invisible:
stray blank lines across the batteries, one four-space re-indent
of a whole trait-check block in check/lib.rho. THE FIX: boot fmt
over the twelve, each file's --dump-ast byte-compared pre/post
(whitespace-only BY PROOF, not by claim), both printers verified
after (the boot byte-fixpoint and the self fmt's two-round
idempotence), INC_VTAG re-keyed, the child re-minted through
the wasmtime lane (codesign valid), inc-pair GREEN whole. THE
LAW the find writes: a landing proven by batteries + pair alone
carries NO fmt-fixpoint evidence — tier B drift accrues silently
between full gate flights; a gate that redded before a leg has
proven nothing about that leg's tree.

### Session 105 (cont., ~07:2x): THE THIRD CATCH — typarity: session 100's never-block fix never reached the self checker

Leg 13 redded: boot accepts the never-block corpus row
(0xx_never_match_test.rho) whole, self dies at `unknown name
'y'`. THE ISOLATION: the all-diverging shape (`let y = match x
{ 1 => { return 10; }, _ => { return 20; } };`) — self's
named-let path returned early on the error-typed initializer and
NEVER DECLARED the binder, so the first use refused; boot
declares the binder AS the error type and continues (its dump
renders the unannotated row `let y: <error>`, later uses
resolve to err and never refuse). Session 100 closed this shape
on BOOT's side and pinned the corpus row through boot's runner —
the typarity leg (the self side's own parity seat) never flew
again until now: the same between-full-gates window as the tier
B drift. THE FIX (check/lib.rho, one seat): the named-let early
return DECLARES the error-typed binder before returning (boot's
own recovery law); the cache row still skips — an error-typed
let is not a law to key a record on. The destructure twin
probed too: boot ALSO refuses there (binders never declared,
both roads error) — parity by construction, no change. Proof:
the fixture's --dump-types BYTE-IDENTICAL boot vs self after the
fix; INC_VTAG re-keyed again, the child re-minted, inc-pair
GREEN, and the FULL GATE GREEN below.

### Session 105 (cont., ~07:4x): THE GATE GREEN, AND C-4 CUT 0 FLIES

GATE GREEN whole (flight #3): selftest 2277/0, tests 443/443,
self white-box 437/437, the 237 validated binaries, wasmtime
corpus, dump determinism, port map, all three parities
(tok/ast/typ — typarity 166/166 with the fix), truncation fuzz,
docs structure, the native ring CI form over the re-minted
child, and the incremental pair. The close-out whole is landed
with this commit.

C-4 CUT 0 — THE MEASUREMENT (the AST codec's decision gate,
check-cache.md §6's row): the probe is a presence-bitmap
ParsedFile codec (u64 mask over the 63 variable fields, string
pool, the irser reader style), round-trip proven over the whole
closure BOTH roads (77/77 green, digest + re-encode byte law).
TIMING ROW, native child road (3.68MB closure): parse 0.908s /
ser 1.17s / decode 0.572s — decode 1.59x under parse;
interpreter road (531KB subset): 10.81s / 8.68s — 1.25x. THE
VERDICT: the ~3x bar is NOT met — decode shares the
node-construction cost with parse (both allocate the node and
its default Vecs, the dominant term), and a 0.3s saving on the
21s hit road (~1.5%) cannot pay the codec's own costs. C-4 CUT 1
PARKS; the queue re-ranks (C-3.1's undo-journal as a memory
lever first). The probe parks at /tmp in the sandbox form.

### Session 105 (cont.): THE PROBE'S OWN CATCH, REGISTERED — the shift-typing parity defect (boot vs self, the literal-mask class)

The probe's first native flight failed EVERY round-trip with
identical ser bytes and divergent digests; the lockstep walk
pinned it to `is_pub` — mask bit 60, a `1 << 60` constant — and
the minimal repro settles the class: `1 << 62` prints 2^62
through boot's road and 2^30 through the child's; an annotated
`big: u64 = 0xAAAA...; big >> 32` prints 0xAAAAAAAA through
boot and 0xFFFFFFFF through the child. THE CLASS: the two
compilers TYPE (and const-fold) untyped-literal and u64-literal
shifts differently — boot bridges the literal width (2^62), self
keeps the default int width and masks (spec §4's law: shifts
mask by the LEFT OPERAND's width — which is right depends on
the typing law for `1 << 62`'s left operand, and the two roads
disagree), and the u64 >> 32 const fold is garbage on self's
road outright. REGISTERED as the next parity row (the
vec-default class): the spec's shift-typing law pinned first
(which width owns an untyped literal's shift context), both
roads made to agree on it, a corpus row pinning the answer, and
the u64 const-fold seat fixed. The probe works around it with
literal mask constants (no `1 << N` in the tree).

### Session 105 (cont., ~08:1x—09:2x): THE SHIFT ARC — the probe's catch chased to the instruction, the tree healed, two rows registered

The registered shift-typing defect was chased through the
isolation ladder: the runtime miscompile reproduces through the
CHILD but NOT through the wasmtime lane (same tree, same fixture:
the child emits `movn x0,#-1` where the lane emits the correct
movz+movk cascade) — and a FRESH lane mint self-reproduces the
defect, so every native child is born corrupt. The
instruction-level seat, found in the child's own disassembly:
`arm64_load_imm`'s cascade `v >> sh & 65535` compiled as `asr`
over SXTW-canonicalized operands — the LANE-0 FORM LAW applied to
an I64-typed shift (both checkers type the seat i64; the mislabel
is in the SEL/regalloc lane bookkeeping at tree scale — the
extracted `slices()` fn compiles CORRECTLY, so the trigger is the
big-build pressure context). REGISTERED as N1.isl-lane (phase N)
with the cut ladder; the ring's byte laws are structurally blind
to it (the corruption is deterministic — child-rebuild == child
holds). LANDED BESIDE IT: the tree's own three bare-literal mask
sites — passes.rho's wrap_bits/ShrU masks (the w=32 mask folded
to ZERO on self roads — every u32 const through the seat) and
lex's f64 round-up constants (`1 << 52`, i32-masked to 2^20 on
the self road, beside the author's own annotated form two lines
up) — now ride the `1 as i64/u64 <<` annotated form,
unambiguous under both typers. The shift-typing law itself (the
want-propagation question) registered as H.ty.shift-lit (phase
H). PINNED: tests/lang/shift_mask_law_test.rho — the mask law
(the default literal's i32 masking), the annotated wide form,
the runtime-count u64 shr, the u32 fold seat, and the cascade
shape — green through boot AND the self runner byte-identically.

### Session 105 (cont., ~10:0x): THE PHANTOM CLOSED — there is no shift-typing divergence; the law was already one law

Direct probes refuted the H.ty.shift-lit registration the same
day it was written: `printf("{}", 3000000000)` refuses 'does not
fit i32' on BOTH roads (the {} slot passes no integer want), the
bare `1 << 62` masks to 2^30 on both, `let a = 1 << 33` = 2 on
both, and the operator want-chain propagates identically
(`m: u64 | 1 << 60` = 2^60|5, `q: u64 >> 32` exact — both). The
"divergence" was N1.isl-lane's fold corruption read at the
language level — the probe's mask constants folded through the
child's corrupt const-shift seat. The row CLOSED-PHANTOM in
phase H with the law pinned: the corpus row extended with the
{}-arg masked forms and the |-chain's want propagation (green
byte-identically through boot and the self runner). The N1
row's seat corrected with it: the trigger matrix (loop-carried
const alone correct; the same const under any const-shift folds
as sign_extend_32(low32(const)) — five variants) names the
child's FOLD as the corrupt fn, not load_imm's cascade (which
disassembles correct, X-form shifts and all).

### Session 106 (13:45-15:0x): N1.isl-lane CUT 1 CLOSED — the nine-line repro, the flow law, and the seat's second correction

The review-then-commit of session 105's continuation landed
first (e96e9d4): childcanary.sh gained the selfcli lock (the
sessions-38/49/51 law — it writes build/selfcli.txt directly,
exactly the ring's writer class) and a regenerated-per-run
default trigger; the phantom-closure corpus rows and the two
new lang rows verified green through boot AND the self runner
byte-identically. THEN THE HUNT, by probe instead of by
hypothesis: tools/islprobe.sh (the trigger matrix, one fixture
through the parked child per row, seconds each) REFUTED the
session-105 seat a second time — the op kind is irrelevant (a
MUL fires identically), the fold's arithmetic is innocent
(runtime-operand variants fire with no fold possible), and the
"tree-scale pressure" law is WRONG: NINE LINES fire. THE FLOW
LAW that survived the matrix: the corruption needs the const to
flow DIRECTLY into a binop (any binop) — one intervening READ
of the variable heals it whole, another variable's binop never
fires, the const alone never fires. TWO SHAPES, TWO SEATS, ONE
ROOT: straight-line, the whole computation VANISHES (the
artifact's main is a bare `mov x0,#-1` — the fold collapsed
with dst_ty read as i32: count 32 & 31 = 0, low32 mask, signed
wrap = -1); in a loop, the INITIALIZER materializes movn #-1
while the runtime `lsr x` seat is X-form CORRECT (-1 lsr 32 =
4294967295, printed). THE DISCRIMINATION that bounds the defect:
the WASMTIME lane — the very road that minted the child —
builds the same nine-line fixture CORRECTLY, and the interpreted
road agrees, so the tree's backend source decides correctly and
the child's OWN machine code misexecutes the decision (a
deterministic miscompile inside the child, minted at tree
scale). Eliminated by direct disassembly of the parked child:
try_fold's shifts (all X-form), wrap_bits' mask (lsl x),
mask_shift, imm_i64's Val.I64 arm (full-width mov x0,x10),
ty_at (a plain table read) — the seat lives among the three
candidates the row now names: the lower's const-inline ("the
real lowering inlines consts — 8c"), the reg_tys/lane table
write (model.rho's widen fixpoint), or the lane read feeding
load_imm's wrap. THE INSTRUMENT SHARPENED: childcanary.sh now
probes the TWO-FIXTURE FAMILY (loop + collapse), both RED today
with their exact signatures; the phase-N row's cut ladder
re-ranked (CUT 1 DONE — the row IS the canary; CUT 2 = find the
miscompiled fn among the three seats, fix, re-mint, canary
green whole; CUT 3 the tree-scale differential). The lldb
direct-catch road was tried and parked: the child's build forks
its warm worker even on the sequential road (par.rho:918's
hardcoded stride-1 call), and a debugged fork dies on this
seat — the no-fork forcing (k.fork breakpoint + pc jump) kept
hitting a wave-0 record miss whose site never executed, parked
as an open question, not a finding.

### Session 106 (cont., 15:0x-15:4x): THE SEAT, CAUGHT AT THE INSTRUCTION LEVEL — the enum inline-row copy lane

The lldb road unblocked by the WARM-CACHE recipe: build the
fixture once normally (minting build/inc's warm record), then
the debugged child rides warm-from-cache and never forks its
warm worker (the stride-1 warm fork was what killed every
earlier flight; address-bps also proved dead on this seat —
NAME bps only). THE CATCH, first stop: at wrap_bits' ShrU call
the operand value was ALREADY 0xFFFFFFFF — the truncation is
UPSTREAM of every fold arithmetic (consistent with the matrix).
imm_i64's second hit (caller fold_func) returned the operand
payload as -1: the STORED op's operand was already corrupted.
THE INSTRUCTION-LEVEL SEAT, by disassembling the child's own
fns: fold_func's operand-Val staging spills the enum's slot
words through a MIXED-WIDTH copy — full-width `str x` for some
words, `mov w` (the 32-bit truncating move) for others; and
IrFunc.emit's payload packing carries the same class (`sxtw` +
`str w` on three words, full-width on the rest). THE LAW: a
union slot shared by an i32 field of one variant and an i64
payload of another copies at the narrow lane — but elayout_of's
per-slot unify (lay.rho) takes the MAX lane rank by source. THE
COPY EMISSION DISOBEYS THE UNIFY: the per-slot moves bake a
variant-local lane, not the unified row's. THE CROSS-ROAD SPLIT
EXPLAINED: the wasm road's enums ride memory cells (copies are
whole), the native road's INLINE LANE ROW copies per-slot —
wasmtime lane correct, child corrupt, deterministic at any
scale (the "tree-scale pressure" law was the phantom all
along). The phase-N row's CUT 2 is now THE COPY-LANE FIX: the
inline-row copy family (the S1.3 retirement's own "raw LANE
copies") must move every slot at the unified row's lane; then
re-mint, canary green whole, gate wire-in, generation-lag
backstop.

### Session 106 (cont., 15:0x-15:4x): the hop chain, the fresh-mint confirmation, and the zero-extension fact

THE FRESH-MINT TEST: the child re-minted from the CURRENT tree
through the wasmtime lane (three flights, ~6 min each; the first
died silently at tree-scale isel on a COLD ck store — the cache
warm-up is load-bearing for the mint's memory profile, the
sessions' 4:16 mints rode warm) — the fresh child REPRODUCES BOTH
SIGNATURES (loop 4294967295, collapse -1): the self-reproduction
is live-confirmed from a from-scratch mint, codesign-valid. THE
HOP CHAIN (lldb, the warm-cache recipe, against the fresh
child): the checker's const table is CLEAN (const N: u64 prints
whole through the child — v12); the record decoder rd_val has
zero w-form ops; the C-carrying IrFunc.emit call's ARG AREA
already holds 0x00000000ffffffff — the payload arrives at emit
TRUNCATED, and the caller's staging stores are all full-width —
the corrupting seat is at least two hops above emit, inside the
lower's inlined expression path (the caller frame resolves to
lower.rho.unwind_to+0x12c4, an INLINED low-expr emission path —
the value pre-exists in that frame's locals). THE WIDTH FACT
that refines the class: the truncation is ZERO-EXTENDED (plain
`mov w`, not sxtw) at this hop — the -1 (sign-extended) reading
appears only downstream, at a signed-class wrap. THE LEAD for
the next flight, from the tree's own comments: the POOL-BAND
seats — arm64_isel's own comment names "the lane-0 SlotGet
recon" as the pool const's feed class owner, and the fixture's
big const is exactly a pool-band candidate; the recon path (and
the load-base law beside it) is where a 32-bit read of a pooled
u64 would produce exactly the observed zero-extension.

### Session 106 (cont., 15:5x-16:2x): the edit-cycle row re-flown over the FRESH child — the "registered narrowing" was already landed, the queue re-ranks

tools/inc-tree-edit.sh over the freshly minted child (the mint
experiment's own artifact, codesign-valid): warm 318s (the
standing store was stale — the fresh child's vtag self-healed it,
a full re-mint), cycle 76s, cold 314s, GREEN whole (ck 65/66, the
byte law over the edit). THE COLUMN THAT RE-RANKS THE QUEUE: on
the one-token iface-neutral body edit of the root's split_lines,
the lower/rewrite/isel caches missed EXACTLY the edited fn —
rewrite-from-cache 2685 of 2686, isel-from-cache 2893 of 2894 —
every other item rode whole. check-cache.md §7's old claim ("the
lower cache keys on the file-by-file closure digest — a dep body
edit misses lower records for ALL closure consumers... narrowing
registered as the lower cache's own re-proof") was STALE: I-3 cut
2b's key (name + extent digest + INC_VTAG + the coarse interface
fold) landed the narrowing in session 98 and the risk bullet never
caught up. CORRECTED BY MEASUREMENT in §7 with the row above. THE
RE-RANKED PERF QUEUE at tree scale: the edit cycle's remaining
floor is the parent-side IR decode (~815MB, the C-3.1 ceiling
map's standing term) plus the artifact write — the decode, not key
breadth, is the lever now (I-5's edges/fdigs rows already serve
the ordering without it; eliminating the full decode at the
full-hit pole is the registered shape); C-3.1's dry+apply
undo-journal stays the memory-side insurance lever.

### Session 106 (cont., 15:4x-16:1x): W.weak CUT 2(a-1) — weak.none LANDED whole; the zero-safety find; the accessor half blocked by the generic-body law

The null view as an ADDITIVE language surface: spec §9 amended;
boot's ND_WEAK_NONE (parse/check/emit/dump/fmt/lsp and the four
walk seats) and self's NodeKind.WeakNone (pexpr/check/lower/
driver/fmt/walks) landed byte-identically — the want law mirrors
Option.None (a weak[T] want supplies T; the want-less and
wrong-want refusals agree on both roads), the wasm emission is
the 0 handle in the weak slot. THE ZERO-SAFETY LAW — the cut's
own real find, hit on the FIRST smoke run (the null view answered
'some'): wretain(0) WROTE wrc at address 4 and weak_get(0)
loaded rc from address 0 — all three weak kernel fns on all
three runtimes gained the pool-boundary guard (boot kernel.c +
self kernel_core.rho; rt_arm64 via sretain's boundary idiom;
rt_amd64 via k.release's zero test), and the first wretain guard
draft forgot to flow p through its RETURN (stack underflow — 34
selftests redded on invalid wasm; fixed, 2277/2277 green). THE
PINS: tests/lang/weak_none_test.rho (six behaviors + the heap
probe, boot 66400), the battery_selfrun_floor row (self 66352 —
the roads' pre-existing 48-byte first-Vec divergence, pinned
road-locally per the cut-1 precedent), and
tests/diag/option_weak_payload_test.rho — whose both-roads
pinning found a PRE-EXISTING text divergence: self's lay.rho
gate said 'weak payloads ride H1.20' where boot's emit_enum says
'weak and fn payloads ride the weak-views wave (B7.5 part 3)' —
the stale text aligned (diagnostic bytes only). THE ACCESSOR
HALF BLOCKED, registered precisely: Vec.get_weak/Map.get_weak
cannot ride the GENERIC containers — the checker checks the
generic body at the declaration and weak.from(v: T) refuses
('takes a struct reference, got T') before any instantiation;
the bounds system is trait-only (no struct-ness bound), and the
dedicated WeakVec family hits the same wall at its own push.
Resolution shapes registered: a Ref-class bound (W.register's
trait-law window) or a checker deferral to instantiation (the
Option-payload law's own precedent). The landing discipline
ridden whole: the canary regenerated (kernel bytes moved
everything), INC_VTAG re-keyed (twice — fmt's canonicalization
of a pre-existing non-canonical if-else line in par.rho moved
bytes after the first key; the re-key-and-fmt loop is the
session-102 lesson verbatim), CACHE_VER ck4 -> ck5, the wasm
mirror and the child re-minted from the final tree.

---

### Session 107 (2026-10-31 evening): N1.isl-lane CUT 2 — the lane consult's instance refusal, found by instrumented mint and healed at the layout law

The session opened on the uncommitted `tests/out.txt` (the
134a804 follow-up: e2b80da's three diag rows never made the
golden; re-run byte-identical, 452/452, committed alone) and
went straight at N1.isl-lane's CUT 2 with the parked child.
THE REPRO LADDER, run downward from the child to the tree: (1)
the nine-line enum-row repro (`V{R(u32), B(i64)}` + a ctor-arg
literal) corrupts through the child — and the child's OWN WASM
artifact prints -1 too, so the IR itself held the truncated
constant (the corruption is upstream of every backend); (2) the
child's `fmt` prints the literal whole (parse clean) and a
const-decl or let-local ctor arg rides whole — only the
FOLD-INLINED immediate corrupted, i.e. the flip lived between
the fold's `sub.set(dst, Option.Some(v))` park and its
`sub.get(r)` read-back; (3) an instrumented mint — sentinel
prints (the fixture's own unique constants) threaded through
materialize → fold-park → subst splice → both backends' const
seats, the mirror rebuilt by BOOT in seconds (the byte law:
boot's mirror == the self-built child's source) and minted
under wasmtime with the interpreted-native road — printed the
chain whole to the fold's park and SILENT after it (the
spliced value was -1, off-sentinel): the sub-array round trip
itself; (4) `Vec.set$Option[Val]` disassembled in the tree's
own small artifact: the 20-byte element stride (the WIDTH
consult working) beside a truncating park; (5) `elayout_of_inst`
itself made to print its rows: `Option$Option[V] -> [0 0 0 0]`
where the law says `[0 0 0 1]`.

THE ROOT: `payload_lane`'s App arm refused generic instances
outright ("rides H1.20") while `payload_slots` (the slot-count
twin) always consulted `elayout_of_inst` — and `elayout_of`'s
unify drops the Err silently — so every enum whose payload is an
INSTANCE (Option[Option[T]] — every `Vec[T].get` ret, the fold's
own `Vec[Option[Val]]` substitution array) unified its payload
slots at lane 0; the native road's slot parks then conv'd the
wide payload words through the 32-bit lane (`mov w` at the park,
`sxtw` at the lane-1 read) and `1152921504606846975` read back
as sign_extend_32(low32) = -1. A TREE-LEVEL repro existed all
along — `Vec[Option[V]].set/get` with a u64 payload: boot
printed whole, the self-native road printed -1 — no child, no
scale, no register pressure (the "inline-row copy lane" and
"tree-scale context" framings of sessions 105/106 were both
wrong about the seat; the copy was always lane-FAITHFUL to the
row it was given, the row was laid out wrong).

THE FIX: `payload_lane`'s App arm consults `elayout_of_inst` for
instances, mirroring `payload_slots`' own law (the closure
fallback included — an instance clone's payloads may name types
foreign to the declaring home). The whole trigger matrix green
on both roads: the ctor-arg literal, the 0xFFFFFFFF and 2^32
boundaries, the const-decl and let-local controls, the
struct-field seat, the match-join seat, and the register-pressure
shape. PINNED: `tests/lang/enum_instance_payload_lane_test.rho`
(every shape with its whole-value goldens); the canary family
grows CUT 2's own enum-row fixture; the canary WIRES INTO THE
GATE as leg 15b in this same commit (the red-pin law kept it out
until now). INC_VTAG re-keyed (14557055887599573143); the child
re-minted from the fixed tree through the wasmtime lane and the
canary GREEN whole. CUT 3 (the tree-scale differential closing
the self-reproduction loop) stays registered on the row.

The session's method laws, worth the ledger: the byte law makes
BOOT the fast mirror builder (the interpreted self-build of the
wasm child is the slow road; boot's bytes are identical by
determinism); an instrumented mint needs the sentinel chosen
from the fixture's own unique constants (grep the tree first —
the compiler's own code must not contain them); and the child's
`fmt` verb is a free parse-road oracle (the literal printed
whole killed half the hypothesis space in one probe).

**CUT 3, run at the landing (the same evening): the differential
opened a new find.** The child-built grandchild (the child
building the whole tree natively — its first full flight since
c61f27f) diverges from the wasmtime-lane child by 10,221 bytes,
and the `nm`-diff localizes the WHOLE divergence to the `k.cmp.N`
eq-step walker family (walkers 1–9 reorder wholesale; every
other symbol identical). The bounds pinned by three flights: each
road is self-deterministic (the two grandchild mints — one warm,
one with build/inc wiped — byte-equal; neither rode warm rows),
the divergence is tree-scale only (the fixture family builds
byte-identical correct artifacts on both roads), and the shape
names the seat: the wasm road lowers SEQUENTIALLY (the fork stub
falls back) while the child forks real workers — the walker
table's growth or the forked delta merge is order-sensitive
somewhere CUT 2C's completion law does not cover. The
self-reproduction loop stays open on the row with the differential
as the standing instrument; the root hunt is the next flight.
