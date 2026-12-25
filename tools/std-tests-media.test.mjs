// the host-device units and clocks: canvas, webaudio (the offline
// engine and the shipped worklet source), time, wav, dsp, video, audio
// and their scale runs, plus clock+bench under the built-in host clock.
// The shared drivers and oracles live in tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  compileProject,
  format,
  instantiateRho,
  OfflineAudio,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoWebAudioGroupFor,
  SoftwareCanvas,
  run,
  webaudioWorkletProcessorSource,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, root, testsDir, runDriver, driverLines, f32str, suiteDriver } from "./std-test-shared.mjs";

// --------------------------------------------------------------- canvas --
//
// web/canvas: the host-bound laws under the built-in software canvas — the
// ImageData round trip (put then get answers the exact bytes), the refusal
// laws (short buffer, out-of-bounds and empty rects, the dead canvas a
// refused open produced), the fill/blend/stroke vectors the software
// canvas pins (opaque replaces exactly, transparent is a no-op, half-alpha
// black over white reads 127, the crisp 1px ring hugs the border), the
// borrowed-window law (the surface shows the bytes as of the put; later
// edits to the source never show), and the lifetime law from the host
// side: every surface the program opened, the drop hook closed — counted
// through a wrapping maker — and a refused open creates nothing at all.

// The counting surface maker: the built-in group over software canvases
// that report how many surfaces the run created and how many the drop
// hooks closed.
function countingCanvasGroup(wasm) {
  let created = 0;
  let closed = 0;
  const binding = rhoCanvasGroupFor(wasm, (w, h) => {
    created += 1;
    const surface = new SoftwareCanvas(w, h);
    const bareClose = surface.close.bind(surface);
    surface.close = () => {
      closed += 1;
      bareClose();
    };
    return surface;
  });
  return { binding, counts: () => ({ created, closed }) };
}

/** Compile a driver under the std tests' resolver, asserting it compiles. */
function compileDriver(name) {
  const source = readFileSync(join(testsDir, name), "utf8");
  const project = compileProject(source, {
    path: join(testsDir, name),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return project.result.wasm;
}

gatedDescribe("web/canvas", () => {
  it("runs the driver laws under the built-in software canvas, leak-free, with every opened surface closed", async () => {
    const wasm = compileDriver("canvas_api.rho");
    const { binding, counts } = countingCanvasGroup(wasm);
    assert.ok(binding !== undefined, "the drawing driver declares the rho_canvas imports");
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
    assert.equal(instance.exports.__rho_live_objects(), 0, "the driver must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "len: 16 0 0",
      "dead: false 0 0 false",
      "roundtrip: true",
      "put refusals: false false false",
      "get refusals: false false false false",
      "fill: 0 0 0 0 | 255 0 0 255",
      "fill replace: 10 20 30 255",
      "fill transparent: 10 20 30 255",
      "blend half: 127 127 127 255",
      "stroke ring: 255 255 0",
      "stroke noop: 255 0",
      "put window: 200 10 10 255",
      "open two: 5",
      "",
    ]);
    // The lifetime law from the host side: six surfaces created (the
    // driver's four named canvases plus the pair openTwo opened), six
    // closed — and the refused open (0x5) created nothing at all, so its
    // drop's close answered 0 without touching the count.
    assert.deepEqual(counts(), { created: 6, closed: 6 });
  });

  it("a drawing module declares the eleven externs under the qualified field spellings", async () => {
    const wasm = compileDriver("canvas_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const canvasPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_canvas")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(canvasPairs, [
      "canvas.canvasCloseHost",
      "canvas.canvasCreateHost",
      "canvas.canvasFillRectHost",
      "canvas.canvasFillStyleHost",
      "canvas.canvasGetPixelsHost",
      "canvas.canvasHeightHost",
      "canvas.canvasPutPixelsHost",
      "canvas.canvasStrokeRectHost",
      "canvas.canvasStrokeStyleHost",
      "canvas.canvasStrokeWidthHost",
      "canvas.canvasWidthHost",
    ]);
  });

  it("rhoCanvasGroupFor answers undefined for a module that declares no rho_canvas import", async () => {
    const compiled = compileProject(
      'import "web/canvas";\n\nfn main() -> i32 {\n  canvas.pixelsLen(2, 2)\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
        // The candidate law probes both module shapes; a missing shape is a
        // null answer, not an error.
        resolve: diskResolver(),
      },
    );
    assert.equal(compiled.result.ok, true);
    // The pure helper never reaches the externs: the module carries no
    // rho_canvas import, and the host merges no group for it.
    const mod = await WebAssembly.compile(compiled.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(!pairs.some((name) => name.startsWith("rho_canvas.")), `got ${pairs.join(", ")}`);
    assert.equal(rhoCanvasGroupFor(compiled.result.wasm), undefined);
    // And it instantiates bare, answers, and leaks nothing.
    const stdout = { text: "" };
    const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 16);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    assert.equal(stdout.text, "");
  });

  it("a host without the group refuses a drawing module at instantiate, naming the namespace", async () => {
    const wasm = compileDriver("canvas_api.rho");
    let refused = false;
    let message = "";
    try {
      await instantiateRho(wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a drawing module must refuse to instantiate without the group");
    assert.ok(message.includes("rho_canvas"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal (the message `rho run` prints) names the
    // pairs and the cure.
    const ran = await run(
      'extern "rho_canvas" fn canvasCreateHost(w: i32, h: i32) -> i32;\nfn main() -> i32 { canvasCreateHost(2, 2) }',
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_canvas\.canvasCreateHost/);
    assert.match(ran.error, /imports option/);
  });
});

// ------------------------------------------------------------- webaudio --
//
// web/webaudio: the host-bound laws under the built-in offline engine —
// the sine vector at 440 Hz (cross-checked in the driver against
// math.sin narrowed to f32), the four shapes, the mix-and-clamp
// destination, the block-size independence law, noise determinism per
// seed, the gain ramp, the source window, the capture window (the host
// writes dst during the call only), the exhaustion and refusal laws, and
// the lifetime law from the host side: every context the program opened,
// the drop hooks closed — counted through a wrapping maker — with the
// refused open creating nothing at all. The AudioWorklet processor the
// seam ships renders the SAME math: one graph driven through both halves
// lands on bit-identical captures.

// The counting engine maker: the built-in group over offline engines
// that report how many contexts the run created and how many the drop
// hooks closed (engines and per-node closes counted separately).
function countingAudioGroup(wasm) {
  let created = 0;
  let closed = 0;
  let nodeCloses = 0;
  const binding = rhoWebAudioGroupFor(wasm, (rate, frames) => {
    created += 1;
    const engine = new OfflineAudio(rate, frames);
    const bareClose = engine.close.bind(engine);
    const bareNodeClose = engine.closeNode.bind(engine);
    engine.close = () => {
      closed += 1;
      bareClose();
    };
    engine.closeNode = (ref) => {
      nodeCloses += 1;
      bareNodeClose(ref);
    };
    return engine;
  });
  return { binding, counts: () => ({ created, closed, nodeCloses }) };
}

gatedDescribe("web/webaudio", () => {
  it("runs the driver laws under the built-in offline engine, leak-free, with every opened context closed", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    const { binding, counts } = countingAudioGroup(wasm);
    assert.ok(binding !== undefined, "the rendering driver declares the rho_webaudio imports");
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
    assert.equal(instance.exports.__rho_live_objects(), 0, "the driver must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "len: 16 0 0",
      "dead: false 0 0",
      "ctx: true 16000.0 256 0",
      "wired: true true",
      "sine: 4 4 0.0 0.08596455305814743 true",
      "shapes: 1.0 -1.0 0.0",
      "clamp: 1.0",
      "independent: true",
      "noise: true true -0.5224383473396301",
      "ramp: 1.0 0.75 0.5 0.25",
      "window: 0.0 1.0 0.0",
      "put window: 4 0.16936896741390228",
      "refused: 0 4",
      "exhaust: 6 2 0 8",
      "roundtrip: 0.5 1",
      "open two: 0",
      "temp node: true",
      "",
    ]);
    // The lifetime law from the host side: fifteen engines created (the
    // driver's fourteen named contexts plus openTwo's), fifteen closed —
    // and the refused open (7000 Hz) created nothing at all, so its
    // drop's close answered 0 without touching the count. Every node
    // handle dropped before its context (rho drops locals in reverse
    // declaration order), so all twenty-three node closes went through
    // closeNode — the noise section's bound nodes included.
    assert.deepEqual(counts(), { created: 15, closed: 15, nodeCloses: 23 });
  });

  it("a rendering module declares the thirteen externs under the qualified field spellings", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const audioPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_webaudio")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(audioPairs, [
      "webaudio.audioConnectHost",
      "webaudio.audioContextClockHost",
      "webaudio.audioContextCloseHost",
      "webaudio.audioContextCreateHost",
      "webaudio.audioGainCreateHost",
      "webaudio.audioNodeCloseHost",
      "webaudio.audioNoiseCreateHost",
      "webaudio.audioOscillatorCreateHost",
      "webaudio.audioParamRampHost",
      "webaudio.audioParamSetHost",
      "webaudio.audioRenderBlockHost",
      "webaudio.audioSourceStartHost",
      "webaudio.audioSourceStopHost",
    ]);
  });

  it("rhoWebAudioGroupFor answers undefined for a module that declares no rho_webaudio import", async () => {
    const compiled = compileProject(
      'import "web/webaudio";\n\nfn main() -> i32 {\n  webaudio.samplesLen(4)\n}\n',
      {
        path: join(root, "tools", "main.rho"),
        scopes: [{ dir: join(root, "tools"), dependencies: repoDependencyTable() }],
        // The candidate law probes both module shapes; a missing shape is a
        // null answer, not an error.
        resolve: diskResolver(),
      },
    );
    assert.equal(compiled.result.ok, true);
    // The pure helper never reaches the externs: the module carries no
    // rho_webaudio import, and the host merges no group for it.
    const mod = await WebAssembly.compile(compiled.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.ok(!pairs.some((name) => name.startsWith("rho_webaudio.")), `got ${pairs.join(", ")}`);
    assert.equal(rhoWebAudioGroupFor(compiled.result.wasm), undefined);
    // And it instantiates bare, answers, and leaks nothing.
    const stdout = { text: "" };
    const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
      stdout.text += t;
    });
    assert.equal(instance.exports.main(), 16);
    assert.equal(instance.exports.__rho_live_objects(), 0);
    assert.equal(stdout.text, "");
  });

  it("a host without the group refuses a rendering module at instantiate, naming the namespace", async () => {
    const wasm = compileDriver("webaudio_api.rho");
    let refused = false;
    let message = "";
    try {
      await instantiateRho(wasm.slice(), () => {});
    } catch (err) {
      refused = true;
      message = err instanceof Error ? err.message : String(err);
    }
    assert.equal(refused, true, "a rendering module must refuse to instantiate without the group");
    assert.ok(message.includes("rho_webaudio"), `the refusal must name the namespace, got: ${message}`);
    // The toolchain's own refusal (the message `rho run` prints) names the
    // pairs and the cure.
    const ran = await run(
      'extern "rho_webaudio" fn audioContextCreateHost(r: f64, f: i32) -> i32;\nfn main() -> i32 { audioContextCreateHost(16000.0, 64) }',
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error, /rho_webaudio\.audioContextCreateHost/);
    assert.match(ran.error, /imports option/);
  });

  it("the shipped AudioWorklet processor renders the same math as the offline engine", async () => {
    // The processor is a self-contained worklet module: evaluated here
    // against a fake AudioWorkletProcessor shell, driven through the
    // same messages a browser host posts, and pinned against the
    // OfflineAudio engine quantum for quantum.
    const prelude = [
      "globalThis.__rhoMessages = [];",
      "class AudioWorkletProcessor {",
      "  constructor() {",
      "    this.port = { onmessage: null, postMessage: (m) => globalThis.__rhoMessages.push(m) };",
      "  }",
      "}",
      "const sampleRate = 16000;",
      "const registerProcessor = (name, cls) => { globalThis.__rhoRegistered = { name, cls }; };",
      ""].join("\n");
    const url = `data:text/javascript;base64,${Buffer.from(prelude + webaudioWorkletProcessorSource()).toString("base64")}`;
    await import(url);
    const registered = globalThis.__rhoRegistered;
    const messages = globalThis.__rhoMessages;
    assert.equal(registered.name, "rho-audio");
    const processor = new registered.cls();
    const post = (msg) => processor.port.onmessage({ data: msg });
    const created = (msg) => {
      post(msg);
      const event = messages.filter((m) => m.type === "created").pop();
      return event.ref;
    };
    // The same graph the driver's independence law renders: a 440 Hz
    // sine into a 0.5 gain, into the destination.
    const osc = created({ type: "oscillator", shape: 0, freq: 440.0 });
    const gain = created({ type: "gain", value: 0.5 });
    post({ type: "connect", from: osc, to: gain });
    post({ type: "connect", from: gain, to: 0 });
    const engine = new OfflineAudio(16000, 1024);
    const eo = engine.oscillator(0, 440);
    const eg = engine.gain(0.5);
    engine.connect(eo, eg);
    engine.connect(eg, 0);
    for (let quantum = 0; quantum < 4; quantum++) {
      const outputs = [[new Float32Array(128)]];
      processor.process([], outputs);
      const rendered = messages.filter((m) => m.type === "rendered").pop();
      const expected = engine.renderBlock(128);
      assert.equal(rendered.from, quantum * 128, "the render reports its frame origin");
      for (let i = 0; i < 128; i++) {
        assert.ok(Object.is(rendered.samples[i], expected[i]), `sample ${quantum * 128 + i} matches the offline engine`);
      }
    }
  });
});

