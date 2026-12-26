/**
 * The optional offline `wasm-opt` post-pass (Binaryen) — `rho build
 * --wasm-opt[=1|2|3]` and the `[build] wasm-opt = true` manifest key.
 *
 * The lever is build-side tooling only, exactly as spec/roadmap.md's stage-3
 * list frames it: "optional `wasm-opt` post-processing when installed
 * locally — never required, never in the browser compiler". The CLI hands
 * the compiled module to a locally installed `wasm-opt` between emission and
 * every consumer — the artifact written, the `--web` glue, the declarations
 * and `rho package`'s archive module all carry the optimized bytes.
 *
 * The binary is resolved, never assumed: `RHO_WASM_OPT` names an explicit
 * path first, then `$PATH`, then the Homebrew locations. When nothing
 * resolves, the flag-given spelling refuses with a named message (the user
 * asked for the pass and cannot get it silently skipped) while the manifest
 * spelling skips cleanly with a note (the project builds unoptimized, and
 * says so) — the skip-and-say-so shape the browser tests' `RHO_BROWSER`
 * pattern keeps. An env var that is set but unusable is refused in both
 * shapes: an operator who pointed the variable somewhere is owed the error.
 *
 * The speed ladder only: `1`, `2`, `3` map to wasm-opt's `-O1`/`-O2`/`-O3`.
 * The size-shrink levels (`-Os`/`-Oz`) are deliberately not offered — the
 * flag is a run-performance lever, never a byte-size lever, and the
 * flag's validation says so when a size spelling is refused.
 *
 * The semantics guard: a processed module must behave identically. The pass
 * runs BEFORE anything is written, so a failure never ships a module: a
 * nonzero exit is a build error carrying wasm-opt's own report, an exit-0
 * run whose output fails `WebAssembly.validate` is a build error too, and
 * in both shapes the build stops with nothing written — a corrupted or
 * refused optimize is never silently passed through as the artifact. The
 * behavioral identity itself is pinned by tests (packages/cli/test/
 * wasmopt.test.mjs): byte-equal stdout and status plain vs optimized, the
 * leak counter agreeing, and instantiation under both engines.
 *
 * The invocation is fixed: `--all-features` (rho's feature tiers — SIMD,
 * threads and friends — must all parse), the version-aware feature flags
 * (`compactImportsOffArgs` below — the one place the binaryen version
 * steers the command line), `--debuginfo` (the wasm `name`
 * section is metadata the compiler emitted and the pass has no business
 * dropping; the module's own `rho_abi` section survives as any custom
 * section does), and the level flag. wasm-opt without a level flag does no
 * work ("no passes specified"), so the bare CLI spelling maps to `-O2`.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The post-pass failed and the build must refuse: the message is the full cause. */
export class WasmOptError extends Error {}

/** The speed-ladder levels `--wasm-opt[=level]` accepts, as wasm-opt's flags. */
const LEVELS: Record<"1" | "2" | "3", `-O1` | `-O2` | `-O3`> = {
  "1": "-O1",
  "2": "-O2",
  "3": "-O3",
};

/** Where the resolved binary came from, named in the applied line and errors. */
interface ResolvedWasmOpt {
  /** The binary path as it will be spawned. */
  path: string;
  /** The resolution source: the env override, `$PATH`, or the Homebrew locations. */
  via: "RHO_WASM_OPT" | "PATH" | "Homebrew";
  /** The binary's own `--version` first line, named in the applied line. */
  version: string;
}

/**
 * The resolution result: a binary, a genuine absence (the probes found
 * nothing — the skip-cleanly shape), or a broken env override (the variable
 * is set but does not name a usable binary — always refused, never skipped).
 */
type WasmOptResolution =
  | { kind: "resolved"; bin: ResolvedWasmOpt }
  | { kind: "absent" }
  | { kind: "broken"; why: string };

/**
 * Run `<path> --version` and read the first line of its output. Undefined
 * when the binary does not run cleanly (nonzero exit, spawn error).
 */
function versionOf(path: string): string | undefined {
  const proc = spawnSync(path, ["--version"], { encoding: "utf8" });
  if (proc.status !== 0 || proc.error !== undefined) return undefined;
  const line = (proc.stdout ?? "").trim().split("\n")[0] ?? "";
  return line.length > 0 ? line : undefined;
}

/**
 * Resolve the wasm-opt binary, in probe order: `RHO_WASM_OPT` (an explicit
 * path — a set-but-unusable value is `broken`, never silently ignored),
 * then `$PATH`, then the Homebrew locations (Apple silicon and Intel
 * layouts). `absent` means none of the probes found anything.
 */
