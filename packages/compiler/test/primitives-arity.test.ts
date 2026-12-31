import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, CORE_RAW_MOD_RHO } from "../src/index.js";
import { checkModule } from "../src/checker.js";
import { parse } from "../src/parser.js";
import {
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  builtinSignatureArgCount,
} from "../src/builtins-doc.js";
import { SCALAR_MEM_METHODS } from "../src/checker/surfaces.js";
import {
  ATOMIC_PRIMITIVES,
  MEMORY_STATS_PRIMITIVES,
  RAW_PRIMITIVES,
} from "../src/checker/naming-lints.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The primitive/intrinsic arity family, swept. The registries
 * (`builtins-doc.ts` — the method surfaces, the user-visible builtin
 * functions; and the carried `core/raw` module, the intrinsic vocabulary's
 * only home) enumerate every callable the language answers to; this file
 * drives each entry with a WRONG argument count — one under, one over —
 * and holds the refusal to its exact message and code, per gaps-negative's
 * idiom. A diagnostic whose refusal shape is unpinned is one refactor away
 * from silently changing what it tells the programmer, and the arity
 * family's wording differs by route (the method voices say
 * `argument(s)`, the bare-function route pluralizes), so the sweep pins
 * the wording the route actually speaks.
 *
 * THE NEVER-AGAIN LAW underneath the method sweep: a miscounted call to a
 * method the receiver's surface carries names the expected count (`method
 * 'Array[i32].push' expects 1 argument(s), found 2`) — the method exists,
 * the count is what refuses. The checker's fallthrough once answered these
 * with the no-method line (claiming `push` was not there, did-you-mean
 * and all); `builtinArityRefusal` (env.ts, reading builtins-doc's
 * signatures — the same arity truth the docs render) answers first now,
 * and every fallthrough-routed method below pins that.
 */

/** The expected diagnostic: exact message and code, located by message. */
function expectArityDiag(source: string, expected: { message: string; code: string }, label: string): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit !== undefined,
    `${label}: expected diagnostic '${expected.message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, expected.code, `${label}: wrong code for '${expected.message}'`);
}

interface Receiver {
  /** Declarations that produce the receiver binding `r`. */
  decls: string;
  /** The receiver type's spelling in the fallthrough refusals. */
  tname: string;
}

/** One receiver per surface, instantiated at the simplest legal element types. */
const RECEIVERS: Record<string, Receiver> = {
  string: { decls: `let r = "abc";`, tname: "string" },
  "Array[T]": { decls: `let mut r: Array[i32] = Array.new();`, tname: "Array[i32]" },
  "Array[byte]": { decls: `let mut r: Array[byte] = Array.new();`, tname: "Array[byte]" },
  "[T; N]": { decls: `let r: [i32; 3] = [1, 2, 3];`, tname: "[i32; 3]" },
  "Slice[T]": { decls: `let a: Array[i32] = Array.new(); let mut r = a[0..0];`, tname: "Slice[i32]" },
  "Slice[byte]": { decls: `let a: Array[byte] = Array.new(); let mut r = a[0..0];`, tname: "Slice[byte]" },
  Bytes: { decls: `let mut r: Bytes = Bytes.new();`, tname: "Bytes" },
  "Map[K, V]": { decls: `let mut r: Map[i32, i32] = Map.new();`, tname: "Map[i32, i32]" },
  "Set[T]": { decls: `let mut r: Set[i32] = Set.new();`, tname: "Set[i32]" },
  "Weak[T]": {
    decls: `let w0: Array[i32] = Array.new(); let r = Weak.new(w0);`,
    tname: "Weak[Array[i32]]",
  },
  "Option[T]": { decls: `let r = Some(1);`, tname: "Option[i32]" },
  "Result[T, E]": { decls: `let r = Ok(1);`, tname: "Result[i32, i32]" },
  Range: { decls: `let mut r = 0..3;`, tname: "Range" },
  i32: { decls: `let r: i32 = 5;`, tname: "i32" },
  i64: { decls: `let r: i64 = 5;`, tname: "i64" },
  f32: { decls: `let r: f32 = 5.0;`, tname: "f32" },
  f64: { decls: `let r: f64 = 5.0;`, tname: "f64" },
};

/**
 * The voice each wrong-arity route speaks. Most surfaces answer through
 * the registry voice (env.ts's `builtinArityRefusal`); the Option/Result,
 * numeric and float sections answer in their own dispatch with the bare
 * method name, and `toBits` is the float section's one fallthrough member
 * (the registry answers it).
 */
