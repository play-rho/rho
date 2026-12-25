/**
 * The shared harness the showcased examples run under: the same recipe
 * tools/examples.test.mjs and tools/gen-example-catalog.mjs both use.
 *
 * The host plays the CLI: the built-in clock group binds exactly when a
 * program's wasm declares `rho_clock` (the pair std/clock wraps —
 * `performance` and `Date` are web standards Node also exposes), the
 * per-file registry adds those groups from the tables below, the built-in
 * program environment binds exactly when a program's wasm declares
 * `rho_env` (std/env's group, answered from the fixed snapshot — the
 * example's own name leading, one argument and one variable behind it, so
 * an env-reading example runs deterministically exactly the way
 * `rho run examples/greet.rho Ada` would), and the fs seam roots the CLI's
 * own fs host over a fresh temp dir seeded with the input.txt the file
 * tools read. Every other program instantiates exactly as before.
 *
 * The registry is explicit harness code — never a convention inside the
 * example's comments. A file named in FILE_EXTERNS whose wasm declares no
 * import from the namespace fails the run loudly, as does a namespace with
 * no table below.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  instantiateRho,
  rhoClockGroupFor,
  rhoEnvGroupFor,
  rhoProcessGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";

const HOST_EXTERN_TABLES = {
  rho_clock: {
    monotonicMs: () => performance.now(),
    wallEpochMs: () => Date.now(),
  },
  // The recorded net's registry entry: the group itself builds inside
  // instantiate (the shims read the module's memory, which only exists
  // once the instance does) — this row just names the namespace served.
  rho_fetch: {},
};

export { HOST_EXTERN_TABLES };

/** The per-file registry naming which showcased program declares which
 * namespace itself (rather than through a std unit). */
export const FILE_EXTERNS = new Map([
  ["extern-clock.rho", ["rho_clock"]],
  ["async-timeout.rho", ["rho_fetch", "rho_clock"]],
]);

/**
 * The recorded net the async examples race against (the playground's
 * `rho_fetch` group): a fixed table of url -> recorded response body. The
 * shim answers a recorded page on a LATER turn — queueMicrotask, never
 * re-entrantly inside the import call, the delivery law — and never
 * answers an unrecorded one, which is exactly how the timeout race's
 * second arm loses its operation and the clock wins.
 */
export const RECORDED_FETCHES = {
  "https://rho.example/greeting": "hello from the recorded net",
};

/** The input file the fs-tier examples read, and the doc example's own
 * output pins rebuilt it from: two lines, the first carrying the pattern
 * `rho`, the second not — one hit for grep, two lines for wc, bytes for
 * cat. */
export const EXAMPLE_FS_INPUT =
  "rho is a WebAssembly-first programming language.\nplain text below.\n";

const ENV_SNAPSHOT_VARS = [["GREETING_NAME", "Grace"]];

/**
 * Instantiate one compiled module under the harness: the extern groups
 * above bind by the wasm's own imports, stdout is decoded text (stderr
 * arrives through the same writer, fd 2), and the async face gets its
 * turns — the recorded host's end-of-run sweep settles every ticket still
 * pending with a rejection. Answers the wasm main's own return value (the
 * run's exit status: a number for a status main, undefined for the unit
 * shape), the live-object count and the run's stdout and stderr text.
 */
