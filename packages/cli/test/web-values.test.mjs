/**
 * Black-box tests of `rho build --web` over the composite boundary cells
 * (the rho_abi v1 composite kinds): structs as plain objects field by field (nested
 * included), enums as variant-name strings or tagged `{ tag, f0, ... }`
 * objects, `Option` as `T | null`, and `Result` as the Ok value or a thrown
 * `RhoError` carrying the converted Err payload (a parameter's Err arm hands
 * the class back). Each cell round-trips both directions, every wrong call
 * fails with a TypeError naming the parameter (and the path it failed at)
 * without trapping the module, and the generated .d.ts spells the shapes a
 * strict consumer compiles.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace } from "./std-fixture.mjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const rootDir = new URL("../../../", import.meta.url).pathname;


const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-values-"));
  declareWorkspace(dir, ["web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web into `dir`, then import the generated glue. */
async function buildAndLoad(dir, source, loadOptions) {
  const rhoFile = join(dir, "mod.rho");
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "mod.js")).href);
  const wasm = readFileSync(join(dir, "mod.wasm"));
  return {
    app: await glue.loadMod(wasm, loadOptions),
    dts: readFileSync(join(dir, "mod.d.ts"), "utf8"),
    mod: glue,
  };
}

const VALUES_SOURCE = [
  "pub struct Point {",
  "  x: f64,",
  "  y: f64,",
  "  label: string,",
  "}",
  "pub struct Line {",
  "  a: Point,",
  "  b: Point,",
  "}",
  "pub enum Shape {",
  "  Circle(f64),",
  "  Pigment(string, i32),",
  "  Bare,",
  "}",
  "fn main() -> i32 { 0 }",
  "pub fn swap(p: Point) -> Point {",
  "  Point { x: p.y, y: p.x, label: p.label }",
  "}",
  "pub fn ends(l: Line) -> Line {",
  "  Line { a: l.b, b: l.a }",
  "}",
  "pub fn area(s: Shape) -> f64 {",
  "  match s {",
  "    Shape.Circle(r) => 3.0 * r * r,",
  "    Shape.Pigment(text, n) => n as f64,",
  "    Shape.Bare => 0.0,",
  "  }",
  "}",
  "// The boundary Options ride the BOXED flavor (a string payload): the",
  "// scalar Option[i32] is an INLINE enum now and cannot cross (E0223).",
  "pub fn find(v: i32) -> Option[string] {",
  '  if v > 0 { Some("hit") } else { None }',
  "}",
  "pub fn divide(a: i32, b: i32) -> Result[i32, string] {",
  '  if b == 0 { Result.Err("div by zero") } else { Result.Ok(a / b) }',
  "}",
  "pub fn relay(r: Result[i32, string]) -> Result[i32, string] { r }",
  "pub fn unwrapOr(o: Option[string], d: string) -> string {",
  "  match o {",
  "    Option.Some(v) => v,",
  "    Option.None => d,",
  "  }",
  "}",
  "pub fn unwrapPoint(o: Option[Point], d: f64) -> f64 {",
  "  match o {",
  "    Option.Some(p) => p.x,",
  "    Option.None => d,",
  "  }",
  "}",
  "pub fn id64(v: i64) -> i64 { v }",
  "pub fn reject(p: Point) -> Result[i32, Point] {",
  "  if p.x < 0.0 { Result.Err(p) } else { Result.Ok(p.x as i32) }",
  "}",
  "",
].join("\n");

