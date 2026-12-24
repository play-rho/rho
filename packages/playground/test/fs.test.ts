import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as api from "@play-rho/compiler";
import { compileProjectProgram } from "../src/project.js";
import { executeProgram, type FsSeedFiles } from "../src/core.js";

/**
 * The in-memory preview1 file root (fs.ts, `executeProgram`'s `fsFiles`):
 * a file-reading program runs in the page's host exactly as it runs under
 * `rho run` over the same bytes. The harness compiles the real std units
 * off the workspace (fs/stream/io — the file seam's own composition) and
 * drives the seeded root through `fs`'s public surface, so the shim's
 * prestat dance, `path_open`, the file reads and writes and the closes are
 * the ones the units' raw wrappers spell — never a test private.
 */

// The canonical std package tree (its src/ source root — the layout the
// relocation gave @play-rho/std).
const STD_DIR = fileURLToPath(new URL("../../../../packages/std/src", import.meta.url));

function stdLayer(units: string[]): Record<string, string> {
  const layer: Record<string, string> = {};
  for (const unit of units) {
    layer[unit] = readFileSync(join(STD_DIR, `${unit}.rho`), "utf8");
  }
  return layer;
}

async function runWithStd(
  main: string,
  units: string[],
  fsFiles: FsSeedFiles | undefined,
): Promise<import("../src/core.js").ExecutionResult> {
  const files = new Map<string, string>([["main.rho", main]]);
  const std = new Map<string, string>(Object.entries(stdLayer(units)).map(([k, v]) => [`std/${k}.rho`, v]));
  const compiled = compileProjectProgram(api, { files, main: "main.rho", std });
  if (!compiled.outcome.ok || compiled.outcome.wasm === undefined) {
    throw new Error(`compile failed: ${JSON.stringify(compiled.outcome.diagnostics ?? compiled.outcome)}`);
  }
  return executeProgram(compiled.outcome.wasm, undefined, undefined, fsFiles);
}

// The units' import closure: fs pulls io and stream, io pulls bytesio, and
// the bare sibling spellings resolve against the layer's canonical keys.
const FS_LAYER_UNITS = ["fs", "io", "stream", "bytesio"];

const READ_MAIN = `import "std/fs";
import "std/io";
import "std/stream";

fn main() -> i32 {
  let mut f = match fs.openRead("input.txt") {
    Result.Ok(f) => f,
    Result.Err(e) => {
      eprintln("cat: \${io.errMsg(e)}");
      return 1;
    },
  };
  let n = match io.copy(stream.stdout(), f, -1) {
    Result.Ok(n) => n,
    Result.Err(_) => {
      f.close();
      return 1;
    },
  };
  f.close();
  if n > 0 { 0 } else { 0 }
}
`;

const WRITE_MAIN = `import "std/fs";
import "std/io";

fn main() -> i32 {
  match fs.writeFile("out.txt", "written in memory\\n".intoBytes()) {
    Result.Err(_) => return 1,
    Result.Ok(_) => {},
  }
  match fs.readText("out.txt") {
    Result.Ok(t) => print(t),
    Result.Err(_) => return 2,
  }
  0
}
`;

describe("the in-memory preview1 file root", () => {
  it("serves a seeded file to a file-reading program, byte for byte", async () => {
    const result = await runWithStd(READ_MAIN, FS_LAYER_UNITS, {
      "input.txt": "rho is a WebAssembly-first programming language.\nplain text below.\n",
    });
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(
      result.printed,
      "rho is a WebAssembly-first programming language.\nplain text below.\n",
    );
    assert.equal(result.value, "0");
  });

  it("answers the named fs refusal when the run seeds no root", async () => {
    const result = await runWithStd(READ_MAIN, FS_LAYER_UNITS, undefined);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /file system/);
    assert.match(result.runtimeError ?? "", /fs shim/);
  });

  it("writes a created file through the root and reads the same bytes back", async () => {
    const result = await runWithStd(WRITE_MAIN, FS_LAYER_UNITS, {});
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.printed, "written in memory\n");
    assert.equal(result.value, "0");
  });

  it("refuses a path the root does not carry with the unit's own error", async () => {
    const result = await runWithStd(READ_MAIN, FS_LAYER_UNITS, { "other.txt": "x" });
    assert.equal(result.ok, true, result.runtimeError);
    assert.match(result.printed ?? "", /cat: /);
    assert.equal(result.value, "1");
  });
});
