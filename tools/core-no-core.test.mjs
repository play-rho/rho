import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { compileProject, formatResult, instantiateRho } from "../packages/compiler/dist/src/index.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MOD_PATH = join(ROOT, "packages", "core", "no_core", "mod.rho");
const GENERATED_PATH = join(ROOT, "packages", "compiler", "src", "core-no-core-src.ts");

/**
 * core.no_core — the bootstrap core (packages/core/no_core): the heap layer
 * itself spelled in rho, over the compiler's `core/raw` intrinsic module (the
 * address primitives, the trap vocabulary, and the RC layer's own entry
 * points, resolved through the import the module spells like any other
 * source). This leg holds the landing to its laws:
 *
 * 1. THE DRIFT PIN — `packages/compiler/src/core-no-core-src.ts` embeds
 *    exactly today's `packages/core/no_core/mod.rho` (the .rho file is the
 *    source of truth; the generator is tools/gen-core-builtins.mjs).
 * 2. THE PLACEMENT AND FORMAT LAWS — the module compiles standalone through
 *    the real pipeline with no std and no manifest (its one import is the
 *    compiler's own `core/raw`), and is in canonical format.
 * 3. THE ZERO-SUPPORT LEG — a module built on the bootstrap core (the
 *    module's source plus a driver, one compile) instantiates from plain
 *    JavaScript with NO import object and no rho package on the page, and
 *    the driver's oracle fns hold every heap law: the fresh header, the
 *    retain law, the class-ladder recycle for the registry shapes, the
 *    abandon for an unknown tag, the oversized bypass, and the live
 *    counter's balance. The module is carried, not loaded: a plain rider
 *    compile does not carry it in its loaded-module set.
 * 4. THE VOCABULARY LEGS — through the import, the raw vocabulary drives
 *    the emitted runtime's own bodies (rho_alloc/rho_dup/rho_drop leak-free
 *    through `__rho_live_objects`) and stages a trap record the JS side
 *    reads back at the fixed record address; without the import (a plain
 *    user file, a file under the std dependency root) every raw name is
 *    refused with the import named as the door, while an intrinsic site's
 *    own arity and type errors still report.
 */