describe("web glue: the composite mappings through load()", () => {
  it("a struct round-trips as a plain object, field by field, nested included", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, VALUES_SOURCE);
      // Flat struct, both directions (the label survives the UTF-8 hop).
      assert.deepEqual(app.swap({ x: 1, y: 2, label: "héllo" }), { x: 2, y: 1, label: "héllo" });
      // Nested struct: Line carries two Points.
      const line = {
        a: { x: 0, y: 0, label: "o" },
        b: { x: 3, y: 4, label: "p" },
      };
      assert.deepEqual(app.ends(line), {
        a: { x: 3, y: 4, label: "p" },
        b: { x: 0, y: 0, label: "o" },
      });
      assert.equal(app.liveObjects(), 0, "no object left behind on either side");
    });
  });

  it("an enum round-trips: payload-less variants as strings, payload variants as tagged objects", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, VALUES_SOURCE);
      // Parameter side: all three arms.
      assert.equal(app.area({ tag: "Circle", f0: 2 }), 12);
      assert.equal(app.area({ tag: "Pigment", f0: "red", f1: 7 }), 7);
      assert.equal(app.area("Bare"), 0);
      // Result side: the raw wasm level is one pointer, the glue reads the
      // tag; area returns f64 so echo the tagged shape through a second
      // export is covered by the compiler-level raw tests — here the
      // parameter arms pin the mapping both ways through `area`.
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Option round-trips: Some carries the value, None reads null", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, VALUES_SOURCE);
      assert.equal(app.find(5), "hit");
      assert.equal(app.find(0), null);
      assert.equal(app.liveObjects(), 0);
    });
  });

  it("Result: Ok resolves to the value, Err throws RhoError carrying the payload", async () => {
    await inScratch(async (dir) => {
      const { app, mod } = await buildAndLoad(dir, VALUES_SOURCE);
      assert.equal(app.divide(8, 2), 4);
      try {
        app.divide(1, 0);
        assert.fail("the Err arm must throw");
      } catch (e) {
        assert.equal(e.name, "RhoError", "the stable error name");
        assert.ok(e instanceof mod.ModRhoError, "the glue's own, module-named class");
        assert.equal(e.payload, "div by zero");
        assert.equal(e.message.length > 0, true, "a summary message rides along");
      }
      // A parameter's Err arm hands the class back: the module relays it.
      const err = new mod.ModRhoError("relay me");
      try {
        app.relay(err);
        assert.fail("a relayed Err must throw on the way out");
      } catch (e) {
        assert.ok(e instanceof mod.ModRhoError);
        assert.equal(e.payload, "relay me");
      }
      assert.equal(app.relay(3), 3, "the Ok arm hands back unchanged");
      assert.equal(app.liveObjects(), 0, "no leak on either arm");
    });
  });

  it("an Option parameter maps null to None, an i64 rides bigint-exact edges, and a struct Err payload converts", async () => {
    // The cells the round-trip tests cannot reach: `find` only returns an
    // Option (result side None -> null), so the PARAMETER side of the same
    // mapping — null to None, a plain value to Some, over scalar and struct
    // inners — gets its own exports here; i64 crosses as a bigint whose
    // magnitude JS numbers cannot hold; and a Result whose Err payload is a
    // struct hands the converted object to the thrown RhoError.
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, VALUES_SOURCE);
      // Option parameters: null is None (the default answers), a value is Some.
      assert.equal(app.unwrapOr(null, "d"), "d");
      assert.equal(app.unwrapOr("s", "d"), "s");
      // Over a struct inner: null -> None -> the default; an object -> Some.
      assert.equal(app.unwrapPoint(null, 9.5), 9.5);
      assert.equal(app.unwrapPoint({ x: 1.5, y: 2, label: "z" }, 9.5), 1.5);
      // A wrong inner value is refused by the path: the validator accepts
      // null as None and descends past the option shell for anything else,
      // so EVERY non-null garbage reports the inner phrase alone — the
      // phrase's "or null" suffix never reaches a TypeError (pinned as
      // emitted; the .d.ts carries the mapping's law instead).
      for (const garbage of [7, true, 1.5]) {
        assert.throws(
          () => app.unwrapOr(garbage, "d"),
          (e) => {
            assert.ok(e instanceof TypeError);
            assert.equal(
              e.message,
              "unwrapOr: parameter 'o' must be a string",
            );
            return true;
          },
        );
      }
      // i64 edges as exact bigints: past 2^53 both ways, and the i64 range
      // ends (the minimal value has no positive twin). The parameter law
      // rides scalars and slots alike: a safe integer number converts with
      // BigInt(v) on the way in, and the result answers bigint either way.
      assert.equal(app.id64(2n ** 53n + 1n), 2n ** 53n + 1n);
      assert.equal(app.id64(-(2n ** 53n) - 1n), -(2n ** 53n) - 1n);
      assert.equal(app.id64(-9223372036854775808n), -9223372036854775808n);
      assert.equal(app.id64(9223372036854775807n), 9223372036854775807n);
      assert.equal(app.id64(2 ** 53 - 1), 9007199254740991n);
      assert.equal(app.id64(-5), -5n);
      // A struct Err payload: the thrown RhoError carries the converted
      // object; the Ok arm answers with the scalar.
      try {
        app.reject({ x: -2, y: 0.5, label: "bad" });
        assert.fail("a struct Err payload must throw");
      } catch (e) {
        assert.equal(e.name, "RhoError");
        assert.deepEqual(e.payload, { x: -2, y: 0.5, label: "bad" });
      }
      assert.equal(app.reject({ x: 4, y: 0, label: "ok" }), 4);
      assert.equal(app.liveObjects(), 0, "nothing left live on either arm");
    });
  });

  it("every wrong composite argument fails with a TypeError naming the parameter and the path", async () => {
    await inScratch(async (dir) => {
      const { app } = await buildAndLoad(dir, VALUES_SOURCE);
      const bad = async (call, message) => {
        try {
          call();
          assert.fail(`expected a TypeError: ${message}`);
        } catch (e) {
          assert.equal(e.constructor.name, "TypeError", message);
          assert.match(e.message, message, "the message names parameter and path");
        }
      };
      // Missing field.
      await bad(() => app.swap({ x: 1, y: 2 }), /p\.label/);
      // Unknown property.
      await bad(() => app.swap({ x: 1, y: 2, label: "l", junk: 1 }), /p\.junk/);
      // Wrong field type, named by its path.
      await bad(() => app.swap({ x: 1, y: 2, label: 5 }), /p\.label/);
      // Not an object at all.
      await bad(() => app.swap(3), /p/);
      // Nested struct field, named by its path.
      await bad(() => app.ends({ a: { x: 0, y: 0, label: "o" }, b: { x: 1, y: 1 } }), /l\.b\.label/);
      // Enum: unknown variant name, payload variant spelled as a bare string,
      // missing payload field.
      await bad(() => app.area("Triangle"), /s/);
      await bad(() => app.area("Circle"), /s/);
      await bad(() => app.area({ tag: "Circle" }), /s/);
      await bad(() => app.area({ tag: "Circle", f0: 1, f1: 2 }), /s/);
      // Option: a wrong inner value is named.
      await bad(() => app.find("x"), /v/);
      // Result: the Ok arm is validated like any value.
      await bad(() => app.divide("x", 2), /a/);
      // The module never trapped: every later call still works.
      assert.equal(app.divide(4, 2), 2);
      assert.equal(app.liveObjects(), 0, "a refused call allocated nothing");
    });
  });

  it("the generated .d.ts spells the composite shapes", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, VALUES_SOURCE);
      assert.match(dts, /export interface ModPoint \{[\s\S]*?x: number;[\s\S]*?label: string;/, "the struct's interface, named after the module");
      assert.match(dts, /export interface ModLine \{[\s\S]*?a: ModPoint;[\s\S]*?b: ModPoint;/, "a nested struct's interface");
      assert.match(
        dts,
        /export type ModShape =\n(\s+\| .*\n?)+/,
        "the enum's discriminated union",
      );
      assert.match(dts, /\| "Bare";/, "a payload-less variant is its name string");
      assert.match(dts, /\{ tag: "Pigment"; f0: string; f1: number \}/, "a payload variant's fields");
      assert.match(dts, /find\(v: number\): string \| null;/, "Option spells T | null");
      assert.match(dts, /unwrapOr\(o: string \| null, d: string\): string;/, "an Option parameter takes T | null");
      assert.match(dts, /unwrapPoint\(o: ModPoint \| null, d: number\): number;/, "an Option over a struct parameter takes the module-prefixed struct | null");
      assert.match(dts, /divide\(a: number, b: number\): number;/, "a Result result spells the Ok arm");
      assert.match(dts, /@throws ModRhoError<string>/, "the Err arm rides a @throws doc");
      assert.match(dts, /@throws ModRhoError<ModPoint>/, "a struct Err payload names the prefixed struct");
      assert.match(dts, /relay\(r: number \| ModRhoError<string>\): number;/, "a Result parameter takes T | ModRhoError<E>");
      assert.match(dts, /id64\(v: bigint \| number\): bigint;/, "the i64 row: the safe-integer union on the parameter, the exact bigint on the result");
      assert.match(dts, /export declare class ModRhoError<E = unknown> extends Error/, "the typed error class, named after the module");
      assert.equal(dts.includes("any"), false, "no any anywhere");
    });
  });

  it("the module records the composite signatures in its rho_abi section", async () => {
    await inScratch(async (dir) => {
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, VALUES_SOURCE);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web");
      assert.equal(build.status, 0, build.stderr);
      const { readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR } = await import("@play-rho/compiler");
      const abi = readRhoAbi(readFileSync(join(dir, "mod.wasm")));
      assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, "the prologue's identity pair, the record grammar's numbering");
      const swap = abi.exports.find((e) => e.name === "swap");
      assert.deepEqual(swap.paramNames, ["p"], "the ABI source names ride the section");
      assert.equal(swap.params[0].kind, "struct");
      assert.equal(swap.params[0].name, "Point");
      assert.equal(swap.result.kind, "struct");
      const area = abi.exports.find((e) => e.name === "area");
      assert.equal(area.params[0].kind, "enum");
      const find = abi.exports.find((e) => e.name === "find");
      assert.equal(find.result.kind, "option");
      const divide = abi.exports.find((e) => e.name === "divide");
      assert.equal(divide.result.kind, "result");
      const names = abi.exports.map((e) => e.name);
      assert.ok(names.includes("rho_abi_alloc_obj"), "the shell allocator is exported");
    });
  });

  it("a struct with an unsupported field stays outside the boundary", async () => {
    await inScratch(async (dir) => {
      // A struct whose field is outside the boundary set (an array over
      // enum elements — Array[string] and Array over an exported struct
      // cross element by element now, an enum element has no element kind)
      // cannot cross: the checker refuses the export through the export
      // closure's member law (E0228), naming the path and the element law.
      const source = [
        "pub enum Tag {",
        "  A(string),",
        "}",
        "pub struct Bag {",
        "  items: Array[Tag],",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn take(b: Bag) -> i32 { b.items.len() }",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 1, "the export is refused");
      assert.match(
        `${build.stdout}${build.stderr}`,
        /takes a 'Bag' whose export closure carries a member that cannot cross the host boundary: Bag\.items → Array\[Tag\]/,
        "the refusal names the path and the member law",
      );
    });
  });

  it("an INLINE enum refuses the boundary, naming the boxing alternative", async () => {
    await inScratch(async (dir) => {
      // The scalar Options and the payload-less enum results are inline
      // enums (a group of scalar words the host ABI does not carry): each
      // build refuses at the boundary with E0223, naming the carrier.
      const sources = [
        [
          "fn main() -> i32 { 0 }",
          "pub fn find(v: i32) -> Option[i32] {",
          "  if v > 0 { Some(v) } else { None }",
          "}",
          "",
        ].join("\n"),
        [
          "enum Tag3 { First, Second, Third }",
          "fn main() -> i32 { 0 }",
          "pub fn tagPick(v: i32) -> Tag3 {",
          "  match v % 3 { 0 => Tag3.First, 1 => Tag3.Second, _ => Tag3.Third }",
          "}",
          "",
        ].join("\n"),
      ];
      for (const source of sources) {
        const rhoFile = join(dir, "mod.rho");
        writeFileSync(rhoFile, source);
        const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web");
        assert.equal(build.status, 1, "the inline-enum export is refused");
        assert.match(`${build.stdout}${build.stderr}`, /error\[E0223\]/, "the refusal is E0223");
        assert.match(
          `${build.stdout}${build.stderr}`,
          /an inline enum is a group of scalar locals/,
          "the refusal names the inline representation",
        );
      }
    });
  });

  it("wide payloads cross the glue boundary both ways: Result[i64, string], mixed-width enum payloads", async () => {
    // The packed-layout cells that still cross boxed: a Result[i64, string]
    // keeps its wide Ok slot at the 8-aligned +16 (the descriptor records
    // it), the glue's BigInt accessors follow it, and a mixed-width enum
    // payload keeps every slot at its packed offset. The scalar Options and
    // the bare-variant enum result are INLINE enums now — they refuse the
    // boundary outright (pinned below), so their cells live on the boxed
    // flavors only. The descriptors' recorded offsets are asserted
    // alongside the value round-trips so the two cannot drift.
    await inScratch(async (dir) => {
      const source = [
        "pub enum Wide {",
        "  A(i64, f64, byte),",
        "  B(string),",
        "  C,",
        "  D(f64),",
        "}",
        "fn main() -> i32 { 0 }",
        "pub fn wideRes(a: i64) -> Result[i64, string] {",
        '  if a >= 0 { Result.Ok(a * 3) } else { Result.Err("negative") }',
        "}",
        "pub fn wideResParam(r: Result[i64, string]) -> i64 {",
        "  match r { Result.Ok(v) => v, Result.Err(e) => e.len() as i64 * -1 }",
        "}",
        "pub fn wideEcho(w: Wide) -> Wide {",
        "  match w {",
        "    Wide.A(a, b, c) => Wide.A(a, b, c),",
        "    Wide.B(s) => Wide.B(s),",
        "    Wide.C => Wide.C,",
        "    Wide.D(x) => Wide.D(x),",
        "  }",
        "}",
        "pub fn wideRead(w: Wide) -> f64 {",
        "  match w {",
        "    Wide.A(a, b, c) => b + a as f64 + c as f64,",
        "    Wide.D(x) => x,",
        "    _ => -1.0,",
        "  }",
        "}",
        "",
      ].join("\n");
      const rhoFile = join(dir, "mod.rho");
      writeFileSync(rhoFile, source);
      const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
      assert.equal(build.status, 0, build.stderr);
      const glue = await import(pathToFileURL(join(dir, "mod.js")).href);
      const app = await glue.loadMod(readFileSync(join(dir, "mod.wasm")));

      // The i64 parameter law inside the composites: a safe integer number
      // converts with BigInt(v) in a Result Ok arm and an enum payload
      // slot; reads answer bigint.
      assert.equal(app.wideRes(14), 42n);
      assert.deepEqual(
        app.wideEcho({ tag: "A", f0: 7, f1: 2.5, f2: 7 }),
        { tag: "A", f0: 7n, f1: 2.5, f2: 7 },
      );
      assert.equal(app.wideRead({ tag: "A", f0: 7, f1: 2.5, f2: 7 }), 2.5 + 7 + 7);
      // Result[i64, string]: Ok resolves bigint-exact, Err throws the
      // converted string; a parameter's Err arm hands the class back.
      assert.equal(app.wideRes(5n), 15n);
      try {
        app.wideRes(-3n);
        assert.fail("the Err arm must throw");
      } catch (e) {
        assert.equal(e.name, "RhoError");
        assert.equal(e.payload, "negative");
      }
      assert.equal(app.wideResParam(21n), 21n);
      assert.equal(app.wideResParam(new glue.ModRhoError("abcd")), -4n, "the Err arm hands the string back");
      // A mixed-width enum payload round-trips both ways (the A slots ride
      // the packed law; the recorded offsets are asserted below).
      assert.deepEqual(
        app.wideEcho({ tag: "A", f0: 9_000_000_000n, f1: 2.5, f2: 7 }),
        { tag: "A", f0: 9_000_000_000n, f1: 2.5, f2: 7 },
      );
      assert.deepEqual(app.wideEcho({ tag: "B", f0: "héllo" }), { tag: "B", f0: "héllo" });
      assert.equal(app.wideEcho("C"), "C");
      assert.deepEqual(app.wideEcho({ tag: "D", f0: -0.5 }), { tag: "D", f0: -0.5 });
      assert.equal(app.wideRead({ tag: "A", f0: 9_000_000_000n, f1: 2.5, f2: 7 }), 2.5 + 9e9 + 7);
      assert.equal(app.wideRead({ tag: "D", f0: -0.5 }), -0.5);
      assert.equal(app.liveObjects(), 0, "nothing left behind across every crossing");

      // The section records the packed offsets the glue just followed.
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(readFileSync(join(dir, "mod.wasm")));
      const res = abi.exports.find((e) => e.name === "wideRes").result;
      assert.equal(res.okOffset, 16, "Result[i64, string]'s Ok slot is +16");
      assert.equal(res.errOffset, 12, "the Err string slot stays narrow at +12");
      const wide = abi.exports.find((e) => e.name === "wideEcho").params[0];
      const aSlots = wide.variants.find((v) => v.name === "A").payloads.map((p) => p.offset);
      assert.deepEqual(
        aSlots,
        [16, 24, 32],
        "A(i64, f64, byte): the wide first slot pushes every slot to its 8-alignment",
      );
    });
  });
});

