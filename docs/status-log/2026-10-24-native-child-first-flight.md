# Status log — 2026-11-19 … the native close (sessions 190–197; 198 moved to its own file)

**LIVE** — session 190 and later land here, NEWEST ENTRY FIRST (the
index's law: new entries go just under the `---`, at the top of the
entry block). Sessions 187–189 moved verbatim to
[2026-11-23--11-24-s187-189-wr20-gate-runtime.md](2026-11-23--11-24-s187-189-wr20-gate-runtime.md)
at the 2026-11-25 soft-cap cut (the session-189 boundary cut, that
session's own tail registered as the successor's first housekeeping).
Sessions 177–186 moved verbatim to
[2026-11-21--11-23-s177-186-release-hold-d2-tail.md](2026-11-21--11-23-s177-186-release-hold-d2-tail.md)
at the 2026-11-23 soft-cap cut (session 188's landing crossed the
~1,000-line protocol boundary). Sessions 173–175 moved verbatim to
[2026-11-19--11-21-s173-175-d2lnx-linux-e2.md](2026-11-19--11-21-s173-175-d2lnx-linux-e2.md)
at the 2026-11-21 soft-cap cut (session 181's landing crossed the
~1,000-line protocol boundary). Sessions 161–172 moved verbatim to
[2026-11-14--11-19-s161-172-d2-e1-flights.md](2026-11-14--11-19-s161-172-d2-e1-flights.md)
at the 2026-11-19 soft-cap cut (the file rode the ~1,000-line
boundary's overdue line through the D2 and E1 flights).
Sessions 151–160 moved to
[2026-11-12--11-14-s151-160-d1-value-e2.md](2026-11-12--11-14-s151-160-d1-value-e2.md)
at the 2026-11-14 soft-cap cut (the ~1,000-line protocol boundary,
D1's law — the cut rode the boundary's overdue line, the file at
1,043 at HEAD; the repayments' own touches — the 158 entry's
title, CUT-3 label and witnesses lines, and the 159 record's
repaid-note extension — are the only ones, owned in the archive's
header; and the
header's old ARRIVAL-ORDER claim retired with it: the 2026-11-14
block had landed in append order against the index's newest-first
law). Sessions 140–150 moved verbatim to
[2026-11-10-s140-144-register-open.md](2026-11-10-s140-144-register-open.md)
and
[2026-11-11-s147-150-waves-land.md](2026-11-11-s147-150-waves-land.md)
at the 2026-11-12 cuts (the first cut rode the boundary's overdue
line; the second, the same day, split the archive at the 11-10/11-11
session boundary when the soft cap was re-armed).
Sessions 135–139m to
[2026-11-08--11-09-s135-139-parking-modernization.md](2026-11-08--11-09-s135-139-parking-modernization.md)
at the 2026-11-10 cut; sessions 131f–131i to
[2026-11-07-131-knot-cuts.md](2026-11-07-131-knot-cuts.md)
at the 2026-11-09 cut; sessions 128–134 to
[2026-11-06--11-08-s128-134-repayment.md](2026-11-06--11-08-s128-134-repayment.md)
at the 2026-11-08 cut; sessions 116–127 to
[2026-11-02--11-06-s13-repayment.md](2026-11-02--11-06-s13-repayment.md)
at the 2026-11-06 cut; sessions 108–115 to
[2026-10-31--11-02-read-arm-s13-boot.md](2026-10-31--11-02-read-arm-s13-boot.md)
at the 2026-11-03 cut; sessions 101–107 to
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

### Session 194 (2026-11-25, from 22:13): THE CONSENT PAIR'S GUARD HEALS — four measured defects in the modernization wave's own instruments, two new batteries, gate leg tb

Arrived to a CLEAN tree and the ring flight healthy (child5, PID
76261, launched 18:39:16 with the real 2^46 fuel and the release
cut's 16h cap; leg 2 mid-lower) — the flight owns libs/std/boot,
so the session's surface is tools/ + docs/ again. The tools-battery
coverage audit found the modernization wave's consent pair (the
instruments the post-park while→for sweep will ride) carrying NO
test batteries and, read closely, FOUR real defects between them —
every one reproduced synthetically BEFORE its heal (red-before in
hand).

**The defects, to the line.** (1) `modernize_loops.py -r`'s guard
searched for ANY reference to the index after stripping the exact
`i = i + 1;` string — so it rejected every real range walk (the
reads its own docstring says the mode exists to allow: `s.get(i)`
trip it) — and worse, on a pure double-increment body the strip
erased the mid-body copy too, converting a step-2 walk to step-1
with the reassignment left inside the for body (measured:
`converted 1`, the wrong shape emitted). The heal: reject only an
ASSIGNMENT (`iv (= [^=]|+=)`, loop_audit's own advance shape —
the lazy capture keeps the tail increment out of body, so any
match is a real jump); reads pass. (2) `-e`'s mutator list
(push|set|insert|remove|pop) missed the tree's real surface —
clear (8 sites), retain (2), append (3), reserve (4) — and a body
that clears the collection converted whole: the while form
re-reads `.len()` live each iteration, the for walks the snapshot
items() returned, so the two shapes answer different element
counts (measured mis-conversion). The list grew all four. (3)
`loop_audit.py` counted braces with `lines[j].count("{")` — a
string literal carrying an unbalanced `{` (rho's fmt strings do
it everywhere) swallowed the loop's close, the scan ran into the
following code, and an assignment to the index AFTER the loop
passed the guard as a false negative (measured: rc 0 on the
never-advances shape). The heal: a string-aware, comment-aware
line scanner (escapes handled, the state carried across lines),
the battery's false-pass row pins it. (4) the diagnostic defect
under (1): the -r contract text now says what the code does
(reads pass, writes reject, the dangling final-value read is the
checker's loud refusal, not a silent one).

**The batteries + the leg.** `tools/modernize_loops_test.sh` (12
rows: both modes' canonical converts, the gap-rides-through law,
the index-reference/mutation/no-tail-increment rejects, the -r
read-convert + double-increment/jump rejects, idempotence to the
byte, the usage refusal, and control 12 — the LIVE tree through a
copy: link.rho carries 10 canonical -e shapes, 9 consent, and
loop_audit stays clean on the converted copy; the row flips when
the wave lands, c_shadow_lint control-4's shape) and
`tools/loop_audit_test.sh` (6 rows: clean, stuck, the false-pass
trap, the honest brace-in-string, the binary-search move form,
and the live tree rc 0). Both wired as gate leg `tb` (tier 0,
milliseconds) beside `c_shadow_lint_test.sh` — the registry is
48 legs, and the UNFLOWED-LEG CATCH earned its keep on the wire
itself: the first tb flight answered `counted green but never
flew` because the flight sequence lacked the call site, exactly
the cut-4 law's shape, fixed before the green flight.

**The evidence set.** Both batteries green (12/12, 6/6) with the
shadow battery standing (4/4); `RHO_GATE_ONLY=tb` GREEN (1/48,
the skip buckets consistent); the live-tree grip re-counted AFTER
the heals — 234 -e + 67 -r pattern matches across libs/+std/
(86 files), unchanged (the heals move guards, not patterns) — and
the audit clean tree-wide (rc 0, 0 findings). The ring law held:
zero libs/std/boot edits, the flight untouched (its lower phase
walked check/wr5 → check/decls during the session's window).

**Cut 2 — the D2 instrument's own battery + hardening.** The
coverage audit's second gap: `fmt_compare.sh` (A2's acceptance
instrument — "fmt_compare flips 1 → 0 and STRICT becomes
landable") carried no battery and two hygiene defects of the D1
hardening's own classes: its fixed `/tmp/fmt-cmp` workdir raced
concurrent instances, and it had no file-set override, so every
run paid the full 178-file census (~4-5 min — the batteries'
60-second world cannot afford it). The tool gained
`FMT_COMPARE_FILES` (the fmt_behavior override's own shape:
explicit list, a missing path or an empty selection FAILS — the
D1 hardening law — and the gate leg clears the override when it
wires in at A2) and an mktemp workdir with the cleanup trap
covering both the workdir and the scratch driver. The scratch
driver keeps its fixed gitignored name (the 2e law: moving it
out of libs/compiler would break `use driver` resolution), so
the SERIAL law stands — the battery header and the tool's own
header both carry the never-beside-leg-2e rule, and the battery
runs the tool strictly serially. The battery
(`tools/fmt_compare_test.sh`, 8 rows): the census green over
agreeing files, the standing divergence named EXACTLY
(std/collections/lib.rho — the row flips in the commit that
lands A2, control-4's shape, and the flip is pre-registered in
the park queue), STRICT red on the divergence, STRICT green over
agreeing files, the missing-path and empty-selection refusals,
the scratch-driver cleanup, and the workdir file riding the
manifest beside a real tree file. Wired as leg tb's fourth row
(the battery ~30s under the resident flight; tier 0's budget is
minutes). Evidence: 8/8 green, `RHO_GATE_ONLY=tb` GREEN with the
extended battery, the override census answering
1/2-identical-with-the-three-impl-where-sites on its first
flight — the disagreement set byte for byte as registered, no
drift to explain at the A2 cut.

**Cut 3 — the wave's honest mechanical baseline.** With the
consent pair healed, the question the census row could not
answer (how many of the 1,351 `while`-index walks the
converter mechanically consents to) measured over tree copies
in the wave's own -e-then--r order: **132 consented
conversions** — -e 67 across 28 files, -r 65 across 23 — every
converted copy loop_audit-clean, zero audit failures. The rest
of the census is the non-canonical shapes the guards correctly
refuse (guard-exit walks, nested indexes, jump/step forms),
the hand tail the census already names. The number rides the
phase file's modernization paragraph as the sweep's baseline.

**The park queue, verified and paste-ready.** The session's
remaining window went to the successor's queue: every
pre-registered site re-read on today's tree and the drafts
extended with the verified pins — boot's `closed` field
(ast.h:258, parse.c:923), the A1 blast radius (zero for-head
closed ranges outside the two range fixtures — the canary
bytes, fmt_compare's map, and selffmt are untouched by the
fix), the A10 arm's label uniqueness (dzp carries bi/ii), the
A11 seat's emission forms resolved to the line (I32Const
4294967295 encodes -1 through code.rho:137's u32-truncating
SLEB; instr()'s bt_void default means every If push needs the
last-instr touch — model.rho:76, the writer's 0x40 under
bt_void at code.rho:98-104), and the release mechanics read
whole (release.sh's canary law per binary, the ring CI form
--skip-child over the parked child, the child's vintage
recorded honestly — the 0.3.0 land-after-tag precedent). The
ONLY red row the current tree carries in the release gate is
L14's smoke row (native157 on amd64) — the release truly waits
on the park and the cuts.

### Session 193 (2026-11-25, from 18:16): THE ARG-WINDOW COUNT LAW GREW — the ring's first isel flight died on it, the cap 12 → 64, the refusal now names the ACTUAL need

Arrived to a tree the resident ring had just killed: the s186
relaunch (31h+ in, past its measured park window) died at 18:14 in
the isel mac-arm64 phase of leg 2 — `isel_arm64: the arg window
holds 12 slots; fn …/macho.rho.macho_dylib_w` — the FIRST flight to
reach full-tree isel since the dylib machinery grew, so the refusal
was latent since D2b cut 9a's 12-arg writer (2026-11-18). G6's
release waits on exactly this leg; the heal is the session's whole
surface (one commit, libs/ + tests/ + docs).

**The diagnosis to the line.** All six refusal sites per ISA are
CALL-SITE windows (the prologue's param shuttle is the 1402/1421
pair), and `macho_dylib_w`'s own 8-param signature passes — big
aggregates ride hidden references (DwarfOut/StaticBands/Vec = 1
lane each), which is why a same-signature probe BUILDS. The trip is
`macho_seat_fix`'s 12-scalar-arg call inside it: `dl` (dw_lens' row)
multi-lane, 18 lanes spill past arm64's 8 seats. The old message
printed the cap (12), never the need — a diagnostic defect of its
own.

**The heal (three rows, one commit).** (1) The message law: every
site prints the ACTUAL need — `the arg window needs N slots (cap
64); fn F` — with N = the walk's count at the trip (the full spill
at the post-walk sites, si+gc/si+fc at the per-arg arms, si+1 at
the prologue shuttle); the stray trailing `)` retired. (2) The cap:
12 → 64 in `iselh_f32.rho` — both read paths already have the
reach (amd64 seats window params at `[rbp+disp32]` — the old
"disp8" comment was stale; arm64 far-seats past its imm12), so the
cap bounds pathological windows alone; the comment now carries the
true law and the flight's own story. (3) The honest gates: native39
grew 21 → 80 int params, native107 to 52 params seating 80 lanes
(30 singles + 14 Buf2 pairs + 7 enum rows + the Vec's hidden ref —
the comma count reads legal, only the LANE model refuses), native109
to 6 singles + ten 7-lane wide rows; the battery's six refusal rows
pin the ACTUAL counts (39: 72/74, 107: 72/74, 109: 70/70 — arm64's
whole-arg spillover makes the wide rows symmetric where the int
fan is not).

**The evidence set.** battery_native_v4 exit 0 whole (the six new
pins among them); the self determinism canary BYTE-IDENTICAL (the
cap and the strings move no emission); the three grown fixtures
build and RUN on the wasm lane (3240 / 505 / 41 — the sums check);
`tools/selffmt.sh -n` fixpoint clean on all eight touched files;
the macho-shaped probe builds and runs green on mac-arm64 under
the raised cap.

**The ring relaunched twice.** The first launch (18:33:58, PID
39974, log /tmp/ring-child4.log) was the session's own arithmetic
defect: `RHO_RING2_FUEL=68719476736` is 2^36, not 2^46 — 64× UNDER
the script's default — and leg 2 burned it in ~20 minutes ("wasm
trap: instruction budget exhausted" at 18:39). The relaunch (18:39:16,
PID 76261, log /tmp/ring-child5.log) carries the real 2^46 =
70368744177664 (the s186 relaunch law) and `RHO_RING2_CAP=57600` —
the release cut's own 16h form. The flight's leg 2 isel phase
passing macho.rho is the heal's full-tree proof; the artifact lands
on the park protocol the contingency names. The re-death sweep, run
before the first relaunch: the tree's worst signature is
macho_cmds' 28 params (mostly i64 scalars plus the DwLens row) ≈ 35
lanes ≈ 27 spilled — no call site in libs/ or std/ can plausibly
spill past 64, so the raised cap carries the whole tree with
headroom and this class cannot kill the flight again.

