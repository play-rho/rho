/**
 * Shared definitions for the performance lab: the kernel registry with the
 * DEFAULT and SMALL parameter sets, the rho-side size rewriting, and the
 * helpers both `lab/run.mjs` and `tools/lab.test.mjs` use.
 *
 * Every kernel exists three times over the same algorithm and the same
 * deterministic input generation: `lab/kernels/<name>.rho`,
 * `lab/kernels/<name>.mjs` and the Rust crate under `lab/rust/`. All three
 * must print the same checksum for the same parameters; the checksums are
 * exact (integer or bit-exact), so any divergence is a real semantic
 * difference and fails the test.
 *
 * Deterministic inputs come from the same 32-bit LCG in all three
 * implementations:
 *
 *   state = state * 1664525 + 1013904223   (mod 2^32, wrapping i32)
 *
 * JavaScript wraps with Math.imul + |0, Rust with wrapping_mul/wrapping_add,
 * rho's i32 arithmetic wraps by wasm semantics. Byte samples take the masked
 * arithmetic shift `(state >> 16) & 0xFF`, which equals the logical shift
 * `(state >>> 16) & 0xFF` in every language because the mask is narrower
 * than the shifted-out sign copies.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The parameter sets that every kernel implementation must accept. */
export const KERNELS = [
  {
    name: "mandel",
    description: "Mandelbrot escape counts, f64",
    params: "1600x1000 grid, up to 255 iterations per pixel",
    smallParams: "200x125 grid, up to 255 iterations per pixel",
    defaults: { width: 1600, height: 1000, max_iter: 255 },
    small: { width: 200, height: 125, max_iter: 255 },
    sizeKeys: ["width", "height", "max_iter"],
    checksumKind: "sum of escape iteration counts (exact integer)",
  },
  {
    name: "fir",
    description: "32-tap FIR filter, f32",
    params: "2^21 f32 samples, 32 fixed taps",
    smallParams: "2^16 f32 samples, 32 fixed taps",
    defaults: { samples: 2097152 },
    small: { samples: 65536 },
    sizeKeys: ["samples"],
    checksumKind: "sum of the raw f32 bit patterns of the outputs (bit-exact)",
  },
  {
    name: "luma",
    description: "luma reduce over RGBA8, integer weights",
    params: "1920x1080, 20 frames",
    smallParams: "480x270, 2 frames",
    defaults: { width: 1920, height: 1080, frames: 20 },
    small: { width: 480, height: 270, frames: 2 },
    sizeKeys: ["width", "height", "frames"],
    checksumKind: "sum of luma bytes (exact integer)",
  },
  {
    name: "fnv",
    description: "FNV-1a 64 over a pseudo-random byte buffer",
    params: "1 MiB of pseudo-random bytes",
    smallParams: "64 KiB of pseudo-random bytes",
    defaults: { bytes: 1048576 },
    small: { bytes: 65536 },
    sizeKeys: ["bytes"],
    checksumKind: "the FNV-1a 64 digest (exact integer, printed as the signed i64 reading)",
  },
];

export function kernelByName(name) {
  const kernel = KERNELS.find((k) => k.name === name);
  if (!kernel) throw new Error(`unknown lab kernel: ${name}`);
  return kernel;
}

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));

export function readRhoKernel(name) {
  return readFileSync(`${LAB_DIR}kernels/${name}.rho`, "utf8");
}

/**
 * Rewrite the size functions of a rho kernel to the SMALL parameter set.
 * The size functions must keep the exact shape the formatter produces:
 *
 *   fn width() -> i32 {
 *     1600
 *   }
 *
 * Any drift in shape or key names fails loudly instead of silently timing
 * the wrong sizes.
 */
export function applySmallSizes(source, kernel) {
  let out = source;
  for (const key of kernel.sizeKeys) {
    const value = kernel.small[key];
    const pattern = new RegExp(`^fn ${key}\\(\\) -> i32 \\{\\n  \\d+\\n\\}$`, "m");
    const replacement = `fn ${key}() -> i32 {\n  ${value}\n}`;
    if (!pattern.test(out)) {
      throw new Error(
        `${kernel.name}.rho: size function '${key}' not found in the expected shape (fn ${key}() -> i32 { N } over three lines)`,
      );
    }
    const matches = out.match(new RegExp(pattern.source, "gm"));
    if (matches.length !== 1) {
      throw new Error(`${kernel.name}.rho: size function '${key}' appears ${matches.length} times, expected 1`);
    }
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Compile, instantiate and return a rho program without running it.
 * stdout is collected into `captured.text`; the caller invokes
 * `instance.exports.main()` itself so it can time the call.
 */
export async function instantiateRhoProgram(compiler, source) {
  const compiled = compiler.compile(source);
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ");
    throw new Error(`rho kernel failed to compile: ${details}`);
  }
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { compiled, instance, captured };
}

/**
 * Read the one line a kernel prints: `checksum <integer>`. Returns the
 * decimal string, normalized through the signed 64-bit reading (rho prints
 * its i64; the JavaScript and Rust sides convert to the same reading).
 */
export function parseChecksum(stdout) {
  const match = /^checksum (-?\d+)\n$/.exec(stdout);
  if (!match) {
    throw new Error(`kernel stdout was not 'checksum <integer>': ${JSON.stringify(stdout)}`);
  }
  return BigInt(match[1]).toString();
}

/** Normalize a JS number or BigInt checksum to the signed i64 decimal string. */
export function checksumString(value) {
  return BigInt.asIntN(64, BigInt(value)).toString();
}

/** Load the committed baseline the goldens and recorded module sizes come from. */
export function loadBaseline() {
  return JSON.parse(readFileSync(`${LAB_DIR}results/baseline.json`, "utf8"));
}
