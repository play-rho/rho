import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readRhoAbi } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";


const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from a working directory (project mode finds rho.toml there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-feat-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A SIMD-surface program (the builtins need no import) and its scalar twin. */
const SIMD_PROGRAM = `pub fn lane() -> i32 {
  let v = 2i32.i32x4Splat();
  let w = v.i32x4Add(v);
  return w.i32x4ExtractLane(0) + w.i32x4ExtractLane(1);
}
fn main() -> i32 { 0 }
`;
const SCALAR_PROGRAM = `pub fn answer() -> i32 { 2 * 2 + 2 * 2 }\nfn main() -> i32 { 0 }\n`;

/** Build `source` with --web into `dir`; returns the wasm bytes and glue text. */
function buildWeb(dir, source, name = "mod", extraArgs = []) {
  const rhoFile = join(dir, `${name}.rho`);
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, `${name}.wasm`), "--web", ...extraArgs);
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return {
    wasm: readFileSync(join(dir, `${name}.wasm`)),
    glue: readFileSync(join(dir, `${name}.js`), "utf8"),
  };
}

/** Build a manifest project with --web; returns the build result and artifacts. */
function buildWebProject(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  return {
    status: build.status,
    stderr: build.stderr,
    wasm: build.status === 0 ? readFileSync(join(dir, "out.wasm")) : undefined,
    glue: build.status === 0 ? readFileSync(join(dir, "out.js"), "utf8") : undefined,
  };
}

describe("web glue: the feature probes", () => {
  it("a SIMD module's glue probes simd before instantiating", async () => {
    await inScratch(async (dir) => {
      const { wasm, glue } = buildWeb(dir, SIMD_PROGRAM);
      const abi = readRhoAbi(wasm);
      assert.deepEqual(abi.features, ["simd"], "the section records the v128 need");
      assert.ok(glue.includes("RhoFeatureUnsupported"), "the refusal error class is emitted");
      assert.ok(glue.includes('__rhoMissingFeatures.push("simd")'), "the simd probe line is emitted");
      assert.ok(glue.includes("WebAssembly.validate(new Uint8Array(["), "the probe bytes ride the glue");
    });
  });

  it("a baseline module's glue carries no probe block at all", async () => {
    await inScratch(async (dir) => {
      const { wasm, glue } = buildWeb(dir, SCALAR_PROGRAM);
      const abi = readRhoAbi(wasm);
      assert.deepEqual(abi.features, [], "the baseline records nothing");
      assert.equal(glue.includes("RhoFeatureUnsupported"), false, "no probe machinery in the glue");
    });
  });

  it("a declared reserved tier rides the section and the glue's probes", async () => {
    await inScratch(async (dir) => {
      const result = buildWebProject(dir, '[package]\nname = "feat"\n[build]\nfeatures = ["threads"]\n', SCALAR_PROGRAM);
      assert.equal(result.status, 0, `project build failed: ${result.stderr}`);
      const abi = readRhoAbi(result.wasm);
      assert.deepEqual(abi.features, ["threads"], "the declared run target is recorded");
      assert.ok(result.glue.includes('__rhoMissingFeatures.push("threads")'), "the glue probes threads");
    });
  });

  it("a probe-less reserved tier is recorded, never probed (the engine answers at instantiate)", async () => {
    await inScratch(async (dir) => {
      const result = buildWebProject(dir, '[package]\nname = "feat"\n[build]\nfeatures = ["js-promise-integration"]\n', SCALAR_PROGRAM);
      assert.equal(result.status, 0, `project build failed: ${result.stderr}`);
      const abi = readRhoAbi(result.wasm);
      assert.deepEqual(abi.features, ["js-promise-integration"]);
      assert.ok(
        result.glue.includes("no validate probe exists for it yet"),
        "the glue documents the pass-through",
      );
      assert.equal(
        result.glue.includes("__rhoMissingFeatures.push"),
        false,
        "no probe line for the import-shaped tier",
      );
      // The module still loads: the pass-through is not a refusal. (The
      // CLI glue keeps `main` off the surface — a pub fn is the callable.)
      const glueModule = await import(pathToFileURL(join(dir, "out.js")));
      const loaded = await glueModule.loadOut(result.wasm, {});
      assert.equal(typeof loaded.answer, "function");
      assert.equal(loaded.answer(), 8);
    });
  });

  it("the refusal names the missing feature: a validating-without-SIMD stub engine", async () => {
    await inScratch(async (dir) => {
      const { wasm } = buildWeb(dir, SIMD_PROGRAM);
      // The stub: an engine that validates every TINY module as false —
      // the probes are 37..44 bytes, the real module kilobytes — which is
      // exactly "this engine lacks the feature the probe carries". No real
      // SIMD-less engine is needed to run the generated refusal path.
      const realValidate = WebAssembly.validate.bind(WebAssembly);
      WebAssembly.validate = (bytes) => (bytes.length < 100 ? false : realValidate(bytes));
      try {
        const glueModule = await import(pathToFileURL(join(dir, "mod.js")));
        await assert.rejects(
          () => glueModule.loadMod(wasm, {}),
          (err) => {
            assert.equal(err.name, "RhoFeatureUnsupported");
            assert.match(err.message, /'simd'/, "the refusal names the missing tier");
            assert.match(err.message, /this WebAssembly engine cannot run the compiled module/);
            return true;
          },
        );
      } finally {
        WebAssembly.validate = realValidate;
      }
    });
  });

  it("with the real engine behind validate, the same glue loads and runs", async () => {
    await inScratch(async (dir) => {
      const { wasm } = buildWeb(dir, SIMD_PROGRAM);
      const glueModule = await import(pathToFileURL(join(dir, "mod.js")));
      const loaded = await glueModule.loadMod(wasm, {});
      assert.equal(loaded.lane(), 8, "2x4 in two read lanes: the SIMD program's answer");
      assert.equal(loaded.liveObjects(), 0);
    });
  });
});
