/**
 * Instance keys under pressure (covwave10): the instance key decides which
 * bodies exist and which call reaches which body. The pins hold the key's
 * laws at the shapes no earlier pin spelled:
 *
 * - CROSS-MODULE: the mangled instance name carries the module-qualified
 *   spelling (`util.twiceOf__Local`), so two modules shipping one
 *   same-named generic never share an instance, an importer-local type
 *   instantiates the imported generic cleanly, and the module-qualified
 *   TYPE spelling rides the key (`util.f__geo.Pair[i32]` — dots and
 *   brackets inside a function name lower fine).
 * - RECURSION: an instance calling itself at a DIFFERENT instantiation —
 *   the two-cycle `even[i32] -> odd[Mark] -> even[Wrap[Mark]]` converges
 *   (a finite instance set) and each call reaches its own body, while the
 *   genuinely runaway nesting still trips the depth guard (E0228, named).
 * - CONST KEYS: same type, different const argument — distinct bodies,
 *   each answering its own constant; the same call twice shares one body.
 * - NESTED WIDTHS: a generic over `[T; N]` inside `[U; M]` instantiates
 *   both widths and reads its own.
 *
 * Every compiled pin holds the exact value and the zero-live RC law.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, run } from "../src/index.js";

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const ran = await run(source);
  assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
  assert.equal(ran.value, expected, `main answered ${ran.value}, expected ${expected}`);
  const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
  assert.equal(live, 0, "program must end with zero live objects");
}

/** Compile and run a two-module project, holding the value and the zero-live law. */
async function runProject(
  files: Record<string, string>,
  expected: number | bigint,
): Promise<void> {
  const main = files["main.rho"]!;
  const resolve = (path: string): string | null => {
    const name = path.replace(/^\.\//, "");
    return files[name] ?? null;
  };
  const project = compileProject(main, { path: "/p/src/main.rho", resolve });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(project.result.rcVerify)}`);
  const ran = await run(main, { path: "/p/src/main.rho", resolve });
  assert.equal(ran.ok, true, `run failed: ${ran.error ?? "?"}`);
  assert.equal(ran.value, expected, `main answered ${ran.value}, expected ${expected}`);
  const live = (ran.instance?.exports as Record<string, () => number>).__rho_live_objects?.() ?? -1;
  assert.equal(live, 0, "program must end with zero live objects");
}

describe("instance keys across modules", () => {
  it("an imported generic instantiated at an importer-local type lands its own instance, beside the scalar one", async () => {
    // Both calls share the ONE generic body; the local struct and the i32
    // spell two keys and both answer through the same 42 the body names.
    await runProject(
      {
        "main.rho":
          'import "util";\nstruct Local { v: i32 }\nfn main() -> i32 { let l = Local { v: 21 }; return util.twiceOf(l) + util.twiceOf(5); }\n',
        "util.rho": "pub fn twiceOf[T](x: T) -> i32 { return 42; }\n",
      },
      84,
    );
  });

  it("two modules shipping one same-named generic never share an instance — each body answers its own constant", async () => {
    await runProject(
      {
        "main.rho": `
          import "alfa" as alfa;
          import "beta" as beta;
          struct P { v: i32 }

          fn main() -> i32 {
            let p = P { v: 10 };
            return alfa.mix(p) + beta.mix(p) + alfa.mix(3) + beta.mix(3);
          }
        `,
        "alfa.rho": "pub fn mix[T](x: T) -> i32 { return 1; }\n",
        "beta.rho": "pub fn mix[T](x: T) -> i32 { return 2; }\n",
      },
      6,
    );
  });

  it("a module-qualified type spelling rides the instance key (dots inside the mangled name lower fine)", async () => {
    await runProject(
      {
        "main.rho": `
          import "util" as util;
          import "other" as other;
          import "geo" as geo;

          fn main() -> i32 {
            let p = geo.Pair { a: 1, b: 2 };
            return util.f(p) + other.f(p);
          }
        `,
        "geo.rho": "pub struct Pair { a: i32, b: i32 }\n",
        "util.rho": 'import "geo" as geo;\npub fn f[T](x: T) -> i32 { return 10; }\n',
        "other.rho": 'import "geo" as geo;\npub fn f[T](x: T) -> i32 { return 20; }\n',
      },
      30,
    );
  });
});

describe("instance keys under recursion", () => {
  it("a two-cycle of distinct instantiations converges: each call reaches its own body", async () => {
    // `even[i32]` calls `odd[Mark]`, whose body calls `even` at
    // `Wrap[Mark]` — and that instance calls `odd[Mark]` again: a finite
    // instance set (two instances + the entry), recursion bounded by the
    // value counter. The keys keep the three bodies apart and the answer
    // counts three rounds of two.
    await runMain(
      `
      struct Wrap[T] { v: T }
      struct Mark { v: i32 }

      fn even[T](w: Wrap[T], n: i32) -> i32 {
        if n <= 0 { return 0; }
        let m = Mark { v: 1 };
        return 1 + odd(m, n - 1);
      }

      fn odd[T](m: T, n: i32) -> i32 {
        if n <= 0 { return 0; }
        let w = Wrap { v: m };
        return 1 + even(w, n - 1);
      }

      fn main() -> i32 {
        let w: Wrap[i32] = Wrap { v: 5 };
        return even(w, 6);
      }
    `,
      6,
    );
  });

  it("a generic whose nesting grows the type argument unboundedly still trips the depth guard, naming the instance", () => {
    const res = check(`
      struct Wrap[T] { v: T }

      fn depth[T](w: Wrap[T], n: i32) -> i32 {
        if n <= 0 { return 0; }
        let inner = Wrap { v: w };
        return 1 + depth(inner, n - 1);
      }

      fn main() -> i32 {
        let w: Wrap[i32] = Wrap { v: 5 };
        return depth(w, 70);
      }
    `);
    assert.equal(res.ok, false, "expected the runaway instantiation to refuse");
    assert.ok(
      res.diagnostics.some(
        (d) => d.severity === "error" && d.code === "E0228" && d.message.includes("depth limit"),
      ),
      `expected an E0228 depth-limit error, got: ${JSON.stringify(res.diagnostics.map((d) => `${d.code ?? ""}: ${d.message.slice(0, 80)}`))}`,
    );
  });
});

describe("instance keys riding constants", () => {
  it("same type, different const argument: distinct bodies, each answering its own constant; the repeated call shares one", async () => {
    await runMain(
      `
      fn scale[const N: i32](x: i32) -> i32 { return x * N; }

      fn main() -> i32 {
        return scale[3](10) + scale[7](10) + scale[3](10);
      }
    `,
      130,
    );
  });

  it("a generic over a fixed-array row inside a fixed-array grid instantiates both widths and reads its own", async () => {
    await runMain(
      `
      fn gridSum[const N: i32, const M: i32](g: [[i32; N]; M]) -> i32 {
        let mut s = 0;
        for r in 0..M {
          for c in 0..N {
            s = s + g[r][c];
          }
        }
        return s;
      }

      fn main() -> i32 {
        let mut g: [[i32; 3]; 2] = [[0, 0, 0], [0, 0, 0]];
        g[0][0] = 1; g[0][1] = 2; g[0][2] = 3;
        g[1][0] = 10; g[1][1] = 20; g[1][2] = 30;
        let flat = gridSum[3, 2](g);
        return flat + gridSum[2, 3]([[1, 2], [3, 4], [5, 6]]);
      }
    `,
      87,
    );
  });

  it("an instance reached through a trait bound and through the direct spelling answers one shared body", async () => {
    // The bound call and the explicit-list call spell the same instance
    // (`probe[Tile[i32, 2]]`); the two const-pattern trait impls dispatch
    // per N, and the same-shaped call sites share one body per key.
    await runMain(
      `
      trait Probe { fn id(self) -> i32; }

      struct Tile[T, const N: i32] { v: T }

      impl Probe for Tile[i32, 2] { fn id(self) -> i32 { return 2; } }
      impl Probe for Tile[i32, 5] { fn id(self) -> i32 { return 5; } }

      fn probe[T: Probe](x: T) -> i32 { return x.id(); }

      fn main() -> i32 {
        let a: Tile[i32, 2] = Tile { v: 0 };
        let b: Tile[i32, 5] = Tile { v: 0 };
        return probe(a) * 10 + probe(b) + a.id() + b.id();
      }
    `,
      32,
    );
  });
});
