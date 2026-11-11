# Status log — 2026-11-10 … the 0.4.0 register's landings (live)

**LIVE** — session 140 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Sessions 135–139m
moved verbatim to
[2026-11-08--11-09-s135-139-parking-modernization.md](2026-11-08--11-09-s135-139-parking-modernization.md)
at the 2026-11-10 cut (the ~1,000-line protocol boundary, D1's
law); sessions 131f–131i to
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

### Session 140 (2026-11-10): ASSOCIATED TYPES LANDED WHOLE — the 0.4.0 register's item 2 closes in seven commits; #[repr(C)] settled docs-first; the gate's two standing reds and the fmt drift healed

The register's item 2 flew whole in one window — 2a through 2e,
seven commits (236ce7e, 8d80e0f, 783f90b, c00deaf, 9cc7d04,
21881e3, 7c7f370), every slice green on both compilers at every
seat. 2a seated the syntax: `type` joins the keyword table,
ND_TYPE_SEAT/TypeSeat rides the member lists (`type Item,` in a
trait, `type Item = i32;` in an impl — the '=' and the pinned
type mandatory at the parse), and every walker that reads a
member as a fn skips the seat (the inertness promise, so a
pathological `type drop = …;` pin can never pose as the death
method). 2b pinned the laws: six identical refusals on both
roads (unknown-seat, doubly-pinned, unpinned, unresolved-name,
seat/method collision, seat declared twice), the pin's right
side walking as a full annotation under the impl's own generics
with Self legal, and the check-cache interface fingerprint
growing seat rows (pub traits) and pin rows (name + pinned
type) — the refusals hold on a warm cache. 2c-1 made the
projection symbolic: `T.Item` parses in type position (two
plain identifiers joined by one dot), validates against the
BASE's bounds (two named refusals), renders by its spelling,
ty_eq/same compare a projection only to itself, and the three
Ty codecs refuse a Proj loudly (§30.4's 'never serializes' law);
the slice also healed a latent ordering defect — the self fn
walk now seats the fn's OWN gparams in cur_gps BEFORE the
signature validates. 2c-2 is the mint: boot's ck_subst_ty gained
the TY_PROJ arm (a tvar binding REBUILDS the projection under
the fresh base; only a concrete base resolves through the trait
decl stamped on the node, a generic impl's pin binding its own
targs positionally); self gained proj_resolve threaded through
build_ginst_clone, clone_mono_node, the default-member clone,
and both call lanes' want/ret seams, the Proj base moved onto a
one-element Ty payload, and ty_gparamize/ty_gparamize_fresh
rewrite the base with the rest. Both pin shapes fly on both
roads; the dump carries no projection syntax (the boot byte law
holds). 2d was the breaking row: the prelude's Iterator carries
the seat (all three embedded copies re-shaped), a BARE seat
identifier inside the trait's members is Self.Item (the rewrite
lands on the node), the shape compare resolves the
Self-projection at the impl's target (boot's tsubs grows a Self
entry for SEATED traits only — the seatless operator family
keeps its raw-Self flow; the unconditional first cut broke every
'impl is missing eq' at the selftest, caught and narrowed),
for-in over a BOUNDED GENERIC fires the protocol desugar by the
bound, and the old arity refuses with the NAMED diagnostic
('the element of Iterator is the associated seat Item (0.4.0)'),
identically on both roads — std carries no Iterator impls of
its own, the migration is prelude + fixtures whole. 2e's battery
row pins the surface end to end (the AST dump's byte format,
the fmt round-trip fixpoint, the mint through check_src with
both pin shapes). The coverage-review heal (7c7f370) closed
§30.3's aggregate lanes the landed tests had left unresolved —
the struct-literal field want, the field read, the enum
variant-ctor payload, the pattern binder, and the layout's
concrete-decl clones each resolve through proj_resolve with the
AGGREGATE'S own gparams; projection-through-projection
INFERENCE stays unseeded in 0.4.0 (§30.3's symbolic law
satisfies no operators).

Then the register's item 3 settled docs-first (8279859):
type-system.md §31 carries the #[repr(C)] law whole — the
attribute seat exactly 'repr(C)' on struct declarations alone
(anything else a parse refusal naming the surface), the field
law the scalar whitelist (integer/float widths, bool, usize,
payload-free C-shaped enums, [N]T rows of those) with managed
fields refusing BY NAME, the layout declaration order at natural
C alignment with NO rho_obj header in the copy, the crossing by
value both directions with sret by the platform rule, and the
ownership law (plain bytes — no retain/release/death check, so
no Drop impl on a repr(C) struct; Eq/Hash/Show ride the ordinary
impls). D30 revised, D34 amended (0.3.0 shipped; the row rides
0.4.0), and the roadmap row carries the slices: (3a) attribute
grammar + field law + layout pin, (3b) the FFI lanes + sret +
the header typedef, (3c) the battery/native differential rows.

THE GATE'S OWN THREE FINDS after the arc. (1) The args seat's
standing red (leg 2k, envshim exec drift — pre-existing since
the args twin's landing, proven by the pre-arc worktree): the
first cut (2f6eaa6) read it as the prog-name law (args() answers
USER arguments alone) — then the reversal (e452e15): the args
seat's OWN acceptance leg (native114, landed WITH the seat) pins
the platform convention WHOLE ('./prog a b c' answers n=4
last=c; WASI's args carry the program name first; C's argv,
python's sys.argv, node's process.argv all agree). Leg 2k
(native105, the OLDER shim-era leg) was the stale side — its
expectation predated the args twin. The heal: raw_list restored
to the platform read (argv WHOLE, prog name first), leg 2k's
expectation corrected to 'args 1 environ 0' with the law
restated (environ's empty half is the parity; argv keeps the
platform shape), both legs verified live on the mac artifact.
(2) The ginst emission's growth law restored (0598a6e): the
modernization wave's seventh cut (e96b0ef) converted the
generic-instance emission walk from its INDEX-BASED while into
a snapshot for-in — dropping every clone minted mid-walk; the
self road's weakvec_test had been red since 2026-11-08 (bisected
to e96b0ef; the wave's other heals never reached the re-host
leg, which had not flown since session 134). The fix is the
loop's own restoration, both twins, the law's text carried in
the comment; a tree-wide audit for the class reads zero.
(3) The fmt tier-B drift (29a5374): ckcache_replay.rho carried
ab5b1dd-era parenthesization the canonical fmt rewrites (the
synthetic-pairing law's witnesses ran the changed-file fmt, not
the tier-B byte-compare), a stray '};', and a two-line if —
all three at the boot-fmt fixpoint. The fourth gate flight
walked twenty legs green before the fmt leg read the drift;
suite 528/528 re-proven after the reformat. INC_VTAG re-keyed
on every landing (the final key 2197247349159962299).

[Session 140's entry was written in the next docs window (the
2026-11-10 cut) — the arc closed at 03:07 with the log cut
pending; the debt is repaid here, entries resume same-commit
with session 141.]

### Session 141 (2026-11-10): repr(C) slice 3a — the attribute grammar, the field law, and the layout pin

