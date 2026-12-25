/**
 * The webgpu fixtures' generator: the committed JSON transcripts under
 * std/tests/fixtures/webgpu, assembled from the recorded sessions this
 * file spells and the bytes web/webgpu's own encoders produce — the
 * discipline the webgl fixtures established. The bytes are never
 * reimplemented in JS: the rho driver beside this file
 * (webgpu-fixture.rho) runs through the real compiler and prints the
 * queue writes' words, the dispatch's recorded squares and the upload's
 * padded rows as hex, and this file lays the sessions' command streams
 * around them, pretty-prints the two transcripts, and answers them only
 * after the compiler's own transcript parser accepts each one — a fixture
 * the parser refuses cannot be generated.
 *
 * Freshness law: the committed fixtures must equal this generator's
 * output byte for byte. tools/std-tests-webgpu.test.mjs re-runs the
 * generator into a scratch directory and holds the committed files to it,
 * so a fixture can never drift from its generator.
 *
 * Usage: node tools/generators/webgpu-fixtures.mjs [<out-dir>]
 * (default: std/tests/fixtures/webgpu).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  parseWebgpuTranscript,
} from "../../packages/compiler/dist/src/index.js";
import { repoDependencyTable } from "../package-catalog.mjs";
import { diskResolver } from "../import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVER = join(HERE, "webgpu-fixture.rho");
const DEFAULT_OUT = join(HERE, "..", "..", "packages", "std", "tests", "fixtures", "webgpu");

/** The usage bits the sessions state, at the spec's own values (the constants web/webgpu spells). */
const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 };

/**
 * The recorded adapter's facts, carried as each session's header — the
 * identity the unit reads back and the law the create and dispatch checks
 * run against. Both sessions replay the same adapter.
 */
const ADAPTER = {
  vendor: "rho-replay",
  architecture: "recorded",
  device: "rho-replay-gpu-1",
  description: "the recorded adapter — no GPU behind it",
  limits: {
    maxBufferSize: 268435456,
    maxStorageBufferBindingSize: 134217728,
    maxComputeWorkgroupsPerDimension: 65535,
  },
  features: ["shader-f16", "timestamp-query"],
};

/**
 * The gauss session's recorded WGSL module: one square per workgroup
 * thread over the input store. One line (the GL sources webgl's fixtures
 * carry), the exact string the unit's fences and the drivers repeat.
 */
const GAUSS_WGSL =
  "@group(0) @binding(0) var<storage, read> input: array<u32>; @group(0) @binding(1) var<storage, read_write> output: array<u32>; @compute @workgroup_size(8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; output[i] = input[i] * input[i]; }";

/**
 * The two recorded sessions, the command streams in strict order. The
 * byte slots come from the driver's run; everything else is spelled here.
 * The encoder command counts (the finish answers, the submit markers
 * carry) follow from the streams themselves: the gauss pass encodes five
 * commands (begin, pipeline, dispatch, end, copy), the copy pass two.
 */
function gaussSession(hex) {
  return {
    name: "webgpu.replay-gauss",
    adapter: ADAPTER,
    commands: [
      { command: "createBuffer", args: [32, USAGE.STORAGE | USAGE.COPY_DST], ret: 1 },
      { command: "queueWriteBuffer", args: [1, 0], data: hex.gaussIn },
      { command: "createShaderModule", src: GAUSS_WGSL, ret: 2 },
      { command: "createComputePipeline", args: [2], ret: 3 },
      { command: "createBuffer", args: [32, USAGE.STORAGE | USAGE.COPY_SRC], ret: 4 },
      { command: "createBuffer", args: [32, USAGE.MAP_READ | USAGE.COPY_DST], ret: 5 },
      { command: "createEncoder", ret: 6 },
      { command: "beginComputePass" },
      { command: "setPipeline", args: [3] },
      { command: "dispatchWorkgroups", args: [1, 1, 1], outputs: { 4: hex.gaussOut } },
      { command: "endComputePass" },
      { command: "copyBufferToBuffer", args: [4, 0, 5, 0, 32] },
      { command: "finish" },
      { command: "submit", args: [5] },
    ],
  };
}