// ------------------------------------------------------------------ time --
//
// std/time: the calendar laws, Duration checked arithmetic, RFC 3339
// format vectors and strict parse errors, plus dense round trips. The JS
// reference implements days-from-civil independently and recomputes the
// pinned conversions and format strings.

function jsDaysFromCivil(y, m, d) {
  const yy = BigInt(y) - (m <= 2 ? 1n : 0n);
  const era = yy >= 0n ? yy / 400n : (yy - 399n) / 400n;
  const yoe = yy - era * 400n;
  const mp = BigInt(m > 2 ? m - 3 : m + 9);
  const doy = (153n * mp + 2n) / 5n + BigInt(d) - 1n;
  const doe = yoe * 365n + yoe / 4n - yoe / 100n + doy;
  return era * 146097n + doe - 719468n;
}

function jsCivilFromDays(z0) {
  const z = z0 + 719468n;
  const era = z >= 0n ? z / 146097n : (z - 146096n) / 146097n;
  const doe = z - era * 146097n;
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
  const y = yoe + era * 400n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const d = doy - (153n * mp + 2n) / 5n + 1n;
  const m = mp < 10n ? mp + 3n : mp - 9n;
  return [Number(y + (m <= 2n ? 1n : 0n)), Number(m), Number(d)];
}

