/**
 * Release metadata: every package's declared version and license file must
 * agree with the compiler's VERSION — the single source of truth for the
 * release version — and the internal dependency ranges must be the
 * `workspace:^` protocol, which `pnpm publish` replaces with published
 * `^x.y.z` ranges.
 *
 * The second half of the file is the std unit version audit (spec/versions.md,
 * "The standard library's units"): the table below is the pinned record,
 * built by walking every unit's version line against its
 * history and the changelog. Any change to a std unit's pub surface
 * or observable behavior must bump the unit's `// version:` line AND update
 * its row here in the same change — a row edit without a header bump (or the
 * reverse) fails these tests, which is the point: the bump question is made
 * impossible to skip. A general "changelog justifies >= declared" cross-check
 * was evaluated and rejected: the changelog names unit version moves only
 * sporadically (three entries carry explicit numbers — video 1.1.0, text
 * v1.0.0 -> v1.1.0, sort/fmt 1.1.0), so a parsed changelog cannot classify
 * most units. The exact table is the pin instead; each row's note cites the
 * changelog entry or commit that justifies its version.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The compiler's VERSION constant, read from its source. */
function compilerVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/index.ts`, "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/index.ts must export VERSION");
  return match[1];
}

const PACKAGES = ["compiler", "cli", "lsp", "playground", "vite-plugin", "register", "esbuild-plugin", "std", "vscode", "site"];

function manifest(pkg) {
  return JSON.parse(readFileSync(`${ROOT}packages/${pkg}/package.json`, "utf8"));
}

describe("release metadata", () => {
  const version = compilerVersion();

  it("every package declares the compiler's VERSION", () => {
    for (const pkg of PACKAGES) {
      assert.equal(manifest(pkg).version, version, `packages/${pkg}`);
    }
  });

  it("publishable packages carry the metadata npm needs", () => {
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "register", "esbuild-plugin", "std"]) {
      const manifest_ = manifest(pkg);
      assert.ok(manifest_.description, `packages/${pkg}: description`);
      assert.equal(manifest_.license, "MIT", `packages/${pkg}: license`);
      assert.ok(manifest_.repository?.url?.includes("github.com/play-rho/rho"), `packages/${pkg}: repository`);
      assert.ok(manifest_.bugs, `packages/${pkg}: bugs`);
      assert.ok(manifest_.homepage, `packages/${pkg}: homepage`);
      assert.deepEqual(manifest_.engines, { node: ">=24" }, `packages/${pkg}: engines`);
      assert.equal(manifest_.sideEffects, false, `packages/${pkg}: sideEffects`);
      assert.ok(manifest_.exports || manifest_.bin, `packages/${pkg}: exports or bin`);
      // The library packages build their tests into dist/test as well; only
      // dist/src ships. The CLI and the vite plugin build src only, so their
      // whole dist ships — and the CLI carries the std units its builtin
      // `std` dependency resolves to.
      const expectedDist =
        pkg === "cli"
          ? ["dist", "std", "README.md", "LICENSE"]
          : // The bundler/loader integrations build src only, like the CLI.
            pkg === "vite-plugin" || pkg === "register" || pkg === "esbuild-plugin"
            ? ["dist", "README.md", "LICENSE"]
            : pkg === "std"
              ? // The std package ships sources, not a build: the units
                // directory scripts/copy-std.mjs lays down.
                ["std", "README.md", "LICENSE"]
              : ["dist/src", "README.md", "LICENSE"];
      assert.deepEqual(manifest_.files, expectedDist, `packages/${pkg}: files whitelist`);
      assert.ok(manifest_.scripts.prepublishOnly, `packages/${pkg}: prepublishOnly`);
    }
  });

  it("internal dependencies use the workspace:^ protocol", () => {
    for (const pkg of ["cli", "lsp", "playground", "vite-plugin", "register", "esbuild-plugin"]) {
      const deps = manifest(pkg).dependencies ?? {};
      for (const [name, range] of Object.entries(deps)) {
        if (name.startsWith("@play-rho/")) {
          assert.equal(range, "workspace:^", `packages/${pkg}: ${name}`);
        }
      }
    }
  });

  it("non-publishable packages are marked private", () => {
    assert.equal(manifest("vscode").private, true, "packages/vscode: private");
    assert.equal(manifest("site").private, true, "packages/site: private");
    assert.equal(manifest("vscode").name, "rho", "packages/vscode: the extension is a VSIX, not an npm package");
  });

  it("each publishable package's LICENSE is a copy of the root LICENSE", () => {
    const root = readFileSync(`${ROOT}LICENSE`, "utf8");
    // packages/site is private (built static files, never published) and carries no LICENSE copy.
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "register", "esbuild-plugin", "std", "vscode"]) {
      assert.equal(readFileSync(`${ROOT}packages/${pkg}/LICENSE`, "utf8"), root, `packages/${pkg}`);
    }
  });

  it("each publishable package has a README", () => {
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "register", "esbuild-plugin", "std"]) {
      const readme = readFileSync(`${ROOT}packages/${pkg}/README.md`, "utf8");
      assert.ok(readme.startsWith(`# @play-rho/${pkg === "cli" ? "cli" : pkg}`), `packages/${pkg}`);
    }
  });
});