export async function instantiate(wasm, externs = undefined, file = undefined) {
  const stdout = { text: "" };
  const stderr = { text: "" };
  const groups = {
    ...(rhoClockGroupFor(wasm) ?? {}),
    ...(rhoEnvGroupFor(wasm, {
      args: [file ?? "program.rho", "Ada"],
      vars: ENV_SNAPSHOT_VARS,
    }) ?? {}),
    // The process surface: the cancellation poll answers false (a host
    // that never sets it — the law the std/process examples state), exit
    // ends the run, the interrupt registration refuses by name.
    ...(rhoProcessGroupFor(wasm) ?? {}),
  };
  for (const ns of externs ?? []) {
    const table = HOST_EXTERN_TABLES[ns];
    assert.ok(table !== undefined, `no host table for extern namespace '${ns}' — add one to HOST_EXTERN_TABLES`);
    groups[ns] = { ...(groups[ns] ?? {}), ...table };
  }
  // The fs seam: a program whose wasm declares the preview1 file
  // functions runs against the CLI's own fs host over a fresh temp dir,
  // seeded with the input.txt the file tools read, removed when the run
  // ends — the same shim `rho run` binds, rooted where the program works.
  const wantsFs = WebAssembly.Module.imports(
    await WebAssembly.compile(wasm),
  ).some((imp) => imp.module === "wasi_snapshot_preview1");
  let fsDir = null;
  let fsHost = null;
  if (wantsFs) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-example-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
    fsHost = wasiByteImports(
      (bytes, fd) => {
        // The fs seam's writer hands over BYTES (the byte host's law); the
        // helpers' stdout/stderr are the decoded text the program wrote.
        if (fd === 1) stdout.text += new TextDecoder().decode(bytes);
        if (fd === 2) stderr.text += new TextDecoder().decode(bytes);
      },
      undefined,
      { root: fsDir },
    );
  }
  if (fsHost !== null) groups.wasi_snapshot_preview1 = fsHost.imports.wasi_snapshot_preview1;
  // The recorded net: instance-bound shims (the answers cross as strings
  // in the module's own memory), resolving on a later turn through the
  // resolve the asyncHosts wrap appends.
  let instanceRef = null;
  if ((externs ?? []).includes("rho_fetch")) {
    const view = () => new DataView(instanceRef.exports.memory.buffer);
    const readString = (ptr) => {
      const len = view().getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, len));
    };
    const writeString = (text) => {
      const bytes = new TextEncoder().encode(text);
      const alloc = instanceRef.exports.rho_abi_alloc;
      const ptr = alloc(bytes.length, 1);
      view().setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    const leftovers = [];
    const fetchGroup = {
      fetch: (urlPtr, _ticket, resolve) => {
        const body = RECORDED_FETCHES[readString(urlPtr)];
        if (body !== undefined) queueMicrotask(() => resolve(1, writeString(body)));
        else leftovers.push(resolve);
      },
      leftovers,
    };
    groups.rho_fetch = fetchGroup;
  }
  const opts =
    Object.keys(groups).length > 0 ? { imports: groups, asyncHosts: true } : { asyncHosts: true };
  const instance = await instantiateRho(
    wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
      if (fd === 2) stderr.text += chunk;
    },
    undefined,
    opts,
  );
  fsHost?.attach(instance);
  instanceRef = instance;
  const result = instance.exports.main();
  // An async program's deliveries land after main's frame returned (the
  // re-entrancy law): give the queued resolves and the clock's timer their
  // turns before the leak check reads — the poll ends at the deterministic
  // end state (every recorded example drains to zero) with a generous cap
  // for a loaded machine's timer lag. A program with no pending async face
  // reads zero on the first turn and answers exactly as before.
  for (let turn = 0; turn < 50; turn++) {
    await new Promise((r) => setTimeout(r, 5));
    if (instance.exports.__rho_live_objects() === 0) break;
  }
  // The recorded host's end-of-run sweep: the run has decided its races;
  // every ticket still pending settles with a rejection (the losing arm's
  // decided flag makes the turn a no-op), and one more turn lands it.
  for (const leftover of (groups.rho_fetch?.leftovers ?? [])) leftover(0);
  await new Promise((r) => setTimeout(r, 5));
  const live = instance.exports.__rho_live_objects();
  if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  return { result, live, stdout: stdout.text, stderr: stderr.text };
}

/**
 * The run's exit status as `rho run` would answer it: the wasm main's own
 * return — a number for a status main, 0 for the unit shape.
 */
export function exitStatusOf(result) {
  if (result === undefined) return 0;
  return Number(result);
}
