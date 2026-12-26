/**
 * The consumers-migration's import-boundary law, mechanical: the three
 * consumer packages (@rho-libs/audio, @rho-libs/graphics, @rho-libs/nn)
 * touch no std/simd import anywhere, and the raw lane-typed vector surface
 * — the lane-family values (V128, F32x4, F64x2, I32x4, I64x2, I16x8,
 * I8x16) and the SIMD builtin method names the compiler itself carries
 * (SIMD_SURFACE_METHOD_NAMES: the splats, the window loads/stores, the
 * lane ops, the bitcast bridges) — may appear only in the files the
 * allowlist below names, each entry one of the not-yet-migrated arms the
 * inventory groups (lab/notes/simd-consumers-inventory.md) with the record
 * that owns its refusal or pending decision. A migrated path carries none
 * of the surface and imports the shared kernel it rides instead (the
 * nn/product.rho matmul pair rides kernels/gemm's public matmulF32 — the
 * consumer record is lab/results/nnmig159.json); a file that adopts the
 * surface off the allowlist, or an allowlisted arm that migrates without
 * dropping its entry, fails here with the offending tokens named — the
 * allowlist is a pending register, not a parking lot, so a migration can
 * never regress silently and a finished migration cannot linger.
 *
 * The reading is the parser's, not a grep: each file is parsed with the
 * compiler's own parser and the walk reads exactly the fields the
 * compiler's capability inference reads (call-path segments, method and
 * field names, type names) — comments and string literals never enter, so
 * prose may name the surface freely while code may not touch it.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, SIMD_SURFACE_METHOD_NAMES } from "../packages/compiler/dist/src/index.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The lane-family value spellings (the inference's own list). */
const FAMILY_NAMES = new Set(["V128", "F32x4", "F64x2", "I32x4", "I64x2", "I16x8", "I8x16"]);

/** The consumer packages the migration covers, by their source roots. */
const CONSUMER_PACKAGES = ["audio", "graphics", "nn"];

/**
 * The pending register: every file still carrying the raw vector surface,
 * with the arms it holds (the inventory's grouping) and the record that
 * owns the arm's refusal or pending decision. An entry's file must still
 * carry surface tokens; when a lane migrates the arms, the entry goes in
 * the same change.
 */
const PENDING_ARMS = {
  "packages/rho-libs/nn/src/nn/conv.rho": {
    arms: "the conv2d pair (conv2dValidImpl, conv2dSameImpl)",
    owner:
      "lab/notes/simd-consumers-inventory.md's conv/stencil grouping — no kernels primitive expresses a strided-window walk",
  },
  "packages/rho-libs/audio/src/audio.rho": {
    arms: "resampleImpl",
    owner: "lab/results/kernelcons.json's resample no-go row",
  },
  "packages/rho-libs/audio/src/dsp.rho": {
    arms: "the FIR (convolveImpl)",
    owner: "lab/results/kernelcons.json's FIR no-go row",
  },
  "packages/rho-libs/graphics/src/image/yuv/mod.rho": {
    arms: "the YUV converts' graphics-owned chain cores (yuvChainInto, rgbChainInto) and their lane helpers (widen4, interleave16)",
    owner:
      "lab/results/gfxmig159.json's chain-core row — no kernels primitive carries the byte→i32 widen or the fixed-point lane chains; the byte stages (deinterleave3Into/packInto/interleave3Into) migrated off this file in the same change",
  },
};

/** The migrated sites: the paths the law positively pins to the shared
 * kernels — each must import the kernel it rides, answer zero surface
 * tokens, and carry its consumer record beside the pin. */
const MIGRATED_SITES = [
  {
    file: "packages/rho-libs/nn/src/nn/product.rho",
    kernelImport: "kernels/gemm",
    record: "lab/results/nnmig159.json",
  },
  {
    file: "packages/rho-libs/nn/src/nn/elementwise.rho",
    kernelImport: "kernels/vectorf32",
    record: "lab/results/nnmig159.json",
  },
  {
    file: "packages/rho-libs/nn/src/nn/optim.rho",
    kernelImport: "kernels/vectorf32",
    record: "lab/results/nnmig159.json",
  },
  {
    // No import of its own: every denseBackward leg rides the migrated
    // matmul (product.rho's kernels/gemm path), db included — the column
    // sums as transpose(dY) x ones, the bit-law probe in
    // tests/nnmig159/probes holding the shape bitwise against the column
    // walk it replaced.
    file: "packages/rho-libs/nn/src/nn/backward.rho",
    kernelImport: null,
    record: "lab/results/nnmig159.json",
  },
];

/** The graphics PNG row pair's migrated site: copyRow16/addPrevRow16 ride
 * kernels/bytes' copyInto/addInto — the pair lives in the kernel, the
 * wrapper discards only what the shape law proves impossible, and the
 * consumer record rides beside the pin (gfxmig159.json). */
const GFX_MIGRATED_SITE = {
  file: "packages/rho-libs/graphics/src/image/png/mod.rho",
  kernelImport: "kernels/bytes",
  record: "lab/results/gfxmig159.json",
};

/** The `.rho` files under one package's source root, recursively. */
function rhoFiles(pkg) {
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const relPath = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path, relPath);
      else if (entry.name.endsWith(".rho")) out.push(relPath);
    }
  };
  walk(join(REPO, "packages", "rho-libs", pkg, "src"), `packages/rho-libs/${pkg}/src`);
  return out;
}

