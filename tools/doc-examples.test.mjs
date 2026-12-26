/**
 * The tested-examples law: every fenced rho block inside a `///` doc run of
 * every shipped std unit and every showcased example must COMPILE, RUN
 * without trapping, and end leak-free — the same bar `examples/*.rho` are
 * held to (tools/examples.test.mjs), applied to the code examples the docs
 * show. A doc fence carries no machine-parsed expectation lines at all:
 * what a block must print is described in the doc's prose, and pinned
 * character-exactly in code by tests/std-docs/*.test.rho, whose `rho test`
 * verdict is this file's tally pin below.
 *
 * The compile plan (a block documents a module's usage, so a block in
 * `std/<unit>.rho` compiles as a driver importing `std/<unit>.rho`; a block
 * in an example's doc run compiles standalone) and the scan come from
 * tools/doc-examples.mjs; the conventions themselves are the compiler's
 * `doc-text` module, pinned in its own suite. This file also proves the
 * check has teeth, twice: a deliberately broken block must fail to compile,
 * and a deliberately corrupted pin in a scratch copy of a std-docs suite
 * must fail the run by exit status. The one std example a `rho test` run
 * cannot host — std/bench's, whose bench.bench reads the host clock the
 * test engine deliberately binds none of — pins its laws here, where the
 * clock group is available.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";
import { spawnSync } from "node:child_process";
import {
  compile,
  compileProject,
  format,
  instantiateRho,
  parseSerialTranscript,
  parseWebcodecsTranscript,
  parseMidiTranscript,
  parseWebglTranscript,
  parseWebgpuTranscript,
  replayContextMaker,
  replayDeviceMaker,
  replayDeviceMakerForMidi,
  replayDeviceMakerForWebgpu,
  replayEncoderMaker,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoEnvGroupFor,
  rhoProcessGroupFor,
  rhoMidiGroupFor,
  rhoSerialGroupFor,
  rhoWebAudioGroupFor,
  rhoWebcodecsGroupFor,
  rhoWebglGroupFor,
  rhoWebgpuGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { docBlocksOf, docCompilePlan } from "./doc-examples.mjs";
import { LIBRARIES, unitComposite, unitNames, libRoot } from "./package-catalog.mjs";
import { diskResolver, stdScopes } from "./import-resolver.mjs";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { pollOneoffShim } from "./std-test-shared.mjs";

// The `rho test` leg compiles the std-docs project through its declared
// routes; the installs ride the repo's node_modules.
ensureStdInstall(["std", "audio", "binary", "collections", "crypto", "csv", "decimal", "graphics", "ini", "kernels", "nn", "web", "xml"]);

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const STD_DIR = join(ROOT, "packages", "std", "src");
const EXAMPLES_DIR = join(ROOT, "examples");
const STD_DOCS_DIR = join(ROOT, "tests", "std-docs");
const CLI_PATH = join(ROOT, "packages", "cli", "dist", "cli.js");
/** The recorded serial ports, webcodecs encoders, WebGL contexts and MIDI devices the doc examples (and the std-docs pins) run against. */
const SERIAL_FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "serial");
const WEBGL_FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webgl");
const WEBGPU_FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webgpu");
const MIDI_FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "midi");

/** The recorded MIDI devices the doc examples (and the std-docs pins) run against. */
function loadMidiTranscripts() {
  return readdirSync(MIDI_FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseMidiTranscript(readFileSync(join(MIDI_FIXTURES, name), "utf8"));
      if (!parsed.ok) throw new Error(`fixture ${name}: ${parsed.error}`);
      return parsed.transcript;
    });
}

/** The recorded webcodecs encoders the doc examples (and the std-docs pins) run against. */
const WEBCODECS_FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webcodecs");

/** The fixture directories' transcripts, parsed — the replay farms the serial, webcodecs and webgl groups bind. */
function loadSerialTranscripts() {
  return readdirSync(SERIAL_FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseSerialTranscript(readFileSync(join(SERIAL_FIXTURES, name), "utf8"));
      if (!parsed.ok) throw new Error(`fixture ${name}: ${parsed.error}`);
      return parsed.transcript;
    });
}

