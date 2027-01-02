/**
 * WebAssembly input handling: recognizing a wasm path, reading module
 * bytes, gating prebuilt modules (ABI and import-face checks),
 * following a link manifest's dependency chain, and the shared refusal
 * for a wasm input where rho source is wanted.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR } from "@play-rho/compiler/constants";
import { RhoAbiMismatch, instantiateRho, readRhoAbi, registerLinkTypes } from "@play-rho/compiler/host";
import { USAGE_EXIT, compilerCompile, displayPath, loadCompiler, missingInputRefusal } from "./shared.js";
import type { WasiRead } from "@play-rho/compiler";

/**
 * Whether the input names a compiled module instead of a rho source: the
 * `.wasm` extension, case-insensitively — the file `rho build -o` writes and
 * the playground's Download button hands out.
 */
export function isWasmPath(input: string): boolean {
  return extname(input).toLowerCase() === ".wasm";
}

/**
 * The refusal for a source path handed where a built module belongs (`rho
 * abi src.rho`, `rho api diff src.rho app.wasm`): the command reads a
 * module's rho_abi section, and a source file has none until `rho build`
 * writes it — the same build-first cure `rho run`'s prebuilt gate speaks.
 * A usage refusal (exit 2): the invocation names the wrong kind of input,
 * not a module whose content refuses. No-op for any other spelling, so the
 * section reader's own verdict keeps answering the non-module bytes.
 */
export function refuseRhoSourceInput(input: string, cmd: string): void {
  if (!input.toLowerCase().endsWith(".rho")) return;
  console.error(
    `error: '${input}' is a source file, not a built module — 'rho ${cmd}' reads the rho_abi section a build writes; build first ('rho build'), then pass the module`,
  );
  process.exit(USAGE_EXIT);
}

/**
 * A compiled module's bytes, read raw — never decoded as text, the way a
 * source read is. The same clean failure classes a source read reports,
 * worded for the file kind.
 */
export function readModuleBytes(input: string): Uint8Array<ArrayBuffer> {
  let bytes: Buffer;
  try {
    bytes = readFileSync(input);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      missingInputRefusal(input);
    } else if (code === "EISDIR") {
      console.error(`error: '${input}' is a directory, not a WebAssembly module`);
      process.exit(USAGE_EXIT);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${input}': ${msg}`);
      process.exit(1);
    }
  }
  // A plain copy onto its own ArrayBuffer: the run paths slice and hand the
  // bytes to the engine, and a Node Buffer rides a pooled backing buffer.
  return new Uint8Array(bytes);
}

/**
 * The gate a prebuilt module passes before either engine runs it. Every
 * module this compiler emits carries the `rho_abi` custom section, so its
 * absence means the bytes are not a rho module at all (another producer's,
 * or a file that merely ends in .wasm); a version this host does not
 * implement means the module came from another compiler generation. Both are
 * clean exit-1 refusals naming the file and the cure — the version mismatch
 * quotes `RhoAbiMismatch`'s own message, the same one `instantiateRho`
 * throws a host that skips this gate.
 */
