# Status log — 2026-10-20 …

**LIVE** — the newest sessions land here, newest entry first. Covers
the N1.x ring leg-2 root fix (the slot-reuse coloring) and its
follow-on work.

Session log of the rho roadmap: newest entry first. Cut at the
session-69/71 boundary out of
[2026-10-19-h4-tail.md](2026-10-19-h4-tail.md)
on 2026-10-20. The index is [docs/status-log.md](../status-log.md); the roadmap index
is [TODO.md](../../TODO.md).

---

### 2026-10-22 (session 80) — 11a-r2 LANDED whole: the range tail of 0.3.0's breaking window + W.0.2.4a's nested-demand reach (three finds fixed on the way); the ring re-flight staged

The registered cut (2026-10-11's §767, re-registered by the
review's find): when BOTH range bounds are bare literals the
range defaults to USIZE — `for i in 1..10 { xs[i] }` needs no
suffix; the escape stays `1..10i32`; a negated bound refuses by
name (§20's stale "negative literal follows §3's wrap" sentence
removed — 11c's refusal was always the law the compilers ran).
Session 79 drafted it; this session's review found the draft
UNFLYABLE: the spec sentence "an open bare-literal accumulator
freezes to usize at the +=" was FALSE of both compilers — the
freeze was same-block only and the for-body demand sits a frame
deeper. THREE FINDS, all fixed with twins:

(1) THE NESTED-DEMAND REACH. The checker now carries the block
frame chain (boot: an OinFrame depth-stack on Ck with
high-water slot reuse — a pointer-restore pop leaves stale
frames whenever APUSH grows in place, the probe that found it
was two consecutive accumulator loops, the second wrongly
blocked by the first's ghost frames; self: Vec[OinFrame] popped
by LENGTH — rho Vecs alias, a saved value would share the
growth). A demand in any nested block freezes an outer open let
exactly as a same-block one; the prior-mention scan covers every
frame between the let and the demand PLUS each containing
statement's pre-parts (a while's cond, an if's earlier arms)
with the demand's own subtree excluded — boot by node pointer,
self by parser span.off (unique per node; a parsed block never
sits at offset 0, the desugared for's off-0 blocks take the
by-kind boundary path: Block → nothing, While → cond only).
The chain is CUT at capture boundaries (ck_fn_body / fn_check +
the closure branch): a closure body never freezes an outer
binding — the capture copies at one width.

(2) BOOT'S STALE-LT ASSIGNMENT COMPARE (`s = s + u`: the lhs
typed before the rhs check, the rhs's binop froze the binding
mid-statement, the outer compare saw the stale i32 and refused;
the self re-reads its locals, free by construction). The
assignment re-reads the local before comparing.

(3) THE PRIOR-MENTION WALKER'S BLIND SPOTS (both compilers,
latent since W.0.2.4a): closure bodies, value-position blocks,
match/loop expressions were invisible to the scan — a mention
under any of them left the binding "open" and a later freeze
would emit it at two widths. All closed.

THE SEATS: for_range_default (lang: sum=45 direct=6 esc=45
desc=0) + let_infer_nested (while-body / if-arm / match-arm /
two-deep / operator-assign demands) on BOTH compilers;
for_range_default_neg + for_range_default_i32acc + four
blocking rows (printf-before-loop, then-arm-blocks-else,
closure-pin, blockexpr-pin) as diag on BOTH — the blocked pins
ride the OPERATOR form because the assignment-lane refusal text
diverges across the two compilers ("assignment types differ" vs
"the assignment to 's' wants") — a PRE-STANDING divergence the
corpus has always avoided pinning, named here as debt.
VERIFICATION: lang 105/105 + diag 173/173 under boot; gate
GREEN whole (14 legs; canary byte-identical — the seed carries
no both-bare site; fmt fixpoint after the drift heal);
superdiff 383:0. The tree's 12 both-bare sites all ride the
freeze or the escape; libs/std/prelude carry none.

SESSION FINDS (the meta): RING78's orphan probe — the review
intentionally left the cap-killed interpreter flying to measure
the emit/write tail whole — was killed at 03:25 by this
session's opener (a leftover-process judgment made before the
roadmap's probe note was read; the artifact never arrived, the
tail's lower bound stands at ≥1h46m past isel). The re-flight
rides this commit with the cap raised (RHO_RING2_CAP,
native_ring's leg-2 now parameterized): the ring CI step and
the 0.3.0 release cut follow it.

### 2026-10-21/22 (session 78, fourth cut) — THE REVIEW: the std.native arc closed the N1.0 way — refusal inventories re-pinned, three gates whole, session 73's stale self-canary found + settled, the ring flown

The review's own order: the verification chain first. THE
FIND: the gate's 2f (the self determinism canary) failed at the
first full run — bisected to 24ec927 (session 73's W.0.2.5 emit
work; sessions 74-76 never ran 2f), verified LAWFUL (the new
seed artifact validates, runs byte-identical, rebuilds
deterministically), pin + digest refreshed in the review commit.
THE GATES: native_smoke PASS (both docker arches over every
probe incl. native88/90 + the mac lane with the vendor, pkg E2E,
precedence, and arity legs); the gate GREEN whole (14 legs);
superdiff 375:0 (the new diag rows ride it). THE RING: leg 1
green; leg 2 (the 3h-capped whole-compiler native self-build)
flown on the session-76+78 stack — CAP DEATH at 02:18 inside
emit/write, the phases measured whole for the first time
(lowering 1h57m / rewrites ~1.5m / isel 24m / emit-write ≥39m
unfinished, no FAIL — patience, not a defect; ring76's death
was the same tail). The cap-killed interpreter flew on as an
orphan probe (the artifact's arrival measures the tail; the
lock self-healed by the stale-owner law). The refusal inventory
+ the standing debts + the 0.3.0 remainder live in the phase
file's review block. Also landed with the review: the transitive
std.native diag pin (both runners) + the vendor-precedence smoke
probe (the root module beats the vendor, both roads).

The commit's own review pass (session 79, before landing)
tightened four seats, all verified green on the held tree:
battery 132/132 (RHO_FUEL law), suites 384/384, superdiff
375:0, leg-14 docs guard whole, battery fmt fixpoint. (1) THE
WASM-LEGALITY ROWS: the review's reach-map and split rows pinned
only the REFUSAL side; native89/91's "builds + runs on the wasm
roads" claims were pinned nowhere (an earlier battery comment
even named native_diff's refusal leg as the carrier — it never
was) — both grew build_wasm Ok rows (magic-checked), and both
programs were exec-proven under boot+wasmtime first ("wasi ok"
/ "wasm ok", rc 0). (2) THE BOOT PRECEDENCE TWIN: the review
text claimed the precedence probe "both roads" but only the
self-native lane existed — the smoke grew the rho-run twin over
the same fixture tree (root geomx v*3=21 beats the vendor's
v*2=14, exec-verified under boot before the edit landed).
(3) The N1.0 record archive indexed at its true 792 lines.
(4) THE 11a-r2 FIND, registered for the next cut: the 0.3.0
breaking window's range tail (both-bare-literal ranges default
usize, N1.0 slice 11's registered 11a-r2) is UNLANDED and the
review's 0.3.0 remainder line missed it; spec §20's "negative
literal follows §3's wrap" sentence is STALE (11c's by-name
refusal is the law, syntax §2.2 law 3) — both ride the cut.

