/**
 * The builtins-doc tables' completeness pins (packages/compiler/src/
 * builtins-doc.ts): the builtin surface as data, the one source `rho doc
 * --builtins`, the website's API reference and the editors' hovers all read.
 * Pinned here, data first and checker second:
 *
 * - DOCUMENTATION COMPLETENESS: every builtin function, every builtin type,
 *   every method of every receiver table, every constructor-sugar form and
 *   every predefined trait carries its documentation text — a method spec
 *   resolves through `resolveMethodDocumentation` (its own text or the
 *   linked `RHO_BUILTIN_FUNCTIONS` entry's), so an entry added without a
 *   contract, or a link whose target was renamed away, fails here loudly.
 * - SURFACE AGREEMENT: the resolved method surfaces (`RHO_BUILTIN_METHODS`)
 *   name exactly the (receiver, method) pairs the raw tables spell — the
 *   aggregate cannot drift from its parts.
 * - CHECKER AGREEMENT: every method call the tables spell compiles through
 *   the real checker at exactly its spelled arity, and one argument past
 *   that arity is refused — the same both-ways law the constructor-sugar
 *   pin in the lsp suite rides, so a spec added on either side without the
 *   other fails.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import {
  ARRAY_METHODS,
  BYTES_METHODS,
  F32_METHODS,
  F64_METHODS,
  FIXARRAY_METHODS,
  I32_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  RESULT_METHODS,
  RHO_BUILTIN_CONSTRUCTORS,
  RHO_BUILTIN_FUNCTIONS,
  RHO_PRIMITIVE_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  RHO_BUILTIN_TRAITS,
  RHO_BUILTIN_TYPES,
  SET_METHODS,
  WEAK_METHODS,
  SLICE_METHODS,
  STRING_METHODS,
  resolveMethodDocumentation,
  type BuiltinMethodSpec,
} from "../src/builtins-doc.js";

/** Every receiver table, keyed the way the fixtures spell the receiver. */
const TABLES: readonly (readonly [string, readonly BuiltinMethodSpec[]])[] = [
  ["string", STRING_METHODS],
  ["array", ARRAY_METHODS],
  ["fixarray", FIXARRAY_METHODS],
  ["slice", SLICE_METHODS],
  ["bytes", BYTES_METHODS],
  ["map", MAP_METHODS],
  ["set", SET_METHODS],
  ["weak", WEAK_METHODS],
  ["option", OPTION_METHODS],
  ["result", RESULT_METHODS],
  ["i32", I32_METHODS],
  ["i64", I64_METHODS],
  ["f32", F32_METHODS],
  ["f64", F64_METHODS],
];

/** The concrete receiver declaration each table's fixtures run against. */
const RECEIVER_DECLS: Record<string, { decl: string; recv: string; subs: Record<string, string> }> = {
  string: { decl: 'let s = "rho";', recv: "s", subs: {} },
  array: { decl: "let mut a = Array.new[i32]();\n  a.push(7);", recv: "a", subs: { T: "i32" } },
  fixarray: { decl: "let f: [i32; 3] = [1, 2, 3];", recv: "f", subs: { T: "i32" } },
  slice: {
    decl: "let mut src = Array.new[i32]();\n  src.push(7);\n  let mut sl = src[0..1];",
    recv: "sl",
    subs: { T: "i32" },
  },
  bytes: { decl: "let mut b = Bytes.new();\n  b.push(7);", recv: "b", subs: {} },
  map: { decl: 'let mut m = Map.new[string, i32]();\n  m.set("k", 7);', recv: "m", subs: { K: "string", V: "i32" } },
  set: { decl: "let mut st = Set.new[i32]();\n  st.add(7);", recv: "st", subs: { T: "i32" } },
  weak: {
    decl: "let mut ws = Array.new[i32]();\n  ws.push(1);\n  let w = Weak.new(ws);",
    recv: "w",
    subs: { T: "Array[i32]" },
  },
  // F is okOr's error payload: a fresh type var the argument's own type
  // pins, substituted here so the fixture can build one.
  option: { decl: "let o = Some(1);", recv: "o", subs: { T: "i32", F: "string" } },
  result: { decl: "let r: Result[i32, string] = Ok(1);", recv: "r", subs: { T: "i32", E: "string" } },
  i32: { decl: "let n = 1;", recv: "n", subs: {} },
  i64: { decl: "let n = 1i64;", recv: "n", subs: {} },
  f32: { decl: "let x: f32 = 1.0;", recv: "x", subs: {} },
  f64: { decl: "let x = 1.0;", recv: "x", subs: {} },
};

