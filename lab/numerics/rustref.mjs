/**
 * The Rust-to-wasm reference builder: compile the reference crate under
 * `lab/numerics/rust/` for both engines' targets (wasm32-unknown-unknown
 * for the in-process V8 leg, wasm32-wasip1 for the clocked wasmtime
 * leg), cache the bytes, and hand the reference arms out.
 *
 * When no Rust toolchain is on PATH (or a target is missing), the
 * reference is recorded as absent and the compute rows' Rust arms are
 * skipped — the record says so, never a faked column.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CRATE = fileURLToPath(new URL("./rust/", import.meta.url));
const UNKNOWN_WASM = join(CRATE, "target/wasm32-unknown-unknown/release/numerics_ref.wasm");
const WASIP1_WASM = join(CRATE, "target/wasm32-wasip1/release/numerics_ref.wasm");

function newestSourceMtime() {
  const lib = statSync(join(CRATE, "src/lib.rs")).mtimeMs;
  const toml = statSync(join(CRATE, "Cargo.toml")).mtimeMs;
  return Math.max(lib, toml);
}

function wasmUpToDate(path) {
  return existsSync(path) && statSync(path).mtimeMs >= newestSourceMtime();
}

export function detectRust() {
  const probe = spawnSync("cargo", ["--version"], { encoding: "utf8", timeout: 20000 });
  if (probe.error || probe.status !== 0) return null;
  const version = (probe.stdout.trim() || "cargo").split("\n")[0];
  const targets = [];
  const list = spawnSync("rustup", ["target", "list", "--installed"], { encoding: "utf8", timeout: 20000 });
  if (list.status === 0) {
    for (const line of list.stdout.split("\n")) {
      const t = line.trim();
      if (t) targets.push(t);
    }
  }
  return { version, targets };
}

/**
 * Build (or reuse) the reference module bytes. Returns
 *   { present: true, toolchain, flags, unknown: bytes, wasip1: bytes }
 * or { present: false, reason } — the record's `baselines.rust` value.
 */
export async function buildReference({ force = false } = {}) {
  const rust = detectRust();
  if (!rust) {
    return { present: false, reason: "no cargo on PATH — the Rust reference arms are skipped and the record says so (never a faked column)" };
  }
  const missing = ["wasm32-unknown-unknown", "wasm32-wasip1"].filter((t) => !rust.targets.includes(t));
  if (missing.length) {
    return { present: false, reason: `the Rust toolchain lacks the wasm targets (${missing.join(", ")}) — the Rust reference arms are skipped and the record says so` };
  }
  if (force || !wasmUpToDate(UNKNOWN_WASM)) {
    const build = spawnSync("cargo", ["build", "--release", "--offline", "--target", "wasm32-unknown-unknown"], {
      cwd: CRATE,
      encoding: "utf8",
      timeout: 300000,
    });
    if (build.error || build.status !== 0) {
      return { present: false, reason: `the Rust reference crate failed to build (wasm32-unknown-unknown): ${(build.stderr ?? "").trim().slice(0, 300)}` };
    }
  }
  if (force || !wasmUpToDate(WASIP1_WASM)) {
    const build = spawnSync("cargo", ["build", "--release", "--offline", "--target", "wasm32-wasip1"], {
      cwd: CRATE,
      encoding: "utf8",
      timeout: 300000,
    });
    if (build.error || build.status !== 0) {
      return { present: false, reason: `the Rust reference crate failed to build (wasm32-wasip1): ${(build.stderr ?? "").trim().slice(0, 300)}` };
    }
  }
  return {
    present: true,
    toolchain: rust.version,
    targets: rust.targets.filter((t) => t.startsWith("wasm32")),
    flags: "cargo build --release --offline; opt-level = 3, no fast-math (the mul+add chain stays two IEEE operations, no FMA), std-only crate (no crates.io dependencies)",
    crate: "lab/numerics/rust",
    unknown: readFileSync(UNKNOWN_WASM),
    wasip1: readFileSync(WASIP1_WASM),
  };
}

/**
 * The wasmtime invocation for a clocked reference export: `wasmtime run
 * --invoke <export> <module> <args...>` (the wasip1 build answers one
 * `ms=<f64> ck=<i64>` line; the module read the monotonic clock around
 * the run).
 */
export function wasmtimeRefArgv(exportName, args) {
  return ["wasmtime", "run", "--invoke", exportName, "<module>", ...args.map(String)];
}
