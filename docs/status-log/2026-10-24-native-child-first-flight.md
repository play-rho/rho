# Status log — 2026-11-19 … the native close (live)

**LIVE** — session 173 and later land here, NEWEST ENTRY FIRST (the
index's law: new entries go just under the `---`, at the top of the
entry block). Sessions 161–172 moved verbatim to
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

### Session 181 (2026-11-21): THE SANITIZER ROW — the design doc's item 6 lands, and its first flight heals a real ABI defect; D2 CLOSED WHOLE

The day opened as G6 prep: the docs tail committed (the 0.4.0
RELEASE.md rewrite, the syntax register synced to the landed
truth, the cli golden re-pinned, the port map regenerated), then
the file-size law's one standing violation — iselh_sel.rho at
2,014 — repaid by THE ENTRY CUT: the entry-stub family moved
VERBATIM to iselh_entry.rho (301 lines; the pm_* seam was
measured and rejected — iselh_sel's vmove twins call into it, a
use cycle), the seed canary byte-identical, battery_macho 32/32.

Then the G6 tail-zero audit walked the checklist and found the
design doc's item 6 — "cross-check C layout and callbacks with
sanitizers where the host toolchain provides them" — never
landed. THE ROW: both standing consumers (the plain export lane
and the callback lane) re-compiled under ASan+UBSan and run
against the same artifacts (the dylib smoke's new leg 9; UBSan
unrecoverable so a row fails, not prints; detect_leaks=0 — leak
attribution across an uninstrumented dylib is not this row's
law). THE FIRST FLIGHT WENT RED — and the red was REAL: the
callback consumer sorted nothing under ASan.

THE BISECT LADDER (all reproducible, no sanitizer needed at the
bottom): the plain lane clean under ASan; UBSan clean on both
lanes; a pure-C control dylib clean (not an ASan artifact); the
window-free comparator clean; a plain internal call clean;
Vec.default alone sufficient — the allocator path is the
carrier. THE ROOT CAUSE, measured by a C harness that reads the
callee-saved file across one comparator call: the dylib thunk
parked x27/x30 alone, but the module's kernel bodies treat
x19-x28 as the runtime window's own file (the exec roads'
callee-saved base law, where rho owns the process whole) — the
comparator burned x19/x20 without saving them (x19 became
window+0x10548). A plain C host that keeps no callee-saved state
across the call never noticed; an ASan host does. The day's
second symptom — a %p variadic call crashing inside libSystem —
was the SAME defect (printf's internals ride x19/x20), proved by
its disappearance after the heal.

THE HEAL: the thunk parks the COMPLETE AAPCS64 callee-saved set
(x19-x28, x30 beside xzr, d8-d15) — ten stp pairs, rows 44 ->
116 bytes, both arm64 dylib roads (mac + the ELF .so lane, one
band builder). The fix's own two flight finds, each healed the
moment the disassembler answered: the cbz's cold-lane distance
(16 -> 52) and the unpark's mirror order (x30's pair pops
BEFORE x27's — the park pushed it after). THE OPEN TWIN: the
amd64 .so thunk is a pure tail-jump that burns nothing itself;
whether the amd64 isel's kernel bodies keep the SysV callee-saved
discipline is the standing question (registered in the D2f
record; its verification rides the docker legs).

Witnesses: the register harness clean across the file, the ASan
callback lane sorted, the full mac dylib smoke green through leg
9, the docker dlnx smoke green on both ELF roads (the .so lane's
thunks + callbacks under musl), battery_macho_dylib 10/10,
battery_macho 32/32, the seed canary byte-identical (the wasm
road never reads the band), fmt fixpoint. D2 and W.ffi-native
CLOSED WHOLE; G6 is the register's last open row.

### Session 180c (2026-11-21): THE MAC SYSTEM-DYLIB ROW — the by-name fallback, libSystem generalized to a named cache-only library

The D2 register's last open D2 surface (the mac road's libz
dep). THE LAW: modern macOS seats its system libraries in the
dyld shared cache alone — /usr/lib/libz.1.dylib has NO on-disk
file (a dangling symlink), so the trie-reading --dylib row
cannot apply; but libSystem's own bind is ALREADY a by-name
fallback with no probe (the implicit last ordinal answers every
unowned extern "C" symbol — a miss dies at dyld load). The
--system-dylib=<load-path> row GENERALIZES that fallback to a
NAMED library: an LC_LOAD_DYLIB row for the path verbatim
(before libSystem's own), every extern no earlier --dylib row
owns binds at its ordinal, NO file read (deterministic,
cache-friendly); the miss story is dyld's own load refusal —
identical to a misspelled libSystem symbol today. THE
THREADING: build_native_os_dl_s (the 8-arg shape keeps its
standing — 34 callers untouched; the 2-twin wrappers carry the
named rows), the dyl_rows seat claims the unowned wants per
named row in order, the SYSTEMDYN selfcli row (the wrapper's
arm + boot's own --system-dylib flag threading the delegation;
the wasm and ELF lanes refuse the row by name at BOTH doors).
Witnesses: the dylib smoke's leg 8 (the standing libz vertical
proof — native150's 300-byte pattern through compress2/
uncompress — on the MAC HOST, rc=0, plus the amd64 lane's named
refusal), battery_macho_dylib 10/10 (the system-dylib row: the
named path rides before libSystem's in the image, the build
deterministic, the ELF refusal by name). With it D2's
registered surface is WHOLE — G6 (the release cut) is the
register's last open row.

### Session 180b (2026-11-21): THE DYLIB-CALLBACK ROW — fn_sym through the export-thunk machinery (the driver IR scan + the band's callback thunks + the mint re-point)

