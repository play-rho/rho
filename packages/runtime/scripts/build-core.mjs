// Build the core provider wasm this package ships: the compiler's provider
// shape (`coreProvider: true, library: true`) over the trivial anchor
// program — the same build `rho run` makes transiently for a link chain,
// written here as the published asset `dist/core.wasm`. The identity
// export's version pair is verified against the compiler's own constants
// before the asset lands: the shipped bytes and the toolchain's core
// counter move together, and a drift reds the build, never a load.
// The export-surface record (`test/fixtures/core-exports.json`) is derived
// here from the same module — the census the core test holds the shipped
// bytes to is the shipped bytes' own surface, so a helper that joins the
// provider lands in the record in the same build and the record can never
// go stale behind the asset.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  RHO_CORE_MAJOR,
  RHO_CORE_MINOR,
} from "@play-rho/compiler";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, "..", "dist", "core.wasm");

// The trivial anchor is the provider build's own law: the module-independent
// fixed helpers, the four runtime globals, the shared memory, the identity
// export and the type registry ride the shape, not the anchor's body.
const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", {
  build: { coreProvider: true, library: true },
});
if (!provider.ok) {
  console.error(
    `error: the core provider build failed: ${provider.diagnostics.map((d) => d.message).join("; ")}`,
  );
  process.exit(1);
}
if (provider.wasm === undefined) {
  console.error("error: the core provider build answered no module");
  process.exit(1);
}

// The surface law: the core instance's exports are the ABI's. Verify all of
// it here, synchronously, so a broken provider never becomes the asset.
const mod = new WebAssembly.Module(provider.wasm);
const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
for (const name of ["memory", "g_heap_ptr", "g_live_objects", "g_trap_offset", "g_stack", "__rho_core_version", "__rho_core_register_type"]) {
  if (!exportNames.has(name)) {
    console.error(`error: the core provider build does not export ${name} — the core instance's surface is the ABI's`);
    process.exit(1);
  }
}
const wasiImports = WebAssembly.Module.imports(mod)
  .filter((imp) => imp.module === "wasi_snapshot_preview1")
  .map((imp) => imp.name)
  .sort();

// The identity pair: instantiate once and call the export, holding the
// shipped bytes to the compiler's constants (and the runtime's own
// spelling, whose test repeats the check from its side).
const wasi = {};
for (const name of wasiImports) wasi[name] = () => {};
const instance = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi });
const packed = BigInt.asUintN(64, instance.exports.__rho_core_version());
const pair = { major: Number(packed >> 32n), minor: Number(packed & 0xffffffffn) };
if (pair.major !== RHO_CORE_MAJOR || pair.minor !== RHO_CORE_MINOR) {
  console.error(
    `error: the core provider build answers core ${pair.major}.${pair.minor}, the compiler carries ${RHO_CORE_MAJOR}.${RHO_CORE_MINOR} — the shipped bytes and the toolchain's core counter must move together`,
  );
  process.exit(1);
}

// The surface record, derived from the same module the asset came from:
// every export by kind and name, sorted — the exact census the core test
// reads. Committed beside the fixture's test, it turns a surface change
// into a review-visible diff instead of a stale red.
const exportSurface = WebAssembly.Module.exports(mod)
  .map((e) => `${e.kind}:${e.name}`)
  .sort();
const fixturePath = join(here, "..", "test", "fixtures", "core-exports.json");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, provider.wasm);
writeFileSync(fixturePath, `${JSON.stringify(exportSurface, null, 1)}\n`);
console.log(`wrote dist/core.wasm (${provider.wasm.length} bytes, core ${pair.major}.${pair.minor}, ${exportSurface.length} exports, wasi: ${wasiImports.join(", ") || "none"})`);