gatedDescribe("std/time", () => {
  it("pins the calendar, Duration arithmetic, RFC 3339 formats and strict parse errors", async () => {
    const out = await driverLines("time_api.rho");
    assert.deepEqual(out.split("\n"), [
      "leap=falsetruefalsetruetruefalse", // 1900 no, 2000 yes, 2100 no, 2400 yes, 2024 yes, 2023 no
      "mo=29,28,29,28,29,30,31,0,0", // February by year, 30-day April, 31-day December, months 13 and 0 give 0
      "d0=(1970,1,1 0:0:0) (1969,12,31 23:59:59) (1970,1,1 23:59:59) (1970,1,2 0:0:0)", // day boundaries, floor semantics
      "y0=(0,3,1 0:0:0)", // year 0 in the proleptic calendar
      "y1900=(1900,1,1 0:0:0)",
      "y2000=(2000,2,29 0:0:0)", // the 400 rule
      "y2100=(2100,3,1 0:0:0)", // the day after the non-leap century February
      "y2400=(2400,2,29 0:0:0)",
      "y9999=(9999,12,31 0:0:0)",
      "dayRt bad=0", // civil <-> days over a 500,000-day stride
      "ms=1.500000000",
      "msNeg=-1.999000000", // canonical: negative seconds carry positive nanos
      "sec=42.0",
      "day=172800.0",
      "dm=-2 30.0", // -90 s / 60: floor division, remainder +30 s
      "dm0=0 5.0", // unit 0 never traps
      "add=some 5.100000000", // the nanos carry
      "addMax=none", // i64.MAX + 1 s: checked None
      "addMin=none",
      "sub=some 2.500000000", // the nanos borrow
      "subMax=none",
      "satPos=9223372036854775807.0", // saturating ends
      "satNeg=-9223372036854775808.0",
      "mul=some 6.0",
      "mulFrac=some 2.0", // 0.5 s * 4 = 2 s exactly
      "mulNeg=some -6.0",
      "mulBound=none", // |k| > 1e9 is the documented bound
      // The sign law: -1s negative, +1ns NOT (a positive sub-second
      // duration — the law isNegative must hold, or the clock
      // pin's since(t2) fails whenever the span lands in [1ms, 1s)), zero
      // not, +999ms not (0s + 999000000ns, the same corner), -1ms (the
      // canonical -1s + 999ms split) negative.
      "neg=truefalsefalsefalsetrue",
      "1970-01-01T00:00:00Z",
      "1969-12-31T23:59:59Z",
      "2025-12-13T11:31:12Z",
      "2025-12-13T11:31:12.500Z",
      "2025-12-13T11:31:12.001Z",
      "2000-02-29T00:00:00Z",
      "2100-03-01T00:00:00Z",
      "2025-12-13T13:31:12+02:00",
      "2025-12-13T06:01:12.250-05:30",
      "offBad=", // a 90-second and a 24-hour offset refuse to format
      "ok 0 0",
      "ok -1 0",
      "ok 1797156672 0",
      "ok 1797156672 0", // lowercase t and z accepted
      "ok 1797156672 0", // +02:00 folds into the instant
      "ok 1797156672 0", // -05:30 folds the other way
      "ok 1797156672 500", // one fraction digit pads to millis
      "ok 1797156672 50", // two digits
      "ok 1797156672 500", // three digits
      "ok 1797156672 123", // seven digits: first three kept, rest validated
      "ok 1709164800 0", // 2024-02-29, the leap day
      "err bad year@0", // the empty string
      "err bad separator@4",
      "err bad month@5",
      "err bad month@5", // month 00
      "err bad day@8", // Feb 30
      "err bad day@8", // Feb 29 of a non-leap year
      "err bad time separator@10", // space instead of T
      "err bad hour@11", // hour 24
      "err bad minute@14",
      "err bad second@17", // leap second 60 refused
      "err bad zone@19", // no zone at all
      "err bad fraction@20", // a bare dot
      "err trailing characters@20",
      "err bad separator@22", // +02 with no minutes
      "err bad offset minutes@23", // +02:60
      "err bad offset hours@20", // +ab:00: the hours field is not numeric
      "err bad offset minutes@23", // +02:xy: the minutes field is not numeric
      "err bad offset hours@20", // +99:00: hour 99 is past 23
      "err bad offset minutes@23", // +02:99: minute 99 is past 59
      "err bad zone@19", // a stray character where Z or +/-hh:mm belongs
      "rt n=8000 bad=0", // the dense format->parse round trip
      "offRt bad=0", // every whole-minute offset round trips through itself
      "",
    ]);
    // The JS cross-checks, computed independently.
    const fmt = (sec) => {
      const days = sec >= 0 ? sec / 86400n : (sec - 86399n) / 86400n;
      const wall = Number(sec - days * 86400n);
      const [y, m, d] = jsCivilFromDays(days);
      const two = (v) => String(Math.floor(v / 10)) + String(v % 10);
      return `${String(y).padStart(4, "0")}-${two(m)}-${two(d)}T${two(Math.floor(wall / 3600))}:${two(Math.floor(wall / 60) % 60)}:${two(wall % 60)}Z`;
    };
    assert.equal(fmt(0n), "1970-01-01T00:00:00Z");
    assert.equal(fmt(-1n), "1969-12-31T23:59:59Z");
    assert.equal(fmt(1797156672n), "2026-12-13T10:11:12Z");
    assert.equal(fmt(951782400n), "2000-02-29T00:00:00Z");
    assert.equal(fmt(4107542400n), "2100-03-01T00:00:00Z");
    assert.equal(jsDaysFromCivil(2000, 2, 29), 951782400n / 86400n);
    assert.deepEqual(jsCivilFromDays(-1n), [1969, 12, 31]);
    assert.deepEqual(jsCivilFromDays(jsDaysFromCivil(2400, 2, 29)), [2400, 2, 29]);
  });
});

// ------------------------------------------------------------------- wav --
//
// audio/wav: a canonical real fixture (generated once by a scratch script),
// the format facts and i32-normalized samples it must decode to,
// write->read->write bit-exactness at every width, and the strict
// malformed-header errors. The JS reference parses the same fixture bytes
// with its own RIFF reader and recomputes the sample head and sum.

const WAV_FIXTURE_B64 =
  "UklGRnwCAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YVgCAAAAgACA/3//fwAAAAD/////TDSpJLHEIgJLiZoWHyK4c90dphGZrTBMiR2Qn1K9Asr/Uvb4ufJ5YOPRK3kdl+aUXHHUcx0Xp3NbY0HI0cjbWKz0kU656OKIvkGE+ml5l9QxbB5Q8nFNRSSdAYYQZ4qMPOCIcRWbhrN1o6MYmCBhRqhndYXceyj34O2vNwLvhnRd7apP71xK8GQeR0/7bpyRzCWHDF9p/85JrekxW9oGbHe0h2gqENaWpubvB6YBX2FogcLnuxVZktsXD6+N9QCKtz5tvWlVkLYW7dqJbWCA1AceVhP2Mn720f4/v8yPLREHtmvBD7yhhlCPB+rhLZbt8xcyddF5dBAleFk4CqsD4BIVUElA8u7VrUc1+1ZX+QI4tAXNz9kCxZKO+6X7K7ngRNete930HntKXeQ930S/LqEQPqQ1qa84lPGFOREKRXnHqM7Aiz+axACUUtBOCcC+udMMPgTVwz9mpRa6f39g+4YWxLKs/IfobNx9XjiSkqTK3F2H/xBDzgKzjHQ5OYAULT5dDWM1zXTnAyYS79eN5eHz4garB/hnJNiHK/GG2z0mfiielAETv45ky4KFDccKx3kIzUmKaZBGN2YHG4tqLJwldTTgt8BUO5Wrpc/QGJEIGP9j3cDbOqQHR4bpauNAeiRSkawd+mqIGcW9XloWWe5wtr8pWlc6OUUKbE9+vPdsu49XGpepTtIR2EuHrRkXhs/cLbG7o7G+YE2y/38uWdwruvsNV3PUM+tk/lvIN8OZ1+BFuDFGg7HvcHhsvS5p9WcitCiPwcg=";

gatedDescribe("audio/wav", () => {
  it("decodes the fixture exactly, round-trips bit-exactly at every width, and rejects every malformed header", async () => {
    const out = await driverLines("wav_api.rho");
    assert.deepEqual(out.split("\n"), [
      "ok ch=2 rate=8000 bits=16 frames=150",
      "-2147483648,-2147483648,2147418112,2147418112,0,0,-65536,-65536,877395968,615055360,-995033088,35782656",
      "sum=14710407168",
      "wtw=true", // write -> the original fixture bytes
      "samples=true", // re-read gives the same samples
      "wtw2=true", // write again -> the same bytes
      "rt8=true bytes=true",
      "rt24=true bytes=true",
      "rt32=true bytes=true",
      "rt99=true bytes=true", // the odd-size data chunk pads and survives
      "err not a riff file@0",
      "err not a wave file@8",
      "err riff size overruns the file@4",
      "err bad chunk order@12", // data before fmt
      "err bad chunk order@12", // data with no fmt before it
      "err missing data chunk@36",
      "err bad block align@32",
      "err bad byte rate@28",
      "err unsupported bit width@34",
      "err unsupported format code@20",
      "err bad channel count@22",
      "err truncated sample data@40",
      "err chunk overruns the file@16",
      "err trailing data after the riff file@644",
      "",
    ]);
    // JS RIFF reference over the same fixture bytes.
    const fx = Buffer.from(WAV_FIXTURE_B64, "base64");
    assert.equal(fx.toString("latin1", 0, 4), "RIFF");
    assert.equal(fx.readUInt32LE(4) + 8, fx.length);
    assert.equal(fx.toString("latin1", 8, 12), "WAVE");
    assert.equal(fx.toString("latin1", 12, 16), "fmt ");
    assert.equal(fx.readUInt32LE(16), 16);
    assert.equal(fx.readUInt16LE(20), 1); // PCM
    assert.equal(fx.readUInt16LE(22), 2);
    assert.equal(fx.readUInt32LE(24), 8000);
    assert.equal(fx.readUInt32LE(28), 32000);
    assert.equal(fx.readUInt16LE(32), 4);
    assert.equal(fx.readUInt16LE(34), 16);
    assert.equal(fx.toString("latin1", 36, 40), "data");
    const dataSize = fx.readUInt32LE(40);
    assert.equal(44 + dataSize, fx.length);
    const samples = [];
    for (let i = 0; i < dataSize / 2; i++) samples.push(fx.readInt16LE(44 + i * 2));
    assert.equal(samples.length, 300);
    const norm = samples.map((v) => v * 0x10000);
    assert.deepEqual(
      norm.slice(0, 12),
      [-2147483648, -2147483648, 2147418112, 2147418112, 0, 0, -65536, -65536, 877395968, 615055360, -995033088, 35782656],
    );
    const sum = norm.reduce((a, v) => a + v, 0);
    assert.equal(sum, 14710407168);
  });
});


// -------------------------------------------------------------------- dsp --
//
// audio/dsp: the pinned size-4 DFT (exact re/im pairs from an independent
// hand computation), the delta's flat spectrum, a bin-centered sine
// peaking at bin 64 and its mirror 960 with magnitude N/2 (JS re-checks
// the peak against Math.sin), Parseval and the fft->ifft round trip over
// a seeded signal, the direct convolution against a naive double loop,
// the pinned Hann values (JS recomputes them from Math.cos), the RBJ
// biquads' impulse and frequency-response sanity, and the positioned
// error of every rejected input.