/**
 * The std unit version table — the pin. Every row pins the
 * declared `// version:` line to exactly the version the unit's history
 * justifies under spec/versions.md's per-unit law — patch = a fix invisible
 * to a correct caller, minor = additive exports or newly accepted inputs,
 * break = naming/behavioral (which, until first publication, takes the minor
 * slot regardless of the unit's leading digit — the 1.x numbers are
 * pre-publication development numbers, the same clause that lets the
 * changelog say "Breaking, with no aliases — nothing is published yet").
 * Docs-only, layout-only and bit-identical performance changes justify NO
 * bump. Verdicts:
 *
 *  - codec 1.0.0        fresh unit: the wire-format kit (LEB128 varints
 *                       signed and unsigned, tagged fields, COBS stuffing,
 *                       CRC-32 framing over std/hash) — nothing after.
 *  - io 1.0.0           fresh unit: the Reader/Writer cursor objects over
 *                       std/bytesio's endian surface — nothing after.
 *  - audio 1.0.1        patch — `resample` refuses an output length past the
 *                       i32 frame domain with BadParams (was a silent i32 wrap,
 *                       a wrong result); commit c16b80dc.
 *  - base64 1.0.1       patch — the non-canonical trailing-bit rejection was
 *                       dead code (both checks masked bits after shifting them
 *                       out, so "AB==" decoded as 00 against the documented
 *                       RFC 4648 §3.5 law); commit 785a09f3.
 *  - time 1.2.1         patch — `isNegative` answered true for every positive
 *                       sub-second duration (`seconds == 0 && nanos > 0` is
 *                       the wrong sign against the canonical form, whose
 *                       sign lives in seconds alone); the root cause of the
 *                       loaded-machine clock-pin flake (std/clock's
 *                       since(t2) spans truncate to whole ms, so any span
 *                       in [1ms, 1s) hit it).
 *  - bytesio 1.3.0      break rides the minor — `BIOErr` renamed `BioErr`
 *                       (changelog: "bytesio.BIOErr is
 *                       `BioErr`") after 1.2.0 set; extendFrom was 1.2.0.
 *  - checked 1.2.0      minor — the whole arithmetic surface (22 functions)
 *                       went `pub` ("all 22 functions of `std/checked.rho`
 *                       are `pub`", changelog) after 1.1.0 set.
 *  - checked 1.3.0      minor — the internals went trap-free under the debug
 *                       builds' overflow checks: the i32 forms compute
 *                       widened, the i64 checked forms delegate to the
 *                       builtin methods, the i64 wrapping forms reassemble
 *                       the wrapped value from 32-bit lanes. Surface
 *                       unchanged; the driver pins the results bit-exact in
 *                       release and the debug build runs the same grid
 *                       without a trap.
 *  - hash 1.1.0         minor — CRC-64 and SipHash-2-4 (`crc64`, `crc64Str`,
 *                       `siphash24`, `siphash24Str`) added after 1.0.0 set
 *                       (changelog: "Incremental UTF-8, CRC-64, SipHash-2-4").
 *  - image 1.0.1        patch — `encodePng` emits real DEFLATE instead of
 *                       stored blocks (pixels identical, valid PNG either
 *                       way: a fix invisible to a correct caller), and PPM
 *                       decode refuses zero dimensions and an i64-overflowing
 *                       raster (was a wrapped length check) — commit bfb40969
 *                       + c16b80dc.
 *  - ini 1.1.0          break rides the minor — `sectionCount`, `keyCount`,
 *                       `sectionNameBytes` removed ("Six pub functions with
 *                       zero consumers since birth are gone", changelog).
 *  - math 1.2.0         minor — `pi()` and `e()` constants added (changelog:
 *                       "std/math grows the named constants pi() and e()").
 *  - nn 1.1.0           minor — the training half (`mseGrad`,
 *                       `softmaxCrossEntropy[Grad]`, the three backward
 *                       passes, the three optimizers, `trainLoop`) and the
 *                       `NnErr.BadParams` variant added after 1.0.0 set.
 *  - props 1.1.0        break rides the minor — `genU32`/`genI64` removed
 *                       (same dogfood entry as ini; an idiom fix in the same
 *                       window is dominated by the break).
 *  - time 1.1.0         break rides the minor — `wholeSeconds` removed (same
 *                       dogfood entry).
 *
 * The remaining units stay at the version that introduced them: every
 * later change they carried was docs-only, formatter layout, or a
 * behavior-identical rewrite (the bit-intrinsics spelling entry pins its
 * own law: "Digests, streams and generated files are pinned unchanged").
 * text 1.4.0 covered the Latin-1 case-range addition (bfb40969); the bare
 * Some/None spelling restore (de0cca71) is internal spelling, not surface.
 * text 1.5.0 came out of showcase-survey row 7: the ASCII predicates
 * (isAsciiDigit/isAsciiHex/isAsciiWhitespace) take `char` where they took
 * i32 — a signature break, riding the minor pre-publication — with
 * isAsciiAlpha added in the same window (std/hex.digitVal keeps its i32
 * code spelling: a decimal-value lookup, not a predicate).
 * fmt 1.2.0 came out of survey row 8: `fixed(v, decimals)`, the
 * emitter's fixed-decimal form with the -0 snap, added over the exact
 * fixed path (additive; f64's toFixed bit-for-bit law untouched).
 * iter 1.5.0 added the lazy view's producers (the exit-shaped terminals
 * enumerate/chunks/windows/chain and the free lazyZip/lazyFlatten riding
 * the lazyMap clause) — additive over 1.4.0's view, every existing pin
 * unchanged. text 1.9.0 added the literal-seam fill-ins and one metric
 * (replaceFirst/splitN/splitOnce/editDistance) — additive over 1.8.0's
 * predicate split, the char-index law and every existing pin unchanged.
 * image 1.1.0 added the alpha toolkit: the RGBA surface, the Mask,
 * decodeRgba/encodePngRgba and the three moved alpha laws, all additive —
 * the RGB8 API untouched, its pins byte-identical. geom 1.2.0 added
 * fillRingsCov in the same window, the coverage twin sharing the fill's machinery
 * (the hard fill's own pins byte-identical through the shared-helper
 * refactor).
 * video 1.1.0 is the changelog-recorded y4m writer bump ("The unit moves
 * to 1.1.0."); geom and svg shipped at 1.0.0 (cf76b528) and took their
 * first minors when the arcs joined the svg subset and
 * the stroking surface joined both units; regex was fresh at 1.0.0 and took its first minor when the program moved into Cell cells (the inline-enums change).
 * sort 1.4.0, iter 1.1.0 and color 1.1.0 dropped the delegating compat
 * aliases (sort.concat/slice/copyOf, iter.reverse,
 * color.alphaOf/combineAlpha/blendChannel) — one home per
 * function (arrays/sort/image own the laws), a break riding the minor
 * pre-publication, the same clause ini/props/time rode.
 * design 1.0.0 is all new surface: the blend modes and the layer stack, the affine
 * drawImage, the multi-stop gradients, the coverage strokes and fills,
 * the outline-set text, built on std/image's alpha laws and
 * std/geom's Mat2d/coverage machinery with neither touched.
 * deque 1.2.0 re-laid the ring slots as Slot[T] wrapper cells and regex 1.1.0
 * moved its compiled program into one-field Cell cells (both the inline-enums
 * change: arrays refuse bare enum elements, so the enum rides a cell; pub
 * surfaces and every pin unchanged).
 * deque 1.1.0 and pqueue 1.1.0 moved the stateful surface onto the
 * structs: the wrappers grow the mut-self methods (`mut self` joined the
 * language 2026-12-17 with nothing in std using it) and the free spellings die in
 * the same minor — one home per operation again, pops answer Option[T]
 * (the survey W-9's tryPop note), break rides the minor pre-publication.
 * omap stayed 1.0.0 while its insert/remove kept returning new map values
 * (snapshot semantics, no stateful surface to migrate); 1.1.0 added the
 * presence and slot readers (omapHas/omapAt), a plain minor.
 */