export function gatePrebuiltModule(input: string, wasm: Uint8Array<ArrayBuffer>): void {
  let refusal: string | undefined;
  let modulePair: { major: number; minor: number } | undefined;
  const abi = readRhoAbi(wasm, {
    refuse: (reason) => (refusal = reason),
    onPrologue: (pair) => (modulePair = pair),
  });
  if (abi === undefined) {
    if (refusal !== undefined && refusal.startsWith("module needs rho ABI")) {
      // A rho module from another ABI generation: the loader's own voice,
      // naming both pairs and the fix.
      console.error(`error: ${new RhoAbiMismatch(modulePair!, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }).message}`);
      process.exit(1);
    }
    console.error(
      `error: '${displayPath(input)}' is not a rho module${refusal !== undefined ? ` (${refusal})` : " (its bytes carry no rho_abi section)"} — 'rho run' runs rho sources and modules the rho compiler built; compile one with 'rho build', or run this file with its own toolchain`,
    );
    process.exit(1);
  }
  // The dynamic shape (a `--lib` module) is a library, not a program: its
  // import section names the shared core's key, and no engine of this CLI
  // provides a core instance. The refusal names the shape and the cure —
  // the package loader the artifact set shipped, which instantiates the
  // module against the caller's core (spec/abi.md chapter 9's dynamic path).
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return; // let instantiate report an unreadable module
  }
  if (WebAssembly.Module.imports(mod).some((imp) => imp.module === "rho.core")) {
    // A LINKED APP (the consumer side of the link) names rho.core too — its
    // link manifest sits beside it, and 'rho run' chains the load: core
    // instance, dependencies, app. A bare dynamic library (no manifest) is
    // still what it always was, refused with the package loader named.
    if (readLinkManifest(input) !== undefined) return;
    console.error(
      `error: '${displayPath(input)}' is a dynamic rho library (its import section names rho.core, a core instance's exports) — 'rho run' runs static modules; load it against a core instance through the package loader the lib build shipped (the artifact set's <name>.js), or build the app that links it with 'rho build' (the link manifest beside the app's module chains the load)`,
    );
    process.exit(1);
  }
}

/**
 * The shape of one `<name>.link.json` (the link build's manifest): the
 * app's heap-start fact, and each linked dependency's pruned module, import
 * key, doors and memory-law facts.
 */
export interface LinkManifest {
  app: { heapStart: number };
  dependencies: { name: string; wasm: string; key: string; doors: string[]; staticDataBase: number; heapStart: number }[];
}

/** The link manifest beside a built module, or undefined when none sits there. */
export function readLinkManifest(wasmPath: string): LinkManifest | undefined {
  const manifestPath = join(dirname(wasmPath), `${basename(wasmPath).replace(/\.wasm$/, "")}.link.json`);
  if (!existsSync(manifestPath)) return undefined;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")) as LinkManifest;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to read '${displayPath(manifestPath)}': ${msg}`);
    process.exit(1);
  }
}

/**
 * The linked app's load chain (the consumer side of the link, at run time):
 * one core instance first — a core provider build the compiler produces —
 * then every linked dependency against it (its imports ride the same
 * shared memory and the same runtime helpers), the shared bump heap aimed
 * above every module's static pool, then the app, whose `rho.core` and
 * `rho.link.<dep>` imports the returned object binds. The app's own WASI
 * shims are the run's own — this object carries only the chain.
 */