describe("web glue: the tuple and collection mappings through load()", () => {
  const TUPLES_SOURCE = [
    'import "std/iter";',
    "",
    "pub struct Point {",
    "  x: f64,",
    "  y: f64,",
    "}",
    "fn main() -> i32 { 0 }",
    "pub fn pair() -> (i32, string) {",
    '  (7, "seven")',
    "}",
    "pub fn echoPair(t: (i32, string)) -> (i32, string) {",
    "  t",
    "}",
    "pub fn names() -> Array[string] {",
    "  let mut a: Array[string] = Array.new();",
    '  a.push("alpha");',
    '  a.push("beta");',
    "  a",
    "}",
    "pub fn joinNames(xs: Array[string]) -> i32 {",
    "  let mut t = 0;",
    "  for x in xs {",
    "    t += x.len();",
    "  }",
    "  t",
    "}",
    "pub fn pts() -> Array[Point] {",
    "  let mut a: Array[Point] = Array.new();",
    "  a.push(Point { x: 1.5, y: 2.5 });",
    "  a.push(Point { x: -0.25, y: 4.0 });",
    "  a",
    "}",
    "pub fn distSum(ps: Array[Point]) -> f64 {",
    "  let mut t = 0.0;",
    "  for p in ps {",
    "    t += p.x + p.y;",
    "  }",
    "  t",
    "}",
    "pub fn total(m: Map[string, i32]) -> i32 {",
    "  let mut t = 0;",
    "  for kv in m {",
    "    t += kv.1;",
    "  }",
    "  t",
    "}",
    "pub fn build() -> Map[string, i32] {",
    "  let mut m: Map[string, i32] = Map.new();",
    '  m.set("a", 1);',
    '  m.set("b", 2);',
    '  m.set("c", 3);',
    "  m",
    "}",
    "pub fn pairMap(m: Map[string, Point]) -> f64 {",
    "  let mut t = 0.0;",
    "  for kv in m {",
    "    t += kv.1.x + kv.1.y;",
    "  }",
    "  t",
    "}",
    "pub fn tagsIn(s: Set[string]) -> i32 {",
    "  let mut n = 0;",
    "  for t in s {",
    "    n += 1;",
    '    if t == "keep" { n += 100; }',
    "  }",
    "  n",
    "}",
    "pub fn makeTags() -> Set[string] {",
    "  let mut s: Set[string] = Set.new();",
    '  s.add("keep");',
    '  s.add("drop");',
    "  s",
    "}",
    "pub fn echoSet(s: Set[string]) -> Set[string] {",
    "  s",
    "}",
    "pub fn echoInts(s: Set[i32]) -> Set[i32] {",
    "  s",
    "}",
    "",
  ].join("\n");

  it("a tuple crosses as the fixed-length array, both directions", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, TUPLES_SOURCE);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      assert.deepEqual(app.pair(), [7, "seven"]);
      assert.deepEqual(app.echoPair([3, "three"]), [3, "three"]);
      // A wrong arity is a TypeError naming the element position, before
      // anything crosses.
      assert.throws(
        () => app.echoPair([1]),
        /parameter 't' must be a \(i32, string\) tuple/,
        "a short tuple names the arity at the tuple itself",
      );
      assert.throws(
        () => app.echoPair([1, 2]),
        /parameter 't\.1' must be a string/,
        "a wrong element type names its position",
      );
      assert.match(dts, /echoPair\(t: \[number, string\]\): \[number, string\];/);
      assert.equal(app.liveObjects(), 0);
      // The section carries the tuple kind with the elements' recorded
      // offsets (the struct layout law: +12, then natural alignment).
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(wasm);
      const pair = abi.exports.find((e) => e.name === "echoPair").params[0];
      assert.equal(pair.kind, "tuple");
      assert.deepEqual(
        pair.elems.map((e) => [e.offset, e.value.kind]),
        [[12, "scalar"], [16, "string"]],
        "the tuple's elements ride their recorded offsets",
      );
      assert.equal(pair.elems[0].value.name, "i32");
    });
  });

  it("Array[string] and Array over an exported struct cross element by element, deep-copied", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, TUPLES_SOURCE);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      assert.deepEqual(app.names(), ["alpha", "beta"]);
      assert.equal(app.joinNames(["ab", "cd", "éf"]), 2 + 2 + 3);
      assert.throws(
        () => app.joinNames(["ok", 7]),
        /parameter 'xs\[1\]' must be a string/,
        "a wrong element names its index",
      );
      assert.deepEqual(app.pts(), [{ x: 1.5, y: 2.5 }, { x: -0.25, y: 4 }]);
      assert.equal(app.distSum([{ x: 1, y: 2 }, { x: 3, y: 4 }]), 10);
      assert.throws(
        () => app.distSum([{ x: 1, y: 2 }, { x: 1 }]),
        /parameter 'ps\[1\]\.y' must be/,
        "a wrong struct element names the element index and the field",
      );
      assert.match(dts, /names\(\): string\[\];/);
      assert.match(dts, /pts\(\): AppPoint\[\];|pts\(\): Ji79\w*Point\[\];|pts\(\): ModPoint\[\];/);
      assert.equal(app.liveObjects(), 0);
      // The section: Array[string] rides its own kind; Array[Point] spells
      // the element shape beside the kind.
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(wasm);
      assert.equal(abi.exports.find((e) => e.name === "names").result.kind, "array-string");
      const pts = abi.exports.find((e) => e.name === "distSum").params[0];
      assert.equal(pts.kind, "array-ref");
      assert.equal(pts.elem.kind, "struct");
      assert.equal(pts.elem.name, "Point");
    });
  });

  it("a Map parameter builds through the module's doors; a Map result reads in the table's own slot order", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, TUPLES_SOURCE);
      const wasm = readFileSync(join(dir, "mod.wasm"));
      assert.equal(app.total(new Map([["a", 1], ["b", 2], ["c", 3]])), 6);
      // The module's table walk answers the table's slot order — hash-table
      // order, deliberately unspecified (the same order rho's own iteration
      // answers) — so the result is judged by its entries, not their order.
      const built = app.build();
      assert.ok(built instanceof Map);
      assert.deepEqual(
        [...built.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
        [["a", 1], ["b", 2], ["c", 3]],
      );
      // A composite value: every entry builds its own Point (the deep-copy
      // law — one JS object under two keys builds twice, the reads stay
      // independent).
      const shared = { x: 1.5, y: -2.5 };
      assert.equal(app.pairMap(new Map([["p", shared], ["q", shared]])), 2 * (1.5 + -2.5));
      assert.equal(app.liveObjects(), 0);
      // Validation names the entry and its key/value path.
      assert.throws(
        () => app.total(new Map([[7, 1]])),
        /parameter 'm#0\.key' must be a string/,
        "a wrong key names the entry position",
      );
      assert.throws(
        () => app.total(new Map([["a", "x"]])),
        /parameter 'm#0' must be an i32/,
        "a wrong value names the entry position",
      );
      assert.throws(
        () => app.total("not a map"),
        /parameter 'm' must be a Map/,
        "a non-Map names the parameter",
      );
      assert.match(dts, /total\(m: Map<string, number>\): number;/);
      assert.match(dts, /build\(\): Map<string, number>;/);
      assert.match(dts, /pairMap\(m: Map<string, AppPoint>\): number;|pairMap\(m: Map<string, ModPoint>\): number;|pairMap\(m: Map<string, Ji79\w*Point>\): number;/);
      // The section: the map kind spells the key and value edges; the set
      // kind its element edge.
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(wasm);
      const total = abi.exports.find((e) => e.name === "total").params[0];
      assert.equal(total.kind, "map");
      assert.equal(total.key.kind, "string");
      assert.equal(total.value.kind, "scalar");
      assert.equal(total.value.name, "i32");
      const tags = abi.exports.find((e) => e.name === "echoSet").params[0];
      assert.equal(tags.kind, "set");
      assert.equal(tags.elem.kind, "string");
    });
  });

  it("a Set round-trips both ways, the elements the content law", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, TUPLES_SOURCE);
      assert.equal(app.tagsIn(new Set(["keep", "x"])), 102, "the element content crosses");
      const tags = app.makeTags();
      assert.ok(tags instanceof Set);
      assert.deepEqual([...tags].sort(), ["drop", "keep"]);
      const echoed = app.echoSet(new Set(["zz", "a"]));
      assert.ok(echoed instanceof Set);
      assert.deepEqual([...echoed].sort(), ["a", "zz"]);
      const ints = app.echoInts(new Set([41, 42, 43]));
      assert.ok(ints instanceof Set);
      assert.deepEqual([...ints].sort((a, b) => a - b), [41, 42, 43]);
      assert.throws(
        () => app.tagsIn(new Set(["ok", 7])),
        /parameter 's#1' must be a string/,
        "a wrong element names its entry position",
      );
      assert.equal(app.liveObjects(), 0);
      assert.match(dts, /tagsIn\(s: Set<string>\): number;/);
      assert.match(dts, /makeTags\(\): Set<string>;/);
      assert.match(dts, /echoInts\(s: Set<number>\): Set<number>;/);
    });
  });

  it("the tuple and collection declarations are strict-tsc clean", async () => {
    const tsc = join(rootDir, "node_modules", ".bin", "tsc");
    await inScratch(async (dir) => {
      await buildAndLoad(dir, TUPLES_SOURCE);
      // A strict consumer drives every new cell through its declared type:
      // the fixed-length tuple, the string array, the struct array, the Map
      // both directions and the Set.
      writeFileSync(
        join(dir, "consumer.ts"),
        [
          'import { loadMod } from "./mod.js";',
          "import { readFileSync } from 'node:fs';",
          "export async function main(): Promise<number> {",
          "  const app = await loadMod(readFileSync(new URL('./mod.wasm', import.meta.url)));",
          "  const p: [number, string] = app.pair();",
          "  const echoed: [number, string] = app.echoPair(p);",
          "  const names: string[] = app.names();",
          "  const pts = app.pts();",
          "  const first: number = pts[0]!.x;",
          "  const total: number = app.total(new Map<string, number>([['a', 1]]));",
          "  const built: Map<string, number> = app.build();",
          "  const tags: Set<string> = app.makeTags();",
          "  const n: number = app.tagsIn(tags);",
          "  return p[0]! + echoed[0]! + names.length + first + total + built.size + n;",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              noEmit: true,
              strict: true,
              types: ["node"],
              typeRoots: [join(rootDir, "node_modules", "@types")],
            },
            include: ["consumer.ts"],
          },
          null,
          2,
        ),
      );
      const proc = spawnSync(tsc, ["-p", join(dir, "tsconfig.json")], { encoding: "utf8" });
      assert.equal(
        proc.status,
        0,
        `strict tsc refused the declarations:\n${proc.stdout}${proc.stderr}`,
      );
    });
  });

  it("the collections cross OUT through an extern parameter: the host reads the decoded shapes", async () => {
    // The import side of the table: an extern's rich parameter arrives
    // DECODED — the tuple the fixed-length array, the element arrays
    // element by element, a Map read from the live table, a Set the same —
    // all under the borrow law (reads during the call, nothing live after).
    await inScratch(async (dir) => {
      const seen = {};
      const { app, dts } = await buildAndLoad(
        dir,
        [
          "pub struct Point {",
          "  x: f64,",
          "  y: f64,",
          "  label: string,",
          "}",
          'extern "env" fn takeAll(t: (i32, string), names: Array[string], pts: Array[Point], m: Map[string, i32], s: Set[string], w: Map[i32, i64]) -> i32;',
          "pub fn drive(t: (i32, string), names: Array[string], pts: Array[Point], m: Map[string, i32], s: Set[string], w: Map[i32, i64]) -> i32 {",
          "  takeAll(t, names, pts, m, s, w)",
          "}",
          "fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
        {
          imports: {
            env: {
              takeAll: (t, names, pts, m, s, w) => {
                seen.tuple = t;
                seen.names = names;
                seen.pts = pts;
                seen.map = m instanceof Map ? Object.fromEntries(m) : undefined;
                seen.set = s instanceof Set ? [...s] : undefined;
                seen.wide = w instanceof Map ? Object.fromEntries(w) : undefined;
                return (
                  t[0] + names.length + pts.length + m.size + s.size + w.size
                );
              },
            },
          },
        },
      );
      assert.equal(
        app.drive(
          [7, "seven"],
          ["alpha", "beta"],
          [{ x: 1.5, y: 2.5, label: "p" }],
          new Map([["a", 1], ["b", 2]]),
          new Set(["keep"]),
          new Map([[5, 50n]]),
        ),
        7 + 2 + 1 + 2 + 1 + 1,
        "the extern answers the element counts",
      );
      assert.deepEqual(seen.tuple, [7, "seven"], "the tuple decodes positional");
      assert.deepEqual(seen.names, ["alpha", "beta"], "Array[string] decodes element by element");
      assert.deepEqual(seen.pts, [{ x: 1.5, y: 2.5, label: "p" }], "Array[Point] decodes the plain objects");
      assert.deepEqual(seen.map, { a: 1, b: 2 }, "the Map decodes from the live table");
      assert.deepEqual(seen.set, ["keep"], "the Set decodes its elements");
      assert.deepEqual(seen.wide, { 5: 50n }, "the wide-value table decodes bigint values");
      assert.match(dts, /"takeAll"\(t: \[number, string\], names: string\[\], pts: ModPoint\[\], m: Map<string, number>, s: Set<string>, w: Map<number, bigint \| number>\): number;/);
      assert.equal(app.liveObjects(), 0, "the borrowed parameters released cleanly");
    });
  });
});