The register's item 3 opens its implementation exactly as §31
settled it, docs-first. THE ATTRIBUTE SEAT: `#[` lexes as ONE
two-byte token on both roads (T_ATTR / TokKind.Attr — '#' alone
keeps the stray-character refusal; the token's two-byte span pins
the lextest row), and the parse seats exactly `repr` `(` `C` `)`
`]` at the declaration head. Every miss refuses by the surface
law — "the attribute seat carries 'repr(C)' alone in 0.4.0" (one
attribute per declaration, the argument exactly C) — and every
non-struct head refuses by the attach law, ONE seat before the
switch ("the attribute attaches to struct declarations alone in
0.4.0", fn/enum/trait/impl/derive/'pub #[…]' alike). Node carries
repr_c, and THE EXTENT LAW rode the seat: the struct's span OPENS
AT THE `#[` — the cache digests fold the declaration from its
head token, and an attribute outside the extent would have been
invisible to every source digest (the stale-hit class the extent
law was minted against). THE FIELD LAW fires at the struct's
annotation close with the spec's own message whole: the field, its
rendered type, the law sentence, and the managed class named in
the tail (string is the spec's quoted example — "…is managed,
pass a reference or (ptr, len)"; slices, struct references with
the headered-objects why, payload-carrying enums, tuples with the
by-value-aggregate why, fn, v128, gparams, a raw ptr with the
FFI-row pointer note, and rows of managed elements). Twelve diag
rows pin each refusal, both roads identical. THE OWNERSHIP LAW:
an impl Drop for a repr(C) struct refuses at the declaration ("a
value copy would skip the death check by construction — a
repr(C) struct carries no Drop impl"). THE LAYOUT PIN: one
CLayout/CLay row per checked repr(C) struct on the checker's own
table — declaration order at natural C alignment (1/2/4/8 for
the width classes, 4/4 for the C-shaped payload-free enum, the
row's element alignment), NO rho_obj header, tail-padded to the
max alignment; a struct with any refusing field rows nothing, and
a GENERIC decl rows nothing (the boundary shape is
per-instantiation, and 3b's crossing refuses generic instances —
the whitelist already refuses gparam fields). battery_front's
white-box row pins the table on the self road through check_src
(P [0,8,16,18] size 24 align 8; Q [0,4] 8/4 — the same
declaration the checktest row pins on boot: the two roads compute
the identical C shape from the same source), plus the AST dump's
byte format over the attribute row ("struct P [] repr(C)") and
the fmt round-trip fixpoint over the canonical attribute text
(the attribute renders on its own line). THE CACHE LAWS: the
check-cache interface digest grows the reprc seat for pub structs
(the 2b precedent — a dependent's stale record never swallows the
refusals), and check_src/check_src_set's hand-driven decl walk
seats the law too (check_src never enters check_module's
annotation pass — the finding the battery row's first flight
made: the table was empty until the harness walk carried it).

The session's own finds on the way: (1) the hand-written row's
probe caught the check_src gap above; (2) the fixture's computed
index on a fixed row re-learned the comptime-index law
(as_slice() for computed lanes); (3) the fmt canonical rewriter
caught two drifts in check/lib.rho (blank lines + an as-cast
paren) — healed at the fixpoint before landing; (4) the vtag
tool's tracked-file fold caught a STALE zz_astparity.rho my own
docs commit (c298263) had swept in from a generated artifact —
the deletion rides this commit (the tool's law: "deleted after
the run"; git add -A does not read docstrings). Witnesses:
selftest 2309/0, suite 541/541 (the lang fixture green on both
roads — the in-rho reference form unchanged, construction and Eq
riding the ordinary laws), battery_front 56/56, battery_stmt
50/50, battery_ckcache 17/17, the seed canary BYTE-IDENTICAL (the
attribute moves zero existing bytes), dump-parity byte-identical
over the repr(C) fixture, fmt fixpoint on every touched file,
INC_VTAG re-keyed (7447662235156659091, 187 files).

### Session 141 (2026-11-10, cont.): repr(C) slice 3b — the FFI lanes: the signature whitelist, the crossing seats, and the emitted header

The register's item 3 continues with the crossing's CHECKER
whole. THE SIGNATURE WHITELIST (§31.4): a #[repr(C)] struct in a
two-segment extern's seats is the BY-VALUE class — the consult
resolves the named type at the extern's own walk (both roads),
accepts the concrete class, and refuses the generic crossing by
name ("the FFI whitelist: the repr(C) crossing is concrete
(0.4.0) — 'G' is generic; the by-value class crosses instantiated
scalars, pin a concrete struct"). THE CALL SEAT: the signature is
law but the machinery is the next row — a CALL through such an
extern refuses loudly on both roads ("the by-value repr(C)
crossing needs the FFI machinery (W.ffi-native, 0.4.0): 'f1'
crosses 'P' by value — the signature is law, the call seat is
the dlopen row"), so a reference is never passed where C expects
bytes (the latent-miscompile class closed at the door: the wasm
road's W.R10 lane would have lowered the reference today). THE
CROSSING SEATS on the CLay/CLayout rows: the per-field C
declarator rows (name, off, the C-type text — _Bool, the stdint
widths, size_t, float/double, the payload-free enum's own name —
and the fixed row's count), the C-enum typedefs ("typedef enum
{ A, B } E;", first-use order, deduped by name), and the SRET
classification (the platform rule pinned: an aggregate over the
register count — 16 bytes, two eightbytes — passes by hidden
pointer both directions; P at 24 bytes is sret, Q at 8 is not).
THE EMITTED HEADER: `rho build --emit-header` appends the
boundary typedef block beside rho_obj, rendered from the
checker's own table — deterministic check order, every field's
offset in a comment, the size/align/sret mark on the struct row,
the enum typedefs before their first use. The include guard
closes AFTER the block (the first cut's flight caught the block
outside #endif — a second include would have redefined every
typedef); the header/tail split keeps the no-repr(C) program's
header byte-identical to the pre-3b string whole.

The slice's own finds: the self road's CFld needed its own
`use syms.CFld` row (the package's name-seat law); the fmt
canonical rewriter caught drifts in three files at the fixpoint;
the enum-typedef dedupe rides the decl text's own tail (the
suffix compare, both roads the same shape). Witnesses: selftest
2321/0 (the checktest row grown — cty rows, the enum decl, both
sret classes, and the header text pinned end to end through
rho_abi_header_reprc), suite 543/543 (the lang fixture grown two
extern seats, real preview1 names never called — the
extern_whitelist precedent; plus the two new diag rows),
battery_front 56/56 (the white-box row grown: uint8_t /
int64_t / int8_t with row_n 3, the enum decl string, P sret and
Q not), battery_ckcache 17/17, the seed canary BYTE-IDENTICAL,
dump-parity byte-identical over the fixture, fmt fixpoint,
INC_VTAG re-keyed (10370742243997319022). 3c (the
battery/native differential rows) rides the next window — the
dlopen machinery it exercises is W.ffi-native's own row.


### Session 142 (2026-11-10): THE 0.4.0 REGISTER REGISTERED — phase W.0.4 opens: the decision group, seven waves, and the no-partial-landing law

Docs-only (no compiler change; both canaries untouched). The
0.4.0 window gains its execution line around W.register's landed
and in-flight items (§30 whole, §31 slicing): **W.0.4.0a–f** —
the landing rule amended (both compilers whole; boot stays the
user's `rho`; the native-only surface is target surface, never
language surface); the **Map[K, V] reorder** (spec §30's own
examples write key-first while std declares value-first — the
law and the library have contradicted each other since §30
landed; one migration commit, no compat layer, no deprecation
window); the **main protocol** (the u8/Result holes named and
lawed: `()`, `i32`, or `Result[(), E: Error]` — an Err prints
and exits 1, every other return type refuses at check); the
**symbol-space register + the never-list** as `spec/syntax.md`
§9 (every token sequence owned, registered, reserved-0.5, or
never — the syntax closes once, in this window); the **mission
line + the docs-consistency leg** (README's stale 0.2.2 status
is the class the new leg refuses). Waves A–G register the
front-end window (where/bounds/supertraits, the if-let trio,
for-head patterns, init shorthand, `..=`, type alias, short
closures, Debug), the error model (From/Error, the Option/Result
methods, main), the breaking cleanup (the Map migration, the
Iterator old-form zeroing), the register's tail (dyn + the
named-argument seat; the native C lane), the native close (the
native91 remainder, threads + Mutex/RwLock/Channel, the pin
recast — its "later 0.3.x cuts" header already drifted), the
user surface (std.text with the span law, buffered io, the
collections completion, for-over-containers, the CLI contract,
the LSP seats), and the evidence line (the bench table, the
determinism claim published, the panic catalog published, the
two-compiler method note, onboarding, the release cut). The
mission line: production-usable — a first-line wasm language,
native binaries for real tools; the two acceptance tables at
the phase file's bottom are the release gate's last legs. The
**no-partial-landing law**: a row lands whole or moves whole to
0.5. Witness: the map resolves, D3's caps hold (the new file
393 lines, TODO at 345), the live log stays under its cut.

### Session 141 (2026-11-10, cont.): repr(C) slice 3c — the inertness pair at the artifact level; ITEM (3) LANDS WHOLE

The register's item 3 closes with the differential row: THE
INERTNESS PAIR — the same program with and without #[repr(C)] on
its structs (the whitelist satisfied both sides; construction,
field reads, and Eq exercised), built to BYTE-IDENTICAL artifacts
on every lane (wasm + all three native roads) — §31.3's own law
proven where it bites, at the artifact bytes. THE ROW'S OWN
FIND, the harness-shape lesson: the first cut compared two
differently-named fixture files and the native lanes moved FOUR
bytes — the embedded source-path symbol strings ("native100.rho"
vs "native101.rho" in the symtab) differ by construction, and
the wasm lane (which embeds no source paths) had masked the
mistake by passing. The pair harness writes the two variants to
ONE path (io.write_file twice) so every embedded name is the
same build over the same path — the true ±attribute compare.
The unused fixture pair died at the row's final shape (no dead
fixtures); the row generates its own sources inline.
W.ffi-native owns the crossing's own differential (the dlopen
seats, sret both directions live); 3c pins the floor it lands
on. Witnesses: the row green under the raised fuel (all four
lanes byte-identical), the fnv-hash and last-page neighbors
green, selftest 2321/0, suite 543/543, the canary
byte-identical, fmt fixpoint, INC_VTAG re-keyed
(10129704096597790617). ITEM (3) #[repr(C)] LANDED WHOLE —
slices 3a/3b/3c, three commits, both compilers at every seat.

### Session 141 (2026-11-10, cont.): std.regex — the register's item 5 opens with the Thompson-NFA engine whole

One window, one package, both roads green. THE DESIGN (the
module header is the law): byte semantics (a UTF-8 corpus matches
by its bytes), '.' excluding '\n', the ASCII shorthands, '^'/'$'
at the ends alone, quantifiers as counts, and find() answering
LEFTMOST-LONGEST — the POSIX-lite law with no capture priority
(groups are the grouping form alone in this cut). THE COMPILER:
a named-refusal recursive descent (twelve refusals in the catalog,
each pinned by its own fixture row), classes as 32-byte bitmaps
(merges inside [...] legal, negation by complement), bounded
repeats as textual re-expansion under the 1000 bound, and the
65536-instruction program cap. THE MATCHER: a generation-stamped
thread-list simulation — linear in the input per start position,
no backtracking, the classic catastrophic class structurally
absent. THE FLIGHT'S OWN FINDS (the matrix probe earned its
keep): the quantifier scaffolding must OWN the atom's seat — a
stray leading copy turned '*' into '+' and '?' into a mandatory
atom; the alternation's head split must be the fragment's ENTRY
— with arm1's code preceding a late split, arm2 was unreachable
whenever arm1's first byte failed; and the anchors resolve in
the epsilon closure with the position context, never in the step
(a step-side anchor skips the byte it never consumed). Plus the
rho-law lessons on the way: the mut-slice parameter cascade (the
mut-ARGUMENT spelling at every call site), the precedence of
comparison over '&', and the store-through slice local wanting
its mut. The surface keeps §29's constructor law (the program is
package-private; compile/is_match/find and Match { pub start,
pub end } are the API). Witnesses: the 40-case matrix green on
BOTH roads (suite 549/549), selftest 2321/0, the canary
byte-identical, fmt fixpoint on both new files, INC_VTAG
re-keyed (7995414439678675798 — the fold's 188th file). std.net
and std.term ride their own windows; the dyn docs-first settle
is the register's next design row.


### Session 142 (2026-11-10, cont.): THE G1 BARS — the bench line's numbers, the downgrade clause, and the wasm-opt lever

The performance challenge (if the wasm loses to JS/TS on both
size and speed, what is the point?) answered in the register's
own currency: **G1** gains four bars — same-task time ≤ 1.5x
rust-wasm; compute benches ≥ 1.5x over V8 JS; hello ≤ 15 KB
raw / 8 KB gzipped; the kernel floor ≤ 3 KB — a V8 JS column
beside the rust-wasm/tinygo baselines (the honest gap is to
rust-wasm, and it is unmeasured — which is why G1 exists; on
compute-bound loads wasm beats JS, and size loses only on toy
programs), the kernel-floor metric, **THE DOWNGRADE CLAUSE** (a
missed bar demotes the "first-line wasm language" claim for
that release — the README carries the measured table and the
honest sentence; the uncontested ground never depended on the
claim), and the registered cheap lever: a pinned-version
wasm-opt `-O` stage (determinism-safe — pinned version +
flags; the flag rides F5's CLI contract, and the wasm-line
table's size-and-time cell now names the bars). Docs-only; D3
leg green over the tree.

### Session 141 (2026-11-10, cont.): the single-pass unanchored simulation — std.regex's complexity cut

The directive's own optimization row, applied to the fresh
module: find()'s per-start retry loop (O(n^2*m) — every start
re-ran the whole input) became the SINGLE-PASS UNANCHORED form —
one thread list walks the input once, each step seeding the next
start's thread at the program head. THE LEFTMOST LAW by
construction: the earlier-born threads ride ahead of the seed in
list order, and when two threads reach one pc the generation
mark keeps the FIRST arrival (the earlier birth — the
alternation arms' own order); seeding STOPS at the first
recorded match (every later birth is a worse leftmost candidate)
and the surviving threads decay to the longest end. MEASURED:
the 20K-byte no-match worst case ('(a|b)+c' over 20,000 'x's)
runs in 1.06s interpreted — the retry loop's ~4e8 steps die at
any fuel cap; the whole 40-case matrix byte-stable, suite
549/549 both roads, selftest 2321/0, fmt fixpoint, INC_VTAG
re-keyed (5532794122169762527). The session also NOTEDED the
parallel window's W.0.4.0 registration (waves A-F landed in the
docs at 04:31-04:36): its D2 row carries this session's repr(C)
arc as "in flight under its own slices" and its E wave owns the
native syscall seats std.net/std.term need — the remaining item-5
packages ride behind that wave, and dyn (D1) is that window's
own docs-first row.

### Session 141 (2026-11-10, cont.): the capture surface — find_groups, the slot fork, and the re-parse re-base

The module's other half: EVERY group captures ('(' has no
non-capturing form in this cut). THE SEATS: ISave(slot) pairs
open/close each group in the program; threads carry their slots
row (aliased along epsilon paths, COPIED only at a save — the
fork point); the generation mark keeps the FIRST arrival at each
pc (the alternation arms' own order), and the match record
copies the winning thread's slots. find_groups() answers row 0
(the whole match) plus one row per group, None for the
unparticipated seat ('(x)?y' on "y"). THE LAW, pinned: a group
under a quantifier answers its LAST iteration's span — the
winner's own saves (POSIX-like, and the natural law once the
re-parse seats correctly). THE FLIGHT'S FIND: the quantifier's
textual re-expansion re-parses the '(' and RE-COUNTED the group
(a shifted count crashed the sim on out-of-range saves); the fix
is the dup_ng_base seat — the group count at the ATOM'S OWN
entry, recorded at the atom's completion (inner atoms' writes
cannot shift it), and the re-parse re-bases to it so the copy
re-emits the SAME slot pair. Five capture rows pin the law:
nested groups ('((a)b)'), alternation under '+' (the last
iteration 1-2 on "ab"), the optional group's None, and the
plain pair. Witnesses: suite 549/549 both roads (the fixture
grown to 45 cases), selftest 2321/0, canary byte-identical, fmt
fixpoint, INC_VTAG re-keyed (2781598881959185103).

### Session 141 (2026-11-10, cont.): the iteration surface closes std.regex — find_all and replace_all

The package's API completion: find_all (the non-overlapping
walk left to right, each hit consuming through its end, an
EMPTY hit advancing one byte — 'a*' over "baa" answers [0,0),
[1,3), [3,3), the trailing empty included) and replace_all
(every span swapped, the same advance law, the empty hit's
byte preserved). THE FLIGHT'S OWN FIND: the first cut advanced
the cursor by the hit's SLICE-RELATIVE end — walking BACKWARDS
into the loop ('a+' over "xaayaa" spun forever at the second
hit; the budget trap named it) — and the empty-hit byte push's
guard read the relative end too (an out-of-bounds push at the
string's tail). Both seats now name the ABSOLUTE law. Five rows
pin the surface (the hit counts including the trailing empties,
the exact replace outputs). Witnesses: suite 549/549 both roads
(the fixture at 57 cases), selftest 2321/0, canary
byte-identical, loop_audit clean, fmt fixpoint, INC_VTAG
re-keyed (3062815858062554669). The std.regex package stands
whole: compile (12 named refusals), is_match, find
(leftmost-longest, the single-pass O(n*m) simulation),
find_groups (the capture slots), find_all, replace_all.

### Session 143 (2026-11-10): the decision group closes; F2's buffered window and F1's std.text land whole — three latent defects found and healed on the way

Seven commits then one more. The W.0.4.0 decision group closed
whole: 0a's row-side witness clause (every Wave A–D acceptance
names both compilers and the parity legs 10/11/13) with the
0d/0e boxes repaid to their landing commit; 0b's Map-reorder law
at syntax.md §4.1 (the never-return comma named as the cause,
key-first as the move, no compat alias); 0c's main protocol at
module-system.md §5 (the three legal shapes, the Err print +
exit 1, the u8 hole re-probed live before lawing it dead);
0f's README (the mission line, the stale 0.2.2 status, the
package list).

