// The closures-out release law (spec/abi.md chapter 5's fn kind), pinned
// over a real compiled module's raw wire — the module exports
// `rho_js_release` beside `rho_invoke` exactly when a signature carries an
// fn value, and the count it answers is the crossing's lifetime pin:
// a crossing that hands a closure to the host registers one strong
// reference per crossing (`__rho_live_objects` shows it), the release
// drops ONE registration and answers the table's remaining live entries,
// a release of an env with no row answers the count unchanged (the
// idempotence), and the last release leaves the heap leak-free. Beside it,
// the default binding's no-Web-Cryptography refusal names the group, and
// the import codec's rich-extern call leaves no allocation behind.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { defaultBinding, makeImportCodec, makeViews } from "../dist/index.js";

/** Compile rho source and return { module, instance, exports, memory }, refusing on failure. */
function instantiate(source, imports) {
  const out = compile(source);
  assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
  const module = new WebAssembly.Module(out.wasm);
  const instance = new WebAssembly.Instance(module, imports);
  return { module, instance, exports: instance.exports, memory: instance.exports.memory };
}

// One crossing: the module hands a closure to the host fn and returns.
const CROSSING_SOURCE = [
  'extern "env" fn record(target: string, cb: (i32) -> string);',
  "#[export]",
  "pub fn run() -> i32 {",
  '  record("click", fn(code: i32) -> string {',
  '    "handled"',
  "  });",
  "  0",
  "}",
  "",
].join("\n");

// Two crossings, each its own closure, so the count law has something to count.
const TWO_CLOSURES_SOURCE = [
  'extern "env" fn record(target: string, cb: (i32) -> string);',
  "pub fn makeClosure(tag: i32) -> (i32) -> string {",
  "  fn(code: i32) -> string {",
  '    if tag == 0 { "a" } else { "b" }',
  "  }",
  "}",
  "#[export]",
  "pub fn run() -> i32 {",
  '  record("x", makeClosure(0));',
  '  record("y", makeClosure(1));',
  "  0",
  "}",
  "",
].join("\n");

describe("the fn kind's release law over the raw module wire", () => {
  it("a crossing registers one strong reference; the release drops it and the heap ends leak-free", () => {
    const captured = [];
    const { module, exports } = instantiate(CROSSING_SOURCE, {
      env: { record: (target, slot, env) => captured.push({ target, slot, env }) },
    });
    // The specification exports exist exactly when an fn value crosses.
    const exportNames = WebAssembly.Module.exports(module).map((e) => e.name);
    assert.ok(exportNames.includes("rho_invoke"), "rho_invoke is exported beside the fn kind");
    assert.ok(exportNames.includes("rho_js_release"), "rho_js_release is exported beside the fn kind");
    exports.run();
    assert.equal(captured.length, 1, "the host fn received the (slot, env) pair");
    assert.notEqual(captured[0].target, 0);
    assert.notEqual(captured[0].slot, 0);
    assert.equal(exports.__rho_live_objects(), 1, "the registration holds the environment alive");
    // The release drops the one registration and answers the table's
    // remaining live entries: 0 here, and the disposal walk frees the
    // environment with it.
    assert.equal(exports.rho_js_release(captured[0].env), 0);
    assert.equal(exports.__rho_live_objects(), 0, "the closure died exactly one release later");
    // The release is idempotent: an env with no row answers the count
    // unchanged.
    assert.equal(exports.rho_js_release(captured[0].env), 0);
    assert.equal(exports.__rho_live_objects(), 0);
  });

  it("two crossings count independently: one release leaves the other's entry, the count says so", () => {
    const envs = [];
    const { exports } = instantiate(TWO_CLOSURES_SOURCE, {
      env: { record: (_target, _slot, env) => envs.push(env) },
    });
    exports.run();
    assert.equal(envs.length, 2);
    assert.equal(exports.__rho_live_objects(), 2, "each crossing registered its own closure");
    // Dropping the first leaves the second: the answer names the table's
    // remaining live entries (1), and the heap shows the same.
    assert.equal(exports.rho_js_release(envs[0]), 1);
    assert.equal(exports.__rho_live_objects(), 1);
    // Releasing the already-released first env answers the count unchanged.
    assert.equal(exports.rho_js_release(envs[0]), 1);
    // The final release empties the table and the heap.
    assert.equal(exports.rho_js_release(envs[1]), 0);
    assert.equal(exports.__rho_live_objects(), 0);
  });
});

describe("the default bindings' missing-cryptography refusal", () => {
  it("secureBytesHost on a host with no Web Cryptography names the group and the cure", () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      assert.throws(
        () => defaultBinding("rho_securerandom", "secureBytesHost")(16),
        (err) => {
          assert.ok(err instanceof TypeError, String(err));
          assert.match(err.message, /rho_securerandom\.secureBytesHost/);
          assert.match(err.message, /options\.imports/);
          return true;
        },
      );
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: original, configurable: true });
    }
    // The binding works again once the property is back.
    const bytes = defaultBinding("rho_securerandom", "secureBytesHost")(16);
    assert.equal(bytes.length, 16);
  });
});

describe("the rich-extern call leaves nothing behind", () => {
  it("a stored string freed through the module's own rho_abi_free ends at zero live objects", () => {
    const { exports, memory } = instantiate("pub fn shout(s: string) -> string { s }", {});
    const codec = makeImportCodec({
      views: makeViews(memory),
      alloc: (len, kind) => exports.rho_abi_alloc(len, kind),
      enc: new TextEncoder(),
    });
    const p = codec.storeString("m.f", "borrowed");
    assert.equal(codec.readString("m.f", p), "borrowed");
    exports.rho_abi_free(p);
    assert.equal(exports.__rho_live_objects(), 0, "the host's allocation freed through the module's door");
  });
});