function resolveWasmOptBinary(): WasmOptResolution {
  const env = process.env.RHO_WASM_OPT?.trim();
  if (env !== undefined && env !== "") {
    if (!existsSync(env) || !statSync(env).isFile()) {
      return {
        kind: "broken",
        why: `RHO_WASM_OPT names '${env}', but that path holds no file — the variable must point at the wasm-opt binary itself`,
      };
    }
    const version = versionOf(env);
    if (version === undefined) {
      return {
        kind: "broken",
        why: `RHO_WASM_OPT names '${env}', but running it with --version failed — the variable must point at a runnable wasm-opt binary`,
      };
    }
    return { kind: "resolved", bin: { path: env, via: "RHO_WASM_OPT", version } };
  }
  const onPath = versionOf("wasm-opt");
  if (onPath !== undefined) {
    return { kind: "resolved", bin: { path: "wasm-opt", via: "PATH", version: onPath } };
  }
  for (const candidate of ["/opt/homebrew/bin/wasm-opt", "/usr/local/bin/wasm-opt"]) {
    if (!existsSync(candidate)) continue;
    const version = versionOf(candidate);
    if (version !== undefined) {
      return { kind: "resolved", bin: { path: candidate, via: "Homebrew", version } };
    }
  }
  return { kind: "absent" };
}

/**
 * The `--wasm-opt[=level]` flag's value: `1`, `2` or `3` — wasm-opt's speed
 * ladder — with the bare spelling (an empty value) meaning `-O2`, the level
 * a plain `wasm-opt` invocation has to be given explicitly because bare
 * wasm-opt does no work. Any other spelling is a `WasmOptError` naming the
 * accepted values and the law they carry: the size-shrink levels are not
 * offered, because this lever is a run-performance lever, never a byte-size
 * lever.
 */
export function wasmOptLevel(raw: string | undefined, flag = "--wasm-opt"): "1" | "2" | "3" {
  const value = raw === undefined || raw === "" ? "2" : raw;
  if (value === "1" || value === "2" || value === "3") return value;
  throw new WasmOptError(
    `${flag} takes an optional level 1, 2 or 3 (wasm-opt's -O1/-O2/-O3 speed ladder), found '${raw}'` +
      ` — the size-shrink levels are not offered: the flag is a run-performance lever, never a byte-size lever`,
  );
}

/** How much of wasm-opt's own stderr report a failed pass's error carries. */
const REPORT_TAIL_LINES = 8;

/**
 * The first Binaryen version whose feature set knows the compact-import
 * section proposal (`src/wasm-features.h` gains `CompactImports`, spelled
 * `--enable-compact-imports` / `--disable-compact-imports` on the command
 * line — the flag pair's name is `compact-imports` in both v131 and v134).
 * From v132 the binary writer also emits the compact encoding
 * opportunistically whenever the feature is on (WebAssembly/binaryen#8926,
 * "Opportunisticly emit compact imports").
 */
const COMPACT_IMPORTS_FIRST_VERSION = 131;

/**
 * The binaryen major version carried in a `--version` first line
 * ("wasm-opt version 125", "wasm-opt version 134 (version_134.a)").
 * Undefined when the line names no version — a fake binary in tests, an
 * unknown build — which the flag law below treats as "before the feature".
 */
export function binaryenMajorVersion(version: string): number | undefined {
  const match = /version (\d+)/.exec(version);
  return match === null ? undefined : Number(match[1]);
}

/**
 * The version-aware flag law (the CI find on the release gate's wasm-opt
 * leg): `--all-features` turns on every feature the installed binaryen
 * knows, and from v131 that includes the compact-import-section proposal —
 * so the binary writer re-encodes the import section into the proposal's
 * compact format, which neither engine on the matrix (Node/V8, wasmtime)
 * implements yet: the module fails `WebAssembly.validate` ("unknown import
 * kind 0x7f" — the compact encoding's inline value-type import kinds) and
 * the validate-after-opt guard refuses it, exactly as designed. The cure
 * keeps `--all-features` (rho's modules need it to parse at all) and pins
 * the emission off, so the artifact stays in the standard encoding and
 * every other feature and pass is untouched. The version gate keeps the
 * invocation untouched before v131, where the flag does not exist and
 * would be refused as unknown — an unparseable version line (a fake
 * binary, an unknown build) takes the untouched invocation too: the flag
 * must never be given to a binaryen that may not know it.
 */
export function compactImportsOffArgs(version: string): string[] {
  const major = binaryenMajorVersion(version);
  return major !== undefined && major >= COMPACT_IMPORTS_FIRST_VERSION ? ["--disable-compact-imports"] : [];
}

