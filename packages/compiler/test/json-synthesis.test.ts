/**
 * The synthesized ToJson/FromJson impls (the Show precedent): every runtime
 * shape rides the real pipeline through the toolchain's std — the traits
 * live in std/json, so the probes compile as multi-file projects with the
 * builtin `std` dependency — leak-free, with the diagnostics the contract
 * refuses by pinned exactly.
 *
 * The law under test:
 * - a struct's fields are keys in key order; a tuple/Array is an array;
 *   Option is nullable (None → null); Result is {"ok": …} / {"err": …};
 * - a payload-less enum variant is the string of its name; a payload
 *   variant is {"tag": Name, "values": [...]} with the payloads in
 *   declaration order — the shape is pinned here in code, never in prose;
 * - `p.toJson()` and `json.parseAs[T](text)` are the entry points, the
 *   round trip a fixed point;
 * - a user impl (either trait) wins over the synthesized form;
 * - a recursive shape terminates (the signature registers before the body
 *   checks, so the nested need resolves by name);
 * - a member with no tree form — a Map/Set, a weak, a function value, a
 *   fixed array — refuses with the contract named, at the call site;
 * - the FromJson impl form is a conversion (one non-self method decoding
 *   the tree into the header's type); its malformations are each refused
 *   with their own voice, and the ordinary trait law still refuses a
 *   non-self method on any other trait.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProject, compileProject, instantiateRho } from "../src/index.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../../../../packages/std/src/", import.meta.url));

/** The disk resolver the CLI compiles with (the module law's answer). */
const resolveImport = diskModuleResolver();

/** A project over the repo root with the toolchain std as its dependency. */
function stdProject(source: string): ReturnType<typeof compileProject> {
  return compileProject(source, {
    path: join(REPO.replace(/[/\\]+$/, ""), "json-synthesis-probe.rho"),
    resolve: resolveImport,
    scopes: [
      {
        dir: REPO.replace(/[/\\]+$/, ""),
        dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }],
      },
    ],
  });
}

/** Compile+run a std probe, asserting main's result and a clean leak check. */
async function runMain(source: string, expected: number | bigint, wantOutput?: string): Promise<void> {
  const compiled = stdProject(source);
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed: ${JSON.stringify(compiled.result.diagnostics, null, 2)}`,
  );
  assert.ok(compiled.result.wasm);
  assert.ok(compiled.result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(compiled.result.rcVerify)}`);
  let stdout = "";
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => {
    stdout += t;
  });
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "must end with zero live objects");
  if (wantOutput !== undefined) assert.equal(stdout, wantOutput, `stdout: ${JSON.stringify(stdout)}`);
}

/** The one compile error a std probe must carry, spelled exactly. */
function expectDiagnostic(source: string, message: string): void {
  const checked = checkProject(source, {
    path: join(REPO.replace(/[/\\]+$/, ""), "json-synthesis-probe.rho"),
    resolve: resolveImport,
    scopes: [
      {
        dir: REPO.replace(/[/\\]+$/, ""),
        dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }],
      },
    ],
  });
  assert.equal(checked.ok, false, "expected a compile error, got ok");
  assert.ok(
    checked.diagnostics.some((d) => d.message === message),
    `expected the diagnostic '${message}', got: ${JSON.stringify(checked.diagnostics.map((d) => d.message))}`,
  );
}