---

### 2026-10-21 (session 78, third cut) — 9c-3 LANDED: std.native + THE PKG E2E — the module facade over the facts table, the verb-discipline package built natively, and the STD REACH MAP probed per seat

std/native/lib.rho: isa/os/page_size as plain library fns over
the unsafe window (the window is lexical; std code may open it).
The module seat proves itself on all three native seats
(tests/ir/native90 — value-checked in the smoke's docker arch
legs + the mac lane; the battery builds both arches), and the
wasm road refuses TRANSITIVELY through the module (both
compilers, span into the std source — the battery's transitive
row pins it; the gate's wasm-validate leg passes the file by,
the law named in the leg). THE PKG E2E: a fixture package built
through the VERBS (rho pkg init/add/lock — rho.toml + lock are
the writer's grammar), consuming BOTH the vendored geom dep
(through 9c-1's vendor base) and std.native, compiled by the
self compiler natively — twice=42 seat=11 page=16384, exit 42;
the vendored-std collision and the transitive wasm refusal pin
on the same verb tree. THE STD REACH MAP (each cell probed, not
guessed — one consumer per component on the mac-arm64 +
amd64-linux seats): collections/encoding/hash/io/json/utf8/
wasm/native whole-green (io's read_file is the R5 proof); rand
+ time green on their pure paths with the wasi paths refused by
name (seed_from_os → random_get, now() → clock_time_get); fs/
process/wasi refused outright — "ext:wasi_snapshot_preview1:* is
outside the module (the wasm kernel fns are not native fns)" —
later 0.3.x cuts carry the native seats. Found on the way: a
stray `rho pkg init` at the repo root writes rho.toml there
(the verbs are cwd-lawful; cleaned, no tree damage).

---

### 2026-10-21 (session 78, second cut) — 9c-1 LANDED: THE SELF VENDOR BASE — the rho-pkg layout resolves on the self native lane (the registered gap closed); the vendored-std collision and the bad-use refusal pinned

The registered vendor-base gap (session 77's close-out): the
self modsys's resolve_use carried [m.dir, root.dir] only, so a
rho-pkg package's vendored dep did not resolve on the native
lane. The port walks the ancestors of the root's dir, each
d/vendor a first-segment base AFTER the two — the nearest
ancestor whose vendor RESOLVES the use wins (boot picks the
nearest vendor dir then resolves within it; without an is_dir
primitive the resolution is the existence test, nearest-first
order keeping the discipline's precedence). The std arm grows
boot's vendored-std collision (a vendor/std above the root names
"nothing outside the reserved std/ may be named 'std'"). Seats:
tests/modsys/vendor_base_test.rho + the vendor/geomx tree (the
suite's wasm seat, module AND item imports through the base —
boot + self runners green), the battery's both-arch
build_native rows, the smoke's mac exec leg (twice=42 six=6) +
the two refusal pins on a dynamic tree (the bad use vendor
never masks — "unresolved use 'nosuch'"; the vendored-std
collision), with boot's own Phase P arms re-probed green on
the same tree. modsys 6/6, tests/std 30/30, selftest 2267/2267,
the canary byte-identical. The exec seat builds the fixture IN
PLACE (a /tmp copy loses the vendor walk's tree — the artifact
is removed after, the ring's zz_selfcli precedent).

---

### 2026-10-21 (session 78) — 9c-2 LANDED: intrinsics.native (D6), the native facts table — the third target split, folded per seat, the mutual refusal by name pinned on both roads; the session-76 laws' coverage thickened first

Session 77's registered close-out arc, first code cut. The
coverage thickening landed first (74256b4): the sub-32/i64
shift-count endpoints + the i16 divrem wrap (native86 + the
int_form_edge twin), the movabs literal-field bridge + the
two-literal park + the f32 twin (native87 + the struct_lit_store
twin) — all roads verified (the wasm lang twins green, both ELF
arches + the mac seat rc 42).

**9c-2 (spec §19.2)**: `intrinsics.native.{isa,os,page_size}` —
compile-time constants of the target (isa 0=amd64 1=arm64; os
0=linux 1=darwin; page 4096 the linux seats, 16384 darwin-arm64).
The self checker grows the road flag (`Ck.road`: 0 wasm the
default, 1 amd64/linux, 2 arm64/linux, 3 arm64/mac — set by
`build_native_os` before `check_all`), assigns ids 56..58
(append-only, the cross-compiler contract; boot's enum reserves
the block with a comment), refuses each table on the wrong road
BY NAME at check (a wasm build consuming native.* : "names native
facts"; a native build consuming wasm.* : "names the linear
memory"), and the lowering folds the facts per seat at the
lowering walk (never runtime calls; a road-0 fold arm refuses as
the bypass defense). Boot refuses the whole native table by name
at check (wasm-only toolchain; a name outside the closed set
stays "unknown intrinsic" in BOTH compilers — the first boot
draft caught that itself under the diag runner). Pins: native88
E2E (the smoke's cli9 leg per docker arch + the mac lane —
`isa=0/1 os=0/1 page=4096/16384`, all three seats
value-checked); native89 (the wasm.* refusal's native side —
wasm lane builds + runs, native refuses, battery row both
arches); tests/diag/unsafe_native_test.rho (the wasm side, both
runners) + unsafe_native_unknown_test.rho (the closed-set name
law, both runners); the smoke's arity probe (isa takes no args);
two battery rows (the fold builds per arch, the mirror refuses
per arch). The canary stayed byte-identical (the wasm emission
unperturbed). Found on the way (review inventory): a v128 value
on a native road refuses by the stack-args lane law ("the slice
is i64/f64-only") — a refusal, never silent, but not its own
law's name; recorded for the review's refusal inventory.

---

### 2026-10-21 (session 76, second cut) — THE LITERAL-FIELD STORE LAW + THE TYPE-FILE INVARIANT: a pre-existing amd64 segfault (ByteBuf.with_capacity) fixed and pinned; the driver fixup's reg_tys recorded

- THE FIND'S PATH: the reg_tys cut's byte-delta check (a
  ByteBuf + loop + literal-args program, built pre/post the
  fixup edit) segfaulted on linux-amd64 — PRE-EXISTING (the
  pre-fix binary crashed identically; 9ae47c0 green, 21395d5
  red — a bisect through the 10-13..10-18 window could not pin
  a single commit, the skips were the era's mid-edit trees).
  The probe ladder isolated it past std: `Box { buf:
  make([]u8, N, 0), n: 0 }` INLINE (the staged local always
  ran clean), BOTH field orders, 2-field only (a 1-field
  slice struct green), amd64 ONLY (mac + arm64 clean),
  crashing BEFORE any output.
- THE DEFECT, one look at the disassembly: the struct ctor's
  `n: usize = 0` field store loaded the base into r10, then
  the VALUE's literal bridge ALSO seated its movabs in r10 —
  clobbering the base — and the store wrote through the zeroed
  register (`mov %r10, 0x18(%r10)` → NULL+0x18). THE CLASS:
  sel_opnd's shared r10 serves BOTH spilled-int reloads and
  I64 literal bridges; a Store needs both operands alive at the
  memory op. The Cmp arm had solved its own twin long ago (the
  spilled side rides its slot in memory); the arm64 twin never
  had the class (its scratch law reloads x10 against literals'
  x17).
- THE FIX (the Store arm's pre-block): a spilled base with an
  I64 literal value seats the VALUE first (r10, surviving to
  the store) and the base rides r11 (free mid-arm — a Store
  parks no def); an F64v literal's r10 is consumed by its movq
  into xmm14, so the base's reload follows it back into r10.
  The both-spilled r11 pre-load keeps its own path.
- THE PIN: native87 (the literal-field store family — inline
  makes + literal fields, both orders, the f64 twin, the staged
  control, the std with_capacity shape, the fn-edge twin;
  `litstore ok`, exit 42) rides the smoke's leg 3 (both
  arches) + the mac leg 4; the wasm-road value landed as
  tests/lang/struct_lit_store_test.rho (6 stdout rows,
  boot==self byte-identical — the wasm lane was right all
  along). Every repro (gt1..gtg) green on all native roads.
- THE REG_TYS SETTLEMENT (session 75's named debt): all ELEVEN
  materialization sites in native_fixup_calls now record
  reg_tys beside reg_lanes (I64/F64, F32 by the callee's param
  lane) — the stamp rewrite's vreg() allocations land at their
  TRUE indices (before, id 132's type sat at index 124, and
  every dst-keyed isel rule silently defaulted past the hole).
  THE HONEST GATE: the fixup returns a named refusal when the
  walk breaks the invariant (next_reg == reg_tys.len() ==
  reg_lanes.len()); proved red/green by removing one push
  ("the const fixup desynced the type file in ... (reg_tys 83,
  reg_lanes 86, next_reg 86)"). BYTE-NEUTRAL on both ISAs
  (cmp'd pre/post on a walker + literal-args program): the
  stamp adjust's class is caught by the widened-feed seat /
  the Ref operand arm (fln=1) or the propagation flip — the
  dst's own type never changes the bytes today; the fix's
  value is the truthful indices, the guard, and the
  diagnostics for every FUTURE dst-keyed rule.
- Verification: corpus 380/380 (struct_lit_store_test the new
  row), diag 164/164, selftest 2267/2267, battery_native
  127/127 (twice — the store fix and the fixup edit separately
  byte-neutral to the pins), superdiff 371/0/9, the full
  native_smoke re-flown WHOLE with native87 in both legs —
  PASS. A bisect-era `make` had silently rebuilt build/rho from
  a pre-fix checkout — the re-flown superdiff caught it
  (pat_row_lit rc 0/1) before anything landed; the lesson rides
  the era's own law: the from-scratch verification re-runs the
  gate on the BINARY, not the tree.

---

### 2026-10-21 (session 76) — THE SUB-32 NARROW DISCIPLINE + THE LITERAL LANE BRIDGE: the staged edge seats' native verification found four defect classes; superdiff found boot's invalid-wasm literal

- Session brief: review the uncommitted tree (session 75's staged
  int-form edge seats — native86's three rows + the
  int_form_edge_test wasm-road value), improve, verify whole,
  commit; then continue per TODO.md (the reg_tys named debt, the
  ring). Start 01:58 CST, 10h mark 11:58.
- THE FLIGHT IN THE AIR AT REVIEW TIME: ring75 (launched 00:44 by
  session 75's tail, /tmp/ring75.log) held the selfcli lock
  through leg 2. The no-rho-self/no-gate/no-compiler-edit
  constraints held; the boot-only legs ran meanwhile: selftest
  2267/2267, corpus 379/379, diag 164/164, fmt fixpoint clean,
  the canary stable, the conformance map no-empty-rows. THE
  FLIGHT'S OUTCOME: leg 2 ran its FULL 3h cap at ~100% CPU with
  no diagnostic — the active-set sweep did NOT bring the
  interpreted child under 3h (a patience death, not a defect;
  the orphan killed, the lock healed per the stale-owner law).
  The cap question stays open for the row: raise it, or profile
  the child's remaining hot loops with progress markers.
- THE REVIEW'S OWN EXTENSION of the staged edge test: the staged
  rows covered each width's POSITIVE wrap only — added the
  NEGATIVE direction (i8: -128 + -1 = 127; i16: -32768 + -1 =
  32767 — the signed canonicalization's other half, the domain
  minima built behind fn boundaries per the opacity law), the
  i16/u16 add wraps whole, the SUB wrap at INT32_MIN, and the
  UNSIGNED mask endpoints (4294967295 >> 31 = 1; >> 32 =
  identity — the count-mask law's own row, the unsigned twin of
  the signed road's 1 << 32).
- **THE STAGED SEATS' NATIVE RUN FOUND THE CLASS WHOLE** (rc 21
  on the mac host, then on docker amd64): add8(127i8, 1i8) read
  128 where wasm reads -128 — the native isels had NO twin of
  the wasm irgen's emit_wrap (every Bin's sub-32-typed dst
  canonicalizes to its OWN width). The probe ladder widened it
  to FOUR defect classes across the roads:
  (A) THE NATIVE BIN WRAP — both isels, every int Bin kind: the
  dst computes in the i32 domain and never folds back to the
  domain width;
  (B) THE SELF NEG WRAP — boot's UN_NEG is multiply-by-(-1)
  WITH the narrow wrap ("the narrow wrap folds MIN*-1 back into
  range"); the self compiler's 0-x had no wrap: -(-128i8) read
  128 on self-wasm AND every native road (boot reads -128);
  (D) THE SELF UNSIGNED NOT WRAP — boot zeroes the top back for
  unsigned narrow lanes (~5u8 = 250); the self's xor-all-ones
  left the lane's -6 on BOTH self roads;
  (E) THE SHIFT-COUNT WIDTH MASK — spec §4 masks the count by
  the LEFT OPERAND'S width (1i8 << 8 shifts by 0, << 9 by 1);
  boot masks at emit; the self compiler masked to 31 on both
  roads (1i8 << 8 read 0 everywhere but boot).
  Plus the review's own find: amd64's Neg canonicalized lane-0
  dsts with an UNCONDITIONAL movsxd — an unsigned 32-typed neg
  read sign-extended garbage in any 64-bit consumer.
- THE FIXES: (1) the shared lower seats spec §4's count mask as
  a same-typed And on the COUNT operand (narrow_shift_count —
  both backends carry it, the roads' own 31/63 count laws never
  conflict with the pre-masked count); (2) the wasm irgen's Neg
  int lane and unsigned Not gain emit_wrap; (3) both native
  isels gain amd64/arm64_wrap_narrow (the sub-32 CAST family's
  own encodings: movsx/movzx r32,r/m8|16 and sxtb/sxth/uxtb/
  uxth, the signed kinds then widening to the 64-bit home) —
  seated in the Bin arms (arm64_bin's sgn param became the dst
  TYPE; the divrem paths wrap too), the Neg arms (the
  unconditional sxtw/movsxd replaced by the wrap), and the
  unsigned Not arms; ty_at reads the dst's recorded type
  (out-of-table defaults U32 — the one lane-0 kind whose wrap
  is nothing, exactly the old lane0_signed default's bytes).
- **THE BOOT FIND** (superdiff's re-flight, the differential
  working as designed): pat_row_lit_test's BOOT artifact has
  been INVALID WASM since 24ec927 — the row-context literal
  compare under a MIXED unified lane pushed the literal
  unbridged (i32.const 1 under f64.eq; f64.const under i64.eq
  in the mirror shape) — boot's own lenient interpreter
  compared the BITS and passed, `rho test tests` was green, and
  session 73's superdiff-green claim did not cover this file's
  final landing (the partial-re-flight lesson's FOURTH
  instance). THE LITERAL LANE BRIDGE in emit_enum.c: the
  literal emits in its OWN lane (the pattern's static type),
  then the existing emit_lane_conv bridges bit-exactly to the
  slot's unified lane. The self compiler already bridged
  (native83's landing had verified its side).
- Verification: native86 — returns 20-37's family green on ALL
  FIVE roads (boot-wasm, self-wasm, mac, docker amd64, docker
  arm64; `form-law ok`, 42); the edge test boot==self-wasm
  byte-identical (20 stdout rows); corpus 379/379; diag
  164/164; selftest 2267/2267; the canary unchanged; battery
  _native 127/127 (the byte pins held — the hand-built rows'
  type files default empty/U32, no wrap fires); superdiff
  370/0/9; the full native_smoke re-flown WHOLE — PASS (leg 3
  both arches + native81's dedicated legs + the mac leg 4).

---

### 2026-10-20 (session 75, second cut) — THE ACTIVE-SET SWEEP: the O(calls × vregs) live-across debt retired (both isels linear)

- The cut: session 71 registered the debt (after the args hoist,
  the remaining per-call nr-scan was the isel's quad); session
  73's ring flight ran the FULL 3h cap with no diagnostic — the
  sweep was the prime suspect. The re-cut: candidates ride START
  order via a COUNTING SORT over the position space (base is
  monotonic across blocks; the key domain is one past the last
  term position), and the per-call scan is one fused pass over
  the ACTIVE list — births enter (start <= cpos), dead entries
  drop (end <= cpos), live survivors FLAG AND LEAVE (slot_needs
  is sticky — a flagged vreg never rides a scan again), and the
  birth call's own dst + row tails keep their seat for the later
  calls they survive. Each vreg enters once and leaves once: the
  whole sweep is O(insts + vregs + calls).
- EQUIVALENCE, proved two ways: (1) the differential driver —
  the boundary shape (a param live across a call; a const born
  before one call, dying as the next call's arg; a call's OWN
  dst surviving its birth call and parking at the later one)
  built byte-identical under the old scan and the new sweep on
  BOTH isels (186/164 bytes, compared in full); (2) the battery
  — the same shape's exact bytes pinned as the regression hold
  (127/127; the prologue's frame size IS the slot set's
  observable).
- Measured: native81's 600-row build 361s -> 343s (modest — the
  shape's fn carries ~600 calls × ~3.6k vregs ≈ 2M checks ≈ 18s
  of interpreter time; the old law's cost scales exactly with
  that product). The payoff target is the ring child's big fns
  (thousands of calls × ~10k vregs = O(10^8) checks under the
  old law). Corpus 378/378 unchanged; the smoke re-flown whole.
- The capture-driver lesson (twice re-learned): hand-built call
  rows must ride the RT module emitters (`isel_module_rt_*` with
  the rt list — bare `isel_amd64` refuses out-of-module callees
  by design), and call args must be REGISTER values (a literal
  arg refuses; seat the const first).

---

### 2026-10-20 (session 75) — THE WIDEN PROPAGATION: the form law's mac correction (mac74's walker segfaults; session 74's smoke claim was partial AGAIN)

- Session brief: review the uncommitted tree (session 74's
  LANE-0 FORM LAW + ADDRESS-TYPE LAW + INT SCRATCH LAW landing),
  verify from scratch, commit, then continue per TODO.md (the
  active-set sweep named debt, the ring re-flight). Start 22:10
  CST, 10h mark 08:10 (next day).
- **The from-scratch verification caught what session 74's own
  re-flight did not**: boot rebuild green, corpus 378/378,
  battery 125/125 — then the FULL smoke died at leg 4's mac74
  (the managed slice-element walker family): rc 139, no output,
  `expected rc=42`. Session 74's status entry records the smoke
  green through its named catches (native51/54) — leg 4 never
  reached mac74 in that flight. THIRD instance of the partial
  re-flight lesson (73's native85, 74's mac74): a smoke claim
  is only as good as the rows it RAN; the from-scratch review
  re-flights whole or it is not a review.
- **The bisect** (native74 staged minimal: row 1 alone → `mini`;
  fill+clone → `mini3`/`mini5`): HEAD green, WIP red on every
  mac shape; arm64_bin forced X-only → green — the defect is
  the W-form arithmetic class, mac road only (docker legs 3
  passed the same probes).
- **The class whole** (three seats, one law): the mac road's
  LANE-0 WIDENING pass (widen_buf_lane0_mac, N1.1d) flips
  pointer PRODUCERS to lane 1 — but every lane-0 CARRIER of
  those pointers stayed lane 0, and the W-form law truncates at
  the dword: (1) THE STAMP REWRITE'S data-24 ADJUST — the
  driver's rewrite appends `Bin(Add, data, -24)` as a "plain
  I32 Bin" over the (widened) buf_alloc/slice_copy dst; probed
  live: dst130, x=r16, y=-24, b0i18 — and the dst sits PAST the
  type file's end (reg_tys.len() 124 < next_reg 132 in mini's
  main), so NO dst-keyed isel rule can see it; (2) THE FILL
  LOOP'S DATA PARAM — the block param carrying the data pointer
  across br edges (the producer lists never see phis): the
  fill's `data + i*4` add truncated it (mini3/mini5's crash);
  (3) K.SLICE_COPY'S DST — absent from the producer list, so
  the CLONE's stamp adjust feed AND its cell-walk params rode
  lane 0. At HEAD every one of these computed X-form "by
  accident" (arm64_bin ignored the lane); the W-form law
  surfaced the fiction's missing half.
- **THE FIX, two layers**: (1) THE WIDENED-FEED SEAT — both
  isels' REF-WIDTH GUARDS now also park a lane-0 dst FED by a
  lane-1 int operand in the 64-bit domain (the lower emits
  uniform-width Bins and casts between them, so only the mac
  widening ever mixes the widths; the type-hole tail — the
  driver's appended vregs — cannot be flipped by the pass and
  is covered exactly here); (2) THE WIDEN PROPAGATION —
  widen_buf_lane0_mac now sweeps to a FIXPOINT: the producer
  lists (grown by the one predicate "the call YIELDS a heap
  pointer": slice_copy, strcat2, realloc, sb_cat, alloc, retain
  join buf_alloc/sretain/append/nb_*), a lane-1-fed Bin dst,
  and a block param fed by a lane-1 edge arg flip monotonically
  0->1 until stable (pointer chains ride 2-3 sweeps); honest
  i32 lanes (counters, byte-count muls) stay lane 0; Ref-typed
  dsts never flip (their own guard covers them).
- **Debug tooling note**: the WPROBE method — a temporary
  refusal inside the isel's Bin arm naming fn/dst/feeds/block/
  index — identified the adjust in two runs where the IR dump
  misled (print.rho RENUMBERS vreg ids for display; the dump's
  %24 was the real dst130). The `rt` field (reg_tys.len())
  exposed the TYPE HOLE. NAMED DEBT registered: the driver
  rewrite's appended vregs land outside reg_tys/reg_lanes —
  every dst-keyed isel rule silently defaults on that tail; the
  honest fix records the tail's types at the rewrite, its own
  small cut.
- **The propagation's own correction** (the second smoke
  flight's catch, mac55 — the fnv/hash family): the first param
  flip was whole-type, and a Buf2 ROW param fed by a widened
  base flipped to I64 — breaking the isel's EDGE MOVE-A-ROW-
  WHOLE check (the fnv string-key loops refused to build). THE
  ROW-SURFACE LAW rides the propagation now: a Buf2 param flips
  its LANE ONLY (the original SlotSet arm's own law), only the
  scalar I32 fiction flips whole, and Ref/EnumAs/float params
  never flip. Pinned in the same white-box row (the Buf2 pair's
  lane flips, its type stays).
- Verification: mini/mini3/mini5 + native74 + native55 green on
  the mac host (exact expected output, rc 42); corpus 378/378;
  battery 126/126 (the white-box propagation row pins the loop
  shape's flips AND stays, plus the Buf2 lane-only law); the
  full smoke re-flown WHOLE — PASS (the third flight: flight 1
  caught mac74, flight 2 caught mac55, flight 3 green end to
  end — the whole-flight discipline paying for itself twice in
  one session).

---

### 2026-10-20 (session 74) — THE LANE-0 FORM LAW: session 73's named isel defect settled, and the sweep found it four divergences deep (the MADD sf-bit broke EVERY big i64 mul on arm64)

- Session brief: review the uncommitted tree (session 73's
  W.0.2.5 landing — reviewed, verified from scratch, committed
  as 24ec927), then continue per TODO.md: the N1.x row's named
  defect (the sub-32/int negative-payload slot law, native83
  staged). Start 18:16 CST, 10h mark 04:16 (next day).
- **The registered defect reproduced** (boot 42 / self-wasm 42 /
  native-mac 16 on the minimal payload-binder shape), then the
  disassembly opened the class whole: the park's truncating
  32-bit move (`mov w11,w0` / `movl %eax,%r10d`) parks
  0x00000000FFFFFFFF while the read AND the compare run 64-bit
  (`ldr x10` + `cmp x0,x17` / `movq` + `cmpq`) — the loads had
  carried an I32 SIGN LAW (movsxd, "the zero-extending 32-bit
  load broke negative compares") since H3 cut 2, but no other
  producer honored it.
- **THE GROUND-TRUTH PROBE** (the cut's own method): a
  value-row ladder over runtime-opaque negatives — every operand
  behind a fn boundary, because the CONST FOLDER had masked the
  arithmetic class in every naive repro (the first ladder's
  negative chain folded to a canonical Const at the lower and
  passed; negplain's call-bound chain failed). Four divergence
  classes surfaced: (1) THE MADD SF-BIT (arm64 alone): the
  register mul emitted sf=0 MADD unconditionally — 2^40*4 read 0
  natively (amd64's imul carries REX.W; correct); (2) LANE-0
  ARITHMETIC FORMS: arm64 mixed W-form mul with X-form
  add/sub (negative chains non-canonical, rc 20); amd64 ran
  all-X (correct for non-wrap, but wasm's mod-2^32 wrap row —
  INT32_MAX+INT32_MAX — diverged on BOTH); (3) THE I64->I32
  CAST zero-extended its truncation on both isels (rc 106
  amd64); (4) the registered payload park.
- **THE SETTLED LAW** (THE LANE-0 FORM LAW): a lane-0 int
  value's canonical GPR form is the EXTENDED 64-bit form of its
  32-bit bits — sign-extended for the signed class (I32/I8/I16),
  zero-extended for the unsigned kinds and the row lanes; lane-0
  arithmetic computes in the W forms (wasm's exact mod-2^32
  domain, the shift-count mask to 31 included) then
  canonicalizes — sxtw/movsxd for signed dsts, the W write's own
  zero-extension for unsigned; the I32 cast target is
  wrap-then-sign-extend for EVERY source (a u8's domain never
  sets bit 31, so the widening pair's one-law form costs no
  value); a parked slot's upper dword is don't-care bytes, every
  lane-0 READ normalizes to the reader's own type (slot_park's
  sgn0 seat — the unsigned/float sources keep the conv); int
  compares stay 64-bit over canonical forms. Seated: arm64_bin
  (lane+sign params), amd64's Bin forms, Neg (W + extend), both
  cast emitters' I32 tail, both slot_park twins.
- **Battery**: the ct cast row and the u8-widen row re-pinned to
  the law (the old pins held the defective per-source
  exception); 124/124 with RHO_FUEL (the two native60 rows had
  also failed the first run without it — the fuel law, re-hit).
- E2Es: native86 (the form-law family — negatives, wraps,
  casts, payload parks, the unsigned compare — all roads 42),
  native83 UNSTAGED into the smoke's legs 3+4 with its own
  acceptance rows, and the wasm-road value landed as
  tests/lang/int_form_test.rho (boot+wasm byte-identical);
  rho test tests 378/378. The fmt paths spot-probed (negative
  i32/i8 payload prints identical on all roads).
- **THE ADDRESS-TYPE LAW** (the smoke leg-4's catch — the form
  law's own correction): mac51 (the counted-block kernel) went
  down SIGSEGV (rc 139) — the form law had wrongly swallowed the
  ADDRESS family: elem_addr and the fill loops type the
  element-address chain IrTy.I32 (the wasm32-compat fiction),
  but on the native roads those lane-0 vregs carry FULL 64-bit
  pointers (the mac window's rebased bases) — the W-form add
  truncated one at the dword and strb'd through the wild
  address. The lower now types the address chain IrTy.Ref end
  to end (elem_addr, the array/fill base+off walks, alloc's
  +16 payload, ptr_add — and, from the SECOND leg-4 catch
  (mac54, the format builder), the WHOLE len@np-8 header family
  — eighteen `Sub(ptr, 8|16)` sites whose dst feeds a Load —
  thirty sites whole; the wasm road untouched: Ref's lane is 0,
  the same i32 locals and op forms byte-for-byte) and BOTH isel
  Bin dispatches carry THE REF-WIDTH GUARD (a Bin touching a
  Ref-typed dst or operand parks in the 64-bit domain — no
  W-form, no canonicalize). native51 + native54 green again (42
  on all roads).
- **THE INT SCRATCH LAW** (the smoke's own find, the second
  defect of the cut): the first full smoke re-flight failed at
  native85 arm64 (rc 10 — the const struct-pattern probe's first
  arm, `Pt { x: 0 }`, matched EVERYTHING). Bisected to HEAD
  (24ec927) — PRE-EXISTING, deterministic, and NOT reproducible
  against session 73's "legs 3+4 green for native84/85" claim:
  that final re-flight must have been partial (the honest read
  of the record; the taint-kill/re-fly sequence left the
  native85 arm64 rows unrun). Root cause: the arm64 int Cmp isel
  seated BOTH literal operands on the ONE literal scratch x17 —
  `mov x17,#1; mov x17,#0; cmp x17,x17` — always equal (the
  amd64 twin has the r10/r11 both-literal law; the arm64 twin
  never got it; W.0.2.5b's const-folded struct scrutinee put a
  literal-vs-literal compare in an E2E for the first time). The
  fix seats y BEFORE any colliding write — literals through x10
  when x sits x17, spilled reloads through x17 when x sits x10
  (the both-spilled class rode the same gap; the Bin isel had
  its own both-literal law all along — only the Cmp lacked it).
  Pinned by the battery's int-scratch row (the exact bytes:
  MOVZ X17 / MOVZ X10 / SUBS distinct operands) + native85's
  rows on all roads (42).
- LESSON (re-learned from the ladder's own first draft): a
  repro whose operands const-fold proves nothing about the
  runtime isel — the folder produces canonical Consts; opacity
  (fn boundaries) is a REQUIREMENT of every isel probe, now
  written into native86's header. AND the second lesson of the
  cut: a smoke claim is only as good as the rows it actually
  ran — the re-flight after an edit must be WHOLE, and the
  session-73 record overstated it.

---

### 2026-10-20 (session 73) — W.0.2.5 LANDED WHOLE: string-literal + struct patterns emit on both roads; the ring re-flight's cap outcome

- Session brief: review the uncommitted tree (session 72's
  staged W.0.2.5 boot-side emit + fixtures), complete and land
  it, then continue per TODO.md. Start 07:18 CST, 10h mark
  17:18. The ring re-flight (ring71b) was STILL IN THE AIR at
  review time — the no-rho-self/no-gate/no-compiler-edit
  constraints held until it landed.
- **The ring re-flight's outcome** (04:34 → 07:34, killed by
  its own 3h cap): leg 1 green; leg 2 (the native child — the
  self compiler compiling itself natively under the
  interpreter) ran the FULL cap at ~99% CPU with NO defect
  diagnostic and did not finish — the deepest flight yet
  (flight 1 died at the frame ceiling; flight 1b at the
  scalar-top slot_get; this one died of patience, not
  defects). The cap's alarm killed the wrapper but orphaned
  the build process (180+ min CPU at kill time); the orphan
  was killed and the selfcli lock healed (stale-owner law).
  The open question for the N1.x row: raise the cap (a
  completion-vs-wedge decision needs evidence — e.g. an
  irgen-phase progress marker) or profile the remaining hot
  loop first; the named live-across sweep debt is the prime
  suspect.
- **W.0.2.5a + W.0.2.5b LANDED** (the registration's two rows,
  one landing commit): boot's emit_enum.c seats the
  string-literal arm (k.strequal over the parked lanes — the
  ptr lane rides the pre-switch push; the literal folds into
  the pool, the concat folder's law) and the struct-pattern
  walk (fields load at their byte offsets into fresh slots,
  the sub-pattern recurses — the field-access emit's own load
  shape, layout_of under the struct's HOME module); the self
  lower seats the twins (low_pat_lit's NodeKind.Str arm BEFORE
  the scalar-top split — a string scrutinee is always a row;
  pat_field_base/low_pat_struct/collect_binders/the struct
  or-alternative with loaded rows as join temps).
- **The three checker finds the probes surfaced** (each fixed
  in the landing commit): (1) a GENERIC struct instance's
  field binders wore the raw 'T' in BOTH checkers —
  bind_pattern (boot) and pat_binders/pat_irrefutable (self)
  now substitute the scrutinee's type arguments (the
  member-access law's twin); (2) the SELF match_exhaustive
  returned false for a struct scrutinee WITHOUT bailing — the
  acceptance gap hid behind the lower's stale refusal all
  along; it now refuses with boot's message (pinned by
  tests/diag/pat_struct_exhaustive_test.rho on both roads);
  (3) the self low_match granted a string scrutinee ONE scalar
  lane — the Buf2 pair needs two (latent: no lane-reading
  pattern arm existed before 5a).
- **THE NESTED OR-BINDER DEFECT** (found by this session's own
  edge-case sweep, a PRE-EXISTING class): a binder nested
  inside a row sub-pattern of an or-alternative — `(0, (b, c))
  | (1, (b, c))`, or a struct field's sub-pattern — never
  parked as the self road's join temp; the join block read a 0
  placeholder and the arm body printed zeros (boot correct all
  along; the tuple twin latent since W.0.2.3b). The fix threads
  the OrJoin through every nested pattern walk — low_pattern's
  PatBind parks its value when a join rides, and the tuple/
  struct/variant sub-walks pass it down — with the ornest rows
  (tuple_test.rho, pat_struct_test.rho) pinning both parkings
  (the first alternative's hit and the second's). RE-LEARNED
  the hard way: this edit landed WHILE a smoke battery was
  mid-flight — the battery's later rho-self invocations read
  the edited compiler, tainting the run (the session-56
  no-edits-during-smoke law); the run was killed and re-flown
  clean.
- **THE PEEK-KEEP NATIVE DEFECT** (the smoke's own find, born in
  48a7d04 with the weak.get peek law itself): the h4 slice's
  `Retain(Reg(sbase+1))` keyed the Some row's i32 LANE type —
  the native driver's retain gate refuses non-managed regs, but
  the wasm road has no such gate, so only the native build of
  the weak family refused (`native: retain over 'a non-managed
  value'`, native73's row; the h4 sessions verified the peek on
  the wasm road only, and the smoke had not run whole since).
  Bisected from native73's smoke failure across the history
  (2f9516f green → 48a7d04 red). THE FIX CAME IN TWO LAYERS,
  each exposed by fixing the one before: (1) the lower's peek
  now emits boot's twin — a DIRECT k.retain/k.release CALL over
  the slot read (the gate's own Ref-arm rewrite shape, seated
  on both roads' kcall tables); (2) with the build unblocked,
  native73 EXECUTED wrong (rc 4: the masked-death row) — the
  native weak_get twins parked the DEAD BLOCK'S POINTER in the
  None row's payload lane (`mov x1,x0` / `mov rdx,rdi`; the
  wasm twin parks 0), and the peek's retain over it
  RESURRECTED the dead block's rc (probe #2 read Some). The
  None path now parks 0 (the wasm twin's law, boot's own
  comment had named it: "None's 0 rides the pool guard") and
  the native k.retain/k.release twins (amd64, arm64-linux, mac)
  grew the ZERO GUARD — the wasm pool-guard's native twin
  (test/cbz → ret), so a None payload retains/releases
  nothing. Battery pins: the H2a blob lengths re-pinned
  (amd64 284→309, arm64 288→304) and the weak-family block
  grew the None-parks-0 + zero-guard byte/word pins on both
  ISAs. weak_linger_test byte-identical on both roads after.
  The smoke's shared-loop fail() label still says "native9" —
  a stale label from the loop's single-probe era (it named
  native73's failure misleadingly); to be reworded with the
  next smoke edit.
- **The review's own improvements to the staged tree**: the
  struct-pattern emit resolves the layout under ts->home (the
  variant arm's ps->home law); the staged native84 probe split
  into native84 (string-lit patterns) + native85 (struct
  patterns) so each row's acceptance carries its own probe;
  the or_join_tail helper deduplicated the tuple and struct
  or-alternative tails.
- native83 (session 72's row-context literal-pattern E2E)
  landed with its staged smoke legs — the bool/float payload
  literal classes now have native-road coverage.
- Verification: `rho test tests` 377/377 (boot); diag 164/164
  with the pat_string_lit refusal pin RETIRED (5a's law) and
  pat_struct_field_test.rho added (the unknown-field negative —
  both compilers' diagnostics share the `no field 'z'`
  substring); selftest 2267/0; both roads byte-identical on
  pat_string_test, pat_struct_test, tuple_test (the ornest
  rows), pat_row_lit_test, and native84/85 (wasm lanes);
  superdiff 367 pass / 0 fail / 9 skip (harness artifacts,
  re-flown clean after the mid-flight-edit taint was caught);
  battery_native 124/124 (the peek re-pins); native_smoke legs
  3+4 green for native84/85 (both arches + the mac host lane —
  the final re-flight after the native83 stage-out).
- **THE SUB-32 NEGATIVE-PAYLOAD ISEL DEFECT** (native83's own
  find, the probe's exact purpose — REGISTERED, not yet fixed):
  a NEGATIVE sub-32/int payload binder misreads on BOTH native
  isels — the park stores the 32-bit word (`mov w11,w0`; `str
  x11` parks 0x00000000FFFFFFFF) while the read and the compare
  run 64-bit (`ldr x10`; `cmp x0, x17` with the full -1) —
  `Neg.S(0-1, 0-2)`'s binder a reads 4294967295 ≠ -1 (rc 16;
  the same class takes H.P(0-7)'s n and every negative i32
  computed payload; POSITIVE values pass — the u8-255 rows were
  green — which is why no prior E2E caught it: no fixture ever
  matched a negative literal payload or bound a negative one
  on the native roads). Repro: /tmp/negmin.rho (boot 42,
  self-wasm 42, mac-native 16). The fix needs the isel's
  lane-0 slot law settled (sign-extend at the park, or the
  width-correct read+compare) — its own N1.x cut; native83
  (the row-context literal E2E) stays STAGED with it, its
  wasm-road value landed now as
  tests/lang/pat_row_lit_test.rho (both roads byte-identical,
  the class's first coverage on any road). The smoke's stale
  single-probe-era fail() label ("rho-self native9 build")
  reworded to "probe build" — it named native73's failure
  misleadingly during the bisect.

---

### 2026-10-20 (session 72) — W.0.2.5 REGISTERED: two spec/emit pattern divergences found by the coverage sweep (string literal patterns, struct patterns)

- Session brief: review the uncommitted tree (none — clean at
  839606c), then continue per TODO.md with the 0.2.x line first.
  Start 05:12 CST, 10h mark 15:12. The ring re-flight
  (ring71b, launched 04:34, cap ~07:34) was IN THE AIR the whole
  time — the selfcli lock held by leg 2 makes rho-self unusable
  and build/rho (rho-self's runtime) un-rebuildable, so this cut
  is docs + wasm-road work only; the native verification of the
  coverage probe below rides the post-flight cuts.
- **THE COVERAGE SWEEP'S FIND** (the trigger for everything in
  this cut): session 71's scalar-top law split low_pat_lit into
  a DIRECT arm (top-level scalars — native82 pins it) and the
  ROW arm (slot read kept for enum payloads and tuple elements)
  — and the ROW arm had no native-road coverage at all, the
  bool/float payload literal classes had NO coverage on ANY road
  (the enum_lanes fixtures BIND, they never match literals), and
  the int payload family (094's shapes) had none beyond the wasm
  lane — the lenient-lane divergence class the scalar-top law
  itself retired. native83 (the row-context literal-pattern
  E2E: bool/float payload lits under mixed and i64-won lanes,
  computed float scrutinees, u8/i8/i16 payload widths with the
  grammar's no-sign literal law ridden by binder-arm value
  checks, tuple element lits, a second-slot literal with a
  guard, payload-lit or-alternatives) is WRITTEN and wasm-green
  (`row-lit ok`, exit 42, fmt-clean); its smoke legs (probe
  list + leg 3 + the mac lane) are staged; it lands with its
  native verification after the flight.
- **THE TWO SPEC/EMIT DIVERGENCES** (each probed to root through
  boot before registering): (1) STRING LITERAL PATTERNS — §7's
  literal class is `int | float | bool | string`, the
  exhaustiveness law names the string scrutinee class, both
  compilers parse + check the form, and both EMITS refuse
  (boot's `emit: string literal patterns ride B7.3`,
  emit_enum.c; the self lower's `rides H1.18 (strings)`
  backstop) — B7.3 and H1.18 both landed without the pattern
  arm, so both wave names are stale and no row owns it. (2)
  STRUCT PATTERNS — §7 specifies the class whole (fields,
  irrefutability, the struct-scrutinee exhaustiveness law),
  B2.2's parser and H1.8 slice 1's checker landed it, and both
  emits refuse (boot's `struct patterns ride a later wave`,
  emit_enum.c; the self lower's catch-all `rides a later
  slice`). The freeze-audit §7 bullet CLAIMED both classes
  "lands" citing lang/match + corpus/021 — neither fixture
  carries either form; the audit is corrected in the same
  commit, and the completions are registered as the W.0.2.5
  rows (docs/roadmap/phase-w-0-2-5.md): the emit finishing is
  closing the frozen law, not extending it.
- The refusal pin that lands WITH this registration:
  tests/diag/pat_string_lit_test.rho (the string-lit-pattern
  refusal, `// expect: string literal patterns` — the negative
  side had no pin either); it RETIRES in the W.0.2.5a commit.
  Verification: the diag suite 163/163 with it; both new files
  fmt-clean.

---

### 2026-10-20 (session 71) — THE SLOT-REUSE COLORING: the ring leg-2's root fix landed (the frame is the max simultaneous parked set, not the total)

- Session brief: review and land session 70's uncommitted tree,
  then continue per TODO.md — the live row is N1.x (the ring
  re-flight past the 32KB-frame ceiling). Start 00:26 CST, 10h
  mark 10:26.
- **Where the ring died** (session 69's detached flight, log
  /tmp/ring69.log): leg 1 green; leg 2 refused at
  `isel_arm64: zz_selfcli.rho: frame over the 32KB slot ceiling`
  — the child build's isel wanted 79,008 bytes of frame under
  the OLD total-count slot law (9,876 seats, one per distinct
  vreg ever parked, ~99% dead at any point). Session 70 cut the
  root fix overnight; this session reviewed, completed, and
  landed it (7a48313).
- **THE LAW**: every slot-granting walk — the slot-only rows,
  the spilled assigns, the call parks, the row-seat lanes —
  funnels into ONE need-set, and `slot_reuse_color` seats it by
  linear interval over the same expiry law linear_scan trusts
  (owner's end < next start frees; first-fit lowest index,
  deterministic; the min_end lower bound keeps the all-live fn
  off the O(slots) scan). **THE EDGE-HANDOFF LAW** rides with
  it: a slot-homed block param's seat is written by EVERY
  incoming edge's pm — a backedge writes it linearly after the
  param's own last use — so the param's effective interval spans
  all its block's edge positions (both directions; native7b's
  loop-carried corruption was the shape this guards).
- **The review's own finds, fixed before landing**: (1) the two
  honest-gate battery rows (H1a/R1) asserted refusal strings
  that predated the base-diagnostic — the asserts now pin the
  real strings; (2) `def_op_diag` still wore its TEMPORARY
  DEBUG comment — it is the permanent refusal diagnostic now
  (the fn, the vreg, its type, its defining op kind + seat);
  (3) `ir_ty_name`'s catch-all printed every compound variant
  as "ty" — EnumAs(n)/Buf2/Fn2/Weak name themselves now; (4)
  `mk_pressure_mod`'s pub (a leftover from a deleted mirror
  probe) reverted.
- **THE CALL-PARK ARGS HOIST** (the E2E's own find): native81's
  600-row format chain exhausted the interpreter budget in the
  isel's call-park walk — the args loop sat INSIDE the
  per-candidate vreg sweep (O(calls × cargs × nr)). Args park
  unconditionally, so their lanes take slot_needs directly, once
  per call; both isels' twins hoisted, byte-identical pins held
  (battery_native 123/123 before and after). Measured: the
  600-row build went from budget-exhaustion to ~361s. The
  remaining O(calls × nr) live-across sweep is REGISTERED as
  the N1.x named debt — the linear fix is an active-set sweep
  (interval bucketing + compaction), its own cut.
- **The measurements behind the resize decisions** (the bisect,
  100/300/600 rows × int/format shapes): 100-format 15s,
  300-format 119s (pre-hoist), 600-int 77s, 600-format 362s
  mac + 360s amd64 (post-hoist). The format shape carries the
  quad (string rows + parks multiply vregs per row); the int
  shape is linear-ish.
- Verification: battery_native 123/123 (twice — the polish pass
  and the hoist pass, the second proving byte-identity); fmt
  fixpoint applied (lib.rho reflowed 286 bytes); native81 E2E
  — 600 sequential format rows, each parked at its compare and
  reused by the next — execs rc=42 with `park81 ok` value
  checks on the mac host (arm64) AND docker linux/amd64; the
  smoke carries it on DEDICATED legs (its 361s build outruns
  the shared probe loop's 120s cap — cap 500, both arches,
  plus the mac lane's own leg).
---

### 2026-10-20 (session 71, the second cut) — THE SCALAR-TOP MATCH LAW: the ring's 10-20 leg-2 blocker (a slot_get over a non-row) retired at the lower

- **The flight's outcome** (01:22 → 03:39, 2h17m — under the 3h
  cap, PROGRESSING the whole way): leg 1 green; leg 2 died PAST
  the frame ceiling, deep in the child's own wasm backend —
  `isel_arm64: irgen.rho.gen_module_g: slot_get rides the row
  surface ... at base v1206 bool def=Cmp@b62i8 idx 0`. The base
  diagnostic this session made permanent named the file, the fn,
  the vreg, its type, and its defining op — the hunt was one
  read, not a debugger arc.
- **The root**: the lower's pattern-lit read (low_pat_lit)
  emitted `SlotGet(0, scrutinee, 0)` UNCONDITIONALLY — the lane
  read for an enum row, but a TOP-LEVEL literal pattern's
  scrutinee is a SCALAR by the checker's law (enums ride
  PatVariant, tuples ride PatTuple), and the child's own
  `match g.m.elems.len() > 0` (a Cmp-defined bool) was the
  first native consumer. The wasm lane's local.get satisfied
  the read silently — the divergence was always there, hidden
  by the lenient lane.
- **The law**: low_pat_lit's direct arm — the top-level scalar
  contexts (low_pattern's PatLit arm, low_pat_or's scalar
  alternatives) compare the scrutinee's own register; row
  contexts (tuple elements at their slot offsets, enum payload
  lits) keep the slot read. The IR now carries no slot op over
  a non-row anywhere the surface can build one; the honest
  gates stay whole (a hand-built scalar slot_get still refuses
  — H1a's pin holds).
- Verification: native82 — the full scalar family (bool both
  arms, int hit + wildcard, or-alternatives hit/miss, float
  FEq, u32) — execs rc=42 with value checks on docker amd64
  AND the mac host; battery seam 71 pins both-isel builds
  (124/124); the corpus rides the wasm road unchanged
  (372/372 — the semantics identical, the sv copy local just
  disappears from the bytes); the smoke carries the probe row
  + the mac lane (663b4a6).
- The ring re-flights at 04:34 (log /tmp/ring71b.log, marker
  /tmp/ring71b.done) — the second flight past a retired
  blocker in one session.