/** The generator's transform in memory (see tools/gen-core-builtins.mjs). */
function embedFor(source) {
  return source.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

/** The sha256 prefix the generator stamps into the generated header. */
function hashPrefix(source) {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

/** Compile one source standalone; returns the compile result. */
function compileStandalone(source, path) {
  return compileProject(source, { path });
}

/**
 * The driver compiled onto the bootstrap core for the zero-support leg: one
 * namespace (the module's source, then the driver), every law answering one
 * packed word the JS side holds to its exact value. The driver allocates
 * through the bootstrap core alone — no print, no std, no main — so the
 * artifact's import section is empty and the plain JavaScript host needs
 * nothing rho-specific to load and call it.
 */
const ZERO_SUPPORT_DRIVER = `
/// The fresh-header law: strong 1, weak 0, the tag as given (packed
/// strong<<16 | weak<<8 | tag, then the block released twice over).
pub fn lawHeader() -> i32 {
  let p = alloc(32, 4);
  let strong = raw.load32(p + 0);
  let weak = raw.load32(p + 4);
  let tag = raw.load32(p + 8) & 65535;
  drop(p);
  drop(p);
  strong * 65536 + weak * 256 + tag
}

/// The retain law: one dup holds the block through one drop — the strong
/// count answers 1 while the block is still alive, and the balance holds.
pub fn lawRetain() -> i32 {
  let p = alloc(32, 4);
  dup(p);
  drop(p);
  let strong = raw.load32(p + 0);
  drop(p);
  strong
}

/// The recycle law over a registry shape: the Bytes container's fixed 24
/// bytes recycle onto their class list, and the next request of the class
/// answers the same address. Answers 1 when it does, 0 when it does not.
pub fn lawRecycleContainer() -> i32 {
  let first = alloc(24, 3);
  drop(first);
  let second = alloc(24, 3);
  let mut same = 0;
  if second == first {
    same = 1;
  }
  drop(second);
  same
}

/// The recycle law over the string shape: cap rides +16 with the ASCII flag
/// in its high bit, and the block's capacity is align8(24 + cap) with the
/// flag masked off (the header carries the side-index slot at +20) — the
/// same address comes back for the same cap.
pub fn lawRecycleString() -> i32 {
  let cap = 40;
  let flag = (0 - 1) << 31;
  let first = alloc(24 + cap, 0);
  raw.store32(first + 16, cap | flag);
  drop(first);
  let second = alloc(24 + cap, 0);
  let mut same = 0;
  if second == first {
    same = 1;
  }
  drop(second);
  same
}
`;

/**
 * The remaining laws, kept as their own driver so each leg's source stays
 * readable: the abandon law, the oversized bypass, the churn balance, and
 * the vocabulary driver (the emitted runtime's own bodies, and the trap
 * record the JS side reads back).
 */
const ABANDON_DRIVER = `
/// The abandon law: an unknown tag's block dies with the live counter one
/// lower and no free-list push — never misclassified. Answers 0 (balanced).
pub fn lawAbandonUnknown() -> i32 {
  let p = alloc(64, 55);
  drop(p);
  liveObjects()
}

/// The oversized bypass: a request past the table bumps its exact size and
/// is never recycled — two of them answer different addresses and the
/// balance still holds. Answers 0 (balanced, distinct addresses).
pub fn lawOversize() -> i32 {
  let first = alloc(34000000, 9);
  let second = alloc(34000000, 9);
  let mut distinct = 0;
  if second != first {
    distinct = 1;
  }
  drop(first);
  drop(second);
  liveObjects() + (1 - distinct) * 1000
}

/// The churn law: twenty blocks retained and released in balance answer a
/// zero counter, mixed classes included.
pub fn lawChurn() -> i32 {
  let mut i = 0;
  while i < 20 {
    let p = alloc(16 + i * 8, 3);
    dup(p);
    drop(p);
    drop(p);
    i += 1;
  }
  liveObjects()
}
`;

const RUNTIME_DRIVER = `
import "core/raw";

/// The RC layer's own entry points, driven through the emitted runtime's
/// bodies: one 24-byte object retained and released twice over, the raw
/// buffer law exercised beside it. Answers the emitted runtime's own live
/// counter, which the JS side holds to 0 (the raw block is left to the
/// runtime's own walk; the object blocks balance).
pub fn runtimeRoundTrip() -> i32 {
  let p = raw.alloc(24, 3);
  raw.dup(p);
  raw.drop(p);
  raw.drop(p);
  raw.rawAlloc(64);
  0
}

/// The trap vocabulary: stage the kind-9 record with the driver's own
/// operands, then trap. The JS side catches the trap and reads the record
/// at the fixed address: kind, index, length, offset, and the zero message
/// words the four-operand form leaves.
pub fn trapRecord() {
  raw.trap(9, 7, 8, 12345);
}
`;

describe("core.no_core — the bootstrap core (packages/core/no_core)", () => {
  const modSource = readFileSync(MOD_PATH, "utf8");

  it("the embedded copy is current (re-run tools/gen-core-builtins.mjs)", () => {
    const committed = readFileSync(GENERATED_PATH, "utf8");
    assert.ok(
      committed.includes(`export const CORE_NO_CORE_MOD_RHO = \`${embedFor(modSource)}\`;`),
      "packages/compiler/src/core-no-core-src.ts is stale against packages/core/no_core/mod.rho — run 'node tools/gen-core-builtins.mjs'",
    );
    assert.ok(
      committed.includes(hashPrefix(modSource)),
      "the generated header's sha256 prefix does not name the .rho file's hash — run 'node tools/gen-core-builtins.mjs'",
    );
  });

  it("the module compiles with no std and no manifest, over the compiler's own import (the placement law)", () => {
    const compiled = compileStandalone(modSource, "packages/core/no_core/mod.rho");
    assert.equal(
      compiled.result.ok,
      true,
      `core.no_core must compile standalone:\n${compiled.result.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
    // The module is carried, not loaded: a plain rider compile carries the
    // builtins module in its loaded-module set and the bootstrap module in
    // none — nothing references the bootstrap source in an ordinary build.
    const rider = compileProject("fn main() { }", { path: "rider.rho" });
    assert.ok(
      rider.modules.some((m) => m.path === "core/builtins/mod.rho"),
      "every compile must carry core/builtins/mod.rho (the eager load in loadModules)",
    );
    assert.ok(
      !rider.modules.some((m) => m.path === "core/no_core/mod.rho"),
      "core.no_core must not ride an ordinary compile (it is carried for the bootstrap path, not loaded)",
    );
  });

  it("the module is in canonical format", () => {
    const f = formatResult(modSource);
    assert.equal(f.text, modSource, "packages/core/no_core/mod.rho must be formatter-clean");
    assert.ok(!f.unplacedComments, "the formatter must place every comment");
  });

  it("a module built on the bootstrap core instantiates in plain JavaScript with no core on the page", async () => {
    const source = `${modSource}\n${ZERO_SUPPORT_DRIVER}\n${ABANDON_DRIVER}`;
    const compiled = compileStandalone(source, "packages/core/no_core/driver.rho");
    assert.equal(
      compiled.result.ok,
      true,
      `the zero-support driver must compile:\n${compiled.result.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
    // Plain JavaScript, no rho package anywhere on the host side, and no
    // import object at all: an empty import section instantiates bare.
    const instance = await WebAssembly.instantiate(Buffer.from(compiled.result.wasm), {});
    const e = instance.instance.exports;
    assert.equal(typeof e.alloc, "function", "the bootstrap surface must export alloc");
    assert.equal(e.lawHeader(), 1 * 65536 + 0 * 256 + 4, "fresh header: strong 1, weak 0, the tag as given");
    assert.equal(e.lawRetain(), 1, "one dup holds the block through one drop");
    assert.equal(e.lawRecycleContainer(), 1, "the container shape recycles to the same address");
    assert.equal(e.lawRecycleString(), 1, "the string shape recycles to the same address (cap's flag masked)");
    assert.equal(e.lawAbandonUnknown(), 0, "an unknown tag abandons with the count honest");
    assert.equal(e.lawOversize(), 0, "oversized blocks bypass the table, distinct and unrecycled");
    assert.equal(e.lawChurn(), 0, "twenty retained-and-released blocks balance to zero");
    assert.equal(e.liveObjects(), 0, "the bootstrap counter answers 0 after the laws");
    assert.equal(e.__rho_live_objects(), 0, "the emitted runtime's own counter stays 0 (nothing allocated through it)");
  });

  it("through the import the RC layer's own entry points drive the emitted runtime, leak-free", async () => {
    const compiled = compileStandalone(RUNTIME_DRIVER, "packages/core/driver.rho");
    assert.equal(
      compiled.result.ok,
      true,
      `the runtime driver must compile:\n${compiled.result.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
    const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null);
    assert.equal(instance.exports.runtimeRoundTrip(), 0, "the round trip answers 0");
    assert.equal(instance.exports.__rho_live_objects(), 0, "the emitted runtime's counter must balance to 0");
    // The trap vocabulary: the record survives the trap for the host.
    const TRAP_RECORD = 3840;
    assert.throws(() => instance.exports.trapRecord(), WebAssembly.RuntimeError, "the trap vocabulary must trap");
    const record = new Int32Array(instance.exports.memory.buffer, TRAP_RECORD, 6);
    assert.deepEqual([...record], [9, 7, 8, 12345, 0, 0], "the kind-9 record carries the driver's operands and zero message words");
  });

  it("without the import every raw name is refused with the door named; at an intrinsic site the ordinary errors still report", () => {
    const user = compileProject("fn main() -> i32 { raw_load32(64) }", { path: "user.rho" });
    assert.equal(user.result.ok, false, "a plain user file must refuse raw_load32");
    assert.ok(
      user.result.diagnostics.some(
        (d) =>
          d.code === "E0224" &&
          d.message.includes("the raw implementation vocabulary resolves only through the compiler's 'core/raw' intrinsic module"),
      ),
      "the refusal must name the intrinsic module as the only door",
    );

    const alloc = compileProject("fn main() -> i32 { rho_alloc(24, 3) }", { path: "user.rho" });
    assert.equal(alloc.result.ok, false, "a plain user file must refuse rho_alloc");
    assert.ok(
      alloc.result.diagnostics.some((d) => d.code === "E0224"),
      "the allocator-entry names refuse without the import like the rest",
    );

    // No route grants anything: a file under the std dependency root keeps
    // the builtin method surface and gains no raw rights beyond what its
    // own imports spell.
    const stdSite = compileProject(
      [
        "fn probe() -> i32 {",
        "  let mut a = Array.new[i32]();",
        "  a.push(7);",
        "  a.push(raw_load32(64));",
        "  a.pop()",
        "}",
        "fn main() -> i32 { probe() }",
      ].join("\n"),
      { path: "std/probe.rho", scopes: [{ dir: ".", dependencies: [{ name: "std", root: "std" }] }] },
    );
    assert.equal(stdSite.result.ok, false, "a std site must gain no raw rights");
    assert.ok(
      !stdSite.result.diagnostics.some(
        (d) => d.severity === "error" && (d.message.includes("array_new") || d.message.includes("array_push")),
      ),
      "the builtin method surface must resolve at the std site (the positive control)",
    );
    assert.ok(
      stdSite.result.diagnostics.some(
        (d) =>
          d.code === "E0224" &&
          d.message.includes("the raw implementation vocabulary resolves only through the compiler's 'core/raw' intrinsic module"),
      ),
      "raw_load32 must refuse at the std site with the intrinsic module named",
    );

    // At an intrinsic site the ordinary laws hold: arity and types.
    const arity = compileStandalone('import "core/raw";\nfn f() -> i32 { raw.load32(1, 2) }', "probe.rho");
    assert.equal(arity.result.ok, false, "arity errors still report at an intrinsic site");
    assert.ok(arity.result.diagnostics.some((d) => d.code === "E0224" && d.message.includes("expects 1 argument")));

    const types = compileStandalone('import "core/raw";\nfn f() -> i32 { raw.load32("x") }', "probe.rho");
    assert.equal(types.result.ok, false, "type errors still report at an intrinsic site");
    assert.ok(types.result.diagnostics.some((d) => d.code === "E0207" && d.message.includes("expected 'i32'")));
  });
});
