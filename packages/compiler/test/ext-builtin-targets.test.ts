import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  checkProject,
  compileProject,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";
import type { Diagnostic } from "../src/span.js";
import { RHO_BUILTIN_METHODS, builtinMethodsOf } from "../src/builtins-doc.js";
import { BUILTIN_EXT_SURFACE_NAMES } from "../src/checker/surfaces.js";

/**
 * The ext-block law's builtin targets: `ext[T] Array[T]`, `ext[K, V] Map[K,
 * V]`, `ext[T] Set[T]`, `ext Bytes` — the extension-method idiom the
 * collections' helper libraries spell (the widening's record lives in
 * spec/reference/generics.md's extension-methods section, decision note
 * "ext targets on the builtin containers"). The law, pinned here from both
 * sides:
 *
 * - POSITIVE: a builtin-target ext block collects, its methods dispatch
 *   statically through the ordinary method lookup after the builtin
 *   vocabulary misses (the per-instance materialization the user generics'
   * ext twin rides), a method with type parameters of its own infers them
 *   from its arguments, a `mut self` method obeys the one mutability law at
 *   the call site, and a non-mut method is an observing read under a live
 *   slice view exactly like `get`/`len` are.
 * - NEGATIVE: the refusals that must stay — Option/Result, the primitives,
 *   string and Slice refuse the ext target (E0235); a fixed-argument ext of
 *   a builtin container (`ext Array[i32]`) refuses as the specialization it
 *   is (E0235, the parameter form named); an ext method naming a builtin
 *   method of the family refuses (E0235 — the builtin surface wins the
 *   lookup, so the ext method would sit behind it and never dispatch); a
 *   mismatched parameter header refuses; two ext blocks adding the same
 *   name refuse as the equally-specific ambiguity they are (E0207); and the
 *   load law holds — a block whose module nothing imports contributes
 *   nothing.
 */

interface Expected {
  message: string;
  code: string;
  start?: number;
  end?: number;
}

function expectExact(source: string, expected: Expected): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit,
    `expected diagnostic not found: ${expected.message}\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
  );
  assert.equal(hit.code, expected.code, `code mismatch for: ${expected.message}`);
  if (expected.start !== undefined) assert.equal(hit.start, expected.start);
  if (expected.end !== undefined) assert.equal(hit.end, expected.end);
  return result.diagnostics;
}

/** Assert a program checks clean (no diagnostics at all). */
function expectClean(source: string): void {
  const result = check(source);
  assert.deepEqual(
    result.diagnostics.map((d) => `${d.code}: ${d.message}`),
    [],
  );
}

/** Assert a diagnostic with the given code and a message containing `needle`. */
function expectCode(source: string, code: string, needle: string): Diagnostic[] {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.code === code && d.message.includes(needle));
  assert.ok(
    hit,
    `expected ${code} containing '${needle}'\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
  );
  return result.diagnostics;
}

/**
 * An in-memory resolver over a map of file name -> source (the multi-file
 * test's helper, spelled locally so this file stays self-contained).
 */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => {
    const name = path.replace(/^\.\//, "");
    return map[name] ?? null;
  };
}

async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