function expectedMethodArity(
  surface: string,
  method: string,
  want: number,
  got: number,
): { message: string; code: string } {
  const tail = `argument(s), found ${got}`;
  switch (surface) {
    case "Option[T]":
    case "Result[T, E]":
      return { message: `method '${method}' expects ${want} ${tail}`, code: "E0231" };
    case "Range":
      // step/len/rev answer through the range's own dispatch in the bare
      // voice; the synthesized walk's `next` resolves through the ordinary
      // mut-method registry and keeps the registry voice.
      if (method === "next") {
        return {
          message: `method '${RECEIVERS[surface]!.tname}.${method}' expects ${want} ${tail}`,
          code: "E0231",
        };
      }
      return { message: `method '${method}' expects ${want} ${tail}`, code: "E0231" };
    case "i32":
    case "i64":
      if (method.startsWith("checked_")) {
        return { message: `checked method '${method}' expects ${want} ${tail}`, code: "E0231" };
      }
      return { message: `int method '${method}' expects ${want} ${tail}`, code: "E0231" };
    case "f32":
    case "f64":
      if (method === "toBits") {
        return { message: `method '${RECEIVERS[surface]!.tname}.${method}' expects ${want} ${tail}`, code: "E0231" };
      }
      return { message: `float method '${method}' expects ${want} ${tail}`, code: "E0231" };
    default:
      // The byte carriers' scalar loads/stores answer in their own dispatch
      // voice (checkScalarMemMethodCall names the method, not the
      // receiver.type spelling); the carriers' ordinary methods keep the
      // registry voice.
      if (
        (surface === "Array[byte]" || surface === "Slice[byte]" || surface === "Bytes") &&
        SCALAR_MEM_METHODS.has(method)
      ) {
        return { message: `Typed scalar method '${method}' expects ${want} ${tail}`, code: "E0231" };
      }
      return { message: `method '${RECEIVERS[surface]!.tname}.${method}' expects ${want} ${tail}`, code: "E0231" };
  }
}

