/**
 * The consumer side of the binary link (linkdeps.ts): the door-key helpers
 * (`linkDoorRhoName`, `linkDoorIsGeneric`, `linkDoorItemName`) and the
 * generated surface module a consuming build compiles against. The surface
 * is read off a dependency's own `rho_abi` link record — every fixture below
 * is a real compiled library, never a hand-spelled copy — and the last leg
 * runs the whole two-module system: the consumer type-checks against the
 * generated externs, the loader wires the doors, and the program answers
 * through the dependency's real code.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  readRhoAbi,
  signatureContentHash,
} from "../src/index.js";
import {
  generateLinkDepSurface,
  linkDoorIsGeneric,
  linkDoorItemName,
  linkDoorRhoName,
} from "../src/linkdeps.js";

/** Compile a library build, failing loudly on anything but clean wasm bytes. */
function compileLib(source: string, libInstantiate?: string[]): Uint8Array {
  const result = compile(source, {
    build: {
      library: true,
      ...(libInstantiate !== undefined ? { libInstantiate } : {}),
    },
  });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected library wasm");
  return result.wasm;
}

describe("linkdeps: the door-key helpers", () => {
  it("a generic door's rho name spells the checker's own __ mangling", () => {
    assert.equal(linkDoorRhoName("map[i32]"), "map__i32");
    assert.equal(linkDoorRhoName("pair[i32,string]"), "pair__i32__string");
    // The surface's rho spelling normalizes the comma spacing the door key
    // may carry; the wasm field name (the `$` door) does not.
    assert.equal(linkDoorRhoName("pair[i32, string]"), "pair__i32__string");
    assert.equal(
      linkDoorRhoName("pair[i32,string, f64]"),
      "pair__i32__string__f64",
    );
  });

  it("a concrete door's rho name is the key whole", () => {
    assert.equal(linkDoorRhoName("twice"), "twice");
    assert.equal(linkDoorRhoName("$twice"), "$twice");
  });

  it("the bracket spelling decides genericness, position and item name", () => {
    assert.equal(linkDoorIsGeneric("dup[i32]"), true);
    assert.equal(linkDoorIsGeneric("twice"), false);
    assert.equal(
      linkDoorIsGeneric("a[b]c"),
      false,
      "a bracket that does not close the key is not generic",
    );
    assert.equal(linkDoorIsGeneric("dup["), false);
    assert.equal(linkDoorItemName("dup[i32]"), "dup");
    assert.equal(linkDoorItemName("pair[i32,string]"), "pair");
    assert.equal(linkDoorItemName("twice"), undefined);
    assert.equal(linkDoorItemName("dup["), undefined);
    // A key opening at position 0 carries the bracket spelling (the
    // genericness test) but the rho-name mangler passes it through whole —
    // an item name needs a non-empty prefix, and no real door spells one.
    assert.equal(linkDoorIsGeneric("[i32]"), true);
    assert.equal(linkDoorRhoName("[i32]"), "[i32]");
  });
});

