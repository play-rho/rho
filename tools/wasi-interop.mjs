// The module x WASI story, end to end — one probe, real engines only.
//
// Builds the tools/wasi-app fixture (a multi-file rho project with a path
// dependency) with the real CLI in a scratch directory, then proves every
// native-consumption claim about the artifact:
//
//   1. shape   one standard wasm module: exports main/_start, every ROOT
//              pub fn, memory, __rho_live_objects (plus rho_abi_alloc/
//              rho_abi_free for the rich boundary); imports exactly the
//              WASI preview1 calls its shape needs (proc_exit, fd_write);
//              custom sections `name` and `rho_abi` (version 1); a .d.ts
//              beside it declaring every pub fn and none of the plumbing.
//   2. wasmtime   `rho run --wasmtime` and plain `wasmtime run` (no flags)
//              both execute it: the stdout lines land, the process exit
//              status is main()'s return. (skipped with a note when no
//              wasmtime is on PATH — node:wasi always covers the engine leg)
//   3. node:wasi  plain Node with no rho code anywhere: WASI preview1 +
//              _start. stdout bytes and exit status match.
//   4. host calls the ABI  a ~50-line self-contained WASI shim (the site
//              runner's pattern — iovec fd_write, proc_exit, nothing else)
//              instantiates the module and calls individual pub exports:
//              scalars, i64, a string in and out through rho_abi_alloc/
//              rho_abi_free, Bytes in, the path-dependency helper through
//              its root wrapper, main() with its printed line, _start's
//              proc_exit relay — and __rho_live_objects() == 0 after every
//              call. No @play-rho import in this leg: what a non-browser
//              host needs is the wasm file and the WASI surface it names.
//   5. browser pattern  the same bytes through the compiler's
//              instantiateRho — the exact shim the site runner and the
//              interop page's worker run in a browser — answering the same
//              calls. (The headless-browser legs live in the site suite:
//              packages/site/test compiles IN the browser, reads the
//              rho_abi rows and calls the exports; this leg proves the
//              same shim code against a CLI-built artifact.)
//   6. externs  a module with an extern is NOT a plain WASI command: plain
//              wasmtime refuses it; the shim and node:wasi instantiate it
//              once the host merges the extern's (module, field) function
//              into the import object, and the callback round-trips.
//   7. library  a build with no main imports nothing at all: it
//              instantiates from the EMPTY import object.
//   8. std      `import "std/json";` flattens at COMPILE time: the built
//              artifact's import section is still only the WASI its shape
//              needs, and the same bytes run under rho run --wasmtime,
//              plain wasmtime, node:wasi and the browser shim with
//              identical output and exit status. An `oom = "hook"` build
//              of the same source imports the nonstandard `rho.oom`, and
//              plain wasmtime refuses it by name.
//   9. package  `rho package` (dts = true) ships the module, the sources,
//              the manifest and the declarations; the archive unpacks into
//              a project that rebuilds byte-identically.
//  10. simd    a std/simd-importing program (v128 opcodes) compiles and
//              runs identically in-process and under plain wasmtime —
//              the vector story holds in every engine the probe drives.
//  11. parity  ONE multi-unit clock program (std/clock + std/bench + a
//              std-only unit + a user unit, five rho files) compiles to
//              one module whose import SET is named per import, and the
//              same bytes answer the same stdout on every host that
//              provides the clock: rho run's built-in group, `--extern`,
//              node:wasi with the group merged by hand, and the site's
//              worker path (the playground core entries run-worker.ts
//              posts to). Hosts that cannot link host functions refuse
//              the module naming the pairs. The edge cases pin the
//              import-surface law: a dead clock extern contributes no
//              import, a --lib build keeps reachable clock externs but
//              never proc_exit, and stdin + clock ride one module.
//
// Usage: node tools/wasi-interop.mjs   (run `pnpm build` first)

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  instantiateRho,
  readRhoAbi,
  rhoClockGroupFor,
  RHO_CLOCK_NAMESPACE,
  RhoExit,
} from "../packages/compiler/dist/src/index.js";
import { callRhoExport, executeProgram } from "../packages/playground/dist/src/core.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const FIXTURE = fileURLToPath(new URL("./wasi-app/", import.meta.url));
// The std library's canonical package root: the scratch projects below
// declare it by path, exactly as a user project declares std — the
// declared-dependency law leaves a manifest-less graph empty, so an
// std import without this line refuses with the rho.toml cure.
const REPO_STD = fileURLToPath(new URL("../packages/std/", import.meta.url));
// The declared std dependency is vendored into each scratch project: the
// resolver refuses a path target climbing out of the project root, so a
// scratch tree carries its own copy the same way a published vendor tree
// would, and the manifest names it relatively.
const vendorStd = (dir) => {
  mkdirSync(join(dir, "vendor"), { recursive: true });
  cpSync(REPO_STD, join(dir, "vendor", "std"), { recursive: true });
};
const stdDepManifest = (name) =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\n\n[dependencies]\nstd = "vendor/std"\n`;

let passed = 0;
const failures = [];
/** The `rho_abi_alloc` kind codes the boundary's rich values allocate with. */
const ALLOC_STRING = 1;
const ALLOC_BYTES = 2;
/** One checked claim: green prints, red records and prints. */
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail === undefined ? "" : ` — ${detail}`}`);
  }
}