/** The same std probe, held also to the diagnostic's code and pointed span. */
function expectDiagnosticFull(source: string, message: string, code: string, start: number, end: number): void {
  const checked = checkProject(source, {
    path: join(REPO.replace(/[/\\]+$/, ""), "json-synthesis-probe.rho"),
    resolve: resolveImport,
    scopes: [
      {
        dir: REPO.replace(/[/\\]+$/, ""),
        dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }],
      },
    ],
  });
  assert.equal(checked.ok, false, "expected a compile error, got ok");
  const hit = checked.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected the diagnostic '${message}', got: ${JSON.stringify(checked.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  assert.equal(hit.start, start, `wrong span start for '${message}'`);
  assert.equal(hit.end, end, `wrong span end for '${message}'`);
}

describe("the synthesized ToJson/FromJson impls", () => {
  it("a struct rides the tree and back, the round trip a fixed point", async () => {
    await runMain(
      `
      import "std/json";

      struct Sensor {
        label: string,
        reading: i64,
        ratio: f64,
        raw: Bytes,
        active: bool,
      }

      fn main() -> Result[i32, string] {
        let s = Sensor { label: "attic", reading: 42, ratio: 2.5, raw: "b".intoBytes(), active: true };
        let doc = s.toJson().serializeText();
        if doc != "{\\"active\\":true,\\"label\\":\\"attic\\",\\"ratio\\":2.5,\\"raw\\":\\"b\\",\\"reading\\":42}" {
          return Err("shape");
        }
        let back: Sensor = json.parseAs[Sensor](doc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.toJson().serializeText() != doc {
          return Err("not a fixed point");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("a top-level Bytes decode reads the Str payload, never the tree itself", async () => {
    await runMain(
      `
      import "std/json";

      fn main() -> i32 {
        let ok = json.parseAs[Bytes]("\\"ab\\"".intoBytes());
        match ok {
          Ok(b) => {
            if b.len() != 2 { return 1; }
            if b != "ab".intoBytes() { return 2; }
          }
          Err(_) => { return 3; }
        }
        let empty = json.parseAs[Bytes]("\\"\\"".intoBytes());
        match empty {
          Ok(b) => { if b.len() != 0 { return 4; } }
          Err(_) => { return 5; }
        }
        match json.parseAs[Bytes]("5".intoBytes()) {
          Ok(_) => { return 6; }
          Err(e) => {
            if e.msg != "expected a string" { return 7; }
            if e.pos != -1 { return 8; }
          }
        }
        0
      }
    `,
      0,
      "",
    );
  });

  it("the enum shapes are pinned: bare string, tag plus values", async () => {
    await runMain(
      `
      import "std/json";

      enum Event {
        Boot,
        Key(string),
        Move(i32, i32),
      }

      fn main() -> Result[i32, string] {
        if Event.Boot.toJson().serializeText() != "\\"Boot\\"" {
          return Err("bare shape");
        }
        let doc = Event.Move(3, 4).toJson().serializeText();
        if doc != "{\\"tag\\":\\"Move\\",\\"values\\":[3,4]}" {
          return Err("payload shape");
        }
        let back: Event = json.parseAs[Event](doc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.toJson().serializeText() != doc {
          return Err("not a fixed point");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("a recursive chain terminates; Option is nullable; Result is ok/err", async () => {
    await runMain(
      `
      import "std/json";

      struct Chain {
        val: i32,
        next: Option[Chain],
      }

      fn main() -> Result[i32, string] {
        let c = Chain { val: 1, next: Some(Chain { val: 2, next: None }) };
        let doc = c.toJson().serializeText();
        if doc != "{\\"next\\":{\\"next\\":null,\\"val\\":2},\\"val\\":1}" {
          return Err("chain shape");
        }
        if Result.Err("x").toJson().serializeText() != "{\\"err\\":\\"x\\"}" {
          return Err("result shape");
        }
        let back: Chain = json.parseAs[Chain](doc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.toJson().serializeText() != doc {
          return Err("not a fixed point");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("a user impl wins over the synthesized form in both directions", async () => {
    await runMain(
      `
      import "std/json";

      struct Custom {
        n: i32,
      }

      impl json.ToJson for Custom {
        fn toJson(self) -> json.Json {
          json.Json.Str("custom".intoBytes())
        }
      }

      impl json.FromJson for Custom {
        fn fromJson(v: json.Json) -> Result[Custom, json.JErr] {
          match v.asText() {
            Some("custom") => Ok(Custom { n: 99 }),
            _ => Err(json.JErr { msg: "not the custom spelling", pos: 0 - 1 }),
          }
        }
      }

      fn main() -> Result[i32, string] {
        if (Custom { n: 1 }.toJson()).serializeText() != "\\"custom\\"" {
          return Err("user toJson did not win");
        }
        let back: Custom = json.parseAs[Custom]("\\"custom\\"".intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.n != 99 {
          return Err("user fromJson did not win");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("a T: json.ToJson bound materializes the compiler-provided impl", async () => {
    await runMain(
      `
      import "std/json";

      struct P {
        x: i32,
      }

      fn write[T: json.ToJson](v: T) -> string {
        v.toJson().serializeText()
      }

      fn main() -> i32 {
        let doc = write(P { x: 5 });
        println(doc);
        return 0;
      }
    `,
      0,
      '{"x":5}\n',
    );
  });

  it("a Map member refuses with the contract named", () => {
    expectDiagnostic(
      `
      import "std/json";

      struct Holder {
        bag: Map[string, i32],
      }

      fn main() -> i32 {
        let h = Holder { bag: Map.new() };
        let t = h.toJson();
        return t.len();
      }
    `,
      "type 'Holder' has no compiler-provided ToJson impl: a 'Map[string, i32]' member has no document order (the table's member order is its history, not a law) — write 'impl json.ToJson for Holder' to spell the tree yourself",
    );
  });

  it("a weak member refuses with the contract named", () => {
    expectDiagnostic(
      `
      import "std/json";

      struct Other {
        n: i32,
      }
      struct Holder {
        w: Weak[Other],
      }

      fn main() -> i32 {
        let h = Holder { w: Weak.new(Other { n: 1 }) };
        let t = h.toJson();
        return t.len();
      }
    `,
      "type 'Holder' has no compiler-provided ToJson impl: a 'Weak[Other]' member has no tree form — write 'impl json.ToJson for Holder' to spell the tree yourself",
    );
  });

  it("a bound over a type with no FromJson impl keeps the bound refusal", () => {
    expectDiagnostic(
      `
      import "std/json";

      struct Missing {
        bag: Map[string, i32],
      }

      fn main() -> Result[i32, string] {
        let m: Missing = json.parseAs[Missing]("{}".intoBytes()).mapErr(fn(e) => e.msg)?;
        return Ok(m.bag.len());
      }
    `,
      "'Missing' does not implement 'json.FromJson' (bound of parameter 'T' in 'json.parseAs')",
    );
  });

  it("the FromJson impl form's malformations each refuse with their own voice", () => {
    expectDiagnostic(
      `
      import "std/json";

      struct P {
        x: i32,
      }

      impl json.FromJson for P {
        fn fromJson(v: json.Json) -> Result[P, json.JErr] {
          Ok(P { x: 1 })
        }
        fn extra(self) -> i32 {
          0
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "a FromJson impl carries exactly one method 'fn fromJson(v: JSON) -> Result[P, JERR]'",
    );
    expectDiagnostic(
      `
      import "std/json";

      struct P {
        x: i32,
      }

      impl json.FromJson for P {
        fn fromJson(self, v: json.Json) -> Result[P, json.JErr] {
          Ok(P { x: 1 })
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "the 'fromJson' method takes exactly one non-self parameter: write 'fn fromJson(v: JSON) -> Result[P, JERR]' — it is a conversion function, not a method call",
    );
    expectDiagnostic(
      `
      import "std/json";

      struct Pair[T] {
        a: T,
      }

      impl json.FromJson for Pair[T] {
        fn fromJson(v: json.Json) -> Result[Pair[T], json.JErr] {
          Err(json.JErr { msg: "no", pos: 0 - 1 })
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "a FromJson impl cannot target a generic type's parameter form — the compiler provides a generic type's conversions per instantiation; write the impl for a concrete type or take the synthesized one",
    );
    expectDiagnosticFull(
      `
      import "std/json";

      impl json.FromJson for i32 {
        fn fromJson(v: json.Json) -> Result[i32, json.JErr] {
          Ok(1)
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "a FromJson impl decodes into a user struct or enum — 'i32' has no tree decoding to join",
      "E0231",
      56,
      59,
    );
  });

  it("a FromJson-named trait whose signature names no Json shape refuses at the impl header", () => {
    // The trait-declaration law relaxes the self rule for a FromJson-named
    // trait whose one method is a non-self `fromJson`; the impl side then
    // holds the trait's own signature to the shape law: its parameter must
    // be the module's Json shape enum and its answer the JErr Result. A
    // trait naming any other type never arms the conversion surface, so the
    // impl over it refuses naming the signature the trait must declare.
    expectDiagnosticFull(
      `
      trait FromJson {
        fn fromJson(v: i32) -> Result[i32, i32];
      }

      struct P {
        x: i32,
      }

      impl FromJson for P {
        fn fromJson(v: i32) -> Result[P, i32] {
          Ok(P { x: 1 })
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "the FromJson trait must declare one method 'fn fromJson(v: JSON) -> Result[_, JERR]' over the module's Json shape enum",
      "E0231",
      135,
      143,
    );
  });

  it("a duplicate FromJson impl refuses, and the ordinary trait law still holds", () => {
    expectDiagnostic(
      `
      import "std/json";

      struct P {
        x: i32,
      }

      impl json.FromJson for P {
        fn fromJson(v: json.Json) -> Result[P, json.JErr] {
          Ok(P { x: 1 })
        }
      }

      impl json.FromJson for P {
        fn fromJson(v: json.Json) -> Result[P, json.JErr] {
          Ok(P { x: 2 })
        }
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "duplicate FromJson impl: 'FromJson for P' is already defined — one conversion per type (the compiler-provided one is a fallback, never a collision)",
    );
    expectDiagnostic(
      `
      trait Odd {
        fn convert(v: i32...) -> i32;
      }

      fn main() -> i32 {
        return 0;
      }
    `,
      "'v: i32... — a variadic parameter is a free function's trailing parameter only; a trait requirement cannot carry one",
    );
  });

  it("the qualified bound spelling parses on a generic declaration", () => {
    const checked = checkProject(
      `
      import "std/json";

      struct P {
        x: i32,
      }

      fn write[T: json.ToJson](v: T) -> string {
        v.toJson().serializeText()
      }

      fn main() -> i32 {
        return write(P { x: 1 }).len();
      }
    `,
      {
        path: join(REPO.replace(/[/\\]+$/, ""), "json-synthesis-probe.rho"),
        resolve: resolveImport,
        scopes: [
          {
            dir: REPO.replace(/[/\\]+$/, ""),
            dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }],
          },
        ],
      },
    );
    assert.equal(
      checked.ok,
      true,
      `must check: ${JSON.stringify(checked.diagnostics, null, 2)}`,
    );
  });

  it("every numeric and scalar shape rides the tree and back exactly", async () => {
    await runMain(
      `
      import "std/json";

      struct Shapes {
        i8v: i8,
        i16v: i16,
        i32v: i32,
        i64v: i64,
        u16v: u16,
        u32v: u32,
        u64v: u64,
        bytev: byte,
        f32v: f32,
        f64v: f64,
        charv: char,
        boolv: bool,
        text: string,
        raw: Bytes,
      }

      fn main() -> Result[i32, string] {
        let s = Shapes {
          i8v: -5i8,
          i16v: 30000i16,
          i32v: -123456,
          i64v: -9000000000i64,
          u16v: 65535u16,
          u32v: 4294967295u32,
          u64v: 9223372036854775807u64,
          bytev: 250,
          f32v: 1.5f32,
          f64v: -2.25,
          charv: 'é',
          boolv: true,
          text: "hi",
          raw: "hé".intoBytes(),
        };
        let doc = s.toJson().serializeText();
        if doc != "{\\"boolv\\":true,\\"bytev\\":250,\\"charv\\":\\"é\\",\\"f32v\\":1.5,\\"f64v\\":-2.25,\\"i16v\\":30000,\\"i32v\\":-123456,\\"i64v\\":-9000000000,\\"i8v\\":-5,\\"raw\\":\\"hé\\",\\"text\\":\\"hi\\",\\"u16v\\":65535,\\"u32v\\":4294967295,\\"u64v\\":9223372036854775807}" {
          return Err("shape: " + doc);
        }
        let back: Shapes = json.parseAs[Shapes](doc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.i8v != -5i8 || back.i16v != 30000i16 || back.i32v != -123456 || back.i64v != -9000000000i64 {
          return Err("signed fields");
        }
        if back.u16v != 65535u16 || back.u32v != 4294967295u32 || back.u64v != 9223372036854775807u64 {
          return Err("unsigned fields");
        }
        if back.bytev != 250 || back.f32v != 1.5f32 || back.f64v != -2.25 || back.charv != 'é' || !back.boolv {
          return Err("narrow, float, char and bool fields");
        }
        if back.text != "hi" || back.raw != "hé".intoBytes() {
          return Err("text fields");
        }
        if back.toJson().serializeText() != doc {
          return Err("not a fixed point");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("arrays, tuples and nested composites ride the tree as JSON arrays", async () => {
    await runMain(
      `
      import "std/json";

      struct Pair {
        tag: string,
        n: i32,
      }

      struct Nest {
        xs: Array[i32],
        rows: Array[Array[i32]],
        pair: (i8, string, Bytes),
        ps: Array[Pair],
        raw: Array[Bytes],
      }

      fn main() -> Result[i32, string] {
        let n = Nest {
          xs: [1, 2, 3],
          rows: [[4, 5], [6]],
          pair: (-7i8, "x", "yz".intoBytes()),
          ps: [Pair { tag: "a", n: 1 }, Pair { tag: "b", n: 2 }],
          raw: ["ab".intoBytes(), "cd".intoBytes()],
        };
        let doc = n.toJson().serializeText();
        if doc != "{\\"pair\\":[-7,\\"x\\",\\"yz\\"],\\"ps\\":[{\\"n\\":1,\\"tag\\":\\"a\\"},{\\"n\\":2,\\"tag\\":\\"b\\"}],\\"raw\\":[\\"ab\\",\\"cd\\"],\\"rows\\":[[4,5],[6]],\\"xs\\":[1,2,3]}" {
          return Err("nest shape: " + doc);
        }
        let back: Nest = json.parseAs[Nest](doc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if back.toJson().serializeText() != doc {
          return Err("nest not a fixed point");
        }
        if back.xs.len() != 3 || back.xs[2] != 3 {
          return Err("xs");
        }
        if back.rows.len() != 2 || back.rows[0].len() != 2 || back.rows[1][0] != 6 {
          return Err("rows");
        }
        if back.pair.0 != -7i8 || back.pair.1 != "x" || back.pair.2 != "yz".intoBytes() {
          return Err("pair");
        }
        if back.ps.len() != 2 || back.ps[1].tag != "b" || back.ps[1].n != 2 {
          return Err("ps");
        }
        if back.raw.len() != 2 || back.raw[0] != "ab".intoBytes() || back.raw[1] != "cd".intoBytes() {
          return Err("raw");
        }
        let arr: Array[i32] = [3, 1, 2];
        let adoc = arr.toJson().serializeText();
        if adoc != "[3,1,2]" {
          return Err("array shape: " + adoc);
        }
        let ab: Array[i32] = json.parseAs[Array[i32]](adoc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if ab.len() != 3 || ab[1] != 1 {
          return Err("array decode");
        }
        let tup = (true, 4i16, 'z', "q");
        let tdoc = tup.toJson().serializeText();
        if tdoc != "[true,4,\\"z\\",\\"q\\"]" {
          return Err("tuple shape: " + tdoc);
        }
        let tb: (bool, i16, char, string) = json.parseAs[(bool, i16, char, string)](tdoc.intoBytes()).mapErr(fn(e) => e.msg)?;
        if !tb.0 || tb.1 != 4i16 || tb.2 != 'z' || tb.3 != "q" {
          return Err("tuple decode");
        }
        Ok(0)
      }
    `,
      0,
      "",
    );
  });

  it("primitive decode refusals carry the member path and the shape voice", async () => {
    await runMain(
      `
      import "std/json";

      struct U16 { x: u16 }
      struct U32 { x: u32 }
      struct U64 { x: u64 }
      struct I8 { x: i8 }
      struct I16 { x: i16 }
      struct ByteF { x: byte }
      struct I32F { x: i32 }
      struct I64F { x: i64 }
      struct Ch { x: char }
      struct StrF { x: string }
      struct BytesF { x: Bytes }
      struct BoolF { x: bool }
      struct F64F { x: f64 }
      struct F32F { x: f32 }
      struct Fs { a: f32, b: f64 }
      struct C { c: char }

      fn m(r: Result[i32, json.JErr]) -> string {
        match r {
          Ok(_) => "OK",
          Err(e) => "\${e.msg}|\${e.pos}",
        }
      }

      fn main() -> i32 {
        if m(json.parseAs[U16]("{\\"x\\":70000}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for u16|-1" { return 1; }
        if m(json.parseAs[U32]("{\\"x\\":4294967296}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for u32|-1" { return 2; }
        if m(json.parseAs[U64]("{\\"x\\":-1}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for u64|-1" { return 3; }
        if m(json.parseAs[I8]("{\\"x\\":128}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for i8|-1" { return 4; }
        if m(json.parseAs[I16]("{\\"x\\":-32769}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for i16|-1" { return 5; }
        if m(json.parseAs[ByteF]("{\\"x\\":256}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': value out of range for byte|-1" { return 6; }
        if m(json.parseAs[I32F]("{\\"x\\":2147483648}".intoBytes()).map(fn(v) => v.x)) != "field 'x': value out of range for i32|-1" { return 7; }
        if m(json.parseAs[I32F]("{\\"x\\":2.0}".intoBytes()).map(fn(v) => v.x)) != "field 'x': expected an integer|-1" { return 8; }
        if m(json.parseAs[I64F]("{\\"x\\":\\"a\\"}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected an integer|-1" { return 9; }
        if m(json.parseAs[Ch]("{\\"x\\":\\"ab\\"}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected exactly one character|-1" { return 10; }
        if m(json.parseAs[Ch]("{\\"x\\":\\"\\"}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected exactly one character|-1" { return 11; }
        if m(json.parseAs[Ch]("{\\"x\\":5}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected a character|-1" { return 12; }
        if m(json.parseAs[StrF]("{\\"x\\":5}".intoBytes()).map(fn(v) => v.x.len())) != "field 'x': expected a string (valid utf-8)|-1" { return 13; }
        if m(json.parseAs[BytesF]("{\\"x\\":5}".intoBytes()).map(fn(v) => v.x.len())) != "field 'x': expected a string|-1" { return 14; }
        if m(json.parseAs[BoolF]("{\\"x\\":5}".intoBytes()).map(fn(v) => if v.x { 1 } else { 0 })) != "field 'x': expected a bool|-1" { return 15; }
        if m(json.parseAs[F64F]("{\\"x\\":\\"a\\"}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected a number|-1" { return 16; }
        if m(json.parseAs[F32F]("{\\"x\\":\\"a\\"}".intoBytes()).map(fn(v) => v.x as i32)) != "field 'x': expected a number|-1" { return 17; }
        if m(json.parseAs[I32F]("{}".intoBytes()).map(fn(v) => v.x)) != "field 'x': missing|-1" { return 18; }
        if m(json.parseAs[I32F]("[1]".intoBytes()).map(fn(v) => v.x)) != "expected an object for 'I32F'|-1" { return 19; }
        let f = json.parseAs[Fs]("{\\"a\\":3,\\"b\\":4}".intoBytes()).map(fn(v) => if v.a == 3.0f32 && v.b == 4.0 { 0 } else { 1 }).unwrapOr(9);
        if f != 0 { return 20; }
        let c = json.parseAs[C]("{\\"c\\":\\"😀\\"}".intoBytes()).map(fn(v) => v.c as i32).unwrapOr(0);
        if c != 128512 { return 21; }
        let j = json.parseAs[json.Json]("42".intoBytes()).map(fn(v) => v.asInt().unwrapOr(0)).unwrapOr(0);
        if j != 42 { return 22; }
        0
      }
    `,
      0,
      "",
    );
  });

  it("composite, enum and Option/Result decode refusals keep their paths", async () => {
    await runMain(
      `
      import "std/json";

      struct P { x: i32, tag: string }
      struct Wrap { xs: Array[i32], p: P }
      struct OptF { o: Option[i32] }
      enum Bare { A, B }
      enum Pay { P(i32), Q(string) }
      enum Mixed { A, B(i32) }

      fn m(r: Result[i32, json.JErr]) -> string {
        match r {
          Ok(_) => "OK",
          Err(e) => "\${e.msg}|\${e.pos}",
        }
      }

      fn main() -> i32 {
        if m(json.parseAs[Array[i32]]("{\\"x\\":1}".intoBytes()).map(fn(v) => v.len())) != "expected an array|-1" { return 1; }
        if m(json.parseAs[Array[i32]]("[1,2.5]".intoBytes()).map(fn(v) => v.len())) != "element 1: expected an integer|-1" { return 2; }
        if m(json.parseAs[(i32, string)]("[1]".intoBytes()).map(fn(v) => v.0)) != "expected 2 elements, found 1|-1" { return 3; }
        if m(json.parseAs[(i32, string)]("{}".intoBytes()).map(fn(v) => v.0)) != "expected an array|-1" { return 4; }
        if m(json.parseAs[(i32, string)]("[1,2]".intoBytes()).map(fn(v) => v.0)) != "[1]: expected a string (valid utf-8)|-1" { return 5; }
        if m(json.parseAs[Wrap]("{\\"xs\\":[1,2.5],\\"p\\":{\\"x\\":1,\\"tag\\":\\"t\\"}}".intoBytes()).map(fn(v) => 0)) != "field 'xs': element 1: expected an integer|-1" { return 6; }
        if m(json.parseAs[Wrap]("{\\"xs\\":[1],\\"p\\":{\\"x\\":\\"z\\",\\"tag\\":\\"t\\"}}".intoBytes()).map(fn(v) => 0)) != "field 'p': field 'x': expected an integer|-1" { return 7; }
        if m(json.parseAs[OptF]("{\\"o\\":[1]}".intoBytes()).map(fn(v) => 0)) != "field 'o': expected an integer|-1" { return 8; }
        if m(json.parseAs[Bare]("\\"Z\\"".intoBytes()).map(fn(v) => 0)) != "unknown variant of 'Bare'|-1" { return 9; }
        if m(json.parseAs[Bare]("1".intoBytes()).map(fn(v) => 0)) != "expected a string for 'Bare'|-1" { return 10; }
        if m(json.parseAs[Pay]("1".intoBytes()).map(fn(v) => 0)) != "expected an object for 'Pay'|-1" { return 11; }
        if m(json.parseAs[Pay]("{}".intoBytes()).map(fn(v) => 0)) != "tag: missing|-1" { return 12; }
        if m(json.parseAs[Pay]("{\\"tag\\":5}".intoBytes()).map(fn(v) => 0)) != "tag: expected a string|-1" { return 13; }
        if m(json.parseAs[Pay]("{\\"tag\\":\\"Z\\"}".intoBytes()).map(fn(v) => 0)) != "unknown variant of 'Pay'|-1" { return 14; }
        if m(json.parseAs[Pay]("{\\"tag\\":\\"P\\"}".intoBytes()).map(fn(v) => 0)) != "values: expected an array|-1" { return 15; }
        if m(json.parseAs[Pay]("{\\"tag\\":\\"P\\",\\"values\\":[]}".intoBytes()).map(fn(v) => 0)) != "values: expected 1 payloads, found 0|-1" { return 16; }
        if m(json.parseAs[Pay]("{\\"tag\\":\\"P\\",\\"values\\":[\\"a\\"]}".intoBytes()).map(fn(v) => 0)) != "values[0]: expected an integer|-1" { return 17; }
        if m(json.parseAs[Mixed]("5".intoBytes()).map(fn(v) => 0)) != "expected a string or object for 'Mixed'|-1" { return 18; }
        if m(json.parseAs[Mixed]("{\\"tag\\":\\"B\\",\\"values\\":[\\"z\\"]}".intoBytes()).map(fn(v) => 0)) != "values[0]: expected an integer|-1" { return 19; }
        if m(json.parseAs[Result[i32, string]]("1".intoBytes()).map(fn(v) => 0)) != "expected an object|-1" { return 20; }
        if m(json.parseAs[Result[i32, string]]("{}".intoBytes()).map(fn(v) => 0)) != "expected an 'ok' or 'err' member|-1" { return 21; }
        if m(json.parseAs[Result[i32, string]]("{\\"ok\\":\\"x\\"}".intoBytes()).map(fn(v) => 0)) != "field 'ok': expected an integer|-1" { return 22; }
        if m(json.parseAs[Result[i32, string]]("{\\"err\\":5}".intoBytes()).map(fn(v) => 0)) != "field 'err': expected a string (valid utf-8)|-1" { return 23; }
        0
      }
    `,
      0,
      "",
    );
  });
});
