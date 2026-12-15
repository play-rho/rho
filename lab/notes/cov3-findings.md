# Coverage audit round 3 (2026-12-16 05:48, session-20261216-0533)

Ranked gaps in code landed after the round-2 audit (nn, audio, video, image,
abi v5, bulkcopy, modules, style, lsp caches, robust2). Method: read-only agent,
130 tool uses, every gap cross-checked against std/tests + packages/*/test +
tools/*.test.mjs for near-miss names. Error-code verdict: CLEAN — E0001-E0009,
E0100, E0200-E0212, E0900, W0200-W0202 all contiguous, gap-free enforced by
diagnostics-codes.test.ts.

## HIGH

1. Composite (rho_abi v5) boundary has zero negative/validation coverage.
   packages/cli/src/glue.ts:1330-1455, tools/boundary-fuzz.test.mjs:62-102.
   The fuzz module carries only flat kinds; no struct/enum/Option/Result
   export is fuzzed. Wrong-shaped shells, Option param as null/0, unknown enum
   tag, missing/extra struct field, wrong-kind RhoError payload must each raise
   TypeError naming `fn: param + path` with live objects unchanged.
2. Producer-side nested composites never tested end-to-end.
   packages/compiler/src/abi.ts:319-355, abi.test.ts:501-548 is reader-only.
   Compile `struct Outer { p: Point }`, `-> Option[Point]`,
   `-> Result[Shape, Point]`; pin section offsets + build/read round trip +
   one root free + live objects 0.
3. `nn::matmulBlocked` never runs a second tile. std/nn.rho:246-297;
   nn_api.rho:373 uses all-below-32 dims so every clamp edge is dead.
   Fix: a gridM(40,33)xgridM(33,37) row, bit-equal vs naive, multi-tile in all
   three dims with non-multiple-of-32 remainders.
4. `audio::resample` output length can wrap i32 with no guard.
   std/audio.rho:548 `(n as i64 * toRate as i64 / c.rate as i64) as i32`.
   A legal call with true output > 2^31 truncates: negative -> empty clip.
   Sibling units guard the same hazard (video frame-too-large, nn i64 dims).
   Fix: BadParams rejection near 2^31 + pin; hand-built Clip rate 1 ->
   1431655766 currently wraps to +2 frames.

## MED

5. LSP analysis memo goes stale when a missing import file is CREATED.
   packages/lsp/src/handlers.ts:879-894 — memo validity = text + scopesKey +
   mtimes of previously SERVED files; a failed resolution is in no snapshot.
   Test: open main with missing lib, writeFileSync(lib), change(main,
   sameText) -> fresh diagnostics.
6. PPM zero dimensions accepted; `need = w*h*3` can wrap. std/image.rho:737-764
   (PNG rejects zero dims at :386-388, PPM does not; tokens cap 999999999 so
   the product wraps and the length checks compare garbage).
   Fix: reject zero dims like PNG; a 999999999x999999999 header answers a
   positioned Corrupt, never "trailing data" or a giant allocation.
7. image PLTE judgment arms all untested: suggested-palette-ignore (PLTE with
   colorType 2/6), duplicate PLTE, PLTE-for-gray (Unsupported), bad sizes
   (<3, >768, %3!=0). std/image.rho:409-433. Four assembled-PNG e-* rows.
8. video: six documented error paths untested — duplicate H/C/I (video.rho
   213-230), parse overflow W99999999999 (:124-126), frame too large W46341
   (:261-264), unterminated FRAME (:276-278). Existing style: showErr rows.
9. audio error arms + ADSR r==1 division guard untested: interleave empty/
   mismatch (:227-232), toMono-on-mono/toStereo-on-stereo (:188-190, :209-211),
   applyAdsr release==1 arm (:755-759, only denominator-guarded division).
10. audio has no scale driver (image/dsp/video have them). Rows: resample
    8000->44100 over ~1s, echo index math near 2^20, fadeInExp/ADSR over 100k,
    spectrum 2^16.
11. image scale: no upscale row (only downscale), toGray/convolve3x3/crop/
    flip never run at 512^2. One upscale row + one convolve3x3 512^2 sum pin.
12. bulkcopy negative-bound clamp and stride refusal unpinned
    (bulkcopy.ts:356-358, :364; bulkcopy-edges.test.ts:474 tests only bound 0).

## LOW

13. Playground worker fallback runInPlace() has no time limit (runner.ts:72-76)
    — an infinite program freezes the page if the worker script fails. Violates
    the module's own law; race the fallback against limitMs.
14. rho.toml `std` override untested end-to-end (cli std.ts:70-84): vendored
    std shadowing a builtin unit must route imports to the vendor.
15. W0201 extern exemption unpinned (checker.ts:945); nn ofShape alias law
    (:143-149), sigmoid +/-inf law (:401-402), shape (:159) untested.

## Dogfood (std/*.rho not using the fuller language)

audio.rho carries 25 `match ok {` wrappers / 11 re-raise towers the `?` idiom
replaces (checkPair :96-118, normalize :289-301, toWav :876-897, spectrum
:920-931 bridge-helper pattern from image.rho:305-310, four fades :325-441);
`framesOf(seconds, rate)` helper would dedup applyAdsr + echo (:723-790);
nn.rho tuple destructuring at :718-721/:743-747. NOT adopted: std/test
approxF64/joinF32 dedup — drivers pin exact stdout, re-pinning is churn.

## Covered, do not re-report

bulkcopy fires/smear/memmove-direction/zero-iteration parity; interop
checker vetoes + ABI version + truncation census; module std resolution
spelling/ambiguity/hints; vite stdRoot modes + dev server; didChange/transport
guards; W0201 word-law edges; formatter import-run law; deferred-init edges;
LSP memo positives. Scale drivers present: inflate_big, dsp 65536 (Parseval),
video 60-frame, image 512^2 fixed points.