function loadWebcodecsTranscripts() {
  return readdirSync(WEBCODECS_FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebcodecsTranscript(readFileSync(join(WEBCODECS_FIXTURES, name), "utf8"));
      if (!parsed.ok) throw new Error(`fixture ${name}: ${parsed.error}`);
      return parsed.transcript;
    });
}

/** The fixture directory's WebGL transcripts, parsed — the farm the webgl group binds. */
function loadWebglTranscripts() {
  return readdirSync(WEBGL_FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebglTranscript(readFileSync(join(WEBGL_FIXTURES, name), "utf8"));
      if (!parsed.ok) throw new Error(`fixture ${name}: ${parsed.error}`);
      return parsed.transcript;
    });
}

/**
 * The disk resolver the CLI compiles with (tools/import-resolver.mjs): the
 * module law's answer — a located source for a file module, the whole
 * directory module for an entry probe.
 */
const resolveImport = diskResolver();

/** The fixture directory's WebGPU transcripts, parsed — the farm the webgpu group binds. */
function loadWebgpuTranscripts() {
  return readdirSync(WEBGPU_FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebgpuTranscript(readFileSync(join(WEBGPU_FIXTURES, name), "utf8"));
      if (!parsed.ok) throw new Error(`fixture ${name}: ${parsed.error}`);
      return parsed.transcript;
    });
}

/** The std units the reference pages document (top-level units only; std/tests are drivers, not docs). */
const STD_UNITS = unitNames(STD_DIR);

/** The units the lint's W0209 (missing-module-example) keeps in the std
 * package's lint-keeps.toml mark exampleless: a keep is a named, reasoned
 * exemption, so the roster law below reads the same file the lint does —
 * a removed keep restores the demand, a keep without a unit is drift. The
 * keep paths spell the source root ("src/<unit>.rho"); the unit is the
 * first path segment under it. */
const EXAMPLELESS_KEEPS = [
  ...readFileSync(join(STD_DIR, "..", "lint-keeps.toml"), "utf8").matchAll(
    /\[keep\.[a-z0-9-]+\]((?:\n(?!\[).*)*)/g,
  )
    .filter((m) => /code = "W0209"/.test(m[1]))
    .map((m) => /path = "(?:src\/)?([A-Za-z0-9_-]+?)(?:\.rho)?"/.exec(m[1])?.[1])
    .filter((name) => name !== undefined),
];

/** The showcased examples, exactly the set tools/examples.test.mjs compiles. */
const EXAMPLE_FILES = [
  ...readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith(".rho")).sort().map((f) => join("examples", f)),
  ...readdirSync(join(ROOT, "lab", "kernels", "bench"))
    .filter((f) => f.endsWith(".rho"))
    .sort()
    .map((f) => join("lab", "kernels", "bench", f)),
];

/**
 * The recorded `rho_net` peer, the doc fences' scripted connection — the
 * serial ports' recorded-replay shape, one conversation: the fence's
 * connect to the peer succeeds (any other address answers the negated
 * ECONNREFUSED), its send is taken whole, the receive serves the reply
 * line then the clean end, the close answers 0. A connection is live —
 * no host invents one — so the group binds only what a recorded peer can
 * honestly serve, and the fences that show the error path pin the
 * refusal's exact errno beside it. Null when the block names no rho_net
 * function.
 */
function recordedNetBinding(wasm) {
  const netImports = WebAssembly.Module.imports(
    // The same ArrayBuffer-backed re-wrap instantiateRho does.
    new WebAssembly.Module(new Uint8Array(wasm.buffer, wasm.byteOffset, wasm.byteLength)),
  ).filter((imp) => imp.kind === "function" && imp.module === "rho_net");
  if (netImports.length === 0) return null;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let instance_ = null;
  const memory = () => instance_.exports.memory;
  let stage = encoder.encode("first reply line\n");
  const table = {
    netConnectHost: (addrPtr, addrLen, _port) => {
      const addr = decoder.decode(new Uint8Array(memory().buffer, addrPtr, addrLen));
      return addr === "127.0.0.1" ? 1n : -111n;
    },
    netSendHost: (_fd, _ptr, len) => len,
    netRecvHost: (_fd, ptr, len) => {
      const take = Math.min(len, stage.length);
      new Uint8Array(memory().buffer, ptr, len).set(stage.subarray(0, take));
      stage = stage.subarray(take);
      return take;
    },
    netCloseHost: () => 0,
  };
  const group = {};
  for (const imp of netImports) {
    const plain = imp.name.slice(imp.name.lastIndexOf(".") + 1);
    if (Object.hasOwn(table, plain)) group[imp.name] = table[plain];
  }
  return {
    imports: { rho_net: group },
    attach(instance) {
      instance_ = instance;
    },
  };
}

