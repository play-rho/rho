/**
 * Release metadata: every package's declared version and license file must
 * agree with the compiler's VERSION — the single source of truth for the
 * release version — and the internal dependency ranges must be the
 * `workspace:^` protocol, which `pnpm publish` replaces with published
 * `^x.y.z` ranges.
 *
 * The second half of the file is the std unit version audit (spec/versions.md,
 * "The standard library's units"): the table below is the audit of record,
 * computed 2026-12-18 by walking every unit's version line against its
 * history and the changelog. Any lane that changes a std unit's pub surface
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

const PACKAGES = ["compiler", "cli", "lsp", "playground", "vite-plugin", "std", "vscode", "site"];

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
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "std"]) {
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
          : pkg === "vite-plugin"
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
    for (const pkg of ["cli", "lsp", "playground", "vite-plugin"]) {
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
    // packages/site is owned by the website lane and carries no LICENSE copy.
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "std", "vscode"]) {
      assert.equal(readFileSync(`${ROOT}packages/${pkg}/LICENSE`, "utf8"), root, `packages/${pkg}`);
    }
  });

  it("each publishable package has a README", () => {
    for (const pkg of ["compiler", "cli", "lsp", "playground", "vite-plugin", "std"]) {
      const readme = readFileSync(`${ROOT}packages/${pkg}/README.md`, "utf8");
      assert.ok(readme.startsWith(`# @play-rho/${pkg === "cli" ? "cli" : pkg}`), `packages/${pkg}`);
    }
  });
});

/**
 * The std unit version audit of record (2026-12-18). Every row pins the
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
 *  - audio 1.0.1        patch — `resample` refuses an output length past the
 *                       i32 frame domain with BadParams (was a silent i32 wrap,
 *                       a wrong result); commit c16b80dc, audit round 3.
 *  - base64 1.0.1       patch — the non-canonical trailing-bit rejection was
 *                       dead code (both checks masked bits after shifting them
 *                       out, so "AB==" decoded as 00 against the documented
 *                       RFC 4648 §3.5 law); commit 785a09f3.
 *  - bytesio 1.3.0      break rides the minor — `BIOErr` renamed `BioErr`
 *                       (the camelCase lane, changelog: "bytesio::BIOErr is
 *                       `BioErr`") after 1.2.0 set; extendFrom was 1.2.0.
 *  - checked 1.2.0      minor — the whole arithmetic surface (22 functions)
 *                       went `pub` ("all 22 functions of `std/checked.rho`
 *                       are `pub`", changelog) after 1.1.0 set.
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
 *                       `NnErr::BadParams` variant landed after 1.0.0 set.
 *  - props 1.1.0        break rides the minor — `genU32`/`genI64` removed
 *                       (same dogfood entry as ini; an idiom fix in the same
 *                       window is dominated by the break).
 *  - time 1.1.0         break rides the minor — `wholeSeconds` removed (same
 *                       dogfood entry).
 *
 * The remaining units stay at the version their landing commit set: every
 * later change they carried was docs-only, formatter layout, or a
 * behavior-identical rewrite (the bit-intrinsics spelling entry pins its
 * own law: "Digests, streams and generated files are pinned unchanged").
 * text 1.4.0 covered the Latin-1 case-range addition (bfb40969); the bare
 * Some/None spelling restore (de0cca71) is internal spelling, not surface.
 * text 1.5.0 is the showcase-survey row-7 landing: the ASCII predicates
 * (isAsciiDigit/isAsciiHex/isAsciiWhitespace) take `char` where they took
 * i32 — a signature break, riding the minor pre-publication — with
 * isAsciiAlpha added in the same window (std/hex::digitVal keeps its i32
 * code spelling: a decimal-value lookup, not a predicate).
 * fmt 1.2.0 is the survey row-8 landing: `fixed(v, decimals)`, the
 * emitter's fixed-decimal form with the -0 snap, added over the exact
 * fixed path (additive; f64's toFixed bit-for-bit law untouched).
 * image 1.1.0 is the alpha lane's landing: the RGBA surface, the Mask,
 * decodeRgba/encodePngRgba and the three moved alpha laws, all additive —
 * the RGB8 API untouched, its pins byte-identical. geom 1.2.0 is the same
 * lane's fillRingsCov, the coverage twin sharing the fill's machinery
 * (the hard fill's own pins byte-identical through the shared-helper
 * refactor).
 * video 1.1.0 is the changelog-recorded y4m writer bump ("The unit moves
 * to 1.1.0."); geom and svg landed at 1.0.0 (cf76b528) and took their
 * first minors when the round-2 lane joined the arcs to the svg subset and
 * the stroking surface to both units; regex landed today at 1.0.0.
 * sort 1.4.0, iter 1.1.0 and color 1.1.0 are the stdalias lane's landing:
 * the delegating compat aliases (sort::concat/slice/copyOf, iter::reverse,
 * color::alphaOf/combineAlpha/blendChannel) are gone — one home per
 * function (arrays/sort/image own the laws), a break riding the minor
 * pre-publication, the same clause ini/props/time rode.
 * design 1.0.0 is the image-design toolkit lane's landing: the whole
 * unit is new surface (the blend modes and the layer stack, the affine
 * drawImage, the multi-stop gradients, the coverage strokes and fills,
 * the outline-set text), built on std/image's alpha laws and
 * std/geom's Mat2d/coverage machinery with neither touched.
 * deque 1.1.0 and pqueue 1.1.0 are the stdmut lane's landing: the
 * stateful wrappers grow the mut-self methods (`mut self` landed
 * 2026-12-17 with nothing in std using it) and the free spellings die in
 * the same minor — one home per operation again, pops answer Option[T]
 * (the survey W-9's tryPop note), break rides the minor pre-publication.
 * omap stays 1.0.0 on purpose: its insert/remove return new map values
 * (snapshot semantics), so there is no stateful surface to migrate.
 */
