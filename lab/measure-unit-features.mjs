// One-time measurement for the project-features slice: an app whose work
// function carries two cfg arms — the ext arm calls a codec unit's whole
// optional surface (48 pub fns, each with its own literal), the plain arm
// answers without it. Writes lab/results/unit-features.json. Bytes are
// deterministic; wall time is not a claim here.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));

const dir = mkdtempSync(join(tmpdir(), "rho-feat-measure-"));
mkdirSync(join(dir, "src"), { recursive: true });
writeFileSync(
  join(dir, "rho.toml"),
  '[package]\nname = "app"\nversion = "0.1.0"\n\n[features]\ncodec-ext = false\n',
);

// The optional unit: 48 public functions (24 formats x decode/encode), each
// holding a distinct literal — the shape a library's optional format
// support has.
const fmts = ["png", "jpeg", "webp", "gif", "bmp", "tiff", "svg", "heif", "avif", "ico", "tga", "psd", "xcf", "orf", "cr2", "nef", "arw", "dng", "raf", "rw2", "dcr", "pef", "srw", "erf"];
const unitLines = fmts
  .map(
    (fmt, i) =>
      `#[cfg(codec-ext)]\npub fn decode_${fmt}() -> string {\n  "decoded-image-payload-${fmt}-${i}"\n}\n\n#[cfg(codec-ext)]\npub fn encode_${fmt}(s: string) -> i32 {\n  "encoded-image-payload-${fmt}";\n  s.len() + ${i}\n}\n`,
  )
  .join("\n");
writeFileSync(join(dir, "src", "codec.rho"), `pub fn version() -> i32 {\n  1\n}\n\n${unitLines}`);

// The caller arms per feature: the ext arm exercises the whole optional
// surface (so the on build's bytes carry it all live); the plain arm is the
// app's base shape.
const onCalls = fmts
  .map((fmt) => `  total += codec.decode_${fmt}().len();\n  total += codec.encode_${fmt}("x");\n`)
  .join("");
writeFileSync(
  join(dir, "src", "main.rho"),
  'import "codec";\n\n' +
    "#[cfg(codec-ext)]\nfn work() -> i32 {\n  let mut total = codec.version();\n" +
    onCalls +
    "  total\n}\n\n" +
    '#[cfg(not(codec-ext))]\nfn work() -> i32 {\n  codec.version()\n}\n\nfn main() -> i32 {\n  work()\n}\n',
);

const run = (args) => {
  const proc = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  if (proc.status !== 0) {
    throw new Error(`rho ${args.join(" ")} failed (${proc.status}): ${proc.stderr}`);
  }
  return proc;
};

run(["build", "-o", join(dir, "off.wasm"), "--dts"]);
const off = statSync(join(dir, "off.wasm")).size;
run(["build", "-o", join(dir, "on.wasm"), "--features", "codec-ext", "--dts"]);
const on = statSync(join(dir, "on.wasm")).size;

// The dropped surface's name must not appear in the off module: a
// compiled-out item's body and its literals never reach the bytes.
const offBytes = readFileSync(join(dir, "off.wasm"));
const leaked = fmts.some((fmt) => offBytes.includes(Buffer.from(`decoded-image-payload-${fmt}`)));

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    note: "bytes are deterministic; load only moves wall time — this record names no wall claim",
  },
  sub_item: "[unit.features]-style switches — a unit's optional surface compiled in or out by feature",
  fixture: {
    shape: "an app whose work() carries two cfg arms: the codec-ext arm calls a codec unit's whole optional surface (48 pub fns, 24 formats x decode/encode, each with its own literal), the plain arm answers without it; both builds type-check the same sources",
    build_off: "rho build (codec-ext defaults false)",
    build_on: "rho build --features codec-ext",
  },
  module_bytes_off: off,
  module_bytes_on: on,
  delta_bytes: off - on,
  note_leak_check: leaked
    ? "FAIL: a compiled-out literal reached the off module"
    : "ok: no compiled-out literal in the off module",
  law: "the lever is dead code compiled out before anything type-checks, not byte golf; the numbers are the one-time record",
};
writeFileSync(
  fileURLToPath(new URL("results/unit-features.json", import.meta.url)),
  `${JSON.stringify(record, null, 2)}\n`,
);
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(record, null, 2));
