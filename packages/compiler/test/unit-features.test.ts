/**
 * The project feature switches (the manifest's `[features]` table, the
 * `[unit.features]`-style selection law): a declared name joins the cfg
 * vocabulary beside the wasm feature tiers, the build compiles in exactly
 * the enabled set, a compiled-out item's code AND literals never reach the
 * module (the tree-shaking law holds ahead of the walk — the item drops
 * before anything type-checks), and the set never records into the module's
 * `rho_abi` section (a project feature is a source-selection switch, not an
 * engine tier no host probes). `requires` stays the tiers' vocabulary; a
 * use of a dropped name is the ordinary undefined-name error naming the
 * variant, with the flag note pointing at the [features] route.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  parse,
  readRhoAbi,
  STRING_POOL_BASE,
  type ProjectOptions,
} from "../src/index.js";

/** Compile `source` under one project-feature selection, failing loudly on a refusal. */
function compileOk(source: string, unitFeatures?: ProjectOptions["unitFeatures"]) {
  const result = compile(source, unitFeatures !== undefined ? { unitFeatures } : undefined);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
  );
  return result;
}

/** Decode the data section's segments: memory index, flags, address, payload. */
function decodeDataSegments(wasm: Uint8Array): { addr: number; bytes: number[] }[] {
  const readU32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, at];
  };
  const readS32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        break;
      }
      shift += 7;
    }
    return [result, at];
  };
  let p = 8; // magic + version
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(p);
    if (id === 11) {
      let q = after;
      const [count, q1] = readU32(q);
      q = q1;
      const segments: { addr: number; bytes: number[] }[] = [];
      for (let i = 0; i < count; i++) {
        const flags = wasm[q++]!;
        assert.equal(flags, 0x00, "active segment");
        assert.equal(wasm[q++]!, 0x41, "offset expr opens with i32.const");
        const [addr, q2] = readS32(q);
        q = q2;
        assert.equal(wasm[q++]!, 0x0b, "offset expr ends");
        const [len, q3] = readU32(q);
        q = q3;
        const bytes: number[] = [];
        for (let b = 0; b < len; b++) bytes.push(wasm[q++]!);
        segments.push({ addr, bytes });
      }
      return segments;
    }
    p = after + size;
  }
  return [];
}

/** True when the exact literal text sits in any data segment. */
function carries(wasm: Uint8Array, text: string): boolean {
  const needle = [...text].map((ch) => ch.charCodeAt(0));
  for (const segment of decodeDataSegments(wasm)) {
    scan: for (let i = 0; i + needle.length <= segment.bytes.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (segment.bytes[i + j] !== needle[j]) continue scan;
      }
      return true;
    }
  }
  return false;
}

const DECLARED = { declared: ["png", "no-simd-ext"], enabled: ["png"] };

describe("unit features: the parse vocabulary", () => {
  it("a declared project name parses in cfg beside the tiers", () => {
    const { diagnostics, module } = parse('#[cfg(png)]\nfn art() -> i32 { 1 }\nfn main() -> i32 { 0 }\n', DECLARED.declared);
    assert.equal(diagnostics.length, 0);
    assert.equal(module.items.length, 2);
  });

  it("an undeclared name is refused naming the [features] route", () => {
    const { diagnostics } = parse("#[cfg(jpeg)]\nfn art() -> i32 { 1 }\n", DECLARED.declared);
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0]!.message, /unknown capability name 'jpeg'/);
    assert.match(diagnostics[0]!.message, /\[features\]/);
    assert.match(diagnostics[0]!.message, /png/);
  });

  it("a hyphenated project name reads as one word, like a tier spelling", () => {
    const { diagnostics } = parse("#[cfg(no-simd-ext)]\nfn art() -> i32 { 1 }\n", DECLARED.declared);
    assert.equal(diagnostics.length, 0);
  });

  it("a project name in requires is refused — the contract states a tier", () => {
    const { diagnostics } = parse("#[requires(png)]\nfn art() -> i32 { 1 }\n", DECLARED.declared);
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0]!.message, /requires states a wasm tier contract/);
  });

  it("no manifest context: the vocabulary stays the tiers alone", () => {
    const { diagnostics } = parse("#[cfg(png)]\nfn art() -> i32 { 1 }\n");
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0]!.message, /unknown capability name 'png'/);
    assert.ok(!/\[features\]/.test(diagnostics[0]!.message), "no manifest route in the single-file wording");
  });
});