The D2 row's first open tail after D2e closed. THE SEAT: the
dylib road's fn_sym mint no longer refuses — the DRIVER'S IR
SCAN collects every SymAddr mint (first-seen, deduped) and the
BAND BUILDER seats a CALLBACK THUNK per minted fn (the export
band's own 44/23-byte shape — the park + the base-cell reload
+ the bl — appended after the export rows, its marker rows
riding the same channel; a name an export row already owns
rides that row's thunk, no duplicate bytes; the fn's own symtab
row keeps its body offset — the backtrace's names stand).
THE MINT RE-POINT: the isel emitted the mint's far-pair
against the fn's LABEL (the band's base is unknown at isel
time); the builder alone knows both offsets, so the re-point
rides beside the band — a byte scan matching the mac
ADRP+ADD far pair, the ELF road's single ADR (its ±1MiB law
refuses by name), and the amd64 lea r10 rel32, each by opcode
mask plus the EXACT resolved target (walker fills and fn-value
seats never collide). THE EXPORT SIGNATURE SEAT widened: ptr[T]
params now export — the driver checks each export against the
CHECK graph's c_lane_seat_ok (the managed struct still refuses
by name, the same text; the IR lane alone cannot tell a ptr
from a struct reference — both seat Ref), the C header
spelling "void *" and the Rust twin "*mut core::ffi::c_void";
the macho writer's pairing check relaxed to two-per-thunk
(every export's pair present, the count even). FLIGHT FINDS:
rho big literals default to i32 and truncate silently in
bit-mask contexts (the anchors `as i64` on every 2^31+
constant), and two hand-computed decimal masks were wrong by
0x300/0x7C00 — the diagnostic method (a standalone probe
feeding the helper the flight's exact bytes) settled it in
minutes. Witnesses: native152 (the exported rho_sort hands its
window-TOUCHING comparator — a Vec allocation per comparison —
to libc qsort through fn_sym INSIDE the dylib; a mint that
skipped the thunk dies in C's entry), the smoke's leg 7 (the
C consumer asserts the exact sorted bytes on the mac host),
battery_macho_dylib 9/9 (the mint re-point's three ISA shapes
on synthetic bytes — the patch lands on the exact-target pair,
never a decoy; the ADR's range refusal; the two-per-thunk
re-pin), battery_elf_dyn green. D2's remaining surface: the
mac-system-dylib row, then G6.

THE SIZE LAW'S REPAYMENT rode the same hour: native_dl.rho
(2,007 at HEAD, 2,179 after the row) split along its one real
seam — the two ELF roads (the .so artifact + the exec/static
roads, amd64 and arm64-linux whole branches) moved VERBATIM to
driver/native_so.rho as build_elf_amd64/build_elf_arm64 (a pure
move: every outer local the bodies read is the fn's own
parameter under the same name; the mac road and the shared
preamble stay), native_dl at 1,802. The same commit seats the
empty-install_name guard at the beside twin's own door (a
battery row's first successful .so callback build had written
./.h ./.pc ./.rs at the tree root — the row's install_name was
the empty string inherited from the refusal-era pin; the
battery row now names /tmp/zz_cb149.so).



### Session 180 (2026-11-21): D2e CUT 3's LOCKING HALF — THE .pc-LOCKING ARC (rho.toml's [native] rows, rho.lock's [[native]] rows, the hermetic digest law; D2e CLOSED)

The register's last open D2e tail: the lockfile's native rows +
rho-pkg's consumption of the .pc row. THE MANIFEST: rho.toml's
`[native]` section — `name = { dylib = "path" }` (the library
file itself; system libraries referenced in place, never
vendored or fetched — the no-network law) or `name = { pc =
"path.pc" }` (rho's generated metadata from cut 1: THE SONAME
ROW DERIVES the library beside the .pc — the --dylib
derivation); sorted-by-name law, eight named refusal rows
(unknown key, both dylib+pc, no source, illegal name, std,
duplicate, a dep table in [native], a native table in [deps]).
THE LOCK: `rho pkg lock` writes `[[native]]` rows — name,
source as written (dylib:/pc:), soname (through the .pc when
the row rides one), sha256 over the CONTENT bytes (the `shasum
-a 256` shape — cross-checked against the system tool in the
test), size — deterministic, the digest moves with the
content. THE BUILD: `rho pkg build --target=native-*` resolves
the manifest rows (absolute, realpath'd; a CLI --dylib row
wins the dedup) and threads them through boot's delegation —
boot's OWN `--dylib=` flag lands with this cut (repeatable,
order-kept, forwarded as DYLIB rows on the selfcli channel;
refused by name on the wasm road and every non-build verb).
THE HERMETIC LAW: every locked [[native]] row re-resolves and
re-hashes at build time — a moved, changed, or lying library
refuses by name (exit 2, "digest mismatch"); a [native]-row
manifest on a wasm-target build refuses ("rides
--target=native-*"); the package discipline never mistakes a
[[native]] row for a package (the vendor/ law keeps its own
blocks).

TWO LATENT DEFECTS the leg's first flights healed (both
pre-existing, both exposed by the FIRST link-time exec consumer
of a rho-built dylib — no E2E had ever ridden that road):
(1) THE READER'S LAZY-PAIR READ — dylib_row's LC_DYLD_INFO_ONLY
branch read the trie at +32/+36, the LAZY-BIND pair; the export
pair rides at +40/+44. Every earlier E2E read clang-built
libraries (which carry the modern LC_DYLD_EXPORTS_TRIE at
+8/+12 — the correct other branch) and the battery's synthetic
fixture rode the same modern branch, so the classical branch
answered an EMPTY export set, every symbol fell to libSystem,
and dyld died "Symbol not found" at exec. Healed + pinned (a
battery fixture whose lazy pair deliberately names garbage, the
trie at the export pair). (2) THE WIDE-WINDOW LAW — the mac
exec's window establish maps 4GiB+1KiB hintless and aligns x27
UP to the next 4GiB line; once a rho dylib's own window rides
the process the kernel's hintless placement stops landing
aligned (measured live: 0x404000000, an 0xFC000000 align-up
distance) and the pool write [x27+0x7F000000] fell OUTSIDE the
mapping — SIGSEGV at startup. The --dylib-carrying exec (and
the mac dylib initializer, its own second-dylib future) now
maps the WIDE 8GiB+1KiB window (every possible align-up
distance plus the window's 2GiB span fits); the plain exec's
bytes are UNCHANGED (the law's top half rides the caller's
flag — mn_window_establish's third parameter).

Witnesses: pkgtest's native_manifest + native_lock_rows +
native_build_rows (round-trip, the sorted law, the refusals,
the system-sha256 cross-check, determinism, the CLI laws —
selftest 2,551 green), the battery's lazy-pair fixture row, the
dylib smoke's leg 6 (the mac117 artifact's own .pc consumed by
a package through `rho pkg build`, the exec answering "pkg lock
ok", the corrupted library refusing the next build by name).
D2e CLOSED whole (cuts 1-3); D2's remaining surface: the
dylib-callback row + the mac-system-dylib row, then G6.



W.0.4.0h CLOSED first (row 7's executable C-ownership/callback
pin rode the callback seat's fixture — the decision table's
last open evidence cell). Then the C lane's first REAL library:
zlib. THE READER'S NEW BAND: alpine's libz ships DT_GNU_HASH
ALONE — the dep reader's want-coverage walk knew only the SysV
DT_HASH nchain seat and answered "carries no export table";
the reader now performs the GNU lookup itself (the name's
5381/33 hash, the bucket word, the chain walk to the low-bit
terminator, full names compared — the hash alone is not
identity). THE CONSUMER: `--dylib=<path-to-libz>` — the build
reads the SONAME (libz.so.1) + verifies the wants against the
GNU table, the runtime binds DT_NEEDED from the container; the
fixture compresses a 300-byte pattern through `compress2` and
decompresses it back through `uncompress` (the uLongf*
out-params a byte buffer reinterpreted as ptr[u64], the read
through intrinsics.core.load), byte-compared, rc=0 on BOTH ELF
roads under docker. FLIGHT FINDS: the first arity (compress2
takes FIVE args — level; a garbage x4 answered Z_STREAM_ERROR
rc=1, the fixture's own catch), and the mac row's boundary
(zlib is NOT in libSystem's public surface on modern macOS —
REGISTERED as the mac system-dylib dep row, its own later
cut). Witnesses: the smoke's n150 legs (libz extracted from
each road's container at smoke time), the battery's synthetic
  GNU-hash fixture (the hit, the named miss, the SONAME, the
  consumer image's DT_NEEDED string — hermetic, no docker at
  test time), battery_elf_dyn whole green.

THE SIZE LAW'S SECOND REPAYMENT (the same session): the cut's
own additions pushed elf.rho (2053) and driver/native_dl.rho
(2026) OVER the 2000-line hard cap — the .so DEPENDENCY READER
family (the so_* walk, D2f cut 1's GNU lookup, the
elf_needed_sos resolution) moved VERBATIM to
`backends/native/elf_dep.rho` (250 lines) along the reader/
writer seam (the family reads OTHER .so's; elf.rho keeps the
writer's own image machinery), the facade's re-exports carry
the public surface unchanged (so_sonames_of, elf_needed_sos
now pub through backends.native). elf.rho 1838, native_dl.rho
1999; the whole tree under the cap again (swept); battery_
elf_dyn 16/16 green through the move.

D2d's MAC VARIADIC ROW LANDED (the session's fourth arc): the
last named refusal of the C lane retired. THE EMPIRICAL LAW
(clang -S, both sides): the callee reads EVERY va arg from the
CALLER's stack save area (no register saves in its prologue at
all) — named args ride the ordinary PCS windows, each extra an
8-byte [sp] slot, ONE CONTIGUOUS band with any register-
overflow named args. THE SEATING IS THE EXISTING MACHINERY:
the call window's wslot band already builds exactly that shape
for overflow args — `ffi_va_named_of` counts the named runes
and the walk routes every extra to the band (floats through
the band's wfp channel); the precheck's named refusal retired.
METHOD NOTES from the row's flight: (1) a child killed
mid-write can leave a CORRUPT ckcache record whose later read
fails as "source is not valid UTF-8" — purge build/ck when a
test child dies strangely; (2) the byte pins read the LITTLE-
ENDIAN word in the stream (str x11,[sp] = EB 03 00 F9, not F9
00 03 EB); (3) the battery row pins through the DIRECT isel
(isel_one_mac_arm64, hand-built IR, a stub label seated at
offset 0 — the caller-side band alone, the stub band is the
writer's own layer). Witnesses: the mac host E2E (native148,
printf's mixed tails byte-identical to the ELF roads, rc=0),
battery_macho's direct-isel row (sub sp,#16 + str x11,[sp]),
the smoke's mac leg flipped from the refusal grep to the full
expected output.

D2e CUT 1 — LINK METADATA (the fifth arc): the `<stem>.pc`
twin rides beside every generated header (dylib_header_beside's
own call — the soname, the byte-sorted exports, the toolchain
version; the empty-install-name road keeps the whole name —
the mac default artifacts). The battery pins the generator
pure (both stem laws); the smoke's dlnx legs assert the file
beside the docker artifacts. rho-pkg's manifest consumption
registers under cut 3's locking arc.

THE SMOKE'S OWN CATCHES (the seventh arc, the full dylib smoke
re-flight after the cut-2 edits): (1) LD's SECOND stricter law
— the exports TRIE must sit 8-ALIGNED in the linkedit
("mis-aligned LINKEDIT content 'exports trie'"; the install
name's length shifts the strtab and with it the whole chain —
the seats now pad to 8, the gap bytes zero); (2) a regression
the smoke caught the minute it flew — the beside-seat refactor
DROPPED the .h write (the .pc/.rs landed, the header did not);
restored, and (3) the mac120 inspection's asserts had
hardcoded the CANONICAL-path geometry (exactly 3 pad bytes) —
the law is the guard's own (band 4-aligned, zero pads, <4);
relaxed to it. battery_macho_dylib's chain pin moved to the
alignment law with the seats (trie after bind, pad < 8,
8-aligned).

D2e CUT 2 — THE RUST BINDING TWIN (the sixth arc): the
<stem>.rs module rides beside the .h/.pc (one beside-seat
call): the #[link] extern "C" block, the link name from the
.pc's own name row, the IR's Rust type map (params ride `_`).
FLIGHT FIND: the interpreter's stack depth — the first cut of
the generator nested the prototype walk inline and the deep
block nesting overflowed the wasm stack at run; the shallow
pair (the per-export prototype its own fn) fixed it — a law
worth remembering for the generators to come. The consumer
proof rides the dylib smoke's leg 4b (include!'d, compiled,
run: "generated binding ok"); the battery pins the generator
pure.

D2f CUT 2 — THE RUST CONSUMER (the same session's third arc):
the vertical proof's fourth row — the same dylib the C
consumer dlopens, LINKED through Rust's ordinary C path
(#[link] extern "C" + rustc -L/-l). THE ROW'S FIND: LD is
STRICTER than dyld — the artifact's LC_FUNCTION_STARTS blob
sat outside the __LINKEDIT segment (the module's le_off, before
the dylib road's data page moved the segment start) and dyld's
dlopen accepted what LD refused ("LINKEDIT overlap of start of
LINKEDIT and function starts"). The seat now rides at
symoff - 8 on EVERY road — the exec roads' bytes unchanged
(battery_macho's 31 byte-pin rows green), the containment law
pinned in battery_macho_dylib's own row. Witnesses: the smoke's
leg 4b (rustc compiles tests/ir/native117_consumer.rs against
the artifact, "rust consumer ok" rc=0), battery_macho_dylib
whole.

### Session 178 (2026-11-21): D2d CUT 3 — THE CALLBACK SEAT (fn_sym, the callee-saved base law, qsort into rho on all three roads)

Docs-first registered and LANDED whole in one session. THE
SEAT: `intrinsics.native.fn_sym(f)` (the `data_ptr` twin) — ONE
argument, a bare fn path to a plain top-level fn whose params
and result are all C-lane scalars; the result `ptr[u8]` is the
fn's OWN CODE ADDRESS, crossed to C as any pointer. THE
CALLEE-SAVED BASE LAW (why the exec roads need no thunk): arm64
pins the runtime window base in x27 at startup and x19-x28 are
callee-saved by the PCS — the C chain (qsort into the
comparator) preserves the rho caller's x27 whole; amd64 keeps
no base register. THE FLIGHT'S FIND (the crash that shaped the
design): the first cut lowered fn_sym onto the FN-VALUE seat
(`FnRef`) — and the native tramp pass rewrites EVERY FnRef onto
a `k.fnt$` trampoline whose param 0 is the capture box
(CallFn's own ABI) — qsort's comparator received the box-shifted
args and died reading [x1]=4. THE CURE: a distinct IR op,
`SymAddr(string)` — the tramp pass never touches it, both isels
emit the plain entry (amd64 the rip-relative lea 4C 8D 15;
arm64 the walker fill's own ADRP+ADD far pair on mac, ADR on
linux), and the op is its own LIVE EDGE in every reach walk
(the dl driver's BFS, par_main's edge walk, inc_edges_of — THE
PRUNING LAW: the fn is never CALLED from rho, the mint alone
keeps it on the module's fn surface). The wasm road refuses the
whole native table (the §19.2 law, boot's twin refusal name in
the closed set); the DYLIB-ARTIFACT road refuses by name at the
lower (the new `Ck.dl_build` flag, set beside the road flag — a
dylib's C caller crosses through the export thunks, its own
later row); the arg and signature refusals seat at check (a
non-fn argument; a fn whose params/result do not cross as C
scalars). Witnesses: the mac road E2E (codesign'd exec, rc=0 —
qsort sorted [42,7,99,1,20] through the rho comparator), BOTH
ELF roads under docker alpine (rc=0 each, rho-self builds), the
battery's two rows (the ldrsw pair pins THE PRUNING LAW — the
comparator rides the image; the lea byte pin; determinism
byte-equal; the three refusals by name), the smoke's dlnx leg
grows the n149 rows. Boot's side: the wasm-road refusal name
(`fn_sym` joins the closed native set); the grammar stays
closed (the intrinsic window is the seat).

### Session 177 (2026-11-21): THE SIZE LAW'S REPAYMENT — check_call.c at the cap, the intrinsics TU split (a pure move)

The cut-5 review's close found `boot/src/check_call.c` at
EXACTLY the file-size law's 2000-line cap — zero headroom, one
row from red. THE SPLIT: the intrinsics table's checker seats
(W.R11, §19.1/§19.2 — the parse-shape decoder `ck_intr_parts`,
the id table, the arity/typing walk `ck_intrinsic`, ~360 lines)
moved VERBATIM to `boot/src/check_intr.c`; the two entry points
dropped `static` and ride `check_i.h` (the check*.c family's
own internals header, the check_reprc.c precedent's seat);
`ck_call`'s dispatch (`if (ck_is_intrinsic_call(e))`) is the
unchanged seam. check_call.c 2000 → 1639; the moved bytes
extracted by line-range and re-attached untouched (the two
de-static'ed signatures the only edits). Witnesses: boot
selftest 2473/0 at the full count (the suite's dir-mode rows
skip under concurrent battery load — a count-varying face of
the lock law registered below), and the standing battery set
re-green through the split's commit parent. METHOD NOTE (the
selftest count's own law): `rho --selftest`'s tests/-tree
suite counts vary with concurrent `rho test` load — 2347 seen
while batteries ran, 2473 idle, twice-stable — the skipped
suite reports as absent, never as passed; a candidate row for
the runner's own sweep (make the skip VISIBLE).

THE SAME FAMILY'S SECOND SWEEP (the registered edge, closed in
the same session): a test name carrying specials broke THREE
more raw seats beyond the runner's collector. THE AUDIT: the
PARSERS were already correct (both take the T_STRING token's
decoded value; boot now also keeps the triple form on the node
— TestNode.triple, self's n.triple twin — so fmt's replay law
holds); the AST DUMPS were already escaped (o_string_lit /
ast_escape); the TYPES DUMPS printed the name raw (boot
types_decl's ND_TEST, self dump_types_decl_ck — both now ride
the escaped literal); and FMT's test-decl print was a
boot/SELF DIVERGENCE — self's TestDecl arm already printed
f_string_lit (triple replay included) while boot printed the
raw bytes, so any name with a quote or control byte produced
output that did not re-parse (the fixture's first fmt flight
caught it live). Both printers now agree, probe-pinned
byte-identical over the fixture. Pins: tests/lang/
dump_esc_test.rho (a committed fixture whose name carries a
quote and a real 0x1f byte — it rides the runner's collection
AND the suites' dir walk), dumptest's types_escape_test_name
(the \x1F-uppercase dump law), battery_front's types-dump row
(the self twin). Witnesses: boot selftest 2475/0, battery_front
59/59.

### Session 176 (2026-11-21): D2-LNX CUT 5 — THE C VARIADIC TAIL (the `...` annotation, the AL law, both ELF roads green)

The cut ladder's last registered row. The extern "C"
annotation's LAST parameter is now `...` (`extern "C" "printf"
: fn(ptr[u8], ...) -> i32;`), the call site passes any number
of extras — each a C scalar by the same whitelist — and the
extras ride the platform's own variadic classification.
THE PROBE LADDER first (the ABI is empirical, never recalled):
aarch64-linux gcc passes variadic args through the FULL normal
PCS classification (ints the gr sequence, doubles the vr
sequence, overflow the stack — one unified walk over named +
unnamed), x86-64 does the same SysV seating PLUS AL = the count
of vector registers used, and DARWIN arm64 STACKS the tail
(clang probe: named in registers, every extra at [sp]) — the
mac road therefore refuses the tail BY NAME (its own later
row). LAWS SEATED: the grammar's trailing `...` parses in fn
types (Ty.Variad / TY_VARIAD, the marker param), every seat
except the extern "C" annotation's last parameter refuses it
by name at check (both compilers — the annotation walk's Fn
arm), the extras lower bare (no want) with the key's 'V' rune
carrying the tail (ext_key's ty_lane_rune; the wasm road's key
parser refuses the rune loudly), and the amd64 emit seats THE
AL LAW (mov al,imm8 after the window stores, immediately
before the E8 — the count of xmm seats, capped at 8; arm64
needs NOTHING: the unified classes ARE the call path's own
seating). THE FLIGHT'S FINDS: (1) libc stdio on the raw-exit
road drops buffered bytes — the C `_exit` twin, proven by a
gcc-compiled C probe that drops byte-identically (NOT a rho
defect; the fixture's fflush(0) is the deterministic tail —
fflush(NULL) rides a usize seat); (2) a bare `fflush()` passed
GARBAGE in the argument register — the crash taught the
usize-seat form; (3) the coverage sweep's catch: the wasm road
refused an extern "C" DECL only at the CALL in self (boot
refuses at the decl) — the decl-level door now seats the named
refusal in build_wasm_g (an UNCALLED extern refuses too, the
boot/self divergence healed); (4) the module-scope extern name
SHADOWS the prelude's printf for the whole file — the
fixture's diagnostics ride eprintf. Witnesses: battery_elf_dyn
11/11 (the cut-5 row: the AL bytes B0 00/B0 01 beside their
E8s, the double's movk+fmov d0 seat, determinism, the mac
refusal, the wasm decl refusal), the smoke's dlnx n148 legs
(printf's "ints 41 1 84" + "mix 7 2.500000 tail" + rc=0 under
docker on BOTH ELF roads, the return counts 13/20 the
in-program witness, the mac refusal grep), battery_native
36/36, battery_macho_dylib 6/6, battery_front 57/57, the fmt
fixpoint clean. ALSO HEALED: battery_native_v7's STANDING RED
(0/5 at HEAD — session 175's dlinit split added the `dlinit:
i32` flag to isel_module_rt_wpg_amd64[_s]d and never re-pinned
the row's two call sites; the re-pin rides this commit, 5/5
green — the no-leftovers law repaid). D2-LNX's registered
ladder is now WHOLE (cuts 1-5); D2's own open surface beyond
the mac variadic row rides D2d/D2e/D2f.

The polish flight (the same day, the pre-commit review's
catches — two defects the cut's own tree pass exposed):

(1) THE CONTROL-BYTE ESCAPE LAW, both printers. The cut's
fmt pass over the tree put a RAW 0x7f (and 0x02/0x01) into
battery_elf_dyn's refusal fixture — both fmt printers emitted
1..0x1f/0x7f string bytes verbatim, source-hygiene-hostile and
diff-hostile. Both f_string_lit seats (boot fmt.c, self
fmt/lib.rho) now print \xHH for every control byte (the named
\n\t\r and the \x00 seats keep their own forms; well-formed
UTF-8 still rides verbatim); the two printers stay byte-for-
byte twins, probe-pinned. Four tree files re-fmted to the
escaped spellings (battery_elf_dyn's `\x7fELF\x02\x01`
restored; ckcache/syms/json_decode_test's raw `^A`/`^_`
separator literals healed). Pins: boot's control_byte_law
(fmttest) + battery_front's escape-law row (round-trip AND a
no-raw-byte sweep over the output). (2) THE TEST RUNNER'S
BLOCK-NAME DECODE. The collector's raw-text scan took the
SOURCE spelling of a block's name while the child compares
the PARSED value — any name carrying an escape (`\\xHH`,
`\"`) died as "test block '…' not found" for a block the
file plainly carries, and the strchr end-quote walk truncated
at a name's escaped quote. The lookup name now decodes
through the lexer itself (lex_normalize + lex over the quoted
literal — ONE seat of the escape law, no mirror), the
end-quote walk honors backslash pairs, the display name keeps
the raw spelling; testruntest's block_name_escapes_resolve
pins both shapes. REGISTERED (a latent edge, no fixture
triggers it today): the AST dump printers render test names
raw — a name with a quote or a control byte would dump broken
text; the row rides the next fmt/dump sweep. METHOD NOTE: a
battery run killed mid-flight can leave build/ck state that
fails the next run's native-cache rows ("0 of 3") — the
battery self-heals by re-minting; and battery_ckcache's gate
row needs the RHO_FUEL ambient standalone (17/18 without it,
18/18 with — the declared-budget law's own face). Witnesses
at the polish commit: boot selftest 2347/0 (both new rows),
battery_front 58/58, battery_ckcache 18/18, battery_elf_dyn
11/11, battery_macho_dylib 6/6, battery_native 36/36,
battery_native_v7 5/5, battery_native_v9 4/4.

### Session 175, seventh wind (2026-11-21, early): CUTS 4b + 4c — the ELF member through the engine, THE STATIC MERGE green (exit 62)

4b: THE ELF-TO-MACH NORMALIZATION (one engine, two object
formats — the sections keep their image content, the alignment
converts to the exponent, the symbols re-encode as nlist rows,
the reloc types translate to the mach families; the object
parse routes by magic, the mac static lane byte-neutral). The
flight's catch: the normalizer's reloc loop missed its
increment — the row's own 45s time cap named it. 4c: THE ELF
STATIC MERGE — static_merge_elf (bare roots, no rebase), THE
DEAD-SEAT LAW (a miss patches to the band's own base — dead by
the pull law, in range for every branch family), THE ELF BAND
SEAT LAW (the worst-case-phdr-head page — one formula both
sides), THE ELF PREBOUND LAW (the GOT slot filled at build, the
JMPREL row skipped, PLTRELSZ counting the kept rows — the
flight caught the count riding the old n_ext while the prefill
fired). E2E: native147 exit 62 under docker arm64 — the
archive's C fn, its .data, and the prebound call all crossing.
The CLI threads --static to the exec door (the silent-drop
hole's second seat). Also healed on the flight: the ELF flags →
S_REGULAR, the reloc symnums over the filtered symtab, the data
page's congruent file seat, a one-digit-wide data-base literal
(the core dump's PC named it). Witnesses: battery_elf_dyn
10/10, battery_macho_static 3/3, the smoke's n147 leg, leg 14
GREEN (native_dl re-split at the shared merge entry).

### Session 175, sixth wind (2026-11-20, latest): cut 4a THE ELF STATIC-LINK READER + the NCHAIN heal (the coverage sweep's own catch)

The coverage sweep earned its keep: the new want-coverage
negative row (native146 — an extern no --dylib row exports)
PANICKED instead of refusing. Root: so_sonames_of read NBUCKET
(the hash table's first word, 17) as NCHAIN (the second, 3) —
the dynsym walk ran into the dynstr bytes as st_name rows and
the unbounded NUL walk panicked; every E2E's wants had matched
early rows, so the defect fired only on the uncovered shape the
new pin exercises. Healed + pinned, with the unknown-export
refusal beside it. Then D2-LNX CUT 4A LANDED: elf_obj_read, the
ELF64 ET_REL parse (bounded names, the .rela.<name> target law,
the ISA reloc numbers raw), probe-pinned readelf-exact on BOTH
ISAs before landing (the alpine-gcc fixtures ride tests/objs/) —
the ar container and the ranlib reader reuse wholesale
(ISA-neutral, D2b's own law). Witnesses: battery_elf_dyn 8/8,
battery_native 36/36, the corpus 663/663, selftest 2345/2345,
leg 14 GREEN throughout. Session total: 18 commits.

### Session 175, fourth wind (2026-11-20, late): THE AMD64 THUNK FAMILY — cut 3b's tail whole; both ISA .so roads green

The 23-byte amd64 lazy band (lea rax,[rip+disp32] at one patch
seat; cmp; jne; call init; jmp fn — no parks, no base register:
amd64 rho statics address absolutely), the amd64 dlinit head
(dlinit threaded through isel_module_rt_wpg_amd64[_s]d; THE
INIT'S OWN ABI parks rdi/rsi/rdx/rcx/r8/r9 + xmm0-7; the
sigaction install and env capture skip on the dlinit road),
THE ISA RELATIVE LAW (the INIT-ARRAY reloc rides 8 on x86_64,
1027 on aarch64 — musl refuses the other number by name), the
driver's ISA gates retired, the CLI verb
--target=native-linux-dylib-amd64. E2E 'bind ok' rc=0 under
docker AMD64 — the second ISA, first flight green, deterministic
over two builds. The file-size law re-fired mid-landing
(native_dl 2002, lib 2096): the header-beside helper extracted
to native_hdr (dylib_header_beside — one seat for all three
branches), the amd64 head to backends/native/dlinit_amd64.rho —
the split proven BYTE-IDENTICAL against the pre-split .so. The
third wind: the generated header beside the ELF .so (the SONAME
law seated at the writer; dylib_header_mac renamed
dylib_header_c). Witnesses: battery_elf_dyn 7/7 (the amd64 row
retired into positive pins), battery_inc 12/12 over the re-keyed
tag, the exec-road regression both ISAs, the dlnx smoke's amd64
leg, leg 14 whole GREEN.

### Session 175, third wind: the generated header + the audit repayments (the non-scalar pin, tools/selffmt.sh, the INC_VTAG re-key, the 663/663 corpus)

### Session 175, second wind (2026-11-20): D2-LNX cut 3b LANDS — THE LOAD-TIME BINDING; five latent defects healed on the way

The open tail's map said "the residual probe is what musl's
do_init keys on" — the probe ladder ran and the answer is a LAW:
musl runs NO constructors at load (exe's own or deps') unless
the app enters through libc's __libc_start_main; a raw-syscall
exe never triggers the ctor channel (five probes: hand-built
INIT_ARRAY/DT_INIT pairs, a gcc ctor lib green under gcc and
dead under a raw-entry exe, libc merely NEEDED, the exe's own
INIT_ARRAY). THE LAZY-INIT SEAT is the cure: the export thunks
self-initialize on first entry (cbz the cell, bl the idempotent
module head, reload), the band 24→44 bytes with two adrp patch
seats. The call-proof then exposed FIVE latent defects, all
healed in the landing: the dynsym st_value rode the adrp seat
(+4 — a frame-unbalancer no E2E had ever called through; the
C symbol is the stp), the initializer clobbered the C argument
registers on the cold lane (x0-x7/d0-d7 now parked — rho_scale
answered 0, rho_add INT_MIN), the window-establish's absent
path inherited mincore's -ENOMEM as its mmap hint AND rode one
nibble wide on the length (5GiB, not 4GiB+64MiB — the path had
never run: every consumer reserved the window with its own
PT_LOAD), the winfail tail was mac-shaped on the linux road
(x16, not x8 — THE ARM64 SYSCALL REGISTER LAW at a second
seat), and a --dylib-carrying exec without the window
reservation got its RW dyn segment at 0x4600000 BLASTED by the
.so's window mmap (the core dump's PRSTATUS: PC=0, the second
call's GOT slot zeroed). E2E: native144 'bind ok' rc=0 under
docker arm64 — the load-time binding whole, calls crossing.
Witnesses: battery_elf_dyn 7/7 (the new cut-3b row), 
battery_macho_dylib 6/6, battery_macho 31/31, native140's
exec-road regression, the dlnx smoke's new n144 leg, the canary
879390e6 -> 64e421e2. The same session's first wind: the
literal-bound audit closed unreproducible (the family pinned),
the register's 1,576→545-line soft-cap cut, and both source
hard-cap splits (driver/native.rho 2068→259+1894 at the
dynamic-library lane; arm64_isel.rho 2010→1543+489 at the
interval builder) — leg 14 whole GREEN.

---

### Session 175 (2026-11-20): the literal-bound audit closes unreproducible — the family pinned; the load-time tail next

The registered interpreter find (cut 3's battery debug: a
literal-bound `while i < 13` under a mut-index string loop
reported to panic in boot's interpreter where the len()-bound
form ran) AUDITED and closed: no probe reproduces a divergence
in the standing tree — the plain shape, the battery shape, and
NUL-embedded binary content (a 1MB read, literal window vs
for-range control, byte-equal) all agree on BOTH compilers. The
family's boundary laws pinned as
tests/lang/literal_bound_while_test.rho: literal/len agreement
sums, byte-true indexing past an embedded NUL (`cp_to_str(0)`
builds the content at user level), the bounded NUL-walk's
operand-order law, and the unbounded walk's defined panic (exit
101 at len). METHOD NOTE seated for the next two-compiler
audit: `rho-self run` answers the NATIVE lane first — an
io-carrying program on the mac host meets the E1 raw-svc wall
("open failed") before the VM lane, so io-shaped audits must
account for the lane order (a live find, not a defect: the
wall is registered state). Witnesses: the fixture green through
`rho run` and `rho test`; battery_elf_dyn 6/6 re-run green.

---

### Session 174, fourth wind (2026-11-20): D2-LNX cut 3b — the --dylib resolution lands; the load-time tail mapped, honestly open

The green half: the --dylib channel threads the exec road whole
(the soname reader + the want verification + the DT_NEEDED rows +
the CLI route; battery 6/6). The open tail's map, pinned by the
flight: THE INIT-ARRAY LAW (the gcc oracle — musl runs
constructors from DT_INIT_ARRAY + a RELATIVE reloc, DT_INIT alone
never fires; the .so emits the family whole now and the DLOPEN
consumer runs it green), but the LOAD-TIME consumer still never
calls the initializer (the cell reads 0 at entry — the residual
probe: what musl's do_init actually keys on); THE LD-FORMAT LAW
(a sectionless .so links under no host ld — the section table
rides the header row); THE MINCORE LAW + the arm64 SYSCALL
REGISTER LAW (linux rides x8 not the mac x16 — the first window
establish never fired; the dlopen E2E could not see it because
no export was ever called there — the E2E lesson: a seat is
proven when its OUTPUT crosses, not when its address resolves).
native144 rides the tree as the open row's witness.

---

### Session 174, third wind (2026-11-20): D2-LNX cut 3 — THE .so ARTIFACT (arm64-linux); the smoke's objdump-layout catch

The .so landed probe-first again: the hand-built artifact under
docker pinned THE EXPORT HASH LAW (the canonical 17-bucket table,
never the import-only zeros), THE SCOPE LAW (the interp is not
implicitly in the consumer's global scope — printf as row 2
failed while libc was unnamed; the exe DT_NEEDs libc explicitly),
THE PAGE-CONGRUENCE LAW, and the SONAME basename. THE LINUX
DYLIB WINDOW LAW is the implementation's own answer: the .so's
DT_INIT initializer stands the exec road's own FIXED window
(MAP_FIXED 0x600000, 4GiB+64MiB) — the module body's absolute
seats (statics, pool copy) ride unmodified, the mac road keeps
its align-4GiB twin. The head's pool copy and the tail's pool
bytes un-gated from mac (empty vpool = byte-identical roads, the
canary the proof). FLIGHT FINDS: the cell patches' coff-offset
(the first draft clobbered the RX phdr), the soname-is-a-basename
law, and AN INTERPRETER DEFECT (registered): a literal-bound
`while i < 13` under a mut-index string loop panics in boot's
interpreter where the len()-bound form runs — the two-compiler
audit owns the row. E2E: native142 + native143 ("so ok" under
docker). Witnesses: battery_elf_dyn 5/5, the smoke's dlnx legs
(artifact + the CLI's rc-2 usage row + the consumer), v6 35/35,
macho dylib 6/6, macho 31/31, the canary byte-identical. The
session's smoke re-flight also caught the host objdump's PREFIX-
LAYOUT drift (LLVM 21 prints the F0 lock on its own line — the
lock-form check now answers both shapes; the e2a artifact proved
byte-identical against the pre-change tree first). OPEN: cut 3b
(the amd64 thunk family, the load-time --dylib binding, the
generated header), cut 4 (the static link), cut 5.

---

### Session 174, second wind (2026-11-20): D2-LNX cut 2 — THE DLSYM SEAT

Zero compiler code: the loader's own exports (dlopen/dlsym/
dlclose) cross as plain imports through cut 1's machinery —
the whole cut is the SEATING (THE HANDLE LAW: the void*
handle rides as the opaque u64, never a truncatable lane —
musl's malloc'd handles sit far past the 2GiB i32 fiction)
plus the fixture and its pins. E2E: native141, "dlsym ok"
rc=0 both ELF roads under docker (the library is the interp
itself, deduped by dev/ino). Witnesses: battery_elf_dyn 4/4,
the smoke's dlnx legs (n141). The artifact side (rho's own
.so, a consumer calling a dlsym'd fn) rides cut 3.

---

### Session 174 (2026-11-20): D2-LNX cut 1 — THE FIRST IMPORTS; the musl probe ladder pins the loader's laws before a line of compiler code

The session opened clean (no uncommitted tree — the first
flight's revert held). THE ORDER OF OPERATIONS is this session's
own method: the musl crash was probed to root BEFORE rebuilding
the flight — a hand-built minimal dynamic ELF (a python
generator, /tmp scaffolding) walked the negative ladder under
docker alpine until the laws were LAWS and not theories: THE
HASH LAW is the exe's OWN table (musl resolves every JMPREL
through the global scope starting at the exe; hashless = the
NULL-deref class, rc=139 — the first flight's crash root), THE
DYN-PT_LOAD LAW (a PT_DYNAMIC outside every PT_LOAD segfaults),
the SONAME fallback (libc.so.6 LOADS on this musl via the
shortname match — the emitted name stays the exact soname
libc.musl-*.so.1), and nchain freedom (an import-only exe's
chain contents are never walked). With the map exact, the
implementation landed in one pass: the isel doors (arm64's call
door + note_call; amd64's door + the E8 emission — THE
FIXUPS-SCAN LAW for the amd64 stub table), the arm64 tail's
stub block ungated (with v6's 1007 byte-pin catching the pad
guard the very first battery run — an extern-free module must
keep its bytes whole), data_ptr's mint widened (THE LINUX I32
FICTION LAW — the bss window under 2GiB makes the lane-0
carrier lossless), elf_road + elf_dynamic (the dyn blob at
DYN_BASE 0x4600000, the bss window's own top; BIND_NOW — no
lazy stub table, deterministic), and the driver's two writer
seats routed. TWO FLIGHT FINDS: THE ISA JUMP_SLOT LAW (1026
not 7 on aarch64 — musl names the refusal) and THE
GOT-ALIGNMENT LAW'S LIVE CATCH (the rela block's missing pad
left the slots 4-mod-8; the arm64 E2E segfaulted with x16
holding code bytes — the LDR's imm12 truncated the half-word;
the pad + the law's comment seated at the rela block). E2E:
native140 — getpid/abs/strlen through the pointer mint, BOTH
ELF roads under docker alpine, "pid ok" rc=0, deterministic
over two builds. Witnesses: battery_elf_dyn 3/3 (the shape
laws: the phdr trio, the soname, PLTGOT 8-aligned, the rela
rows' ISA number + slot order, the hash shape, GOT[0] =
&_DYNAMIC, the amd64 stub-patch law, the wasm + debug
refusals), battery_macho_dylib's D2b row re-pinned (both ELF
roads build green), v6 35/35, battery_native 36/36, the macho
static batteries, the wasm canary byte-identical, INC_VTAG
re-keyed (12572728001346605798 over 217 files), the smoke's
new dlnx legs (tools/native_smoke_dlnx.sh — both roads under
docker, the parent's leg-4 seam). OPEN in D2-LNX: cut 2 (the
dlsym seat), cut 3 (the .so artifact), cut 4 (the static link
on ELF), cut 5 (the header + varargs).

---

The session opened on the uncommitted cut-4 tree (the open
family's whole implementation sitting in the working set:
both leaves, the pt seeds, the driver's wants seat, the lower's
five-arg repack, the par registration, the vtag re-key, and
native135). The first flight found the amd64 road RED where
the tree's own comment claimed the cure — arm64 answered "e1
open ok" whole, amd64 SEGV'd (rc 139, no output), and the
minimal ladder re-derived the shape: even the SINGLE-append
program died, which the registered pressure ladder had never
shown (its single-append row passed) — the leaf, not the
stager, was the changed variable. THE ROOT, disasm-pinned at
the leaf in one look: the out cell rides r8 — the FIFTH
repacked seat — but the leaf's first park pinned mov r9,rcx
(49 89 C9), seating FDFLAGS (the fourth, value 4) into the
store register; the leaf wrote the fd to address 4 and SEGV'd
on every open, while the real out cell in r8 was overwritten
by the rights park one instruction later. THE R9 SOURCE LAW:
mov r9,r8 = 4D 89 C1 (REX.R extends the 89 /r reg lane,
REX.B the rm's — the direction law's full three-flag form);
the arm64 twin's mov x9,x4 was right all along. The probe
ladder's whole arc (three docs-only forensic commits — IR,
passes, seats, slots, homes, per-position bytes, the
reload-set suspicion) chased a COMPILER defect that never
existed: the stager was innocent on every rung, and both
masquerades were leaf-side (the accumulator-order xor first,
the r9 source second). THE METHOD NOTE, repaid into the
register: a hand-emitted leaf is outside every compiler
invariant — its registers re-derive from the ABI, never from
the draft's comments; the one-look probe for this class is
the leaf's own disasm against its claimed seats. After the
one-instruction fix (and the vtag re-key): m1/m2/native135
green on BOTH ELF roads under docker — append_file WHOLE
(open CREAT|write, seek END, write), the two-append END-law
readback "abcde", the size row, the open-refusal row. THE
ROW CLOSED: the linux roads' E1 remainder is EMPTY (cut 1
the clock + os seed, cut 2 the stat family, cut 3 the write
family + seek pair, cut 4 the open family, cut 5 the poll
window); native91r re-seated as THE CLOSURE PIN (green linux
builds + the mac road's named refusal through the battery's
flipped 9c-3 row); the register's E1 checkbox flipped. The
smoke gained the e1o legs (between the write-family and poll
legs); battery_native_v6 gained the cut-4 row (the cut-5
row's locals renumbered e17–e20). THE FILE-SIZE LAW's own
repayment rode the same landing (the D3 guard caught both
overruns the moment the edits landed): lowcall.rho rode to
2,010 — the fn-value lane (low_fn_value_call) moved out
VERBATIM along its own seam to lowfnval.rho (the ret-seats
law's fn-value seat and the unbox_call_row reload ride it;
lowcall imports it back for its three tail-call sites, the
header's stale fn list trued); native_smoke.sh rode to 2,053
(already 2,031 at HEAD — the guard's own find) — the E1
linux-seats legs moved out VERBATIM to native_smoke_e1.sh
(sourced from leg 4 at the PANIC BACKTRACE row's next line;
the mac refusals + the five docker E2E cuts, one seam); the
register's soft cap repaid by moving D2c cut 4's record to
the D2 lane archive (pointer left behind). The status log's
soft-cap cut rode the same commit (sessions 161–172 moved
verbatim to 2026-11-14--11-19-s161-172-d2-e1-flights.md).
INC_VTAG re-keyed 15050863247152855130 (twice — the leaf fix,
then the carve; the stale-cache law re-applied each time).
The full gate did NOT fly in this working session — the legs
the change touches all ran green above (battery band 6 twice,
the E2E ladder, the canary twice, the fmt fixpoint, the D3
guard's full body by hand).

### Session 173, second wind (2026-11-19): E2's linux window opened — CUT 6A, THE LINUX FUTEX TAIL

The evening's second arc rode the E1 close's momentum into
E2's registered linux window: the §27-2 wait/notify pair now
answers on the linux roads through the REAL futex(2) — the raw
leaves in both rt bands (FUTEX_WAIT_PRIVATE/FUTEX_WAKE_PRIVATE,
the TIMESPEC LAW: the syscall's timeout seat is a POINTER, the
leaves building {0, µs*1000} on their own frames; the FOLD
LAW: -EAGAIN maps 0, woken/timeout/EINTR map 1 — the lower's
!= 0 contract; the 32-BIT WORD LAW registered as the darwin
divergence edge), the drivers' mac-gated push widened (the mac
road's sync dispatcher still claiming the names first, the
ulock bytes standing), and both isels' five-name sync refusal
narrowed to the pthread trio alone. THE SPLIT the cut seats:
the arm64 ELF road answers WHOLE (the LSE atomic lane never
carried a road gate — cut 1 seated both arm64 roads), the
amd64 road keeps its ATOMIC-family refusal at the isel door
(the lock forms are CUT 6B's row; the message trued), and
native137 pins the whole surface: the mismatch half (false AT
ENTRY — the row doubles as the EINVAL discriminator), the
bound half (true within the 50ms law), the noop notify, the
post-store re-wait pair — the arm64 ELF road green under
docker, the mac road green on the host with the same fixture.
The battery's cut-6a row carries the four-road map (arm64
green, amd64 refusal named, mac green, the plain-wasm road's
threads-target refusal pinned — the `// concurrent: true`
marker is the RUNNER's seat, the build verb refuses by name
either way); the smoke gained the e2f legs (the docker exec +
the amd64 refusal row). The register's soft cap repaid twice
more in the same session (the wasm tombstone port and the
user-wait bound records moved verbatim to the landed-records
archive).

### Session 173, third wind (2026-11-19): E2's linux window, CUT 6B — THE AMD64 ATOMIC LANE (the lock forms)

The 6a split's refused half landed the same night: the §27-2
rmw family seats the amd64 road whole — MOV the load, XCHG
the seqcst store (implicit lock), LOCK XADD the fetch pair
(the addend in/old out in ONE register — the arm64 Rs==Rt
law's twin, captured into the dst home by the chained law),
and LOCK CMPXCHG under THE RAX LAW: the expected rides the
accumulator and THE STACK BENCH saves/restores whatever the
allocator had live there (the dst homed rax keeps the old
directly; base, expected, new each pushed at their seating —
the shared r10 never carries two). The use law rides the
walk's interval extension (the arm64 lane's own arm). TWO
FLIGHT FINDS, both the codebase's own older laws re-learned:
THE PRECEDENCE LAW (rho shares C's — `x & 7 << 3` reads
x & 56; every modrm reg field must parenthesize, the
pre-existing emitters' law) and the u8/i32 literal widening
(hoist the let). E2E: native121 on the amd64 ELF road — every
old-value row exact at both widths; native137's amd64 road
FLIPS GREEN (the 6a split closed — the futex E2E runs on
BOTH linux roads now); nine lock forms decoded. The battery's
row re-titled 6a+6b with all legs green; the smoke's e2f/e2a
amd64 legs rode into their OWN extracted file
(native_smoke_e2linux.sh — the parent's second file-size
extraction of the night, 2005 -> 1938); the register's soft
cap repaid three more times (the std.sync futex backing, the
spawn-state law, and earlier the wasm tombstone port +
user-wait bound — the archive carries them verbatim).

### Session 173, fourth wind (2026-11-19, late): E2's linux window, CUT 7 — THE CLONE TAILS (spawn/join on both ELF roads)

The window's last big row landed before the 10-hour mark:
thread_spawn/thread_join through the RAW clone(2) — the
inline trampoline (no entry fn on these roads), the mmap'd
1MiB stack, the bss slot table (64 slots + the claim word at
0x611080/0x611280, LOCK XADD / LDADDAL claims, the 65th the
defined bound), and the join IS the futex on the stack's
first word (the kernel's CLEARTID seat). FIVE LAWS the
flight ladder pinned — the probe ladder's own method (the
empty-closure step green, the capturing step red, the child
printf probe, the strace, the /proc syscall dump, and the
3x-detached flake count): THE RAW-ORDER LAW (the x86-64
KERNEL reads child_tid on r10/tls on r8 — the OPPOSITE of
the glibc wrapper's order; ctid on r8 armed no CLEARTID, the
join's zero-as-dead read munmapped the LIVE child's stack,
and the group-kill 139 landed after the prints); THE
SENTINEL LAW (the parent writes 1 pre-clone — the SETTID
lands only at the child's first tick); THE CLEARTID-BUCKET
LAW (the deepest: the kernel's exit wake does NOT ride the
private bucket — FUTEX_WAIT_PRIVATE hangs whole, the plain
WAIT shares it; strace-green vs 5/5-detached-hung was the
tell); THE MOVABS TRAP (mn_movabs is amd64-only — the arm64
stream wants movz/lsl); THE REX-less TRAP (mn_mov_r32_imm
carries no REX — the r10/r8/r12 seats hand-emit). E2E:
native138 green on BOTH roads (the join-fenced counter, the
second spawn's slot); the battery's cut-7 row (both ELF
roads + mac, the threads-target refusal pinned); the smoke's
thr legs in the e2linux file; the register's cap repaid
again (std.sync cut 1 moved verbatim, 1378 now); the battery
file at 1990 — the next row needs the split.

### Session 173, fifth wind (2026-11-19, late): CUT 8 — std.sync's linux E2E, out of the box

The wrappers' futex backing needed NOTHING: native126 green
on both ELF roads through the real clone seats (the flag
handoff's park, the join-fenced 42/42). The battery's band 9
rode the cut (band 6 at 1,990 — the E2 linux rows moved
verbatim + the cut-8 row; the gate's glob takes the new band
whole). The E2 remainder: the concurrent-lane rows and §27's
amendment alone.

### Session 173, sixth wind (2026-11-20, early): CUT 9 — THE ATOMIC BUMP (the allocator seat) + the contended twin + §27-7

The linux allocator lock turned out better than the mac
seat's shape: the ELF roads have NO free list (k.free is the
honest no-op) — the one shared state is the bump cell, and
ONE LOCK XADD (LDADDAL on arm64) is the whole critical
section (THE XADD LAW), with the lazy seed race-safe under
LOCK CMPXCHG + CMOVNE (THE CAS-SEED LAW). THE
REGISTER-CONTRACT LAW was the flight's find: nalloc touches
rax/rcx/rdx alone — the eq scratch parks its state base in
r10 across the call, and the draft's r11 clobber broke every
sync fixture on amd64 (arm64 survived — its scratches
differed); the modrm field math bit twice more before the
disasm settled it (reg rdi = 0x3A's bits, not 0x1B/0x1F).
native139 — the contended twin (two real workers, per-round
allocations, the deterministic 400) — 3/3 green both roads;
§27-7's table amended with the linux seats whole. THE E2 ROW
CLOSES: every named surface (spawn/join, Mutex/RwLock/
Channel one api shape, the allocator seat, the concurrent
fixtures, the §27 amendment) landed across cuts 1-9.