function rho(cwd, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

// ---- scratch copy of the fixture (a build must not dirty the tree) ----
const work = mkdtempSync(join(tmpdir(), "rho-wasi-probe-"));
const app = join(work, "units");
cpSync(FIXTURE, app, { recursive: true });

try {
  // ================================================================ 1. shape
  console.log("[1] build + shape");
  const built = rho(app, "build", "--dts");
  check("rho build --dts succeeds", built.status === 0, built.stderr);
  const wasmPath = join(app, "target", "units", "units.wasm");
  const dtsPath = join(app, "target", "units", "units.d.ts");
  const wasm = readFileSync(wasmPath);
  const module = new WebAssembly.Module(wasm);

  const imports = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
  imports.sort();
  check(
    "imports are exactly the WASI surface its shape needs (proc_exit, fd_write)",
    JSON.stringify(imports) === JSON.stringify(["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"]),
    `got ${imports.join(", ")}`,
  );

  const exports = WebAssembly.Module.exports(module).map((e) => e.name);
  const wanted = [
    "memory",
    "__rho_live_objects",
    "main",
    "_start",
    "add",
    "fib",
    "shout",
    "checksum",
    "twice_via_ops",
    "rho_abi_alloc",
    "rho_abi_free",
  ];
  check("every export present (main/_start, pub fns, leak counter, boundary helpers)",
    wanted.every((name) => exports.includes(name)), `got ${exports.join(", ")}`);
  check("the dependency's pub fn is NOT an export (the root file is the module's public surface)",
    !exports.includes("twice"), "ops.twice leaked into the export section");

  // Custom sections, hand-parsed: standard `name` section, rho's `rho_abi`.
  const custom = [];
  {
    let p = 8;
    const u32 = () => {
      let r = 0, s = 0;
      for (;;) {
        const b = wasm[p++];
        r |= (b & 0x7f) << s;
        s += 7;
        if (!(b & 0x80)) return r;
      }
    };
    while (p < wasm.length) {
      const id = wasm[p++];
      const size = u32();
      const end = p + size;
      if (id === 0) {
        const len = u32();
        custom.push(Buffer.from(wasm.subarray(p, p + len)).toString("latin1"));
      }
      p = end;
    }
  }
  check("custom sections carry `name` and `rho_abi`",
    custom.includes("name") && custom.includes("rho_abi"), `got ${custom.join(", ")}`);
  const abi = readRhoAbi(wasm);
  check("rho_abi section names the current abiMajor", abi !== undefined && abi.abiVersion.major === 1,
    `got ${abi === undefined ? "no section" : `${abi.abiVersion.major}.${abi.abiVersion.minor}`}`);

  const dts = readFileSync(dtsPath, "utf8");
  // The pointer law: a plain --dts serves hand-written protocol hosts, so
  // every rich value is the heap pointer (a wasm i32, spelled number) and
  // the friendly rows are the --web glue flavor's business.
  const dtsWanted = [
    "export declare function add(a: number, b: number): number;",
    "export declare function fib(n: bigint): bigint;",
    "export declare function shout(name: number): number;",
    "export declare function checksum(data: number): number;",
    "export declare function twice_via_ops(n: number): number;",
  ];
  check("the .d.ts declares every pub fn with its boundary type (rich values spell the pointer)",
    dtsWanted.every((line) => dts.includes(line)), dts);
  check("the .d.ts declares no plumbing (main, _start, memory, __rho_live_objects)",
    !/declare function (main|_start|memory|__rho_live_objects)\b/.test(dts));

  // ============================================================= 2. wasmtime
  const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;
  console.log("[2] wasmtime");
  if (hasWasmtime) {
    const run = rho(app, "run", "--wasmtime");
    check("rho run --wasmtime prints the program's line", run.stdout.includes("units ready: 42"), run.stdout);
    check("rho run --wasmtime relays main()'s 7 as the exit status", run.status === 7, `got ${run.status}`);

    const plain = spawnSync("wasmtime", ["run", wasmPath], { encoding: "utf8" });
    if (plain.error) throw plain.error;
    check("plain `wasmtime run` (no flags) prints the program's line",
      plain.stdout.includes("units ready: 42"), plain.stdout);
    check("plain `wasmtime run` exits with main()'s 7", plain.status === 7, `got ${plain.status}`);
  } else {
    console.log("  skip  no wasmtime on PATH — node:wasi covers the engine leg");
  }

  // ============================================================= 3. node:wasi
  console.log("[3] node:wasi");
  const childPath = join(work, "wasi-host.mjs");
  writeFileSync(childPath, `import { WASI } from "node:wasi";
import { readFileSync } from "node:fs";
const wasm = readFileSync(process.argv[2]);
const wasi = new WASI({ version: "preview1", returnOnExit: true });
const { instance } = await WebAssembly.instantiate(wasm, wasi.getImportObject());
try {
  process.exitCode = wasi.start(instance) ?? 0;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
`);
  const wasiRun = spawnSync(process.execPath, [childPath, wasmPath], { encoding: "utf8" });
  if (wasiRun.error) throw wasiRun.error;
  check("plain node:wasi (no rho code) prints the program's line",
    wasiRun.stdout.includes("units ready: 42"), JSON.stringify(wasiRun.stdout));
  check("plain node:wasi exits with main()'s 7", wasiRun.status === 7,
    `got ${wasiRun.status}; stderr: ${wasiRun.stderr}`);

  // ================================================== 4. host calls the ABI
  console.log("[4] minimal-shim host calls the exports");
  // The whole host a non-browser consumer needs: the WASI calls the module's
  // import section names, nothing else. Same pattern as the site's runner
  // (packages/compiler/src/host.ts wasiImports), cut down to the surface.
  function minimalShim(write) {
    let memory;
    const view = () => new DataView(memory.buffer);
    return {
      attach(instance) {
        memory = instance.exports.memory;
      },
      imports: {
        wasi_snapshot_preview1: {
          proc_exit(code) {
            const error = new Error(`exited with status ${code}`);
            error.rhoExitCode = code;
            throw error;
          },
          fd_write(fd, iovs, iovsLen, nwritten) {
            const bytes = new Uint8Array(memory.buffer);
            let total = 0;
            let text = "";
            for (let i = 0; i < iovsLen; i++) {
              const ptr = view().getUint32(iovs + i * 8, true);
              const len = view().getUint32(iovs + i * 8 + 4, true);
              text += new TextDecoder().decode(bytes.subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });
              total += len;
            }
            view().setUint32(nwritten, total, true);
            write(text, fd);
            return 0;
          },
        },
      },
    };
  }
  const printed = [];
  const shim = minimalShim((text) => printed.push(text));
  const { instance } = await WebAssembly.instantiate(wasm, shim.imports);
  shim.attach(instance);
  const e = instance.exports;
  const live = () => e.__rho_live_objects();

  check("shim host: add(6, 7) === 13", e.add(6, 7) === 13);
  check("shim host: fib(30n) === 832040n (i64 exact)", e.fib(30n) === 832040n);

  // A string crosses in and out through the module's own allocator: the host
  // allocates the parameter with rho_abi_alloc, writes UTF-8 at ptr+20, the
  // result comes back as a pointer with its length in the header at +12.
  const passString = (text) => {
    const encoded = new TextEncoder().encode(text);
    const ptr = e.rho_abi_alloc(encoded.length, ALLOC_STRING);
    new Uint8Array(instance.exports.memory.buffer).set(encoded, ptr + 24);
    return ptr;
  };
  const readString = (ptr) => {
    const view = new DataView(instance.exports.memory.buffer);
    const len = view.getUint32(ptr + 12, true);
    const bytes = new Uint8Array(instance.exports.memory.buffer);
    const text = new TextDecoder().decode(bytes.subarray(ptr + 24, ptr + 24 + len));
    e.rho_abi_free(ptr);
    return text;
  };
  const shoutPtr = passString("probe");
  check("shim host: shout('probe') === 'Hello, probe!'",
    readString(e.shout(shoutPtr)) === "Hello, probe!");
  check("shim host: live objects balance to 0 after the string round trip", live() === 0, `got ${live()}`);

  const payload = new TextEncoder().encode("rho");
  const dataPtr = e.rho_abi_alloc(payload.length, ALLOC_BYTES);
  new Uint8Array(instance.exports.memory.buffer).set(payload, new DataView(instance.exports.memory.buffer).getUint32(dataPtr + 20, true));
  check("shim host: checksum(Uint8Array [114,104,111]) === 355",
    e.checksum(dataPtr) === 114 + 104 + 111);
  check("shim host: live objects balance to 0 after the Bytes call", live() === 0, `got ${live()}`);

  check("shim host: the path dependency answers through its root wrapper, twice_via_ops(21) === 42",
    e.twice_via_ops(21) === 42);

  printed.length = 0;
  const mainResult = e.main();
  check("shim host: main() === 7 with its printed line", mainResult === 7 && printed.join("") === "units ready: 42\n",
    `got ${mainResult}, printed ${JSON.stringify(printed.join(""))}`);
  check("shim host: live objects balance to 0 after main()", live() === 0, `got ${live()}`);

  let exitCode;
  try {
    e._start();
  } catch (error) {
    exitCode = error.rhoExitCode;
  }
  check("shim host: _start relays main()'s 7 through proc_exit", exitCode === 7, `got ${exitCode}`);

  // ============================================== 5. the browser shim pattern
  console.log("[5] browser pattern (instantiateRho — the site runner's shim)");
  const browserPrinted = [];
  const browser = await instantiateRho(wasm.slice(), (text) => browserPrinted.push(text));
  const be = browser.exports;
  check("instantiateRho: add(6, 7) === 13", be.add(6, 7) === 13);
  check("instantiateRho: shout('probe') === 'Hello, probe!'",
    readStringOn(be, be.shout(passStringOn(be, "probe"))) === "Hello, probe!");
  check("instantiateRho: main() === 7, line printed",
    be.main() === 7 && browserPrinted.join("").includes("units ready: 42"));
  check("instantiateRho: live objects balance to 0", be.__rho_live_objects() === 0);

  // ================================================================ 6. externs
  console.log("[6] externs are not plain-WASI imports");
  const extDir = join(work, "ext");
  mkdirSync(extDir, { recursive: true });
  const extSource = `extern "env" fn scale(n: i32) -> i32;

pub fn twice(n: i32) -> i32 {
  scale(n) * 2
}

fn main() -> i32 {
  scale(12)
}
`;
  writeFileSync(join(extDir, "ext.rho"), extSource);
  const extBuilt = rho(extDir, "build", "ext.rho", "-o", "ext.wasm", "--dts");
  check("a module with an extern builds", extBuilt.status === 0, extBuilt.stderr);
  const extWasm = readFileSync(join(extDir, "ext.wasm"));
  const extImports = WebAssembly.Module.imports(new WebAssembly.Module(extWasm)).map((i) => `${i.module}.${i.name}`);
  check("the extern rides the import section as env.scale (plus proc_exit)",
    extImports.includes("env.scale") && extImports.includes("wasi_snapshot_preview1.proc_exit"),
    extImports.join(", "));
  // The export side of the story read backwards: an imports-only module
  // still gets declarations — the module-named imports interface types the host
  // functions the module expects, which is what a host author needs.
  const extDts = readFileSync(join(extDir, "ext.d.ts"), "utf8");
  check("the module's d.ts types its extern surface (ExtRhoImports.env.scale)",
    extDts.includes("export interface ExtRhoImports") && extDts.includes(`"scale"(n: number): number;`),
    extDts);

  if (hasWasmtime) {
    const refused = spawnSync("wasmtime", ["run", join(extDir, "ext.wasm")], { encoding: "utf8" });
    if (refused.error) throw refused.error;
    check("plain wasmtime refuses an extern-bearing module",
      refused.status !== 0 && refused.stderr.includes("scale"),
      `status ${refused.status}, stderr: ${refused.stderr.slice(0, 120)}`);
  }

  const extShim = minimalShim(() => {});
  const { instance: extInstance } = await WebAssembly.instantiate(extWasm, {
    ...extShim.imports,
    env: { scale: (n) => n * 2 },
  });
  check("shim host + merged env: the extern callback round-trips, main() === 24",
    extInstance.exports.main() === 24);
  check("shim host + merged env: pub twice(5) === 20", extInstance.exports.twice(5) === 20);

  const extChild = join(work, "wasi-ext-host.mjs");
  writeFileSync(extChild, `import { WASI } from "node:wasi";
import { readFileSync } from "node:fs";
const wasm = readFileSync(process.argv[2]);
const wasi = new WASI({ version: "preview1", returnOnExit: true });
const imports = { ...wasi.getImportObject(), env: { scale: (n) => n * 2 } };
const { instance } = await WebAssembly.instantiate(wasm, imports);
try {
  process.exitCode = wasi.start(instance) ?? 0;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
`);
  const extRun = spawnSync(process.execPath, [extChild, join(extDir, "ext.wasm")], { encoding: "utf8" });
  if (extRun.error) throw extRun.error;
  check("plain node:wasi + merged env: exit status is main()'s 24", extRun.status === 24,
    `got ${extRun.status}; stderr: ${extRun.stderr}`);

  // ================================================================ 7. library
  console.log("[7] a library build (no main) imports nothing");
  const libDir = join(work, "lib");
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(libDir, "lib.rho"), "pub fn one() -> i32 {\n  1\n}\n");
  const libBuilt = rho(libDir, "build", "lib.rho", "-o", "lib.wasm");
  check("a library (no main) builds", libBuilt.status === 0, libBuilt.stderr);
  const libWasm = readFileSync(join(libDir, "lib.wasm"));
  check("the library's import section is empty",
    WebAssembly.Module.imports(new WebAssembly.Module(libWasm)).length === 0);
  const { instance: libInstance } = await WebAssembly.instantiate(libWasm, {});
  check("it instantiates from the EMPTY import object and answers", libInstance.exports.one() === 1);

  // ================================================================ 8. std
  console.log("[8] std imports flatten at compile time — the artifact story holds");
  // A manifest project declaring std by path: the compile flattens the
  // declared dependency's units into one module, the artifact carries no
  // trace of the route, and every engine below pins the stdout line and
  // the relayed exit status on the same bytes.
  const stdDir = join(work, "std-app");
  mkdirSync(join(stdDir, "src"), { recursive: true });
  vendorStd(stdDir);
  writeFileSync(join(stdDir, "rho.toml"), stdDepManifest("std-app"));
  writeFileSync(
    join(stdDir, "src", "main.rho"),
    [
      'import "std/json";',
      "",
      "fn main() -> i32 {",
      '  match json.parse("[3, 14, 159]".intoBytes()) {',
      "    Result.Ok(v) => {",
      "      let mut total = 0;",
      "      let mut i = 0;",
      "      while i < json.arrLen(v) {",
      "        let item = match json.at(v, i) {",
      "          Some(x) => x,",
      "          None => json.Json.Null,",
      "        };",
      "        let n = match json.asInt(item) {",
      "          Some(n) => n,",
      "          None => 0i64,",
      "        };",
      "        total += n as i32;",
      "        i += 1;",
      "      }",
      '      println("std ready: ${total}");',
      "    },",
      '    Result.Err(_) => println("parse failed"),',
      "  }",
      "  7",
      "}",
      "",
    ].join("\n"),
  );
  const stdBuilt = rho(stdDir, "build", "-o", "app.wasm");
  check("a manifest build with a declared std path dependency compiles", stdBuilt.status === 0, stdBuilt.stderr);
  const stdWasm = readFileSync(join(stdDir, "app.wasm"));
  const stdImports = WebAssembly.Module.imports(new WebAssembly.Module(stdWasm)).map((i) => `${i.module}.${i.name}`);
  stdImports.sort();
  check(
    "the std-importing artifact still imports only the WASI its shape needs (proc_exit, fd_write)",
    JSON.stringify(stdImports) === JSON.stringify(["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"]),
    `got ${stdImports.join(", ")}`,
  );

  if (hasWasmtime) {
    const stdRun = rho(stdDir, "run", "--wasmtime");
    check("rho run --wasmtime prints the std program's line", stdRun.stdout.includes("std ready: 176"), stdRun.stdout);
    check("rho run --wasmtime relays its 7", stdRun.status === 7, `got ${stdRun.status}`);
    const stdPlain = spawnSync("wasmtime", ["run", join(stdDir, "app.wasm")], { encoding: "utf8" });
    if (stdPlain.error) throw stdPlain.error;
    check("plain `wasmtime run` (no flags) prints the same line", stdPlain.stdout.includes("std ready: 176"), stdPlain.stdout);
    check("plain `wasmtime run` exits with the same 7", stdPlain.status === 7, `got ${stdPlain.status}`);
  }

  const stdChild = join(work, "wasi-std-host.mjs");
  writeFileSync(stdChild, `import { WASI } from "node:wasi";
import { readFileSync } from "node:fs";
const wasm = readFileSync(process.argv[2]);
const wasi = new WASI({ version: "preview1", returnOnExit: true });
const { instance } = await WebAssembly.instantiate(wasm, wasi.getImportObject());
try {
  process.exitCode = wasi.start(instance) ?? 0;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
`);
  const stdWasiRun = spawnSync(process.execPath, [stdChild, join(stdDir, "app.wasm")], { encoding: "utf8" });
  if (stdWasiRun.error) throw stdWasiRun.error;
  check("plain node:wasi (no rho code) prints the same line", stdWasiRun.stdout.includes("std ready: 176"), JSON.stringify(stdWasiRun.stdout));
  check("plain node:wasi exits with the same 7", stdWasiRun.status === 7, `got ${stdWasiRun.status}; stderr: ${stdWasiRun.stderr}`);

  const stdPrinted = [];
  const stdInstance = await instantiateRho(stdWasm.slice(), (text) => stdPrinted.push(text));
  check("the browser shim answers the same bytes: main() === 7, line printed",
    stdInstance.exports.main() === 7 && stdPrinted.join("").includes("std ready: 176"));
  check("the browser shim's heap balances to 0", stdInstance.exports.__rho_live_objects() === 0);

  // The one nonstandard import, and the honest refusal: an `oom = "hook"`
  // build of the same source imports rho.oom, and plain wasmtime cannot
  // load it — the error names the import. (The in-process refusal,
  // `rho run --wasmtime` exiting before any spawn, is the CLI suite's pin.)
  const hookBuilt = rho(stdDir, "build", "-o", "hook.wasm", "--oom-hook");
  check("the same source builds with --oom-hook", hookBuilt.status === 0, hookBuilt.stderr);
  const hookWasm = readFileSync(join(stdDir, "hook.wasm"));
  const hookImports = WebAssembly.Module.imports(new WebAssembly.Module(hookWasm)).map((i) => `${i.module}.${i.name}`);
  check("the hook build imports rho.oom beside the WASI surface",
    hookImports.includes("rho.oom"), hookImports.join(", "));
  if (hasWasmtime) {
    const hookPlain = spawnSync("wasmtime", ["run", join(stdDir, "hook.wasm")], { encoding: "utf8" });
    if (hookPlain.error) throw hookPlain.error;
    check("plain wasmtime refuses the hook build, naming rho.oom",
      hookPlain.status !== 0 && /rho[.:]:?oom/.test(hookPlain.stderr),
      `status ${hookPlain.status}, stderr: ${hookPlain.stderr.slice(0, 120)}`);
  }

  // ================================================================ 9. package
  console.log("[9] rho package ships and rebuilds");
  // dts = true is the library-author switch: the archive carries the
  // declarations generated fresh from the module.
  writeFileSync(join(app, "rho.toml"), readFileSync(join(app, "rho.toml"), "utf8") + "\n[build]\ndts = true\n");
  const packed = rho(app, "package");
  check("rho package writes the archive", packed.status === 0, packed.stderr);
  const zipPath = join(app, "target", "package", "units-0.1.0.zip");
  const zip = readFileSync(zipPath);
  // STORE-only zip (see packages/cli/src/zip.ts): local headers parse by hand.
  const entries = new Map();
  {
    let p = 0;
    const dv = () => new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    while (p + 4 <= zip.length && dv().getUint32(p, true) === 0x04034b50) {
      const nameLen = dv().getUint16(p + 26, true);
      const extraLen = dv().getUint16(p + 28, true);
      const size = dv().getUint32(p + 18, true);
      const name = Buffer.from(zip.subarray(p + 30, p + 30 + nameLen)).toString("utf8");
      entries.set(name, Buffer.from(zip.subarray(p + 30 + nameLen + extraLen, p + 30 + nameLen + extraLen + size)));
      p += 30 + nameLen + extraLen + size;
    }
  }
  check("the archive carries the module, the manifest, the declarations and the sources (dependency included)",
    ["rho.toml", "units.wasm", "units.d.ts", "src/main.rho", "vendor/math/rho.toml", "vendor/math/src/ops.rho"]
      .every((name) => entries.has(name)),
    `got ${[...entries.keys()].join(", ")}`);
  check("the shipped declarations are the generated ones", entries.get("units.d.ts").toString("utf8") === dts);
  check("the shipped module is the built module", entries.get("units.wasm").equals(wasm));

  // The archive unpacks into a project that rebuilds — byte-identically.
  const unpacked = join(work, "shipped");
  mkdirSync(unpacked, { recursive: true });
  for (const [name, data] of entries) {
    mkdirSync(join(unpacked, name, ".."), { recursive: true });
    writeFileSync(join(unpacked, name), data);
  }
  const rebuilt = rho(unpacked, "build");
  check("the unpacked archive rebuilds", rebuilt.status === 0, rebuilt.stderr);
  check("the rebuilt module is byte-identical to the shipped one",
    readFileSync(join(unpacked, "target", "units", "units.wasm")).equals(wasm));

  // ================================================================ 10. simd
  console.log("[10] a v128 module runs in every engine — the SIMD story holds");
  // The V128 primitive's engine parity: the same simd-importing bytes run
  // in-process (the WASI shim) and under plain wasmtime (simd128 is a
  // default engine feature, no flags), printing the same line and exit.
  const simdDir = join(work, "simd-app");
  mkdirSync(join(simdDir, "src"), { recursive: true });
  vendorStd(simdDir);
  writeFileSync(join(simdDir, "rho.toml"), stdDepManifest("simd-app"));
  writeFileSync(
    join(simdDir, "src", "main.rho"),
    [
      'import "std/simd";',
      "",
      "fn main() -> i32 {",
      "  let mut xs: Array[f32] = Array.new();",
      "  let mut i = 0;",
      "  while i < 8 {",
      "    xs.push(i as f32);",
      "    i += 1;",
      "  }",
      "  let v = xs.loadF32x4(0);",
      "  let w = simd.f32x4Splat(2.0);",
      "  let r = v.f32x4Mul(w);",
      "  let sum = r.f32x4ExtractLane(0) + r.f32x4ExtractLane(1) + r.f32x4ExtractLane(2) + r.f32x4ExtractLane(3);",
      '  println("simd sum: ${sum as i32}");',
      "  7",
      "}",
      "",
    ].join("\n"),
  );
  const simdBuilt = rho(simdDir, "build", "-o", "app.wasm");
  check("a std/simd program compiles", simdBuilt.status === 0, simdBuilt.stderr);
  const simdWasm = readFileSync(join(simdDir, "app.wasm"));
  const simdRun = rho(simdDir, "run");
  check("rho run prints the v128 program's line", simdRun.stdout.includes("simd sum: 12"), simdRun.stdout);
  check("rho run relays its 7", simdRun.status === 7, `got ${simdRun.status}`);
  if (hasWasmtime) {
    const simdPlain = spawnSync("wasmtime", ["run", join(simdDir, "app.wasm")], { encoding: "utf8" });
    if (simdPlain.error) throw simdPlain.error;
    check("plain wasmtime (no flags) prints the same line", simdPlain.stdout.includes("simd sum: 12"), simdPlain.stdout);
    check("plain wasmtime exits with the same 7", simdPlain.status === 7, `got ${simdPlain.status}`);
  }
  const simdPrinted = [];
  const simdInstance = await instantiateRho(simdWasm.slice(), (text) => simdPrinted.push(text));
  check("the browser shim answers the same v128 bytes: main() === 7, line printed",
    simdInstance.exports.main() === 7 && simdPrinted.join("").includes("simd sum: 12"));

  // ================================================================ 11. parity
  console.log("[11] one multi-unit clock program, every host — the parity matrix");
  // The parity fixture: a manifest project whose root file imports the
  // extern-carrying std units (std/clock, std/bench over it), a std-only
  // unit (std/json) and a local user unit — five rho files flatten into
  // ONE module, and every host below runs the same bytes. The lines the
  // program prints are the laws any host must satisfy (pure facts, and
  // ordering bounds on the readings it supplies) — identical text is a
  // meaningful assertion precisely because no wall value leaks into it.
  const parityDir = join(work, "parity");
  mkdirSync(join(parityDir, "src"), { recursive: true });
  vendorStd(parityDir);
  writeFileSync(
    join(parityDir, "rho.toml"),
    `[package]\nname = "parity"\nversion = "0.1.0"\n\n[dependencies]\nstd = "vendor/std"\n\n[build]\ndts = true\n`,
  );
  writeFileSync(
    join(parityDir, "src", "geom.rho"),
    [
      "// A user unit: pure helpers, no externs of its own.",
      "pub fn hypot(a: f64, b: f64) -> f64 {",
      "  (a * a + b * b).sqrt()",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(parityDir, "src", "main.rho"),
    [
      'import "std/clock";',
      'import "std/bench";',
      'import "std/json";',
      'import "geom";',
      "",
      "fn main() -> i32 {",
      "  // Pure clock facts: the same bytes answer the same lines on every host.",
      "  println(\"span: ${clock.atMs(1.0).betweenMs(clock.atMs(2.5))}\");",
      "  println(\"stamp: ${clock.epochRfc3339(1765625472500i64)}\");",
      "  println(\"wall sane: ${clock.epochMs() > 1577836800000i64}\");",
      "  // The live host clock: only the ordering law is portable across hosts.",
      "  let t0 = clock.now();",
      "  let r = bench.bench(\"spin\", 100, fn() -> unit {",
      "    let mut i = 0;",
      "    while i < 50 {",
      "      i += 1;",
      "    }",
      "  });",
      "  let t1 = clock.now();",
      "  println(\"ordered: ${t0.betweenMs(t1) >= 0.0 && r.minMs >= 0.0 && r.medianMs >= r.minMs && r.totalMs >= r.medianMs}\");",
      "  println(\"counts: ${r.batches} ${r.iters}\");",
      "  println(\"geom: ${geom.hypot(3.0, 4.0)}\");",
      "  let v = match json.parse(\"[3, 14, 159]\".intoBytes()) {",
      "    Result.Ok(a) => {",
      "      let item = match json.at(a, 1) {",
      "        Some(x) => x,",
      "        None => json.Json.Null,",
      "      };",
      "      match json.asInt(item) {",
      "        Some(n) => n,",
      "        None => 0i64,",
      "      }",
      "    },",
      "    Result.Err(_) => 0i64,",
      "  };",
      "  println(\"json: ${v}\");",
      "  0",
      "}",
      "",
      "/// The exact span between two fixed monotonic points: the",
      "/// export-call worker path answers it with the same clock group.",
      "pub fn spanMs() -> f64 {",
      "  clock.atMs(1.0).betweenMs(clock.atMs(2.5))",
      "}",
      "",
    ].join("\n"),
  );
  const parityBuilt = rho(parityDir, "build");
  check("the multi-unit clock project (std/clock + std/bench + std/json + a user unit) builds",
    parityBuilt.status === 0, parityBuilt.stderr);
  const parityWasmPath = join(parityDir, "target", "parity", "parity.wasm");
  const parityWasm = readFileSync(parityWasmPath);
  const parityImports = WebAssembly.Module.imports(new WebAssembly.Module(parityWasm))
    .map((i) => `${i.module}.${i.name}`)
    .sort();
  const PARITY_IMPORTS = [
    "rho_clock.clock.monotonicMs",
    "rho_clock.clock.wallEpochMs",
    "wasi_snapshot_preview1.fd_write",
    "wasi_snapshot_preview1.proc_exit",
  ];
  check("the clock program's import set names every import: exactly the rho_clock pair + fd_write + proc_exit",
    JSON.stringify(parityImports) === JSON.stringify(PARITY_IMPORTS), `got ${parityImports.join(", ")}`);
  const parityDts = readFileSync(join(parityDir, "target", "parity", "parity.d.ts"), "utf8");
  check("the .d.ts types the same clock surface (ParityRhoImports.rho_clock, qualified fields)",
    parityDts.includes("ParityRhoImports") && parityDts.includes(`"clock.monotonicMs"(): number;`) &&
      parityDts.includes(`"clock.wallEpochMs"(): number;`), parityDts);

  // The clock group a browser-side host binds, computed from the bytes by
  // the same function run-worker.ts's entries use: its field set must
  // equal the module's rho_clock imports EXACTLY, name for name.
  const parityClock = rhoClockGroupFor(parityWasm);
  const clockFields = Object.keys(parityClock?.[RHO_CLOCK_NAMESPACE] ?? {}).sort();
  check("rhoClockGroupFor binds exactly the section's clock fields, name for name",
    JSON.stringify(clockFields) === JSON.stringify(["clock.monotonicMs", "clock.wallEpochMs"]),
    `got ${clockFields.join(", ")}`);
  check("a module with no clock import gets no clock group (the plain units.wasm)",
    rhoClockGroupFor(wasm) === undefined);

  // The line every host must answer with.
  const PARITY_LINES = [
    "span: 1.5",
    "stamp: 2025-12-13T11:31:12.500Z",
    "wall sane: true",
    "ordered: true",
    "counts: 5 100",
    "geom: 5.0",
    "json: 14",
  ];
  const PARITY_STDOUT = `${PARITY_LINES.join("\n")}\n`;

  // Host A: rho run, in-process, the built-in clock (no flag).
  const parityRun = rho(parityDir, "run");
  check("host rho run (built-in clock): identical stdout", parityRun.status === 0 && parityRun.stdout === PARITY_STDOUT,
    `status ${parityRun.status}, stdout ${JSON.stringify(parityRun.stdout)}`);

  // Host B: the same rho run with the built-in group replaced wholesale by
  // a deterministic table (--extern rho_clock) — the law lines are
  // table-independent, so the stdout is identical again.
  writeFileSync(
    join(parityDir, "table.mjs"),
    [
      "// Deterministic clock: 1.0, 2.0, ... for monotonic reads; a fixed stamp.",
      "let mono = 1.0;",
      "export function monotonicMs() {",
      "  const v = mono;",
      "  mono += 1.0;",
      "  return v;",
      "}",
      "export function wallEpochMs() {",
      "  return 1765625472500;",
      "}",
      "",
    ].join("\n"),
  );
  const parityOverride = rho(parityDir, "run", "--extern", `rho_clock=${join(parityDir, "table.mjs")}`);
  check("host rho run --extern (table replaces the built-in group): identical stdout",
    parityOverride.status === 0 && parityOverride.stdout === PARITY_STDOUT,
    `status ${parityOverride.status}, stdout ${JSON.stringify(parityOverride.stdout)}`);

  // The exact-value rows: a root-file clock extern program whose every
  // reading comes from the table — the same numbers must land through the
  // CLI's --extern mapping and a hand-merged node:wasi group (both bind
  // the table under the names the import section spells).
  const tickDir = join(work, "tick");
  mkdirSync(tickDir, { recursive: true });
  writeFileSync(
    join(tickDir, "tick.rho"),
    [
      'extern "rho_clock" fn monotonicMs() -> f64;',
      'extern "rho_clock" fn wallEpochMs() -> f64;',
      "",
      "fn main() -> i32 {",
      "  let a = monotonicMs();",
      "  let b = monotonicMs();",
      "  println(b - a);",
      "  println(wallEpochMs());",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  const tickBuilt = rho(tickDir, "build", "tick.rho", "-o", "tick.wasm");
  check("the exact-value clock program builds", tickBuilt.status === 0, tickBuilt.stderr);
  const TICK_STDOUT = "1.0\n1765625472500.0\n";
  const tickRun = rho(tickDir, "run", "tick.rho", "--extern", `rho_clock=${join(parityDir, "table.mjs")}`);
  check("rho run --extern answers the exact table values (1, 1765625472500)",
    tickRun.status === 0 && tickRun.stdout === TICK_STDOUT,
    `status ${tickRun.status}, stdout ${JSON.stringify(tickRun.stdout)}`);

  // Host C: plain node:wasi with the clock group merged by hand — the
  // child binds each rho_clock field under the name the section spells
  // (exact field first, then the plain name after the qualification, the documented
  // mapping law), and the same table flows the same values through.
  const clockChild = join(work, "wasi-clock-host.mjs");
  writeFileSync(clockChild, `import { WASI } from "node:wasi";
import { readFileSync } from "node:fs";
const wasm = readFileSync(process.argv[2]);
const wasi = new WASI({ version: "preview1", returnOnExit: true });
const table = {
  monotonicMs: (() => { let v = 1.0; return () => { const r = v; v += 1.0; return r; }; })(),
  wallEpochMs: () => 1765625472500,
};
const clock = {};
for (const imp of WebAssembly.Module.imports(new WebAssembly.Module(wasm))) {
  if (imp.module !== "rho_clock" || imp.kind !== "function") continue;
  const fn = table[imp.name] ?? table[imp.name.slice(imp.name.lastIndexOf(".") + 1)];
  if (fn !== undefined) clock[imp.name] = fn;
}
const imports = { ...wasi.getImportObject(), rho_clock: clock };
const { instance } = await WebAssembly.instantiate(wasm, imports);
try {
  process.exitCode = wasi.start(instance) ?? 0;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
`);
  const tickWasi = spawnSync(process.execPath, [clockChild, join(tickDir, "tick.wasm")], { encoding: "utf8" });
  if (tickWasi.error) throw tickWasi.error;
  check("host node:wasi + hand-merged clock group: the same exact values",
    tickWasi.status === 0 && tickWasi.stdout === TICK_STDOUT,
    `status ${tickWasi.status}, stdout ${JSON.stringify(tickWasi.stdout)}`);
  const parityWasi = spawnSync(process.execPath, [clockChild, parityWasmPath], { encoding: "utf8" });
  if (parityWasi.error) throw parityWasi.error;
  check("host node:wasi + hand-merged clock group: the multi-unit program answers the identical stdout",
    parityWasi.status === 0 && parityWasi.stdout === PARITY_STDOUT,
    `status ${parityWasi.status}, stdout ${JSON.stringify(parityWasi.stdout)}`);

  // Host D: engines that cannot link host functions refuse the module,
  // naming the pairs — the loud row of the matrix.
  if (hasWasmtime) {
    const refused = spawnSync("wasmtime", ["run", parityWasmPath], { encoding: "utf8" });
    if (refused.error) throw refused.error;
    check("plain wasmtime refuses the clock program (names rho_clock)",
      refused.status !== 0 && refused.stderr.includes("rho_clock"),
      `status ${refused.status}, stderr: ${refused.stderr.slice(0, 120)}`);
  }
  const cliRefused = rho(parityDir, "run", "--wasmtime");
  check("rho run --wasmtime refuses up front, naming both clock pairs",
    cliRefused.status === 1 &&
      cliRefused.stderr.includes("rho_clock.clock.monotonicMs") &&
      cliRefused.stderr.includes("rho_clock.clock.wallEpochMs"),
    `status ${cliRefused.status}, stderr: ${cliRefused.stderr.slice(0, 200)}`);

  // Host E: the site's worker path — the playground core entries
  // run-worker.ts posts to, driven here against the CLI-built bytes.
  // (The headless-browser confirmation of the same worker wiring stays in
  // the site suite: packages/site/test types-and-runs a clock program
  // through the real worker.) The run rows answer the identical stdout;
  // the export-call row answers the root pub fn through the same clock.
  const workerRun = await executeProgram(new Uint8Array(parityWasm));
  check("host run worker (executeProgram): identical stdout, main() === 0, heap clean",
    workerRun.ok === true && workerRun.printed === PARITY_STDOUT && workerRun.value === "0" &&
      workerRun.liveObjects === 0,
    JSON.stringify(workerRun));
  const workerCall = await callRhoExport(new Uint8Array(parityWasm), { name: "spanMs", params: [], result: "f64" }, []);
  check("host export worker (callRhoExport): spanMs() === 1.5 with the same clock group bound",
    workerCall.ok === true && workerCall.value === "1.5" && workerCall.liveObjects === 0,
    JSON.stringify(workerCall));

  // Host F: a raw embedder — instantiateRho plus the clock group the
  // module's bytes name (the documented embedder flow for a non-browser
  // shim host that wants the built-in clock).
  const embedPrinted = [];
  const embed = await instantiateRho(parityWasm.slice(), (text) => embedPrinted.push(text), undefined, {
    imports: rhoClockGroupFor(parityWasm),
  });
  check("host raw embedder (instantiateRho + rhoClockGroupFor): identical stdout, main() === 0",
    embed.exports.main() === 0 && embedPrinted.join("") === PARITY_STDOUT,
    `main ${embed.exports.main()}, stdout ${JSON.stringify(embedPrinted.join(""))}`);
  check("host raw embedder: the heap balances to 0", embed.exports.__rho_live_objects() === 0);

  // The import-surface law's edge cases, pinned on the clock.
  // (a) A DEAD extern contributes no import: std/clock imported but never
  //     called leaves the section WASI-only, and no host needs a clock.
  const deadDir = join(work, "dead-clock");
  mkdirSync(join(deadDir, "src"), { recursive: true });
  vendorStd(deadDir);
  writeFileSync(join(deadDir, "rho.toml"), stdDepManifest("dead-clock"));
  writeFileSync(
    join(deadDir, "src", "main.rho"),
    [
      'import "std/clock";',
      "",
      "fn main() -> i32 {",
      "  println(\"dead clock: 42\");",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  const deadBuilt = rho(deadDir, "build", "-o", "dead.wasm");
  check("the dead-clock-extern program builds", deadBuilt.status === 0, deadBuilt.stderr);
  const deadWasm = readFileSync(join(deadDir, "dead.wasm"));
  const deadImports = WebAssembly.Module.imports(new WebAssembly.Module(deadWasm))
    .map((i) => `${i.module}.${i.name}`)
    .sort();
  check("a dead clock extern contributes NO import (fd_write + proc_exit only)",
    JSON.stringify(deadImports) ===
      JSON.stringify(["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"]),
    `got ${deadImports.join(", ")}`);
  check("the dead-extern module gets no clock group from rhoClockGroupFor",
    rhoClockGroupFor(deadWasm) === undefined);
  const deadPrinted = [];
  const deadInstance = await instantiateRho(deadWasm.slice(), (text) => deadPrinted.push(text));
  check("the dead-extern module runs with NO clock group on any host",
    deadInstance.exports.main() === 0 && deadPrinted.join("") === "dead clock: 42\n");

  // (b) A --lib build with reachable clock externs: proc_exit is gated off
  //     with the program surface (no main, no _start), but the extern the
  //     pub fns reach STAYS an import — a library still reads the host.
  const libClockDir = join(work, "lib-clock");
  mkdirSync(libClockDir, { recursive: true });
  writeFileSync(
    join(libClockDir, "lib.rho"),
    [
      'extern "rho_clock" fn monotonicMs() -> f64;',
      "",
      "pub fn elapsedFrom(ms: f64) -> f64 {",
      "  monotonicMs() - ms",
      "}",
      "",
      "pub fn pure(n: i32) -> i32 {",
      "  n * 2",
      "}",
      "",
    ].join("\n"),
  );
  const libClockBuilt = rho(libClockDir, "build", "lib.rho", "--lib", "--out", "dist");
  check("the --lib build with a clock extern builds", libClockBuilt.status === 0, libClockBuilt.stderr);
  const libClockWasm = readFileSync(join(libClockDir, "dist", "lib.wasm"));
  const libClockImports = WebAssembly.Module.imports(new WebAssembly.Module(libClockWasm))
    .map((i) => `${i.module}.${i.name}`)
    .sort();
  check("the --lib build's import set is exactly its reachable clock extern (proc_exit gated off)",
    JSON.stringify(libClockImports) === JSON.stringify(["rho_clock.monotonicMs"]),
    `got ${libClockImports.join(", ")}`);
  const libClockExports = WebAssembly.Module.exports(new WebAssembly.Module(libClockWasm)).map((x) => x.name);
  check("the --lib build exports no program surface (no main, no _start)",
    !libClockExports.includes("main") && !libClockExports.includes("_start"),
    `got ${libClockExports.join(", ")}`);
  const libClock = await instantiateRho(libClockWasm.slice(), () => {}, undefined, {
    imports: rhoClockGroupFor(libClockWasm),
  });
  check("the --lib build answers through the merged clock group: pure(21) === 42, elapsedFrom(0.0) >= 0.0, heap clean",
    libClock.exports.pure(21) === 42 &&
      libClock.exports.elapsedFrom(0.0) >= 0.0 &&
      libClock.exports.__rho_live_objects() === 0);

  // (c) stdin and the clock ride ONE module: both import groups merge —
  //     the worker path binds fd_read (its input source) AND the clock
  //     group in the same instantiate, and the merged shape is named.
  const bothDir = join(work, "both");
  mkdirSync(join(bothDir, "src"), { recursive: true });
  vendorStd(bothDir);
  writeFileSync(join(bothDir, "rho.toml"), stdDepManifest("both"));
  writeFileSync(
    join(bothDir, "src", "main.rho"),
    [
      'import "std/clock";',
      "",
      "fn main() -> i32 {",
      "  let line = match readLine() { Option.Some(l) => l, Option.None => \"\" };",
      "  let t0 = clock.now();",
      "  let mut i = 0;",
      "  while i < 100 {",
      "    i += 1;",
      "  }",
      "  let t1 = clock.now();",
      "  print(line);",
      "  print(\"\\n\");",
      "  println(\"ordered: ${t0.betweenMs(t1) >= 0.0}\");",
      "  println(\"wall sane: ${clock.epochMs() > 1577836800000i64}\");",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  const bothBuilt = rho(bothDir, "build", "-o", "both.wasm");
  check("the stdin+clock program builds", bothBuilt.status === 0, bothBuilt.stderr);
  const bothWasm = readFileSync(join(bothDir, "both.wasm"));
  const bothImports = WebAssembly.Module.imports(new WebAssembly.Module(bothWasm))
    .map((i) => `${i.module}.${i.name}`)
    .sort();
  check("stdin + clock in one module: the import set is exactly {fd_read, fd_write, proc_exit, rho_clock pair}",
    JSON.stringify(bothImports) === JSON.stringify([
      "rho_clock.clock.monotonicMs",
      "rho_clock.clock.wallEpochMs",
      "wasi_snapshot_preview1.fd_read",
      "wasi_snapshot_preview1.fd_write",
      "wasi_snapshot_preview1.proc_exit",
    ]),
    `got ${bothImports.join(", ")}`);
  const bothRun = await executeProgram(new Uint8Array(bothWasm), new TextEncoder().encode("hello worker\n"));
  check("the worker answers both groups in one instantiate: the stdin line echoes, the clock laws hold, heap clean",
    bothRun.ok === true &&
      bothRun.printed === "hello worker\nordered: true\nwall sane: true\n" &&
      bothRun.liveObjects === 0,
    JSON.stringify(bothRun));
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}

console.log("");
if (failures.length === 0) {
  console.log(`WASI-INTEROP VERDICT: all ${passed} checks green — the module x WASI story holds end to end.`);
} else {
  console.log(`WASI-INTEROP VERDICT: ${failures.length} check(s) FAILED of ${passed + failures.length}:`);
  for (const name of failures) console.log(`  - ${name}`);
  process.exit(1);
}

// Helpers for the instantiateRho leg, defined once and used only there.
function passStringOn(exports, text) {
  const encoded = new TextEncoder().encode(text);
  const ptr = exports.rho_abi_alloc(encoded.length, ALLOC_STRING);
  new Uint8Array(exports.memory.buffer).set(encoded, ptr + 24);
  return ptr;
}
function readStringOn(exports, ptr) {
  const view = new DataView(exports.memory.buffer);
  const len = view.getUint32(ptr + 12, true);
  const text = new TextDecoder().decode(new Uint8Array(exports.memory.buffer).subarray(ptr + 24, ptr + 24 + len));
  exports.rho_abi_free(ptr);
  return text;
}
