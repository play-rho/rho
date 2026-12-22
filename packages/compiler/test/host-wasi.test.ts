/**
 * The host surface's `[host] wasi` setting, end to end through the real
 * pipeline. The manifest's `[host] wasi = "none" | "streams" | "fs" | "full"`
 * names the WASI preview1 tiers the module's host offers (the default,
 * spelled nowhere, is `full`), and the compiler enforces the named surface
 * at every need:
 *
 * - `print`/`println`/`eprint`/`eprintln` and `readLine` lower to the
 *   streams tier's `fd_write`/`fd_read` imports — a build whose setting
 *   withholds the streams tier refuses at the call, naming the setting
 *   (E0237, the acceptance law);
 * - a status-returning `main`'s `_start` wrapper imports `proc_exit` (the
 *   same tier) — a program build under `none` refuses at the entry point;
 *   a unit main's wrapper imports nothing and compiles; a library build has
 *   no wrapper and compiles;
 * - a `wasi_snapshot_preview1` extern declaration IS the import need — the
 *   two std seam units declare preview1 and nowhere else (std/stream's
 *   fd_read/fd_write the streams tier, std/fs's file functions the fs
 *   tier) — and a declaration whose tier the setting withholds refuses at
 *   the declaration;
 * - the emitted module's `rho_abi` capability list records the tiers the
 *   import section carries, the emitter's fixed imports included: a
 *   print-only module records `wasi-streams` without declaring any extern,
 *   an fs-tier module records both tiers, a `none` build records neither;
 * - at instantiate, a host binding no fs shim refuses the module BY NAME
 *   (`RhoFsUnavailable`, naming the fs functions and the shim cure) — the
 *   named refusal the section's tier recording exists for — and binding a
 *   minimal EBADF shim instantiates the same module.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  check,
  compile,
  compileProject,
  instantiateRho,
  RhoFsUnavailable,
  type ProjectScope,
} from "../src/index.js";
import { readRhoAbi } from "../src/abi.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../std");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  // The std tree's own sibling imports (`std/stream` from std/fs) route
  // through the same dependency name, rooted at the tree itself.
  { dir: STD_ROOT, dependencies: [{ name: "std", root: STD_ROOT }] },
];

/** Compile a project-shaped source with a host setting; answer the diagnostics. */
function checkProjectHost(
  source: string,
  wasi: "none" | "streams" | "fs" | "full" | undefined,
  library = false,
) {
  return compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
    build: {
      ...(wasi !== undefined ? { host: { wasi } } : {}),
      ...(library ? { library: true } : {}),
    },
  }).result;
}

/** The E0237 diagnostics a check produced, messages only. */
function wasiErrors(diagnostics: Array<{ code?: string; message: string }>): string[] {
  return diagnostics.filter((d) => d.code === "E0237").map((d) => d.message);
}

describe("the [host] wasi setting: the compile gate", () => {
  it("print under none refuses naming the setting", () => {
    const result = check('fn main() {\n  print("hello");\n}', {
      build: { host: { wasi: "none" } },
    });
    const errors = wasiErrors(result.diagnostics);
    assert.equal(errors.length, 1, JSON.stringify(result.diagnostics, null, 2));
    assert.match(
      errors[0]!,
      /'print' needs the WASI streams tier \('fd_write'\) and this build's \[host\] wasi = "none" setting does not offer it/,
      "the refusal names the setting verbatim",
    );
    assert.match(errors[0]!, /raise the key to 'streams', 'fs' or 'full', or drop the call/);
  });

  it("the whole print family and readLine refuse under none", () => {
    for (const name of ["print", "println", "eprint", "eprintln"]) {
      const result = check(`fn main() {\n  ${name}(1);\n}`, {
        build: { host: { wasi: "none" } },
      });
      const errors = wasiErrors(result.diagnostics);
      assert.equal(errors.length, 1, `${name}: ${JSON.stringify(result.diagnostics, null, 2)}`);
      assert.match(errors[0]!, new RegExp(`'${name}' needs the WASI streams tier`));
    }
    const reader = check("fn main() {\n  match readLine() { Option.Some(_) => {}, Option.None => {} }\n}", {
      build: { host: { wasi: "none" } },
    });
    const errors = wasiErrors(reader.diagnostics);
    assert.ok(
      errors.some((m) => /'readLine' needs the WASI streams tier \('fd_read'\)/.test(m)),
      JSON.stringify(errors, null, 2),
    );
  });

  it("a status-returning main refuses under none; a unit main and a library main compile", () => {
    const status = check("fn main() -> i32 { 0 }", { build: { host: { wasi: "none" } } });
    const errors = wasiErrors(status.diagnostics);
    assert.equal(errors.length, 1, JSON.stringify(status.diagnostics, null, 2));
    assert.match(errors[0]!, /main needs the WASI streams tier \('proc_exit'\)/);

    const resultMain = check(
      "fn main() -> Result[i32, string] { Result.Ok(0) }",
      { build: { host: { wasi: "none" } } },
    );
    assert.equal(wasiErrors(resultMain.diagnostics).length, 1);

    const unit = check('fn main() { }', { build: { host: { wasi: "none" } } });
    assert.equal(
      unit.diagnostics.filter((d) => d.severity === "error").length,
      0,
      JSON.stringify(unit.diagnostics, null, 2),
    );

    const library = compileProject("fn main() -> i32 { 0 }", {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { host: { wasi: "none" }, library: true },
    }).result;
    assert.equal(
      library.diagnostics.filter((d) => d.severity === "error").length,
      0,
      "a library build has no _start wrapper, so its status main is inert",
    );
  });

  it("print under streams compiles; the module records wasi-streams from the fixed import", () => {
    const result = check('fn main() {\n  print("hello");\n}', {
      build: { host: { wasi: "streams" } },
    });
    assert.equal(
      result.diagnostics.filter((d) => d.severity === "error").length,
      0,
      JSON.stringify(result.diagnostics, null, 2),
    );
    const out = compile('fn main() {\n  print("hello");\n}', {
      build: { host: { wasi: "streams" } },
    });
    const abi = readRhoAbi(out.wasm!);
    assert.deepEqual(abi?.capabilities, ["wasi-streams"]);
    // The module's import section itself carries the fixed fd_write (the
    // section's import table records the declared externs; print's import
    // is the emitter's own).
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(out.wasm!.slice().buffer));
    assert.ok(
      imports.some((imp) => imp.module === "wasi_snapshot_preview1" && imp.name === "fd_write"),
      JSON.stringify(imports),
    );
  });

  it("a none build emits a module with no preview1 import and no tier recorded", () => {
    const out = compile("fn main() { }", { build: { host: { wasi: "none" } } });
    const abi = readRhoAbi(out.wasm!);
    assert.equal(
      abi?.imports.filter((imp) => imp.module === "wasi_snapshot_preview1").length,
      0,
    );
    assert.deepEqual(abi?.capabilities, []);
  });
});