gatedDescribe("audio/dsp", () => {
  it("pins the small DFT, the sine bins, Parseval, the round trip, the convolution twin, and every error path", async () => {
    const out = await driverLines("dsp_api.rho");
    assert.deepEqual(out.split("\n"), [
      "dft4=true re=10.0,-2.0,-2.0,-1.9999999999999998 im=0.0,2.0,0.0,-2.0 mag=10.0,2.8284271247461903,2.0,2.82842712474619",
      "delta=true",
      "sine peak=64 mirror=960 mag=512.0 off=true windowed=64,960",
      "roundtrip=true dev=2.5299207173645755e-14 parseval=true",
      "conv=0.0,1.0,2.5,4.0,1.5 dev=0.0 commute=true scale=true",
      "hann8=0.0,0.1882550990706332,0.6112604669781572,0.9504844339512095,0.9504844339512095,0.6112604669781573,0.1882550990706333,0.0 mean=true",
      "biquad y0=true dcLp=true dcHp=true fcLp=true fcHp=true nyq=true",
      "err: length must be a power of two err: re and im lengths differ err: re and im lengths differ untouched=true err: sample rate must be positive err: cutoff must be inside (0, sample rate / 2) err: cutoff must be inside (0, sample rate / 2) err: q must be positive",
      "",
    ]);
    // JS recomputation of the pinned numbers: the size-4 DFT of [1,2,3,4]
    // computed here from Math.cos/Math.sin, the Hann values from
    // Math.cos, and the convolution known answer via the naive double
    // loop.
    const x4 = [1, 2, 3, 4];
    const pinRe = [10, -2, -2, -1.9999999999999998];
    const pinIm = [0, 2, 0, -2];
    const pinMag = [10, 2.8284271247461903, 2, 2.82842712474619];
    for (let k = 0; k < 4; k++) {
      let re = 0;
      let im = 0;
      for (let j = 0; j < 4; j++) {
        const ang = (-2 * Math.PI * k * j) / 4;
        re += x4[j] * Math.cos(ang);
        im += x4[j] * Math.sin(ang);
      }
      assert.ok(Math.abs(re - pinRe[k]) < 1e-9, `dft4 re[${k}]`);
      assert.ok(Math.abs(im - pinIm[k]) < 1e-9, `dft4 im[${k}]`);
      assert.ok(Math.abs(Math.hypot(re, im) - pinMag[k]) < 1e-9, `dft4 mag[${k}]`);
    }
    // The bin-centered sine's peak magnitude is N/2 = 512 at bins 64 and
    // 960 (pinned above by the driver's own scan).
    assert.equal(1024 / 2, 512);
    const hann8 = [...Array(8)].map((_, k) => 0.5 * (1 - Math.cos((2 * Math.PI * k) / 7)));
    const rhoHann8 = [
      0, 0.1882550990706332, 0.6112604669781572, 0.9504844339512095, 0.9504844339512095, 0.6112604669781573,
      0.1882550990706333, 0,
    ];
    for (let k = 0; k < 8; k++) assert.ok(Math.abs(hann8[k] - rhoHann8[k]) < 1e-12, `hann8[${k}]`);
    const a = [1, 2, 3];
    const b = [0, 1, 0.5];
    const conv = [...Array(a.length + b.length - 1)].map((_, p) =>
      a.reduce((s, av, k) => (p - k >= 0 && p - k < b.length ? s + av * b[p - k] : s), 0),
    );
    assert.deepEqual(conv, [0, 1, 2.5, 4, 1.5]);
  });
});

// ------------------------------------------------------------------ video --
//
// audio/video: every y4m byte is synthesized inside the driver (header
// lines, FRAME markers, planar frames — no binary fixture), the accepted
// parameter subset is decoded field by field (chroma modes, the frame
// rate, Ip/It, X extensions, the default 4:2:0 layout, odd dimensions),
// the plane copies and the analysis numbers are pinned exactly (the
// moving bar's 43.375 means and 54.75 score recomputed here in JS), and
// every malformed stream answers its positioned Y4mErr. The writer's
// canonical bytes are pinned against an independent JS rebuild with the
// header law documented from ffmpeg-generated reference files (see the
// assertions).

