import { describe, it } from "node:test";
import { diskResolver } from "../../../tools/import-resolver.mjs";
import { repoDependencyTable } from "../../../tools/package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, compileProject } from "@play-rho/compiler";

/**
 * The stdin strip's file transport, end to end: the base64 wrapper the page
 * builds (stdin-file.ts), the run path the worker executes (executeProgram,
 * the same function run-worker.ts calls — here the worker-boundary clone is
 * simulated with structuredClone, which is what postMessage does to a
 * Uint8Array), and the two examples that close the loop for a visitor's own
 * picture and sound. The fixtures ride with the tests.
 */

const SITE = fileURLToPath(new URL("../", import.meta.url));
const FIXTURES = join(SITE, "test", "fixtures", "media-in");
const REPO = join(SITE, "..", "..");
const STD = join(REPO, "packages", "std", "src");
const EXAMPLES = join(REPO, "examples");

const { executeProgram } = await import("@play-rho/playground/core");
const { base64Transport, sniffMediaKind, STDIN_FILE_MAX_BYTES } = await import(
  "../src/assets/stdin-file.ts"
);

/** The shared disk resolver the repo's harnesses compile with: both module
    shapes answer (a directory module's whole tree, sub-modules included). */
const resolveImport = diskResolver();

function compileSource(text, label = join(EXAMPLES, "stdin-source.rho")) {
  const project = compileProject(text, {
    path: label,
    resolve: resolveImport,
    scopes: [
      {
        dir: EXAMPLES,
        dependencies: repoDependencyTable(),
      },
    ],
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  return project.result.wasm;
}

function compileExample(file) {
  const text = readFileSync(join(EXAMPLES, file), "utf8");
  return { wasm: compileSource(text), text };
}

/**
 * One run the way the page does it: the transport bytes ride a worker-style
 * clone, then the run. Returns the ExecutionResult.
 */
async function runWithTransport(wasm, fileBytes, source) {
  const input = structuredClone(new TextEncoder().encode(base64Transport(fileBytes)));
  return executeProgram(new Uint8Array(wasm), input, source);
}

/** The bytes of one PPM the example printed, or undefined when it is not one. */
function parsePpmOut(printed) {
  const head = "P6\n16 16\n255\n";
  if (printed === undefined || !printed.startsWith(head)) return undefined;
  const raster = printed.slice(head.length, head.length + 16 * 16 * 3);
  if (raster.length !== 16 * 16 * 3) return undefined;
  return { raster: Uint8Array.from(raster, (ch) => ch.charCodeAt(0) & 0xff) };
}

describe("stdin file transport (the input half of the media view)", () => {
  const fixtures = {
    png: readFileSync(join(FIXTURES, "tiny.png")),
    ppm: readFileSync(join(FIXTURES, "tiny.ppm")),
    wav: readFileSync(join(FIXTURES, "tiny.wav")),
  };

  it("the sniff names the fixture families by magic bytes and nothing else", () => {
    assert.equal(sniffMediaKind(new Uint8Array(fixtures.png)), "png");
    assert.equal(sniffMediaKind(new Uint8Array(fixtures.ppm)), "ppm");
    assert.equal(sniffMediaKind(new Uint8Array(fixtures.wav)), "wav");
    assert.equal(sniffMediaKind(new Uint8Array([1, 2, 3, 4])), "");
    assert.equal(sniffMediaKind(new Uint8Array(0)), "");
  });

  it("the transport is MIME base64 wrapped at 76 columns, byte-exact", () => {
    // The flat encoding matches Node's own base64 at every scale the
    // chunking crosses (0, 1, under, over and far past the 32 KiB chunk).
    for (const size of [0, 1, 76, 255, 0x8000 - 1, 0x8000, 0x8000 + 1, 100_003]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + 7) & 0xff;
      assert.equal(base64Transport(bytes).replace(/\n/g, ""), Buffer.from(bytes).toString("base64"));
    }
    // Every line is at most 76 columns; unwrapping loses nothing.
    const bytes = new Uint8Array(1000);
    for (let i = 0; i < 1000; i += 1) bytes[i] = i & 0xff;
    const lines = base64Transport(bytes).split("\n");
    assert.ok(lines.length > 1, "a 1000-byte file wraps to several lines");
    for (const line of lines) assert.ok(line.length <= 76 && line.length > 0);
    assert.equal(lines.join(""), Buffer.from(bytes).toString("base64"));
    assert.equal(base64Transport(new Uint8Array(0)), "");
    // The cap constant is the copy's law: 2 MiB.
    assert.equal(STDIN_FILE_MAX_BYTES, 2 * 1024 * 1024);
  });

  it("stdin carries bytes 0x80..0xFF through the worker-boundary clone intact", async () => {
    // The one hazard a RAW line can dodge: 0x80..0xFF holds no 0x0A and no
    // 0x0D, so readLine's line law never rewrites it. A string whose byte
    // length survived proves no stage validated or re-encoded the bytes as
    // UTF-8 (a decoder pass would turn every high byte into U+FFFD, 3 bytes).
    const bytes = new Uint8Array(128);
    for (let i = 0; i < 128; i += 1) bytes[i] = 0x80 + i;
    // readLine answers Option[string] since the IO landing (None is
    // end-of-file); the one-line transport feeds Some.
    const source =
      'fn main() -> i32 {\n  let line = readLine().unwrapOr("");\n  println("${line.len()}");\n  line.len()\n}\n';
    const compiled = compile(source);
    assert.equal(compiled.ok, true);
    const result = await executeProgram(new Uint8Array(compiled.wasm), structuredClone(bytes), source);
    assert.equal(result.ok, true);
    assert.equal(result.printed, "128\n");
    assert.equal(result.value, "128");
  });

  it("the transport round-trips every byte value 0x00..0xFF through std/base64", async () => {
    // The full domain, the way media-in actually rides: wrapped base64 in,
    // std/base64 out, pinned by length and CRC-32 computed here.
    const bytes = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) bytes[i] = i;
    const table = [];
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    let crc = 0xffffffff;
    for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) | 0; // the signed spelling std/hash prints
    const source = [
      'import "std/base64";',
      'import "std/bytesio";',
      'import "std/hash";',
      "",
      "fn main() -> i32 {",
      "  let out: Bytes = Bytes.new();",
      "  while true {",
      "    let line = readLine().unwrapOr(\"\");",
      '    if line == "" {',
      "      break;",
      "    }",
      "    match base64.decode(line) {",
      "      Result.Ok(chunk) => {",
      "        bytesio.extendFrom(out, chunk);",
      "      },",
      "      Result.Err(e) => {",
      '        println("bad: ${e.msg}");',
      "        return 0 - 1;",
      "      },",
      "    }",
      "  }",
      '  println("${out.len()} ${hash.crc32Bytes(out)}");',
      "  out.len()",
      "}",
      "",
    ].join("\n");
    const wasm = compileSource(source);
    const result = await runWithTransport(wasm, bytes, source);
    assert.equal(result.ok, true);
    assert.equal(result.printed, `256 ${crc}\n`);
    assert.equal(result.liveObjects, 0);
  });

  it("example 50 grays the fixture PNG and PPM to one identical PPM", async () => {
    const { wasm, text } = compileExample("50-image-from-stdin.rho");
    const fromPng = await runWithTransport(wasm, fixtures.png, text);
    const fromPpm = await runWithTransport(wasm, fixtures.ppm, text);
    for (const run of [fromPng, fromPpm]) {
      assert.equal(run.ok, true);
      assert.equal(run.value, "0");
      assert.equal(run.liveObjects, 0);
      assert.match(run.printed ?? "", /gray 16x16 as PPM \(781 bytes\)\n$/);
    }
    const picture = parsePpmOut(fromPng.printed);
    assert.ok(picture !== undefined, "the run printed a P6 16x16 picture");
    assert.deepEqual(parsePpmOut(fromPpm.printed)?.raster, picture.raster, "both decoders agree");
    // BT.601 luma, truncating: (r*299 + g*587 + b*114) / 1000. Pixel (0, 0)
    // of the fixture is (0, 0, 255) -> 29; pixel (15, 0) is (255, 0, 135) -> 91.
    assert.equal(picture.raster[0], 29);
    assert.equal(picture.raster[45], 91);
    for (let p = 0; p < 16 * 16; p += 1) {
      const [r, g, b] = [picture.raster[p * 3], picture.raster[p * 3 + 1], picture.raster[p * 3 + 2]];
      assert.equal(r, g, "every channel equal (gray)");
      assert.equal(g, b, "every channel equal (gray)");
    }
  });

  it("example 50 names the no-input law and a non-image honestly", async () => {
    const { wasm, text } = compileExample("50-image-from-stdin.rho");
    const empty = await executeProgram(new Uint8Array(wasm), undefined, text);
    assert.equal(empty.ok, true);
    assert.equal(empty.printed, "no file loaded: use the playground's Load file control to feed one\n");
    assert.equal(empty.value, "0");
    const notAnImage = await runWithTransport(wasm, new TextEncoder().encode("hello"), text);
    assert.equal(notAnImage.ok, true);
    assert.match(notAnImage.printed ?? "", /not a picture this example reads/);
  });

  it("example 51 halves the fixture WAV and answers a canonical 16-bit file", async () => {
    const { wasm, text } = compileExample("51-audio-from-stdin.rho");
    const run = await runWithTransport(wasm, fixtures.wav, text);
    assert.equal(run.ok, true);
    assert.equal(run.value, "0");
    assert.equal(run.liveObjects, 0);
    const printed = run.printed ?? "";
    assert.match(printed, /half-volume WAV: 8000 Hz, 1 ch, 2044 bytes\n$/);
    // The payload: a RIFF/WAVE the player accepts, PCM 16 mono, 1000 frames.
    // Sliced by the known length — a binary payload is full of newline
    // bytes, so no indexOf("\n") can find where it ends.
    const bytes = Uint8Array.from(printed.slice(0, 2044), (ch) => ch.charCodeAt(0) & 0xff);
    assert.equal(printed[2044], "\n");
    assert.equal(Buffer.from(bytes.slice(0, 4)).toString("ascii"), "RIFF");
    assert.equal(Buffer.from(bytes.slice(8, 12)).toString("ascii"), "WAVE");
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint16(20, true), 1, "PCM");
    assert.equal(view.getUint16(22, true), 1, "mono");
    assert.equal(view.getUint32(24, true), 8000, "the rate rides");
    assert.equal(view.getUint16(34, true), 16, "16-bit out");
    // Half gain, checked at a nonzero sample (frame 10): the f32 lane keeps
    // the halves honest within one output quantization step.
    const source10 = 20000 * Math.sin((2 * Math.PI * 440 * 10) / 8000);
    const out10 = new DataView(bytes.buffer).getInt16(44 + 10 * 2, true);
    assert.ok(Math.abs(out10 - Math.round(source10 * 0.5)) <= 2, `frame 10 rides at half: ${out10}`);
  });

  it("example 51 names the no-input law and a non-WAV honestly", async () => {
    const { wasm, text } = compileExample("51-audio-from-stdin.rho");
    const empty = await executeProgram(new Uint8Array(wasm), undefined, text);
    assert.equal(empty.ok, true);
    assert.equal(empty.printed, "no file loaded: use the playground's Load file control to feed one\n");
    assert.equal(empty.value, "0");
    const notWav = await runWithTransport(wasm, new TextEncoder().encode("hello"), text);
    assert.equal(notWav.ok, true);
    assert.match(notWav.printed ?? "", /not a WAV this example reads/);
  });
});
