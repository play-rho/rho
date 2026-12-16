// The module x WASI story, end to end — one probe, real engines only.
//
// Builds the .probe/wasi-app fixture (a multi-file rho project with a path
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
//
// Usage: node .probe/wasi-interop.mjs   (run `pnpm build` first)

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { instantiateRho, readRhoAbiVersion, RhoExit } from "../packages/compiler/dist/src/index.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const FIXTURE = fileURLToPath(new URL("./wasi-app/", import.meta.url));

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
    !exports.includes("twice"), "ops::twice leaked into the export section");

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
  check("rho_abi section names format version 1", readRhoAbiVersion(wasm) === 1,
    `got ${readRhoAbiVersion(wasm)}`);

  const dts = readFileSync(dtsPath, "utf8");
  const dtsWanted = [
    "export declare function add(arg0: number, arg1: number): number;",
    "export declare function fib(arg0: bigint): bigint;",
    "export declare function shout(arg0: string): string;",
    "export declare function checksum(arg0: Uint8Array): number;",
    "export declare function twice_via_ops(arg0: number): number;",
  ];
  check("the .d.ts declares every pub fn with its boundary type",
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
    new Uint8Array(instance.exports.memory.buffer).set(encoded, ptr + 20);
    return ptr;
  };
  const readString = (ptr) => {
    const view = new DataView(instance.exports.memory.buffer);
    const len = view.getUint32(ptr + 12, true);
    const bytes = new Uint8Array(instance.exports.memory.buffer);
    const text = new TextDecoder().decode(bytes.subarray(ptr + 20, ptr + 20 + len));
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
    extDts.includes("export interface ExtRhoImports") && extDts.includes(`"scale"(arg0: number): number;`),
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
  // A single-file program (no manifest) importing std units: the builtin
  // `std` dependency every host registers, exactly the import a project's
  // root writes. The program prints through std and returns 7, so every
  // engine leg can pin both the stdout line and the relayed exit status.
  const stdDir = join(work, "std-app");
  mkdirSync(stdDir, { recursive: true });
  writeFileSync(
    join(stdDir, "app.rho"),
    [
      'import "std/json";',
      "",
      "fn main() -> i32 {",
      '  match json::parse("[3, 14, 159]".intoBytes()) {',
      "    Result::Ok(v) => {",
      "      let mut total = 0;",
      "      let mut i = 0;",
      "      while i < json::arrLen(v) {",
      "        let item = match json::at(v, i) {",
      "          Some(x) => x,",
      "          None => json::Json::Null,",
      "        };",
      "        let n = match json::asInt(item) {",
      "          Some(n) => n,",
      "          None => 0i64,",
      "        };",
      "        total += n as i32;",
      "        i += 1;",
      "      }",
      '      println("std ready: ${total}");',
      "    },",
      '    Result::Err(_) => println("parse failed"),',
      "  }",
      "  7",
      "}",
      "",
    ].join("\n"),
  );
  const stdBuilt = rho(stdDir, "build", "app.rho", "-o", "app.wasm");
  check("a single-file build with std imports compiles", stdBuilt.status === 0, stdBuilt.stderr);
  const stdWasm = readFileSync(join(stdDir, "app.wasm"));
  const stdImports = WebAssembly.Module.imports(new WebAssembly.Module(stdWasm)).map((i) => `${i.module}.${i.name}`);
  stdImports.sort();
  check(
    "the std-importing artifact still imports only the WASI its shape needs (proc_exit, fd_write)",
    JSON.stringify(stdImports) === JSON.stringify(["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"]),
    `got ${stdImports.join(", ")}`,
  );

  if (hasWasmtime) {
    const stdRun = rho(stdDir, "run", "app.rho", "--wasmtime");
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
  const hookBuilt = rho(stdDir, "build", "app.rho", "-o", "hook.wasm", "--oom-hook");
  check("the same source builds with --oom-hook", hookBuilt.status === 0, hookBuilt.stderr);
  const hookWasm = readFileSync(join(stdDir, "hook.wasm"));
  const hookImports = WebAssembly.Module.imports(new WebAssembly.Module(hookWasm)).map((i) => `${i.module}.${i.name}`);
  check("the hook build imports rho.oom beside the WASI surface",
    hookImports.includes("rho.oom"), hookImports.join(", "));
  if (hasWasmtime) {
    const hookPlain = spawnSync("wasmtime", ["run", join(stdDir, "hook.wasm")], { encoding: "utf8" });
    if (hookPlain.error) throw hookPlain.error;
    check("plain wasmtime refuses the hook build, naming rho::oom",
      hookPlain.status !== 0 && hookPlain.stderr.includes("rho::oom"),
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
    ["rho.toml", "units.wasm", "units.d.ts", "src/main.rho", "vendor/math/rho.toml", "vendor/math/ops.rho"]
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
  mkdirSync(simdDir, { recursive: true });
  writeFileSync(
    join(simdDir, "app.rho"),
    [
      'import "std/simd";',
      "",
      "fn main() -> i32 {",
      "  let xs: Array[f32] = Array.new();",
      "  let mut i = 0;",
      "  while i < 8 {",
      "    xs.push(i as f32);",
      "    i += 1;",
      "  }",
      "  let v = xs.loadF32x4(0);",
      "  let w = simd::f32x4Splat(2.0);",
      "  let r = v.f32x4Mul(w);",
      "  let sum = r.f32x4ExtractLane(0) + r.f32x4ExtractLane(1) + r.f32x4ExtractLane(2) + r.f32x4ExtractLane(3);",
      '  println("simd sum: ${sum as i32}");',
      "  7",
      "}",
      "",
    ].join("\n"),
  );
  const simdBuilt = rho(simdDir, "build", "app.rho", "-o", "app.wasm");
  check("a std/simd program compiles", simdBuilt.status === 0, simdBuilt.stderr);
  const simdWasm = readFileSync(join(simdDir, "app.wasm"));
  const simdRun = rho(simdDir, "run", "app.rho");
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
  new Uint8Array(exports.memory.buffer).set(encoded, ptr + 20);
  return ptr;
}
function readStringOn(exports, ptr) {
  const view = new DataView(exports.memory.buffer);
  const len = view.getUint32(ptr + 12, true);
  const text = new TextDecoder().decode(new Uint8Array(exports.memory.buffer).subarray(ptr + 20, ptr + 20 + len));
  exports.rho_abi_free(ptr);
  return text;
}