/** The SIMD-surface tokens a module's CODE names — the same fields the
 * compiler's capability inference reads, with the tokens collected: the
 * call-path segments (a family value's associated head, a window
 * load/store), the method and field names (a receiver call), and the
 * type names (a lane-typed signature). Comments are not in the AST. */
function surfaceTokens(module) {
  const hits = new Set();
  const scan = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(scan);
      return;
    }
    if (node.kind === "PathExpr" && Array.isArray(node.segments)) {
      const last = node.segments[node.segments.length - 1];
      if (typeof last === "string" && SIMD_SURFACE_METHOD_NAMES.has(last)) hits.add(last);
      for (const seg of node.segments) {
        if (typeof seg === "string" && FAMILY_NAMES.has(seg)) hits.add(seg);
      }
    }
    for (const key of ["method", "field"]) {
      if (typeof node[key] === "string" && SIMD_SURFACE_METHOD_NAMES.has(node[key])) {
        hits.add(node[key]);
      }
    }
    if (node.kind === "NamedType" && FAMILY_NAMES.has(node.name)) hits.add(node.name);
    for (const value of Object.values(node)) scan(value);
  };
  scan(module);
  return [...hits].sort();
}

/** The std/simd import paths a module carries (any subpath). */
function simdImports(module) {
  return module.items
    .filter((item) => item.kind === "ImportDecl" && typeof item.path === "string" && item.path.startsWith("std/simd"))
    .map((item) => item.path);
}

describe("consumers-boundary: the import-boundary law (audio, graphics, nn)", () => {
  const files = new Map();
  for (const pkg of CONSUMER_PACKAGES) {
    for (const rel of rhoFiles(pkg)) files.set(rel, parse(readFileSync(join(REPO, rel), "utf8")).module);
  }

  it("the scan saw every consumer package's sources", () => {
    for (const pkg of CONSUMER_PACKAGES) {
      const count = [...files.keys()].filter((f) => f.startsWith(`packages/rho-libs/${pkg}/`)).length;
      assert.ok(count > 0, `the scan must read ${pkg}'s sources, not pass vacuously`);
    }
  });

  it("no consumer module imports std/simd, whatever the arm's status", () => {
    const offenders = [];
    for (const [rel, mod] of files) {
      for (const path of simdImports(mod)) offenders.push(`${rel}: ${path}`);
    }
    assert.deepEqual(offenders, [], "the consumer packages ride the shared kernels, never std/simd");
  });

  it("the raw vector surface appears only in the pending register's files", () => {
    const offenders = [];
    const migrated = new Set(MIGRATED_SITES.map((s) => s.file));
    for (const [rel, mod] of files) {
      if (rel in PENDING_ARMS || migrated.has(rel)) continue;
      const hits = surfaceTokens(mod);
      if (hits.length > 0) offenders.push(`${rel}: ${hits.join(", ")}`);
    }
    assert.deepEqual(
      offenders,
      [],
      "a file off the register carries no lane-typed vector surface — name the arms in the register or drop the calls",
    );
  });

  it("every migrated site rides the shared kernel it names, not the raw surface", () => {
    for (const site of MIGRATED_SITES) {
      const mod = files.get(site.file);
      assert.ok(mod, `the migrated site ${site.file} must exist`);
      const imports = mod.items
        .filter((item) => item.kind === "ImportDecl")
        .map((item) => item.path);
      if (site.kernelImport !== null) {
        assert.ok(
          imports.includes(site.kernelImport),
          `${site.file} must import ${site.kernelImport} (its consumer record is ${site.record})`,
        );
      }
      assert.deepEqual(
        surfaceTokens(mod),
        [],
        `the migrated site ${site.file} carries no lane-typed vector surface — the capability pair lives in the kernel it calls`,
      );
    }
  });

  it("the graphics PNG row pair's migrated site rides the shared kernel, not the raw surface", () => {
    const mod = files.get(GFX_MIGRATED_SITE.file);
    assert.ok(mod, `the migrated site ${GFX_MIGRATED_SITE.file} must exist`);
    const imports = mod.items
      .filter((item) => item.kind === "ImportDecl")
      .map((item) => item.path);
    assert.ok(
      imports.includes(GFX_MIGRATED_SITE.kernelImport),
      `${GFX_MIGRATED_SITE.file} must import ${GFX_MIGRATED_SITE.kernelImport} (its consumer record is ${GFX_MIGRATED_SITE.record})`,
    );
    assert.deepEqual(
      surfaceTokens(mod),
      [],
      "the migrated site carries no lane-typed vector surface — the capability pair lives in the kernel it calls",
    );
  });

  it("every register entry names arms its file still carries", () => {
    const stale = [];
    for (const [rel, entry] of Object.entries(PENDING_ARMS)) {
      const mod = files.get(rel);
      if (!mod) {
        stale.push(`${rel}: the file is gone — drop the register entry`);
        continue;
      }
      const hits = surfaceTokens(mod);
      if (hits.length === 0) {
        stale.push(
          `${rel}: no surface tokens left (arms: ${entry.arms}) — the migration landed, drop the entry in the same change`,
        );
      }
    }
    assert.deepEqual(stale, [], "the pending register must name only live pending arms");
  });
});
