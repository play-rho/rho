/**
 * Integration tests for `demo/interop/js-caller` — the installed-flow JS+TS interop
 * demo: a multi-file rho project (entry + two units importing each other and
 * the toolchain's std) whose `rho build --web --dts` artifacts a JavaScript
 * caller loads and calls.
 *
 * Covers, in order:
 * 1. The demo's own build (`node demo/interop/js-caller/build.mjs`, the repo-internal
 *    mapping of the documented `rho build -o build/app.wasm --web --dts`)
 *    writes the three artifacts, and the declarations name the exports.
 * 2. `node demo/interop/js-caller/caller.mjs` runs against those artifacts and pins
 *    its output lines — real values crossing both boundary directions, no
 *    leak left behind.
 * 3. The declarations type the caller: `tsc -p demo/interop/js-caller` accepts it,
 *    and refuses a deliberately mis-typed call against the same surface.
 * 4. The entry program compiles and runs under `rho run`, its exit status
 *    0 and its stdout pinned in code below.
 * 5. Every `.rho` source in the demo is formatter-clean.
 *
 * The build script runs the workspace CLI (packages/cli/dist/cli.js) in the
 * `rho` role — the in-repo stand-in for the installed binary, the same
 * substitution `tools/publish.test.mjs` proves at pack level.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { format } from "../packages/compiler/dist/src/index.js";

ensureStdInstall(["std"]);
const rootDir = fileURLToPath(new URL("../", import.meta.url));
const demoDir = join(rootDir, "demo", "interop", "js-caller");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const TSC = join(rootDir, "node_modules", ".bin", "tsc");

function run(cmd, args, opts = {}) {
  const proc = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (proc.error) throw proc.error;
  return proc;
}

describe("js-caller demo", () => {
  it("build.mjs (the documented rho build, on the workspace CLI) writes the three artifacts", () => {
    const proc = run(process.execPath, [join(demoDir, "build.mjs")]);
    assert.equal(proc.status, 0, `build.mjs failed:\n${proc.stderr}`);
    for (const artifact of ["app.wasm", "app.js", "app.d.ts"]) {
      assert.ok(
        existsSync(join(demoDir, "build", artifact)),
        `build/${artifact} must exist after the build`,
      );
    }
    // The declarations are the glue's whole surface: load plus one method
    // per exported pub fn, typed by the module's own rho_abi section — the
    // composite cells included (a struct as an interface, an enum as a
    // discriminated union, Option as `| null`, a Result's Err arm as a
    // typed error).
    const dts = readFileSync(join(demoDir, "build", "app.d.ts"), "utf8");
    for (const line of [
      "export declare function loadApp(source?: BufferSource | WebAssembly.Module | AppLoadOptions | null, options?: AppLoadOptions): Promise<AppRhoModule>;",
      "distance(ax: number, ay: number, bx: number, by: number): number;",
      "areaReport(r: number, digits: number): string;",
      "pad(text: string, width: number): string;",
      "liveObjects(): number;",
      "export interface AppVec2 {",
      "  dx: number;",
      "  dy: number;",
      "}",
      "export type AppHue =",
      '  | { tag: "Named"; f0: string }',
      '  | "Plain";',
      "scale(v: AppVec2, k: number): AppVec2;",
      "hueCode(h: AppHue): number;",
      "ratio(v: number): string | null;",
      "safeHalf(v: number): number;",
      "@throws AppRhoError<string>",
      "export declare class AppRhoError<E = unknown> extends Error {",
    ]) {
      assert.ok(dts.includes(line), `build/app.d.ts must spell: ${line}`);
    }
  });

  it("caller.mjs calls the exports with real values and leaks nothing", () => {
    const proc = run(process.execPath, [join(demoDir, "caller.mjs")], { cwd: demoDir });
    assert.equal(proc.status, 0, `caller.mjs failed:\n${proc.stderr}`);
    assert.equal(
      proc.stdout,
      [
        "distance(0, 0 -> 3, 4) = 5",
        'areaReport(2.5, 4)     = "19.6350"',
        'pad("rho", 8)          = "     rho"',
        'scale({dx: 3, dy: 4}, 2)  = {"dx":6,"dy":8}',
        'hueCode("Plain")          = 0',
        "hueCode(Named cerulean)   = 8",
        "hueCode(Named of scaled)  = 1",
        "ratio(8), ratio(0)        = 12 null",
        "safeHalf(9)               = 4.5",
        'safeHalf(-4)              = RhoError: "negative input"',
        "liveObjects()          = 0",
        "",
      ].join("\n"),
      "the caller's output pins the boundary values",
    );
  });

  it("the generated declarations type-check the caller — and refuse a mis-typed call", () => {
    const accepted = run(TSC, ["-p", "."], { cwd: demoDir });
    assert.equal(
      accepted.status,
      0,
      `tsc rejected caller.mjs:\n${accepted.stdout}\n${accepted.stderr}`,
    );

    // The same check, pointed at a call the declarations refuse: a string
    // result assigned to a number, via JSDoc (a .mjs carries no TS syntax).
    // The probe file rides tsconfig.probe.json (the demo's tsconfig with a
    // one-file include), written here and removed after.
    const mis = join(demoDir, "mistyped.mjs");
    writeFileSync(
      mis,
      [
        "// Generated by tools/jscaller.test.mjs: one mis-typed call against build/app.d.ts.",
        'import { loadApp } from "./build/app.js";',
        "const app = await loadApp(new Uint8Array(0));",
        "/** @type {number} */",
        'const misTyped = app.pad("x", 2);',
        "void misTyped;",
        "",
      ].join("\n"),
    );
    try {
      const refused = run(TSC, ["-p", "tsconfig.probe.json"], { cwd: demoDir });
      assert.equal(refused.status, 2, "tsc must refuse the mis-typed call");
      assert.match(
        `${refused.stdout}\n${refused.stderr}`,
        /string.*is not assignable to type.*number/,
        "the error names both types",
      );
    } finally {
      rmSync(mis);
    }
  });

  it("the entry runs under rho run: exit status 0, stdout pinned in code", () => {
    const proc = run(process.execPath, [cliPath, "run", join("demo", "interop", "js-caller", "src", "main.rho")], {
      cwd: rootDir,
    });
    assert.equal(proc.status, 0, proc.stderr);
    assert.equal(
      proc.stdout,
      "area(r = 1) = 3.142\ncolumn(42, 6) = |    42|\n",
      "the entry's stdout (pinned in code)",
    );
  });

  it("every .rho source in the demo is formatter-clean", () => {
    for (const file of ["src/main.rho", "src/geom.rho", "src/format.rho"]) {
      const source = readFileSync(join(demoDir, file), "utf8");
      assert.equal(format(source), source, `${file} is not formatter-clean`);
    }
  });
});