/**
 * Hand one compiled module to the resolved `wasm-opt` and return the
 * optimized bytes. The invocation is fixed: `--all-features` (every feature
 * tier rho can emit must parse), the version-aware feature flags
 * (`compactImportsOffArgs` — the compact-import-section emission pinned off
 * on the binaryen versions that carry it), `--debuginfo` (the `name`
 * section is metadata rho emitted and stays), the level flag, one input,
 * one output. Every failure throws `WasmOptError` and the caller stops the
 * build before anything is written — a nonzero exit carries wasm-opt's own
 * report as the named cause, and an exit-0 run whose output fails
 * `WebAssembly.validate` is refused the same way, so a broken module can
 * never pass through silently as the artifact.
 */
function optimizeModule(wasm: Uint8Array, bin: ResolvedWasmOpt, level: "1" | "2" | "3"): Uint8Array<ArrayBufferLike> {
  const dir = mkdtempSync(join(tmpdir(), "rho-wasm-opt-"));
  try {
    const input = join(dir, "in.wasm");
    const output = join(dir, "out.wasm");
    writeFileSync(input, wasm);
    const proc = spawnSync(
      bin.path,
      ["--all-features", ...compactImportsOffArgs(bin.version), "--debuginfo", LEVELS[level], input, "-o", output],
      { encoding: "utf8" },
    );
    if (proc.error !== undefined) {
      throw new WasmOptError(`wasm-opt ('${bin.path}') could not run: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      const report = (proc.stderr ?? "").trim();
      const tail =
        report.length > 0
          ? report.split("\n").slice(-REPORT_TAIL_LINES).join("\n")
          : "(wasm-opt wrote nothing to stderr)";
      throw new WasmOptError(
        `wasm-opt failed with exit status ${proc.status} — nothing written; its report: ${tail}`,
      );
    }
    let out: Buffer;
    try {
      out = readFileSync(output);
    } catch {
      throw new WasmOptError(
        `wasm-opt exited cleanly but wrote no module — treating the pass as failed, nothing written`,
      );
    }
    if (!WebAssembly.validate(new Uint8Array(out))) {
      throw new WasmOptError(
        `wasm-opt exited cleanly but wrote a module that fails WebAssembly.validate — treating the pass as failed, nothing written`,
      );
    }
    return new Uint8Array(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What applying the pass did, for the caller to print and use. */
interface WasmOptOutcome {
  /** The module to build with: the optimized bytes, or the input untouched. */
  wasm: Uint8Array<ArrayBufferLike>;
  /** One stderr line naming what ran (the applied pass, or the clean skip). */
  line?: string;
  /** True when the manifest asked for the pass and no binary resolved: the module builds plain. */
  skipped: boolean;
}

/**
 * Apply the pass to a compiled module when the build asked for it: the
 * `--wasm-opt` flag explicitly (`explicit`) or the manifest's `[build]
 * wasm-opt = true` (`manifestWasmOpt`, through the selected profile when
 * one is active). The absence shapes differ exactly as the module doc says:
 * the explicit spelling refuses (`WasmOptError` — the caller prints and
 * exits), the manifest spelling skips with a note, and a broken
 * `RHO_WASM_OPT` refuses in both shapes. A resolved binary always runs the
 * pass — a failure there throws, never a silent pass-through.
 */
export function applyWasmOpt(
  wasm: Uint8Array,
  opts: { level: "1" | "2" | "3"; explicit: boolean; manifestWasmOpt: boolean | undefined },
): WasmOptOutcome {
  if (!opts.explicit && opts.manifestWasmOpt !== true) {
    return { wasm, skipped: false };
  }
  const resolution = resolveWasmOptBinary();
  if (resolution.kind === "broken") {
    throw new WasmOptError(resolution.why);
  }
  if (resolution.kind === "absent") {
    const probed = `no wasm-opt binary resolved (probed $PATH and the Homebrew locations; RHO_WASM_OPT unset)`;
    if (opts.explicit) {
      throw new WasmOptError(
        `--wasm-opt needs the wasm-opt binary: ${probed} — install Binaryen ('brew install binaryen') or set RHO_WASM_OPT to the binary's path`,
      );
    }
    return {
      wasm,
      skipped: true,
      line: `note: [build] wasm-opt is on, but ${probed} — building unoptimized; install Binaryen ('brew install binaryen') or set RHO_WASM_OPT to enable the pass`,
    };
  }
  const optimized = optimizeModule(wasm, resolution.bin, opts.level);
  return {
    wasm: optimized,
    skipped: false,
    line: `wasm-opt: -O${opts.level} pass applied via ${resolution.bin.via} (${resolution.bin.version})`,
  };
}
