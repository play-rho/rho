/**
 * The real-hardware legs: the host replay groups' recorded-replay contract
 * run against REAL platform backends in headless Chrome, through the same
 * embedders an app would bind. One driver per contract, driven twice — the
 * Node oracle (the replay engine over the recorded fixtures) and the page
 * (the embedder over the platform's hardware) — so the byte contract is
 * one program answered twice:
 *
 * - webgl laws: `rho_webgl` over `realWebglContextMaker` (a real
 *   WebGLRenderingContext on an OffscreenCanvas). The structural answers —
 *   every byte count, status, state read, refusal condition and error
 *   position — must equal the replay engine's byte for byte; the frame's
 *   pixels are the real leg's own (the pixels law below).
 * - webgl pixels: the real frames held to the GL raster law — the exact
 *   fragment and clear colors, the pixel set the center-sample fill of the
 *   drawn geometry carries, and two fresh contexts byte-identical.
 * - webcodecs real transcript: the REAL `VideoEncoder` records the session
 *   (`recordRealEncoderSession`), the group replays it behind the same
 *   `rho_webcodecs` group, the encoder laws hold at the cursor, and the
 *   REAL `VideoDecoder` decodes the flushed chunks back (the chunks are
 *   real codec output, dimensions pinned).
 * - webcodecs real frames: the decoder's planes cross the exported
 *   boundary (`frameLaws`) — the stated-layout construction, the copyTo
 *   plane law and the pool's strict ownership run over the real bytes; the
 *   pool answers must equal the Node oracle's byte for byte, the plane
 *   digests must equal the JS digest twin of what the decoder answered.
 * - serial recorded contract: web/serial's own round-trip and lifetime-law
 *   driver (std/tests/serial_api.rho, unchanged) riding the browser engine
 *   over the recorded fixtures — byte for byte the Node pins.
 * - serial USB guard: the real `navigator.serial` enumeration behind
 *   `webSerialDeviceMaker` — with no granted port (this machine's honest
 *   state) every open refuses no-such-device at position 0, byte for byte
 *   the empty-farm law, leak-free. The device leg runs the real transport
 *   only where a port is granted, and says so when one is not.
 * - webgpu laws: `rho_webgpu` over the real `GPUAdapter`/`GPUDevice`. The
 *   binding's device methods are synchronous and the platform executes
 *   asynchronously, so the real leg's shape is the two-thread bridge every
 *   host of this kind runs: the wasm lives on a worker (its thread may
 *   block on the bridge's wait), the page owns the platform device and
 *   serves every call with its loop free, and the submit op answers only
 *   after the queue's submitted work has landed and every map-read
 *   buffer's bytes have been re-read through a real `mapAsync` (the
 *   settle law). One compiled driver runs twice — the Node replay oracle
 *   over the recorded fixtures, the real adapter in the worker — and the
 *   structural answers meet byte for byte: every refusal at its position,
 *   the compute dispatch's squares, the copy round trip's texels. The
 *   adapter's identity and feature reads are the platform's own answers
 *   (per-engine pins); the limits answer the spec's defaults on every
 *   conformant adapter — the recorded values — byte for byte.
 * - webgpu write-mapped: the mapping half the binding leaves to the real
 *   embedder. The bytes committed through a real `mapAsync(WRITE)` read
 *   back through the binding's own copy-and-map law, byte for byte; the
 *   real spec's map-combination law (a buffer whose usage carries
 *   MAP_READ carries nothing else but COPY_DST; MAP_WRITE never with
 *   MAP_READ) refuses invalid-argument by name before any platform call.
 *
 * Without a Chrome or Chromium on the machine (RHO_BROWSER selects one)
 * every leg skips, visibly in the summary. The WebGPU legs answer a skip
 * of their own when the platform offers no adapter at all.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  parseSerialTranscript,
  parseWebglTranscript,
  parseWebgpuTranscript,
  rhoSerialGroupFor,
  rhoWebcodecsGroupFor,
  rhoWebglGroupFor,
  rhoWebgpuGroupFor,
  replayContextMaker,
  replayDeviceMaker,
  replayDeviceMakerForWebgpu,
} from "../../compiler/dist/src/index.js";
import { repoDependencyTable } from "../../../tools/package-catalog.mjs";
import { resolverTarget } from "../../../tools/import-resolver.mjs";
import { findBrowser, launchBrowser } from "./browser.mjs";
import {
  SERIAL_GUARD,
  WEBCODECS_ENCODER,
  WEBCODECS_FRAMES,
  WEBGL_LAWS,
  WEBGL_PIXELS,
} from "./drivers.mjs";
import { WEBGPU_DRIVER } from "./webgpu-driver.mjs";

const HERE = dirname(fileURLToPath(new URL(import.meta.url)));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES = join(REPO, "packages", "std", "tests", "fixtures");
const PAGE_JS = join(HERE, "..", "dist", "page.js");
const WORKER_JS = join(HERE, "..", "dist", "webgpu-worker.js");

/** Compile a rho source through the real pipeline (the repo's packages as its dependencies). */
function compileOk(source, path) {
  const project = compileProject(source, {
    path,
    scopes: [{ dir: dirname(path), dependencies: repoDependencyTable() }],
    resolve: (candidate, importingFile) => {
      try {
        return readFileSync(resolverTarget(candidate, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return project.result.wasm;
}

/** The display path a driver compiled from this suite carries. */
const driverPath = (name) => join(HERE, `${name}.rho`);

/** The recorded webgl farm, parsed (the Node oracle's transcripts). */
function loadWebglTranscripts() {
  return readdirSync(join(FIXTURES, "webgl"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebglTranscript(readFileSync(join(FIXTURES, "webgl", name), "utf8"));
      assert.equal(parsed.ok, true, `fixture ${name} must parse`);
      return parsed.transcript;
    });
}

/** The recorded serial farm, parsed (the Node oracle's transcripts). */
function loadSerialTranscripts() {
  return readdirSync(join(FIXTURES, "serial"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseSerialTranscript(readFileSync(join(FIXTURES, "serial", name), "utf8"));
      assert.equal(parsed.ok, true, `fixture ${name} must parse`);
      return parsed.transcript;
    });
}

/** The recorded webgpu farm, parsed (the Node oracle's transcripts). */
function loadWebgpuTranscripts() {
  return readdirSync(join(FIXTURES, "webgpu"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebgpuTranscript(readFileSync(join(FIXTURES, "webgpu", name), "utf8"));
      assert.equal(parsed.ok, true, `fixture ${name} must parse`);
      return parsed.transcript;
    });
}

/** Run a compiled driver in Node over a bound group; answer its stdout and leak count. */
async function runInNode(wasm, binding) {
  const stdout = { text: "" };
  const instance = await instantiateRho(
    wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    { imports: binding.imports },
  );
  binding.attach(instance);
  instance.exports.main();
  return { stdout: stdout.text, live: instance.exports.__rho_live_objects() };
}

/** The b64 a wasm module rides into the page with. */
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/**
 * The page-side driver runner: decode the wasm, build the group over the
 * named backend, instantiate/attach/main, and answer stdout, leaks and the
 * backend facts. One function per shape, spelled here so the page holds no
 * hidden logic.
 */
const RUN_DRIVER = `(async (b64text, kind, payload) => {
  const rho = window.rhoReal;
  const bin = atob(b64text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  let binding;
  if (kind === "webgl") {
    binding = rho.rhoWebglGroupFor(bytes, rho.realWebglContextMaker(payload.shapes));
  } else if (kind === "serial-replay") {
    const transcripts = payload.texts.map((text) => {
      const parsed = rho.parseSerialTranscript(text);
      if (parsed.ok !== true) throw new Error("fixture must parse: " + parsed.error);
      return parsed.transcript;
    });
    binding = rho.rhoSerialGroupFor(bytes, rho.replayDeviceMaker(transcripts));
  } else if (kind === "serial-usb") {
    binding = rho.rhoSerialGroupFor(bytes, rho.webSerialDeviceMaker(payload.devices ?? []));
  } else {
    throw new Error("unknown backend kind " + kind);
  }
  if (binding === undefined) return { error: "the module declares no group import" };
  const stdout = { text: "" };
  const instance = await rho.instantiateRho(
    bytes,
    (chunk, fd) => { if (fd === 1) stdout.text += chunk; },
    undefined,
    { imports: binding.imports },
  );
  binding.attach(instance);
  instance.exports.main();
  return { stdout: stdout.text, live: instance.exports.__rho_live_objects() };
})`;

/**
 * The webgpu laws leg's page-side runner: the platform device lives here
 * (the page's loop stays free), the wasm lives on a module worker whose
 * thread may block on the bridge's wait. Every device call crosses the
 * shared buffer; the submit op's serve awaits the settle pump before it
 * answers, so the mapped reads meet the real execution's bytes. One
 * continuous `main()` — the same compiled driver the Node oracle runs.
 */
const RUN_WEBGPU_MAIN = `(async (b64text, names) => {
  const rho = window.rhoReal;
  const host = new rho.RealGpuHost(names);
  if (!(await host.init())) return { skipped: "the platform answered no WebGPU adapter" };
  await host.ensureSessions(names);
  const bridge = new rho.WebgpuBridge();
  const worker = new Worker("/webgpu-worker.js", { type: "module" });
  const waiting = [];
  worker.onmessage = (event) => {
    const m = event.data;
    if (m.type === "op") {
      const call = bridge.readCall();
      rho.serveWebgpuOp(host, call.op, call.dev, call.ints, call.payload).then((answer) => {
        bridge.writeResult(answer.value, answer.bytes);
      });
      return;
    }
    const wake = waiting.shift();
    if (wake) wake(m);
  };
  const nextMessage = () => new Promise((resolve) => waiting.push(resolve));
  worker.postMessage({
    type: "bootstrap",
    wasmB64: b64text,
    sab: bridge.sab,
    sessions: names.map((name) => rho.proxyDeviceFacts(host.sessionFor(name))),
  });
  const ready = await nextMessage();
  if (ready.error !== undefined) {
    worker.terminate();
    throw new Error(ready.error);
  }
  worker.postMessage({ type: "main" });
  const answer = await nextMessage();
  worker.terminate();
  if (!answer.ok) throw new Error(answer.error);
  return { stdout: answer.stdout, live: answer.live };
})`;

/** The FNV-1a 64 twin (std/hash's byte digest) for the Node-side checks. */
function fnv1a64(bytes) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** The pixels a conformant GL raster fills for one triangle: the pixel centers strictly inside. */
function centerSampleTriangle(width, height, verts) {
  const [ax, ay, bx, by, cx, cy] = verts;
  const filled = [];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const px = (2 * (column + 0.5)) / width - 1;
      const py = (2 * (row + 0.5)) / height - 1;
      // readPixels answers rows bottom-up; the clip y grows upward.
      const edge = (x0, y0, x1, y1) => (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
      const e0 = edge(ax, ay, bx, by);
      const e1 = edge(bx, by, cx, cy);
      const e2 = edge(cx, cy, ax, ay);
      if (e0 > 0 && e1 > 0 && e2 > 0) filled.push(row * width + column);
    }
  }
  return filled.sort((a, b) => a - b);
}

/** The pixel centers strictly inside the quad [xmin,xmax]x[ymin,ymax] in clip space. */
function centerSampleQuad(width, height, xmin, ymin, xmax, ymax) {
  const filled = [];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const px = (2 * (column + 0.5)) / width - 1;
      const py = (2 * (row + 0.5)) / height - 1;
      if (px > xmin && px < xmax && py > ymin && py < ymax) filled.push(row * width + column);
    }
  }
  return filled.sort((a, b) => a - b);
}

describe("real hardware behind the host replay groups (headless Chrome)", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;

  let browser;
  let page;
  let server;

  before(async function () {
    if (skip !== false) return;
    const pageJs = readFileSync(PAGE_JS, "utf8");
    const workerJs = readFileSync(WORKER_JS, "utf8");
    server = createServer((request, response) => {
      // The bridge's SharedArrayBuffer needs a cross-origin isolated
      // page: the COOP/COEP pair turns the origin into one, and every
      // resource is same-origin so require-corp costs nothing.
      response.setHeader("cross-origin-opener-policy", "same-origin");
      response.setHeader("cross-origin-embedder-policy", "require-corp");
      if (request.url === "/page.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(pageJs);
        return;
      }
      // The webgpu legs' runner: a module worker (the wasm's blocking
      // side of the bridge), served with a JavaScript MIME type as the
      // module-worker loader requires.
      if (request.url === "/webgpu-worker.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(workerJs);
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>rho real hardware</title></head><body><script src="/page.js"></script></body></html>',
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    browser = await launchBrowser(executable);
    page = await browser.open({ url });
    // The bundle parks itself on load; a failure here is the build's, not a leg's.
    await page.waitFor("window.rhoReal !== undefined");
  });

  after(async () => {
    await page?.close();
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  it("webgl laws: the replay contract's structural answers meet the real GL byte for byte", { skip }, async () => {
    const wasm = compileOk(WEBGL_LAWS, driverPath("webgl-laws"));
    // The Node oracle: the replay engine over the recorded fixtures.
    const oracle = await runInNode(wasm, rhoWebglGroupFor(wasm, replayContextMaker(loadWebglTranscripts())));
    assert.equal(oracle.live, 0, "the Node oracle run must end leak-free");
    assert.deepEqual(oracle.stdout.split("\n"), [
      "badsize invalid argument at 0",
      "absent no such context at 0",
      "sizemismatch invalid argument at 0",
      "busy context exists already at 0",
      "read 256",
      "clip invalid argument at 27",
      "clear-a 1.0 vp-w 8",
      "deleted",
      "use-after-delete handle not live at 29",
      "re-delete handle not live at 29",
      "closed",
      "isLive false",
      "re-close handle not live at 29",
      "after-close handle not live at 29",
      "reopen read 256",
      "quad up 32 iup 12 tup 16 read 64",
      "i32b=00000000ffffffffffffff7f00000080",
      "px b=30,70 a=40,80 past=0,0 neg=0,0",
      "",
    ]);
    // The real leg: the same compiled bytes, the platform's GL behind the
    // same group. Every structural answer above must hold unchanged.
    const real = await page.evaluate(
      `${RUN_DRIVER}(${JSON.stringify(b64(wasm))}, "webgl", ${JSON.stringify({
        shapes: [
          { name: "webgl.replay-tri", width: 8, height: 8 },
          { name: "webgl.replay-quad", width: 4, height: 4 },
        ],
      })})`);
    assert.equal(real.error, undefined, real?.error);
    assert.equal(real.live, 0, "the real-GL run must end leak-free");
    assert.equal(
      real.stdout,
      oracle.stdout,
      "the real context's structural answers must meet the replay engine's byte for byte",
    );
    assert.deepEqual(page.problems, []);
  });

  it("webgl pixels: the real frames carry the exact fragment and clear colors and the center-sample fill", { skip }, async () => {
    const wasm = compileOk(WEBGL_PIXELS, driverPath("webgl-pixels"));
    const report = await page.evaluate(
      `${RUN_DRIVER}(${JSON.stringify(b64(wasm))}, "webgl", ${JSON.stringify({
        shapes: [
          { name: "webgl.replay-tri", width: 8, height: 8 },
          { name: "webgl.replay-quad", width: 4, height: 4 },
        ],
      })})`);
    assert.equal(report.error, undefined, report?.error);
    assert.equal(report.live, 0, "the pixels run must end leak-free");
    const lines = report.stdout.trimEnd().split("\n");
    assert.equal(lines.length, 3, `want three frame lines, got: ${report.stdout}`);
    const [tri0, tri1, quad] = lines.map((line) => {
      const match = /^(tri0|tri1|quad) ([0-9a-f]+) (red|green) (\d+)$/.exec(line);
      assert.ok(match !== null, `a frame line must spell tag, hex, count: ${line}`);
      return { tag: match[1], bytes: Buffer.from(match[2], "hex"), countField: Number(match[4]) };
    });
    // The engine's own determinism: two fresh contexts, byte-identical frames.
    assert.deepEqual(tri0.bytes, tri1.bytes, "two fresh contexts must render the tri byte-identically");
    // The triangle: every pixel is the exact fragment color or the exact clear color —
    // never a blend (no antialiasing, single sample), and the filled set is the
    // center-sample fill of the drawn geometry.
    const redSet = centerSampleTriangle(8, 8, [0, 1, -1, -1, 1, -1]);
    const observedRed = [];
    for (let i = 0; i < 64; i++) {
      const pixel = tri0.bytes.subarray(i * 4, i * 4 + 4);
      if (pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 0 && pixel[3] === 255) {
        observedRed.push(i);
      } else {
        assert.deepEqual(
          [...pixel],
          [0, 0, 0, 255],
          `pixel ${i} must be the exact fragment color or the exact clear color, got ${[...pixel]}`,
        );
      }
    }
    assert.deepEqual(observedRed, redSet, "the red set must be the center-sample fill of the triangle");
    assert.equal(tri0.countField, redSet.length, "the driver's own red count must agree");
    // The quad: the green pixels are the center-sample fill of the scaled
    // quad. The fragment writes (0, 1, 0, 0.25); the drawing buffer carries
    // no alpha channel (the embedder's opaque-frame law, the recorded
    // pins' own convention), so every read answers alpha 255.
    const greenSet = centerSampleQuad(4, 4, -0.5, -0.5, 0.5, 0.5);
    const observedGreen = [];
    for (let i = 0; i < 16; i++) {
      const pixel = quad.bytes.subarray(i * 4, i * 4 + 4);
      if (pixel[0] === 0 && pixel[1] === 255 && pixel[2] === 0) {
        observedGreen.push(i);
      } else {
        assert.deepEqual(
          [...pixel],
          [0, 0, 0, 255],
          `pixel ${i} must be the exact fragment color or the exact clear color, got ${[...pixel]}`,
        );
      }
      assert.equal(pixel[3], 255, `every read pixel answers opaque alpha, got ${pixel[3]} at ${i}`);
    }
    assert.deepEqual(observedGreen, greenSet, "the green set must be the center-sample fill of the quad");
    assert.equal(quad.countField, greenSet.length, "the driver's own green count must agree");
    assert.deepEqual(page.problems, []);
  });

  it("webcodecs real transcript: the live encoder records the session and the encoder laws hold over it", { skip }, async () => {
    const wasm = compileOk(WEBCODECS_ENCODER, driverPath("webcodecs-encoder"));
    const report = await page.evaluate(`(async () => {
      const rho = window.rhoReal;
      const session = await rho.recordRealEncoderSession({ name: "/real/avc", codec: "avc1.42001e", width: 64, height: 48 });
      const bin = atob(${JSON.stringify(b64(wasm))});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const binding = rho.rhoWebcodecsGroupFor(bytes, rho.replayEncoderMaker([session.transcript]));
      if (binding === undefined) throw new Error("the encoder driver declares no rho_webcodecs import");
      const stdout = { text: "" };
      const instance = await rho.instantiateRho(
        bytes,
        (chunk, fd) => { if (fd === 1) stdout.text += chunk; },
        undefined,
        { imports: binding.imports },
      );
      binding.attach(instance);
      instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      // The flushed chunks decode back through the real decoder: dimensions pinned.
      const decoded = await rho.decodeRealChunks(session.transcript.chunks, session.decoderConfig);
      return {
        stdout: stdout.text,
        live,
        transcript: {
          codec: session.transcript.codec,
          width: session.transcript.width,
          height: session.transcript.height,
          chunks: session.transcript.chunks.map((c) => ({ len: c.bytes.length, key: c.key })),
        },
        decoded: decoded.map((f) => ({
          width: f.width,
          height: f.height,
          format: f.format,
          planeLens: f.planes.map((p) => p.length),
        })),
      };
    })()`);
    assert.equal(report.live, 0, "the encoder leg must end leak-free");
    // The laws' fixed answers: the same group code any host carries.
    const fixed = report.stdout.trimEnd().split("\n");
    assert.equal(fixed.length, 14, `the encoder driver answers 14 lines: ${report.stdout}`);
    assert.deepEqual(fixed.slice(0, 6), [
      "absent no such encoder",
      "canvas 32x24",
      "baddims invalid request",
      "encode0 idx 0",
      "framecanvas 32x24",
      "keyflip at 1",
    ]);
    assert.equal(fixed[6], "encode1 idx 1");
    assert.equal(fixed[7], "end at 2");
    assert.equal(fixed[8], "flush 2");
    // The recording's own facts: two chunks (key, then delta), the lengths
    // the driver printed are the live encoder's own.
    assert.equal(report.transcript.chunks.length, 2);
    assert.equal(report.transcript.chunks[0].key, true);
    assert.equal(report.transcript.chunks[1].key, false);
    assert.equal(fixed[9], `chunk 0 len ${report.transcript.chunks[0].len} key true`);
    assert.equal(fixed[10], `chunk 1 len ${report.transcript.chunks[1].len} key false`);
    assert.equal(fixed[11], "flush2 0");
    assert.equal(fixed[12], "after-close dead handle");
    assert.equal(fixed[13], "re-close-enc dead handle");
    // The chunks are real codec output: the real decoder answers frames of
    // the recorded canvas in the recorded order.
    assert.equal(report.decoded.length, 2);
    for (const frame of report.decoded) {
      assert.equal(frame.width, 64);
      assert.equal(frame.height, 48);
      assert.equal(frame.format, "I420");
      assert.deepEqual(frame.planeLens, [64 * 48, 32 * 24, 32 * 24]);
    }
    assert.deepEqual(page.problems, []);
  });

  it("webcodecs real frames: the decoder's planes cross the exported boundary and the frame and pool laws hold", { skip }, async () => {
    const wasm = compileOk(WEBCODECS_FRAMES, driverPath("webcodecs-frames"));
    // The Node oracle: the same exports over synthetic bytes (the pool laws
    // are engine-independent host state; the frame law answers' structure
    // is the contract, the digests are the bytes' own).
    const oracle = await (async () => {
      const binding = rhoWebcodecsGroupFor(wasm);
      assert.ok(binding !== undefined, "the frames driver declares the rho_webcodecs imports");
      const instance = await instantiateRho(wasm.slice(), () => {}, undefined, { imports: binding.imports });
      binding.attach(instance);
      const M = instance.exports;
      const packed = new Uint8Array(64 * 48 + 2 * (32 * 24));
      for (let k = 0; k < packed.length; k++) packed[k] = (k * 7 + 3) & 255;
      const obj = M.rho_abi_alloc(packed.length, 2);
      const view = new DataView(instance.exports.memory.buffer);
      const dataPtr = view.getUint32(obj + 20, true);
      new Uint8Array(instance.exports.memory.buffer, dataPtr, packed.length).set(packed);
      // An exported string result crosses as the heap object's pointer,
      // the length in the header at +12, the side-index slot at +20 and
      // the UTF-8 payload inline at +24 (the raw boundary's string law).
      const readString = (ptr) => {
        const len = view.getUint32(ptr + 12, true);
        return new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, ptr + 24, len));
      };
      const frameAnswer = readString(M.frameLaws(obj, 64, 48));
      const poolAnswer = readString(M.poolLaws());
      return { frameAnswer, poolAnswer, packed };
    })();
    // The page leg: the real decoder's planes into the same exports.
    const real = await page.evaluate(`(async () => {
      const rho = window.rhoReal;
      const session = await rho.recordRealEncoderSession({ name: "/real/frames", codec: "avc1.42001e", width: 64, height: 48 });
      const decoded = (await rho.decodeRealChunks(session.transcript.chunks, session.decoderConfig))[0];
      const bin = atob(${JSON.stringify(b64(wasm))});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const binding = rho.rhoWebcodecsGroupFor(bytes);
      if (binding === undefined) throw new Error("the frames driver declares no rho_webcodecs import");
      const instance = await rho.instantiateRho(bytes, () => {}, undefined, { imports: binding.imports });
      binding.attach(instance);
      const M = instance.exports;
      const [y, u, v] = decoded.planes;
      const packed = new Uint8Array(y.length + u.length + v.length);
      packed.set(y, 0);
      packed.set(u, y.length);
      packed.set(v, y.length + u.length);
      // The raw boundary's host-side allocation: a Bytes object (kind 2)
      // whose data pointer sits at +20 behind the 24-byte header.
      const obj = M.rho_abi_alloc(packed.length, 2);
      const view = new DataView(M.memory.buffer);
      const dataPtr = view.getUint32(obj + 20, true);
      new Uint8Array(M.memory.buffer, dataPtr, packed.length).set(packed);
      // An exported string result crosses as the heap object's pointer,
      // the length in the header at +12, the side-index slot at +20 and
      // the UTF-8 payload inline at +24 (the raw boundary's string law).
      const readString = (ptr) => {
        const len = view.getUint32(ptr + 12, true);
        return new TextDecoder().decode(new Uint8Array(M.memory.buffer, ptr + 24, len));
      };
      const frameAnswer = readString(M.frameLaws(obj, decoded.width, decoded.height));
      const poolAnswer = readString(M.poolLaws());
      // The JS digest twin (std/hash's FNV-1a 64) over each plane exactly
      // as the decoder answered it — the oracle the rho copies must meet.
      const jsFNV = (bytes) => {
        let hash = 0xcbf29ce484222325n;
        for (const byte of bytes) {
          hash ^= BigInt(byte);
          hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
        }
        return hash.toString(16).padStart(16, "0");
      };
      return {
        frameAnswer,
        poolAnswer,
        fnv: [jsFNV(y), jsFNV(u), jsFNV(v)],
        dims: { width: decoded.width, height: decoded.height, format: decoded.format },
        live: M.__rho_live_objects(),
      };
    })()`);
    // The pool laws: engine-independent host state — byte for byte.
    assert.equal(real.poolAnswer, oracle.poolAnswer);
    // The frame laws' structure: the same counts and refusals; the digests
    // are the real bytes' own, equal to the JS twin of what the decoder
    // answered (the binding copied the real bytes out and back).
    const parse = (line) => {
      const match =
        /^y (\d+)\/(\d+) fnv ([0-9a-f]+) u (\d+) ([0-9a-f]+) v (\d+) ([0-9a-f]+) p3 (.+) short need (\d+) given (\d+)$/.exec(line);
      assert.ok(match !== null, `frame law line must parse: ${line}`);
      return {
        yn: Number(match[1]),
        y2: Number(match[2]),
        fnvY: match[3],
        un: Number(match[4]),
        fnvU: match[5],
        vn: Number(match[6]),
        fnvV: match[7],
        p3: match[8],
        need: Number(match[9]),
        given: Number(match[10]),
      };
    };
    const oracleFrame = parse(oracle.frameAnswer);
    const realFrame = parse(real.frameAnswer);
    assert.equal(realFrame.yn, 64 * 48, "the luma plane's copy must answer its whole length");
    assert.equal(realFrame.y2, realFrame.yn, "a second frame over the same bytes must copy the same");
    assert.equal(realFrame.un, 32 * 24, "the chroma plane's copy must answer its whole length");
    assert.equal(realFrame.vn, 32 * 24);
    assert.equal(realFrame.p3, "invalid request", "a plane the format does not carry refuses");
    assert.equal(realFrame.need, 64 * 48, "the short view's needed number is the plane's logical bytes");
    assert.equal(realFrame.given, 64 * 48 - 1, "the short view's given number is the view's length");
    for (const field of ["yn", "y2", "un", "vn", "p3", "need", "given"]) {
      assert.equal(realFrame[field], oracleFrame[field], `the ${field} answer must equal the oracle's`);
    }
    // The digest law, per plane: the fnv the binding's copyTo answers
    // equals the JS twin of exactly what the real decoder answered for
    // that plane — the copied bytes and the decoded bytes agree.
    assert.equal(realFrame.fnvY, real.fnv[0], "the luma copy must equal the decoder's luma bytes");
    assert.equal(realFrame.fnvU, real.fnv[1], "the u copy must equal the decoder's u bytes");
    assert.equal(realFrame.fnvV, real.fnv[2], "the v copy must equal the decoder's v bytes");
    assert.notEqual(realFrame.fnvU, realFrame.fnvV, "the two chroma planes of a real frame differ");
    assert.equal(real.dims.width, 64);
    assert.equal(real.dims.height, 48);
    assert.equal(real.dims.format, "I420");
    // The raw boundary's borrowed law: the leg drives exports, not main —
    // the constructed Bytes object and the returned report strings stay
    // live (the caller's releases), so no leak-zero law applies here.
    assert.deepEqual(page.problems, []);
  });

  it("serial recorded contract: web/serial's own round-trip and lifetime driver rides the browser engine byte for byte", { skip }, async () => {
    const source = readFileSync(join(REPO, "packages", "std", "tests", "serial_api.rho"), "utf8");
    const wasm = compileOk(source, join(REPO, "packages", "std", "tests", "serial_api.rho"));
    const fixtureTexts = readdirSync(join(FIXTURES, "serial"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => readFileSync(join(FIXTURES, "serial", name), "utf8"));
    // The Node oracle: the replay engine over the recorded fixtures — the
    // same pins tools/std-tests-serial.test.mjs carries.
    const oracle = await runInNode(wasm, rhoSerialGroupFor(wasm, replayDeviceMaker(loadSerialTranscripts())));
    assert.equal(oracle.live, 0, "the Node oracle run must end leak-free");
    assert.deepEqual(oracle.stdout.split("\n"), [
      "clip invalid argument at 8",
      "roundtrip true",
      "sent 8 wire 20 status 0 mv 3300",
      "gate input/output error at 28",
      "gate-up 8",
      "sleep status 0",
      "lines true/false/false",
      "absent no such device at 0",
      "mismatch invalid argument at 0",
      "badbaud invalid argument at 0",
      "busy device or resource busy at 0",
      "gps 0 1234567890123 fix",
      "gps lines false/false/false",
      "closed true",
      "isOpen false",
      "re-close port not open at 44",
      "after-close port not open at 44",
      "after-close-write port not open at 44",
      "rearm would block at 0",
      "",
    ]);
    // The browser leg: the same compiled bytes, the same recorded fixtures,
    // the platform's wasm engine.
    const real = await page.evaluate(
      `${RUN_DRIVER}(${JSON.stringify(b64(wasm))}, "serial-replay", ${JSON.stringify({ texts: fixtureTexts })})`);
    assert.equal(real.error, undefined, real?.error);
    assert.equal(real.live, 0, "the browser run must end leak-free");
    assert.equal(real.stdout, oracle.stdout, "the browser engine must meet the recorded contract byte for byte");
    assert.deepEqual(page.problems, []);
  });

  it("serial USB half: the real enumeration behind the embedder — no granted port refuses every open, leak-free", { skip }, async () => {
    // The real machine's USB answer: the enumeration rides the platform's
    // navigator.serial, and this machine grants no port to the origin.
    const ports = await page.evaluate(`window.rhoReal.usbSerialPorts().then((ps) => ps.map((p) => ({
      vendor: p.usbVendorId,
      product: p.usbProductId,
    })))`);
    assert.ok(Array.isArray(ports), "the real enumeration must answer a list");
    assert.equal(ports.length, 0, "this machine grants no serial port to the origin — the guard's own state");
    // The embedder's no-device law: the maker carries no opened device, so
    // every open refuses the no-such-device condition at position 0 —
    // byte for byte the empty-farm law the recorded leg pins.
    const wasm = compileOk(SERIAL_GUARD, driverPath("serial-guard"));
    const real = await page.evaluate(
      `${RUN_DRIVER}(${JSON.stringify(b64(wasm))}, "serial-usb", { devices: [] })`);
    assert.equal(real.error, undefined, real?.error);
    assert.equal(real.live, 0, "the guard leg must end leak-free");
    assert.equal(real.stdout, "refused no such device at 0\n");
    assert.deepEqual(page.problems, []);
    // THE DEVICE LEG, guarded: where the platform grants a port, the
    // transport round trip runs against it through the embedder's pump
    // laws. This machine grants none, so the leg is skipped and says so.
    if (ports.length > 0) {
      const opened = await page.evaluate(`(async () => {
        const rho = window.rhoReal;
        const ps = await rho.usbSerialPorts();
        const device = await rho.WebSerialDevice.open(ps[0], { baud: 115200, dataBits: 8, stopBits: 1, parity: 0, flow: 0 });
        return true;
      })()`);
      assert.equal(opened, true, "a granted port opens through the embedder");
    }
  });

  it("webgpu laws: the replay contract's structural answers meet the real adapter byte for byte", { skip }, async () => {
    const wasm = compileOk(WEBGPU_DRIVER, driverPath("webgpu-driver"));
    // The Node oracle: the replay engine over the recorded fixtures — the
    // recorded pins, minus the replay-only mismatch laws (the recording's
    // own stream opinions), plus the write-map refusal both engines share.
    const oracle = await runInNode(wasm, rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(loadWebgpuTranscripts())));
    assert.equal(oracle.live, 0, "the Node oracle run must end leak-free");
    assert.deepEqual(oracle.stdout.split("\n"), [
      "absent no such adapter at 0",
      "facts vendor rho-replay arch recorded device rho-replay-gpu-1 desc the recorded adapter — no GPU behind it",
      "limits 268435456 134217728 65535",
      "features true true",
      "busy device exists already at 0",
      "re-begin invalid state at 8",
      "nopipeline invalid state at 8",
      "bigdispatch invalid argument at 9",
      "finish-open invalid state at 10",
      "re-end invalid state at 11",
      "re-map invalid state at 14",
      "mapusage invalid argument at 14",
      "read 32 squares 1 4 9 16 25 36 49 64",
      "clip invalid argument at 14",
      "range-unmapped invalid state at 14",
      "re-unmap invalid state at 14",
      "mapwrite invalid argument at 14",
      "bigbuf invalid argument at 14",
      "zerobuf invalid argument at 14",
      "badusage invalid argument at 14",
      "writeleave invalid argument at 14",
      "resubmit handle not live at 14",
      "destroyed",
      "use-after-destroy handle not live at 14",
      "re-destroy handle not live at 14",
      "closed",
      "isLive false",
      "re-close handle not live at 14",
      "after-close handle not live at 14",
      "extent invalid argument at 5",
      "align invalid argument at 5",
      "bpr invalid argument at 5",
      "rpi invalid argument at 5",
      "offset invalid argument at 5",
      "copy read 552 first 3 5 11 255 last 206 68 132 255 pad 0",
      "copy closed",
      "reopen read 32 squares 1 4 9 16 25 36 49 64",
      "",
    ]);
    // The real leg: the same compiled bytes on a worker, the platform's
    // adapter behind the same group, every device call crossing the
    // bridge, the submits settling before the mapped reads answer.
    const real = await page.evaluate(
      `${RUN_WEBGPU_MAIN}(${JSON.stringify(b64(wasm))}, ${JSON.stringify(["webgpu.replay-gauss", "webgpu.replay-copy"])})`,
    );
    assert.equal(real.skipped, undefined, "the platform adapter must be up under this harness's flags");
    assert.equal(real.live, 0, "the real-adapter run must end leak-free");
    const oracleLines = oracle.stdout.split("\n");
    const realLines = real.stdout.split("\n");
    assert.equal(
      realLines.length,
      oracleLines.length,
      `the real run must answer the oracle's line count; its stdout: ${JSON.stringify(real.stdout)}`,
    );
    // The per-engine lines: the adapter's identity and feature reads are
    // the platform's own answers; the oracle's are the recording's.
    assert.match(realLines[1], /^facts vendor .* arch .* device .* desc /);
    assert.notEqual(realLines[1], oracleLines[1], "the real adapter's identity is its own, not the recording's");
    assert.match(realLines[3], /^features (true|false) (true|false)$/);
    // Everything else — the limits (the spec's defaults), every refusal
    // at its counter position, the dispatch's squares, the copy round
    // trip's texels — byte for byte.
    for (let i = 0; i < realLines.length; i++) {
      if (i === 1 || i === 3) continue;
      assert.equal(realLines[i], oracleLines[i], `line ${i} must meet the replay engine's byte for byte`);
    }
    assert.deepEqual(page.problems, []);
  });

  it("webgpu write-mapped: the real mapAsync(WRITE) commit reads back through the binding's own law", { skip }, async () => {
    const wasm = compileOk(WEBGPU_DRIVER, driverPath("webgpu-driver"));
    const real = await page.evaluate(`(async () => {
      const rho = window.rhoReal;
      const names = ["real-write-mapped"];
      const host = new rho.RealGpuHost(names);
      if (!(await host.init())) return { skipped: "the platform answered no WebGPU adapter" };
      await host.ensureSessions(names);
      const session = host.sessionFor("real-write-mapped");
      // THE MAP-COMBINATION LAW, pinned by name: a buffer whose usage
      // carries MAP_READ carries nothing else but COPY_DST, and MAP_WRITE
      // never rides with MAP_READ — the create refuses invalid-argument
      // (the embedder's own -5) before any platform call, so the device
      // is never poisoned.
      const refused = [
        session.createBuffer(32, 0x0081), // MAP_READ | STORAGE
        session.createBuffer(32, 0x0003), // MAP_READ | MAP_WRITE
      ];
      // THE WRITE-MAPPED HALF: the bytes ride a real mapAsync(WRITE), the
      // commit lands at the real unmap.
      const bytes = new Uint8Array(16);
      for (let i = 0; i < 16; i++) bytes[i] = i + 1;
      const committedId = await session.mapWriteCommit(16, bytes);
      const bridge = new rho.WebgpuBridge();
      const worker = new Worker("/webgpu-worker.js", { type: "module" });
      const waiting = [];
      worker.onmessage = (event) => {
        const m = event.data;
        if (m.type === "op") {
          const call = bridge.readCall();
          rho.serveWebgpuOp(host, call.op, call.dev, call.ints, call.payload).then((answer) => {
            bridge.writeResult(answer.value, answer.bytes);
          });
          return;
        }
        const wake = waiting.shift();
        if (wake) wake(m);
      };
      const nextMessage = () => new Promise((resolve) => waiting.push(resolve));
      worker.postMessage({
        type: "bootstrap",
        wasmB64: ${JSON.stringify(b64(wasm))},
        sab: bridge.sab,
        sessions: names.map((name) => rho.proxyDeviceFacts(host.sessionFor(name))),
      });
      const ready = await nextMessage();
      if (ready.error !== undefined) {
        worker.terminate();
        throw new Error(ready.error);
      }
      // The write-mapped circuit: the binding's own copy-and-map law
      // reads the committed bytes back — the export carries the param
      // bytes and the committed id.
      worker.postMessage({
        type: "export",
        fn: "wmRead",
        ints: [committedId],
        bytesB64: btoa(String.fromCharCode(...bytes)),
      });
      const answer = await nextMessage();
      worker.terminate();
      if (!answer.ok) throw new Error(answer.error);
      return { refused, committedId, value: answer.value, stdout: answer.stdout, live: answer.live };
    })()`);
    assert.equal(real.skipped, undefined, "the platform adapter must be up under this harness's flags");
    assert.deepEqual(
      real.refused,
      [-5, -5],
      "the illegal map combinations must refuse invalid-argument by name, before any platform call",
    );
    assert.equal(real.value, 0, `the write-mapped read must answer ok; its stdout: ${JSON.stringify(real.stdout)}`);
    assert.equal(
      real.stdout,
      "writemapped 16 bytes 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16\n",
      "the committed bytes must read back byte for byte",
    );
    // The export's Bytes param rides the boundary's own release law (the
    // callee's borrow ends at the return); every value the export built
    // dropped, the device's close with it — leak-free.
    assert.equal(real.live, 0);
    assert.deepEqual(page.problems, []);
  });
});
