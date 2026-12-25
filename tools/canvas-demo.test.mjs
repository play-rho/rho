/**
 * Integration tests for `demo/interop/canvas-host` — the host-binding
 * demo: a rho project whose exports draw and filter through the
 * `rho_canvas` host group std/canvas wraps, loaded by a TypeScript host
 * that pins the whole scenario against the recorded scene — no browser,
 * no live canvas anywhere.
 *
 * Covers, in order:
 * 1. The demo's build (`node demo/interop/canvas-host/build.mjs`, the
 *    repo-internal mapping of the documented `rho build -o build/app.wasm
 *    --web --dts`) writes the three artifacts, and the declarations name
 *    the exports with their view-mode results and the qualified
 *    `rho_canvas` imports.
 * 2. The recording (`node record.mjs`, check mode) matches the oracles —
 *    the committed recorded/scene.json cannot drift silently.
 * 3. `node host.ts` runs the TypeScript host and pins its output lines —
 *    every law prints `exact`, the view-lifetime counts line up, and the
 *    exit is leak-free.
 * 4. The declarations type the host: `tsc -p demo/interop/canvas-host`
 *    accepts it, and refuses a deliberately mis-typed call against the
 *    same surface.
 * 5. `rho run` on the project pins its report — the same module on the
 *    CLI's built-in software canvas.
 * 6. Every `.rho` source in the demo is formatter-clean.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { format } from "../packages/compiler/dist/src/index.js";

// The CLI legs compile the project through its declared routes; the
// installs ride the repo's node_modules.
ensureStdInstall(["std", "web"]);

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const demoDir = join(rootDir, "demo", "interop", "canvas-host");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");
const TSC = join(rootDir, "node_modules", ".bin", "tsc");

function run(cmd, args, opts = {}) {
  const proc = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (proc.error) throw proc.error;
  return proc;
}

describe("canvas-host demo", () => {
  it("build.mjs (the documented rho build, on the workspace CLI) writes the three artifacts", () => {
    const proc = run(process.execPath, [join(demoDir, "build.mjs")]);
    assert.equal(proc.status, 0, `build.mjs failed:\n${proc.stderr}`);
    for (const artifact of ["app.wasm", "app.js", "app.d.ts"]) {
      assert.ok(existsSync(join(demoDir, "build", artifact)), `build/${artifact} missing`);
    }
    const dts = readFileSync(join(demoDir, "build", "app.d.ts"), "utf8");
    // The view-mode results carry the zero-copy law in their doc text.
    assert.match(dts, /render\(w: number, h: number\): Uint8Array/);
    assert.match(dts, /roundTrip\(src: Uint8Array, w: number, h: number\): Uint8Array/);
    assert.match(dts, /filter\(src: Uint8Array, w: number, h: number\): Uint8Array/);
    assert.match(dts, /release\(view: Uint8Array\): void/);
    assert.match(dts, /liveObjects\(\): number/);
    // The reachable externs, spelled the way the import section carries
    // them (a std unit's externs arrive `canvas.`-qualified), with the
    // borrowed-view parameter law on the pixel paths.
    assert.match(dts, /"canvas\.canvasCreateHost"\(width: number, height: number\): number/);
    assert.match(
      dts,
      /"canvas\.canvasPutPixelsHost"\(h: number, pixels: Uint8Array, x: number, y: number, w: number, ht: number\): number/,
    );
    assert.match(
      dts,
      /"canvas\.canvasGetPixelsHost"\(h: number, dst: Uint8Array, x: number, y: number, w: number, ht: number\): number/,
    );
  });

  it("the recording matches the oracles (record.mjs, check mode)", () => {
    const proc = run(process.execPath, [join(demoDir, "record.mjs")]);
    assert.equal(proc.status, 0, `record.mjs check failed:\n${proc.stderr}`);
    assert.match(proc.stdout, /recorded\/scene\.json matches the oracles/);
  });

  it("host.ts pins the recorded laws: every line exact, the exit leak-free", () => {
    const proc = run(process.execPath, [join(demoDir, "host.ts")]);
    assert.equal(proc.status, 0, `host.ts failed:\n${proc.stderr}`);
    assert.deepEqual(proc.stdout.split("\n"), [
      "render: exact",
      "render is a live view: exact",
      "after release, live objects: exact",
      "the unreleased view leaks: exact",
      "released late, live objects: exact",
      "roundtrip: exact",
      "filter output: exact",
      "filter refuses the short source: exact",
      "live objects at exit: 0",
      "exit leak-free: exact",
      "",
    ]);
  });

  it("the declarations type the host, and refuse a mis-typed call", () => {
    const ok = run(TSC, ["-p", demoDir]);
    assert.equal(ok.status, 0, `tsc refused the host:\n${ok.stdout}\n${ok.stderr}`);
    // One mis-typed call against build/app.d.ts: the view-mode result is a
    // Uint8Array view, not a number.
    const bad = join(demoDir, "bad-call.mjs");
    writeFileSync(
      bad,
      [
        "// Generated by tools/canvas-demo.test.mjs: one mis-typed call against build/app.d.ts.",
        'import { loadApp } from "./build/app.js";',
        "const app = await loadApp();",
        "/** @type {number} */",
        "const misTyped = app.render(16, 12);",
        "void misTyped;",
        "",
      ].join("\n"),
    );
    const badTsconfig = join(demoDir, "tsconfig.bad.json");
    writeFileSync(
      badTsconfig,
      JSON.stringify({
        extends: "./tsconfig.json",
        compilerOptions: { allowJs: true, checkJs: true },
        include: ["bad-call.mjs"],
      }),
    );
    try {
      const refused = run(TSC, ["-p", "tsconfig.bad.json"], { cwd: demoDir });
      assert.equal(refused.status, 2, "tsc must refuse the mis-typed call");
      assert.match(
        `${refused.stdout}\n${refused.stderr}`,
        /Uint8Array.*is not assignable to type.*number/,
        "the error names both types",
      );
    } finally {
      rmSync(bad, { force: true });
      rmSync(badTsconfig, { force: true });
    }
  });

  it("rho run on the project prints the same report on the built-in canvas", () => {
    const proc = run(process.execPath, [cliPath, "run", demoDir]);
    assert.equal(proc.status, 0, proc.stderr);
    assert.deepEqual(proc.stdout.split("\n"), [
      "scene bytes: 768",
      "blurred bytes: 768",
      "roundtrip: true",
      "",
    ]);
  });

  it("every .rho source in the demo is formatter-clean", () => {
    for (const name of ["src/main.rho", "src/filter.rho"]) {
      const source = readFileSync(join(demoDir, name), "utf8");
      assert.equal(format(source), source, `${name} is not formatter-clean — run 'rho fmt ${name}'`);
    }
  });
});