describe("unit features: the selection law", () => {
  it("an enabled feature compiles its items in", () => {
    const result = compileOk(
      '#[cfg(png)]\nfn decode() -> i32 { 7 }\nfn main() -> i32 { decode() }\n',
      DECLARED,
    );
    assert.equal(result.ok, true);
  });

  it("a disabled feature drops its items before anything type-checks", () => {
    const noPng = { declared: ["png"], enabled: [] };
    // `decode` never compiles: a call to it is the ordinary undefined-name
    // error naming the variant — not a type error against a live signature.
    const result = compile('#[cfg(png)]\nfn decode() -> string { "x" }\nfn main() -> i32 { decode() }\n', { unitFeatures: noPng });
    assert.equal(result.ok, false);
    const row = result.diagnostics.find((d) => d.code === "E0224");
    assert.ok(row !== undefined, `expected the undefined-name refusal, got: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
    assert.match(row.message, /declared only under #\[cfg\(png\)\], which this build does not select/);
    assert.match(row.message, /a \[features\] name this build does not enable; --features 'png' turns it on/);
  });

  it("cfg(not(project-feature)) keeps the negative twin", () => {
    const noPng = { declared: ["png"], enabled: [] };
    compileOk('#[cfg(not(png))]\nfn baseline() -> i32 { 1 }\nfn main() -> i32 { baseline() }\n', noPng);
    const withPng = compile('#[cfg(not(png))]\nfn baseline() -> i32 { 1 }\nfn main() -> i32 { baseline() }\n', { unitFeatures: DECLARED });
    assert.equal(withPng.ok, false);
    const row = withPng.diagnostics.find((d) => d.code === "E0224");
    assert.ok(row !== undefined, `expected the undefined-name refusal, got: ${withPng.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
    assert.match(row.message, /^undefined function 'baseline' — the name is declared only under #\[cfg\(not\(png\)\)\], which this build does not select/);
    assert.match(row.message, /a \[features\] name this build does not enable; --features 'png' turns it on/);
  });

  it("a compiled-out unit's literals never reach the data section", () => {
    // The off build: the item drops whole — its literal never interns. The
    // on build calls the fn, so the live body's literal rides the pool (the
    // reachability walk keeps it; the cfg drop is what kept it out above).
    const off = compileOk(
      '#[cfg(png)]\nfn decode() -> string { "png-decoder-literal-gone" }\nfn main() -> i32 { 0 }\n',
      { declared: ["png"], enabled: [] },
    );
    assert.equal(carries(off.wasm!, "png-decoder-literal-gone"), false, "the off build carries no literal");
    const on = compileOk(
      '#[cfg(png)]\nfn decode() -> string { "png-decoder-literal-gone" }\nfn main() -> i32 { decode().len() }\n',
      { declared: ["png"], enabled: ["png"] },
    );
    assert.equal(carries(on.wasm!, "png-decoder-literal-gone"), true, "the on build carries it");
    // The pool base anchors the segments the on-build carries (the literal
    // lives in the string pool the reachability walk serves).
    assert.ok(decodeDataSegments(on.wasm!).some((s) => s.addr >= STRING_POOL_BASE));
  });

  it("a project feature never records into the rho_abi feature list", () => {
    const result = compileOk(
      '#[cfg(png)]\nfn decode() -> i32 { 1 }\nfn main() -> i32 { decode() }\n',
      DECLARED,
    );
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi !== undefined);
    assert.deepEqual(
      abi.features.filter((name) => !["simd", "relaxed-simd", "threads", "tail-call", "exception-handling", "memory64", "js-promise-integration"].includes(name)),
      [],
      "no project name rides the recorded feature set",
    );
  });

  it("the optional surface drops whole across an import (the unit's door)", async () => {
    const options: ProjectOptions = {
      resolve: (p) =>
        p === "codec.rho"
          ? '#[cfg(png)]\npub fn decodePng() -> string {\n  "png-bytes"\n}\npub fn version() -> i32 {\n  1\n}\n'
          : null,
      unitFeatures: { declared: ["png"], enabled: [] },
    };
    const off = compile('import "codec";\nfn main() -> i32 {\n  codec.version()\n}\n', options);
    assert.equal(off.ok, true, `the off build compiles: ${off.ok ? "" : off.diagnostics.map((d) => d.message).join("; ")}`);
    const on = compile('import "codec";\nfn main() -> i32 {\n  codec.decodePng();\n  codec.version()\n}\n', {
      ...options,
      unitFeatures: { declared: ["png"], enabled: ["png"] },
    });
    assert.equal(on.ok, true);
    const useOff = compile('import "codec";\nfn main() -> i32 {\n  codec.decodePng()\n}\n', options);
    assert.equal(useOff.ok, false);
    const row = useOff.diagnostics.find((d) => d.code === "E0224");
    assert.ok(row !== undefined);
    assert.match(row.message, /declared only under #\[cfg\(png\)\]/);
  });
});