F2 (std.io buffered) flew whole: the free read_line serves its
leftover first (a line inside the window answers with no syscall
at all), refills 4K at a time into a ByteBuf, keeps the tail in
the module-private string static; BufferedReader/Writer are
explicit per-fd state on the constructor surface; read_to_string
drains the leftover (the composition law); write_all loops short
writes and write_file rides it. M7 measured under wasmtime, 1MB
piped stdin, 50K lines: 0.058s buffered against 0.222s
byte-at-a-time — 245 io_reads against 1,000,000.

F1 (std.text) flew whole after it: splitters answer (start, len)
spans and never allocate a piece; join sizes once; the parsers
scan bytes and never allocate. The surface's own laws: the empty
separator is the defined panic; the boolean family's empty
needle matches everywhere; lines clamps the trailing newline's
empty piece; the parse family's overflow law (None past the i64
magnitude cap, which admits the negative min) and the f64
exponent bound (±10000 — the scaling loop can never spin on a
hostile input); the lenient float law accepts ".5" and "5.".
The heap-bump row pins the span law live: a 300-piece split
bumps the allocator by the one Vec's growth (89280), pieces
sliced on demand — and the bump pin agrees on BOTH roads.

THE FLIGHT'S FINDS, each healed in its own commit with its own
pin: (1) THE FACADE NAME-COLLISION LAW — a pub method beside a
same-named pub free fn once killed std.io's whole facade
(boot's items walk and its overs==1 resolver failed silently;
the self road's representative was file-order-dependent);
methods are not module items and qualified paths answer free
overloads only — pinned by tests/modsys/mcoll. (2) THE RUN
HOST'S FD LAWS — the vfs once panicked 'unwrap on empty' on a
failed open's -1 (a negative i32 index passed the signed bounds
checks into files.get()) and folded two opens of one path into
one fd (a close of either killed both); one u64 guard law and
one descriptor per open with the bytes shared by reference —
pinned by tests/std/io_fdhygiene_test. (3) BOOT'S UNRETAINED
STATIC-STRING READ — every managed read is a +1 but the
static's pair read the globals bare, so a static sliced in a
loop released the static's own string under the global (a pool
literal survived by the pool guard; a stored heap string
dangled) — the read now sretains; and the free read_line's
chunk scan seeds its absolute positions with the leftover's
length (base 0 once split a boundary-spanning line's head off
its position — the 1-in-250 corruption the 50K probe caught).

THE FULL SUPERDIFF, run at this tree AND at the session's base:
the base carried seven visible reds; this tree carries four (the
name-collision law healed payload_field_privacy,
pub_use_facade_only, and qcall_generic_type on the mirror lane
with it). Two of the four pre-existing reds healed in the third arc:
static_privacy was VACUOUS FROM BIRTH (the fixture sat in
tests/diag where its util package never resolved — the expect
substring matched the FILE NAME in boot's diagnostic header; it
now lives beside util in tests/modsys and BOTH roads refuse with
the named law, a new §5 seat on each compiler: a qualified read
whose last segment names a static in the binding's package tree
refuses "'<name>' is a static — statics never leave their home
module"); and repr_c_field_gparam's self refusal now carries
boot's exact text (a bare generic parameter reads as a nullary
type path — the struct's own gparams answer at the field seat).
A third pre-existing red healed with them: repr_c_test's
artifact pair diverged at load — boot imported EVERY declared
two-segment extern as a host row with its raw declared type, so
the §31.4 crossing seats (fd_close(Point), fd_sync() -> Row —
declared for their check-time pins, never called) made the
whole artifact unloadable under a strict host where the self
road imports called externs only. The import row now rides the
CALL, not the decl (the checker marks ext_called at the call
resolution; the emit walk still runs the FFI whitelist
backstop over every declaration). The residue is ONE
registered debt: the mirror lane dies as 'panic: slice out of
bounds' on ANY load-error path under wasmtime (reproduced on a
fresh cache with a relocated file; boot's interpreter renders
the same error cleanly — a self-compiler memory-integrity
class, its own flight; field_pub_test and the diag-row misses
in superdiff's self lane all trace to it).

Witnesses: the suite 554/554 (five new rows this session),
selftest 2321/0, both canaries byte-identical, io_crossrt agree
both runtimes, astparity 278/278, the floor re-host green on
every new row, fmt fixpoint + loop_audit whole, INC_VTAG
re-keyed (2199748704048802003).

### Session 144 (2026-11-10): the readdir truncation law — read_dir's whole-entry guard, the interp host's brim fill, and leg 2l's stale oracle healed

THE DEFECT (found live on wasmtime-darwin): a real host's
preview1 fd_readdir fills the buffer to the brim and lets the
LAST dirent run past bufused mid-name — even mid-header — where
std.fs's read_dir parse assumed every batch holds whole entries
alone: the tail entry's header read stale bytes past bufused, a
garbage namlen sliced out of bounds, and the resume cookie walked
off the directory. PROVEN BOTH SIDES before the heal: without the
guard fs3 (200 files, 30-byte entries, the boundary mid-entry)
panics 'index out of bounds' on the interp road AND the
big-directory program panics 'slice out of bounds' under wasmtime
itself — the truncation is real on both hosts, the guard heals
both.

THE GUARD (std/fs/lib.rho): only a WHOLE entry is consumed — the
header check (off+24 <= bufused) before the d_next/namlen reads,
the name check (off+24+namlen <= bufused) before the slice; the
truncated entry's d_next never becomes the cookie, it returns
whole in the next batch. Beside it THE ZERO-PROGRESS BELT: a
batch that consumed nothing whole can never advance the cookie —
rereading answers the same bytes forever, so it errors
('readdir truncation') instead of spinning (a 4K page always fits
a NAME_MAX entry; a real host never lands here — the belt is for
the pathological one).

THE INTERP HOST IS SPEC-FAITHFUL NOW: interp_host's fd_readdir
once stopped cleanly at the batch boundary — a shape std's parse
never sees on a real host, so the pin pinned nothing. The shim
now brim-fills (the partial prefix of the next entry copied to
the window's top, wasmtime's own layout), and every fs suite run
walks the guard live: fs3's 200-file pagination is the standing
red-without-guard witness on every gate flight. ONE STREAM
DIFFERENCE STAYS DELIBERATE, discovered by the shape probe and
lawed in the comment: real preview1 streams include . and ..
(wasmtime's 28-byte window answers a whole '.' plus 3 bytes of
'..'s header) where the emu host skips them host-side — std
filters by name, so both hosts agree THROUGH std, and the raw
bytes' content is out of contract (the d_next-counter cookie
model the emu rides is simpler than real stream positions; making
the emu include . / .. buys nothing the std layer can see).

THE NEW LEGS (fs_crossrt.sh, the gate's std.fs cross-runtime
row): (1) the big-directory leg — 160 six-char names (30-byte
entries, the 137th cut at byte 24: header fits, name does not)
and 140 forty-char names (64-byte entries, the 65th cut at byte
8: mid-header), count + order-independent byte checksum,
byte-identical interp vs wasmtime through the truncated batches;
(2) the host-shape probe — a raw 28-byte fd_readdir window must
answer bufused=28 on BOTH hosts (a clean-break host answers a
whole-entry prefix alone), pinning the brim-fill shape at the
surface the guard was minted for.

THE STALE ORACLE healed with them: leg 2l's expectation
'n=13 io=1 fs=1 proc=1' predates std.text and std.regex — std/
carries 15 packages and the last full gate flight predated F1.
The oracle re-pins at n=15 (native106's own comment carries the
re-pin law now: the count is the tree's own, re-pinned when a
package lands), verified live on the interpreter and the mac
native road (the whole three-line oracle byte-for-byte).