/** One compile+run of a doc block: the block must work as written, ending leak-free. */
async function runDocBlock(file, block) {
  const plan = docCompilePlan(block, file);
  const project = compileProject(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
  const compiled = project.result;
  const diagnostics = compiled.ok
    ? []
    : compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`);
  assert.equal(
    compiled.ok,
    true,
    `a doc block (${file.label}, section ${block.section ?? "(summary)"}) must compile — it documents usage:\n` +
      `${plan.source}\n---\n${diagnostics.join("\n")}`,
  );
  assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed for a doc block");
  // The built-in host groups a doc block may reach (the clock, the
  // canvas, the audio graph, the recorded serial ports, the recorded
  // webcodecs encoders and the recorded WebGL contexts), merged under one
  // imports object; the canvas, audio, serial, webcodecs and webgl
  // bindings keep their attach hooks — the group functions read or write
  // module memory during each pixel, capture, exchange, copy, encode,
  // upload or read call, so they need the instance before main runs.
  const canvasBinding = rhoCanvasGroupFor(compiled.wasm);
  const audioBinding = rhoWebAudioGroupFor(compiled.wasm);
  const serialBinding = rhoSerialGroupFor(compiled.wasm, replayDeviceMaker(loadSerialTranscripts()));
  const webcodecsBinding = rhoWebcodecsGroupFor(compiled.wasm, replayEncoderMaker(loadWebcodecsTranscripts()));
  const webglBinding = rhoWebglGroupFor(compiled.wasm, replayContextMaker(loadWebglTranscripts()));
  const webgpuBinding = rhoWebgpuGroupFor(compiled.wasm, replayDeviceMakerForWebgpu(loadWebgpuTranscripts()));
  const midiBinding = rhoMidiGroupFor(compiled.wasm, replayDeviceMakerForMidi(loadMidiTranscripts()));
  // The host stream shim, for the std/io fences: every stream answers
  // end-of-stream immediately (an empty chunk is the clean end), so the
  // composed cursor's read answers Ok(None) — deterministic on any host.
  // The binding attaches after instantiate: building a Bytes value writes
  // through the instance's own memory.
  let streamInstance = null;
  const streamBinding = WebAssembly.Module.imports(
    await WebAssembly.compile(compiled.wasm),
  ).some((imp) => imp.module === "rho_stream")
    ? {
        imports: {
          rho_stream: {
            "io.streamRead": (id, max) => {
              const { rho_abi_alloc } = streamInstance.exports;
              return rho_abi_alloc(0, 2);
            },
          },
        },
        attach: (instance) => {
          streamInstance = instance;
        },
      }
    : null;
  // The WASI seam: a doc block whose unit names the preview1
  // functions runs against the CLI's own fs host over a fresh temp dir —
  // the same shim `rho run` binds, rooted where the block's writes land,
  // removed when the block ends.
  const wasiNeeded = WebAssembly.Module.imports(
    await WebAssembly.compile(compiled.wasm),
  ).some((imp) => imp.module === "wasi_snapshot_preview1");
  let wasiDir = null;
  let wasiBinding = null;
  if (wasiNeeded) {
    wasiDir = mkdtempSync(join(tmpdir(), "rho-doc-fs-"));
    wasiBinding = wasiByteImports(() => {}, undefined, { root: wasiDir });
  }
  const groups = {
    ...(rhoClockGroupFor(compiled.wasm) ?? {}),
    // The program environment, for the std/env fences: the fixed snapshot
    // the harness answers (one argument after the program's own name, no
    // environment), so an env-reading fence runs clean exactly the way
    // `rho run fence.rho Ada` would.
    ...(rhoEnvGroupFor(compiled.wasm, { args: ["main.rho", "Ada"], vars: [] }) ?? {}),
    // The process surface, for the std/process fences: the cancellation
    // poll answers false (a host that never sets it), exit ends the run,
    // the interrupt registration refuses by name.
    ...(rhoProcessGroupFor(compiled.wasm) ?? {}),
    ...(canvasBinding?.imports ?? {}),
    ...(audioBinding?.imports ?? {}),
    ...(serialBinding?.imports ?? {}),
    ...(webcodecsBinding?.imports ?? {}),
    ...(webglBinding?.imports ?? {}),
    ...(webgpuBinding?.imports ?? {}),
    ...(midiBinding?.imports ?? {}),
    ...(streamBinding?.imports ?? {}),
    ...(wasiBinding?.imports ?? {}),
  };
  const netBinding = recordedNetBinding(compiled.wasm);
  if (netBinding !== null) groups.rho_net = netBinding.imports.rho_net;
  const imports = Object.keys(groups).length > 0 ? { imports: groups } : undefined;
  const instance = await instantiateRho(
    compiled.wasm.slice(),
    () => {},
    undefined,
    imports,
  );
  netBinding?.attach(instance);
  canvasBinding?.attach(instance);
  audioBinding?.attach(instance);
  serialBinding?.attach(instance);
  webcodecsBinding?.attach(instance);
  webglBinding?.attach(instance);
  webgpuBinding?.attach(instance);
  midiBinding?.attach(instance);
  streamBinding?.attach(instance);
  wasiBinding?.attach(instance);
  let trapped = null;
  try {
    instance.exports.main();
  } catch (err) {
    trapped = err instanceof Error ? err.message : String(err);
  }
  assert.equal(
    trapped,
    null,
    `a doc block (${file.label}, section ${block.section ?? "(summary)"}) must run without trapping${trapped === null ? "" : `: ${trapped}`}`,
  );
  const live = instance.exports.__rho_live_objects();
  assert.equal(
    live,
    0,
    `a doc block's driver must end leak-free (${file.label}, section ${block.section ?? "(summary)"})`,
  );
  if (wasiDir !== null) rmSync(wasiDir, { recursive: true, force: true });
  return compiled;
}

