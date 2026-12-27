/**
 * The consumer side of the binary link (linkdeps.ts): the door-key helpers
 * (`linkDoorRhoName`, `linkDoorIsGeneric`, `linkDoorItemName`) and the
 * generated surface module a consuming build compiles against. The surface
 * is read off a dependency's own `rho_abi` link record — every fixture below
 * is a real compiled library, never a hand-spelled copy — and spells the
 * export boundary's own set: the composites in rho's own type grammar, the
 * named shapes as the `pub` declarations the signatures need beside them,
 * the `canonical-flat` dep's heap shapes kept out. The run legs wire the
 * whole two-module system — the consumer type-checks against the generated
 * externs, the loader chains core, dependency and app — and the last
 * describe pins the door law itself: a `rho.link.*` extern's signature (the
 * generated surface's, and a hand-written one's) carries the export
 * boundary's own set on both positions.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  check,
  readRhoAbi,
  registerLinkTypes,
  signatureContentHash,
} from "../src/index.js";
import {
  generateLinkDepSurface,
  linkDoorIsGeneric,
  linkDoorItemName,
  linkDoorRhoName,
} from "../src/linkdeps.js";

/** Compile a library build, failing loudly on anything but clean wasm bytes. */
function compileLib(
  source: string,
  libInstantiate?: string[],
  extraBuild?: { canonical?: "flat" | "off"; dynamicCore?: boolean; poolBase?: number },
): Uint8Array {
  const result = compile(source, {
    build: {
      library: true,
      ...(libInstantiate !== undefined ? { libInstantiate } : {}),
      ...extraBuild,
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

  it("the surface spells the whole boundary set: the named shapes ride before the doors, first reach first", () => {
    // The door is the export another rho module calls — the same body, the
    // same conversion machinery both sides compiled from the rows — so the
    // surface spells the export boundary's own set, no new syntax: the
    // composites in rho's own type grammar, and a named shape (a struct, an
    // enum, an extern type) spells the `pub` declaration the signatures
    // need beside them, in first-reach order, one declaration per name.
    const wasm = compileLib(
      [
        "pub struct P { x: i32, y: i32 }",
        "pub enum Shape { Dot(i32), Msg(string) }",
        "pub fn area(p: P) -> i32 { p.x + p.y }",
        "pub fn shape() -> Shape { Shape.Dot(1) }",
        "pub fn names() -> Array[string] { Array.new() }",
        "pub fn find(s: string) -> Option[string] { None }",
        "pub fn parse(s: string) -> Result[i32, string] { Ok(1) }",
        "pub fn counts() -> Map[string, i32] { Map.new() }",
        "pub fn tags() -> Set[string] { Set.new() }",
        "pub fn pair() -> (i32, string) { (1, \"a\") }",
        "pub fn rows(v: Array[P]) -> i32 { v.len() }",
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
        "pub struct P { x: i32, y: i32 }",
        "pub enum Shape { Dot(i32), Msg(string) }",
        "",
        'extern "rho.link.shapes" fn area(p: P) -> i32;',
        'extern "rho.link.shapes" fn shape() -> Shape;',
        'extern "rho.link.shapes" fn names() -> Array[string];',
        'extern "rho.link.shapes" fn find(s: string) -> Option[string];',
        'extern "rho.link.shapes" fn parse(s: string) -> Result[i32, string];',
        'extern "rho.link.shapes" fn counts() -> Map[string, i32];',
        'extern "rho.link.shapes" fn tags() -> Set[string];',
        'extern "rho.link.shapes" fn pair() -> (i32, string);',
        'extern "rho.link.shapes" fn rows(v: Array[P]) -> i32;',
        "",
      ].join("\n"),
    );
    assert.deepEqual(
      [...surface.externWasmFields],
      [
        ["area", "$area"],
        ["shape", "$shape"],
        ["names", "$names"],
        ["find", "$find"],
        ["parse", "$parse"],
        ["counts", "$counts"],
        ["tags", "$tags"],
        ["pair", "$pair"],
        ["rows", "$rows"],
      ],
    );
  });

  it("an extern handle rides the `extern \"ns\" type` declaration the position needs", () => {
    // The handle's row is self-contained (namespace and declared name), so
    // the declaration always spells.
    const wasm = compileLib(
      [
        'extern "env" type Decoder;',
        "pub fn dec(d: Decoder) -> i32 { 0 }",
      ].join("\n"),
    );
    const surface = generateLinkDepSurface({ name: "faces", wasm })!;
    assert.equal(
      surface.source,
      [
        "// The link surface of faces — generated from the dependency's own",
        "// rho_abi section (the truth), not from its sources. Do not edit: the",
        "// signatures are what the dependency shipped; a stale copy refuses at",
        "// the link verification instead of type-checking against one.",
        "",
        'extern "env" type Decoder;',
        "",
        'extern "rho.link.faces" fn dec(d: Decoder) -> i32;',
        "",
      ].join("\n"),
    );
  });

  it("a door whose row cannot name its type narrows out of the surface", () => {
    // The packed-element array's record carries its element stride alone —
    // no spelling names the type it carried — so the surface leaves that
    // door out rather than guessing; the spellable doors beside it stay.
    // (The producer never writes one for a listed item — the packed kind
    // crosses OUT only, and the export's rows spell it — the consumer's
    // plain call cannot name it, and a hand-built record just narrows.)
    const wasm = compileLib(
      [
        "#[repr(packed)]",
        "pub struct Packed { a: i32, b: i32 }",
        "pub fn take() -> Array[Packed] { Array.new() }",
        "pub fn twice(x: i32) -> i32 { x * 2 }",
      ].join("\n"),
    );
    const surface = generateLinkDepSurface({ name: "packed", wasm })!;
    assert.equal(
      surface.source,
      [
        "// The link surface of packed — generated from the dependency's own",
        "// rho_abi section (the truth), not from its sources. Do not edit: the",
        "// signatures are what the dependency shipped; a stale copy refuses at",
        "// the link verification instead of type-checking against one.",
        "",
        'extern "rho.link.packed" fn twice(x: i32) -> i32;',
        "",
      ].join("\n"),
    );
    assert.deepEqual([...surface.externWasmFields], [["twice", "$twice"]]);
  });

  it("a canonical-flat dep's surface keeps every heap shape out: its composite GROUP crossings ride the flat expansion", () => {
    // The `canonical-flat` policy row names the dep's wire: its composite
    // GROUP crossings ride the flat member expansion — a multi-value call
    // convention the consumer's plain call does not speak — so the surface
    // spells the flat kinds only. The same source without the policy spells
    // the heap shapes whole.
    const src = [
      "pub struct P { x: i32, y: i32 }",
      "pub fn area(p: P) -> i32 { p.x + p.y }",
      "pub fn twice(x: i32) -> i32 { x * 2 }",
      "pub fn names() -> Array[string] { Array.new() }",
    ].join("\n");
    const flat = compileLib(src, undefined, { canonical: "flat" });
    const flatSurface = generateLinkDepSurface({ name: "wire", wasm: flat })!;
    assert.ok(
      flatSurface.source.includes('extern "rho.link.wire" fn twice(x: i32) -> i32;'),
      "the flat kind crosses either way",
    );
    assert.ok(!flatSurface.source.includes("pub struct"), "no declaration survives the flat wire");
    assert.ok(!flatSurface.source.includes("fn area("), "the struct door keeps out");
    assert.ok(!flatSurface.source.includes("fn names("), "the Array[string] door keeps out");
    assert.deepEqual([...flatSurface.externWasmFields], [["twice", "$twice"]]);

    const heap = compileLib(src);
    const heapSurface = generateLinkDepSurface({ name: "wire", wasm: heap })!;
    assert.ok(heapSurface.source.includes("pub struct P { x: i32, y: i32 }"));
    assert.ok(heapSurface.source.includes('extern "rho.link.wire" fn area(p: P) -> i32;'));
    assert.ok(heapSurface.source.includes('extern "rho.link.wire" fn names() -> Array[string];'));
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

/** The chain's WASI shims: every linked module's subset, answering nothing. */
const WASI = {
  wasi_snapshot_preview1: {
    fd_write(): number {
      return 8;
    },
    fd_read(): number {
      return 8;
    },
    proc_exit(): void {
      throw new Error("exit");
    },
  },
};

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

  it("a composite door crosses the shared heap whole: a struct rides out and home through the real bodies, leak-free", async () => {
    // The door law's own run: the dep exports struct doors (`mk` answers a
    // fresh P, `bump` takes one and answers a new one), the surface spells
    // them with the `pub struct P` declaration, and the consumer compiles
    // against it — constructs P from the surface's own declaration, hands
    // it through a door parameter, and takes the dep's P home. The chain
    // wiring is the loader's: one core instance (the provider build), the
    // shared memory grown over both pools, the bump heap aimed above them,
    // the dep's registry rows resolved through the core's intern, the dep
    // against the core, the app against core plus doors.
    const dep = compileLib(
      [
        "pub struct P { x: i32, y: i32 }",
        "pub fn mk(x: i32, y: i32) -> P { P { x, y } }",
        "pub fn bump(p: P) -> P { P { x: p.x + 1, y: p.y + 1 } }",
        "pub fn area(p: P) -> i32 { p.x * p.y }",
        "pub fn twice(x: i32) -> i32 { x * 2 }",
      ].join("\n"),
      undefined,
      { dynamicCore: true, poolBase: 65536 },
    );
    const surface = generateLinkDepSurface({ name: "util", wasm: dep })!;
    assert.ok(
      surface.source.includes("pub struct P { x: i32, y: i32 }") &&
        surface.source.includes('extern "rho.link.util" fn bump(p: P) -> P;'),
      "the composite doors spell",
    );
    const main = [
      "import \"util\";",
      "fn main() -> i32 {",
      "  let mine = util.P { x: 6, y: 7 };",
      "  let bigger = util.bump(mine);",
      "  let theirs = util.mk(2, 5);",
      "  return util.area(bigger) + util.area(theirs) + util.twice(10);",
      "}",
    ].join("\n");
    const app = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: () => null,
      linkDeps: [{ name: "util", wasm: dep }],
      build: { dynamicCore: true, poolBase: 131072 },
    });
    assert.equal(
      app.result.ok,
      true,
      `the consumer failed: ${app.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );

    // The core instance: the provider build over a trivial anchor — the
    // shared memory, the runtime globals and every module-independent
    // helper the dynamic modules import.
    const provider = compile("pub fn anchor() -> i32 { 7 }", {
      build: { coreProvider: true, library: true },
    });
    assert.equal(provider.ok, true, `the provider build failed: ${provider.diagnostics.map((d) => d.message).join("; ")}`);
    assert.ok(provider.wasm, "expected provider wasm bytes");
    const core = (await WebAssembly.instantiate(provider.wasm.slice(), WASI))
      .instance.exports;
    const memory = core["memory"] as WebAssembly.Memory;
    // Both pools sit at their build's window (the dep at 65536, the app at
    // 131072); the shared bump heap starts above them, at the next page.
    const heapTop = 196608;
    if (memory.buffer.byteLength < heapTop + 65536) {
      memory.grow(Math.ceil((heapTop + 65536) / 65536) - memory.buffer.byteLength / 65536);
    }
    (core["g_heap_ptr"] as WebAssembly.Global).value = heapTop;
    // The dep's registry rows resolve through the core's intern before the
    // dep instantiates — P's structural hash answers the one canonical id.
    registerLinkTypes(core, [dep]);

    const depInstance = (
      await WebAssembly.instantiate(dep.slice(), { "rho.core": core, ...WASI })
    ).instance;
    const doors: Record<string, WebAssembly.ExportValue> = {};
    for (const [, field] of surface.externWasmFields) {
      const fn = depInstance.exports[field];
      assert.ok(fn !== undefined, `the dependency exports its door '${field}'`);
      doors[field] = fn;
    }
    const { instance: consumer } = await WebAssembly.instantiate(
      app.result.wasm!.slice(),
      { "rho.core": core, "rho.link.util": doors, ...WASI },
    );
    // 7*8 (the consumer's P bumps through the dep's body) + 2*5 (the dep's
    // P comes home) + 20 — every door's conversion rode the rows.
    assert.equal((consumer.exports["main"] as () => number)(), 86);
    assert.equal(
      (consumer.exports["__rho_live_objects"] as () => number)(),
      0,
      "the consumer leaks nothing across the composite crossings",
    );
    assert.equal(
      (depInstance.exports["__rho_live_objects"] as () => number)(),
      0,
      "the dependency leaks nothing",
    );
    assert.equal(
      (core["__rho_live_objects"] as () => number)(),
      0,
      "the core's shared heap holds nothing back",
    );
  });
});

describe("the door law: a rho.link.* extern's signature carries the export boundary's own set", () => {
  /** Check a source whose externs face the doors, returning its diagnostics. */
  function doorDiagnostics(source: string): { ok: boolean; text: string } {
    const result = check(source, { path: "/t/main.rho" });
    return { ok: result.ok, text: JSON.stringify(result.diagnostics) };
  }

  it("the whole export boundary set passes on both positions — the door is the export another module calls", () => {
    const r = doorDiagnostics(
      [
        "pub struct P { x: i32, y: i32 }",
        "pub enum E { Dot(i32), Msg(string) }",
        'extern "env" type Decoder;',
        'extern "rho.link.util" fn area(p: P) -> i32;',
        'extern "rho.link.util" fn make(x: i32, y: i32) -> P;',
        'extern "rho.link.util" fn shape() -> E;',
        'extern "rho.link.util" fn names() -> Array[string];',
        'extern "rho.link.util" fn rows(v: Array[P]) -> i32;',
        'extern "rho.link.util" fn find(s: string) -> Option[string];',
        'extern "rho.link.util" fn parse(s: string) -> Result[i32, string];',
        'extern "rho.link.util" fn counts() -> Map[string, i32];',
        'extern "rho.link.util" fn tags(s: Set[string]) -> i32;',
        'extern "rho.link.util" fn pair() -> (i32, string);',
        'extern "rho.link.util" fn dec(d: Decoder) -> i32;',
        'extern "rho.link.util" fn hold(d: dynamic) -> dynamic;',
        'extern "rho.link.util" fn blob(v: Bytes) -> Bytes;',
        'extern "rho.link.util" fn mix(a: i64, b: f32) -> f64;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(r.ok, true, r.text);
  });

  it("an fn value refuses at either position (E0246) — the invoke set never runs at a door", () => {
    // `(i32) -> i32` is inside the invoke set the HOST extern's fn
    // parameters check (that face accepts it); the door refuses the KIND:
    // no table the two modules share carries a callable either way.
    const param = doorDiagnostics(
      'extern "rho.link.util" fn cb(f: (i32) -> i32) -> i32;\nfn main() -> i32 { 0 }',
    );
    assert.equal(param.ok, false, param.text);
    assert.match(param.text, /E0246/);
    assert.match(param.text, /takes an 'fn' parameter/);
    assert.match(param.text, /no shared table/);

    const result = doorDiagnostics(
      'extern "rho.link.util" fn get() -> (i32) -> i32;\nfn main() -> i32 { 0 }',
    );
    assert.equal(result.ok, false, result.text);
    assert.match(result.text, /E0246/);
    assert.match(result.text, /returns an 'fn' value/);
  });

  it("a value struct refuses with the door's own voice (E0214) — the flat wire is the host boundary's, never a door's", () => {
    const r = doorDiagnostics(
      "value struct V { x: i32 }\nextern \"rho.link.util\" fn take(v: V) -> i32;\nfn main() -> i32 { 0 }",
    );
    assert.equal(r.ok, false, r.text);
    assert.match(r.text, /E0214/);
    assert.match(r.text, /link doors cannot take or return 'V'/);
    assert.match(r.text, /narrow the door to a plain struct's shape/);
    assert.match(
      r.text,
      /a door between two modules spells no member list the caller's plain call could speak/,
    );
    // The flat-cure clause is the host boundaries' own voice: a door's
    // message names no `[abi] canonical = "flat"` build.
    assert.doesNotMatch(r.text, /canonical = "flat"/);
  });

  it("an inline enum refuses with the door's own voice (E0217)", () => {
    const r = doorDiagnostics(
      'extern "rho.link.util" fn find(x: i32) -> Option[i32];\nfn main() -> i32 { 0 }',
    );
    assert.equal(r.ok, false, r.text);
    assert.match(r.text, /E0217/);
    assert.match(r.text, /link doors cannot take or return 'Option\[i32\]'/);
    assert.match(r.text, /narrow the door to a plain struct's shape/);
    assert.doesNotMatch(r.text, /canonical = "flat"/);
  });

  it("a packed-element array parameter refuses: the kind crosses OUT only (E0207)", () => {
    // Direct, and through a shape the parameter builds — the closure walk
    // below would admit the member, so the gate runs first.
    const direct = doorDiagnostics(
      [
        "#[repr(packed)]",
        "pub struct Packed { a: i32, b: i32 }",
        'extern "rho.link.util" fn take(v: Array[Packed]) -> i32;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(direct.ok, false, direct.text);
    assert.match(direct.text, /E0207/);
    assert.match(direct.text, /takes a 'Array\[Packed\]' parameter/);
    assert.match(direct.text, /crosses OUT only/);

    const nested = doorDiagnostics(
      [
        "#[repr(packed)]",
        "pub struct Packed { a: i32, b: i32 }",
        "pub struct Wrap { xs: Array[Packed] }",
        'extern "rho.link.util" fn take(w: Wrap) -> i32;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(nested.ok, false, nested.text);
    assert.match(nested.text, /E0207/);
    assert.match(nested.text, /takes a 'Wrap' parameter/);
    assert.match(nested.text, /crosses OUT only/);
  });

  it("the table edge refuses with the door voice (E0207)", () => {
    const r = doorDiagnostics(
      [
        "pub struct Day { high: i32, low: i32 }",
        'extern "rho.link.util" fn take(t: Map[i32, Array[Day]]) -> i32;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(r.ok, false, r.text);
    assert.match(r.text, /E0207/);
    assert.match(r.text, /Map or Set whose values reach an Array over a struct/);
    assert.match(r.text, /gather the rows as an Array of structs/);
  });

  it("the closure walk runs at the door: privacy (E0233) and the member law (E0234)", () => {
    const privacy = doorDiagnostics(
      [
        "struct Inner { x: i32 }",
        "pub struct Outer { i: Inner }",
        'extern "rho.link.util" fn take(o: Outer) -> i32;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(privacy.ok, false, privacy.text);
    assert.match(privacy.text, /E0233/);
    assert.match(privacy.text, /reaches 'Inner', which is not pub/);

    const member = doorDiagnostics(
      [
        "pub struct S { v: V128 }",
        'extern "rho.link.util" fn take(s: S) -> i32;',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(member.ok, false, member.text);
    assert.match(member.text, /E0234/);
    assert.match(member.text, /S\.v → V128/);
  });

  it("a shape outside the boundary set refuses with the door voice (E0207)", () => {
    const r = doorDiagnostics(
      'extern "rho.link.util" fn take(v: V128) -> i32;\nfn main() -> i32 { 0 }',
    );
    assert.equal(r.ok, false, r.text);
    assert.match(r.text, /E0207/);
    assert.match(r.text, /a link door's signature carries the export boundary's own set/);
  });

  it("the host extern's own law still runs beside the door law — the routing keys on the module", () => {
    // A composite RESULT stays outside the host extern's set (the flat
    // results only), while the same shape passes at a door.
    const host = doorDiagnostics(
      "pub struct P { x: i32, y: i32 }\nextern \"env\" fn make() -> P;\nfn main() -> i32 { 0 }",
    );
    assert.equal(host.ok, false, host.text);
    assert.match(host.text, /E0207/);
    assert.match(host.text, /extern results support/);

    const door = doorDiagnostics(
      "pub struct P { x: i32, y: i32 }\nextern \"rho.link.util\" fn make() -> P;\nfn main() -> i32 { 0 }",
    );
    assert.equal(door.ok, true, door.text);
  });
});