gatedDescribe("audio/video", () => {
  it("synthesizes streams in the driver, pins the planes and the analysis numbers, and rejects every malformed stream", async () => {
    const out = await driverLines("video_api.rho");
    assert.deepEqual(out.split("\n"), [
      "ok 10x8 25:1 mono=false prog=true frames=3",
      "y0 len=80 mean=100.0",
      "u0 len=20 mean=50.0",
      "v0 len=20 mean=200.0",
      "score1=0.0",
      "ok 6x4 8:1 mono=true prog=true frames=2",
      "u0 none",
      "v1 none",
      "y1 len=24 mean=90.0",
      "score2=60.0",
      "ok 4x4 10:1 mono=false prog=true frames=1",
      "u0 len=4 mean=128.0",
      "ok 7x5 30000:1001 mono=false prog=false frames=2",
      "u0 len=12 mean=128.0",
      "y1 len=35 mean=16.0",
      "ok 12x8 25:1 mono=false prog=true frames=3",
      "y0 len=96 mean=43.375",
      "y1 len=96 mean=43.375",
      "y2 len=96 mean=43.375",
      "score5=54.75",
      "flip=255.0",
      "y5 err frame out of range",
      "empty=0 score=0.0",
      "y0 err frame out of range",
      // The chroma geometry law: ceil(w/2) by
      // ceil(h/2) — zero at the degenerate 0x0, and exactly the length
      // the parsed streams' own u planes carry.
      "chroma c00=0 c11=1 c44=4 c75=12 c93=10",
      "chromatie s1=true s4=true",
      "err not a y4m file@0",
      "err missing width param@18",
      "err missing height param@18",
      "err missing frame rate@16",
      "err duplicate frame rate@22",
      "err duplicate width@14",
      "err bad width@11",
      "err bad frame rate@17",
      "err bad frame rate@17",
      "err unsupported color mode@22",
      "err unsupported color mode@22",
      "err unsupported header param@22",
      "err unsupported color mode@22",
      "err truncated frame data@27",
      "err missing frame marker@21",
      "err missing frame marker@49",
      "err unterminated header@20",
      "err duplicate height@17",
      "err duplicate color mode@27",
      "err duplicate interlacing@25",
      "err bad width@11",
      "err frame too large@10",
      "err unterminated frame header@21",
      "w420 hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=87 sum=2042532607",
      "rt 4x3 25:1 frames=2 mono=false prog=true",
      "rt y0=100 y1=105 u=50 v=200",
      "rewrite same=true",
      "wmono hdr=YUV4MPEG2 W6 H4 F8:1 Ip Cmono len=60 sum=392977550",
      "rt 6x4 8:1 frames=1 mono=true prog=true",
      "rt y0=90 u=-1 v=-1",
      "wempty hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=35 sum=1758215847",
      "rt 4x3 25:1 frames=0 mono=false prog=true",
      "canon hdr=YUV4MPEG2 W4 H4 F10:1 Ip C420mpeg2 len=65 sum=1503659755",
      "werr bad width@0",
      "werr bad height@0",
      "werr bad frame rate@0",
      "werr bad frame rate@0",
      "werr non-progressive interlacing@0",
      "werr bad luma plane at frame 1@0",
      "werr bad u plane at frame 0@0",
      "werr bad v plane at frame 0@0",
      "werr frame too large@0",
      "",
    ]);
    // The frame-too-large guard fires on the luma plane alone:
    // 46341^2 = 2147488281 > 2^31 - 1, with chroma on top.
    assert.equal(46341 * 46341 > 2147483647, true);
    // JS recomputation of the moving-bar numbers: a 12x8 plane with a
    // 3x4 bar at 235 over base 16, the bar walking 3 columns per frame.
    const px = 12 * 8;
    const mean = (84 * 16 + 12 * 235) / px;
    assert.equal(mean, 43.375);
    // Consecutive frames share no bar pixels: 24 pixels change by 219.
    const pairScore = (24 * 219) / px;
    assert.equal(pairScore, 54.75);
    // The chroma plane sizes: ceil(10/2) * ceil(8/2) = 20, ceil(7/2) *
    // ceil(5/2) = 12.
    assert.equal(Math.ceil(10 / 2) * Math.ceil(8 / 2), 20);
    assert.equal(Math.ceil(7 / 2) * Math.ceil(5 / 2), 12);
    // THE WRITER, recomputed byte for byte in JS. The header law is
    // ffmpeg's own: `ffmpeg -f lavfi -i color=gray:s=16x12:r=25 -pix_fmt
    // gray -c:v rawvideo` writes the header line
    //   YUV4MPEG2 W16 H12 F25:1 Ip A1:1 Cmono XCOLORRANGE=FULL
    // and the yuv420p twin writes
    //   YUV4MPEG2 W16 H12 F25:1 Ip A1:1 C420jpeg XYSCSS=420JPEG
    // (ffmpeg 9.1, odd-dimension file included: W7 H5 F30000:1001 Ip A1:1
    // C420jpeg). The writer emits the same W H F Ip spine and the two
    // tags its reader accepts, dropping the A and X parameters the std
    // does not carry, plus one bare "FRAME" line per frame — the frame
    // walk (marker at header end, 6+step strides) parses ffmpeg's files
    // to the last byte, and the regexes below pin the same spine here.
    const header420 = "YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2\n";
    const headerMono = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\n";
    assert.match(header420.slice(0, -1), /^YUV4MPEG2 W\d+ H\d+ F\d+:\d+ Ip C420mpeg2$/);
    assert.match(headerMono.slice(0, -1), /^YUV4MPEG2 W\d+ H\d+ F\d+:\d+ Ip Cmono$/);
    // FNV-1a 32, std/hash's fnv1a32Bytes in the driver: the 32-bit
    // multiply split so the JS side stays exact past 2^53, masked to 31
    // bits exactly as the driver pins it.
    const mul32 = (a, b) => (((a & 0xffff) * b + (((a >>> 16) * b) & 0xffff) * 65536) >>> 0);
    const fnv1a = (buf) => {
      let h = 2166136261;
      for (const byte of buf) h = mul32(h ^ byte, 16777619);
      return h & 0x7fffffff;
    };
    const fill = (n, v) => Buffer.alloc(n, v);
    const frame420 = (y) => Buffer.concat([Buffer.from("FRAME\n"), y, fill(4, 50), fill(4, 200)]);
    const stream420 = Buffer.concat([
      Buffer.from(header420),
      frame420(fill(12, 100)),
      frame420(fill(12, 105)),
    ]);
    const streamMono = Buffer.concat([
      Buffer.from(headerMono),
      Buffer.from("FRAME\n"),
      fill(24, 90),
    ]);
    const streamEmpty = Buffer.from(header420);
    const streamCanon = Buffer.concat([
      Buffer.from("YUV4MPEG2 W4 H4 F10:1 Ip C420mpeg2\n"),
      Buffer.from("FRAME\n"),
      fill(16, 7),
      fill(4, 128),
      fill(4, 129),
    ]);
    // Length, checksum and the header text the driver prints, all from
    // the independently built bytes.
    assert.equal(stream420.length, 87);
    assert.equal(String(fnv1a(stream420)), "2042532607");
    assert.equal(String(fnv1a(streamMono)), "392977550");
    assert.equal(streamMono.length, 60);
    assert.equal(String(fnv1a(streamEmpty)), "1758215847");
    assert.equal(streamEmpty.length, 35);
    assert.equal(String(fnv1a(streamCanon)), "1503659755");
    assert.equal(streamCanon.length, 65);
    // The known-size-builder law holds: the writer's final length is
    // header + frames * (FRAME line + planes) exactly.
    const step = 12 + 2 * 4;
    assert.equal(35 + 2 * (6 + step), 87);
  });

  it("compiles with std/text and std/hash in one project (cross-unit enum-ctor law)", async () => {
    // The video+text+hash import triple: video's bare Some/None over
    // Option[Array[byte]], text's Option[i32] and Option[Utf8Err]
    // instantiations (hash pulls text transitively). Every bare variant
    // constructor resolves by the expected type its own unit carries —
    // the bare-variant law pins: one unit's
    // monomorphized Option must not answer another unit's bare `Some`.
    const source = `// The video+text+hash import triple in one project: video's bare Some/None
// over Option[Array[byte]], text's Option[i32] and Option[Utf8Err]
// instantiations (hash pulls text transitively). Every bare variant
// constructor must resolve by the expected type its own unit carries — no
// unit's instantiation may answer another unit's bare name.
import "audio/video";
import "std/text";
import "std/hash";

fn monoStream() -> Bytes {
  let mut b = Bytes.new();
  let header = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\\nFRAME\\n";
  let cs = header.chars();
  let mut i = 0;
  while i < cs.len() {
    b.push(cs[i] as i32);
    i += 1;
  }
  let mut n = 0;
  while n < 24 {
    b.push(90);
    n += 1;
  }
  b
}

fn main() -> i32 {
  // video: a mono stream's u plane answers None (the bare-None path),
  // the luma plane answers Some with the 90s the stream carries.
  match video.read(monoStream()) {
    Ok(v) => {
      match v.uPlane(0) {
        Some(p) => println("u len=\${p.len()}"),
        None => println("u none"),
      }
      match v.yPlane(0) {
        Ok(y) => println("y mean=\${video.meanLuma(y)}"),
        Err(e) => println("y err \${e.msg}"),
      }
    },
    Err(e) => println("read err \${e.msg}@\${e.pos}"),
  }
  // text: Option[i32] matched bare in this unit, while video's
  // Option[Array[byte]] instantiation lives next door.
  match text.indexOf("y4m frames here", "frames") {
    Some(at) => println("at=\${at}"),
    None => println("no"),
  }
  // hash: FNV-1a-32 over the stream bytes (signed i32 print).
  println("sum=\${hash.fnv1a32Bytes(monoStream())}");
  0
}
`;
    const out = await runDriver(source, join(testsDir, "video_text_hash_api.rho"));
    // Every line recomputed in JS: indexOf's 0-based position, the exact
    // luma mean, and FNV-1a-32 over the 60 synthesized bytes as a signed
    // i32.
    const header = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\nFRAME\n";
    const stream = Buffer.concat([Buffer.from(header), Buffer.alloc(24, 90)]);
    const fnvFull = (() => {
      const mul32 = (a, b) => (((a & 0xffff) * b + (((a >>> 16) * b) & 0xffff) * 65536) >>> 0);
      let h = 2166136261;
      for (const byte of stream) h = mul32(h ^ byte, 16777619);
      return h;
    })();
    assert.equal(stream.length, 60);
    assert.equal(fnvFull > 2 ** 31 - 1 ? fnvFull - 2 ** 32 : fnvFull, -1754506098);
    assert.equal("y4m frames here".indexOf("frames"), 4);
    assert.deepEqual(out.split("\n"), ["u none", "y mean=90.0", "at=4", "sum=-1754506098", ""]);
  });
});

// ----------------------------------------------------------------- audio --
//
// audio/audio: the mix clip law against hand-picked sums (0.25 + 0.75 sums
// past the domain edge and clamps), the stereo helpers' exact round trip,
// normalize at an exact peak, the fade endpoints' exact values (the linear
// factors recomputed here as Math.fround of the ratios, the exponential
// floor as Math.exp(Math.log(0.001))), rms against a direct sum-of-squares
// reference, the resample identity at 1:1 and the hand-computed 2:1 case
// [0, 0.5, 1, 1] (the tail holds the last sample), the absolute-index
// phase law (a 500 Hz tone at 8000 Hz repeats every 16 frames with no
// accumulated drift), the ADSR's exact endpoints, the echo of a single
// impulse against the powers of two of a 0.5 feedback, the wav bridge
// round trip within half a 16-bit step, the dsp spectrum's peak bin, and
// every documented error path.