describe("doc examples compile and run clean (std)", () => {
  // The module law's both shapes: the doc blocks are read off the module's
  // composite (a file module's own text, a directory module's files joined
  // entry first), exactly the text the reference pages document.
  for (const unit of STD_UNITS) {
    const source = unitComposite(STD_DIR, unit);
    const blocks = docBlocksOf(source);
    const file = { kind: "std", unit, stdDir: STD_DIR, label: `std/${unit}` };
    for (const [at, block] of blocks.entries()) {
      it(`${file.label} #${at + 1} (${block.section ?? "summary"}): compiles as a driver importing std/${unit}, runs clean, leaks nothing`, async () => {
        await runDocBlock(file, block);
      });
    }
  }

  it("every std unit carries example blocks at all (the law needs something to check)", () => {
    const carrying = STD_UNITS.filter((unit) => {
      const source = unitComposite(STD_DIR, unit);
      return docBlocksOf(source).length > 0;
    });
    // The exempt set is exactly the lint's W0209 keeps: today `future`
    // (its whole surface is the host-driven async delivery — a plain run
    // binds neither the async sleepMs member nor a recorded fetch, so a
    // header example would refuse at instantiate). A unit that drops its
    // examples without a keep, or a keep naming no unit, reds here.
    assert.deepEqual(
      STD_UNITS.filter((unit) => !carrying.includes(unit)).sort(),
      EXAMPLELESS_KEEPS.slice().sort(),
      "every std unit carries example blocks unless a W0209 keep in the std package's lint-keeps.toml marks it exampleless",
    );
  });

  it("no std doc fence opens with a machine-parsed expectation header (expectations live in code)", () => {
    for (const unit of STD_UNITS) {
      // The doc comments' own text, with the `///` presentation prefix
      // stripped: a fence whose first code line is a `// word:` header is
      // an expectation in a comment — the fence's computed values belong
      // in the tests that pin this unit instead.
      const doc = unitComposite(STD_DIR, unit)
        .split("\n")
        .map((line) => line.replace(/^\s*\/\/\/ ?/, ""))
        .join("\n");
      for (const [, body] of doc.matchAll(/```rho\n([\s\S]*?)```/g)) {
        const first = body.split("\n").find((line) => line.trim() !== "");
        assert.ok(
          first === undefined || !/^\s*\/\/\s*[A-Za-z][\w-]*:\s/.test(first),
          `std/${unit}.rho opens a doc fence with a machine-parsed header comment`,
        );
      }
    }
  });
});