Witnesses: suite 578/578, selftest 2321/0, fs_crossrt's three
legs green, native106's interpreter + mac-native lines green,
loop_audit clean over std/fs, fmt fixpoint on every touched file,
INC_VTAG re-keyed (4128014868174103656, 189 files).

### Session 144 (2026-11-10, cont.): A8 — Debug and {:?} land whole; the where clause rides impls

The A window's last row, docs-first (§16.1) then both compilers
in one window. THE SHAPE: `trait Debug { fn debug(self) ->
string }` joins the prelude BESIDE its first two impls —
Option/Result's slotwise defaults ARE the impls
(`impl[T: Debug] Debug for Option[T]`; Result's spells under the
WHERE-ON-IMPL seat this row had to open: two bounded parameters
cannot share one bracket, the greedy fold, so `impl[T, E] Debug
for Result[T, E] where T: Debug, E: Debug` — A1's clause on one
more declaration form, both compilers, fmt printing it back).
With the impls in the prelude the fmt consult serves them with
zero new walker machinery: builtins render natively as the Show
lane, {:?} takes no companions, and `derive Debug for T;` MINTS
the method body at the derive — a format-composition AST
("Pt { x: .., y: .. }" for structs; "V", "V(..)", "V { f: .. }"
for variants) checked and emitted like user code, so both
compilers answer byte-identically by construction (the minted
method is even callable: `Shape.Circle(9.5).debug()`). Hand
impls follow Show's any-module law; Option/Result's own refuse —
prelude-owned. Show keeps {} whole (Option/Result stay
unprintable there).

