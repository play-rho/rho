/**
 * The offline component embed (`rho build --component` and the `[build]
 * component = true` manifest key) — the piece that turns the component
 * face's core module plus its generated WIT world into a binary component
 * the non-JS hosts load: `wasm-tools component embed` (the world's types
 * bound onto the core module's canonical exports) then `wasm-tools
 * component new` (the wrapper). The item frames the step the way
 * `--wasm-opt` frames Binaryen: build-side tooling, located like wasm-opt,
 * refused with the install hint when absent — the component IS the
 * artifact, so there is no skip-and-say-so shape here.
 *
 * The binary is resolved, never assumed: `RHO_WASM_TOOLS` names an explicit
 * path first, then `$PATH`, then the Homebrew locations. A set-but-unusable
 * env var is refused like wasmopt's law; an absent binary refuses with the
 * install hint (the build cannot produce a component without it). Every
 * subprocess failure throws `ComponentError` and the caller stops the build
 * before anything is written — a partial embed never ships.
 *
 * The output's sanity gate: the wrapper's bytes must be a COMPONENT binary
 * (the `\0asm` header with the component layer's version word 0x0d 0x00
 * 0x01 0x00), not a core module — the one check that distinguishes the two
 * binary formats without a validating host.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The embed failed and the build must refuse: the message is the full cause. */
export class ComponentError extends Error {}

/** Where the resolved binary came from, named in the applied line and errors. */
export interface ResolvedWasmTools {
  /** The binary path as it will be spawned. */
  path: string;
  /** The resolution source: the env override, `$PATH`, or the Homebrew locations. */
  via: "RHO_WASM_TOOLS" | "PATH" | "Homebrew";
  /** The binary's own `--version` first line, named in the applied line. */
  version: string;
}

/**
 * The resolution result: a binary, a genuine absence (the probes found
 * nothing — the caller refuses with the install hint), or a broken env
 * override (the variable is set but does not name a usable binary — always
 * refused, never skipped).
 */
export type WasmToolsResolution =
  | { kind: "resolved"; bin: ResolvedWasmTools }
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
 * Resolve the wasm-tools binary, in probe order: `RHO_WASM_TOOLS` (an
 * explicit path — a set-but-unusable value is `broken`, never silently
 * ignored), then `$PATH`, then the Homebrew locations (Apple silicon and
 * Intel layouts). `absent` means none of the probes found anything.
 */
export function resolveWasmToolsBinary(): WasmToolsResolution {
  const env = process.env.RHO_WASM_TOOLS?.trim();
  if (env !== undefined && env !== "") {
    if (!existsSync(env) || !statSync(env).isFile()) {
      return {
        kind: "broken",
        why: `RHO_WASM_TOOLS names '${env}', but that path holds no file — the variable must point at the wasm-tools binary itself`,
      };
    }
    const version = versionOf(env);
    if (version === undefined) {
      return {
        kind: "broken",
        why: `RHO_WASM_TOOLS names '${env}', but running it with --version failed — the variable must point at a runnable wasm-tools binary`,
      };
    }
    return { kind: "resolved", bin: { path: env, via: "RHO_WASM_TOOLS", version } };
  }
  const onPath = versionOf("wasm-tools");
  if (onPath !== undefined) {
    return { kind: "resolved", bin: { path: "wasm-tools", via: "PATH", version: onPath } };
  }
  for (const candidate of ["/opt/homebrew/bin/wasm-tools", "/usr/local/bin/wasm-tools"]) {
    if (!existsSync(candidate)) continue;
    const version = versionOf(candidate);
    if (version !== undefined) {
      return { kind: "resolved", bin: { path: candidate, via: "Homebrew", version } };
    }
  }
  return { kind: "absent" };
}

/**
 * The component binary's own header: `\0asm` with the component layer's
 * version word (0x0d 0x00 0x01 0x00) — the one marker that distinguishes a
 * component binary from a core module (whose version word is 0x01 0x00
 * 0x00 0x00) without a validating host.
 */
function isComponentBinary(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 && // 'a'
    bytes[2] === 0x73 && // 's'
    bytes[3] === 0x6d && // 'm'
    bytes[4] === 0x0d &&
    bytes[5] === 0x00 &&
    bytes[6] === 0x01 &&
    bytes[7] === 0x00
  );
}

/**
 * The component build's WIT identity: the package id the core export names
 * spell (`ns:pkg@x.y.z`), the world's kebab name, and the one interface the
 * module's exports ride (`api`). The namespace is a producer convention —
 * `rho` for the toolchain's own packages and the default everywhere else,
 * the manifest's `[package] namespace` key overriding it; the package name
 * kebab-cases (WIT ids are kebab words); the version carries three parts
 * (the WIT grammar's semver needs the patch, `1.2` spells `1.2.0`).
 */
export interface ComponentIdentity {
  packageId: string;
  worldName: string;
  interfaceName: string;
}