function copySession(hex) {
  return {
    name: "webgpu.replay-copy",
    adapter: ADAPTER,
    commands: [
      { command: "createBuffer", args: [552, USAGE.COPY_SRC | USAGE.COPY_DST], ret: 1 },
      { command: "queueWriteBuffer", args: [1, 0], data: hex.copyUpload },
      { command: "createTexture", args: [10, 3, USAGE.COPY_SRC | USAGE.COPY_DST], ret: 2 },
      { command: "createBuffer", args: [552, USAGE.MAP_READ | USAGE.COPY_DST], ret: 3 },
      { command: "createEncoder", ret: 4 },
      { command: "copyBufferToTexture", args: [1, 0, 256, 3, 2, 10, 3] },
      { command: "copyTextureToBuffer", args: [2, 3, 0, 256, 3, 10, 3] },
      { command: "finish" },
      { command: "submit", args: [2] },
    ],
  };
}

/**
 * Compile the rho driver through the real pipeline, run it in-process,
 * and read its four hex lines. The driver carries no rho_webgpu import
 * (its calls ride the unit's pure-rho encoders), so no group binding is
 * needed and none is offered — a missing import here would mean the dead
 * externs stopped being eliminated, which is its own loud failure.
 */
function runDriver() {
  const source = readDriverSource();
  const project = compileProject(source, {
    path: DRIVER,
    scopes: [{ dir: HERE, dependencies: repoDependencyTable() }],
    // The disk resolver: an entry probe answers the whole directory module,
    // the split std/text included — a bare string read would take
    // `std/text/mod.rho` as the whole module and drop its siblings.
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      "the webgpu fixture driver must compile:\n" +
        project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"),
    );
  }
  const mod = new WebAssembly.Module(project.result.wasm);
  const declared = WebAssembly.Module.imports(mod)
    .filter((imp) => imp.module === "rho_webgpu")
    .map((imp) => `${imp.module}.${imp.name}`);
  if (declared.length > 0) {
    throw new Error(
      "the webgpu fixture driver must carry no rho_webgpu import (dead externs eliminated): got " +
        declared.join(", "),
    );
  }
  let out = "";
  return instantiateRho(project.result.wasm.slice(), (text) => {
    out += text;
  }).then((instance) => {
    instance.exports.main();
    const lines = out.split("\n").filter((line) => line.startsWith("GAUSS-") || line.startsWith("COPY-"));
    const hex = {};
    for (const line of lines) {
      const at = line.indexOf(" ");
      if (at < 0) throw new Error(`the driver's line is not a hex record: ${line}`);
      hex[line.slice(0, at)] = line.slice(at + 1);
    }
    for (const key of ["GAUSS-IN", "GAUSS-OUT", "COPY-TIGHT", "COPY-UPLOAD"]) {
      if (hex[key] === undefined || !/^[0-9a-f]+$/.test(hex[key])) {
        throw new Error(`the driver's ${key} record is missing or not hex`);
      }
    }
    return hex;
  });
}

function readDriverSource() {
  return readFileSync(DRIVER, "utf8");
}

/**
 * Generate the two fixtures into `outDir` (created if missing): the
 * driver's bytes laid into the two sessions, pretty-printed, written, and
 * answered only after the compiler's parser accepts each text. Returns
 * the written paths.
 */
export async function generateFixtures(outDir = DEFAULT_OUT) {
  const hex = await runDriver();
  const sessions = [
    gaussSession({ gaussIn: hex["GAUSS-IN"], gaussOut: hex["GAUSS-OUT"] }),
    copySession({ copyUpload: hex["COPY-UPLOAD"] }),
  ];
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const session of sessions) {
    const text = JSON.stringify(session, null, 2) + "\n";
    const parsed = parseWebgpuTranscript(text);
    if (!parsed.ok) {
      throw new Error(`the generated ${session.name} fixture must parse: ${parsed.error}`);
    }
    const path = join(outDir, `${session.name.replace("webgpu.", "")}.json`);
    writeFileSync(path, text, "utf8");
    written.push(path);
  }
  return written;
}

/** The CLI entry: generate into the named directory (default the committed fixtures'). */
if (process.argv[1] && process.argv[1].endsWith("webgpu-fixtures.mjs")) {
  const outDir = process.argv[2] ?? DEFAULT_OUT;
  generateFixtures(outDir).then((written) => {
    for (const path of written) console.log(path);
  });
}