const STD_UNIT_VERSIONS = {
  crypto: ["1.0.0", "added today: SHA-256 and SHA-512 with their RFC 2104 HMACs and the constant-time ctEqual, pure rho — the FIPS 180-4 and RFC 4231 published vectors pinned bit-exactly against node:crypto in tools/std-tests-crypto.test.mjs, the claimcheck crypto/ probes holding the same values through the pipeline"],
  canvas: ["1.0.0", "added today: the host's 2D drawing surface through eleven rho_canvas externs (create/close, the size reads, the paint state, fill/stroke rects, put/get ImageData as plain Bytes) — the Canvas value's drop hook closes the host surface, the pixel window is the call only, and refusals answer instead of trapping; the built-in software canvas rides rho run and rho test by default and --extern rho_canvas=<shim> replaces it, the std-tests-media.test.mjs canvas leg's pins"],
  securerandom: ["1.0.0", "added today: secureBytes(n) through the rho_securerandom host extern (the browser's crypto.getRandomValues, Node's crypto.randomBytes, --extern rho_securerandom=<shim> elsewhere) — n <= 0 clamps to the empty Bytes without a host call, and a host without the group refuses the module at instantiate naming the import, the std-tests-crypto.test.mjs securerandom leg's pins"],
  arrays: ["1.1.0", "minor: zip (position-wise pairs to the shorter side) and flatten (one level of nesting removed) added after 1.0.0; every existing pin unchanged"],
  atomic: ["1.0.0", "added today (todo 20 phase 1): the threads tier's atomic surface — regionBase, the i32/i64 load/store/add/cas primitives, pollI32/notifyI32, and the AtomicI32/AtomicI64 handles — every item #[cfg(threads)]-gated; compiled under the tier's declaration only, pinned by tools/threads.test.mjs"],
  audio: ["1.0.1", "patch: resample i32-wrap guard (c16b80dc)"],
  base64: ["1.0.1", "patch: canonical trailing-bit rejection was dead code (785a09f3)"],
  bench: ["1.0.0", "docs-only since 628eba0e"],
  bigint: ["1.0.0", "behavior-identical cleanups + docs only"],
  bits: ["1.2.0", "break->minor: the unsigned comparison emulation died — cmpU32/cmpU64 removed, the language builtins ult/ule/ugt/uge/ucmp are the ordering spelling now; the unsigned decimal spellings u32Decimal/u64Decimal and every reader/writer pin unchanged"],
  bitset: ["1.1.0", "minor: has added after 1.0.0 — the builtin Map/Set membership spelling, one function under two names with the historical test (which keeps its name and every pin); SWAR->popcount at 1.0.0 was behavior-identical (953587ae)"],
  bytesio: ["1.4.0", "1.3.0 was the break->minor BIOErr->BioErr rename; 1.4.0 added repeat (count bytes of one value, the plane-fill constructor the video showcase, the media examples and this unit's own driver kept spelling by hand) — additive, every existing pin unchanged"],
  case: ["1.0.0", "set at introduction (bfb40969); nothing after"],
  checked: ["1.3.0", "minor: the internals went trap-free under the debug builds' overflow checks — the i32 forms compute widened, the i64 checked forms delegate to the builtin methods, the i64 wrapping forms reassemble the wrapped value from 32-bit lanes; the surface is unchanged and the results stay bit-exact in every build"],
  clock: ["1.0.0", "docs-only since 628eba0e"],
  codec: ["1.0.0", "fresh unit: the wire-format kit — LEB128 varints (signed and unsigned), the tagged-field key shape, COBS byte stuffing and CRC-32 checksum framing over std/hash, decoding through std/io; nothing after"],
  color: ["1.1.0", "break->minor: alphaOf/combineAlpha/blendChannel removed after 1.0.0 — the alpha laws' one home is std/image, which overPx now calls directly"],
  design: ["1.0.0", "added today: the blend modes and the layer stack, the affine drawImage, the multi-stop gradients, the coverage strokes and fills, and the outline-set text — a fresh unit on std/image's alpha laws and std/geom's Mat2d/coverage machinery, neither touched"],
  csv: ["1.0.0", "docs/layout/showcase only"],
  decimal: ["1.0.0", "fresh unit: the money fixed-point — a value struct of sign, scale 0..=18 and five 30-bit limbs enforcing the i128 unscaled bound, the total saturating overflow law (fraction digits pay toward zero, then the sign's edge at scale 0, a/0 and 0/0 included), add/sub/mul over exact digit arrays, div and quantize in HalfAway and Banker modes, trunc/round/compare, the strict positioned parse answered as a (Dec, Option[DecErr]) pair, toDecimalString keeping the scale's trailing zeros, and toF64 delegating to fmt's published decimalToF64; the driver pins 539 lines against the JS BigInt twin in tools/std-tests-fmt-parse.test.mjs and the claimcheck decimal/ probes hold the laws leak-free; nothing after"],
  deque: ["1.2.0", "minor: 1.1.0 moved the stateful surface onto the impl methods (the free spellings and the Pop carrier deleted after 1.0.0, one home per operation, break rides the minor pre-publication); 1.2.0 re-laid the ring slots as Slot[T] wrapper cells — arrays refuse bare enum elements, so each slot is a one-field heap cell holding the Option, every update replaces the cell — the pub surface, answers and every existing pin unchanged (the inline-enums change)"],
  dsp: ["1.0.0", "comment-only + bit-exact SIMD audit"],
  webaudio: ["1.0.0", "added today: the host's offline audio graph — open a context, wire oscillator/noise/gain sources through the thirteen rho_webaudio externs, and render the destination mix out as plain f32 samples in Bytes; sources carry the lifetime law (a source stops when its window ends or the engine closes, the Drops release their graph side), the built-in software engine rides rho run and rho test by default and --extern rho_webaudio=<shim> replaces it, --wasmtime refuses an audio-reading module by name; the std-tests-media.test.mjs webaudio leg's pins hold the sine vector bit-identically against math.sin and the shipped AudioWorklet processor against the offline engine; nothing after"],
  webcodecs: ["1.0.0", "added today: the host's video frames and encoders through fifteen rho_webcodecs externs — frames in (a frame built from rho memory with its width, height, strides and pixel format stated at construction: rgba, bgra, i420 with its three plane strides; the buffer carrying the layout the strides spell), planes out (copyTo answering the plane's logical bytes, the strides applied per source row), frame pools (acquire/release over cleared packed frames; a frame released twice refuses, a frame used after its pool closed refuses, the strict close names the outstanding count, the drop hook releases the pool's frames with it), and encoders out over recorded transcripts (encode consuming the next recorded chunk under its key-frame request — a mismatching encode refuses positioned and moves nothing, the flushed chunk list byte-decodable through std/codec's field walker) — every refusal a positioned CodecErr naming the condition with the numbers where the law has them (ShortBytes carries needed vs given; CanvasMismatch carries the frame's stated canvas). The built-in group rides rho run and rho test by default (frames and pools on any host; the empty recorded farm until --webcodecs-transcripts <dir> names the JSON encoder fixtures; --extern rho_webcodecs=<shim> replaces it, --wasmtime refuses by name); the fixtures are recorded chunk transcripts (std/tests/fixtures/webcodecs) generated through the real codec, the driver's chunk pins byte-equal against codec.frameCrc32; nothing after"],
  serial: ["1.0.0", "added today: the host's serial ports through eight rho_serial externs (open with line settings, write/read, the DTR/RTS/break lines, the positioned error's exchange counter, liveness) over recorded transcripts — every refusal a positioned SerialErr naming the OS condition (no such device, busy, port not open, invalid argument, input/output error, would block), the Port's drop hook releases the host port mid-exchange, an explicit close answers once and later calls refuse named, and the built-in replay group rides rho run and rho test by default (the empty recorded farm until --serial-transcripts <dir> names the JSON fixtures; --extern rho_serial=<shim> replaces it, --wasmtime refuses by name); the fixtures are recorded byte transcripts (std/tests/fixtures/serial) the std-tests-serial.test.mjs leg replays, the driver's response pin byte-equal against the real codec's framing; nothing after"],
  webgl: ["1.0.0", "added today: the host's WebGL contexts through thirty-nine rho_webgl externs (create with the recorded size, the shader/program/buffer/texture pipeline, the fixed-function state, the two draws, the uniform*f uploads, the pixel read and the pinned state reads) over recorded transcripts — every refusal a positioned WebglErr naming the condition (no such context, context exists already, handle not live, invalid argument, replay mismatch), the Ctx's drop hook releases the host context with its whole resource pool (FramePool-shaped ownership; releases are registry events, never stream commands), a use after a delete and a second delete refuse named, and the built-in replay group rides rho run and rho test by default (the empty recorded farm until --webgl-transcripts <dir> names the JSON fixtures; --extern rho_webgl=<shim> replaces it, --wasmtime refuses by name); the fixtures are recorded command streams (std/tests/fixtures/webgl) whose bytes the generator built through the unit's own f32/i32 encoders and std/bytesio's 16-bit writer, the driver's frame pin decoded per pixel against the coverage law; nothing after"],
  fmt: ["1.5.0", "minor: fixed() added at 1.2.0, the emitter's fixed-decimal form with the -0 snap; 1.3.0 added text(), the no-truncation string twin (width and alignment, prec ignored — the shared default spec's prec 6 is a cut under str's positive-prec law); 1.4.0 added roundHalfAway(v, digits), the decimal reading of the interpolation's .N spec — the shortest round-trip decimal of the value rounds at its Nth digit, half away from zero, as a number (2.675 rounds to 2.68 where the binary-value spec prints 2.67); 1.5.0 published decimalToF64(dec, e10, neg), the exact decimal → double conversion the fixed and exponent paths share, under a name for std/decimal's toF64 (additive — one wrapper over the existing exactDecimalToDouble, every existing pin unchanged)"],
  font: ["1.0.0", "fresh unit; nothing after"],
  iter: ["1.5.0", "minor: 1.4.0 was the lazy view (iter.lazy + the Lazy[T, U] struct, filter/map/take composing by wrap, the fused-loop terminals, the free lazyMap cross-type projection); 1.5.0 added the lazy producers — the exit-shaped terminals enumerate (survivor-indexed pairs), chunks/windows (runs and sliding windows of n survivors), chain (the survivors then a second array, the tail riding whole past the take bound) and the free lazyZip/lazyFlatten cross-type projections (the lazyMap clause: a method cannot carry its own type parameter); every walk the same fused loop with the product's own arrays the only allocation, the eager combinators and every existing pin unchanged"],
  geom: ["1.2.0", "minor: fillRingsCov, the coverage twin of the fill, added after 1.1.0's strokeOutline/strokePath + LineCap/LineJoin (the hard fill's bytes pinned unchanged)"],
  hash: ["1.2.0", "minor: 1.1.0 added crc64/siphash24 (79daf8bf); 1.2.0 re-expressed u32Hex/u64Hex as one-line wrappers over hex.encodeI32(v, 8, false)/encodeI64(v, 16, false) — one home for the fixed-width nibble loop (the clause sort 1.4.0/iter 1.1.0/color 1.1.0 rode, pre-publication), output byte-identical with the hash driver pinning both spellings agreeing on the corners, the pub doc runs stating the wrapper shape"],
  linalg: ["1.0.0", "fresh unit: the 3D math surface over one generic set of value structs — Vec2/Vec3/Vec4, column-major Mat3/Mat4, Quat, the affine constructors (translate, axis-angle and euler rotations, scale, lookAt, perspective, ortho), the exact adjugate inverses, bounding boxes and spheres with ray hits, and the f16<->f32 bit conversions; the generic instantiations materialize per call site, and the transform loop's zero-allocation law rides the IR scan in tools/std-tests-nn.test.mjs; nothing after"],
  hex: ["1.2.0", "1.1.0 was docs + lint wiring only since bc6a6a14; 1.2.0 added encodeI32/encodeI64 (one integer's unsigned bit pattern as hexadecimal, zero-padded to a requested minimum width — the byte/unit/code-point spellings the encodings and bytesio examples, their pins and the digest pair kept spelling by hand) — additive, every existing pin unchanged"],
  image: ["1.2.0", "minor: 1.1.0 added the RGBA surface + Mask + decodeRgba/encodePngRgba + the alpha laws (the RGB8 API and its pins untouched); 1.2.0 added the media fill-ins — blurBox (the separable two-pass box blur, the deferred-division law making it bit-exact against the direct 2D box sum, pinned in-driver and against the JS oracle), erode3x3/dilate3x3/open3x3/close3x3 (the clamped-window min/max and their composites, the boundary laws by hand), histogramGray/histogramRgb (the fixed 256-bin counts, each total the pixel count), yuvFromRgb/rgbFromYuv (BT.601 full-range 16-bit fixed point, gray exact, the round trip within one per channel over every 2^24 color) and resizeBicubic (the Catmull-Rom twin of resizeBilinear, the grid points exact) — all additive, every existing pin unchanged"],
  inflate: ["1.1.0", "set by the DEFLATE work (bfb40969); docs/exact spelling after"],
  ini: ["1.1.0", "break->minor: three pub functions removed (1201868f)"],
  io: ["1.0.0", "fresh unit: the Reader (over Bytes, Array[byte] or a host stream, the end an Option, every failure a positioned IoErr that consumes nothing) and the Writer over a growable Bytes carrying bytesio's endian writes; nothing after"],
  json: ["1.5.0", "minor: 1.1.0 added the string-key spellings get/member/asText — the .intoBytes() tax carried at the boundary, asStr + from_bytes folded into one Option; 1.2.0 added obj (the sorted-construction spelling: a copy sorted by key bytes, so a hand-built object holds the parsed tree's laws) and serializeText (the canonical bytes as a string); 1.3.0 added the fallback reads getOr/atOr (the builtin Map's getOr law over the tree, the Null-stand-in walk shape the doc walks and their pins carried by hand); 1.4.0 deprecated bytesEqual/bytesCompare (the Bytes == and ordering operators are the equality/ordering spelling — marked in a # Deprecated section per spec/versions.md, changelog states the replacement and the earliest removal, 1.5.0), the unit's own member walks reading the operators directly, both fns kept working; 1.5.0 added the tree ↔ types surface — the `ToJson`/`FromJson` traits declared beside the Json type, `parseAs[T]` (parse plus the synthesized decode in one call), and the synthesized impls' whole shape law (field names as key-ordered keys, Option nullable, payload-less variants as strings, payload variants as tag-plus-values objects, tuples/arrays as arrays, member-named JErr at pos -1); parser, serializer, equality and every existing pin unchanged"],
  log: ["1.0.0", "added today: five levels (rank/name/parse) and the gate-plus-sink Logger — the default no-op sink gated at Info, any rho closure plugs in through setSink, atLevel guarding the caller's own formatting, calls/gated counting both sides of the gate; newHostLogger's sink calls rho_log.logWriteHost named only inside that closure (the dead-extern law pinned on the import sections both ways in tools/std-tests-core.test.mjs, whose host-sink leg runs against a real group); nothing after"],
  lru: ["1.0.0", "added today: the LRU and LFU caches over the builtin Map — one Cache[V] behind two constructors (newLru/newLfu), the use law (get re-stamps and takes mut self, peek/has observe), the O(n) scan eviction (the cycle-free shape — the textbook linked-list LRU is a reference cycle rho's deterministic RC cannot free), pairs in eviction order victim first, the cap<=0 degenerate law holding nothing and never trapping; the driver pins the twelve-law table in tools/std-tests-core.test.mjs and the claimcheck lru/ probes hold the laws leak-free; nothing after"],
  math: ["1.4.0", "minor: 1.3.0 added the scalar-integer family — abs/absI64, min/max/minI64/maxI64, clamp/clampI64/clampF64 (the integer shapes the tree kept re-spelling by hand: private copies in std/color, std/design, std/image, std/geom, std/audio); 1.4.0 added round, the ties-AWAY-FROM-ZERO integer rounding the builtin nearest (ties to even) does not carry; f64/f32 receivers keep the builtin abs/min/max methods, every float pin unchanged"],
  nn: ["1.1.0", "minor: training half + NnErr.BadParams after 1.0.0 (2cd5f7b5)"],
  omap: ["1.2.0", "minor: 1.1.0 added omapHas (the presence test, the builtin tables' has in the omap* voice) and omapAt (the entry at a slot, making the lowerBound/upperBound answers usable as range scans without a whole-map pairs copy) after 1.0.0's behavior-identical cleanups; 1.2.0 added omapGetOr (the builtin Map's getOr in the omap* voice — the counting read the showcases kept spelling omapGet(m, k).unwrapOr(fb) per line); the private slot test renamed slotHas, every existing pin unchanged"],
  parse: ["1.0.0", "idiom rewrites, output-identical"],
  parallel: ["1.0.0", "added today (todo 20 phase 2): the threads tier's data-parallel lane over std/atomic — the deterministic split (regionPlan/sliceStart/sliceLen), the chunk helpers, the copy kernels staging heap-array slices through the shared region as bit patterns, the publish/arrive/waitChunk handshake with workers parked between chunks, the shutdown + signalDone/waitDone partial publication, and the fold-in-worker-id-order combiners — every item #[cfg(threads)]-gated, compiled under the tier's declaration only, pinned by tools/parallel.test.mjs; nothing after"],
  pdf: ["1.0.0", "fresh unit; nothing after"],
  pqueue: ["1.1.0", "break->minor: the stateful surface became impl methods (push/pop, peek/len/isEmpty on the struct), the free spellings and the Popped carrier deleted after 1.0.0 (one home per operation, break rides the minor pre-publication; pop now answers Option[T], the survey's tryPop shape)"],
  props: ["1.1.0", "break->minor: genU32/genI64 removed (1201868f)"],
  random: ["1.2.0", "minor: 1.1.0 was set by the distributions work (bfb40969); 1.2.0 added the Rng object beside the pure functions — random.new(seed) and random.restore(snap), the impl Rng mut-self surface (nextInt/nextF64/nextGauss advancing the four words in place, save answering the Xo snapshot), the object's stream identical to the pure path's from the same seed; shuffle keeps its free-function spelling (a method cannot carry its own type parameter), the pure functions stay, every existing pin unchanged"],
  regex: ["1.1.0", "minor: 1.0.0 was the fresh unit; 1.1.0 moved the compiled program from bare Inst elements to one-field Cell heap cells (arrays refuse bare enum elements; one allocation per emitted instruction as before) and the per-instruction emit spellings into small scalar-arg helpers so the 100-deep nesting compile keeps its stack budget — the pub surface, answers and every existing pin unchanged (the inline-enums change)"],
  simd: ["1.0.0", "fresh unit (2ebf38d9); nothing after"],
  sort: ["1.5.0", "minor: byCmp added — the same stable merge sort over the Cmp SIGN closure (negative = a first), the survey's fix for the silent comparator-direction flip; sortBy's less convention and every existing pin unchanged"],
  svg: ["1.1.0", "minor: A/a arcs joined the subset, strokePath/SvgStroke/pathStrokes/Subpaths added after 1.0.0"],
  test: ["1.1.0", "minor: the mut self method form — suite() beside suiteNew, the checks and the verdicts as methods on the one suite object (every alias sees the count advance), and eq[T], the generic == check over the builtin structural equality plus a user Eq impl (no Show bound; records in place, so the receiver spelling rides it like a method call); the free functions stay as wrappers for one release, marked deprecated in their doc runs (each answers a fresh suite object over the caller's failures array, so the threaded spelling keeps its per-view counter law); 1.0.0 was docs + output-identical dogfood only"],
  tex: ["1.0.0", "fresh unit: the typesetting kernel; nothing after"],
  hyphen: ["1.0.0", "fresh unit: Liang's en-US patterns + matcher; nothing after"],
  text: ["1.9.0", "minor: 1.8.0 was the predicate split (isAsciiUpper/isAsciiLower/isAsciiAlnum); 1.9.0 added the literal-seam fill-ins and one metric — replaceFirst (the one-splice twin of replaceAll), splitN (the at-most-n-pieces cut: the first n - 1 separators cut, the remainder riding whole), splitOnce (the first cut as an Option pair, the empty separator cutting at position 0 under indexOf's law) and editDistance (Levenshtein under the unit cost law — a two-row DP over the characters, the rows min(na, nb) + 1 wide after the shorter string rides the columns); the char-index law and every existing pin unchanged"],
  time: ["1.2.1", "minor: 1.1.0 removed wholeSeconds (1201868f, break rides the minor pre-publication); 1.2.0 added the zero-padded civil spellings formatDate/formatTimeOfDay/formatCivil — the pieces stampBody already composed, now public with formatRfc3339 and parseRfc3339 unchanged; 1.2.1 patch: isNegative read every positive sub-second duration as negative (seconds == 0 && nanos > 0, the wrong sign against the canonical form — the loaded-machine clock-pin flake)"],
  unicode: ["1.0.0", "fresh unit: the NFC/NFD canonical forms over the generated UCD-18 tables (tools/unicode-tables.mjs, self-checked against the host normalize), the UAX #29 extended grapheme clusters (pinned against Intl.Segmenter) and the East Asian width column; the CJK script predicate keeps its home in std/text (the module-weight law keeps this unit off text's import edge); nothing after"],
  xml: ["1.0.0", "added today: the lenient XML/HTML tokenizer in rholex's recovery style — eight token kinds positioned by character index (the regex law), references riding raw, the eleven named recoveries pinned word-for-word by the hostile driver, the truncation and corruption sweeps at every position of a construct-complete document held to an independent JS oracle in tools/std-tests-core.test.mjs, the flat loop answering 10,000 nested tags and 10,000 stray '<' without a recursion or a trap; nothing after"],
  video: ["1.1.0", "changelog-recorded y4m bump; nothing after (20fdb486)"],
  wav: ["1.0.0", "output-identical dogfood + docs only"],
};

