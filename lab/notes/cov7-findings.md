# Coverage audit round 7 (2026-12-17/18 seam, lane-covaudit off master 082e81cb)

Ranked gaps in code landed after the round-5 audit and NOT already covered by
round 6 (d6dfcc09) or the earlier round-7 lane (63c2084c, which owned regex
anchors/unicode, geom winding/clip/pip, svg number forms, clock, value-struct
copy-out, unroll pins, and refused dts/geom2 as in flight). This round's true
scope: slices, stdergo (text/fmt::fixed), imgkit, sugar2, benchlive, docverb,
std/font, stditer, errgo, image alpha/Mask/Rgba + geom fillRingsCov, tailrec2,
mutself2, punning, Show, npmdemo, interpspec, std/color, electron, constprop,
indexedplace, stddocs/clickcode, the fmt --diff fix (HEAD 082e81cb), plus the
mission-named clock/y4m/intrinsics/presize/width-memo/d.ts/LSP-extern items
where cov6/earlier-cov7 had not touched them.

Method identical to cov3: read source + tests per landing, cross-check
packages/*/test + tools/*.test.mjs + std/tests for near-miss names, then PROVE
the top candidates by compiling and running probes against the built compiler
in /tmp/cov7probes (probe.mjs, probe2, probe3, probe4, probe5, probe6, probe7).
Nothing in the worktree changed except this file.

Round-3 fix verification (sample): resample wrap guard landed (std/audio.rho:553
`if nOut64 > 2147483647i64`); PPM zero-dims Corrupt law landed (std/image.rho:102,
211-228); the composite boundary hostile battery landed (tools/boundary-fuzz.test.mjs,
2245 calls per b9cf85d2); matmulBlocked second-tile pin landed
(tools/std.test.mjs:7639). All four present on this tree.

## HIGH

1. **Interp format-spec width knob silently wraps i32 — real wrong output,
   PROVED.** packages/compiler/src/parser.ts:2826-2835 accumulates
   `width = width * 10 + digit` with no bound, and the value narrows to i32
   downstream (the pad helper reads it as i32). Probes, run through the real
   pipeline:
   - `"${1:2147483653}"` (2^31 + 5) compiles and prints `[1]` — the width
     wrapped NEGATIVE, so no padding at all (silently, no diagnostic).
   - `"${1:99999999999999}"` compiles and pads to 1539071 chars (99999999999999
     mod 2^32) — ~1.5 MB of spaces from a typo.
   The `.prec` knob has the identical unbounded accumulation
   (parser.ts:2846-2851) but downstream silently CLAMPS to 0..=27
   (packages/compiler/src/wasm/fmt_spec.ts:378-381, "std/fmt's clampPrec"):
   probe `"${1.5:.99999999999}"` prints 27 fraction digits — no refusal, and
   the ".N exact fixed form pads the fraction out with zeros" law (pinned at
   small prec in interp-spec.test.ts:70) silently breaks past the cap. The two
   knobs also disagree with each other (width wraps, prec clamps). Fix: refuse
   at the parse with the pointed E0200-family voice ("width exceeds 2147483647;
   the pad would not fit an i32") or clamp both with the clamp law pinned;
   either way pin `${1:2147483653}` and `${1.5:.99999999999}` (PROVED gaps —
   both probes print the wrong thing today).

## MED

2. **The fuzz grammar cannot generate any surface landed after 12-17 23:23
   (PROVEN by reading .probe/fuzz.mjs).** No slice expressions (the file's 29
   "slice" matches are all JS `Array.slice`; no `xs[a..b]` spelling), no Show
   impls or print sites over user types, no `mut self` methods, no From impls /
   variant-constructor values / `?`, no light closures (`fn(..) =>`), no
   indexed field writes (`items[0].n = 5`), no punned field spellings beyond
   what punning's own lane added. interpspec extended the literal pool and
   slices/fuzzdeep predate this; everything from errgo onward rides handwritten
   pins only, so a bad landing in any of these can pass the full 4000-seed fuzz
   and the union gate. Pin: one shallow generator family each — a
   slice-create/index/re-slice block, a mut-method call, a `?`-with-From body,
   a light-closure argument, an `impl Show` + println, an `items[0].n = 5`
   write (the fuzz harness already carries the leak/oracle machinery these
   need).

3. **The Show runtime-cycle → call-depth path has no pin (behavior PROVED
   correct once, plus one unexplained hang).** No test anywhere prints a
   self-referential value; the landing's law "runtime cycles left to the
   call-depth trap with the leak check as detector" (896302a4) is enforced by
   nothing. Probe: `struct N { next: Option[N] }`, `n.next = Some(n)`,
   `println(n)` traps with the checked record at TRAP_RECORD_ADDR=3840:
   kind=4, index=5000 (the limit), length=5001 (the depth reached) — correct.
   BUT the identical probe hung 3+ minutes at 96% CPU in one of three runs
   before trapping in 0 ms in the other two — possibly string-append
   allocation dominating the depth check under a different JIT state; worth a
   repro attempt before trusting it (would graduate to HIGH: a playground 5s
   worker-limit hazard). Pin: the cycle program, assert kind 4 + both record
   operands + the post-trap live count.

4. **The boundary fuzz never exercises the typed scalar array kinds (PROVEN by
   reading tools/boundary-fuzz.test.mjs:164-176).** EXPORTS covers the scalar
   kinds + string/Bytes/char/Array[byte]; the boundary2 kinds 8..13
   (Array[i32]/i64/f32/f64/bool/char riding by copy) have no export, so the
   2245-call hostile-shell battery never drives the new kinds' reader paths —
   cov5's web-arrays tests are positive-path + d.ts, not hostile shells (a
   JS `null`, a plain object, a short typed array, or a near-2^31-byte array
   against an Array[i32] parameter). Pin: add one export per new kind and let
   the existing fuzzer hammer them with the same shell shapes.

5. **The collection NaN/-0.0 law is unpinned (values PROVED).** Probes:
   `[1.0, 2.0].contains(NaN)` → false, `indexOf(NaN)` → -1,
   `[-0.0, 5.0] == [0.0, 5.0]` → true, `indexOf(-0.0)` in `[0.0, 5.0]` → 0 —
   wasm f64 equality end to end (collection-equality.test.ts has no NaN row;
   a future switch to bit-equality would pass every existing test silently
   changing user-visible behavior). Pin: one NaN + one -0.0 row per law
   (contains, indexOf, ==) with today's exact answers.

6. **Fixed-array Show refusal voices unpinned at two of three sites (voices
   PROVED).** `println(a)` on `let a: [i32; 3]` → E0205 "cannot write a value
   of type '[i32; 3]' with 'println'; implement 'Show'…"; interpolation →
   E0200 names Show (this one IS pinned, interp-spec.test.ts:283-297);
   `a.show()` → E0206 "a fixed array's only method is 'toArray()'…". The law's
   source is canShow's fixArray branch (packages/compiler/src/checker.ts:6371-
   6373, `ok = false; // a fixed array's printer is not a named shape; not
   wired`) — no test pins the println or .show() voices for a fixed array.
   Pin: the two refusals verbatim.

## LOW

7. **Value-struct Show works but is unpinned (PROVED).** `println` of
   `value struct Outer { i: Inner, b: bool }` prints `Outer { i: Inner { a: 3 },
   b: true }`, leak-free — value structs landed 19 h before Show and no
   show-stage test constructs one (also verified with the full
   i64/f32/f64/bool/byte/char field set, compiles). One pin.

8. **Slice × Show: the print-site voice is the field-law message (PROVED,
   unpinned).** `println(s)` / `s.show()` on a view refuse E0200 "a slice
   exposes no fields: the view's surface is 's.len()'…" — correct refusal,
   odd voice at a print site (never names Show), and no slices/show test pins
   it. Pin both, or give the print site a Show-naming voice.

9. **Negative-index insert unpinned (PROVED).** `a.insert(-1, 9)` traps
   through the ordinary bounds record family (the i32→u32 wrap) —
   collection-equality.test.ts pins only the positive past-the-end variant.
   One-line extension of that pin.

10. **fmt --diff hunk-merge and EOF hunks verified correct by hand,
    unpinned.** Two changes 3 lines apart merge into one hunk
    (`@@ -2,9 +2,9 @@` with both -/+ runs — correct unified-diff behavior);
    a change on the last content line produces the right `@@ -1,4 +1,4 @@`;
    a formatted file exits 0 silently. The HEAD fix (082e81cb) pinned only the
    single-change deep hunk. Pin the multi-change hunk body.

## The mission's specific asks

**(f) Runtime error paths — verdict: clean except finding 3.** All seven trap
kinds carry pins: kind 1 bounds (bounds.test.ts:122-248, plus indexedplace's
kind-1 record pin and slices' exact index/length records), kind 2 OOM
(reliability.test.mjs:1146,1454 + e2e.test.ts:2361 + hook mode
build.test.mjs:434), kind 3 div/MIN−1 with exact operands
(constprop.test.ts:342-390 — constprop keeps the binop precisely so the record
names the same operands), kind 4 depth (traps.test.ts:300-317), kind 5 assert
(traps.test.ts:441-490), kind 6 extern (extern.test.ts), kind 7 Result::Err
(result-main.test.ts). Minor: the OOM record's size operand is asserted as
kind-only in reliability (:1146) — the index word naming the failed allocation
size is unpinned there.

**(g) Deterministic laws — no new silent-violation channel found.** RC
balance: constprop never touches RC by construction and the balance verifier
re-checks every module (pinned); slices' borrowed owner-word loadLocal is
handled in rc.ts and the verifier (pinned white-box); Show printers are
synthesized as ordinary checked rho and lower like user fns, so the verifier
sees them (show pins include leak-free loops); presize refuses heap-valued
pushes precisely because their RC belongs to call shapes (pinned).
Formatter round-trip: fuzz's fmt∘fmt + never-lose-a-comment hold over every
new syntax (light closures, punning, slices, `mut self` each landed with
printer pins); the width memo was proven output-neutral over all 251 tracked
files (b45cb762). i32/i64 wrap in constprop folds bit-exact (pinned imul/|0,
BigInt.asIntN, shift masking, trunc_sat). The one law that could change
silently is the float equality behind collections (finding 5).

**(h) Release-gate tools — the gaps a bad landing could slip through:**
- fuzz: finding 2 (the big one — seven surfaces with zero generated coverage).
- boundary-fuzz: finding 4 (new ABI kinds not fuzzed).
- claimcheck: hand-curated probes with no "new surface ⇒ new probe" law; the
  systemic risk already materialized once (0e436851: the file was unparseable
  across eight merges and no gate noticed because the union gate wasn't run
  end to end). The 11-row gate table (docs/release-gates.md:43-50) now names
  probes/bench-programs/suite/fuzz — the enforcement is running the union,
  which is procedural, not mechanical.
- doc-examples: compiles + runs + leak-checks + output-pins all 89 doc blocks
  (stddocs), but cannot catch prose-vs-behavior drift — one known and filed
  (ParseErr.pos vs integer-overflow reporting pos 0, pinned to actual behavior
  until the parsepos lane lands).
- examples.test: DOES leak-check (live == 0 asserted at tools/examples.test.mjs
  :119, :237) plus expect-print and formatter-clean; the title-set and budget
  pins live on the site side and already caught the 76/77/79/80 titles drop.

## Covered, do not re-report (verified this round)

clock saturation/epoch/y2k/leap + regex anchors/unicode/$12 + geom
winding/clip/pip/empty + svg number forms + value-struct copy-out battery +
unroll trip pins (the earlier round-7 lane 63c2084c); sugar2 if-let/while-let/
match-arm-return/consts + struct-literal written-order fix + bare-ctor gate +
math::pi/e + Array heap-field alias law (cov6); y4m reader-answers-writer and
byte-identical rewrite pins (std/tests/video_api.rho:208-302); presize's 17
pins including the control-flow/moving-bound/second-push refusals and the
honest hole annotations; bench page worker protocol (site.test.mjs:2080); LSP
extern namespace completion (completion-prose.test.ts:144-156); npmdemo
consumer pins both directions; interpspec knob order, colon-disambiguation
family, unicode width-by-chars (:187), carry 9.999:.2 → 10.00; std/color
hostile-hex corpus + HSL wrap; image alpha (its pins caught one real bug:
decodeRgba palette tRNS); geom fillRingsCov rows (std/tests/geom_api.rho:613-690);
slices move/outlives/source laws, trap records, formatter law, E0216 family,
the field-write-through-view refusal voice (checker.ts:11889-11894);
mut-methods E0218 family including the index-step refusal (mut-methods.test.ts
:391) and the borrowed-receiver RC law (:191); light-closure E0207/E0208 walls
and ? in body; try-from E0219 family; Show stages 1-4 (dyn, bounds, user-impl
priority, cycle-safe synthesis, canonical impl headers); constprop merge-hole
law, GVN block locality, step-spell law; indexedplace place-walk laws and
refusal voices; fmt --diff deep-hunk seed fix pin (082e81cb, cli-dx 27/27);
mut-method × tailrec2 interaction — PROVEN unreachable by design (a mutual
cycle needs a free-fn bridge whose `c: C` parameter is an immutable place, so
`c.run(k)` refuses E0218 before the trampoline could matter); constprop ×
slices and × indexed-place probes — correct values, leak-free.

Provenance (2026-12-18, layout lane): the errgo sources this note's scope list names — the multi-file example project — moved from `examples/78-errgo/` to `examples/projects/errgo/` (a `rho.toml` project under `examples/projects/`); the measurements above stay reproducible from the new path.
