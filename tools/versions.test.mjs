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
import { join } from "node:path";
import { LIBRARIES } from "./package-catalog.mjs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The compiler's VERSION constant, read from its leaf module's source. */
function compilerVersion() {
  const source = readFileSync(`${ROOT}packages/compiler/src/version.ts`, "utf8");
  const match = /^export const VERSION = "(.+?)";$/m.exec(source);
  assert.ok(match, "packages/compiler/src/version.ts must export VERSION");
  return match[1];
}

/** Every manifest locked to the compiler's VERSION — the set the release workflow's verify step re-checks against the tag. */
const PACKAGES = [
  "compiler",
  "runtime",
  "resolver",
  "core",
  "cli",
  "lsp",
  "playground",
  "prettier-plugin-rho",
  "vite-plugin",
  "register",
  "esbuild-plugin",
  "webpack-plugin",
  "std",
  "rho-libs/collections",
  "rho-libs/binary",
  "rho-libs/crypto",
  "rho-libs/decimal",
  "rho-libs/csv",
  "rho-libs/ini",
  "rho-libs/xml",
  "rho-libs/graphics",
  "rho-libs/audio",
  "rho-libs/web",
  "rho-libs/nn",
  "rho-libs/kernels",
  "rho-libs/ndarray",
  "rho-libs/tensors",
  "vscode",
  "site",
  "realhw",
];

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
    for (const pkg of ["compiler", "runtime", "resolver", "core", "cli", "lsp", "playground", "prettier-plugin-rho", "vite-plugin", "register", "esbuild-plugin", "webpack-plugin", "std", ...LIBRARIES.map((lib) => `rho-libs/${lib.pkg}`)]) {
      const manifest_ = manifest(pkg);
      assert.ok(manifest_.description, `packages/${pkg}: description`);
      assert.ok(manifest_.name === `@play-rho/${pkg}` || manifest_.name === `@rho-libs/${pkg.slice("rho-libs/".length)}`, `packages/${pkg}: scope name`);
      assert.equal(manifest_.license, "MIT", `packages/${pkg}: license`);
      assert.ok(manifest_.repository?.url?.includes("github.com/play-rho/rho"), `packages/${pkg}: repository`);
      assert.ok(manifest_.bugs, `packages/${pkg}: bugs`);
      assert.ok(manifest_.homepage, `packages/${pkg}: homepage`);
      assert.deepEqual(manifest_.engines, { node: ">=24" }, `packages/${pkg}: engines`);
      assert.equal(manifest_.sideEffects, false, `packages/${pkg}: sideEffects`);
      if (pkg === "std" || pkg.startsWith("rho-libs/")) {
        // A pure rho source package authors no JavaScript surface: its
        // publication surface is rho source through rho.toml, so the
        // tracked package.json carries no exports table at all — a
        // .rho-reaching wildcard would expose the staged sources to npm's
        // module resolution, and the pack gate stages the plain projection
        // for exactly this reason.
        assert.equal(manifest_.exports, undefined, `packages/${pkg}: a pure rho package authors no JS surface`);
      } else {
        assert.ok(manifest_.exports || manifest_.bin, `packages/${pkg}: exports or bin`);
      }
      // The library packages build their tests into dist/test as well; only
      // dist/src ships. The CLI and the vite plugin build src only, so their
      // whole dist ships.
      const expectedDist =
        pkg === "std" || pkg.startsWith("rho-libs/")
          ? // A source package ships its manifest (rho.toml — the authored
            // authority the publication projects), its source root (src,
            // the tree the manifest declares), the README and the license.
            // The exact module set under src/ is the catalog test's law;
            // the compile cache never ships: a local compile of a directory
            // unit writes .rho-cache beside its mod.rho, and the whole-dir
            // entry would carry it into every tarball without the negation.
            ["rho.toml", "src", "README.md", "LICENSE", "!**/.rho-cache"]
          : pkg === "cli"
          ? ["dist", "README.md", "LICENSE", "!**/.rho-cache"]
          : // The bundler/loader integrations build src only, like the CLI;
            // the runtime package builds its flat src the same way.
            pkg === "runtime" || pkg === "resolver" || pkg === "vite-plugin" || pkg === "register" || pkg === "esbuild-plugin" || pkg === "webpack-plugin" || pkg === "prettier-plugin-rho"
            ? ["dist", "README.md", "LICENSE"]
              : pkg === "core"
                ? // The core package ships its generated surface record — the
                  // runtime registry the compiler embeds — beside the docs;
                  // no build exists to ship.
                  ["SURFACE.md", "README.md", "LICENSE"]
                : ["dist/src", "README.md", "LICENSE"];
      assert.deepEqual(manifest_.files, expectedDist, `packages/${pkg}: files whitelist`);
      // The publish-time hook is the per-package prepack: it builds this
      // package and its declared workspace dependencies only (the closure
      // the tarball needs), never a workspace-wide build or suite — that
      // was the shape that timed every publish job out. The whole-tree
      // tests live in the release gate, not on the publish path.
      assert.equal(
        manifest_.scripts.prepublishOnly,
        undefined,
        `packages/${pkg}: the workspace-wide prepublishOnly hook must stay gone`,
      );
      assert.equal(
        manifest_.scripts.prepack,
        `pnpm --filter ${manifest_.name}... run build`,
        `packages/${pkg}: prepack builds the package's own closure`,
      );
    }
  });

  it("internal dependencies use the workspace:^ protocol", () => {
    for (const pkg of ["cli", "lsp", "playground", "prettier-plugin-rho", "vite-plugin", "register", "esbuild-plugin", "webpack-plugin", "resolver"]) {
      const deps = manifest(pkg).dependencies ?? {};
      for (const [name, range] of Object.entries(deps)) {
        if (name.startsWith("@play-rho/")) {
          assert.equal(range, "workspace:^", `packages/${pkg}: ${name}`);
        }
      }
    }
  });

  it("non-publishable packages are marked private", () => {
    assert.equal(manifest("core").private, true, "packages/core: private");
    assert.equal(manifest("vscode").private, true, "packages/vscode: private");
    assert.equal(manifest("site").private, true, "packages/site: private");
    assert.equal(manifest("vscode").name, "rho", "packages/vscode: the extension is a VSIX, not an npm package");
  });

  it("each publishable package's LICENSE is a copy of the root LICENSE", () => {
    const root = readFileSync(`${ROOT}LICENSE`, "utf8");
    // packages/site is private (built static files, never published) and carries no LICENSE copy.
    for (const pkg of ["compiler", "runtime", "resolver", "core", "cli", "lsp", "playground", "prettier-plugin-rho", "vite-plugin", "register", "esbuild-plugin", "webpack-plugin", "std", "vscode", ...LIBRARIES.map((lib) => `rho-libs/${lib.pkg}`)]) {
      assert.equal(readFileSync(`${ROOT}packages/${pkg}/LICENSE`, "utf8"), root, `packages/${pkg}`);
    }
  });

  it("each publishable package has a README", () => {
    for (const pkg of ["compiler", "runtime", "resolver", "core", "cli", "lsp", "playground", "prettier-plugin-rho", "vite-plugin", "register", "esbuild-plugin", "webpack-plugin", "std", ...LIBRARIES.map((lib) => `rho-libs/${lib.pkg}`)]) {
      const readme = readFileSync(`${ROOT}packages/${pkg}/README.md`, "utf8");
      const name = pkg.startsWith("rho-libs/")
        ? `@rho-libs/${pkg.slice("rho-libs/".length)}`
        : `@play-rho/${pkg}`;
      assert.ok(readme.startsWith(`# ${name}`), `packages/${pkg}`);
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
/* The packages law (spec/versions.md): a module's version is its package's
 * `[package]` version — every source of every library package releases at
 * the toolchain's one version, and no source carries a `// version:` line
 * (nothing reads one; the package manifest holds the only version). The
 * former per-unit audit table rode the version lines the codemod deleted.
 */
describe("the package sources carry no version lines", () => {
  it("no .rho source under any package spells a // version: line", () => {
    const dirs = [join(ROOT, "packages", "std", "src"), join(ROOT, "packages", "rho-libs")];
    const sources = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "tests" || entry.name === "node_modules") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".rho")) sources.push(full);
      }
    };
    for (const dir of dirs) walk(dir);
    assert.ok(sources.length > 30, "the walk found the library sources");
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      assert.ok(!/^\/\/ version: \d+\.\d+\.\d+$/m.test(text), `${file} carries a version line`);
    }
  });

  it("every source package's files list is the manifest, the source root, the README and the license", () => {
    // The publication law: a rho source package ships rho.toml (the authored
    // authority), its source root, the README and the license — nothing
    // else. The module set under src/ is the catalog test's law, not this
    // one; the negation keeps a dev compile's .rho-cache out of the
    // tarballs.
    for (const lib of LIBRARIES) {
      const pkgDir = join(ROOT, "packages", "rho-libs", lib.pkg);
      const manifest_ = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
      assert.deepEqual(
        [...manifest_.files].sort(),
        ["!**/.rho-cache", "LICENSE", "README.md", "rho.toml", "src"],
        `@rho-libs/${lib.pkg}: the files list must be the publication set`,
      );
    }
  });
});