/** The argument a call site passes for a parameter of the given spelled type. */
function fixtureArg(spelled: string, subs: Record<string, string>): string {
  let t = spelled;
  for (const [name, concrete] of Object.entries(subs)) {
    t = t.replace(new RegExp(`\\b${name}\\b`, "g"), concrete);
  }
  switch (t) {
    case "i32":
    case "byte":
      return "1";
    case "i64":
      return "1i64";
    case "f32":
    case "f64":
      return "1.0";
    case "i8":
      return "1i8";
    case "i16":
      return "1i16";
    case "u16":
      return "1u16";
    case "u32":
      return "1u32";
    case "bool":
      return "true";
    case "string":
      return '"k"';
    case "char":
      return "'a'";
    default:
      if (t.startsWith("fn(")) {
        // The light closure form, its parameter types inferred from the
        // expected fn type; the body builds the return shape the signature
        // names. A string parameter passes through unchanged (mapErr's
        // re-render on a string error). The zero-parameter form (getOrInit's
        // build) takes no placeholder parameter.
        if (/^fn\(\s*\)/.test(t)) {
          if (t.includes("-> Option[")) return "fn() => Some(1)";
          if (t.includes("-> Result[")) return "fn() => Ok(1)";
          if (t.includes("-> string")) return 'fn() => "k"';
          return "fn() => 1";
        }
        if (t.includes("-> Option[")) return "fn(x) => Some(x + 1)";
        if (t.includes("-> Result[")) return "fn(x) => Ok(x + 1)";
        if (t.includes("-> bool")) return "fn(x) => true";
        if (/^fn\(\s*string\s*\)/.test(t)) return "fn(e) => e";
        return "fn(x) => x + 1";
      }
      throw new Error(`no fixture argument spelled for parameter type '${t}'`);
  }
}

/** Split a signature's parameter list on commas outside any bracket pair. */
function splitParams(inner: string): string[] {
  const params: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      params.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < inner.length) params.push(inner.slice(start).trim());
  return params.filter((p) => p !== "");
}

/** The arity a spec's signature spells (0 for `fn name()`). */
function specArity(spec: BuiltinMethodSpec): number {
  const inner = spec.signature.slice(spec.signature.indexOf("(") + 1, spec.signature.lastIndexOf(")"));
  return splitParams(inner).length;
}

/** The call statement for one spec against its receiver. */
function fixtureCall(spec: BuiltinMethodSpec, recv: string, subs: Record<string, string>): string {
  const inner = spec.signature.slice(spec.signature.indexOf("(") + 1, spec.signature.lastIndexOf(")"));
  const args = splitParams(inner).map((p) => fixtureArg(p.slice(p.indexOf(":") + 1).trim(), subs));
  const call = `${recv}.${spec.name}(${args.join(", ")})`;
  const ret = spec.signature.slice(spec.signature.lastIndexOf("-> ") + 3);
  return ret === "unit" ? `${call};` : `let v${spec.name.length} = ${call};`;
}