gatedDescribe("audio/audio", () => {
  it("pins the mix clip law, the fade endpoints, the resample law, the phase law, the echo taps, and every error path", async () => {
    const out = await driverLines("audio_api.rho");
    assert.deepEqual(out.split("\n"), [
      "mix=0.5,1.0,-1.0 into=true kept=true",
      "stereo dup=true avg=true twin=true odd=params",
      "gain=0.5,-1.0 norm=0.33333334,-1.0 peak=-1.0 silent=params",
      "fade in=0.0 1.0 0.53333336 out=0.0 1.0 0.46666667 expin=1.0 0.001 expout=0.001 1.0 long=params",
      "meter half=0.5 exact=true dev=1.1298126101344508e-8 dbfs=-6.0206 dev=7.120809097926895e-8 peak=0.9975891",
      "resample id=3 exact=true up=16000:0.0,0.5,1.0,1.0 zero=params wrap=params huge=params up44=44100:16",
      "concat=0.25,0.5,-0.25 rate=8000 mm=rates ch=params",
      "tone ident=true drift=2.4492937051703357e-16 0.0 pk=1.0 sq=1.0 1.0 1.0 -1.0 range=saw=-1.0 0.0 tripeak=1.0 nyq=params",
      "adsr=0.0 0.5 0.5 0.0 over=params",
      "adsrrel head=0.0 pre=0.5 tail=0.0",
      "effects sc=0.24491866 -0.7615942 len=9 taps=1.0 0.5 0.25 0.125 0.0625 rest=true zero=params",
      "bridge wav rate=8000 ch=1 worst=3.0517578125e-5 ok=true spec bins=128 peak=16 mag=63.999999452343324 odd=params",
      // The i32 lane twin, direct: the scale rides the f32 grid (2^31-1
      // rounds to 2^31 in f32) and the truncation saturates at the i32
      // bounds — +1.0 answers i32 MAX, -1.0 i32 MIN (the asymmetric PCM
      // lane), 0.5 the f32-grid midpoint, the clamps past ±1 the same
      // bounds; the empty clip is an EmptyBuffer.
      "lane-run lane=2147483647,1073741824,-2147483648,2147483647,-2147483648 empty=empty",
      "errors empty rates params params params params params params empty params params params",
      "",
    ]);
    // JS recomputation of the pinned numbers: the mix sums and their
    // clamps, the linear fade factors as f32-rounded ratios, the
    // exponential floor, the normalize ratio, the 2:1 resample law, the
    // echo taps as powers of the feedback, the soft-clip tanh edges, and
    // the 16-bit bridge step.
    const mix = [0.25 + 0.25, Math.min(0.5 + 0.75, 1), Math.max(-0.75 + -0.5, -1)];
    assert.deepEqual(mix, [0.5, 1, -1]);
    assert.equal(Math.fround(8 / 15).toString().slice(0, 9), "0.5333333");
    assert.equal(Math.fround(8 / 15) === 0.5333333611488342, true, "fade-in mid factor");
    assert.equal(Math.fround(7 / 15) === 0.46666666865348816, true, "fade-out mid factor");
    assert.equal(Math.fround(Math.exp(Math.log(0.001))) === 0.0010000000474974513, true, "exp floor");
    assert.equal(Math.fround(0.25 / 0.75) === 0.3333333432674408, true, "normalize ratio");
    // resample 8000 -> 16000 over [0, 1]: positions 0, 0.5, 1 and the
    // hold at the end (the next source frame would fall past the end).
    assert.deepEqual([0, Math.fround(0 + (1 - 0) * 0.5), 1, 1].join(","), "0,0.5,1,1");
    // The i32-wrap guard: 3 frames at rate 1 -> 1431655766 is 4294967298
    // frames of true output (2^32 + 2 — an unguarded cast would wrap
    // it to +2 frames), and the exact 2^31 boundary refuses too, while
    // 3 frames at 8000 -> 44100 is a legal 16-frame upscale.
    assert.equal(3 * 1431655766, 4294967298);
    assert.equal((4294967298) & 0xffffffff, 2, "the cast must not wrap");
    assert.equal(2 * 1073741824 > 2147483647, true);
    assert.equal(Math.floor((3 * 44100) / 8000), 16);
    // echo: one impulse, delay 2, feedback 0.5 — taps at 2/4/6/8 carry
    // 0.5^1..0.5^4, length 1 + 4 * 2 = 9.
    assert.deepEqual([1, 0.5, 0.25, 0.125, 0.0625].join(","), "1,0.5,0.25,0.125,0.0625");
    assert.equal(1 + 4 * 2, 9);
    assert.equal(Math.fround(Math.tanh(0.25)) === 0.24491865932941437, true, "soft clip low");
    assert.equal(Math.fround(Math.tanh(-1)) === -0.7615941762924194, true, "soft clip edge");
    assert.equal(Math.fround(20 * Math.log10(0.5)) === -6.020599842071533, true, "dbfs half");
    // 16-bit stores the top bits: the worst round-trip deviation is
    // exactly half a 16-bit step (2^-15).
    assert.equal(2 ** -15, 0.000030517578125);
    // The spectrum's peak bin: 1000 Hz over 128 frames at 8000 Hz lands
    // on bin 16 with magnitude N/2 = 64.
    assert.equal((1000 * 128) / 8000, 16);
    assert.equal(128 / 2, 64);
  });
});

gatedDescribe("audio/dsp at scale", () => {
  it("runs the transform at n = 65536 and confirms Parseval independently", async () => {
    const out = await driverLines("dsp_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 4);
    // Line 1: the seeded transform's Parseval/round-trip line. The dev and
    // rel values are pinned exactly (the unit is deterministic); the JS
    // twin recomputes the identity from its own transform and its rel must
    // land in the same 1e-9 window.
    const m = /^scale roundtrip=true dev=(\S+) parseval=true rel=(\S+)$/.exec(lines[0]);
    assert.ok(m !== null, `scale line malformed: ${lines[0]}`);
    assert.ok(Math.abs(Number(m[2])) < 1e-9, "rho's Parseval rel within 1e-9");
    {
      const n = 65536;
      let seed = 987654321;
      const sigRe = new Float64Array(n);
      const sigIm = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) | 0;
        sigRe[i] = ((seed >> 8) & 0xffff) / 32768 - 1;
      }
      let timeSum = 0;
      for (let i = 0; i < n; i++) timeSum += sigRe[i] * sigRe[i];
      // The independent Cooley-Tukey (Math trig, same stride-per-stage law).
      let j = 0;
      for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = sigRe[i]; sigRe[i] = sigRe[j]; sigRe[j] = tr;
          const ti = sigIm[i]; sigIm[i] = sigIm[j]; sigIm[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const stride = n / len, halfLen = len / 2;
        for (let start = 0; start < n; start += len) {
          for (let k = 0; k < halfLen; k++) {
            const ang = (-2 * Math.PI / n) * (k * stride);
            const wr = Math.cos(ang), wi = Math.sin(ang);
            const a = start + k, b = a + halfLen;
            const tr = sigRe[b] * wr - sigIm[b] * wi;
            const ti = sigRe[b] * wi + sigIm[b] * wr;
            sigRe[b] = sigRe[a] - tr;
            sigIm[b] = sigIm[a] - ti;
            sigRe[a] += tr;
            sigIm[a] += ti;
          }
        }
      }
      let specSum = 0;
      for (let i = 0; i < n; i++) specSum += sigRe[i] * sigRe[i] + sigIm[i] * sigIm[i];
      const jsRel = (specSum / n - timeSum) / timeSum;
      assert.ok(Math.abs(jsRel) < 1e-9, "the JS twin's own Parseval rel within 1e-9");
    }
    // Line 2: the bin-centered sine keeps its peak law at 64x the api
    // driver's size: bin 1024, mirror 64512, magnitude exactly n/2.
    assert.equal(lines[1], "sine peak=1024 mirror=64512 mag=32768.0 off=true");
    // Lines 3: the size laws refuse before touching anything at scale.
    assert.equal(lines[2], "err: length must be a power of two untouched=true err: re and im lengths differ untouched=true");
  });
});

gatedDescribe("audio/video at scale", () => {
  it("runs a synthesized 60-frame clip through the reader and the motion analysis", async () => {
    const out = await driverLines("video_scale_api.rho");
    // The twin replays the plane math exactly: a 64x48 base-16 plane with
    // a 4x8 bar of 235 walking 5 columns per frame (wrapping, so late
    // frames carry a clipped bar), chroma constant 128.
    const W = 64, H = 48, F = 60;
    const planes = [];
    for (let f = 0; f < F; f++) {
      const barCol = (f * 5) % 64;
      const p = Buffer.alloc(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          p[y * W + x] = x >= barCol && x < barCol + 4 && y < 8 ? 235 : 16;
        }
      }
      planes.push(p);
    }
    const meanOf = (p) => {
      let s = 0;
      for (const v of p) s += v;
      return s / p.length;
    };
    let total = 0;
    for (let f = 0; f + 1 < F; f++) {
      const a = planes[f], b = planes[f + 1];
      let acc = 0;
      for (let i = 0; i < W * H; i++) {
        const d = a[i] - b[i];
        acc += d < 0 ? -d : d;
      }
      total += acc / (W * H);
    }
    assert.deepEqual(out.split("\n"), [
      "ok 64x48 25:1 mono=false prog=true frames=60",
      `y0 len=${W * H} mean=${String(meanOf(planes[0]))}`,
      `y59 len=${W * H} mean=${String(meanOf(planes[59]))}`,
      `u30 len=${Math.ceil(W / 2) * Math.ceil(H / 2)} mean=128.0`,
      `score=${String(total / (F - 1))}`,
      "",
    ]);
  });
});

// ---------------------------------------------------------------- audio --
//
// audio/audio at scale: the four large-input rows the api driver's
// hand-written clips cannot reach — the 8000 -> 44100 resample over one
// second (every blend recomputed from the f64 position math, f32 on
// store), the echo's tap indexing across the 2^20 frame boundary, the
// ADSR envelope over 100k frames, and the spectrum at 2^16 through
// audio's f32 lane (the twin re-runs an independent transform).