export async function loadLinkChain(
  input: string,
  manifest: LinkManifest,
  write: (text: string, fd: number) => void,
  read: WasiRead,
  /** Set the moment any chain instance writes to fd 1 (the quiet-status law's chain leg). */
  chainPrinted?: { on: boolean },
): Promise<WebAssembly.Imports> {
  // The link chain compiles an anchor and re-links dependency cores: the
  // pipeline loads on the first link-shaped call, never at run bootstrap.
  await loadCompiler();
  // The core provider: the compiler's provider shape over a trivial anchor
  // program — every module-independent fixed helper exports, the four
  // runtime globals, the shared memory and the identity export. Built
  // fresh per run: a tiny module, the compile costs less than any cache
  // would.
  const provider = compilerCompile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  if (!provider.ok) {
    console.error(`error: the core provider build failed: ${provider.diagnostics.map((d) => d.message).join("; ")}`);
    process.exit(1);
  }
  if (provider.wasm === undefined) {
    console.error("error: the core provider build answered no module — this is a compiler bug");
    process.exit(1);
  }
  // The core's own helpers (rho_print and friends) call the WASI subset
  // through THIS instance's imports — the run's own sinks, so a print a
  // core helper formats lands on the run's stdout, not a no-op shim.
  const coreInstance = await instantiateRho(
    provider.wasm,
    (text, fd) => {
      if (fd === 1 && chainPrinted !== undefined) chainPrinted.on = true;
      write(text, fd);
    },
    read,
    {},
  );
  const core = coreInstance.exports;
  if (typeof core.__rho_core_version !== "function" || !(core.g_heap_ptr instanceof WebAssembly.Global)) {
    console.error("error: the core provider build does not carry the core instance's surface (identity export, globals, memory) — this is a compiler bug");
    process.exit(1);
  }
  // The shared memory grows over every module's relocated static pool
  // before anything instantiates against it — the memory law the glue's
  // loader keeps for one module, spelled for the chain over the highest
  // heap-start fact the manifest carries.
  const heapTop = Math.max(manifest.app.heapStart, ...manifest.dependencies.map((d) => d.heapStart));
  {
    const memory = core.memory ?? (core.mem as WebAssembly.Memory | undefined);
    if (memory instanceof WebAssembly.Memory) {
      const need = Math.ceil(heapTop / 65536);
      if (memory.buffer.byteLength < heapTop) {
        memory.grow(need - memory.buffer.byteLength / 65536);
      }
    }
  }
  // Every linked dependency against the core: its pruned module's imports
  // (rho.core, the WASI subset it declared) bind here — the same shared
  // memory, the same runtime helpers, so its heap pointers name the core's
  // bytes and its `$name` doors answer the app's imports. The bytes are read
  // once and reused for the type registration below.
  const depImports: WebAssembly.Imports = {};
  const depBytes: Uint8Array[] = [];
  for (const dep of manifest.dependencies) {
    // The manifest's wasm path is relative to the manifest's own directory
    // (the app's output directory), spelled that way at the write.
    const depPath = join(dirname(input), dep.wasm.includes("/") ? dep.wasm : `${basename(input).replace(/\.wasm$/, "")}.deps/${dep.wasm}`);
    let depWasm: Uint8Array;
    try {
      depWasm = new Uint8Array(readFileSync(depPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read the linked module '${displayPath(depPath)}': ${msg}`);
      process.exit(1);
    }
    depBytes.push(depWasm);
    // The dependency imports the CORE instance's surface directly (its
    // rho.core key resolves against `core`) — the app's imports of THIS
    // dependency's doors ride the key the manifest names.
    const depInstance = await instantiateRho(depWasm, (text, fd) => write(text, fd), read, {
      imports: { "rho.core": core },
    });
    depImports[dep.key] = depInstance.exports;
  }
  // The shared bump heap aims above every module's static pool — the
  // highest heap-start fact the link manifest carries.
  const heapStart = Math.max(manifest.app.heapStart, ...manifest.dependencies.map((d) => d.heapStart));
  (core.g_heap_ptr as WebAssembly.Global).value = heapStart;
  // The type registry: every linked module's registry rows resolve through
  // the core instance's intern, the structural content hash deciding
  // identity — a type two separately compiled modules describe answers ONE
  // canonical id (spec/abi.md chapters 4 and 6). The walk runs before the
  // app instantiates, so a refusal names the chain instead of a run.
  try {
    registerLinkTypes(core, depBytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: the linked chain's type registration failed: ${msg}`);
    process.exit(1);
  }
  return { "rho.core": core, ...depImports };
}

/**
 * Whether the module imports the `rho.oom` hook — the import a module built
 * with oom = "hook" carries. A prebuilt module's shape lives in its bytes,
 * not in flags: the run binds the hook exactly when the module declares it,
 * so the file `rho build --oom-hook` wrote runs with no flag at all.
 */
export function importsRhoOom(wasm: Uint8Array<ArrayBuffer>): boolean {
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return false; // let instantiate report an unreadable module
  }
  return WebAssembly.Module.imports(mod).some(
    (imp) => imp.kind === "function" && imp.module === "rho" && imp.name === "oom",
  );
}

/**
 * The clean exit-1 refusal a source-only command (`rho build`, `rho check`,
 * `rho doc`, `rho fmt`) gives for a compiled module named as its input — the
 * same gate `rho test` applies, and for the same reason: the module's bytes
 * must never reach the parser and come back out as a diagnostic full of
 * binary noise. The cure is named: `rho run` is the command built for
 * modules.
 */
export function refuseWasmInput(cmd: string, input: string): void {
  console.error(
    `error: '${displayPath(input)}' is a compiled module, not a rho source — 'rho ${cmd}' works on rho sources (*.rho); run the module with 'rho run ${displayPath(input)}'`,
  );
  process.exit(USAGE_EXIT);
}