describe("builtins-doc documentation completeness", () => {
  it("every builtin function entry carries its documentation text", () => {
    for (const fn of [...RHO_BUILTIN_FUNCTIONS, ...RHO_PRIMITIVE_FUNCTIONS]) {
      assert.ok(fn.detail.length > 0, `empty detail for builtin function ${fn.name}`);
      assert.ok(
        typeof fn.documentation === "string" && fn.documentation.trim().length > 0,
        `builtin function ${fn.name} carries no documentation`,
      );
    }
  });

  it("every builtin type entry carries its documentation text", () => {
    for (const type of RHO_BUILTIN_TYPES) {
      assert.ok(type.detail.length > 0, `empty detail for builtin type ${type.name}`);
      assert.ok(
        typeof type.documentation === "string" && type.documentation.trim().length > 0,
        `builtin type ${type.name} carries no documentation`,
      );
    }
  });

  it("every method of every receiver table resolves its documentation — own text or a live builtin link", () => {
    for (const [table, specs] of TABLES) {
      for (const spec of specs) {
        // Throws — failing this test by name — for a spec with neither its
        // own text nor a live RHO_BUILTIN_FUNCTIONS link.
        let doc: string;
        assert.doesNotThrow(
          () => {
            doc = resolveMethodDocumentation(spec);
          },
          `${table}.${spec.name} carries no documentation of its own and no live builtin link`,
        );
        assert.ok(
          doc!.trim().length > 0,
          `${table}.${spec.name} resolved an empty documentation`,
        );
      }
    }
  });

  it("every constructor-sugar form and predefined trait carries its documentation", () => {
    for (const ctor of RHO_BUILTIN_CONSTRUCTORS) {
      assert.ok(
        ctor.documentation.trim().length > 0,
        `constructor sugar ${ctor.type}.${ctor.label} resolved no documentation`,
      );
    }
    for (const trait of RHO_BUILTIN_TRAITS) {
      assert.ok(
        trait.documentation.trim().length > 0,
        `builtin trait ${trait.name} carries no documentation`,
      );
      for (const method of trait.methods) {
        assert.ok(
          method.documentation.trim().length > 0,
          `builtin trait ${trait.name} method ${method.name} carries no documentation`,
        );
      }
    }
  });

  it("the resolved method surfaces name exactly the (receiver, method) pairs the raw tables spell", () => {
    const resolved = new Map<string, string[]>();
    for (const surface of RHO_BUILTIN_METHODS) {
      resolved.set(
        surface.type,
        surface.methods.map((m) => m.name),
      );
    }
    const receiverSpellings: Record<string, string> = {
      string: "string",
      array: "Array[T]",
      fixarray: "[T; N]",
      slice: "Slice[T]",
      bytes: "Bytes",
      map: "Map[K, V]",
      set: "Set[T]",
      weak: "Weak[T]",
      option: "Option[T]",
      result: "Result[T, E]",
      i32: "i32",
      i64: "i64",
      f32: "f32",
      f64: "f64",
    };
    for (const [table, specs] of TABLES) {
      const surface = resolved.get(receiverSpellings[table]!);
      assert.ok(surface !== undefined, `no resolved surface spelled for receiver ${receiverSpellings[table]}`);
      assert.deepEqual(
        surface,
        specs.map((s) => s.name),
        `resolved surface of ${receiverSpellings[table]} drifted from its raw table`,
      );
    }
  });
});

describe("builtins-doc surface agreement with the checker", () => {
  it("every method the tables spell compiles at its spelled arity, and one argument past is refused", () => {
    for (const [table, specs] of TABLES) {
      const r = RECEIVER_DECLS[table]!;
      for (const spec of specs) {
        const arity = specArity(spec);
        const lines = ["fn main() -> i32 {", "  " + r.decl, "  " + fixtureCall(spec, r.recv, r.subs), "  0", "}"];
        const source = lines.join("\n");
        const diags = check(source).diagnostics;
        assert.ok(
          diags.length === 0,
          `${table}.${spec.name} (the table's \`${spec.signature}\`) must compile clean, got: ${diags[0]?.code} ${diags[0]?.message.split("\n")[0]}`,
        );
        // One argument past the spelled arity must refuse — the checker arm
        // and the table's signature cannot drift apart silently.
        const marker = `zz${spec.name}`;
        const inner = spec.signature.slice(spec.signature.indexOf("(") + 1, spec.signature.lastIndexOf(")"));
        const extra = splitParams(inner)
          .map((p) => fixtureArg(p.slice(p.indexOf(":") + 1).trim(), r.subs))
          .concat(["1"]);
        const extraCall = `${r.recv}.${spec.name}(${extra.join(", ")})`;
        const extraSource = [
          "fn main() -> i32 {",
          "  " + r.decl,
          `  let ${marker} = ${extraCall};`,
          "  0",
          "}",
        ].join("\n");
        const extraDiags = check(extraSource).diagnostics;
        assert.ok(
          extraDiags.length > 0,
          `${table}.${spec.name} took ${arity + 1} arguments; the table spells ${arity} and the checker must refuse the rest`,
        );
      }
    }
  });

  it("a method name no table spells is refused on every receiver (the no-method error still fires)", () => {
    for (const [table] of TABLES) {
      const r = RECEIVER_DECLS[table]!;
      const source = [
        "fn main() -> i32 {",
        "  " + r.decl,
        "  let bogus = " + r.recv + ".definitelyNotAMethod(1);",
        "  0",
        "}",
      ].join("\n");
      const diags = check(source).diagnostics;
      assert.ok(
        diags.length > 0,
        `${table} accepted a method no table spells; the surface grew without its documentation table`,
      );
    }
  });
});
