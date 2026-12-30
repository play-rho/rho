// The capability design's std-level pins: the identical-results
// law for every accelerated/baseline pair std ships (the accelerated arm
// under #[cfg(simd)] through the lane-typed windows, the baseline under
// #[cfg(not(simd))] — the same program compiles under both builds and the
// runs agree byte for byte with a JS oracle), the empty-import-object
// instantiation law (every unit the capability page marks pure compiles
// under `features = []` and instantiates from `{}` — the tier design's
// acceptance), and the generated page's freshness
// (the engine cross included: the committed engine grid is the probes' own
// answers).
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  hostGroupLabel,
  HOST_GROUP_NAMES,
  instantiateRho,
  readRhoAbi,
  run,
  WASI_TIERS,
  WASM_FEATURES,
} from "../packages/compiler/dist/src/index.js";
import { BOUND_HOST_GROUPS } from "../packages/playground/dist/src/core.js";
import {
  ENGINE_GRID,
  engineCross,
  playgroundMarking,
  renderCapabilitiesPage,
  stdUnits,
  unitCapabilities,
} from "./capabilities-page.mjs";
import {
  nodeProbeGrid,
  wasmtimeProbeGrid,
  wasmtimeProbeSkipReason,
} from "./enginematrix.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(root, "packages", "std");

/** The std-resolving compile the CLI and the std tests both spell. */
const resolveStd = diskResolver();
// The whole repo table: the capability drivers compile against the real
// units — image and nn live in their packages now, and the resolver pulls
// only the modules a driver actually imports.
// The scope dir is deliberately not the repository root: the root carries
// the legacy std/ tree beside the std dependency's root, and a scope dir
// holding a physical std/ would answer a routed import twice.
const STD_SCOPES = [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }];

function stdProject(source, build) {
  return compileProject(source, {
    path: join(root, "tools", "caps-probe.rho"),
    resolve: resolveStd,
    scopes: STD_SCOPES,
    ...(build !== undefined ? { build } : {}),
  });
}