gatedDescribe("audio/audio at scale", () => {
  it("resamples one second 8000 -> 44100, walks the echo taps across 2^20, shapes 100k frames, and transforms 2^16", async () => {
    const out = await driverLines("audio_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 6);
    // One second of the seeded LCG signal, f32-exact.
    let seed = 987654321;
    const xs = new Float32Array(8000);
    for (let i = 0; i < 8000; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) | 0;
      xs[i] = Math.fround(((seed >> 8) & 0xffff) / 32768 - 1);
    }
    let genSum = 0;
    for (const v of xs) genSum += v;
    // The resample twin: pos = k * 8000 / 44100 in f64, the blend in f64,
    // one f32 rounding on store, the hold when the next frame would pass
    // the end — bit for bit, so the sums and every spelling agree.
    const rs = new Float32Array(44100);
    for (let k = 0; k < 44100; k++) {
      const pos = (k * 8000) / 44100;
      const i0 = Math.trunc(pos);
      if (i0 >= 7999) {
        rs[k] = xs[7999];
      } else {
        const frac = pos - i0;
        rs[k] = Math.fround(xs[i0] + (xs[i0 + 1] - xs[i0]) * frac);
      }
    }
    let rsSum = 0;
    for (const v of rs) rsSum += v;
    assert.deepEqual(lines.slice(0, 2), [
      `gen n=8000 sum=${String(genSum)} head=${[...xs.slice(0, 8)].map(f32str).join(",")}`,
      `rs rate=44100 n=44100 sum=${String(rsSum)} head=${[...rs.slice(0, 8)].map(f32str).join(",")}`,
    ]);
    // The echo taps: one impulse, delay 2^18, feedback 0.5 — taps at
    // 0, 2^18, 2^19, 3 * 2^18 and exactly 2^20 carry fb^0..fb^4, the
    // output runs 2^21 frames, and everything else stays silent
    // (including the last frame — the final input frame is 0).
    assert.equal(1048576 + 4 * 262144, 2097152);
    assert.equal(1048575 + 4 * 262144, 2097151);
    assert.deepEqual(lines[2], "echo n=2097152 taps=1.0 0.5 0.25 0.125 0.0625 last=0.0 silent=true");
    // The ADSR pins: segments of exactly 10000/10000/20000 frames over
    // 100000. Every value is the f32 rounding of the documented factor —
    // the twin recomputes each seam from the same formula.
    const froundPins = [
      0 / 10000, // frame 0: exactly silent
      Math.fround(1 / 10000), // first attack step
      Math.fround(9999 / 10000), // last attack frame
      1 + (0.25 - 1) * (0 / 10000), // first decay frame rides 1
      Math.fround(1 + (0.25 - 1) * (9999 / 10000)), // last decay frame
      0.25, // mid-sustain
      Math.fround(0.25 * (19999 / 19999)), // first release frame re-lands on sustain
      Math.fround(0.25 * (0 / 19999)), // final frame: exactly silent
    ];
    assert.equal(lines[3], `adsr n=100000 pins=${froundPins.map(f32str).join(" ")}`);
    // The spectrum: the twin rebuilds the f32 sine (audio.sine's law,
    // twoPi = 2 * acos(-1)) and re-runs an independent Cooley-Tukey. The
    // exact mag string above is rho's own f64; the twin must land within
    // a tiny relative bound of it, put the two top bins at 1024 and its
    // mirror 64512, and keep them within 1e-9 of each other.
    {
      const n = 65536;
      const twoPi = 2 * Math.acos(-1);
      const re = new Float64Array(n);
      const im = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        re[k] = Math.fround(Math.sin((twoPi * 1024 * k) / 65536));
      }
      let j = 0;
      for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = re[i]; re[i] = re[j]; re[j] = tr;
          const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const stride = n / len, halfLen = len / 2;
        for (let start = 0; start < n; start += len) {
          for (let k = 0; k < halfLen; k++) {
            const ang = (-twoPi / n) * (k * stride);
            const wr = Math.cos(ang), wi = Math.sin(ang);
            const a = start + k, b = a + halfLen;
            const tr = re[b] * wr - im[b] * wi;
            const ti = re[b] * wi + im[b] * wr;
            re[b] = re[a] - tr;
            im[b] = im[a] - ti;
            re[a] += tr;
            im[a] += ti;
          }
        }
      }
      const m = [...Array(n)].map((_, k) => Math.hypot(re[k], im[k]));
      let best = 0, bestV = -1;
      for (let k = 0; k < n; k++) {
        if (m[k] > bestV) { bestV = m[k]; best = k; }
      }
      assert.equal(lines[4], "spec bins=65536 peak=64512 mirror=1024 mag=32767.99974372074");
      assert.ok(best === 1024 || best === 64512, `twin peak bin ${best}`);
      assert.ok(Math.abs(bestV - 32767.99974372074) / 32768 < 1e-6, "twin magnitude");
      assert.ok(Math.abs(m[1024] - m[64512]) / 32768 < 1e-9, "mirror bins agree");
    }
  });
});

