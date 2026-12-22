import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho } from "../src/index.js";

/**
 * The removed bare constructors: the four legacy spellings
 * (`array_new`, `map_new`, `set_new`, `bytes_new`) left the language with
 * the deprecation lint (W0202) that used to warn on them — a pre-release
 * has nothing published, so there was nothing to deprecate. The tree
 * writes the `Type.new()` constructor spellings (`Array.new()`, …); each
 * bare spelling refuses OUTRIGHT — inside std included — with E0205 naming
 * the sugar that replaces it. The laws under test:
 * - every bare spelling refuses, naming the `Type.new()` spelling;
 * - the refusal is an error (the program does not compile), never a
 *   warning — the aliases are gone, not discouraged;
 * - a user declaration shadowing the name still wins (the opt-out law the
 *   other builtins carry), with the name now linted like any underscore
 *   name since it is no longer a builtin's own spelling;
 * - the other bare primitives (`str_len`, `array_push`, …) still resolve
 *   inside std under the std-only law, untouched by the removal.
 */

/** The std-rooted compile, where the bare spellings used to resolve. */
function checkInStd(source: string) {
  return check(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std", builtin: true }],
      },
    ],
  });
}

function compileInStd(source: string) {
  return compile(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std", builtin: true }],
      },
    ],
  });
}

/** The legacy bare spelling and the constructor spelling that replaces it. */
const REMOVED_FORMS: readonly [string, string][] = [
  ["array_new", "Array.new()"],
  ["map_new", "Map.new()"],
  ["set_new", "Set.new()"],
  ["bytes_new", "Bytes.new()"],
];

const messageOf = (name: string, modern: string): string =>
  `unknown function '${name}' — the bare constructor spelling was removed; write '${modern}'`;

function removalErrors<T extends { severity: string; code?: string; message: string }>(
  diagnostics: readonly T[],
): T[] {
  return diagnostics.filter((d) => d.severity === "error" && d.code === "E0205" && d.message.includes("removed"));
}

describe("removed bare constructors: the spelling refuses", () => {
  for (const [name, modern] of REMOVED_FORMS) {
    it(`a bare ${name}() call refuses outside std, naming ${modern}`, () => {
      const result = check(`fn main() -> i32 { let v: Array[i32] = ${name}(); return 0; }`);
      const hits = removalErrors(result.diagnostics);
      assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
      assert.equal(hits[0]!.message, messageOf(name, modern));
    });

    it(`a bare ${name}() call refuses inside std too`, () => {
      const result = checkInStd(`fn main() -> i32 { let v: Array[i32] = ${name}(); return 0; }`);
      assert.equal(result.ok, false, JSON.stringify(result.diagnostics));
      const hits = removalErrors(result.diagnostics);
      assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
      assert.equal(hits[0]!.message, messageOf(name, modern));
    });
  }

  it("the span is the callee name, not the whole call", () => {
    const source = `fn main() -> i32 { let v: Array[i32] = array_new(); return 0; }`;
    const result = check(source);
    const hits = removalErrors(result.diagnostics);
    const hit = hits[0] as unknown as { start: number; end: number };
    assert.equal(source.slice(hit.start, hit.end), "array_new", "the span is the callee name");
  });

  it("two bare call sites are two refusals", () => {
    const result = check(
      "fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let b: Array[i32] = array_new();\n  return a.len() + b.len();\n}",
    );
    assert.equal(removalErrors(result.diagnostics).length, 2, JSON.stringify(result.diagnostics));
  });

  it("the sugar the refusal names compiles clean and runs", async () => {
    const result = compileInStd(
      "fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut m: Map[string, i32] = Map.new();\n  let mut s: Set[i32] = Set.new();\n  let mut b = Bytes.new();\n  a.push(7);\n  m.set(\"k\", 1);\n  s.add(2);\n  b.push(3);\n  return a.len() + m.len() + s.len() + b.len();\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The std unit's missing-example doc lint (W0208) is beside the point
    // here; the pin is the absence of errors and of deprecation warnings.
    const noise = result.diagnostics.filter((d) => d.code !== "W0208");
    assert.deepEqual(noise, [], "the replacement spellings compile warning-free");
    const instance = await instantiateRho(result.wasm!.slice());
    const main = instance.exports.main as () => number;
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(main(), 4);
    assert.equal(live(), 0);
  });

  it("the removal rides the project pipeline like any checker error", () => {
    const project = compileProject(
      'import "lib";\nfn main() -> i32 {\n  let a: Array[i32] = array_new();\n  return a.len();\n}',
      {
        resolve: (path) => (path === "lib.rho" ? "pub fn helper() -> i32 { return 1; }\n" : null),
        path: "/toolchain/std/unit.rho",
        scopes: [
          {
            dir: "/toolchain",
            dependencies: [{ name: "std", root: "/toolchain/std", builtin: true }],
          },
        ],
      },
    );
    assert.equal(project.result.ok, false, JSON.stringify(project.result.diagnostics));
    assert.equal(removalErrors(project.result.diagnostics).length, 1);
  });
});

describe("removed bare constructors: the laws around them", () => {
  it("a user declaration named array_new still shadows — and now lints as a name", () => {
    // The shadow check answers before the removal: the user's own fn wins.
    // The spelling carries an underscore and is no longer a builtin's own
    // name, so the naming lint (W0201) sees it — the one observable change
    // the removal makes to a shadowing program.
    const result = checkInStd(
      "fn array_new(x: i32) -> i32 { return x + 1; }\nfn main() -> i32 { return array_new(41); }",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(removalErrors(result.diagnostics), [], JSON.stringify(result.diagnostics));
    const naming = result.diagnostics.filter((d) => d.code === "W0201");
    assert.equal(naming.length, 1, JSON.stringify(result.diagnostics));
  });

  it("the other bare primitives still resolve inside std, silent", () => {
    const result = checkInStd(
      'fn main() -> i32 {\n  let s = str_len("abcd");\n  let mut a: Array[i32] = [1];\n  array_push(a, 2);\n  let n = a.len();\n  return s + n;\n}',
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const noise = result.diagnostics.filter((d) => d.code !== "W0208");
    assert.deepEqual(noise, [], JSON.stringify(result.diagnostics));
  });

  it("a bare call next to a real error reports both diagnostics", () => {
    const result = checkInStd(
      "fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let x: i32 = \"s\";\n  return 0;\n}",
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.severity === "error" && d.code === "E0200"),
      JSON.stringify(result.diagnostics),
    );
    assert.equal(removalErrors(result.diagnostics).length, 1);
  });
});