function declaredUnitVersion(unit) {
  const lines = readFileSync(`${ROOT}std/${unit}.rho`, "utf8").split("\n");
  const line = lines.find((l) => /^\/\/ version: \d+\.\d+\.\d+$/.test(l));
  assert.ok(line, `std/${unit}.rho carries no version line (shape law: tools/std-tests-core.test.mjs)`);
  return line.slice("// version: ".length);
}

describe("std unit versions (the pinned table)", () => {
  it("every std unit declares exactly its pinned version", () => {
    for (const [unit, [expected, why]] of Object.entries(STD_UNIT_VERSIONS)) {
      const got = declaredUnitVersion(unit);
      assert.equal(
        got,
        expected,
        `std/${unit} declares ${got}, the audit justifies ${expected} (${why}). ` +
          `If a change altered the unit's surface or behavior, bump the header and this row together; ` +
          `if not, the unit must not move (docs/layout/bit-identical changes never bump).`,
      );
    }
  });

  it("the audit table covers exactly the units on disk", () => {
    const onDisk = readdirSync(`${ROOT}std`, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".rho"))
      .map((e) => e.name.replace(/\.rho$/, ""))
      .sort();
    assert.deepEqual(Object.keys(STD_UNIT_VERSIONS).sort(), onDisk,
      "a std unit was added or removed without an audit row (a new unit ships at its introduction version; add its row here)");
  });
});