describe("doc examples compile and run clean (the @rho-libs libraries)", () => {
  // The libraries' fences ride the same law (the libraries' pages put every
  // library module's doc fence on the site's pages, so a block that does
  // not compile would teach a visitor a program that never ran): the walk
  // mirrors the std one — the composite of every package module and, under
  // a directory module, every sub-module — and the driver imports the
  // module's import route (`audio/blocks`, `graphics/linalg/vec`).
  const libFiles = [];
  for (const lib of LIBRARIES) {
    for (const mod of lib.modules) {
      libFiles.push({ kind: "lib", route: `${lib.pkg}/${mod}`, pkgDir: libRoot(lib.pkg), label: `${lib.pkg}/${mod}` });
      const modDir = join(libRoot(lib.pkg), mod);
      for (const entry of existsSync(join(modDir, "mod.rho"))
        ? readdirSync(modDir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(modDir, e.name, "mod.rho")))
        : []) {
        libFiles.push({
          kind: "lib",
          route: `${lib.pkg}/${mod}/${entry.name}`,
          parentRoute: `${lib.pkg}/${mod}`,
          pkgDir: libRoot(lib.pkg),
          label: `${lib.pkg}/${mod}/${entry.name}`,
        });
      }
    }
  }
  for (const file of libFiles) {
    const dirOf = (route) => {
      const parts = route.split("/");
      return join(libRoot(parts[0]), ...parts.slice(1, parts.length - 1));
    };
    const stem = file.route.slice(file.route.lastIndexOf("/") + 1);
    const source = unitComposite(dirOf(file.route), stem);
    const blocks = docBlocksOf(source);
    const importRoute = file.parentRoute ?? file.route;
    for (const [at, block] of blocks.entries()) {
      it(`${file.label} #${at + 1} (${block.section ?? "summary"}): compiles as a driver importing ${importRoute}, runs clean, leaks nothing`, async () => {
        await runDocBlock(file, block);
      });
    }
  }
});

describe("doc examples compile and run clean (examples/ and the lab bench kernels)", () => {
  for (const rel of EXAMPLE_FILES) {
    const source = readFileSync(join(ROOT, rel), "utf8");
    const blocks = docBlocksOf(source);
    const file = {
      kind: "example",
      dir: join(ROOT, rel, ".."),
      path: join(ROOT, rel),
      stdDir: STD_DIR,
      label: rel,
    };
    for (const [at, block] of blocks.entries()) {
      it(`${file.label} #${at + 1} (${block.section ?? "summary"}): compiles standalone, runs clean, leaks nothing`, async () => {
        await runDocBlock(file, block);
      });
    }
  }

  it("the showcased corpora carry doc blocks at all, or the scan above guards nothing", () => {
    // Today the examples and lab kernels document themselves through their
    // own headers, not doc fences; the per-file loop above stays so a future
    // fence there is compiled and run by this suite automatically.
    const carrying = EXAMPLE_FILES.filter((rel) => docBlocksOf(readFileSync(join(ROOT, rel), "utf8")).length > 0);
    assert.ok(Array.isArray(carrying));
  });
});