// ---------------------------------------------------------------------------
// The PNG fixture: grayscale 8-bit, 37 columns (two full 16-byte windows per
// row plus a 5-byte tail, so both of copyRow16's loops move bytes), four
// rows, filter type 1 (Sub) so the defilter reads the copied scanline back.
// ---------------------------------------------------------------------------

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function grayPng(width, height, pixelOf, filterType = 1) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc(height * (width + 1));
  let at = 0;
  for (let y = 0; y < height; y++) {
    raw[at++] = filterType; // 1 = Sub (the defilter reads prev bytes of `cur`), 2 = Up
    if (filterType === 1) {
      let decodedLeft = 0;
      for (let x = 0; x < width; x++) {
        const pixel = pixelOf(x, y);
        raw[at++] = (pixel - decodedLeft) & 255; // Sub's delta: subtraction mod 256
        decodedLeft = pixel;
      }
    } else {
      for (let x = 0; x < width; x++) {
        const above = y === 0 ? 0 : pixelOf(x, y - 1);
        raw[at++] = (pixelOf(x, y) - above) & 255; // Up's delta: the byte above, mod 256
      }
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A deterministic spread over the byte domain: every value shows up, so a
// mis-copied byte moves the checksum loudly.
const WIDTH = 37;
const HEIGHT = 4;
function pixelOf(x, y) {
  let v = (x * 73 + y * 151 + 11) & 255;
  v = v ^ (v >> 5);
  return v & 255;
}
const PNG = grayPng(WIDTH, HEIGHT, pixelOf);

// The decode driver: one hex literal in, one checksum line out, the image
// dropped before exit (the leak check rides run()).
const DRIVER = `import "graphics/image";
import "std/hex";

fn main() -> i32 {
  match hex.decode("${PNG.toString("hex")}") {
    Ok(bytes) => {
      match image.decodePng(bytes) {
        Ok(img) => {
          let mut sum: i64 = 0;
          let n = img.width * img.height * 3;
          let mut i = 0;
          while i < n {
            sum += img.pixels[i] as i64;
            i += 1;
          }
          println("decoded \${img.width}x\${img.height} sum=\${sum}");
          0
        }
        Err(e) => {
          println("err \${image.errMsg(e)} @\${image.errPos(e)}");
          1
        }
      }
    }
    Err(e) => {
      println("hexerr");
      1
    }
  }
}
`;

describe("capabilities: the pilot's identical-results law (graphics/image copyRow16)", () => {
  it("the accelerated arm (default build) and the baseline arm (features: []) decode identically", async () => {
    const accelerated = await run(DRIVER, { path: join(root, "tools", "caps-probe.rho"), resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(accelerated.ok, true, `accelerated run failed: ${accelerated.error}`);
    assert.equal(accelerated.exit, 0, `accelerated main exited ${accelerated.exit}`);
    const baseline = await run(DRIVER, {
      path: join(root, "tools", "caps-probe.rho"),
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { features: [] },
    });
    assert.equal(baseline.ok, true, `baseline run failed: ${baseline.error}`);
    assert.equal(baseline.exit, 0, `baseline main exited ${baseline.exit}`);
    // The JS oracle answers the checksum from the fixture's own recurrence
    // (the Sub defilter is the inverse of the encoded delta): the pin is
    // not just that the arms agree, it is that they agree on the truth.
    let expectedSum = 0;
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        expectedSum += pixelOf(x, y);
      }
    }
    // decodePng expands a grayscale fixture to RGB: each decoded byte
    // lands three times in `img.pixels`.
    assert.equal(accelerated.stdout.trim(), `decoded ${WIDTH}x${HEIGHT} sum=${expectedSum * 3}`);
    assert.match(accelerated.stdout, /^decoded 37x4 sum=\d+\n$/);
    assert.equal(
      accelerated.stdout,
      baseline.stdout,
      "both arms must decode the same PNG byte-for-byte",
    );
    // The arms are genuinely different shapes: the default build carries
    // v128 (the accelerated arm compiled), the no-features build records
    // none and instantiates from the empty import object.
    const accelProject = stdProject(DRIVER);
    assert.equal(accelProject.result.ok, true);
    assert.deepEqual(readRhoAbi(accelProject.result.wasm).features, ["simd"]);
    const baseProject = stdProject(DRIVER, { features: [] });
    assert.equal(baseProject.result.ok, true, baseProject.result.diagnostics.map((d) => d.message).join("; "));
    assert.deepEqual(readRhoAbi(baseProject.result.wasm).features, []);
    // The driver's status main carries the `_start` wrapper, whose
    // proc_exit import records the streams tier (the fixed imports record
    // their tier beside the wasm features — the [host] wasi recording
    // law); the wasm FEATURE claim above stays the empty set.
    assert.deepEqual(readRhoAbi(baseProject.result.wasm).capabilities, ["wasi-streams"]);
    const instance = await instantiateRho(baseProject.result.wasm.slice(), () => {});
    assert.ok(instance.exports.memory, "instantiated from the empty import object");
  });
});

// ---------------------------------------------------------------------------
// The Up-filter fixture: 65 541 columns, two rows, filter type 2 (Up). The
// second row's addPrevRow16 walk sees every byte pair: pixel (x, row 0) is
// x % 256 and pixel (x, row 1) is x / 256, so the defilter's cur-byte runs
// over 0..255 against every prev-byte 0..255 — all 65 536 pairs land in the
// row of 65 541 bytes (the five extra cover the wrap past 255), the 16-byte
// window loop and its scalar tail both move bytes, and the JS oracle holds
// the checksum to the recurrence, not just to arm agreement.
// ---------------------------------------------------------------------------

const UP_WIDTH = 65541;
const UP_HEIGHT = 2;
function upPixel(x, y) {
  return y === 0 ? x % 256 : Math.floor(x / 256) % 256;
}
const UP_PNG = grayPng(UP_WIDTH, UP_HEIGHT, upPixel, 2);
const UP_DRIVER = `import "graphics/image";
import "std/hex";

fn main() -> i32 {
  match hex.decode("${UP_PNG.toString("hex")}") {
    Ok(bytes) => {
      match image.decodePng(bytes) {
        Ok(img) => {
          let mut sum: i64 = 0;
          let n = img.width * img.height * 3;
          let mut i = 0;
          while i < n {
            sum += img.pixels[i] as i64;
            i += 1;
          }
          println("decoded \${img.width}x\${img.height} sum=\${sum}");
          0
        }
        Err(e) => {
          println("err \${image.errMsg(e)} @\${image.errPos(e)}");
          1
        }
      }
    }
    Err(e) => {
      println("hexerr");
      1
    }
  }
}
`;

describe("capabilities: the pairs' identical-results law (graphics/image addPrevRow16)", () => {
  it("the Up-filter walk over all 65536 byte pairs decodes identically under both builds, against the oracle", async () => {
    const accelerated = await run(UP_DRIVER, { path: join(root, "tools", "caps-probe.rho"), resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(accelerated.ok, true, `accelerated run failed: ${accelerated.error}`);
    assert.equal(accelerated.exit, 0, `accelerated main exited ${accelerated.exit}`);
    const baseline = await run(UP_DRIVER, {
      path: join(root, "tools", "caps-probe.rho"),
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { features: [] },
    });
    assert.equal(baseline.ok, true, `baseline run failed: ${baseline.error}`);
    assert.equal(baseline.exit, 0, `baseline main exited ${baseline.exit}`);
    // The JS oracle defilters the fixture by its own recurrence (row 0's
    // prev is zeros, row 1 adds the byte above mod 256) and expands the
    // grayscale to RGB the way decodePng does.
    let expectedSum = 0;
    for (let y = 0; y < UP_HEIGHT; y++) {
      for (let x = 0; x < UP_WIDTH; x++) {
        expectedSum += upPixel(x, y);
      }
    }
    expectedSum *= 3;
    assert.equal(accelerated.stdout.trim(), `decoded ${UP_WIDTH}x${UP_HEIGHT} sum=${expectedSum}`);
    assert.equal(
      accelerated.stdout,
      baseline.stdout,
      "both arms must decode the same PNG byte-for-byte",
    );
    // The default build carries the pair's v128 arm; the no-features build
    // records no FEATURE — the capability list carries the wrapper's tier
    // (the drivers' status mains; see the PNG leg's note).
    const accelProject = stdProject(UP_DRIVER);
    assert.deepEqual(readRhoAbi(accelProject.result.wasm).features, ["simd"]);
    const baseProject = stdProject(UP_DRIVER, { features: [] });
    assert.deepEqual(readRhoAbi(baseProject.result.wasm).features, []);
    assert.deepEqual(readRhoAbi(baseProject.result.wasm).capabilities, ["wasi-streams"]);
  });
});

// ---------------------------------------------------------------------------
// The nn/nn pair: every accelerated kernel carries its baseline arm, so the
// unit's own api drivers (the same sources tools/std-tests-nn.test.mjs pins
// against Math.fround oracles on the default side) run under both builds and
// must print byte-for-byte identical lines. The default build carries simd in
// the abi; the no-features build is pure and instantiates from the empty
// import object.
// ---------------------------------------------------------------------------

const NN_DRIVERS = ["nn_api.rho", "nn_scale_api.rho", "nn_train.rho"];

describe("capabilities: the pairs' identical-results law (nn/nn)", () => {
  for (const name of NN_DRIVERS) {
    it(`${name} runs identically under the default build and features: []`, async () => {
      const source = readFileSync(join(stdDir, "tests", name), "utf8");
      // The driver sits in the repo's legacy std/ tree, but the compile's
      // routed std resolves through the catalog: the probe spelling rides
      // the tools dir so the physical climb never answers a routed import
      // from the same-named legacy copy beside it.
      const compile = (build) =>
        compileProject(source, {
          path: join(root, "tools", name),
          resolve: resolveStd,
          scopes: STD_SCOPES,
          ...(build !== undefined ? { build } : {}),
        });
      const outputs = [];
      for (const build of [undefined, { features: [] }]) {
        const project = compile(build);
        assert.equal(
          project.result.ok,
          true,
          `${name} must compile under ${build === undefined ? "the default build" : "features = []"}: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
        );
        let stdout = "";
        const instance = await instantiateRho(project.result.wasm.slice(), (t) => {
          stdout += t;
        });
        const main = instance.exports.main;
        assert.ok(typeof main === "function");
        assert.equal(Number(main()), 0, `${name}'s driver main returned non-zero`);
        assert.equal(instance.exports.__rho_live_objects(), 0, `${name}'s driver leaked`);
        outputs.push(stdout);
      }
      assert.equal(outputs[0], outputs[1], `${name} must print the same lines under both builds`);
      // The default build records the accelerated tier; the no-features
      // build is pure (nn_api is the representative probe).
      const accelProject = compile(undefined);
      assert.deepEqual(readRhoAbi(accelProject.result.wasm).features, ["simd"]);
      const baseProject = compile({ features: [] });
      assert.deepEqual(readRhoAbi(baseProject.result.wasm).features, []);
      // The wrapper's tier rides the capability list (the fixture's status
      // main); the FEATURE claim above stays the empty set.
      assert.deepEqual(readRhoAbi(baseProject.result.wasm).capabilities, ["wasi-streams"]);
      if (name === "nn_api.rho") {
        const instance = await instantiateRho(baseProject.result.wasm.slice(), () => {});
        assert.ok(instance.exports.memory, "instantiated from the empty import object");
      }
    });
  }
});

// ---------------------------------------------------------------------------
// The SIMD twins' pairs: the hot std routines' accelerated arms
// (the FIR in audio/dsp first). The same identical-results law the nn
// pairs carry: the driver compiles and runs under the default build (the
// accelerated arm) and under features: [] (the baseline arm), prints
// byte-for-byte identical lines (the twin agrees with its scalar twin bit
// for bit — the in-code checks hold both arms to the same naive
// reference), leaks nothing, and the two builds record the tier in the
// abi.
// ---------------------------------------------------------------------------

const SIMD_TWIN_DRIVERS = ["dsp_simd_api.rho", "audio_simd_api.rho", "yuv_simd_api.rho"];

describe("capabilities: the pairs' identical-results law (the SIMD twins)", () => {
  for (const name of SIMD_TWIN_DRIVERS) {
    it(`${name} runs identically under the default build and features: []`, async () => {
      const source = readFileSync(join(stdDir, "tests", name), "utf8");
      // The driver sits in the repo's legacy std/ tree, but the compile's
      // routed std resolves through the catalog: the probe spelling rides
      // the tools dir so the physical climb never answers a routed import
      // from the same-named legacy copy beside it.
      const compile = (build) =>
        compileProject(source, {
          path: join(root, "tools", name),
          resolve: resolveStd,
          scopes: STD_SCOPES,
          ...(build !== undefined ? { build } : {}),
        });
      const outputs = [];
      for (const build of [undefined, { features: [] }]) {
        const project = compile(build);
        assert.equal(
          project.result.ok,
          true,
          `${name} must compile under ${build === undefined ? "the default build" : "features = []"}: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
        );
        let stdout = "";
        const instance = await instantiateRho(project.result.wasm.slice(), (t) => {
          stdout += t;
        });
        const main = instance.exports.main;
        assert.ok(typeof main === "function");
        assert.equal(Number(main()), 0, `${name}'s driver main returned non-zero`);
        assert.equal(instance.exports.__rho_live_objects(), 0, `${name}'s driver leaked`);
        outputs.push(stdout);
      }
      assert.equal(outputs[0], outputs[1], `${name} must print the same lines under both builds`);
      const accelProject = compile(undefined);
      assert.deepEqual(readRhoAbi(accelProject.result.wasm).features, ["simd"]);
      const baseProject = compile({ features: [] });
      assert.deepEqual(readRhoAbi(baseProject.result.wasm).features, []);
    });
  }
});

describe("capabilities: the empty-import-object instantiation law", () => {
  // A representative set of the units the capability page marks pure, each
  // exercised through one real call so DCE keeps the unit's code (and its
  // import surface) reachable — the module must instantiate from `{}` on
  // the bare host, no clock, no console, nothing bound. The page's own rows
  // decide membership: a unit that gains a capability joins the non-pure
  // side and this set's driver moves with it.
  const DRIVERS = [
    ["arrays", `import "std/arrays";\nfn main() -> i32 {\n  let xs = arrays.repeat(7, 4);\n  let mut sum = 0;\n  for v in xs { sum += v; }\n  println("\${sum}");\n  0\n}`],
    ["hex", `import "std/hex";\nfn main() -> i32 {\n  println("\${hex.encodeStr("rust", true)}");\n  0\n}`],
    ["json", `import "std/json";\nfn main() -> i32 {\n  match json.parse("[1, 2, 3]".intoBytes()) {\n    Ok(v) => println("ok \${v.arrLen()}"),\n    Err(e) => println("err \${e.errMsg()}"),\n  }\n  0\n}`],
    ["math", `import "std/math";\nfn main() -> i32 {\n  println("\${math.abs(-4)} \${math.sqrt(4.0)}");\n  0\n}`],
    ["geom", `import "graphics/geom";\nfn main() -> i32 {\n  let m = geom.matTranslate(3.0, 4.0);\n  println("\${m.e} \${m.f}");\n  0\n}`],
    // The simd driver imports the gated family whole — the front door
    // beside both sub-modules and the mathsimd lane unit, the three faces
    // the gate doc names: every one compiles to an empty module under a
    // no-features build, and the import stays clean.
    ["simd", `import "std/simd";\nimport "std/simd/typed";\nimport "std/simd/raw";\nimport "std/mathsimd";\nfn main() -> i32 { 0 }`],
  ];

  for (const [unit, driver] of DRIVERS) {
    it(`${unit} instantiates from the empty import object under a no-features build`, async () => {
      const project = stdProject(driver, { features: [] });
      assert.equal(
        project.result.ok,
        true,
        `${unit} must compile under features = []: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
      );
      // The pure law: no wasm FEATURE recorded, nothing probed, nothing
      // bound. (The capability list carries the wrapper's wasi-streams —
      // the drivers' status mains — not a host-group need; the
      // instantiateRho call below binds nothing fs and still loads.)
      assert.deepEqual(readRhoAbi(project.result.wasm).features, []);
      assert.deepEqual(readRhoAbi(project.result.wasm).capabilities, ["wasi-streams"]);
      assert.equal(project.result.diagnostics.length, 0);
      let stdout = "";
      const instance = await instantiateRho(project.result.wasm.slice(), (t) => {
        stdout += t;
      });
      const main = instance.exports.main;
      assert.ok(typeof main === "function", "main exported");
      assert.equal(Number(main()), 0, `${unit}'s driver main returned non-zero`);
      assert.ok(stdout.length > 0 || unit === "simd", `${unit}'s driver printed nothing`);
    });
  }

  it("the page's pure rows all answer the drivers' law (membership cross-check)", () => {
    // The generator's rows and this file's driver list must agree on the
    // representative units: a unit that stops being pure makes the driver
    // fail loudly above, and a driver left behind for a unit the page no
    // longer calls pure fails HERE. std/simd is the SIMD family's front
    // door and reads pure on the page by design: the file defines nothing —
    // the gated surface lives in its std/simd/typed and std/simd/raw
    // sub-modules (not page rows; the tier they carry is recorded in the
    // emitted rho_abi on use) — so the driver pins exactly the pure law.
    const page = renderCapabilitiesPage();
    const pureUnits = new Set(
      [...page.matchAll(/^\| `([a-z0-9]+)` \| \*\*pure\*\* \|/gm)].map((m) => m[1]),
    );
    for (const [unit] of DRIVERS) {
      assert.ok(
        pureUnits.has(unit),
        `${unit} is not pure on the page — move its driver to the non-pure side`,
      );
    }
    // And the pilot unit is NOT pure: its accelerated arm is the point.
    assert.ok(!pureUnits.has("image"), "image carries the simd arm and must not read pure");
  });
});

describe("capabilities: the generated page's freshness", () => {
  it("docs/capabilities.md matches the std tree's render exactly", () => {
    const onDisk = readFileSync(join(root, "docs", "capabilities.md"), "utf8");
    assert.equal(
      onDisk,
      renderCapabilitiesPage(),
      "docs/capabilities.md is stale — regenerate: node tools/capabilities-page.mjs",
    );
  });
});

describe("capabilities: the page's engine cross is the probes' own answers", () => {
  // The committed grid (the rows docs/engine-matrix.md publishes) must not
  // drift from the probe bytes the glue refuses on: the Node row is
  // re-answered in-process on every run, the wasmtime row whenever a
  // wasmtime is on PATH (the engine legs' skip law), and the cross's
  // per-engine verdicts are recomputed from the unit rows.
  const page = renderCapabilitiesPage();
  const rows = stdUnits().map((unit) => unitCapabilities(unit));
  const cross = engineCross(rows);

  it("the committed Node row answers exactly what the in-process probes answer", () => {
    const live = nodeProbeGrid();
    // The committed row spells the engine with its capital N; the probe row
    // answers under its own spelling, so the match is by prefix.
    const row = cross.find((r) => r.engine.toLowerCase().startsWith("node"));
    assert.ok(row !== undefined, "the Node engine row is missing from the committed grid");
    for (const [tier, answer] of Object.entries(live.probes)) {
      assert.equal(
        row.probes[tier],
        answer,
        `the committed ${live.engine} cell for ${tier} (${row.probes[tier]}) disagrees with the live probe (${answer})`,
      );
    }
  });

  it("the committed wasmtime row answers exactly what the probes answer, when one is on PATH", { skip: wasmtimeProbeSkipReason() }, () => {
    const live = wasmtimeProbeGrid();
    // The committed row spells the engine's role, not the binary path; the
    // name starts with the engine.
    const row = cross.find((r) => r.engine.startsWith("wasmtime"));
    assert.ok(row !== undefined, "the wasmtime engine row is missing from the committed grid");
    for (const [tier, answer] of Object.entries(live.probes)) {
      assert.equal(row.probes[tier], answer, `the committed wasmtime cell for ${tier} (${row.probes[tier]}) disagrees with the live probe (${answer})`);
    }
  });

  it("every pure unit runs on every committed engine row, and no committed row refuses a unit the probes answer", () => {
    for (const row of cross) {
      for (const { unit, missing } of row.refused) {
        const unitRow = rows.find((r) => r.unit === unit);
        assert.ok(unitRow !== undefined, `the cross refuses ${unit}, which is not a unit row`);
        // Every missing tier must be real: the unit names it and the grid
        // genuinely answers no. (Today no unit is refused — the grid answers
        // yes to everything probeable — so this walk proves the law's shape.)
        for (const tier of missing) {
          assert.ok(unitRow.features.includes(tier), `the cross refuses ${unit} for ${tier}, which the unit does not name`);
          assert.equal(row.probes[tier], false, `the cross refuses ${unit} for ${tier}, which the committed grid answers yes`);
        }
      }
      const pureUnits = rows.filter((r) => r.features.length === 0 && r.hostGroups.length === 0);
      const refusedNames = new Set(row.refused.map((r) => r.unit));
      for (const pure of pureUnits) {
        assert.ok(!refusedNames.has(pure.unit), `the cross refuses ${pure.unit}, which is pure`);
      }
    }
  });

  it("the page spells a per-engine verdict line for every committed row", () => {
    for (const row of cross) {
      const line = row.refused.length === 0
        ? `- **${row.engine}** — every unit in the matrix runs:`
        : `- **${row.engine}** — refuses by tier:`;
      assert.ok(
        page.includes(line),
        `the page's engine section lacks the verdict line for ${row.engine}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The playground marking: the per-unit index the
// std picker badges, generated from the same rows this file already holds —
// the engine grid's browser row for the tiers, the playground run path's
// own binding set for the host groups. The generator lives beside the
// page's (tools/capabilities-page.mjs); the site's prepare step renders it
// into app/data/generated/std-capabilities.ts and the playground bundle
// imports that module.
// ---------------------------------------------------------------------------

const BROWSER_ROW = ENGINE_GRID.find((engine) => engine.name.startsWith("Chrome"));
if (BROWSER_ROW === undefined) throw new Error("the engine grid carries no Chrome row");
const MARKING_ROWS = stdUnits().map((unit) => unitCapabilities(unit));
const MARKING = playgroundMarking(MARKING_ROWS, BROWSER_ROW.probes, BOUND_HOST_GROUPS);

/** The page's label vocabulary: the tier names plus the groups' short names. */
const MARKING_LABELS = new Set([
  ...WASM_FEATURES,
  ...HOST_GROUP_NAMES.map(hostGroupLabel),
  ...WASI_TIERS,
]);

describe("capabilities: the playground marking's content law", () => {
  it("answers, per unit, the browser-refused tiers plus the unbound host groups", () => {
    const bound = new Set(BOUND_HOST_GROUPS);
    for (const row of MARKING_ROWS) {
      const expected = [
        ...row.features.filter((tier) => BROWSER_ROW.probes[tier] !== true),
        ...row.hostGroups.filter((group) => !bound.has(group)).map(hostGroupLabel),
      ];
      assert.deepEqual(
        MARKING[row.unit],
        expected,
        `the marking for \`${row.unit}\` drifted from the cross of the browser row and the binding set`,
      );
    }
  });

  it("the units the playground cannot bind name their host group; the simd units run", () => {
    // The binding set carries the clock, canvas and audio groups, so the
    // console and crypto units — and the WASI seam units, whose preview1
    // tiers no page host answers — are exactly the ones the browser
    // playground refuses at instantiate, and the badge names the group
    // the refusal names. `std/io` itself went pure with the trait seam:
    // its programs run here against the in-memory adapters. The serial
    // unit moved to @rho-libs/web (the catalog), whose modules the
    // playground serves none of — the cannot-resolve diagnostic names the
    // package instead. The simd rows run: the committed browser row
    // answers yes to the tier, so no unit is refused by tier today. The
    // socket group binds nothing on a page — a socket is a live
    // connection no host invents — and clock's blocking wait rides the
    // poll tier a page refuses by name (a page cannot block its thread;
    // the door that fits it is the language's await), so clock's badge
    // names wasi-poll since sleep landed.
    assert.deepEqual(MARKING.io, []);
    assert.deepEqual(MARKING.stream, ["wasi-streams"]);
    assert.deepEqual(MARKING.fs, ["wasi-fs"]);
    assert.deepEqual(MARKING.net, ["net"]);
    assert.deepEqual(MARKING.clock, ["wasi-poll"]);
    assert.deepEqual(MARKING.log, ["console"]);
    assert.deepEqual(MARKING.securerandom, ["crypto"]);
    for (const unit of ["simd", "arrays", "json"]) {
      assert.deepEqual(MARKING[unit], [], `${unit} must read runnable-here`);
    }
  });

  it("labels stay in the page's own vocabulary, and every unit row is answered", () => {
    const units = stdUnits();
    assert.deepEqual(Object.keys(MARKING), units, "one answer per unit row, in the page's order");
    for (const [unit, missing] of Object.entries(MARKING)) {
      for (const label of missing) {
        assert.ok(
          MARKING_LABELS.has(label),
          `the marking for ${unit} names '${label}', which is no capability column`,
        );
      }
    }
  });

  it("the binding set is exactly the groups a page-side run binds", () => {
    // The marking's truth rides this constant matching hostRunOptions'
    // groups; the playground package's core test pins the run
    // behavior both ways, this pin the set's exact shape.
    assert.deepEqual(
      [...BOUND_HOST_GROUPS].sort(),
      ["rho_canvas", "rho_clock", "rho_env", "rho_fetch", "rho_process", "rho_webaudio"],
    );
  });
});

describe("capabilities: the generated playground index's freshness", () => {
  // The generated module exists once the site has been prepared (any root
  // build); standalone runs without one skip, the way the shipped-units pin
  // does. The law is the capability page's own: the file cannot drift from
  // the tree.
  const generated = new URL("../packages/site/app/data/generated/std-capabilities.ts", import.meta.url);
  it("app/data/generated/std-capabilities.ts matches the render exactly", { skip: !existsSync(generated) ? "no site build yet" : false }, async () => {
    const module = await import(generated.href);
    assert.deepEqual(module.STD_CAPABILITIES, MARKING);
    assert.equal(Object.keys(module.STD_CAPABILITIES).length, stdUnits().length);
  });
});