describe("the [host] wasi setting: the seam units' declarations", () => {
  it("std/stream under none refuses at the fd declarations, naming the setting", () => {
    const result = checkProjectHost('import "std/stream";\nfn main() { }', "none");
    const errors = wasiErrors(result.diagnostics);
    assert.ok(errors.length >= 2, JSON.stringify(result.diagnostics, null, 2));
    for (const fn of ["fd_read", "fd_write"]) {
      assert.ok(
        errors.some((m) => m.startsWith(`extern 'stream.${fn}' needs the WASI streams tier ('${fn}')`)),
        `fd_read/fd_write refusals, got: ${JSON.stringify(errors)}`,
      );
    }
    assert.ok(errors.every((m) => /\[host\] wasi = "none"/.test(m)));
  });

  it("std/fs under streams refuses at the fs-tier declarations", () => {
    const result = checkProjectHost('import "std/fs";\nfn main() { }', "streams");
    const errors = wasiErrors(result.diagnostics);
    assert.ok(errors.length >= 1, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(
      errors.every((m) => /needs the WASI fs tier \('(?:path_|fd_)/.test(m)),
      JSON.stringify(errors, null, 2),
    );
    assert.ok(errors.every((m) => /\[host\] wasi = "streams"/.test(m)));
    assert.ok(
      errors.some((m) => m.includes("'path_open'")),
      "the refusal names a path function",
    );
  });

  it("std/fs under fs compiles; the module records both tiers and instantiates only with a shim", async () => {
    const source = [
      'import "std/fs";',
      "fn main() -> i32 {",
      '  if fs.exists("rho-host-wasi-probe") { return 1; }',
      "  0",
      "}",
    ].join("\n");
    const result = checkProjectHost(source, "fs");
    assert.equal(
      result.diagnostics.filter((d) => d.severity === "error").length,
      0,
      JSON.stringify(result.diagnostics, null, 2),
    );
    const project = compileProject(source, {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { host: { wasi: "fs" } },
    });
    const wasm = project.result.wasm!;
    const abi = readRhoAbi(wasm);
    assert.ok(abi?.capabilities.includes("wasi-fs"), String(abi?.capabilities));
    assert.ok(abi?.capabilities.includes("wasi-streams"), String(abi?.capabilities));

    // No fs binding: the refusal names the module's fs functions and the
    // cure — never the engine's bare missing-import error.
    let refused: unknown;
    try {
      await instantiateRho(wasm.slice(), () => {}, () => null);
      assert.fail("the fs-tier module instantiated with no fs binding");
    } catch (err) {
      refused = err;
    }
    assert.ok(refused instanceof RhoFsUnavailable, String(refused));
    assert.ok(
      refused.wanted.includes("path_filestat_get") || refused.wanted.includes("fd_prestat_get"),
      `wanted: ${JSON.stringify(refused.wanted)}`,
    );
    assert.match(refused.message, /binds no fs shim/);
    assert.match(refused.message, /wasi_snapshot_preview1/);

    // A minimal EBADF shim over the fs tier binds: the same module
    // instantiates, runs, and answers the errno path (no preopen —
    // exists() answers false).
    const shim: WebAssembly.Imports = {
      wasi_snapshot_preview1: {
        fd_close: () => 8,
        fd_seek: () => 70,
        fd_filestat_get: () => 8,
        fd_prestat_get: () => 8,
        fd_prestat_dir_name: () => 8,
        fd_readdir: () => 8,
        path_open: () => 8,
        path_filestat_get: () => 8,
        path_create_directory: () => 8,
        path_remove_directory: () => 8,
        path_unlink_file: () => 8,
        path_rename: () => 8,
      },
    };
    const instance = await instantiateRho(wasm.slice(), () => {}, () => null, {
      imports: shim,
    });
    const exit = (instance.exports["main"] as () => number)();
    assert.equal(exit, 0, "exists() on a shim with no preopen answers false");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