const STD_UNIT_VERSIONS = {
  arrays: ["1.1.0", "minor: zip (position-wise pairs to the shorter side) and flatten (one level of nesting removed) added after 1.0.0 (the stdux lane); every existing pin unchanged"],
  audio: ["1.0.1", "patch: resample i32-wrap guard (c16b80dc)"],
  base64: ["1.0.1", "patch: canonical trailing-bit rejection was dead code (785a09f3)"],
  bench: ["1.0.0", "docs-only since 628eba0e"],
  bigint: ["1.0.0", "behavior-identical cleanups + docs only"],
  bits: ["1.2.0", "break->minor: the unsigned comparison emulation died — cmpU32/cmpU64 removed (the unsigned-comparison lane; the language builtins ult/ule/ugt/uge/ucmp are the ordering spelling now), the unsigned decimal spellings u32Decimal/u64Decimal and every reader/writer pin unchanged"],
  bitset: ["1.0.0", "SWAR->popcount is behavior-identical (953587ae)"],
  bytesio: ["1.3.0", "break->minor: BIOErr renamed BioErr after 1.2.0"],
  case: ["1.0.0", "landed version (bfb40969); nothing after"],
  checked: ["1.2.0", "minor: 22 functions went pub (1201868f)"],
  clock: ["1.0.0", "docs-only since 628eba0e"],
  color: ["1.1.0", "break->minor: alphaOf/combineAlpha/blendChannel removed after 1.0.0 (the stdalias lane) — the alpha laws' one home is std/image, which overPx now calls directly"],
  design: ["1.0.0", "landed today (the image-design toolkit lane): the blend modes and the layer stack, the affine drawImage, the multi-stop gradients, the coverage strokes and fills, and the outline-set text — a fresh unit on std/image's alpha laws and std/geom's Mat2d/coverage machinery, neither touched"],
  csv: ["1.0.0", "docs/layout/showcase only"],
  deque: ["1.1.0", "break->minor: the stateful surface became impl methods (pushFront/pushBack/popFront/popBack + the readers), the free spellings and the Pop carrier deleted after 1.0.0 (the stdmut lane — one home per operation, break rides the minor pre-publication)"],
  dsp: ["1.0.0", "comment-only + bit-exact SIMD audit"],
  fmt: ["1.2.0", "minor: fixed() added, the emitter's fixed-decimal form with the -0 snap"],
  font: ["1.0.0", "fresh unit (the stdfont lane); nothing after"],
  iter: ["1.2.0", "minor: the concrete extremes max/min/maxI64/minI64/maxF64/minF64 added after 1.1.0 (the stdux lane — the three sums' precedent, one spelling per numeric type, None on empty); reverse had already gone to sort::reverse in 1.1.0, and the eager Array[T] combinators (map/filter/fold/sum/maxBy/minBy/count/any/all/position/take/drop/forEach) are unchanged"],
  geom: ["1.2.0", "minor: fillRingsCov, the coverage twin of the fill, landed after 1.1.0's strokeOutline/strokePath + LineCap/LineJoin (the alpha lane; the hard fill's bytes pinned unchanged)"],
  hash: ["1.1.0", "minor: crc64/siphash24 added after 1.0.0 (79daf8bf)"],
  hex: ["1.1.0", "docs + lint wiring only since bc6a6a14"],
  image: ["1.1.0", "minor: the RGBA surface + Mask + decodeRgba/encodePngRgba + the alpha laws landed after 1.0.1 (the alpha lane; the RGB8 API and its pins untouched)"],
  inflate: ["1.1.0", "set by the DEFLATE lane (bfb40969); docs/exact spelling after"],
  ini: ["1.1.0", "break->minor: three pub functions removed (1201868f)"],
  json: ["1.1.0", "minor: the string-key spellings get/member/asText added after 1.0.0 (the stdux lane) — the .intoBytes() tax carried at the boundary, asStr + from_bytes folded into one Option; parser, serializer, equality and every existing pin unchanged"],
  math: ["1.2.0", "minor: pi()/e() added after 1.1.0 (03246d0a)"],
  nn: ["1.1.0", "minor: training half + NnErr::BadParams after 1.0.0 (2cd5f7b5)"],
  omap: ["1.0.0", "behavior-identical cleanups + docs only"],
  parse: ["1.0.0", "idiom rewrites, output-identical"],
  pdf: ["1.0.0", "fresh unit (the stdpdf lane); nothing after"],
  pqueue: ["1.1.0", "break->minor: the stateful surface became impl methods (push/pop, peek/len/isEmpty on the struct), the free spellings and the Popped carrier deleted after 1.0.0 (the stdmut lane — one home per operation, break rides the minor pre-publication; pop now answers Option[T], the survey's tryPop shape)"],
  props: ["1.1.0", "break->minor: genU32/genI64 removed (1201868f)"],
  random: ["1.1.0", "set by the distributions lane (bfb40969); docs/exact spelling after"],
  regex: ["1.0.0", "landed today; nothing after"],
  simd: ["1.0.0", "fresh unit (2ebf38d9); nothing after"],
  sort: ["1.5.0", "minor: byCmp added (the ergonomics lane) — the same stable merge sort over the Cmp SIGN closure (negative = a first), the survey's fix for the silent comparator-direction flip; sortBy's less convention and every existing pin unchanged"],
  svg: ["1.1.0", "minor: A/a arcs joined the subset, strokePath/SvgStroke/pathStrokes/Subpaths landed after 1.0.0 (the geom round-2 lane)"],
  test: ["1.0.0", "docs + output-identical dogfood only"],
  tex: ["1.0.0", "fresh unit (the texcore lane): the typesetting kernel; nothing after"],
  hyphen: ["1.0.0", "fresh unit (the texcore lane): Liang's en-US patterns + matcher; nothing after"],
  text: ["1.7.0", "minor: the everyday parsing spellings added after 1.6.0 (the stdux lane) — lastIndexOf, stripPrefix/stripSuffix, splitWhitespace, lines and eqIgnoreCase; 1.6.0 had added breakPoints/lineBreaks/isCjkChar (the line-breaking lane, the curated UAX #14 subset)"],
  time: ["1.1.0", "break->minor: wholeSeconds removed (1201868f)"],
  video: ["1.1.0", "changelog-recorded y4m bump; nothing after (20fdb486)"],
  wav: ["1.0.0", "output-identical dogfood + docs only"],
};

function declaredUnitVersion(unit) {
  const lines = readFileSync(`${ROOT}std/${unit}.rho`, "utf8").split("\n");
  const line = lines.find((l) => /^\/\/ version: \d+\.\d+\.\d+$/.test(l));
  assert.ok(line, `std/${unit}.rho carries no version line (shape law: tools/std.test.mjs)`);
  return line.slice("// version: ".length);
}

describe("std unit versions (the audit of record)", () => {
  it("every std unit declares exactly its audited version", () => {
    for (const [unit, [expected, why]] of Object.entries(STD_UNIT_VERSIONS)) {
      const got = declaredUnitVersion(unit);
      assert.equal(
        got,
        expected,
        `std/${unit} declares ${got}, the audit justifies ${expected} (${why}). ` +
          `If a lane changed the unit's surface or behavior, bump the header and this row together; ` +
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
      "a std unit was added or removed without an audit row (a new unit lands at its landed version; add its row here)");
  });
});