**The audit window (ring-safe reads, the flight's own law
obeyed).** With leg 2 owning libs/std/boot for the day, the
session's remaining surface is measurement and verification:
(1) the tier-0 bench pair answers at its record-time medians under
the resident flight — nbody 29.3–29.4ms (budget 45), json
58.9–59.2ms (budget 90), the Nov 24 conservative ceilings holding;
(2) the D2 instrument re-ran whole: 177/178 identical, 1 differ,
the disagreement set still exactly std/collections/lib.rho's three
impl-`where` sites (A2's waiting room, byte for byte as
registered) — no drift to explain at the release cut;
(3) leg pc flew GREEN after the heal's line-drift was re-pointed
(the anchor sat on the wrapper's nonliteral slot; the allowlist
rides the site, panic_cov's verdict ok whole) — session 192's
UNFLOWED-LEG catch now closes with a green flight of its own leg;
(4) the PERF rows' honesty re-verified against the code: I5's
"candidate" landed 2026-10-23 (fe676f3, computed-goto direct
threading over the 132-op switch) — the row now records the landed
state and re-aims at what comes after; P2's unconditional check
re-verified at lowidx.rho:219 (Cmp+BrIf, no elision path); P4/P5's
censuses re-counted (line-start method: while 3,411 / for 708 —
the ratio holds; x = x + 3,761 vs 3,767 — unmoved);
(5) the RC probe's fresh readings quantify P3's ground: hashwalk
9.20M retain / 9.20M release pairs, json 15.69M retain / 15.54M
release — ownership traffic outruns arithmetic by orders of
magnitude, the row's ranking evidence now carries numbers.

**THE SECOND FIND — L14, the amd64 window's disp8 ceiling.** The
execution pins earned their keep within the hour: docker-running
the amd64 ELF twins of native154/155/156 answered WRONG — 253 and
18253 where arm64 answered 300 and 18300, both exactly the last
two args' 47 missing, and the second rows outright stack junk.
The depth ladder (tests/ir/native157) pinned the boundary to the
line: f22 (16 spilled, deepest store seat 15 = disp 120) answers;
f24 (18 spilled, seats 16–17 = disp 128/136) answers 4196807-class
junk. The root: the outgoing window stores — `emit_win_gpr`/
`emit_win_f64`/`emit_win_f32` (iselh_f32.rho:160–190) — carry
mod=01 disp8 ONLY, and `disp as u8` truncates while mod=01
sign-extends, so seat 16's store lands 128 bytes BELOW the window;
the callee's reads are disp32 (`emit_ldarg_gpr`) and answer stale
stack. The spill family's own `emit_slot_modrm` carries the
two-form law (disp8 under −128, else mod=10 + disp32) — the window
family owes the same branch. Latent whole because `ARGWIN_CAP`
was 12 (max disp 88) and no smoke fixture ever exec'd past 14
spilled lanes — the cap-64 raise exposed it the same day its own
positive gate first flew. THE RING LAW HOLDS: the fix is a libs/
edit and the flight owns the tree, so L14 registers in the
production-plan ledger (to the line, red witness recorded) and the
heal is the successor's first cut, post-park — the smoke's native157
leg asserts the five correct pins (red on amd64 until then, green
on arm64 and wasm today). One audit correction rides with it: the
"boot-built" execs of 154/155/156 were the F5 delegation's
SELF-built artifacts all along — boot's `--target=native-*` hands
the build to the interpreted self compiler — so the mac-arm64
proofs above are the self isel's own, and the amd64 red is the
self isel's own.

**The post-park cut order, pre-registered** (the successor's queue,
every heal drafted against today's tree): (1) **L14** — the
two-form branch in `emit_win_gpr`/`emit_win_f64`/`emit_win_f32`
(mod=01 disp8 under the signed 127, mod=10 + SIB 0x24 + disp32
past it; the spill family's emit_slot_modrm is the shape), canary
byte-identity free (every disp ≤ 127 site keeps its exact bytes),
then native154/155/156/157 through docker amd64 answer their pins
and the smoke's native157 leg flips green; (2) **A10's arm** — the
divisor −1 branch in `emit_amd64_divrem` after the zero check
(RemS: xor dr,dr and skip the idiv; DivS: neg dr — exact for every
dividend, MIN's own defined wrap included — then jump past the
cqo/idiv), the three /tmp probes from today's matrix become the
fixtures (i64 q=MIN, i64 r=0, i32 q=MIN); (3) **A1** — the closed
flag prints `..=` in BOTH printers (boot fmt.c:1052 and
fmt/lib.rho:1122), the range fixtures' goldens + the marker rows
the row's (a)–(e) name; (4) **A2** — the impl arm's one-line
`f_wheres` call (fmt/lib.rho:1536, before the `{\n`), fmt_compare
flips 1 → 0 and STRICT becomes landable. Then the tier-0 COMPLETE
free-machine run (W.R20's owed acceptance, ~40 min, host +
workload recorded) and G6's release cut re-runs the full gate with
zero red legs.

**The A-batch's measurement half, done ring-safe.** With the heals
blocked on the park, the probes that the rows owe ran today through
the delegation and docker, and their rows now carry the numbers:
A10's owed AMD64 DivS/RemS measurement — i64 `MIN / -1` TRAPS
(SIGFPE rc 136), i64 `MIN % -1` TRAPS too (the shared idiv raises
on the quotient overflow though the defined answer is 0), and i32
`MIN / -1` WRAPS (the i32 lane already answers the defined wrap on
amd64); A9 re-measured — the closed-bound wrap answers len=0/exit 0
on the amd64 ELF road as well (the wrapped hi+1 rides a 32-bit len
lane there), not wasm32 alone; A3's deep-prefix braced use refuses
at parse on boot; A4 confirmed to the letter (`use std.io.*;`
parses and binds nothing — `write_file` stays an unknown function,
identical to no import); A5's alias form refuses at parse on boot;
A6's artifacts land mode 0644 on both targets (the exec bit is
A6's debt, the smoke's manual chmods are its everyday witness); and
A7 answered its exact registered message from a fresh directory
(`native lane: cannot write '/private/tmp/a7probe/build/
selfcli.txt'`, exit 2). The rows are honest; the heals land on the
park's libs/ window with red-before evidence already in hand.
A1's two-sided red rode with them: the interpreter honors the
closed head (the probe's `for i in 0..=4` answers n=10) while the
printer prints `0..4` — the silent rewrite, exactly the row's
shape — and all four registered line references (ast.h:258,
fmt.c:1051-1053, pexpr_model.rho:161, fmt/lib.rho:1120-1124) hold
verbatim on today's tree.
The audit's memory readings landed too: the interpreted self-compile
(the canary leg's own shape) peaks at **1.355 GiB RSS** — the gate's
"GiB-scale pools" note now carries today's number — and the
interpreted json bench peaks at 40.4 MiB. The modernization
census's fresh shapes: **1,351** `while x < y.len()` index walks
across libs/ + std/ (the converter's -e candidate pool, guards
notwithstanding) and exactly **1** `if let` site tree-wide — the
feature-usage picture the P4-era census named, re-counted.
A10's fold-pass reference re-verified in substance (the MIN-edge
deferrals sit at ir/passes_fold.rho:115-120 and 134-137 now; the
row's 107-134 still finds them).

### Session 192 (2026-11-25, from 02:39): W.R20 CUT 3 + THE EXIT-ORACLE CLASS — four commits, all tools/tests-side, the ring law obeyed whole

Arrived to a CLEAN tree (session 191's five commits stood) and the
ring flight healthy at PID 26139 (the s186 relaunch, 31h+ in, its
measured park late Nov 25 → Nov 26) — ZERO libs/std edits, no boot
rebuild, no writes to the ring's own seats; the session's surface is
tools/, tests/, docs/, and the gate registry only. The selfcli lock
answered FREE (the s189 held-lock state had stale-healed), which made
the whole road verifiable mid-flight.

**W.R20 cut 3 — 2d's request-channel fanout (f570eb3).** The 46
re-host rows rode one rho-self REQUEST per test — each paying the
~1.6s parse-and-link floor, all serialized on the shared channel's
lock. The batch form rides `runner.test_paths` IN-PROCESS over chunk
manifests (tools/selfcli_batch.sh): one interpreter per chunk, at
most four chunks, the capped monster rows (io_buffered 240, dyn
death 480) as single-file chunks so the wave's wall is the monster
itself, a chunk's cap = the sum of its members' per-row caps.
Measured under the resident ring flight: **6:32.69 → 3:40.28**,
every row green through the batch; the request channel keeps its one
honest row (the differential run pair still rides the wrapper, so
wrapper + lock + selfcli.txt stay under test). The channel-free
driver (libs/compiler/zz_gate_rehost.rho) is written and removed
around the leg, gitignored beside zz_gate_fmt.rho, invisible to a
running self-compile (the entry's use-graph, not the directory). The
machinery carries its own 12-row battery riding the leg (the fb
law). **Leg 4's ~1000-file fmt walk lanes four ways** (same lists,
same verdicts) — and the landing's own first flight caught the day's
sharpest class: the leg answered GREEN IN 0s because the awk splitter
wrote `lane.a1` while the walker read `lane.a.1`. The fix carries THE
FALSE-GREEN CATCH (the s162 exit-0-tail-mask law, leg 4's own
shape): the walk is counted and demanded back whole, proven by two
injected reds (a broken fmt path names the files; the naming drift
names every never-flew lane). Leg 4's boot-side batch verb stays
owed (post-park, with the rename).

**The coverage audit (c8a709b, 89c3ac2).** Two new edge fixtures,
both roads green, both on the differential floor (48 rows now):
std.json's edge seats (the whitespace class, the exponent forms and
their refusals, the mantissa-shape refusals — `+1.0`, `.5`, `1.`,
`--1`, the trailing-document law, the duplicate-key law — last wins
IN PLACE, the encoder's `\uXXXX` control escape round-trip; the
leading-zero leniency `01` → 1.0 pinned as current truth) and
std.utf8's edge seats (the well-formedness family byte by byte —
the empty string VALID, the lone continuation, the overlong pair,
the surrogate triple, the past-ceiling quad, the truncated tail —
step's continuation/past-end refusals, the per-byte replacement
walk, the scalar-width boundaries at 127/128, 2047/2048, 65535/
65536, 1114111, and the whole parse_i64/parse_u64 boundary family:
the MIN literal decodes, one-past refuses, plus signs and leading
zeros decode, junk refuses). The full suite flew 680/680 green
afterward; the b0 benches sit at their recorded budgets (nbody
29.3ms/45, json 58.7ms/90).

**The exit-oracle class becomes a checked fact (0ade79b).** The
audit asked the A1 question tree-wide: which fixtures assert ONLY
through the exit code? The runner's verdict law makes exit 0 the
default demand, so a cancelling-return fixture (`return a + b -
expected`) asserts silently — blind to balanced wrong answers, mute
on failure. The scan found eleven; one (range_closed) is A1's own
contracted repair and rides its exemption; **ten repaired**: seven
lang fixtures now PRINT their counts (alias 7/4/6, closure_short
2/23/7/5, forpat 380, if_tail_discard counted=2, iflet 5/4/7/3/2,
init_short 18, supertrait eq=true), and three that already printed
gained the pins their output never had (pin_confirm "7 9",
trait_lane "6", vec_default "len=0" — whose stale 2026-10-27 STATUS
block claimed boot still refused the row; boot's §25 want lane fires
today and the block now says so). The lint
(tools/exit_oracle_lint.py + 10-row battery) joined the gate as
tier-0 leg `eo`, judged-pin vocabulary = out/err/expect/exit/test/
concurrent, exempt self-healing on pin gain; the lint answers 649
judged + 1 exempt.

**THE UNFLOWED-LEG CATCH (the day's sharpest find).** Registering eo
exposed that leg pc — W.R21's own tier-0 leg, "wired" 2026-11-25 —
had NEVER FLOWN: `RHO_GATE_ONLY=pc` printed no leg row and the
cut-2 aggregate still answered "1/47 green", because the counter
counts from the REGISTRY and nothing compared it to actual
flights. The flight sequence names pc and eo now, and the gate's
end demands every unskipped leg appear in the executed ledger
(sequential bodies record; group legs record on the parent's green
wait — verified 4/47 through the sandbox group, park-safe). The
catch proven on an unwired copy: `GATE FAIL: leg(s) pc counted
green but never flew`. The false-green class answered three times
in one session — the leg-4 lane drift, the gate's own registry
count, and A1's cancelling oracles — all three now structurally
red.

**THE SPEC_COV RESIDUAL RETIRES (97f3c1e, 1a8e3fc).** The audit's
next question: s188's registered label residual — 18 dangling
citations + the uncovered set. The sweep healed the whole dangling
class: the nine cited §30.x/§31.x paragraphs gained their
subheadings (pure structure over the existing prose; the uncited
31.3 stayed a paragraph so the uncovered residual does not grow),
eleven file-confusion labels re-pointed by content (the loop-exit
pair to type-system §17 — the expected file's own "→ §12"
annotation proved a registration guess and now says what the
fixtures' prose means), and — the find — the ladder's 23 fixtures
citing `type-system §2.2` were stale by ONE landing: W.0.2.4a's
law lives folded into §1's freeze paragraphs, so the whole class
re-pointed to §1 and the dangling set retired EMPTY. The drift
battery re-specimen'd twice as the real tokens healed (spec §20 →
§2.2 → the synthetic minus-side row; the mechanism unchanged).
The mid-hold landing's honesty, recorded where s188 registered the
pass: every touched byte is a comment or a spec heading, the
runner's goldens pass byte-identical on all 34 touched fixtures,
680/680 after — no superdiff verdict can move; no red row rides
the release tree. The uncovered residual (32 rows) and the
docsdangling history (12 rows, era numbering in point-in-time
docs) stay registered with their channels.

The coverage audit then walked the manifest families (params,
robust, threads): all mature, their rows judged and their shapes
pinned — the audit's systemic finds were the exit-oracle class
(linted) and the unwalked trees (tools/ and examples/, now in the
fmt manifests; the walk-count catch's first live save was the
examples glob's own red).

**FOR THE PARK'S RELEASE VERIFICATION** (the superdiff runbook's
note, registered here so the count is expected, not a surprise):
the session's two new fixtures (tests/std/json_edges_test.rho,
tests/std/utf8_edges_test.rho) ride superdiff.sh's whole-surface
scan — every tests/**/_test.rho through both compilers — and both
are green on both roads already (boot `rho test` + `rho-self test`
under the widened fuel), so the stock expectation re-registers
650 → **652 pass / 5 registered-red / 19 harness skips** at the
verification. The ten repaired exit-oracle fixtures keep their
verdicts whole (the lint's own law: their goldens pass
byte-identical), and superdiff reads run output, never source
bytes — the label sweep's neutrality is the tool's own shape. A
second find registered for the post-0.4 windows: std.utf8's
parse_i64/parse_u64 have ZERO production callers (the only
callers are this session's edge fixture) — the real number
parsing routes through std/text's parse_signed_core/parse_unsigned_core
family, a second implementation of the same law with its own
accept set; the consolidation (utf8's pair re-homed on text's
core, or retired) is a named-window decision, not a drive-by —
the 0.4.0 breaking window is closed.

**THE SESSION'S VERDICT FLIGHT (03:23→03:37)**: the whole flyable
tier-0 set — 24 legs (everything but leg 1's ring-guarded rebuild
and the parked-child family) — answered GREEN in one flight, 883s
wall under the resident ring flight (a diagnostic shape, not the
row's acceptance baseline: leg 1 + leg 2b ride the post-park
complete run). Leg pc flew for the FIRST TIME in this flight —
zero seconds, green, the unflowed-leg fix's proof at scale — and
the catch itself answered clean across all 24 (every selected leg
recorded its flight). 680/680 in leg 2, the floor's 54 rows green
through the batched re-host, the benches at budget, the CLI/LSP/
plugin/guard legs untouched and green.

Time accounting: the session opened 02:39 with the ring mid-flight;
the first four commits landed by 03:08, the docs/tools tail by
03:21, the verification verdict 03:37 — sixteen commits, every
command alarm-capped, the heavy flights in background under their
own caps. The park window
(artifact-first check, then the release, then the libs/ rows — A2
first, A10/A11's fixture rows, the rename, the tier-0 measurement)
is the next session's opening move unless the ring parks inside
this one.

---

### Session 191 (2026-11-25, from 23:48): W.R21 — THE PANIC CATALOG BECOMES A CHECKED FACT (one commit: the tool, the battery, the leg, the catalogs, the anchors)

Arrived to a CLEAN tree (session 190 committed its nineteen whole)
and the ring flight healthy at PID 26139 — the session-186 law
obeyed whole: ZERO libs/std edits, no boot rebuild, no writes to
the ring's own seats; the day's surface is tools/, docs/, spec/,
and tests/ only.

The row landed in ONE commit, as its own law demands:
`tools/panic_cov.py` (the extraction exact — emit_panic's
definition skipped by the brace-after-paren shape, boot's internal
C `panic()` excluded as the toolchain defect class it is, the
prelude's two `expect(msg)` sites allowlisted with reasons, the
host stops verified by literal search over boot/src so a renamed
message cannot keep its row green silently); the 12-row
`tools/panic_cov_test.sh` (mini-tree mutations under cap.sh —
code-only, doc-only, stale allowlists both ways, drift,
unanchored, host-anchor loss, the exclusion law, determinism);
gate leg `pc` (tier 0, sub-second); and the catalogs aligned.

The first real-tree flight found MORE than the registered backlog,
exactly as the row promised:
- BOTH catalogs said COMPLETE while `the separator is empty` lived
  only in the docs page — spec §3 never gained the row when the
  docs page did; the drift check caught it in the first run.
- The eight code-only messages: five carried real pins already
  (span, channel-capacity, spawn-slot-table's law, the corpus
  cycle rows), three gained small fresh fixtures (`assertion
  failed`, `assert_eq failed`, `the pattern is empty` — all four
  new fixture files green 1/1 under the ordinary suite).
- The four unanchored rows gained their anchor rows (out of
  memory and the spawn pair as honest mechanism anchors, eq/hash
  cycle to their corpus pins).
- THE SHARP FIND — `remainder by zero`: boot's UNSIGNED remainder
  guard (emit_divmod_uns) names the panic with its own message
  while the signed seats, the comptime fold, and the self native
  road all say `division by zero`; the catalogs' single `/0, %0`
  row misdescribed the boot roads. The row split truthfully in
  both catalogs, `lang/rem_zero_test.rho` pins the boot side
  (1/1 green), and the unification rides A11's landing — its
  cell carries the parity sentence now.

The housekeeping row of the successor list ran first: the live
log CUT at the session-189 boundary (sessions 187–189 verbatim to
[2026-11-23--11-24-s187-189-wr20-gate-runtime.md](2026-11-23--11-24-s187-189-wr20-gate-runtime.md),
586 lines; live 387) — its own commit (9a048d5), the D3 guard
green after it.

Evidence: `RHO_GATE_ONLY=pc` GREEN (the report's twenty reachable
messages, twenty-one rows per catalog, twenty-one anchored, every
check none, verdict ok); the battery 12/12; leg 14 GREEN on the
cut tree; the registry's aggregate line intact (46 legs, tier
buckets sum). The W.R19 surface itself untouched — A2 and the
heals still owe their post-park libs/ window.

Cut 2 landed in the same session, minutes later: scan set (d) —
the self compiler's own trap minters, read-only over libs/ (the
ring law holds: no source edits, the tool only reads). The census
is exact — 16 boot + 8 self-minted + 4 host, twenty-two reachable
messages; six self minters are catalogued rows already (division,
both bounds, make count negative, both thread rows), and TWO are
reachable only through a compiler defect (`match: unreachable
fallthrough` — the exhaustiveness backstop; `proc: exit never
returns` — the dead tail after k.exit): their INTERNAL_TRAP_ALLOW
entries say that out loud and retire if either ever becomes a real
row. The shape table now splits definitions from calls per class
(the rho `->` signature versus the C body brace), the message slot
is one argument (a bare literal is the message; a computed slot
yields its literals — the ternary arms), and IR readers
(`Term.Trap(msg) =>`) never register. The battery is 15 rows; the
wasm backend joins set (d) at A11's heal.

Two verifier rows followed, then the sweep: the runtime division
seats' boot-road matrix completed (`div_zero_signed_test.rho` —
all four zero-divisor cells carry green anchors now, the
self-road matrix stays A11's), and the checker's comptime
panic-text surface was censused and found COMPLETE — `.sval`
mints exactly `index out of bounds` (the registered pending-C1
row) plus a diag template, so a scan set (e) would guard one
already-covered message and earns its absence honestly. The
session's own verification, chunked under the 60-second cap:
lang 201 + diag 304 + std 49 + corpus 46 + modsys 20 + the small
dirs 32 + threads 9 = 661 fixtures green; the instrument
batteries (fb 15, spec_cov 10, shadow-lint 4, cap 5, the selfcli
pair 2+3) green; tier-0 gate chunks (4,7,9,9c,2h,fb,b0 then 2e at
47s then 2i at 43s) green; the fmt_compare census re-run holds its
registered state (177/178, A2's three where-sites); tier-1 and
tier-2 plan shapes sum whole at 46 legs. The sandbox monster
legs (2j-2q, 2jc, 2kl) exceed the 60-second per-command cap under
the resident ring — their standing green is session 190's
exercise on this same vintage, and the post-park full tier-0
remains the row's acceptance.

### Session 190 (2026-11-24, from 18:15): W.R20 CUT 2 — THE SKIPPED-LEG AGGREGATE; THE A9 DOCS PASS COMMITTED (tools + docs only, the ring law holds)

The freeze window's fourth session opens with the ring STILL
flying (PID 26139, 19:03 Nov 23 relaunch, ~23h CPU at the cut,
still 99% — the 13:03 fuel projection has been passed and the
flight outlived it; no artifact yet, so the release stays armed
and every standing law with it: no libs/std, no src/ CLI
surfaces, nothing that moves the vintage or the evidence counts).
Tree arrives with ONE uncommitted docs pass from the night cut.

- **The A9 docs pass committed (c6b142c)** — the night's working
  tree (defect A9 registered in TODO.md W.R19; the panic
  catalogs in `docs/panics.md` and `spec/spec.md` §3 split
  honestly into current vs pending-C1 rows; the syntax/type
  pending-state stamps; targets.md's registry split) reviewed
  and verified before landing: the A9 claim was RE-PROBED at the
  seat in all three forms the owed regression names —
  `a[0..=4294967295usize]` comptime, and runtime `a[0..=m]` /
  `a[..=m]` with m = usize max all print `len=0` and exit 0
  through the interpreter (the wraparound empty slice), while
  the sane `a[1..=2]` answers len=2 — the docs' measurements
  hold byte-for-byte.

- **W.R20 cut 2 (tools-only, mid-flight)**: the owed aggregate
  skipped-leg count. The gate's final report AND the
  `RHO_GATE_LIST=1` plan now end with one line —
  `legs: R/T green, S skipped (tier 1: x, tier 2: y, not
  selected: z)` — counted straight from the registry, not at
  runtime, so the parallel group's subshells cannot lose a
  count; the buckets read `skip_reason`'s own semantics (under
  `RHO_GATE_ONLY` every unselected leg is "not selected",
  exactly as its per-leg line prints). Verified mechanically
  against the RUN/SKIP column on all four plan shapes — tier 0
  (23/45 green, 17+5), tier 1 (40/45, the five tier-2 legs),
  tier 2 (45/45), `RHO_GATE_ONLY="7,14"` (2/45, 43 not
  selected) — plus one real gate run (4s wall, exit 0, the line
  in place). TODO.md W.R20 and targets.md §8 move the owed
  sentence to the landed record in the same commit.

- **The docs pass verified claim-by-claim, one gap found and
  fixed**: every behavior claim in the night's A9/C1/§23 docs
  pass was re-probed at the seat — computed array indexes legal
  via the frame-view lowering (typed and inferred, literal OOB
  still the compile error naming the bound on a typed array, the
  inferred list literal correctly a SLICE so its OOB panics at
  runtime), the panic catalog's named anchors all exist
  (`lang/make_negative*`, `diag/make_count_type`,
  `diag/make_neg_unfit`, `strops/slicing*`, `lang/array_*`,
  `lang/panic_test`, `lang/prelude_methods_test`,
  `std/text_panic_test`). The ONE gap: syntax.md §3 and
  type-system.md §9 presented the POSTFIX `T?` spelling as
  parsing today — probed, it does not (`i32?` fails at the
  lexer; the implemented spellings are `Option[T]` and the
  prefix `?T` sugar, and `?T` appears nowhere in the spec), and
  the pass's new "repeated suffixes" sentence extended the
  unstamped text. Fixed the docs-pass way: the law text kept
  verbatim, the W.R19 B2 pending stamp + the current-tree
  sentence added at both behavior-describing seats (the §3
  bullet and the §9 spelling law; the grammar line stays pure
  EBNF, the note sits in §3's prose above it). The spec_cov
  instrument and the structural guard re-run green after the
  edit.

- **The coverage audit's edge-seam sweep — five seats probed,
  three landed, ONE REAL DEFECT (A10) found and registered.**
  The probes ran every candidate through the interpreter first
  and the staged mirror second (the two-road law): `a[..]` /
  `s[..]` (both bounds omitted) is legal and had ZERO coverage —
  landed in `slice_lanes_test` (slice form, sum+length oracle)
  and `slicing_test` (string form, bound twice for independence);
  the empty-range law (`5..=4` and `0..0` iterate zero times,
  `0..=0` once) had no fixture — landed as `range_empty_test`
  with printed-count oracles (never a cancelling sum). Two
  candidates DISSOLVED against existing pins (the 64-bit shift
  mask is `int_form_edge`'s shl64x64/x65 + sar64x64; the i8/i16
  `MIN / -1` wraps are its divmin8/divmin16), and comptime-known
  `/0` proved the same seat `082_panic_div` already pins
  (exit 101). The FIFTH candidate — the i32 `MIN / -1` wrap, the
  one width where amd64's `idiv` hardware-traps — is green
  through boot (interpreter + wasm emission both wrap) and green
  on the self NATIVE mac-arm64 road, but the self WASM road
  escapes into a raw `i32.div_s` engine trap (`wasm trap:
  integer overflow`) — the `/0` arm IS guarded on that seat and
  `%` cannot trap (`rem_s`), so the gap is exactly the overflow
  arm. **Registered as W.R19 A10** with the full measured
  matrix; per the 0edd8ef law the row and the heal ride the
  next libs/ window together (the edit was checked out of the
  tree — no red row rides the release tree). Suite re-run whole:
  **671/671** through boot, out.txt refreshed (the one new
  fixture line + the count, byte-verified).

- **A10's matrix completed the same hour — the i64 half makes
  it a BOTH-compilers defect.** The immediate follow-up probe
  (`INT64_MIN / -1` through every seat) found the self native
  mac-arm64 road wrapping AND THE BOOT WASM EMISSION TRAPPING
  (`wasm trap: integer overflow`, exit 134 under wasmtime) —
  so the i64 overflow guard is missing in both compilers' wasm
  lowering, while i32's is missing only in self's (boot's i32
  wasm emission already wraps). Both interpreters wrap on both
  widths; every `/0` arm produces the defined panic everywhere.
  A10's TODO row now carries the full four-seat-by-two-width
  matrix; the heal shape is unchanged (the overflow arm beside
  each existing `/0` guard), the window unchanged.

- **The fb leg caught A1 LIVE on the audit's own new fixture —
  the loud witness.** The empty-range fixture's closed-single
  contrast row (`0..=0` iterating once) diverged under leg fb
  (`rc 0 -> 0`, stdout k=1 vs k=0): the printer rewrites the
  closed range as half-open (A1 itself), so run(f) and
  run(fmt(f)) disagree. The census's original witness
  (range_closed_test) had a self-cancelling oracle that masked
  exactly this; the new fixture's printed-count oracle makes it
  LOUD — 308/308 preserved on the re-run after the contrast row
  moved out. Per the discipline the closed-single row rides the
  A1 landing (the fixture's header names it — A1's repair
  restores it), and the two zero-iteration seats stay: closed
  empty (`5..=4`) and half-open empty (`0..0`) both run zero
  iterations BEFORE and AFTER A1 (the printed half-open `5..4`
  is empty too), verified on boot, the mirror, leg 4's
  fixpoint, and fb's 308/308. The cast/OOM trap-class seams
  closed clean in the same sweep: float→int saturation (i32 and
  i64 targets, NaN→0, both wasm roads) and the allocator
  growth failure (the defined `out of memory` panic, both
  roads) are properly guarded — the law rows held.

- **The hold's integrity re-verified over the moved tree** (the
  session-187 practice): tier-1 spot run — tokparity 328/328,
  astparity **333/333** (the +1 is range_empty joining the
  corpus), fuzzleg 506/506, typarity 230/230, all exit 0 under
  the resident ring flight; the tier-0 fmt legs 308/308
  preserved (fb) and leg 4's fixpoint green over the edited
  fixtures. The `?T` prefix claim behind the B2 stamp was also
  verified on BOTH compilers (params, returns, let annotations
  through the staged mirror — "some 7" byte-identical), so the
  stamp's current-tree sentence is exact. The suite's own
  re-run stayed 671/671 with tests/out.txt byte-identical.

- **THE FLIGHT'S PROJECTION CORRECTED BY MEASUREMENT — the park
  is NOT today.** The standing projection (park 10:40–12:40,
  fuel ceiling 13:03 Nov 24) is dead: the orphan outlived both
  by hours. The fuel seat read LIVE through lldb (attach, frame
  0 = `step`, **x19 is the Exe base** — its own `ldp x8, x9,
  [x19, #0x60]` names the VStack at +0x60 = 96; fuel rides
  +0x7a0080 = 120 + 3904×2048 + 8, the Frame array's end plus
  nframes' pad; nframes read 13, deep in the compile — the
  recipe for whoever needs the next reading): fuel remaining
  39.067e12 of 2^46 = 70.369e12 — **44.5% consumed in 23.6h**,
  two samples ~5.6e9 apart riding the known burn
  (~360M/s, the dead flight's own rate — the interpreter's
  phase-stable law). Arithmetic: the ceiling is ~30h away, the
  park lands **late Nov 25 → early Nov 26**, NOT inside this
  session. The contingency's branch-2 (mv the artifact +
  `native_ring.sh --skip-child`) stands ready; release.sh is
  reviewed ready (VER-arg generic, the parked-child leg + the
  wasm determinism rebuild + SHA256SUMS all in place). Until
  then: the no-touch laws hold, and the ring watch is
  rate-verified rather than assumed.

- **A10's boot half: ROOT CAUSE to the line — a C typedef
  shadowing defect, not a missing guard.** The follow-the-seat
  pass (read-only, no rebuild) started from boot's guarded
  `emit_divmod` — which SHOULD wrap both widths — and ended at
  a silent parse flip: the function names its parameter
  `bool i64`, shadowing `rho.h:23`'s `typedef int64_t i64`, so
  both `-1` guard consts (`boot/src/emit.c:450,455`) compile as
  `(i64_var - 1)` — SUBTRACTION, not a cast. For the i64 lane
  that is `1 - 1 = 0`: the emitted guard re-checks `rhs == 0`
  (already panicked above) and its wrap arm multiplies by 0 —
  for `rhs == -1` neither if fires and the raw `i64.div_s`
  escapes. The i32 lane survives by pure coincidence: there
  `i64_var - 1` is `0 - 1 = all-ones`, the writer's
  `(i64)(i32)(u32)` truncation lands `-1`, the guard works —
  which is why every i32 probe wrapped while every i64 probe
  trapped. Proven, not guessed: the emitted module's guard
  bytes show `i64.const 0` where `-1` belongs; the fresh
  `-O2` compile of the unchanged source is byte-identical to
  the running `emit.o`; a standalone repro of the expression
  (typedef restored) prints the correct `-1`; and the
  disassembly's `csel x28, xzr, x8, eq` names the flipped arm.
  `-Wall -Wextra -Werror` are clean — shadow detection needs
  `-Wshadow`, which the tree does not carry. The two other
  shadowing locals (`bin_wop`, `emit_divmod_uns`) never use
  `(i64)` casts and are unaffected; the tree-wide sweep for
  shadowed typedef casts found nothing else. A10's TODO row
  now carries the mechanism, the exact lines, and the heal
  shape (rename the three shadowing locals, or cast
  `int64_t` explicitly; the self-side overflow arm beside its
  runtime `/0` check — the fold pass already refuses to fold
  `MIN / -1` at `passes_fold.rho:117-120`, deferring to
  exactly that arm). The heal + the divmin fixture rows stay
  queued for the libs/ window.

- **The A10 class becomes an instrument**: `tools/c_shadow_lint.py`
  (+ its 4-control test) walks every boot function body,
  collects the file-visible typedef names, and flags
  (a) locals/params whose NAME shadows a typedef and (b) every
  `(name)` use inside such a scope — the site where the cast
  silently became an expression. Its first draft learned the
  two classic lint lessons live: a COMMENT crossing the
  typedef regex's `[^;{}]` window (`check_reprc.c:86`'s
  "typedef rides it) … return false;") manufactured 126 phantom
  `false` shadows — comments and strings are now masked before
  analysis (newlines preserved, line numbers exact); and the
  default roots were wrong (typedefs live in `boot/include`,
  not under `boot/src`) — one typedef collected, clean lies.
  Fixed and pinned by four controls: clean.c rc 0, the
  synthetic A10 shape rc 1 with the cast line named, the
  comment trap silent, and the LIVE tree flagged at exactly
  `emit.c:450/455` — A10 is the class's only live instance.
  The gate leg (`shdw`) rides the heal commit: the lint is
  red on the tree until the locals rename, and no red leg
  rides the release tree.

- **A11 registered — the self wasm road has NO runtime division
  guard at all.** The seat-reading for the self-side A10 heal
  kept failing to find the `/0` check beside the raw
  `irgen_base.rho` DivS seat, and the probe explained why: the
  self's `division by zero` panic is COMPTIME ONLY — the fold
  pass rewrites constant zero divisors into
  `Term.Trap("division by zero")` (`passes_fold.rho:407-417`),
  so corpus 082 (constant operands) folds and passes everywhere
  while a RUNTIME divisor (heap-loaded, unfoldable) reaches the
  raw `i32.div_s`. Measured through the staged mirror with
  exactly that shape: boot interpreter panics (defined),
  boot wasm panics (emit_divmod's /0 arm),
  **self NATIVE mac-arm64 panics — the native backend's own
  guard, N1.d1 backtrace and all** — and self wasm escapes into
  `wasm trap: integer divide by zero`. Registered as A11 with
  the full matrix: the heal is one guarded lowering across the
  wasm backend's four div/rem seats (the native backend is the
  template), A10's `MIN / -1` arm lands in the same function;
  the fixture rows grow a runtime-divisor twin of 082 that does
  NOT fold. Same libs/ window, same no-red-row law.

- **range_empty_test joins the differential floor** (the 62nd
  row): the empty-range seats are exactly the floor's class —
  two compilers, one lowering (the A5 for-head guard), the
  printed-count oracle making any divergence loud. Verified
  through the floor's own runner first (`diffself.sh` over a
  one-row manifest: green, 1/1 agree, boot rc == self rc == 0,
  stdout identical — the first invocation's garbage output was
  the harness's own fault, the fixture path passed where the
  floor manifest belongs; the tool's contract is manifest-only,
  now recorded here). The divmin32/64 and runtime-/0 rows will
  join at the heal window — before the heal they are DESIGNED
  divergences, and the floor may not carry a red row. Also
  probed clean in the same sweep, both compilers
  byte-identical: INT32_MIN/INT64_MIN printing (the classic
  negate-then-digit overflow), -0.0 / 1e300 / inf / nan
  formatting, unicode + empty strings, and the runtime
  out-of-bounds panic (a heap-loaded index) — the bounds
  guards exist on BOTH wasm roads, unlike the division seats.

- **The full tier-1 gate exercise: GREEN whole** — 39/45 legs,
  1570s wall (26 min), exit 0, under the resident ring flight;
  the six skips are the five tier-2 legs (2mx/15/15b/16/ns —
  docker twins and the parked-child family the flight has not
  parked yet) plus leg 1 (the ring guard correctly refusing the
  rebuild over the orphan). This is targets.md §8's own
  "cumulative higher-tier runs exercise the skips" practice,
  now proven for tier 1 on this tree; the aggregate line rode
  the report (`legs: 39/45 green, 6 skipped (… not selected:
  6)` — cut 2's line in its first real service). Every leg that
  touches what this session moved ran green: 2d re-hosted the
  floor (391s, pre-addition), the batteries (2b, 723s), the
  sandbox group, the parities, the fuzz leg, fb 308/308, and
  the budget benches.

- **The tier-2 exercise minus the parked-child family: GREEN** —
  `ns` (the ELF demo smoke) exit 0 whole through its writer,
  seat, and D2-LNX families (docker-backed, both ELF roads,
  under the ring's load), and `2mx` (the dylib + dlnx smokes)
  exit 0 in 245s — the mac dylib road's dlopen row AND the
  Rust-binding twin's `#[link] extern "C"` include! row among
  them. With tier 1's 39/45 earlier, every registered leg this
  tree can run without a parked child has now flown green
  TODAY; what remains for the release cut's own full-gate run
  is exactly the parked-child family (15/15b/16) — the ring
  parks it. The W.R19 order line now carries A10/A11 with
  their window's riders (d971907); the fuel ledger's second
  reading holds the projection (55.2% remaining at 24.2h,
  average 364M/s, park ≈ Nov 26 ~00:45 CST).

- **The D2 instrument's registered state holds exactly**: the
  fmt_compare re-run over the moved tree answers 177/178
  identical, 1 differ — the disagreement set is still A2's
  three impl-`where` sites in `std/collections/lib.rho`
  (the strict form's waiting room, byte for byte as
  registered). No drift, nothing new to explain at the
  release cut. The artifact watch is armed (polls for the
  parked child or the interpreter's exit every five minutes —
  an early exit fires the contingency's matching branch
  instead of a silent surprise).

- **The panic catalog's audit closes whole.** The last
  unprobed row — stack overflow — is specified with its own
  convention (`docs/panics.md`: external wasm engines surface
  the event as the native call-stack-exhausted trap; the
  differential harness compares the event CLASS for this one
  panic, not the exit code), and both wasm roads were probed
  to exactly that class — `wasm trap: call stack exhausted`,
  never a raw `unreachable` (the safe subset's own law) —
  while the interpreter's depth cap answers the defined panic.
  With that, every row of the panic catalog has been verified
  against all four roads this session or its gap registered:
  index/slice out of bounds (panics, both wasm roads, runtime
  divisor loaded from the heap), division by zero (A10/A11 —
  the two registered gaps, seats and heals named), out of
  memory (the defined panic, both roads), make count negative
  (the anchors exist, C1 pending), unwrap/separator rows
  (anchored), stack overflow (the convention, verified). The
  catalog is honest end to end.

The session's tally at the close of this entry: 18 commits —
the A9 docs pass (verified before landing), W.R20 cut 2, the
B2 spec-honesty stamps, three audit seats + the A1 loud
witness, A10 found/root-caused/registered with its class
instrument, A11 registered, the floor's 62nd row, the tier-1
(39/45) and tier-2 (ns + 2mx) exercises green, the
projection corrected by measurement, and the evidence set
re-verified green throughout. The mid-flight queue is empty:
every remaining registered item waits on the park (measured
Nov 26 ~00:45 CST) or its libs/ window, the artifact watch is
armed, and the live log sits at ~930 lines — the ~1,000 cut
(session-189 boundary) is the successor's first housekeeping.