gatedDescribe("std/clock + std/bench", () => {
  it("pins the clock laws (monotonic order, wall floor, RFC stamp vectors) and the bench stats' ordering, leak-free", async () => {
    // Every line is a boolean law or an argument-derived number: the host
    // clock supplies the measured spans, never an expected value, so the
    // whole run stays deterministic on any (loaded or quiet) machine. The
    // machine-dependent lines' invariants, for flake triage: the monotone
    // laws are non-negative (ties legal — a quantized tick cannot
    // false-fire them), "elapsed > 0.0" rides busy(50000)'s real-work span
    // (tens of microseconds against a sub-microsecond host tick; load only
    // lengthens it), and the bench orderings are exact consequences of
    // sorting non-negative samples. The leg's one historical flake was
    // std/time.isNegative's sign bug firing through "since nonnegative"
    // on a loaded run's [1ms, 1s) span — the line caught the std bug; the
    // clock was never the suspect.
    const out = await driverLines("clock_api.rho", true);
    assert.deepEqual(out.split("\n"), [
      "mono ordered: true",
      "mono antisymmetric: true",
      "mono elapsed positive: true sum=1249975000",
      "mono monotone 500: true",
      "duration of 1500ms: 1 500000000",
      "duration of -1500ms: -2 500000000",
      "duration of 0.5ms: 0 0",
      "instant timeline independent: true",
      "since nonnegative: true",
      "wall floor: true",
      "wall seconds floor: true",
      "wall rfc shape: true",
      "wall rfc epoch: 1970-01-01T00:00:00Z",
      "wall rfc negative: 1969-12-31T23:59:59.500Z",
      "bench counts: 5 42",
      "bench name kept: true",
      "bench stats ordered: true",
      "bench nsop ordered: true",
      "bench clamp one: 1 1",
      "bench nsop exact: 31250.0 37500.0",
      "sum: batches=5 iters=40 min=1.25ms median=1.5ms",
      "sat nan=0 0 inf=9223372036854775 807000000 neginf=-9223372036854776 192000000",
      "sat negfrac=0 0 negzero=0 0 huge=1000000000000000 0",
      "rfc m1=1969-12-31T23:59:59.999Z m1000=1969-12-31T23:59:59Z m1001=1969-12-31T23:59:58.999Z",
      "rfc p999=1970-01-01T00:00:00.999Z p1000=1970-01-01T00:00:01Z",
      "rfc y2k=1999-12-31T23:59:59.999Z y2k1=2000-01-01T00:00:00Z",
      "rfc leap=2024-02-29T23:59:59.999Z",
      "sleep floor: true",
      "sleep negative ok: true",
      "",
    ]);
    // The wait's floor, recomputed where the pin's own tolerance sits: the
    // two sleep lines are lower-bound laws (the host's wait runs the span,
    // load only lengthens a measured span), and the runner binds the poll
    // tier's wait the way the process host does — a page would refuse the
    // module by name instead (the compiler suite pins that refusal).
    // The saturation law recomputed from the f64-to-i64 cast: NaN casts
    // to 0, the infinities to the i64 extremes, and ofMillis splits by
    // FLOOR seconds — the i64 maximum is 9223372036854775 s + 807000000
    // ns, while the minimum floors to -9223372036854776 s with a
    // POSITIVE 192000000 ns remainder (the canonical sign law).
    const maxMs = 9223372036854775807n;
    assert.equal(maxMs / 1000n, 9223372036854775n, "i64 max floor seconds");
    assert.equal(maxMs % 1000n, 807n, "i64 max remainder ms");
    const minMs = -9223372036854775808n;
    const floorDiv = (a, b) => {
      let q = a / b;
      if (a % b !== 0n && (a < 0n) !== (b < 0n)) q -= 1n;
      return q;
    };
    assert.equal(floorDiv(minMs, 1000n), -9223372036854776n, "i64 min floor seconds");
    assert.equal(minMs - floorDiv(minMs, 1000n) * 1000n, 192n, "i64 min positive remainder ms");
    // The edge stamps recomputed against the host Date (the same civil
    // conversion std/time does): the epoch seam lands on .999 backward
    // and the whole second at -1000, y2k rolls the date at .999, and
    // the leap day renders its own date.
    const stampOf = (ms) => {
      const secs = Math.floor(ms / 1000);
      const frac = ms - secs * 1000;
      const iso = new Date(secs * 1000).toISOString().slice(0, 19);
      return frac !== 0 ? `${iso}.${String(frac).padStart(3, "0")}Z` : `${iso}Z`;
    };
    assert.equal(stampOf(-1), "1969-12-31T23:59:59.999Z", "-1ms stamp");
    assert.equal(stampOf(-1000), "1969-12-31T23:59:59Z", "-1000ms stamp");
    assert.equal(stampOf(999), "1970-01-01T00:00:00.999Z", "+999ms stamp");
    assert.equal(stampOf(946684799999), "1999-12-31T23:59:59.999Z", "y2k seam");
    assert.equal(stampOf(1709251199999), "2024-02-29T23:59:59.999Z", "leap day");
  });

  it("a clock-reading module declares exactly the rho_clock externs its shape reaches, and the default group binds them", async () => {
    // The import section is the purity story: the externs ride it only when
    // reached, under the (namespace, field) pair the declaring file spells —
    // the std unit's file qualifier included. A wall-seconds-only library
    // reaches wallEpochMs and nothing else, and carries no WASI imports at
    // all.
    const src = [
      'import "std/clock";',
      "",
      "pub fn wallSecondsNow() -> i64 {",
      "  clock.epochSeconds()",
      "}",
      "",
    ].join("\n");
    const project = compileProject(src, {
      path: join(testsDir, "clock_imports.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true);
    const mod = new WebAssembly.Module(project.result.wasm);
    const imports = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function")
      .map((imp) => `${imp.module}.${imp.name}`);
    assert.deepEqual(imports, ["rho_clock.clock.wallEpochMs"], `got ${imports.join(", ")}`);
    // The default group binds it: instantiateRho + rhoClockGroupFor answers
    // on the same sanity floor the driver pins, leak-free.
    const instance = await instantiateRho(project.result.wasm.slice(), () => {}, undefined, {
      imports: rhoClockGroupFor(project.result.wasm),
    });
    const seconds = instance.exports.wallSecondsNow();
    assert.equal(typeof seconds, "bigint");
    assert.ok(seconds > 1577836800n, `wall seconds below the 2020 floor: ${seconds}`);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

// ------------------------------------------------------------- future --
//
// std/future: the timeout race's decision laws under a scripted delivery
// host (future_api.rho) — the operation's Ok wins over the clock's span
// (both turns queued for the same host turn, the operation's first), the
// clock wins a held operation, the operation's Err maps to TimedOut under
// a span only the delivery could beat, the losing delivery's turn is a
// no-op (the decided flag: the late answer prints nothing), and the Timed
// face is plain data both variants match. The clock's async member is
// scripted by the span (short delivers on the next turn, long holds), so
// every decision is a scripted turn order, never a wall reading — the
// spans the driver names are the script, and no timer outlives the run.
gatedDescribe("std/future", () => {
  it("runs the timeout race's decision laws under a scripted delivery host, leak-free", async () => {
    const source = readFileSync(join(testsDir, "future_api.rho"), "utf8");
    const project = compileProject(source, {
      path: join(testsDir, "future_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true, "compile failed");
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    // The string crossing: rho strings cross as (len, bytes) over the abi
    // allocator — the recorded net's helpers in tools/example-harness.mjs,
    // verbatim.
    let instanceRef = null;
    const readString = (ptr) => {
      const view = new DataView(instanceRef.exports.memory.buffer);
      const len = view.getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, len));
    };
    const writeString = (text) => {
      const bytes = new TextEncoder().encode(text);
      const ptr = instanceRef.exports.rho_abi_alloc(bytes.length, 1);
      new DataView(instanceRef.exports.memory.buffer).setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    // The scripted operation per tag: a fast Ok, a held nothing, a fast
    // Err, and a late Ok (a real timer — the one turn the microtask queue
    // cannot order against itself). The held tickets join the end-of-run
    // sweep: every race has decided by then, and the decided flag makes
    // the settling a no-op.
    const opHeld = [];
    const clockHeld = [];
    const op = {
      op: (tagPtr, _ticket, resolve) => {
        const tag = readString(tagPtr);
        if (tag === "op-fast") queueMicrotask(() => resolve(1, writeString("fast")));
        else if (tag === "op-err") queueMicrotask(() => resolve(0));
        else if (tag === "late") setTimeout(() => resolve(1, writeString("slow")), 25);
        else opHeld.push(resolve);
      },
    };
    // The scripted clock: the span IS the script — a short span delivers
    // its Ok on the next turn, a long one holds for the sweep. The group
    // rides rhoClockGroupFor (the qualification law: an extern declared in
    // an imported unit arrives under the qualified field, future.sleepMs
    // here) with the async member overridden in place — the sync pair the
    // module declares stays the default table's.
    const clockGroup = { ...(rhoClockGroupFor(project.result.wasm)?.rho_clock ?? {}) };
    for (const key of Object.keys(clockGroup)) {
      if (key === "sleepMs" || key.endsWith(".sleepMs")) {
        clockGroup[key] = (ms, _ticket, resolve) => {
          if (typeof resolve !== "function") return 0;
          if (ms >= 1000) clockHeld.push(resolve);
          else queueMicrotask(() => resolve(1));
          return 0;
        };
      }
    }
    const stdout = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: { rho_clock: clockGroup, rho_future_op: op }, asyncHosts: true },
    );
    instanceRef = instance;
    const rc = instance.exports.main();
    // The turns: the microtask deliveries land on the first turns, the
    // late one near 25ms; then the sweep settles every held ticket and one
    // more turn lands it — the example harness's end-of-run law.
    for (let turn = 0; turn < 50; turn++) {
      await new Promise((r) => setTimeout(r, 5));
      if (instance.exports.__rho_live_objects() === 0 && turn >= 6) break;
    }
    for (const resolve of opHeld) resolve(0);
    for (const resolve of clockHeld) resolve(0);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(rc === undefined ? 0 : rc, 0, "main answers 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the race must leak nothing");
    // The Timed face's lines print while main runs (they are synchronous);
    // the races' outcome lines print on the deliveries' turns, in the queue
    // order the races were started.
    assert.equal(stdout.text, [
      "ran hello",
      "timed out",
      "op-fast: ran fast",
      "held: timed out",
      "op-err: timed out",
      "late: timed out",
      "",
    ].join("\n"));
  });
});



// ------------------------------------------------- platform libraries --
//
// The platform libraries' std/test drivers: the audio effects (the
// band-limited tones, chorus, convolution reverb, compressor —
// audio_fx_api.rho), the dsp extensions (the RBJ biquad family in full,
// the FFT convolution, the STFT — dsp_filters_api.rho) and the streaming
// block interface (the adapter, the stateful processors, the envelope —
// audio_blocks_api.rho), plus the SIMD twins' bit-exactness pins
// (the FIR — dsp_simd_api.rho, the resampler — audio_simd_api.rho). Each suite judges its own laws by its exit
// code; this leg is their wiring (rc 0, leak-free) and carries the JS
// oracles the coefficients name — the same formulas in TypeScript, held
// to the same doubles.

gatedDescribe("std/audio + std/dsp platform additions (std/tests drivers)", () => {
  for (const name of ["audio_fx_api.rho", "dsp_filters_api.rho", "audio_blocks_api.rho"]) {
    it(`${name}: every check passes, leaks nothing`, async () => {
      const { rc, live } = await suiteDriver(name);
      assert.equal(rc, 0, `${name}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
    });
  }

  for (const name of ["dsp_simd_api.rho", "audio_simd_api.rho"]) {
    it(`${name}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { rc, live, source } = await suiteDriver(name);
      assert.equal(rc, 0, `${name}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(format(source), source, `${name}: test suites must be in canonical format`);
    });
  }

  it("the JS oracle answers the RBJ coefficients the driver pins", () => {
    const PI = Math.acos(-1);
    const w0a = (fs, f0, q) => {
      const w0 = (2.0 * PI * f0) / fs;
      return [w0, Math.sin(w0) / (2.0 * q)];
    };
    const bandPass = (fs, f0, q) => {
      const [w0, al] = w0a(fs, f0, q);
      const cw = Math.cos(w0);
      const a0 = 1.0 + al;
      return { b0: al / a0, b1: 0.0, b2: -al / a0, a1: (-2.0 * cw) / a0, a2: (1.0 - al) / a0 };
    };
    const f = bandPass(48000, 1000, 4);
    assert.equal(f.b0, 0.016053843150391624);
    assert.equal(f.b2, -0.016053843150391624);
    assert.equal(f.a1, -1.9510567221541071);
    assert.equal(f.a2, 0.9678923136992169);
  });

  it("the JS oracle walks the FFT convolution to the direct answer", () => {
    // The direct walk the driver pins the FFT route against (worst
    // 1e-9): the oracle answers the same direct values for the same
    // inputs, and the FFT route's law is the agreement in rho.
    const direct = (a, b) => {
      const out = new Array(a.length + b.length - 1).fill(0);
      for (let i = 0; i < out.length; i++) {
        let acc = 0;
        for (let k = 0; k < a.length; k++) {
          if (i >= k && i - k < b.length) acc += a[k] * b[i - k];
        }
        out[i] = acc;
      }
      return out;
    };
    const a = Array.from({ length: 128 }, (_, i) => ((i * 31) % 97) / 97 - 0.5);
    const b = Array.from({ length: 7 }, (_, k) => (k - 3) * 0.25);
    const out = direct(a, b);
    assert.equal(out.length, 134);
    // Spot cells against the exact sums (the middle cell's full overlap).
    assert.equal(Math.abs(out[10] - a.slice(4, 11).reduce((acc, v, i) => acc + v * b[6 - i], 0)) < 1e-12, true);
  });
});