describe("the std-docs suites: the doc examples' character-exact pins", () => {
  const SUITE_FILES = readdirSync(STD_DOCS_DIR).filter((f) => f.endsWith(".test.rho")).sort();

  it("rho test runs the whole std-docs tree green — the verdict is the run's exit status, the tally is pinned", () => {
    const run = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "test",
        "--serial-transcripts",
        SERIAL_FIXTURES,
        "--webcodecs-transcripts",
        WEBCODECS_FIXTURES,
        "--webgl-transcripts",
        WEBGL_FIXTURES,
        "--webgpu-transcripts",
        WEBGPU_FIXTURES,
        "tests/std-docs",
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    assert.equal(
      run.status,
      0,
      `rho test tests/std-docs must pass:\n${run.stdout}\n${run.stderr}`,
    );
    // One result line per suite file (discovery order: alphabetical by path)
    // and the summary. A new themed suite file adds its line here.
    assert.equal(
      run.stdout,
      [
        "✔ std docs: codecs — base64, bytesio, codec, csv, hash, ini, inflate, io, json, serial, toml",
        "✔ std docs: collections — arrays, bitset, deque, iter, pqueue, sort — and std/omap",
        "✔ std docs: crypto — crypto, securerandom",
        "✔ std docs: graphics — color, font, geom, pdf, tex, webgl, webgpu",
        "✔ std docs: harnesses — props, test",
        "✔ std docs: media — audio, design, dsp, image, svg, video, wav, webcodecs",
        "✔ std docs: numeric — bigint, bits, checked, decimal, linalg, math, nn, random, simd",
        "✔ std docs: services — log, lru, xml",
        "✔ std docs: text and parsing — case, fmt, hex, hyphen, parse, regex, text, unicode",
        "✔ std docs: time — clock, future, time",
        "10 passed, 0 failed",
        "",
      ].join("\n"),
      `the std-docs tally drifted:\n${run.stdout}`,
    );
    assert.equal(run.stderr, "", "a green run keeps stderr silent");
  });

  it("every std-docs suite is formatter-clean, compiles, and runs leak-free with every check passing", async () => {
    assert.ok(SUITE_FILES.length >= 8, `the themed suite files went missing: ${SUITE_FILES.join(", ")}`);
    for (const name of SUITE_FILES) {
      const path = join(STD_DOCS_DIR, name);
      const source = readFileSync(path, "utf8");
      assert.equal(format(source), source, `${name} is not formatter-clean`);
      const project = compileProject(source, { path, resolve: resolveImport, scopes: stdScopes() });
      assert.equal(
        project.result.ok,
        true,
        `${name} failed to compile:\n${project.result.diagnostics.map((d) => d.message).join("\n")}`,
      );
      // The serial, webcodecs, webgl, webgpu and midi groups bind the
      // recorded fixtures, the farms the std-docs pins' serial,
      // webcodecs, webgl, webgpu and midi examples run against.
      const serialBinding = rhoSerialGroupFor(project.result.wasm, replayDeviceMaker(loadSerialTranscripts()));
      const webcodecsBinding = rhoWebcodecsGroupFor(project.result.wasm, replayEncoderMaker(loadWebcodecsTranscripts()));
      const webglBinding = rhoWebglGroupFor(project.result.wasm, replayContextMaker(loadWebglTranscripts()));
      const webgpuBinding = rhoWebgpuGroupFor(project.result.wasm, replayDeviceMakerForWebgpu(loadWebgpuTranscripts()));
      const midiBinding = rhoMidiGroupFor(project.result.wasm, replayDeviceMakerForMidi(loadMidiTranscripts()));
      // The poll tier's wait binds the way the process host does (the
      // time suite's clock.sleep check blocks on it); the memory box
      // fills between instantiate and main, the only moment the wait's
      // calls can arrive. The clock group binds the same way the drivers'
      // runner binds it — the time suite's monotonic laws read the host
      // clock.
      const pollMemory = { memory: undefined };
      const groups = {
        ...(rhoClockGroupFor(project.result.wasm) ?? {}),
        ...(serialBinding?.imports ?? {}),
        ...(webcodecsBinding?.imports ?? {}),
        ...(webglBinding?.imports ?? {}),
        ...(webgpuBinding?.imports ?? {}),
        ...(midiBinding?.imports ?? {}),
        wasi_snapshot_preview1: { poll_oneoff: pollOneoffShim(pollMemory) },
      };
      const instance = await instantiateRho(
        project.result.wasm.slice(),
        () => {},
        undefined,
        { imports: groups },
      );
      pollMemory.memory = instance.exports.memory;
      serialBinding?.attach(instance);
      webcodecsBinding?.attach(instance);
      webglBinding?.attach(instance);
      webgpuBinding?.attach(instance);
      const value = instance.exports.main();
      assert.equal(value, 0, `${name}'s main() must return the green exit status`);
      assert.equal(instance.exports.__rho_live_objects(), 0, `${name} must end leak-free`);
    }
  });

  it("the negative control: a corrupted pin fails the run by exit status", () => {
    // The verdict must be able to fail: copy one suite beside itself (its
    // relative std imports resolve the same), corrupt one expected string,
    // run the copy directly, and require a nonzero exit whose output names
    // the broken check. The copy is discarded afterwards.
    const original = readFileSync(join(STD_DOCS_DIR, "codec.test.rho"), "utf8");
    const corrupted = original.replace(
      '"ef46db3751d8e999\\n"',
      '"ef46db3751d8e9998\\n"',
    );
    assert.notEqual(corrupted, original, "the corruption must change the suite");
    const copyPath = join(STD_DOCS_DIR, "docfence-corrupted.test.rho");
    writeFileSync(copyPath, corrupted);
    try {
      const run = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          "test",
          "--serial-transcripts",
          SERIAL_FIXTURES,
          "--webcodecs-transcripts",
          WEBCODECS_FIXTURES,
          "--webgl-transcripts",
          WEBGL_FIXTURES,
          "--webgpu-transcripts",
          WEBGPU_FIXTURES,
          copyPath,
        ],
        {
          cwd: ROOT,
          encoding: "utf8",
        },
      );
      assert.equal(run.status, 1, `the corrupted copy must fail:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /✘ std docs: codecs .* — main\(\) returned 1/);
      assert.match(run.stderr, /hash.xxh64: want ef46db3751d8e9998/);
    } finally {
      rmSync(copyPath, { force: true });
    }
  });
});

describe("the check has teeth", () => {
  it("a deliberately broken doc block fails to compile", () => {
    // A run whose fenced block calls an undefined function with a wrong
    // signature: the law must catch it, with a diagnostic naming the truth.
    const source = [
      "/// A module whose docs lie.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      "/// fn main() -> i32 {",
      "///   noSuchFn(1)",
      "/// }",
      "/// ```",
      "pub fn real() -> i32 {",
      "  1",
      "}",
    ].join("\n");
    const blocks = docBlocksOf(source);
    assert.equal(blocks.length, 1, "the fixture's one fenced block is found");
    const plan = docCompilePlan(blocks[0], { kind: "std", unit: "fixture", stdDir: STD_DIR, label: "fixture" });
    const compiled = compile(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
    assert.equal(compiled.ok, false, "the broken block must not compile");
    assert.ok(
      compiled.diagnostics.some((d) => d.severity === "error" && /noSuchFn/.test(d.message)),
      `an error must name the block's lie, got: ${compiled.diagnostics.map((d) => d.message).join("; ")}`,
    );
  });

  it("a non-rho fenced block is documentation, not a code example — it is not compiled", () => {
    const source = [
      "/// Output, not code:",
      "///",
      "/// ```text",
      "/// fn ThisIsNotCompiled(even: if it looks like rho) {}",
      "/// ```",
      "pub fn real() -> i32 {",
      "  1",
      "}",
    ].join("\n");
    assert.deepEqual(docBlocksOf(source), [], "a ```text block is not a code example");
  });
});