/** Kebab-case a producer name into a WIT id word (`my_lib` -> `my-lib`). */
function kebabId(name: string): string {
  return name
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

/**
 * Build the component identity from the manifest's package facts (the name,
 * the version, the optional `[package] namespace`) — validating every WIT
 * id law up front so a bad spelling refuses before the compile runs.
 */
export function componentIdentity(opts: {
  name: string;
  version: string;
  namespace?: string;
}): ComponentIdentity {
  // The namespace is the producer's own convention — spelled EXACTLY (no
  // silent rewriting: a rewritten namespace would break every consumer's
  // import spelling) — validated against the WIT id law.
  const namespace = opts.namespace ?? "rho";
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(namespace)) {
    throw new ComponentError(
      `'${opts.namespace}' does not spell a WIT namespace — use lowercase letters, digits and single dashes, starting with a letter ('[package] namespace = "acme"')`,
    );
  }
  const pkg = kebabId(opts.name);
  if (pkg === "" || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(pkg)) {
    throw new ComponentError(
      `'${opts.name}' does not spell a WIT package name — use letters, digits and single dashes (the package name kebab-cases into the WIT id)`,
    );
  }
  const versionText = String(opts.version).trim();
  const versionMatch = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(versionText);
  if (versionMatch === null) {
    throw new ComponentError(
      `'${versionText}' does not spell a package version the WIT grammar accepts — use major.minor[.patch] ('0.1.0')`,
    );
  }
  const version = `${versionMatch[1]}.${versionMatch[2]}.${versionMatch[3] ?? "0"}`;
  return {
    packageId: `${namespace}:${pkg}@${version}`,
    worldName: pkg,
    interfaceName: "api",
  };
}

/** How much of the tool's own stderr report a failed step's error carries. */
const REPORT_TAIL_LINES = 8;

/** One step's failure, spelled with the step's own command shape. */
function stepError(step: string, bin: ResolvedWasmTools, proc: ReturnType<typeof spawnSync>): ComponentError {
  if (proc.error !== undefined) {
    return new ComponentError(`wasm-tools ${step} ('${bin.path}') could not run: ${proc.error.message}`);
  }
  const report = String(proc.stderr ?? "").trim();
  const tail =
    report.length > 0 ? report.split("\n").slice(-REPORT_TAIL_LINES).join("\n") : "(wasm-tools wrote nothing to stderr)";
  return new ComponentError(
    `wasm-tools ${step} failed with exit status ${proc.status ?? "?"} — nothing written; its report: ${tail}`,
  );
}

/**
 * Embed the world onto the core module and wrap the result: `wasm-tools
 * component embed <wit> <core>` then `wasm-tools component new` — the two
 * offline steps, run in a temp directory nothing else sees. `witFiles` is
 * one entry on a library build (a single-file world) or the command face's
 * pair spelled as the resolver's directory layout (`world.wit` plus the
 * foreign package under `deps/`); the embed reads the file, or the
 * directory when the pair rides. Returns the component's bytes; every
 * failure throws `ComponentError` and the caller stops before anything is
 * written.
 */
export function buildComponentFromDir(
  core: Uint8Array,
  witFiles: { rel: string; text: string }[],
  bin: ResolvedWasmTools,
): Uint8Array<ArrayBufferLike> {
  const dir = mkdtempSync(join(tmpdir(), "rho-component-"));
  try {
    const corePath = join(dir, "core.wasm");
    const embeddedPath = join(dir, "embedded.wasm");
    const outputPath = join(dir, "component.wasm");
    writeFileSync(corePath, core);
    // The world mirrors the artifact set's layout inside the temp dir (one
    // file, or the command face's `deps/` pair), and the embed names the
    // file or the directory accordingly.
    const single = witFiles.length === 1 && witFiles[0]!.rel === "";
    for (const f of witFiles) {
      const p = join(dir, "wit", f.rel === "" ? "world.wit" : f.rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, f.text, "utf8");
    }
    const embed = spawnSync(
      bin.path,
      [
        "component",
        "embed",
        single ? join(dir, "wit", "world.wit") : join(dir, "wit"),
        corePath,
        "-o",
        embeddedPath,
      ],
      {
        encoding: "utf8",
      },
    );
    if (embed.status !== 0 || embed.error !== undefined) {
      throw stepError("component embed", bin, embed);
    }
    const wrap = spawnSync(bin.path, ["component", "new", embeddedPath, "-o", outputPath], { encoding: "utf8" });
    if (wrap.status !== 0 || wrap.error !== undefined) {
      throw stepError("component new", bin, wrap);
    }
    let out: Buffer;
    try {
      out = readFileSync(outputPath);
    } catch {
      throw new ComponentError(
        `wasm-tools component new exited cleanly but wrote no component — treating the step as failed, nothing written`,
      );
    }
    if (!isComponentBinary(new Uint8Array(out))) {
      throw new ComponentError(
        `wasm-tools component new exited cleanly but wrote bytes that are not a component binary — treating the step as failed, nothing written`,
      );
    }
    return new Uint8Array(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The whole offline step, resolved binary included: the resolution's
 * absence and brokenness refuse with the install hint (the component is
 * the artifact — there is no plain shape to fall back to), a resolved
 * binary runs both steps. Returns the component bytes and the applied
 * line (the resolution source and version, for the build's output).
 */
export function embedComponent(core: Uint8Array, witText: string): { component: Uint8Array<ArrayBufferLike>; line: string } {
  const resolution = resolveWasmToolsBinary();
  if (resolution.kind === "broken") {
    throw new ComponentError(resolution.why);
  }
  if (resolution.kind === "absent") {
    throw new ComponentError(
      `--component needs the wasm-tools binary to embed the component ` +
        `(no wasm-tools resolved; probed $PATH and the Homebrew locations; RHO_WASM_TOOLS unset) ` +
        `— install it ('cargo install wasm-tools' or 'brew install wasm-tools') or set RHO_WASM_TOOLS to the binary's path`,
    );
  }
  const component = buildComponentFromDir(core, [{ rel: "", text: witText }], resolution.bin);
  return {
    component,
    line: `component: embedded via ${resolution.bin.via} (${resolution.bin.version})`,
  };
}