THE FLIGHT'S FINDS, each healed with its pin: (1) THE PRELUDE'S
IMPLS WERE INVISIBLE — impl visibility counted the use closure
alone and the universal-import prelude sat outside it (a latent
class: no prelude impl had ever existed); the prelude is now the
always-visible home both compilers. (2) TVAR-ARG INSTANTIATIONS
— a generic body consulting a generic impl minted a BOUND-LESS
clone outside any impl (W's debug asking Result[T, E]'s; the
clone's format consult on the raw tvar missed every bound); the
impl's own bounds now graft onto tvar-arg clones on BOTH roads,
and the dead clones never emit — boot's reserve pass had
RESERVED them sight unseen (a one-byte empty placeholder body;
the artifact died at wasm validation "function body must end
with END"), self's driver lowered them into H1.20 layout
refusals; both walks skip gparam'd clones now. (3) THE SELF
COMPILER'S install_prelude IGNORED ImplDecl ENTIRELY — no bounds
fold, no method graft — and its impl gate bound EVERY trait impl
to the target's home module, where §16's Show law (any module,
presentation not semantics) made that a latent cross-compiler
divergence no fixture had pinned; both healed with A8's rows.

ONE REGISTERED DEBT, proven A8-independent by a Debug-free
probe: the self road's WANT PROPAGATION into a struct-literal
field's second enum channel (`W { ok: Result.Ok(1) }` under the
want `W[i32, string]` — boot infers E, self answers `<err>`). A
checker-parity row for this window's sweep; the A8 fixtures
spell the channel until it lands.

The gate's own finds beside them, both the stale-oracle class
(targeted legs miss what only the full flight sees; the last full
gate predates the register's first landings): session 141's 3c cut
deleted tests/ir/native101.rho under its "no dead fixtures" law
while battery_native_v6's warm child-id remap row still loaded it
(the fixture is alive and restored), and battery_stmt's operator
row still expected A1c's predecessor text ("impl Ord requires
impl Eq") where the supertrait law answers "requires an impl of
supertrait 'Eq' in the same module" (the expectation re-pinned to
the law's text; both roads answer it identically).

Witnesses: tests/print/debug_test (16 rows: Option/Result,
derive struct + all three variant forms, hand impl, tuple,
array, Option[Option], Option[Pt], scalars, the direct call)
green on the interpreter, the self road, and wasmtime;
tests/lang/where_test grown the impl-where row; seven diag pins
green BOTH roads; tokparity 284/284, astparity 289/289,
typarity 209/209 byte-identical; suite 586/586; selftest
2321/0; fmt fixpoint whole (the impl-where rendering joined the
canonical printer; seven standing files repaid A4's shorthand
canonicalization the sweep caught); both canaries BYTE-STABLE
(the prelude's impls emit nothing unconsulted); loop_audit
clean; INC_VTAG re-keyed (17352775039046796700, 189 files).

### Session 147 — A8's own review, pre-commit (2026-11-11)

The A8 landing above was reviewed end-to-end before its commit
(every claim re-flown against the tree as it stood). ELEVEN
finds, all healed in the same landing:

1. The zero-field byte divergence: boot `Name {  }`, self
   `Name { }`. One braced composer per compiler (boot's
   dbg_braced in the new check_debug.c, self's mk_debug_braced
   in build.rho); the empty shape is `Name { }`, spec'd.
2. self's mint built brace-variant patterns in boot's AST shape
   (PatBind nodes in pats) where the self parser rows fnames —
   the unchecked minted body hid it; the mint now mints the
   parser's own shape.
3. Positional-binder hygiene: `v0` is spellable and §7's refine
   law makes a binder naming a unit variant of the payload's
   enum that variant — a legal `enum K { v0, other }` REFUSED on
   boot. Binders are `$d0…` now (unspellable; the $test law).
4. The `format`-field hygiene refusal: a brace payload field so
   named shadows the derived arm's own call; refused by name,
   one text both compilers, spec'd and pinned.
5. boot's mint stamped SPAN_NONE (unlocated refusals) and
   snprintf'd into char[256] (silent truncation); the derive's
   span rides every node, names compose by arena_sprintf.
6. The derive node's span was one decl LATE in both parsers
   since 0.2.3 (stamped past the `;`): every derive diagnostic
   pointed at the next decl, and `derive Eq, Hash for T;` seated
   two impls at one offset — ambiguous to the check-cache's
   owner keys. Each derived impl sits at its own trait-name
   token now.
7. boot refused the `V()` pattern against a variant DECLARED
   `V()` (spec §7's `patterns?`; construction accepted, self
   accepted) — constructible ⟺ matchable restored; the mint's
   zero-payload arm rides it, `Name()` spec'd.
8. A refused derive still minted its body on boot (mint-internal
   noise under the refusal); the mint's precondition is now the
   derive's whole law, pure — refused derives mint nothing.
9. self's check pass never checked the minted body (the derive
   branch returned before fn_check; the p1 refusal surfaced at
   lowering under a `lower` prefix while boot refused at check);
   the body checks at check time now.
10. The derive was a PERMANENT check-cache miss — proven with a
    sandbox probe (warm 0/1, `ck replay: method 'debug' absent
    for the receiver stamp`): every module with a derive Debug
    re-checked cold and rewrote its record each build. The mint
    rides the members stream; the replay re-mints through the
    same pure builder; the body's rows pair by the
    synthetic-node law (the minted expressions and patterns sit
    at span offset zero, the rowless frame at the derive's
    span). Warm 1/1, type dump and ginst registry equal; the
    ckcache battery row pins the whole arc.
11. The file-size law: A8 pushed four files past the 2,000-line
    cap (check.c 2019, check_expr.c 2002, check/lib.rho 2071,
    check/syms.rho 2050 — the gate guards docs/spec only, no
    leg guards sources). Carves: the Debug lane to
    boot/src/check_debug.c (the law, the gate, the mint), the
    self mint to check/build.rho on the mk_* family, the
    name-resolution ladder to check/resolve.rho; the copied
    twins folded (one printing mint, one lane-parameterized
    consult, one find_method_in, one seat_member shared with the
    default-member materialization).

TWO PRE-EXISTING finds registered (both proven at HEAD on a
HEAD-built compiler, neither A8's): (a) the self compiler fails
`unknown type 'FnSym'` checking ANY program that imports the
check facade — a lane no standing leg covers (the mirror never
re-checks compiler-internal imports; batteries run under boot);
(b) the gate's fmt tier-B leg is RED with 68 files at HEAD —
A2's while-let desugars at parse with no round-trip marker (fmt
prints loop/match) and A4's shorthand canonicalization was
repaid for seven files only; the A-wave landings did not run the
full gate. (b)'s repayment is the next commit; (a) is its own
flight.

Witnesses: suite 591/591 (five new diag rows + the grown print
and variants fixtures); selftest 2321/0; tokparity 284/284,
astparity 289/289, typarity 209/209; the determinism canary
BYTE-STABLE; both roads byte-identical on every probe (empty
aggregates, V() construct+match, multi-payload, Option/Result
fields inside a derived body, both hygiene rows, the direct
call); the cache probe's cold/warm/dump triple green; INC_VTAG
re-keyed.

### Session 147, cut 2 — B1 lands: the From ring (2026-11-11)

The error model's first row, docs-first then both compilers in
one window. §12 now spells the ring: `?` on Result[T, E] inside
Result[U, F] propagates when F is E, else converts through
exactly ONE visible `impl From[E] for F` (compiler-inserted,
never chained — a chain E→X→F refuses, the diag fixture pins
it), else refuses naming both types. The Option channel stays
pure. The prelude owns `trait From[T] { fn from(v: T) -> Self }`
(an impl lives in its TARGET's home module — conversion is
semantics) and `trait Error: Debug` (the empty supertrait; a
DERIVED Debug satisfies its demand, pinned by the fixture).

The consult matches the trait's OWN argument exactly (a
different-E impl for the same F does not match; concrete args
only in 0.4.0 — a generic From impl's tvar arg never matches,
the instantiation seat a later window's). The failure arm CALLS
the member: boot's sem carries q_from and the emit pushes the
inner payload's own lanes into the call; self's lowering
re-consults pure (the mint precedent's law) with from_lanes
rowing the crossing types (strings park their pair per the ?
success path's own law, defect 76's shape). The member is
callable directly (§4), pinned. A find on the way: the first
fixture draft claimed len() : i32 — the battery-class lesson
re-learned in a lang fixture (usize crosses with as).

Witnesses: qmark_from_test green on the interpreter, the self
road, and wasm-validate (struct→struct and string→struct
crossings, the direct call, derive Debug + impl Error); the
no-From diag one text both compilers; suite 593/593; tokparity
285/285, astparity 290/290, typarity 210/210; the determinism
canary byte-stable (the new traits emit nothing unconsulted);
INC_VTAG re-keyed.

### Session 147, cut 3 — B3 lands: the main protocol (2026-11-11)

The W.0.4.0c law becomes real on every road. The unit type gains
its ONE notation — `()` in type position, the empty tuple literal
as unit's own value (syntax §3/§5 and type-system §17 amended;
both parsers; payload_lanes answers zero lanes so the ctor's
zeroed tail pads the row). The check-time law refuses every main
shape but `()`, `i32`, and `Result[(), E]` with E: Error — one
text both compilers, the u8 hole closed. The runtime: boot's
_start grows the protocol arm (the Err builds `error: ` + the
Debug text in a builder, one fd-2 write, exit 1); self MINTS a
`$main_entry` wrapper lowered like user code with the whole impl
table up, and every road's entry routes through it (irgen's
_start, the native par lane's entry scan, the mac entry stub).

The finds on the way: the native fmt hole takes scalars and
strings only (an aggregate `{:?}` lacks the Debug consult on the
native road — A8's wasm lane has it; REGISTERED for the window's
parity sweep; the wrapper prints through the road-agnostic
`.debug()` method instead); and the native road lowers through
the PAR lane, not the driver's own walk — the driver's twin is
the fallback, both carry the wrapper now.

Witnesses: main_proto/main_unit/main_i32 green on the
interpreter, wasmtime, and the native mac road (exit 1/0/3, the
Err's stderr identical everywhere); two diag pins green both
compilers; suite 598/598; the parity legs byte-identical; INC_VTAG
re-keyed.

### Session 147, cut 4 — the size law guarded; the last oversizes carved (2026-11-11)

The gate's leg 14 now enforces the working protocol's 2,000-line
source cap (boot/libs/std/tools/tests; the generated prelude seat
and the two deliberate stress fixtures named out) — A8's review
found four files past the cap with nothing watching, and two more
pre-existing oversizes rode the same blind spot. Both carved:
fmt/lib.rho's exact-17 float core to fmt/numtext.rho (re-exported
through the facade — the two-level re-export chain refused, the
battery's g17 calls route through fmt directly), and pexpr.rho's
pattern parser to parse/ppat.rho (the pattern literal builder
local to ppat, breaking the would-be cycle with parse_primary).

Witnesses: the size-leg dry run clean tree-wide; suite 598/598;
tokparity 288/288, astparity 293/293, typarity 213/213; both
batteries green (battery_front's canonical-render row re-pinned
to unit's "unit" spelling — the B3 dump-parity law's own row);
canary byte-stable; INC_VTAG re-keyed.

### Session 148 — C1 lands whole: the Map reorder + the trait family (2026-11-11)

The session-147 tail was C1 itself uncommitted (26 files + the
new map_traits_test); the review pass polished it, RED-proved
one find, and it landed as ONE commit per the register's
one-migration-commit law.

**THE POLISH SET**: five double-space `Map[X,  Y]` brackets
normalized (ckcache, ir/passes, native55, collections_test,
props2_test — the mechanical migration's litter); std/json's
header still claimed the VALUE-first order for a map now spelled
key-first; phase-s's landed records (S1.2/S1.4) keep their dated
history but carry the C1 supersession note; the parity zoo's
decls_types.rho rides the new spelling with its battery_front
twin; the trait-family banner sits flush against the preceding
item (the fmt fixpoint law).

**THE REVIEW'S OWN FIND — the Eq/Hash contract defect, RED-proven**:
the migration's `impl Hash` chained per-slot hashes in SLOT
ORDER while `impl Eq` answers by CONTENT (lookup both ways).
Two tables with the same entries at different capacities (one
grown through the doubling, one reserved) are `==` yet hashed
APART — the rehash law re-places every live entry — breaking
Eq⇒equal-hashes at the Map-as-key seat. THE FIX: per-entry
hashes fold to one word, the words combine by XOR (contents
only, order-free, deterministic). RED proof: old chain restored,
map_traits_test's capacity row prints `cap true false`; with the
fix `cap true true`. The test grew three rows: history (same
contents through a tombstone), capacity (the discriminating
one), as-key (a Map keying a Map — equal keys land ONE seat,
`outer.len() == 1`, the second put updates).

**THE ACCEPTANCE**: tree-wide grep — the value-first shape lives
only in the status log and phase-s's dated records; every live
surface one spelling. Suites 599/598+1; selftest 2321/0; the
migrated native pins run goldens (55/57/65/66/67); parity green
(tok 289/289, ast 294/294, typ 213/213). THE CANARY CLAUSE
SELF-DISCHARGED: the self canary rebuild is BYTE-IDENTICAL —
seed.rho holds no Map, the migration is emission-neutral for it.

F3 (collections completion) is unblocked next — C1's impls are
its start row.

### Session 148, cut 2 — F3 lands whole: the collections completion + three boot heals + one self heal (2026-11-11)

**THE ROW**: Vec.new/with_capacity/retain/contains/sort_by;
HashSet[T: Eq, Hash]; Map.entries/values/clear/get_or; the Vec
trait family completed. suites 601/601 (two new fixtures:
collections_f3_test — positive + edge rows for every member,
the Eq/Hash history/capacity rows on the set, clone
independence; tuple_tvar_seams_test — the heals' pin).

**THE SEAT LAWS the landing wrote** (each documented at its seat):
- with_capacity(cap, fill) — the fill rides the ARGUMENT (a free
  seat cannot demand Default of the owner's bare T, §21's law;
  ByteBuf's zero-literal is the non-generic twin).
- sort_by rides the slice comparator family's `less` convention
  WHOLE (stable ping-pong merge, O(n log n)) — with the
  slice-COPY write-back: a range slice is a +1 COPY (the spec's
  own law), and sorting the view alone sorted NOTHING (the
  test's own find, fixed in the landing).
- contains is free-generic over slices by the get_weak law (a
  method seat cannot demand Eq of the owner's bare T).
- Vec Clone copies ENTRYWISE BY ASSIGNMENT — the container law
  Map's C1 impl set (refs shared; [T: Clone] deep-copy is the
  user aggregate's law, never the container's). i32 satisfies no
  Clone — scalars copy by assignment.
- Map.get_or NEVER inserts (the prelude Option.get_or's law).

**THE FINDS — five latent compiler defects (three boot, two
self), all healed in the landing**:
1. boot: the tuple ANNOTATION walk never entered TY_TUPLE
   (normalize_tvar_arg + check_annotation_pub) — a gparam inside
   (A, B) stayed a raw nullary App; the confirm refused
   render-identically. The self's ty_gparamize had the walk — a
   parity break no fixture had crossed.
2. boot: the generic-clone arm for t.<idx> (ND_TUP_IX) was
   missing — 'internal: clone of node kind 41'.
3. boot: the template-passthrough bounds consult — a zero-arg
   generic ctor (Map.default()) inside a generic impl body
   verified its OPEN row against the CALLER's name table
   ('K does not satisfy Eq' — HashSet's Default seat refused
   Map[K, ()]); the self's §25 twin never verifies there. The
   quantity mask: the failure surfaced only when the impl-bodies
   graft ran before the body walk — more module content shifted
   the ordering (the bisect's halves each passed).
4. self: the associated-fn matcher bound NOTHING from the
   arguments — Vec.with_capacity(4, 0) refused
   render-identically on the self road ('no associated fn
   matches'); boot bound T from fill. The owner's variables now
   bind from the args at the receiver-less seat (§21's law), the
   ret substituted through the same bound-only table.
5. self: a trait-method dispatch's `-> Self` ret never
   substituted — a generic Clone's ret stayed the symbolic
   SelfT (s2.sort_by after s.clone() answered ''Self' has no
   methods'; C1's own Map clone rode the same hole, never
   exercised on the self road); the ret seat now binds Self to
   the receiver's type.

THE SEAM REGISTERED (F3a, never ridden by F3): the closure
REBIND of a captured mut binding — boot accepts and is
internally inconsistent about the write's visibility, self
refuses at lowering; the row owns the law decision.

Witnesses: suites 601/601; selftest 2321/0; parity legs green
with the new fixtures counted (tok 291/291, ast 296/296, typ
213/213); boot canary byte-identical; the F3 test green through
BOTH compilers, byte-identical output.

### Session 148, cut 3 — F4a lands: for over containers, both roads one desugar (2026-11-11)

`for x in v` over a container lowers to the index loop over
items() (R6's law: no iterator machinery). The operand whose
items() answers a slice rewrites to that call before the slice
desugar — boot probes the typed call under the diag-hold; the
self probes STRUCTURALLY (method_candidates with a slice ret,
never a typed call — bail is first-error-wins there and a
failed probe would poison the build). Vec rides the seat
directly; HashSet's Vec-typed items() composes through its own
`for x in s.items()` — one explicit hop, never a hidden chain.

The row SPLITS at its own seam: F4b (the array's dynamic index)
stays open — wasm locals are statically slotted, a runtime lane
offset cannot name one, so the frame-view representation (an
array local that is ever dynamically indexed parks in a memory
block) needs its docs-first §23 amendment before any of the
four emit surfaces move.

Witnesses: lang/for_over_container_test green BOTH compilers,
byte-identical (the snapshot row pins the loop-mutates-source
law); suites 602/602; selftest 2321/0; parity legs green with
the fixture counted (tok 292/292, ast 297/297, typ 213/213);
both canaries byte-identical; battery_front 56/56.

### Session 148, cut 4 — F4b lands: the array's dynamic index is the select chain; F4 whole (2026-11-11)

§23 law 7 amended docs-first, then implemented as ONE desugar:
the computed `a[k]` rewrites at CHECK into the select chain over
the lane row — `if k == 0 { a[0] } else … else { panic("index
out of bounds") }` — every arm a literal index (the comptime
fast path kept whole), the final arm the runtime bounds check
(exit 101, the slice OOB family's own law). NO emitter moved:
the chain's pieces already compile on all four surfaces — the
desugar rides the existing machinery, and the memory-block
representation is deliberately NOT taken (an array is a value;
its frame slots are its home; the chain is bounded by the arity
cap). THE PURITY LAWS: receiver a side-effect-free lvalue, index
a side-effect-free expression — every arm re-reads both; calls
at either seat refuse by name, two diag pins (the old
comptime-refusal pin retired with the row).

With F4a (cut 3) the F4 row is WHOLE. Witnesses:
lang/array_dyn_index_test green BOTH compilers byte-identical
(exit 101 through both); suites 603/603; selftest 2321/0; parity
green with the fixtures counted (tok 293/293, ast 298/298, typ
214/214); both canaries byte-identical; battery_front 56/56.

### Session 148, cut 5 — F3a lands: the closure-rebind law is REFUSE (2026-11-11)

The seam F3 found is lawed: an assignment to a captured binding
refuses at CHECK, both roads one text — the write lands on the
closure's copy and its visibility is a lie; the captured handle
IS the shared view, stores THROUGH it (v.push, v.set) stay
visible. Lawed at syntax.md §6.4 (the rebind law); boot walks
the marker-2 boundary; the self carries a dedicated
closure_floor (the OUTERMOST closure boundary — the general
scope floor is match arms' own seat, deep_nesting re-learned it;
reset at the instantiation re-check's clean scope, where v.set
inside each's body once refused the clone's own 'self').
Witnesses: the diag pin + the through-handle lang fixture
byte-identical both roads; suites 606/606; selftest 2321/0;
parity green; both canaries byte-identical; battery 56/56.

### Session 148, cut 6 — F5 lands: the CLI contract, one entry taught (2026-11-11)

--help/--version on every face (the rho-pkg alias BEFORE its
argv rewrite, the pkg seat, the rho-self wrapper; the version
const is the register's line); `rho run x.rho -- args` pins the
interpreted argv (driver→host channel; the default keeps the
deterministic empty shim); fmt -w/--check (the fixpoint verified
first, the refusal names the fix); -O — G1's pinned wasm-opt
stage (version 125, -O3 --enable-multivalue; mismatch or
missing refuses by name; the canary 17,475→5,324 bytes, −69,
validating); --target the ONE dispatch — the native names
delegate to the self lane under the mkdir lock, proven live (a
49KB Mach-O through the verb at the named -o). Gate leg 2j
(tools/cli_golden.sh, 13 golden rows); development.md's verb
table rewritten; selftest's target pin re-pinned. Suites spot-
green; selftest 2321/0; boot canary byte-identical.

### Session 148, cut 7 — F6 lands: the LSP seats, the honest same-document scope (2026-11-11)

references/rename ride the lexer's ident table (every IDENT token
spelling the name — comments and strings never false-hit);
documentSymbol the doc's top-level seats with LSP kinds. The
scope law said out loud in ecosystem.md: the 0.4.0 seat is
same-document; rename demands a same-document declaration, and a
name declared outside (an import, printf) refuses BY NAME with
the cross-package law. Keyword completion refreshed over Wave
A's grammar. lsp_e2e drives all three + the refusal shapes;
wired as gate leg 2k. Selftest 2321/0.

### Session 148, cut 8 — the audit pass: two unguarded stacks found at the cap, healed and pinned (2026-11-11)

The user-directed audit (negative coverage, edges, optimization
space, legacy defects) over the session's surfaces: the -O
version-pin refusal row joined the CLI goldens (a fake wasm-opt
on PATH — deterministic everywhere); the bare `--` edge; the
arity-1 and paren-literal edges on the F4b fixture. The
optimization check at the array law's own cap found the real
legacy defect: the select chain at 128 lanes crashed with a
stack-canary abort — the interpreter carried TWO unguarded
fixed stacks, the loader's OpenBlock table (C-stack stack[128],
smashed at exactly arity 128) and the frame's label table
(labels[64], silent frame corruption past 65 nested blocks — as
old as the frame itself). Both caps are now guarded as clean
refusals (256 and 160); lang/array_dyn_cap_test pins the widest
legal desugar. Suites 608/608; selftest 2321/0; both canaries
byte-identical; the CLI goldens 15 rows; lsp_e2e green.

### Session 148, cut 9 — G1 lands: the bench line measured, the honest sentence said (2026-11-11)

The four benches (n-body, json round-trip, hash walk, text
parse) × three columns (rho-wasm and rust-wasm under wasmtime,
hand-written V8 JS under node), the same task each — the
NR-sqrt note names rho's missing f64 intrinsic honestly.
tools/bench_line.sh: median of 3, the table, the size pins, the
RC column over a NEW interpreter probe (RHO_RC_COUNT: the json
round-trip rides ~110M kernel retain/release calls — the
elision classes' headroom, now measurable per run).

THE BARS, THIS TREE: the time bars MISSED (rho/rust 3.0x–41.5x,
rho vs V8 1.7x–20x) — the DOWNGRADE CLAUSE ENGAGES and README's
honest sentence says it; hello 14,860 B raw / 3,258 B gz HELD;
the kernel floor 2,955 B under the pinned -O HELD (14,882 raw).
The tinygo column and the release re-run ride G6's toolchain
host (tinygo absent here — the column is not a bar).

THE SEATS LANDED BESIDE IT: the interpreter's Exe moved to the
heap (the label-seat fix had grown it past the C-stack's edge),
and the move found a use-after-free at wasm_run's exit tail
(reads after free — healed by hoisting the reads). Selftest
2321/0; suites green; both canaries byte-identical.

### Session 148, cut 10 — G5 lands: the onboarding face, every example verified live (2026-11-11)

docs/getting-started.md (build, hello, the language in one page
— every snippet runs, verified at the landing — native binaries,
where-to-go); README carries hello + the examples link beside
the bench table. examples/: the WASI handler (number_lines,
interpreter AND wasmtime), the native CLI tool (rhowc — through
the F5 delegation lane to an 82KB Mach-O, codesigned, answering
3 3 17 and the usage row), the browser component (counter.rho
over the vite plugin; the --export step artifact answers 41+1=42
under wasmtime --invoke). The register's G-wave now holds three
landed seats beside G2/G3/G4; G6 (the release cut) remains.

### Session 149 — the float text core's integral fast path, measured (2026-11-11)

The user's question ("是性能很差？") taken to the table G1 published:
reproduced on this host, the four rows split clean. TWO rows were
not same-task — bench/rust/json.rs bypasses parsing whole (a byte
scan for "qty" where rho builds 20k Maps, encodes, and parses
back), and n-body's rho twin carries a 24-iteration
Newton-Raphson sqrt where rust/JS call a native sqrt (the register
discloses the NR note; the .rho file's own comment still claims
the twins share the loop — it does not). Equalizing the work
(rust -O, same algorithm, a real recursive-descent twin) puts the
honest gap at 2.6x–12.4x rust, not 3x–41.5x; and the harness
builds rho WITHOUT -O while rustc gets -O.

THE LEVER, measured by ablation: rho's json row spent 248ms of its
372 in the encoder, and 200 of those in 40k `format("{}", f64)`
calls — 5.2µs each, vs 37ns for the same count on the i64 lane.
The float text core (kernel_flt.c and the self mirror
kernel_flt.rho) expands EVERY value through its exact decimal
form: bignum long division, 17 significant digits + guard,
half-even, trim. But an integral value of at most 17 digits IS its
own exact expansion — there is nothing to divide. THE FAST PATH:
t = trunc_sat(v); t != 0; (f64)t == v; |t| < 1e17 — then the
integer's digits land in the same scratch, the same tail renders
them (digits, zeros, ".0"), and the bignum walk never runs. The
1e17 boundary is the law's own: 18 digits is where the
17-significant-digit round can move the last digit
(1234567890123456789.0 → ...800.0), so those keep the exact lane.

MEASURED: one f64 format 5.2µs → ~50ns; the json bench 372 → 202ms
(-46%), its encode segment 248 → 77ms (-69%); the other three
benches unmoved (none formats a per-item float — textparse's loop
formats i64, hashwalk's Map prints nothing, n-body prints once).

THE TWO FLIGHT FINDS. (1) The `-O` stage refused every
float-printing artifact: i64.trunc_sat_f64_s is outside wasm's
baseline, and the pinned flag list carried only -O3 and
--enable-multivalue — the flag set grew
--enable-nontrapping-float-to-int, proven emission-neutral by
byte-comparing a float-free program's -O output against the old
compiler's (identical, so the hello/floor size pins hold).
(2) The white-box rows the bypass made vacuous: both bignum
probes (boot's selftest bn_probes, the self battery's t_after)
printed 123456789.0 and read S — an integral value now never
walks, so S was never written. Re-pointed to 123456789.5 (a
fractional tail: S = 4e9) with a 40000.0 row asserting S = 0 on a
fresh instance (the bypass's own signature) and 0.5 beside it
proving the exact lane is still reachable.

Witnesses: suite 608/608 (the new tests/lang/f64_integral_text_test
pins 18 rows — the ≤17-digit lane, the 1e17 boundary, 2^53, -0.0,
zero's "0", and a fractional tail); selftest 2325/0; the seed
canary BYTE-IDENTICAL (seed.rho carries no float — the kernel's
float family is emitted only when a program uses it); the self
kernel battery 12/12 with the printer rows grown 15 → 19;
battery_wasm 15/15; kernel_battery 2/2; battery_ckcache 18/18 over
the re-keyed store; battery_front 56/56; wasm-validate clean on
both roads' artifacts; both fmt fixpoints (boot --check and the
self fmt) on every touched rho file; INC_VTAG re-keyed
(15712404912971141679, 192 files). An A/B corpus of 62 lines ×
(f64 edges, computed values, the fix and debug tails, the json
lane) is byte-identical across the old compiler, the new compiler,
the interpreter, wasmtime, and the self road.

REGISTERED TAIL: the native roads' float text (rt_amd64_flt /
rt_arm64_flt) has no such path; and the n-body row still carries
the NR sqrt until f64 gains an intrinsic.

### Session 149, cut 2 — "why is self slower?": the dispatch tower priced, its forward edges made direct (2026-11-11)

The user's question ("why is the self-built code slower — is rho less
expressive than C, so the backend got lazy?") answered with a
measurement and a 40-line cut.

THE ROOT: irgen lowers every function to a DISPATCH LOOP — one block
wrapper per IR block, a br_table on the state local, every edge
setting the state and branching back to the loop head. irgen.rho has
said "structured emission a later optimization" since H1.15; nobody
had ever priced the deferral. Isolated with the arithmetic held fixed
(20M iterations, 2 f64 ops): structured loop 32.4ms, the same work
behind a two-block tower 311.4ms — 9.6x. Real artifacts: a_sum 12.0
(boot) vs 78.8 (self); n-body's inner loop 312 vs 1873.

NOT an expressiveness limit: f64 math measures at parity with rust
(1M 24-step Newton-Raphson sqrts: 97ms rho vs 98ms rust). The loss is
purely CFG→structure, a pure algorithm that rho can express; boot
never needed it because its input is a structured AST.

THE CUT: a FORWARD edge needs no tower — from body bi the wrappers
B(bi+1)..B(n-1) are open, so `br t-bi-1` lands on body t exactly.
Term.Br and both BrIf arms emit the direct branch when the target is
ahead; back edges (the loop header) keep the state+dispatch, where no
label encloses the header. RESULT: a_sum 78.8 → 39.8ms, n-body inner
1873 → 584ms; the self-to-boot gap 6.0x → 1.9x (n-body loop) and
3.4x (a_sum). The tail is the per-iteration back-edge dispatch plus
the tower's block-boundary spills — the registered next cut is
structured frames (natural loop → block(exit){loop(header)}, label
stack for multi-level breaks, bail-out to the tower), then if/else
joins.

WHY NO WITNESS EVER SAW IT: every differential leg compares behavior
(tokens/AST/types/dump/semantics), and G1's bench times only boot's
artifacts. The self road had never been timed at all. The gate grows
no speed leg in this cut (numbers drift by host); the floor stays the
behavioral law, and this register row carries the numbers.

Witnesses: diffself 59/59 (boot vs self, stdout+exit byte-equal),
suite 608/608, selftest 2325/0, battery_wasm 15/15, battery_wasm_v2
12/12, the self canary byte-identical across two rebuilds and
wasm-validate clean (the committed pin refreshed in the same commit),
boot's canary untouched, fmt fixpoint, INC_VTAG re-keyed
(8581796623498146545).

ALSO REGISTERED this session (the "lazy" survey, measured, none of it
landed yet): (1) both roads retain/release around EVERY slice element
access — a slice receiver copy on each `xs[i]` (a pair of real kernel
calls; measured ~1.2ns a pair, and the n-body loop executes ~272 of
them per outer step); (2) wasm-opt's -O pessimizes some loops (a
division loop: 13ms clean vs 26ms at EVERY -O level) — the pinned -O
stage needs a pass-level study before the release table trusts it;
(3) the bench harness builds rho without -O while rustc gets -O, its
rust json twin does not parse at all, and its kernel-floor row builds
a /tmp file it never creates; (4) n-body's rust twin is not the same
algorithm — LLVM turns its 24-step Newton-Raphson into the hardware
sqrt (1, 6, and 24 iterations all time at ~25ms), so only an f64
intrinsic makes that row honest; (5) the self backend maps every IR
vreg to its own wasm local and never reuses slots.

### Session 149, cut 3 — the slice-index borrow: 272 RC pairs per n-body step, gone (2026-11-11)

The "lazy" survey's first item, measured and landed on both compilers.
Every `xs[i]` in rho copied its RECEIVER: park_pair emitted the slice
as a value expression (local.get ptr / call $sretain / local.get len),
the element load followed, and the tail released the copy. Two real
kernel calls per element access — visible in the WAT, and the n-body
inner loop executes ~272 of them per outer step.

THE LAW: a slice or string's (ptr, len) is a VALUE living in the
binding's two slots. Nothing inside an index expression can reassign
the binding (assignment is a statement, not an expression), and a
callee only ever receives its own copy of the pair — so a plain
local/param receiver can be read in place. The copy's own +1/-1 (the
sretain and the srelease) are pure overhead and both go.

THE CUT, both compilers: boot's borrow_pair (emit_str.c) answers the
pair's slot base for a single-segment local buffer binding (a closure
box and every temporary/field/call receiver keep the copy), wired into
the read path and both store paths (the plain-assign flow parks the
value BEFORE the pair, so it borrows too, not after). The self twin is
lowhelp.low_path_borrow (SlotGet/SlotSet of the binding's two lanes,
no Retain) called by lowixe's read and store receivers, with the tail
Release skipped when the pair was borrowed. The module that hosts it
moved once: lowval → lowhelp, because lowixe's use of lowval would
have closed a module cycle (the cycle refused by name at the first
build).

MEASURED (boot, `-O`, median 15): n-body 673 → 175ms (3.8x; 27x
rust-wasm's sqrt twin before, 7.1x after), textparse 126 → 104ms,
a_sum 11.8 → 8.1ms, the n-body inner-loop fixture 312 → 26ms. The
self road lands the same law: a_sum 39.8 → 31.5ms, its n-body
fixture 584 → 250ms.

Witnesses: suite 608/608, selftest 2325/0 (the boot canary refreshed
in this commit — seed.rho indexes slices, the artifact loses exactly
the six call sites, 17475 → 17433 bytes), diffself 59/59 (boot vs
self stdout+exit), battery_wasm 15/15, battery_wasm_v2 12/12,
kernel_battery 2/2, battery_ckcache 18/18, battery_front 56/56, the
self canary rebuilt byte-identically and wasm-validate clean (pin
refreshed here), fmt fixpoint on both compilers for every touched rho
file, INC_VTAG re-keyed (2139586207894269289, 192 files).

### Session 149, cut 4 — the bench line made honest, and the `-O` cliff named (2026-11-11)

G1's harness had three defects that made its table untrustworthy, all
found while answering "is the performance actually bad": rho was built
WITHOUT `-O` while rustc got `-O`; the rust json twin never parsed
(it concatenated a string and scanned bytes for `qty`, where rho
builds 20k Map trees, encodes, and parses back); and the kernel-floor
row built a /tmp fixture the script never created, so it silently
printed `-`. Plus stale comments (2000 vs 20000 records, 40k vs 400k
puts, and an n-body comment claiming the twins carry the same loop
when they call a native sqrt).

THE REWRITE: one documented build convention for both wasm columns
(rho's pinned `-O` stage; rustc -O and then the same binaryen flags by
hand — rustc's wasm backend carries no binaryen, so `-O` alone leaves
that column unoptimized); a preflight that refuses by name when a tool
or the pinned wasm-opt version is missing; every artifact rebuilt on
every run (a stale /tmp binary is how the json row once compared
parsed work against scanned bytes); a real recursive-descent rust json
twin; and THE SAME-TASK CHECKSUM COLUMN — every twin prints its
result, so a twin that stops doing the work shows up as a mismatch
instead of a flattering ratio. It caught two: node's textparse twin
counted the trailing empty line (200001 against 200000 — fixed), and
rho's n-body checksum drifts from the twins (147110302.452834 vs
147502321.568196) because rho's 24-iteration Newton-Raphson sqrt is
not the IEEE-exact native sqrt — the row measures the missing
`f64.sqrt` intrinsic as much as the compiler, and the intrinsic is
registered.

THE `-O` CLIFF, named: binaryen's `inlining-optimizing` (step 38 of the
-O3 pipeline) inlines and then rewrites a loop guard into the `if`
shape; on a tight f64 division loop that trips a Cranelift
register-allocation cliff — 13ms unoptimized vs 26ms at EVERY -O
level (-O1..-O4 and -Os all run that pass), while the same reshape
alone in a lean function measures fast, so the cliff belongs to the
register allocator, not to the shape. Across the four G1 benches -O3
is still a 12–20% win, so the pinned flag list stands; the row records
the crossing instead of chasing it.

THE TABLE, re-measured after the session's two perf landings
(same host, both columns optimized): n-body 0.18s vs rust 0.02s
(9.0x), json 0.19 vs 0.02 (9.5x), hash walk 0.07 vs 0.02 (3.5x),
text parse 0.10 vs 0.04 (2.5x); rho vs V8 1.9x–4.5x. The bars
(≤1.5x rust) are still missed — the downgrade clause stands — but the
number it is judged on is now an honest one, and both landings are
visible in it (the json row 0.40 → 0.19, n-body 0.83 → 0.18).

Witnesses: bench_line.sh runs end-to-end with no `-` rows and prints
all four checksums; suite 608/608; `fmt --check` golden on every
touched rho file.

### Session 149, cut 5 — the last three lazy items land together (2026-11-11)

Three worktree-isolated agents, one per item, all merged green. The
bench line's clock moved to one python median-of-7 at 0.01 ms
resolution (the rows are 20-200 ms now; /usr/bin/time -p answers in
10 ms ticks, so a 20 ms row read against a 19 ms twin printed a 2.0x
that was pure rounding).

THE `f64_sqrt` BUILTIN (wasm 0x9F, both compilers). boot: the opcode
enum, the writer's byte and name tables, the interpreter's goto table,
the checker's builtin resolution and the emitter arm. self: the WOp
variant with its encode/decode/name/wat arms, the interpreter arm, the
checker's mirror, and `lowintr`'s lowering. Safe to call, no `unsafe`
wrapper, no import. The n-body bench drops its 24 Newton-Raphson
iterations for the instruction — and the row's checksum now EQUALS
the twins' (147,502,321.568196, where it printed 147,110,302.452834):
the row was measuring the missing intrinsic as much as the compiler.
MEASURED: n-body 9.0x → 1.2x rust — the one row that now meets the
≤1.5x bar, ahead of V8's 39.7 ms at 28.2 ms.

THE STRUCTURED FRAMES (self backend). The dispatch tower was the
self-documented debt in irgen.rho's header: every edge paid an id
store, a branch to the dispatch head and a br_table. Two cuts: (1) a
block with a DFS back edge becomes a real wasm `loop` over its natural
loop closure — the latch's `br` re-enters the header directly, an
outer-loop `continue` rides that loop's label, and an irreducible CFG
still emits the plain tower; the branch depths are now derived from ONE
open-label stack instead of the hand-counted direct_depth/loop_depth
constants. (2) a region with no nested header and only forward edges
emits as plain nested `block`s, so the canonical while body stops
paying a br_table per iteration. MEASURED (self vs boot): the sum
fixture 25.4 → 3.6 ms (boot 1.8, 3.9x → 2.0x), the nested 3-level
fixture 16.6 → 1.4 ms (boot 1.0, 1.1x), the hot-loop fixture 224 → 55
ms (boot 20, 11x → 2.4x). battery_irgen gained the shape witness: a
while CFG's Loop range must hold a direct `br` and no `br_table`.

THE VEC GROWTH COPY (std). All three growth paths re-read `self.buf`'s
header on every copied cell (the borrow guard's load, blocked from
hoisting by the store into the fresh buffer) — one header read per
cell per doubling. They now ride ONE `Vec.grow_to(want, fill)` with the
base and length bound outside the loop, and `push` binds `n` once for
its bound test, its store index and its bump. MEASURED: 2M i64 pushes
85 → 43.9 ms (-48%), 200k x25 three-field records 284 → 224 ms,
short strings 322 → 264 ms. Routing push through the out-of-line
`ensure` was measured and REJECTED (+7% on the seated path for the
same growth cut). The tests pin the next_cap ladder at every arm
(0→4, doubling to 8192, then +half; 12290 pushes read back as i*3),
`reserve_exact` as a no-op at want == n and want == capacity, and the
managed-element table (a grown copy read after the source is released).

THE TABLE, re-measured (median 7, ms, both wasm columns carrying the
same optimizer): n-body 28.2 vs rust 23.6 (1.2x, V8 39.7); json 186.0
vs 27.3 (6.8x); hash walk 67.3 vs 19.5 (3.5x); text parse 94.5 vs
45.2 (2.1x). All four checksums agree with their twins.

Witnesses: suite 609/609 (the sqrt test file is the new row), selftest
2328/0, diffself 60/60 (the sqrt corpus case is the new one),
battery_wasm 16/16, battery_wasm_v2 12/12, battery_irgen 8/8,
battery_ckcache 18/18, battery_front 56/56, kernel_battery 2/2,
wasm-validate clean on both canaries and the generated modules, fmt
fixpoint on both compilers, INC_VTAG re-keyed
(4838944907654385906, 192 files). The boot canary is byte-identical
(5c9efdfb — the new op is reachable but seed.rho never calls it); the
self canary is recast (dab3aeca, 25888 B) because the emission law
changed.

### Session 150 — the json row and the hash walk: the std hot paths stop paying per-byte (2026-11-11)

The G1 table's two worst rows were std-internal, not compiler-internal.
Split fixtures found the seats: the json row was ~95% PARSER (a
2-record doc parsed 20k times: 176.8 ms), and inside a record the cost
was allocation-shaped — str_lit appended ONE HEAP STRING PER
CODEPOINT (out = out + cp_to_str(cp): three allocations per plain
byte, the quadratic-concat class), and value() tried the three
keyword prefixes with a SLICE COPY each (lit("null") sliced
src[at..at+4] — a string allocation per keyword per VALUE) before
the real arm ran. The hash walk's Map.put/get paid the Vec-growth
defect's twin: every self.state/self.keys index inside the probe
loop re-loaded the field through the handle plus the borrow-guard
load (three guard dances per probe step; 258 static guard loads in
the string-parse module alone).

FOUR CUTS, all std source, no compiler change. (1) str_lit: the
plain run — no escape, no malformed byte — answers as ONE SLICE of
the source; the first escape or bad byte switches to a ByteBuf that
flushes whole plain runs between events; ASCII rides one byte
compare and std.utf8 keeps the multi-byte validity law (cp_to_str
stays the re-encoding seat on the escape paths). (2) value()
dispatches on the FIRST BYTE (a new bytes_at compares keyword tails
in place — no slice); each position owns exactly one arm, so the
save/restore dance around str_lit/number retires. (3) The Parser
scans (ws/str_lit/number/hex4/bytes_at) ride LOCALS (src, n, at)
with the cursor written back at every exit — the same medicine the
Vec growth paths took; the error-position law holds (a refusal
leaves the cursor at the offending byte). (4) Map.put/get/remove/
rehash hoist the three slice handles to locals once per call (the
arrays are the same objects; writes through the locals land where
the field writes landed), and esc_into's ASCII arm pushes one byte
straight into the buffer (multi-byte still re-encodes through
cp_to_str so the output bytes cannot drift).

MEASURED (the harness's own median-7 table, same host as session
149's): the parse fixture 176.8 → 33.1 ms string-only (number-only
79.2 → 42.2), build+encode 64.7 → 46.2; THE JSON ROW 186.0 → 71.0 ms
(6.8x → 2.7x rust); THE HASH WALK 67.3 → 49.2 ms (3.5x → 2.6x).
The n-body and text-parse rows are untouched (textparse's own split:
build 32 ms, walk ~60 — a later cut's seat). The json checksum and
document length are BYTE-IDENTICAL to the pre-rewrite artifact
(959289.0 895295 — the encoder's bytes-out law is pinned by the
same-task guard), and double-builds stay byte-identical.

THE DECODE LAWS, pinned in a new suite file (tests/std/
json_decode_test.rho, the 610th row): the nine escapes byte-exact
in one string, the empty string, the surrogate PAIR, every unpaired
shape (high alone, low alone, high + non-low \u, high + backslash —
which REFUSES, the re-emitted escape eats the closer: proven
identical on the pre-rewrite std before pinning — high + plain
byte), malformed-UTF8 substitution advancing one byte, the control
byte and bad-escape and truncated-\u refusals, the keyword arms
including the near-misses (nulx/truk/fals/truex), one array mixing
the arms, and an escaped KEY found under its decoded bytes.

Witnesses: suite 610/610 (609 + the new file); selftest
2328/0; fmt fixpoint on all three touched rho files (fmt's own
canonicalization embeds a raw 0x01 for \x01 and lowercases \xff —
value-preserving, the suite green through it); wasm-validate clean;
determinism double-build byte-identical; no compiler file touched,
so the canaries and the parity legs are out of scope by
construction.

### Session 150, cut 2 — lines() stops rebuilding the span vector on newline-terminated text (2026-11-11)

The text-parse row's walk split three ways (build 32 ms, lines+
split ~32, parse+slices ~25), and inside the lines share sat a
plain waste: on a newline-terminated source — the only shape the
row exercises — lines() POPULATED A FRESH VECTOR with every span
(from split_byte's answer) just to drop the one trailing empty
piece. The fix is one pop: the tail piece comes off the splitter's
own vector, no second vector exists, and the no-trailing-newline
path is untouched. MEASURED: textparse 88.9 → 79.8 ms (2.0x → 1.8x
rust); the checksum and the fmt golden unchanged.

THE HEAP PIN re-seated: text_test's `// probe: heap` golden moved
89280 → 89344 — the bump is a high-water word and the allocation
ORDER changed (one vector fewer, and a later same-class request
now rides a fresh bump where the old path's second vector had
eaten a free-list hit), so the delta is +64, not −class. The span
law the row pins (no substring per piece) is untouched; the
absolute number is the watermark, re-read with a scratch-widened
test runner (REASON_CAP/120-char got print, both reverted before
this commit — boot's source is byte-identical to the last
commit's).

Witnesses: suite 610/610, fmt fixpoint on both touched files,
wasm-validate, double-build byte-identical, bench checksum
20099800000 200000 unchanged.

### Session 150, cut 3 — E1's clock seat attempted whole and reverted clean: the raw-svc mystery on the mac road, registered (2026-11-11)

The time.now cell flew through the full seat pattern — the std
anchor (native_clock_get through clock_time_get on the wasm
road), the lowcall interception on every native road, the
arm64/amd64 rt emitters with xnu's number table (darwin's arm64
table carries NO clock_gettime — SDK syscall.h proves it — so
the darwin lane rode gettimeofday 116 with an in-seat usec→nanos
scale; linux-arm64 keeps asm-generic 113; amd64 228), the
ExecRow field, the allow-lists' twins, and the wants scan/push
in both par and the driver — with the E2E fixture native115 (the
shim's pinned line, the mac exec's monotone/sanity-window/
subsec-range/calendar-round-trip invariants).

THE WALL, met at the mac exec and chased to its root without
resolution: inside the native child, the raw svc (lldb-verified:
x0 = the caller's full 3GiB-region cell, x1 = 0, x16 =
0x02000074, the instruction stepped) answers rc=0 with a FIRST
lane advancing at exactly 1e6/s — a µs-rate counter ≈359 days
deep, NOT wall time — while the SECOND lane carries true wall
usecs (so the seat's own scale pass produced wall-correct
nanos). The SAME raw svc in a plain C process answers true wall
(secs, usecs) into heap and mmap'd cells; libc's syscall() shim
agrees with those, not with the child. Stack- and static-cell C
probes SEGV where heap cells answer. The behavior is
address-region-shaped and mechanism-unidentified: no dtrace on
this SIP host, and arm64 ld refuses -no_pie, so both live-debug
lanes are closed. Every remaining E1 mac seat (fd_stat,
fd_size, poll_read, the fs family) writes structs into the same
child memory through the same instruction — the row is blocked
on this root, registered in the phase file's E1 row, and the
seat is REVERTED CLEAN (the tree byte-identical to cut 2's;
suite 610/610 re-verified on the reverted tree). The linux
lanes' seats (real asm-generic numbers) can land whole once the
pending linux box seats their E2E.

### Session 150, cut 4 — D1 opens docs-first: §32, the whole dyn law (2026-11-11)

With E1's mac lane blocked at the kernel wall, the register's own
order takes over: D1 (`dyn Trait` + the named-argument seat),
docs-first as the row itself demands. type-system.md §32 carries
the complete law settled before any compiler line: the
representation (a compiler-materialized PAIR — vtable reference,
object reference; the VTABLE a per-(trait, type) record of
plain fn values in trait declaration order — fn values exist
since the closure work, so NO new runtime, no raw pointers, and
the pair's death releases the object so Drop fires as any field
release would), the coercion law (annotation-driven ONLY — no
silent widening; a let without the dyn annotation keeps the
concrete type), the object-safety TABLE (receiver self/mut self,
no Self in signatures, no method gparams, every seat pinned by
the bracket, operator traits NEVER dyn-able — their calls route
by operator syntax against static types), the never-list
additions (dyn values never ==/hash/print, no impl can target a
compiler pair), §32.4's named-argument seat (Name = Ty exists
ONLY inside a dyn bracket — §9.1's registered law, executed),
§32.5's T1 REVISION (call_indirect's lanes enumerated: kernel
dispatch OR a dyn vtable call derived from the pair — never user
data; the white-box row re-pins at emit), and §32.6's roads
clause (same vtable, same pair, byte law, the heterogeneous
Vec[dyn Draw] fixture as acceptance). The runtime-inspection
half this language never had stays never: no downcast, no
type_name, no is — written INTO the law, not left implicit.

The syntax seat needed no change — §9.1 registered the surface
at the window's open (syntax.md 924–926); the grammar rides §32.
W.T1's landed row carries the dated revision pointer; D1's row
carries the docs-landed note. Witness: spec/type-system.md 1,736
lines (under the 2,000 cap), the structural guard's own laws
respected (unique headings, one live log file).

### Session 150, cut 5 — D1's parse slice lands on BOTH compilers: the dyn grammar, the renderings, and the named refusals (2026-11-11)

§32's grammar seats whole, both compilers one commit. BOOT: the
TY_DYN kind (trait name + the bracket's named pins, a DynPin row),
the parse arm ('dyn' then the trait, the bracket's Name = Ty list
with the trailing comma; the empty bracket refuses by name — it
pins nothing), ty_fmt/ty_eq/ty_has_tvar arms (Eq is structural:
same trait, same pin names in order, same pin annotations), the
fmt spelling (the named-argument list is the only one in the
language), and the CHECK-CUT REFUSAL in BOTH annotation walkers
(check.c's decl walker and check_stmt.c's body walker — the
first probe hit only the body-side mismatch until the second
walker got its arm): "dyn types ride the D1 check cut", plus §31
C-shape table's "a dyn pair is a compiler-materialized object".

SELF: the Ty.Dyn variant (pins as a tuple slice built on Vec),
render/same arms, the byte-identical parse arm (all four error
texts compared live against boot's through rho-self run), the
ty_validate refusal (boot's twin text), and the three Ty codecs
(lay_ser, irser_codec, ckcache) refusing loudly — rho's
exhaustive-match law named every one of them at the build, the
never-serializes pattern (§30.4's own) applied.

Four diag fixtures pin the surface: the check-cut refusal (the
full trait + impl context), the missing trait name, the empty
bracket, and the missing '=' in a pin. The fmt round-trip keeps
every spelling byte-exact (the bare form, the multi-pin list,
params and returns). Witnesses: suite 614/614 (the four fixtures
are the new rows), selftest 2328/0, tokparity 298/298, astparity
303/303, typarity 217/217, the boot canary BYTE-IDENTICAL (the
parse arm is reachable but seed.rho carries no dyn), INC_VTAG
re-keyed (11506844792659207673). The check cut (trait resolution,
the object-safety table, the coercion, the pair/vtable emit)
rides the next slices under the open row.

### Session 150, cut 6 — D1's check cut attempted whole, one seam found, reverted clean (2026-11-11)

The check cut flew end to end on BOOT: the object-safety validator
(check2.c, one law seat called from both annotation walkers), the
annotation-driven pair coercion at both let sites (a struct with a
visible impl coerces; the pair materializes at the site), the dyn
method typing against the trait's own declaration (arity, param
types, and the bracket's SEAT SUBSTITUTION — dyn
Iterator[Item = i32].next answers Option[i32]), and the named emit
refusals (a dyn VALUE at the lane-sizing seat, a dyn CALL at the
call-resolution seat — found via a real segfault, fixed by the
node-kind guard). SELF's twins flew with it — the validator in
audit.rho (text-for-text), dyn_coercible, the let consult, the
method arm — and then the roads DISAGREED at one seam: `let d: dyn
Draw = Sq{..}; d.draw()` CHECKS clean on both, REFUSES at emit on
boot, and on self the lower resolved the impl STATICALLY and RAN
it (printing the concrete answer — a silent miscompile against
§32's law, and a cross-compiler divergence). The instrumented gate
proved the receiver types as the CONCRETE struct at self's lower:
the coerced let's local row answers the initializer's type there,
not the annotation's — the self local-row law behind that seam is
the check cut's own next slice (the row the lower's expr_ty reads
differs from the checker's declare at one want-driven retype).
Per the no-partial-landing law the WHOLE cut reverted byte-clean
to cut 5's parse-slice state; the row carries the finding.
Witnesses on the reverted tree: suite 614/614, selftest 2328/0.