describe("primitives: the builtin method surface's arity sweep", () => {
  // Every (surface, method) pair the registry spells, called one argument
  // under and one over its spelled arity, each refusal pinned to the exact
  // message and code. Zero-arity methods get only the over side (there is
  // no under).
  it("every registry method refuses a miscounted call with the exact arity message", () => {
    let probed = 0;
    for (const surface of RHO_BUILTIN_METHODS) {
      const r = RECEIVERS[surface.type]!;
      assert.ok(r !== undefined, `surface '${surface.type}' has no receiver fixture`);
      for (const spec of surface.methods) {
        const want = builtinSignatureArgCount(spec.signature);
        for (const got of [want - 1, want + 1]) {
          if (got < 0) continue;
          const args = Array(got).fill("0").join(", ");
          const source = [
            "fn main() -> i32 {",
            `  ${r.decls}`,
            `  let _ = r.${spec.name}(${args});`,
            "  return 0;",
            "}",
          ].join("\n");
          expectArityDiag(source, expectedMethodArity(surface.type, spec.name, want, got), `${surface.type}.${spec.name}`);
          probed++;
        }
      }
    }
    // The sweep covers the whole registry, both sides — the count is
    // asserted in code so a table shrink cannot silently hollow this leg.
    assert.ok(probed >= 150, `the method sweep probed only ${probed} miscounted calls`);
  });

  it("a representative correct-arity call per surface still compiles clean", () => {
    const clean = [
      `fn main() -> i32 { let mut r: Array[i32] = Array.new(); r.push(1); return r.len(); }`,
      `fn main() -> i32 { let r = "abc"; if r.charAt(0).isSome() { return 1; } return 0; }`,
      `fn main() -> i32 { let mut r: Map[i32, i32] = Map.new(); r.set(1, 2); return r.getOr(1, 0) + r.len(); }`,
      `fn main() -> i32 { let mut r: Set[i32] = Set.new(); r.add(1); return r.len(); }`,
      `fn main() -> i32 { let mut r: Bytes = Bytes.new(); r.push(65); return r.get(0) + r.len(); }`,
      `fn main() -> i32 { let r: [i32; 3] = [1, 2, 3]; return r.toArray().len(); }`,
      `fn main() -> i32 { let a: Array[i32] = Array.new(); let mut r = a[0..0]; r.setUnchecked(0, 1); return r.len(); }`,
      `fn main() -> i32 { let w0: Array[i32] = Array.new(); let r = Weak.new(w0); if r.upgrade().isNone() { return 1; } return 0; }`,
      `fn main() -> i32 { let r = Some(1); return r.unwrapOr(0); }`,
      `fn main() -> i32 { let r = Ok(1); return r.unwrapOr(0) + r.mapErr(fn(e: i32) -> i32 { return e; }).unwrapOr(0); }`,
      `fn main() -> i32 { let r: i32 = 5; return r.checked_add(1).unwrapOr(0) + r.rotl(1) + r.clz(); }`,
      `fn main() -> i64 { let x = 2.0.sqrt() + 2.0.min(3.0); return x.toBits(); }`,
    ];
    for (const source of clean) {
      const result = check(source);
      assert.equal(
        result.ok,
        true,
        `correct-arity call refused: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
      );
    }
  });

  it("a genuinely unknown method name still answers the no-method line, did-you-mean and all", () => {
    // The registry consult must never swallow the generic refusal: these
    // names are on NO surface the receiver carries.
    const result = check(
      `fn main() -> i32 { let mut a: Array[i32] = Array.new(); a.pushh(1); return 0; }`,
    );
    const hit = result.diagnostics.find((d) => d.message === "type 'Array[i32]' has no method 'pushh' — did you mean 'push'?");
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.code, "E0231");
  });
});

describe("primitives: the user-visible builtin functions' arity sweep", () => {
  // The fixed-arity entries of RHO_BUILTIN_FUNCTIONS, called bare, one
  // under and one over: the refusal names the primitive and its count
  // (E0225). The variadic render family (`...values`) has no arity law to
  // pin and is skipped by its own detail line.
  it("every fixed-arity builtin function refuses a miscounted call, naming its count", () => {
    let probed = 0;
    for (const fn of RHO_BUILTIN_FUNCTIONS) {
      if (fn.detail.includes("...")) continue; // variadic: every arity is the law
      const want = builtinSignatureArgCount(fn.detail);
      for (const got of [want - 1, want + 1]) {
        if (got < 0) continue;
        const args = Array(got)
          .fill(got === want + 1 ? '"x"' : "0")
          .join(", ");
        const source = [
          fn.name === "setPanicHook" ? `import "core/raw";` : "",
          "fn main() -> i32 {",
          `  let _ = ${fn.name}(${args});`,
          "  return 0;",
          "}",
        ]
          .filter((l) => l !== "")
          .join("\n");
        const plural = want === 1 ? "argument" : "arguments";
        // The atomic family is gated on the build's `threads` feature
        // before its arity law answers, so its probes ride a threads-on
        // build; everything else checks under the default.
        const isAtomic = fn.name.startsWith("atomic_");
        const result = isAtomic ? check(source, { build: { features: ["threads"] } }) : check(source);
        const hit = result.diagnostics.find(
          (d) => d.message === `${fn.name} expects ${want} ${plural}, found ${got}`,
        );
        assert.ok(
          hit !== undefined,
          `${fn.name}: expected '${fn.name} expects ${want} ${plural}, found ${got}' in: ${JSON.stringify(
            result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
          )}`,
        );
        assert.equal(hit.code, "E0225", `${fn.name}: wrong code`);
        probed++;
      }
    }
    assert.ok(probed >= 50, `the builtin-function sweep probed only ${probed} miscounted calls`);
  });
});

describe("primitives: the constructor sugar and static twins' arity laws", () => {
  // The `Type.new()` sugars accept arity RANGES (their own refusal spells
  // the range); the static twins route into the raw vocabulary and name
  // the spelling the route resolves — `f64.fromBits` names its raw
  // primitive, `string.fromBytes` names the qualified surface. Pinned as
  // each route speaks.
  it("the Type.new() sugars refuse past their ranges", () => {
    const cases: Array<[string, string, string]> = [
      [
        "fn main() -> i32 { let a: Array[i32] = Array.new(1, 2, 3, 4); return 0; }",
        "Array.new expects 0, 1 or 2 argument(s), found 4",
        "E0225",
      ],
      [
        "fn main() -> i32 { let m: Map[i32, i32] = Map.new(1, 2); return 0; }",
        "Map.new expects 0 or 1 argument, found 2",
        "E0225",
      ],
      [
        "fn main() -> i32 { let s: Set[i32] = Set.new(1, 2); return 0; }",
        "Set.new expects 0 or 1 argument, found 2",
        "E0225",
      ],
      [
        "fn main() -> i32 { let b: Bytes = Bytes.new(1, 2, 3); return 0; }",
        "Bytes.new expects 0, 1 or 2 argument(s), found 3",
        "E0225",
      ],
    ];
    for (const [source, message, code] of cases) {
      expectArityDiag(source, { message, code }, message);
    }
  });

  it("the static twins refuse with the route's own naming", () => {
    const cases: Array<[string, string]> = [
      ["fn main() -> i32 { let x = f64.fromBits(); return 0; }", "f64_from_bits expects 1 argument, found 0"],
      ["fn main() -> i32 { let x = f64.fromBits(1, 2); return 0; }", "f64_from_bits expects 1 argument, found 2"],
      ["fn main() -> i32 { let x = f32.fromBits(); return 0; }", "f32_from_bits expects 1 argument, found 0"],
      [
        "fn main() -> i32 { let b: Bytes = Bytes.new(); let s = string.fromBytes(); return 0; }",
        "string.fromBytes expects 1 argument, found 0",
      ],
      [
        "fn main() -> i32 { let b: Bytes = Bytes.new(); let s = string.fromBytes(b, b); return 0; }",
        "string.fromBytes expects 1 argument, found 2",
      ],
      [
        "fn main() -> i32 { let b: Bytes = Bytes.new(); let s = string.fromBytesLossy(); return 0; }",
        "string.fromBytesLossy expects 1 argument, found 0",
      ],
      [
        "fn main() -> i32 { let s = \"x\"; let b = string.intoBytes(); return 0; }",
        "string.intoBytes expects 1 argument, found 0",
      ],
      ["fn main() -> i32 { let w = Weak.new(); return 0; }", "Weak.new expects 1 argument, found 0"],
      [
        "fn main() -> i32 { let x = 1; let w = Weak.new(x, x); return 0; }",
        "Weak.new expects 1 argument, found 2",
      ],
    ];
    for (const [source, message] of cases) {
      expectArityDiag(source, { message, code: "E0225" }, message);
    }
  });
});

describe("primitives: the core/raw intrinsic surface's arity sweep", () => {
  // The carried intrinsic module is the raw vocabulary's only home; its
  // `pub fn`s are the registry the qualified `raw.*` calls resolve through.
  // The sweep parses the module's own signatures and drives each with a
  // miscounted call: the ordinary function-call arity law names the
  // qualified spelling (`function 'raw.load32' expects 1 argument(s),
  // found 2`, E0225).
  interface RawFn {
    name: string;
    params: number;
  }

  function rawSurface(): RawFn[] {
    const fns: RawFn[] = [];
    for (const m of CORE_RAW_MOD_RHO.matchAll(/^pub fn ([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\(([^)]*)\)/gm)) {
      const params = m[2]!.trim();
      let count = 0;
      if (params.length > 0) {
        let nested = 0;
        count = 1;
        for (const c of params) {
          if (c === "[" || c === "(") nested++;
          else if (c === "]" || c === ")") nested--;
          else if (c === "," && nested === 0) count++;
        }
      }
      fns.push({ name: m[1]!, params: count });
    }
    return fns;
  }

  it("every intrinsic module function refuses a miscounted call through the qualified spelling", () => {
    const fns = rawSurface();
    assert.ok(fns.length >= 40, `the carried core/raw module parsed only ${fns.length} pub fns`);
    let probed = 0;
    for (const fn of fns) {
      for (const got of [fn.params - 1, fn.params + 1]) {
        if (got < 0) continue;
        const source = [
          `import "core/raw";`,
          "fn main() -> i32 {",
          `  let _ = raw.${fn.name}(${Array(got).fill("0").join(", ")});`,
          "  return 0;",
          "}",
        ].join("\n");
        expectArityDiag(
          source,
          {
            message: `function 'raw.${fn.name}' expects ${fn.params} argument(s), found ${got}`,
            code: "E0225",
          },
          `raw.${fn.name}`,
        );
        probed++;
      }
    }
    assert.ok(probed >= 80, `the core/raw sweep probed only ${probed} miscounted calls`);
  });
});

/** One swept primitive: its fixed arity and the harness the gate law needs. */
interface Row {
  /** The registry key the call spells. */
  name: string;
  arity: number;
  /** "intrinsic": the reserved module's own compile (the RAW gate's route). */
  harness: "intrinsic" | "public";
  /** Run the public harness on a threads-on build (the atomics' gate). */
  threads?: boolean;
  /**
   * The name the arity message carries. Most entries name themselves; the
   * string decoders speak the camelCase user surface their diagnostics
   * address (`string.fromBytes`, `string.fromBytesLossy`,
   * `string.intoBytes`).
   */
  display?: string;
  /** The one arity message the default grammar cannot spell. */
  message?: (found: number) => string;
}

const RAW_ARITY: readonly [string, number, Omit<Row, "name" | "arity" | "harness">?][] = [
  ["str_len", 1],
  ["str_chars", 1],
  ["str_char_at", 2],
  ["str_chars_count", 1],
  ["str_from_bytes", 1, { display: "string.fromBytes" }],
  ["str_from_bytes_lossy", 1, { display: "string.fromBytesLossy" }],
  ["str_into_bytes", 1, { display: "string.intoBytes" }],
  ["array_push", 2],
  ["array_pop", 1],
  ["array_get", 2],
  ["array_set", 3],
  ["array_len", 1],
  ["bytes_push", 2],
  ["bytes_get", 2],
  ["bytes_set", 3],
  ["bytes_len", 1],
  ["map_set", 3],
  ["map_get", 2],
  ["map_get_or", 3],
  ["map_has", 2],
  ["map_len", 1],
  ["map_remove", 2],
  ["map_keys", 1],
  ["map_values", 1],
  ["set_add", 2],
  ["set_has", 2],
  ["set_len", 1],
  ["set_remove", 2],
  ["weak_new", 1],
  ["weak_upgrade", 1],
  ["f64_from_bits", 1],
  ["f32_from_bits", 1],
  ["raw_load32", 1],
  ["raw_load64", 1],
  ["raw_load16", 1],
  ["raw_load8", 1],
  ["raw_loadf32", 1],
  ["raw_loadf64", 1],
  ["raw_loadv128", 1],
  ["raw_store32", 2],
  ["raw_store64", 2],
  ["raw_store16", 2],
  ["raw_store8", 2],
  ["raw_storef32", 2],
  ["raw_storef64", 2],
  ["raw_storev128", 2],
  ["raw_mem_size", 0],
  ["raw_mem_grow", 1],
  ["raw_bytes_ptr", 1],
  ["raw_trap", 4],
  ["raw_string_from", 2],
  ["raw_call_hook", 2],
  ["rho_alloc", 2],
  ["rho_raw_alloc", 1],
  ["rho_dup", 1],
  ["rho_drop", 1],
];

const ATOMIC_ARITY: readonly [string, number][] = [
  ["atomic_region_base", 0],
  ["atomic_load_i8", 1],
  ["atomic_load_i16", 1],
  ["atomic_load_i32", 1],
  ["atomic_load_i64", 1],
  ["atomic_store_i8", 2],
  ["atomic_store_i16", 2],
  ["atomic_store_i32", 2],
  ["atomic_store_i64", 2],
  ["atomic_add_i32", 2],
  ["atomic_add_i64", 2],
  ["atomic_sub_i32", 2],
  ["atomic_sub_i64", 2],
  ["atomic_and_i32", 2],
  ["atomic_and_i64", 2],
  ["atomic_or_i32", 2],
  ["atomic_or_i64", 2],
  ["atomic_xor_i32", 2],
  ["atomic_xor_i64", 2],
  ["atomic_xchg_i32", 2],
  ["atomic_xchg_i64", 2],
  ["atomic_cas_i32", 3],
  ["atomic_cas_i64", 3],
  ["atomic_poll_i32", 2],
  ["atomic_poll_i64", 2],
  ["atomic_notify_i32", 2],
];

const MEM_STATS_ARITY: readonly [string, number][] = [
  ["mem_stats_live_objects", 0],
  ["mem_stats_allocs", 0],
  ["mem_stats_frees", 0],
  ["mem_stats_live_bytes", 0],
  ["mem_stats_high_water", 0],
  ["mem_stats_pages", 0],
  ["mem_stats_hist", 1],
];

/** The fixed-arity public builtins the builtin switch handles beside the registries. */
const PUBLIC_ARITY: readonly [string, number, Omit<Row, "name" | "arity" | "harness">?][] = [
  ["readLine", 0],
  ["externBound", 2],
  ["cancelled", 1, { message: (found) => `cancelled expects 1 argument (a future), found ${found}` }],
  ["assert", 2],
  ["debug_assert", 2],
  ["unreachable", 1],
];

const setPanicHook: Row = { name: "setPanicHook", arity: 1, harness: "intrinsic" };

const ROWS: Row[] = [
  ...RAW_ARITY.map(([name, arity, extra]) => ({ name, arity, harness: "intrinsic" as const, ...extra })),
  ...ATOMIC_ARITY.map(([name, arity]) => ({ name, arity, harness: "public" as const, threads: true })),
  ...MEM_STATS_ARITY.map(([name, arity]) => ({ name, arity, harness: "public" as const })),
  ...PUBLIC_ARITY.map(([name, arity, extra]) => ({ name, arity, harness: "public" as const, ...extra })),
  setPanicHook,
];

/** The intrinsic-module compile the project driver runs (the RAW gate's own route). */
function checkIntrinsic(source: string): readonly Diagnostic[] {
  const parsed = parse(source);
  const result = checkModule(parsed.module, parsed.diagnostics, {
    rawRanges: [{ start: 0, end: source.length }],
  });
  return result.diagnostics;
}

/** The public compile; `threads` turns the atomics' feature gate on. */
function checkPublic(source: string, threads: boolean): readonly Diagnostic[] {
  return check(source, threads ? { build: { features: ["threads"] } } : undefined).diagnostics;
}

const arityMessage = (row: Row, found: number): string =>
  row.message !== undefined
    ? row.message(found)
    : `${row.display ?? row.name} expects ${row.arity} ${row.arity === 1 ? "argument" : "arguments"}, found ${found}`;

/** One wrong-arity call's assertion: the exact message, E0225, the call's span, alone. */
function assertArityRefusal(row: Row, args: number): void {
  const call = `${row.name}(${Array.from({ length: args }, () => "0").join(", ")})`;
  const src = `fn main() -> i32 {\n  ${call};\n  0\n}\n`;
  const diagnostics = row.harness === "intrinsic" ? checkIntrinsic(src) : checkPublic(src, row.threads === true);
  const message = arityMessage(row, args);
  const hit = diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, "E0225", `wrong code for '${message}'`);
  const callStart = src.indexOf(call);
  assert.equal(hit.start, callStart, `wrong span start for '${message}'`);
  assert.equal(hit.end, callStart + call.length, `wrong span end for '${message}'`);
  assert.equal(
    diagnostics.length,
    1,
    `the arity refusal is the whole report for '${message}': ${JSON.stringify(diagnostics.map((d) => d.message))}`,
  );
}

describe("the primitive arity sweep: every registry entry classified", () => {
  it("classifies every RAW_PRIMITIVES entry as fixed-arity or documented-variadic", () => {
    const known = new Set(RAW_ARITY.map(([name]) => name));
    const unknown = [...RAW_PRIMITIVES.keys()].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `RAW_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });

  it("classifies every ATOMIC_PRIMITIVES entry", () => {
    const known = new Set(ATOMIC_ARITY.map(([name]) => name));
    const unknown = [...ATOMIC_PRIMITIVES].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `ATOMIC_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });

  it("classifies every MEMORY_STATS_PRIMITIVES entry", () => {
    const known = new Set(MEM_STATS_ARITY.map(([name]) => name));
    const unknown = [...MEMORY_STATS_PRIMITIVES].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `MEMORY_STATS_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });
});

describe("the primitive arity sweep: one over and one under refuse with the exact message", () => {
  let zeroAritySkips = 0;

  for (const row of ROWS) {
    it(`${row.name} (${row.harness}${row.threads ? ", threads" : ""}): ${row.arity} argument(s)`, () => {
      assertArityRefusal(row, row.arity + 1);
      if (row.arity === 0) {
        // No call below zero arguments exists: the one-over refusal above is
        // the entry's whole arity surface.
        zeroAritySkips++;
        return;
      }
      assertArityRefusal(row, row.arity - 1);
    });
  }

  it("the zero-arity entries skipped the one-under leg by the law, not by accident", () => {
    const zeroArity = ROWS.filter((row) => row.arity === 0).length;
    assert.equal(zeroAritySkips, zeroArity, "every zero-arity row must account for its missing one-under leg");
  });
});