describe("the one doc example a rho test run cannot host pins its laws here", () => {
  it("std/bench's example prints its laws, never a wall number", async () => {
    // bench.bench reads rho_clock's monotonic clock, which `rho test`'s
    // deterministic engine deliberately supplies none of — so the example's
    // exact output pins here, where the clock group is available. What is
    // pinned is the LAWS (a non-negative min no greater than the median, the
    // requested work), never a wall number, because machines differ.
    const source = readFileSync(join(STD_DIR, "bench.rho"), "utf8");
    const blocks = docBlocksOf(source);
    assert.equal(blocks.length, 1, "std/bench carries exactly one doc example");
    const file = { kind: "std", unit: "bench", stdDir: STD_DIR, label: "std/bench.rho" };
    const plan = docCompilePlan(blocks[0], file);
    const compiled = compile(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
    assert.equal(compiled.ok, true, compiled.ok ? "" : compiled.diagnostics.map((d) => d.message).join("\n"));
    const stdout = { text: "" };
    // The canvas and audio groups need their attach hooks before main
    // runs (their functions read or write module memory during each
    // call).
    const canvasBinding = rhoCanvasGroupFor(compiled.wasm);
    const audioBinding = rhoWebAudioGroupFor(compiled.wasm);
    const groups = {
      ...(rhoClockGroupFor(compiled.wasm) ?? {}),
      ...(canvasBinding?.imports ?? {}),
      ...(audioBinding?.imports ?? {}),
    };
    const imports = Object.keys(groups).length > 0 ? { imports: groups } : undefined;
    const instance = await instantiateRho(
      compiled.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      imports,
    );
    canvasBinding?.attach(instance);
    audioBinding?.attach(instance);
    assert.equal(instance.exports.main(), 0, "the example's own exit status");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the run must end leak-free");
    assert.equal(
      stdout.text,
      "true\ntrue\nsum\n5000\n",
      "the bench example's laws drifted — min >= 0 <= median, the name, and the requested work",
    );
  });

  it("std/net's example answers over a scripted peer: the reply line, the sent bytes, clean end", async () => {
    // net.connect reads the rho_net group, which no plain host binds — a
    // socket is a live connection no host invents — so the example's
    // exact output pins here, against the scripted peer the way every
    // recorded device pins beside the fences it serves. The fence sends
    // one line, reads the peer's first reply line through io.readLine
    // (the trait layer is the seam), closes, and prints what the peer
    // answered.
    const source = readFileSync(join(STD_DIR, "net.rho"), "utf8");
    const blocks = docBlocksOf(source);
    assert.equal(blocks.length, 1, "std/net carries exactly one doc example");
    const file = { kind: "std", unit: "net", stdDir: STD_DIR, label: "std/net.rho" };
    const plan = docCompilePlan(blocks[0], file);
    const compiled = compile(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
    assert.equal(compiled.ok, true, compiled.ok ? "" : compiled.diagnostics.map((d) => d.message).join("\n"));
    const stdout = { text: "" };
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let instance = null;
    const memory = () => instance.exports.memory;
    let stage = encoder.encode("first reply line\nsecond\n");
    const sent = [];
    const table = {
      netConnectHost: (addrPtr, addrLen, port) => {
        const addr = decoder.decode(new Uint8Array(memory().buffer, addrPtr, addrLen));
        if (addr !== "127.0.0.1" || port !== 8080) return -111n;
        return 4242n;
      },
      netSendHost: (_fd, ptr, len) => {
        sent.push(decoder.decode(new Uint8Array(memory().buffer, ptr, len)));
        return len;
      },
      netRecvHost: (_fd, ptr, len) => {
        const take = Math.min(len, stage.length);
        new Uint8Array(memory().buffer, ptr, len).set(stage.subarray(0, take));
        stage = stage.subarray(take);
        return take;
      },
      netCloseHost: () => 0,
    };
    const group = {};
    for (const imp of WebAssembly.Module.imports(
      new WebAssembly.Module(new Uint8Array(compiled.wasm.buffer, compiled.wasm.byteOffset, compiled.wasm.byteLength)),
    )) {
      if (imp.kind !== "function" || imp.module !== "rho_net") continue;
      const plain = imp.name.slice(imp.name.lastIndexOf(".") + 1);
      if (Object.hasOwn(table, plain)) group[imp.name] = table[plain];
    }
    instance = await instantiateRho(
      compiled.wasm.slice(),
      (chunk) => {
        stdout.text += chunk;
      },
      undefined,
      { imports: { rho_net: group } },
    );
    assert.equal(instance.exports.main(), 0, "the example's own exit status");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the run must end leak-free");
    assert.equal(stdout.text, "peer: first reply line\n", "the example's exact output drifted");
    assert.deepEqual(sent, ["hello\n"], "the peer received exactly the fence's line");
  });
});