describe("ext blocks on the builtin containers: the law", () => {
  it("a generic Array ext block collects and its method dispatches (run, leak-free)", async () => {
    const { value, live } = await runProject(
      `ext[T] Array[T] {
        pub fn second(self) -> T {
          return self.get(1);
        }
      }
      fn main() -> i32 {
        let mut xs = Array.new[i32]();
        xs.push(7);
        xs.push(9);
        return xs.second();
      }
      `,
      {},
    );
    assert.equal(value, 9);
    assert.equal(live, 0);
  });

  it("an ext method with type parameters of its own infers them from the call", async () => {
    const { value } = await runProject(
      `ext[T] Array[T] {
        pub fn doubled[U](self, f: (T) -> U) -> Array[U] {
          let mut out: Array[U] = Array.new();
          for v in self {
            out.push(f(v));
          }
          return out;
        }
      }
      fn main() -> i32 {
        let xs = [1, 2, 3];
        let out = xs.doubled(fn(v: i32) -> i32 { return v * 2; });
        return out.get(0) + out.get(1) + out.get(2);
      }
      `,
      {},
    );
    assert.equal(value, 12);
  });

  it("a Map ext block binds both parameters; a Set ext binds its one", async () => {
    const { value } = await runProject(
      `ext[K, V] Map[K, V] {
        pub fn valueCount(self) -> i32 {
          return self.values().len();
        }
      }
      ext[T] Set[T] {
        pub fn anyAtLeast(self, floor: T) -> bool {
          return self.has(floor);
        }
      }
      fn main() -> i32 {
        let mut m = Map.new[string, i32]();
        m.set("a", 1);
        m.set("b", 2);
        let mut s = Set.new[i32]();
        s.add(5);
        let mut total = m.valueCount();
        if s.anyAtLeast(5) {
          total += 10;
        }
        return total;
      }
      `,
      {},
    );
    assert.equal(value, 12);
  });

  it("a concrete Bytes ext block registers eagerly and dispatches (run)", async () => {
    const { value } = await runProject(
      `ext Bytes {
        pub fn byteSum(self) -> i32 {
          let mut total = 0;
          for b in self {
            total += b;
          }
          return total;
        }
      }
      fn main() -> i32 {
        let mut bs = Bytes.new();
        bs.push(20);
        bs.push(22);
        return bs.byteSum();
      }
      `,
      {},
    );
    assert.equal(value, 42);
  });

  it("a mut self ext method obeys the mut place law at the call site", async () => {
    const { value } = await runProject(
      `ext[T] Array[T] {
        pub fn swapEnds(mut self) -> unit {
          let n = self.len();
          if n >= 2 {
            let a = self.get(0);
            let b = self.get(n - 1);
            self.set(0, b);
            self.set(n - 1, a);
          }
        }
      }
      fn main() -> i32 {
        let mut xs = [1, 2, 3];
        xs.swapEnds();
        return xs.get(0) * 10 + xs.get(2);
      }
      `,
      {},
    );
    assert.equal(value, 31);
  });

  it("the mut call on an immutable binding refuses (E0216, the one mutability law)", () => {
    expectCode(
      `ext[T] Array[T] {
        pub fn swapEnds(mut self) -> unit {
        }
      }
      fn main() -> i32 {
        let xs = [1, 2, 3];
        xs.swapEnds();
        return 0;
      }
      `,
      "E0216",
      "must be a mutable place",
    );
  });

  it("a non-mut ext method is an observing read on a frozen field path; a mut one refuses", () => {
    expectClean(
      `ext[T] Array[T] {
        pub fn headPlus(self, other: T) -> T {
          return self.get(0);
        }
      }
      struct Pair {
        arr: Array[i32],
        spare: i32,
      }
      fn main() -> i32 {
        let mut p = Pair { arr: [1, 2, 3], spare: 0 };
        let s = p.arr[0..2];
        let v = p.arr.headPlus(9);
        return s[0] + v;
      }
      `,
    );
    expectCode(
      `ext[T] Array[T] {
        pub fn swapEnds(mut self) -> unit {
        }
      }
      struct Pair {
        arr: Array[i32],
        spare: i32,
      }
      fn main() -> i32 {
        let mut p = Pair { arr: [1, 2, 3], spare: 0 };
        let s = p.arr[0..2];
        p.arr.swapEnds();
        return s[0];
      }
      `,
      "E0221",
      "a slice view is live over this region",
    );
  });

  it("the ext method beats the imported-unit sugar at the same receiver shape", async () => {
    const { value } = await runProject(
      `import "lib";
      ext[T] Array[T] {
        pub fn first2(self) -> T {
          return self.get(0);
        }
      }
      fn main() -> i32 {
        let xs = [4, 5];
        return xs.first2();
      }
      `,
      {
        "lib.rho": `pub fn first2[T](xs: Array[T]) -> T { return 100; }\n`,
      },
    );
    assert.equal(value, 4);
  });

  it("the load law: a block whose module nothing imports contributes nothing", () => {
    const main = `fn main() -> i32 {
        let xs = [4, 5];
        return xs.first2();
      }
      `;
    const without = check(main);
    assert.ok(
      without.diagnostics.some((d) => d.code === "E0230" && d.message.includes("has no method 'first2'")),
      `expected the plain no-method refusal\n Got:\n${without.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`,
    );
    const withLoad = checkProject(`import "exts";\n${main}`, {
      resolve: files({
        "exts.rho": `ext[T] Array[T] {\n  pub fn first2(self) -> T {\n    return self.get(0);\n  }\n}\n`,
      }),
    });
    assert.equal(withLoad.ok, true);
  });

  it("a user type's ext blocks still collect beside the builtin ones (positive)", () => {
    expectClean(
      `ext[T] Array[T] {
        pub fn total(self) -> i32 {
          return 0;
        }
      }
      struct Box {
        v: i32,
      }
      ext Box {
        pub fn read(self) -> i32 {
          return self.v;
        }
      }
      fn main() -> i32 {
        return 0;
      }
      `,
    );
  });
});