describe("linkdeps: the generated surface", () => {
  it("one extern per door, spelled off the dependency's own section, byte-exact", () => {
    const wasm = compileLib(
      'pub fn twice(x: i32) -> i32 { x * 2 }\npub fn shout(s: string) -> string { s + "!" }',
    );
    const surface = generateLinkDepSurface({ name: "util", wasm });
    assert.ok(surface, "the library's link record generates a surface");
    assert.equal(
      surface!.source,
      [
        "// The link surface of util — generated from the dependency's own",
        "// rho_abi section (the truth), not from its sources. Do not edit: the",
        "// signatures are what the dependency shipped; a stale copy refuses at",
        "// the link verification instead of type-checking against one.",
        "",
        'extern "rho.link.util" fn twice(x: i32) -> i32;',
        'extern "rho.link.util" fn shout(s: string) -> string;',
        "",
      ].join("\n"),
    );
    assert.deepEqual(
      [...surface!.externWasmFields],
      [
        ["twice", "$twice"],
        ["shout", "$shout"],
      ],
    );
    assert.deepEqual(surface!.genericItems, []);
  });

  it("the extern signatures are what the dependency shipped, generics under the mangled names", () => {
    const wasm = compileLib(
      [
        "pub fn dup[T](x: T) -> T { let a = x; a }",
        "pub fn pair[T, U](a: T, b: U) -> T { a }",
        "pub fn widen(x: i32, y: i32) -> i64 { x as i64 * 1000 + y as i64 }",
      ].join("\n"),
      ["dup[i32]", "dup[string]", "pair[i32, string]"],
    );
    const surface = generateLinkDepSurface({ name: "geom", wasm })!;
    assert.equal(
      surface.source,
      [
        "// The link surface of geom — generated from the dependency's own",
        "// rho_abi section (the truth), not from its sources. Do not edit: the",
        "// signatures are what the dependency shipped; a stale copy refuses at",
        "// the link verification instead of type-checking against one.",
        "",
        'extern "rho.link.geom" fn widen(x: i32, y: i32) -> i64;',
        'extern "rho.link.geom" fn dup__i32(x: i32) -> i32;',
        'extern "rho.link.geom" fn dup__string(x: string) -> string;',
        'extern "rho.link.geom" fn pair__i32__string(a: i32, b: string) -> i32;',
        "",
      ].join("\n"),
    );
    // The map binds each rho name to the dependency's `$` door — the generic
    // doors carry the exact wasm field name the record spells.
    assert.deepEqual([...surface.externWasmFields].slice(1), [
      ["dup__i32", "$dup[i32]"],
      ["dup__string", "$dup[string]"],
      ["pair__i32__string", "$pair[i32, string]"],
    ]);
    // The generic inventory dedups by item and keeps first-door order.
    assert.deepEqual(surface.genericItems, ["dup", "pair"]);
  });

  it("a door whose shapes leave the flat boundary set narrows out of the surface", () => {
    // Array[string] and a struct parameter are outside the door boundary
    // set: the producer refuses one at the seed, a hand-built record just
    // narrows — the surface leaves the door out rather than guessing a
    // spelling, and the spellable doors beside it stay.
    const wasm = compileLib(
      [
        "pub struct P { x: i32, y: i32 }",
        "pub fn area(p: P) -> i32 { p.x + p.y }",
        "pub fn join(v: Array[string]) -> i32 { v.len() }",
        "pub fn twice(x: i32) -> i32 { x * 2 }",
      ].join("\n"),
    );
    const surface = generateLinkDepSurface({ name: "shapes", wasm })!;
    assert.equal(
      surface.source,
      [
        "// The link surface of shapes — generated from the dependency's own",
        "// rho_abi section (the truth), not from its sources. Do not edit: the",
        "// signatures are what the dependency shipped; a stale copy refuses at",
        "// the link verification instead of type-checking against one.",
        "",
        'extern "rho.link.shapes" fn twice(x: i32) -> i32;',
        "",
      ].join("\n"),
    );
    assert.deepEqual([...surface.externWasmFields], [["twice", "$twice"]]);
  });

  it("a module without a readable section, or without a link record, generates nothing", () => {
    // A header-only module: nothing to read.
    assert.equal(
      generateLinkDepSurface({
        name: "x",
        wasm: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
      }),
      undefined,
    );
    // A plain program build carries a section but no link record — the
    // consumer's refusal names the fix.
    const app = compile("fn main() -> i32 { 0 }");
    assert.ok(app.ok && app.wasm);
    assert.equal(
      readRhoAbi(app.wasm)!.link,
      undefined,
      "the program build writes no link record",
    );
    assert.equal(
      generateLinkDepSurface({ name: "app", wasm: app.wasm }),
      undefined,
    );
  });

  it("the surface's door rows carry the section's own signature hashes", () => {
    const wasm = compileLib("pub fn twice(x: i32) -> i32 { x * 2 }");
    const abi = readRhoAbi(wasm)!;
    const surface = generateLinkDepSurface({ name: "util", wasm })!;
    const door = abi.link!.doors.find((d) => d.name === "$twice")!;
    assert.equal(surface.externWasmFields.get("twice"), "$twice");
    // The consumer verifies its copy against this hash at link time.
    assert.equal(
      door.signatureHash,
      signatureContentHash(
        abi.exports.find((e) => e.name === "twice")!.params,
        abi.exports.find((e) => e.name === "twice")!.result,
      ),
    );
  });
});

describe("linkdeps: the two-module run", () => {
  it("a consumer compiles against the generated surface and answers through the dependency's doors, leak-free", async () => {
    const lib = compileLib(
      [
        "pub fn twice(x: i32) -> i32 { x * 2 }",
        'pub fn shout(s: string) -> string { s + "!" }',
        "pub fn dup[T](x: T) -> T { let a = x; a }",
      ].join("\n"),
      ["dup[i32]"],
    );
    const surface = generateLinkDepSurface({ name: "util", wasm: lib })!;
    const main =
      'import "util";\nfn main() -> i32 { return util.twice(20) + util.dup__i32(10); }';
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: () => null,
      linkDeps: [{ name: "util", wasm: lib }],
    });
    assert.equal(
      project.result.ok,
      true,
      `the consumer failed: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );
    // The consumer's import table binds the surface's doors under the link
    // module key — every bound name is one of the map's wasm fields (the
    // unused externs the main body never calls prune out of the section).
    const fieldNames = new Set(surface.externWasmFields.values());
    const imports = WebAssembly.Module.imports(
      new WebAssembly.Module(project.result.wasm!.slice()),
    )
      .filter((imp) => imp.module === "rho.link.util")
      .map((imp) => imp.name);
    assert.ok(
      imports.includes("$twice") && imports.includes("$dup[i32]"),
      "the called doors bind",
    );
    for (const name of imports) {
      assert.ok(fieldNames.has(name), `${name} is one of the surface's doors`);
    }
    // The whole system runs: the doors forward to the dependency's real
    // bodies, the program answers 40 + 10.
    const dep = (await WebAssembly.instantiate(lib.slice(), {})).instance;
    const doors: Record<string, WebAssembly.ExportValue> = {};
    for (const [, field] of surface.externWasmFields) {
      const fn = dep.exports[field];
      assert.ok(fn !== undefined, `the dependency exports its door '${field}'`);
      doors[field] = fn;
    }
    const { instance: consumer } = await WebAssembly.instantiate(
      project.result.wasm!.slice(),
      {
        "rho.link.util": doors,
        wasi_snapshot_preview1: {
          fd_write: () => 0,
          fd_read: () => 0,
          proc_exit: () => {
            throw new Error("proc_exit");
          },
        },
      },
    );
    assert.equal((consumer.exports["main"] as () => number)(), 50);
    assert.equal(
      (consumer.exports["__rho_live_objects"] as () => number)(),
      0,
      "the linked run leaks nothing",
    );
    assert.equal(
      (dep.exports["__rho_live_objects"] as () => number)(),
      0,
      "the dependency leaks nothing",
    );
  });
});