describe("the refusals that must stay, and the new collision law", () => {
  it("Option refuses the ext target (E0235, the new voice names the law)", () => {
    expectExact(
      `ext[T] Option[T] {
        pub fn getOr2(self, fb: T) -> T {
          return fb;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "an ext block extends a user struct or enum, or a builtin container ('Array', 'Map', 'Set', 'Bytes') — 'Option' names neither: the primitives and string keep their operator surfaces, Option/Result and Slice carry the compiler's own method vocabularies, and a user type must be declared before a block extends it",
        code: "E0235",
      },
    );
  });

  it("a primitive refuses the ext target (E0235)", () => {
    expectExact(
      `ext i32 {
        pub fn twice(self) -> i32 {
          return self * 2;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "an ext block extends a user struct or enum, or a builtin container ('Array', 'Map', 'Set', 'Bytes') — 'i32' names neither: the primitives and string keep their operator surfaces, Option/Result and Slice carry the compiler's own method vocabularies, and a user type must be declared before a block extends it",
        code: "E0235",
      },
    );
  });

  it("string refuses the ext target (E0235)", () => {
    expectCode(
      `ext string {
        pub fn twice(self) -> string {
          return self;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "'string' names neither",
    );
  });

  it("Slice refuses the ext target (E0235)", () => {
    expectCode(
      `ext[T] Slice[T] {
        pub fn twice(self) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "'Slice' names neither",
    );
  });

  it("a fixed-argument ext of a builtin container refuses as the specialization it is", () => {
    expectExact(
      `ext Array[i32] {
        pub fn total(self) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "an ext block over 'Array' takes the type's parameter form whole: this header fixes a parameter with a concrete type — a specialization, and specialization belongs to the inherent impls only the type's own module writes; to add a method for every instantiation, write 'ext[P1] Array[P1]'",
        code: "E0235",
      },
    );
  });

  it("a mismatched parameter header refuses with the parameter form spelled", () => {
    expectExact(
      `ext[T] Map[K, V2] {
        pub fn anyFn(self) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "an ext block over 'Map' takes the type's parameter form whole: this header fixes a parameter with a concrete type — a specialization, and specialization belongs to the inherent impls only the type's own module writes; to add a method for every instantiation, write 'ext[P1, P2] Map[P1, P2]'",
        code: "E0235",
      },
    );
  });

  it("an ext method naming a builtin method of the family refuses (E0235)", () => {
    expectExact(
      `ext[T] Array[T] {
        pub fn push(self, v: T) -> unit {
          self.push(v);
        }
      }
      fn main() -> i32 { return 0; }
      `,
      {
        message:
          "method 'push' of this ext block is already defined on 'Array' by the builtin surface — the container's own method vocabulary wins the lookup, so an ext method of the name would sit behind it and never dispatch; rename the ext method",
        code: "E0235",
      },
    );
    expectCode(
      `ext[K, V] Map[K, V] {
        pub fn get(self, k: K) -> Option[V] {
          return None;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "already defined on 'Map' by the builtin surface",
    );
    expectCode(
      `ext Bytes {
        pub fn len(self) -> i32 {
          return 0;
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "already defined on 'Bytes' by the builtin surface",
    );
    // The compiler-provided impl names join the vocabulary.
    expectCode(
      `ext[T] Array[T] {
        pub fn show(self) -> string {
          return "";
        }
      }
      fn main() -> i32 { return 0; }
      `,
      "E0235",
      "already defined on 'Array' by the builtin surface",
    );
  });

  it("two ext blocks adding the same name to a builtin container refuse as the ambiguity they are", () => {
    const result = check(
      `ext[T] Array[T] {
        pub fn bump(self) -> i32 {
          return 1;
        }
      }
      ext[T] Array[T] {
        pub fn bump(self) -> i32 {
          return 2;
        }
      }
      fn main() -> i32 { return 0; }
      `,
    );
    const hit = result.diagnostics.find(
      (d) => d.code === "E0207" && d.message.includes("two ext blocks add 'bump' to 'Array'"),
    );
    assert.ok(hit, `expected the ext-vs-ext ambiguity refusal\n Got:\n${result.diagnostics.map((d) => `  ${d.code}: ${d.message}`).join("\n")}`);
  });

  it("a wrong-arity call of an ext method refuses with the method's own arity voice", () => {
    expectCode(
      `ext[T] Array[T] {
        pub fn takeApart(self, n: i32, m: i32) -> i32 {
          return n + m;
        }
      }
      fn main() -> i32 {
        let xs = [1];
        return xs.takeApart(1);
      }
      `,
      "E0230",
      "takeApart",
    );
  });
});

describe("the ext collision table agrees with the documented builtin surfaces", () => {
  it("BUILTIN_EXT_SURFACE_NAMES carries every documented method of its family", () => {
    const documented: Record<string, string[]> = {
      Array: (builtinMethodsOf("Array[T]")?.methods ?? []).map((m) => m.name),
      Bytes: (builtinMethodsOf("Bytes")?.methods ?? []).map((m) => m.name),
      Map: (builtinMethodsOf("Map[K, V]")?.methods ?? []).map((m) => m.name),
      Set: (builtinMethodsOf("Set[T]")?.methods ?? []).map((m) => m.name),
    };
    for (const [family, names] of Object.entries(documented)) {
      const surface = BUILTIN_EXT_SURFACE_NAMES.get(family);
      assert.ok(surface, `no collision set for '${family}'`);
      for (const name of names) {
        assert.ok(
          surface.has(name),
          `'${family}' documents method '${name}' but the ext collision set omits it`,
        );
      }
    }
    // The doc census stays the wider record (the SIMD window and scalar-mem
    // spellings ride the dispatch tables, not the doc pages' every-family
    // lists) — the direction pinned here is the one that matters: a name a
    // user can spell and the builtin surface answers must sit in the set.
    void RHO_BUILTIN_METHODS;
  });
});
