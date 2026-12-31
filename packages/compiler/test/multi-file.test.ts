/**
 * Multi-file programs: `import "vector";` with qualified access
 * (`vector.Item`, `vector.fn(...)`), compiled through the real pipeline
 * with an in-memory resolver.
 *
 * The law under test:
 * - imports resolve relative to the importing file; the module name is the
 *   file's stem;
 * - every imported item is used qualified — there is no flat re-export, and
 *   transitive imports are not re-exported either;
 * - cycles are compile errors naming the chain;
 * - imported modules are checked too and their diagnostics name their file;
 * - only the root file owns `main`; generics monomorphize across modules;
 * - bare enum-variant constructors (`Some(x)`, `Ok(e)`) resolve by expected
 *   type in every unit — no unit's monomorphized Option/Result answers
 *   another unit's bare name (the ctor-resolution law below);
 * - `pub` marks an item as its module's surface on every kind of item — a
 *   non-root file's pub struct, enum, trait and const are all usable through
 *   the import — while only a root-file `pub fn` exports to the host;
 * - a std unit checked as a root file (the way `rho check std/<unit>.rho`
 *   reads it) checks clean: the unit's pub items carry no refusal.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  check,
  compile,
  checkProject,
  compileProject,
  formatDiagnostic,
  instantiateRho,
  locateDiagnostic,
  MISSING_DOC_LINT_CODE,
  type ProjectOptions,
  type ProjectScope,
} from "../src/index.js";

/**
 * An in-memory resolver over a map of file name -> source. Like a disk
 * resolver, it normalizes spellings: the compiler hands the path as written
 * (always a file path — `x.rho`, or a directory module's entry `x/mod.rho`),
 * and `./x.rho` and `x.rho` name the same file. A directory-entry probe
 * answers the whole directory module: the entry plus the map's other keys
 * under its directory (sorted, `*.test.rho` drivers excluded), each
 * sub-module's tree (a subdirectory holding its own `mod.rho`) walking
 * recursively into the same namespace, a directory without `mod.rho` staying
 * out, and a probe nested inside another directory module answering that
 * tree without the enclosing entries — exactly what a disk host enumerates.
 */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => {
    const name = path.replace(/^\.\//, "");
    const cut = name.lastIndexOf("/");
    // The entry probe is the candidate whose FILE NAME is `mod.rho`, exact —
    // a suffix test would read a unit whose stem ends in "mod" as an entry.
    if (cut === -1 || name.slice(cut + 1) !== "mod.rho") return map[name] ?? null;
    // A directory-entry probe answers the whole module when the map carries
    // siblings — the string answer would hide them from the namespace merge.
    const dir = name.slice(0, cut + 1);
    const entry = map[`${dir}mod.rho`];
    if (entry === undefined) return map[name] ?? null;
    // The topmost enclosing directory module of the probe: climb while the
    // parent directory holds its own entry (the sub-module law).
    let top = dir;
    for (;;) {
      const trimmed = top.slice(0, -1);
      const parentCut = trimmed.lastIndexOf("/");
      if (parentCut <= 0) break;
      const parent = `${trimmed.slice(0, parentCut + 1)}`;
      if (map[`${parent}mod.rho`] === undefined) break;
      top = parent;
    }
    // An entry above the probe's own directory (a strict ancestor holding
    // mod.rho) stays out of the answer: the sub-module speaks the enclosing
    // namespace minus the enclosing entries.
    const above = (base: string): boolean => base !== dir && dir.startsWith(base);
    const out: Array<{ path: string; source: string }> = [
      { path: `${dir}mod.rho`, source: entry },
    ];
    const walk = (base: string): void => {
      const rels = new Set<string>();
      for (const key of Object.keys(map)) {
        if (!key.startsWith(base) || !key.endsWith(".rho") || key.endsWith(".test.rho")) continue;
        const rel = key.slice(base.length);
        if (rel === "") continue;
        rels.add(rel.includes("/") ? rel.slice(0, rel.indexOf("/") + 1) : rel);
      }
      for (const rel of [...rels].sort()) {
        if (rel.endsWith("/")) {
          // A directory: a sub-module only when it holds the entry — a plain
          // folder of file modules stays outside the namespace.
          if (map[`${base}${rel}mod.rho`] === undefined) continue;
          if (!above(`${base}${rel}`) && `${base}${rel}mod.rho` !== `${dir}mod.rho`) {
            out.push({ path: `${base}${rel}mod.rho`, source: map[`${base}${rel}mod.rho`]! });
          }
          walk(`${base}${rel}`);
        } else if (rel === "mod.rho") {
          // The walk's own directory entry: the dir branch above emitted it
          // (or excluded it as an enclosing entry above the probe), and the
          // probe's own copy is already first — nothing to do here.
        } else {
          out.push({ path: `${base}${rel}`, source: map[`${base}${rel}`]! });
        }
      }
    };
    walk(top);
    return { entry: `${dir}mod.rho`, files: out };
  };
}

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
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
  assert.ok(project.result.rcVerify?.ok, `RC verify failed`);
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

/** Assert a project fails to compile with an error containing `needle`. */
function expectProjectError(
  main: string,
  map: Record<string, string>,
  needle: string,
): void {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  assert.ok(
    project.result.diagnostics.some(
      (d) => d.severity === "error" && d.message.includes(needle),
    ),
    `expected an error containing '${needle}', got: ${JSON.stringify(
      project.result.diagnostics.map((d) => `${d.file}: ${d.message}`),
    )}`,
  );
}

describe("multi-file: qualified access", () => {
  it("uses a module's structs, functions and enum variants qualified", async () => {
    const { value, live } = await runProject(
      `
      import "vector";
      fn main() -> i32 {
        let p = vector.Point { x: 20, y: 22 };
        let s = vector.Shape.Square(4);
        let a = vector.area(s);
        println("\${vector.sum(p)} \${a}");
        return vector.sum(p) + a;
      }
      `,
      {
        "vector.rho": `
        pub struct Point { x: i32, y: i32 }
        pub enum Shape { Circle(i32), Square(i32) }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        pub fn sum(p: Point) -> i32 {
          return p.x + p.y;
        }
        pub fn area(s: Shape) -> i32 {
          match s {
            Shape.Circle(r) => 3 * r * r,
            Shape.Square(side) => side * side,
          }
        }
        `,
      },
    );
    assert.equal(value, 58);
    assert.equal(live, 0);
  });

  it("passes module functions as first-class values", async () => {
    const { value } = await runProject(
      `
      import "num";
      fn main() -> i32 {
        let f = num.twice;
        return f(21);
      }
      `,
      {
        "num.rho": `
        pub fn twice(x: i32) -> i32 { return x + x; }
        `,
      },
    );
    assert.equal(value, 42);
  });

  it("refuses an inherent impl of an imported type, by name", () => {
    // The impl-ownership law: an inherent impl is written only in the
    // type's own module — the reader of one module resolves every inherent
    // call from the type's own source. The refusal names both modules and
    // the two legal carriers.
    const project = compileProject(
      `
      import "geo";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        return p.len();
      }
      impl geo.Point {
        fn len(self) -> i32 {
          return self.x + self.y;
        }
      }
      `,
      {
        resolve: files({
          "geo.rho": `
          pub struct Point { x: i32, y: i32 }
          pub fn make(x: i32, y: i32) -> Point {
            return Point { x: x, y: y };
          }
          `,
        }),
      },
    );
    const diagnostics = project.result.diagnostics;
    assert.equal(project.result.ok, false);
    assert.ok(
      diagnostics.some(
        (d) =>
          d.code === "E0236" &&
          d.message.includes("an inherent impl of 'geo.Point' must be written in the type's own module 'geo'") &&
          d.message.includes("this block sits in the root module"),
      ),
      JSON.stringify(diagnostics.map((d) => d.message)),
    );
  });

  it("adds the same method from the root as an ext block, and dispatches it", async () => {
    // The openness the law costs: an `ext` block in any module adds methods
    // to a type it does not own — static dispatch through the ordinary
    // method lookup.
    const { value } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        return p.len();
      }
      ext geo.Point {
        fn len(self) -> i32 {
          return self.x + self.y;
        }
      }
      `,
      {
        "geo.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
      },
    );
    assert.equal(value, 7);
  });

  it("an ext method outranks the imported-unit sugar of the same name", async () => {
    // The lookup's order: an ext method joins the type's surface ahead of
    // the sugar, so `s.g()` resolves the ext method even where an imported
    // module also spells a free `g` taking the receiver — the free fn stays
    // reachable under its qualified spelling.
    const { value } = await runProject(
      `
      import "geo";
      import "exts";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        let viaExt = p.g();
        let viaFn = exts.g(p);
        if viaExt == 100 && viaFn == 7 {
          return 0;
        }
        return 1;
      }
      ext geo.Point {
        fn g(self) -> i32 {
          return 100;
        }
      }
      `,
      {
        "geo.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
        "exts.rho": `
        import "geo";
        pub fn g(p: geo.Point) -> i32 {
          return p.len();
        }
        ext geo.Point {
          fn len(self) -> i32 {
            return self.x + self.y;
          }
        }
        `,
      },
    );
    assert.equal(value, 0);
  });

  it("an ext block joins the program only when its module loads", async () => {
    // The load law: a module nothing imports contributes nothing — its ext
    // methods do not exist, and a call naming one refuses with the plain
    // no-method error even in the type's own helper's caller (here the root
    // imports only geo, so exts never loads and `p.len()` has no answer).
    expectProjectError(
      `
      import "geo";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        return p.len();
      }
      `,
      {
        "geo.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
        "exts.rho": `
        import "geo";
        ext geo.Point {
          pub fn len(self) -> i32 {
            return self.x + self.y;
          }
        }
        `,
      },
      "type 'geo.Point' has no method 'len'",
    );
    // The same program with the ext module imported: the method exists and
    // dispatches.
    const { value } = await runProject(
      `
      import "geo";
      import "exts";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        return p.len();
      }
      `,
      {
        "geo.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
        "exts.rho": `
        import "geo";
        ext geo.Point {
          pub fn len(self) -> i32 {
            return self.x + self.y;
          }
        }
        `,
      },
    );
    assert.equal(value, 7);
  });

  it("an ext method dispatches at a call site that never imports the ext module", async () => {
    // The dispatch law, once the ext module loads anywhere: the methods are
    // found through the type, not through the caller's imports — a third
    // module that imports only the type's module resolves the ext method.
    // The pin names today's behavior: the ext surface is program-wide, so
    // a call site can depend on a module its own import list never names.
    const { value } = await runProject(
      `
      import "geo";
      import "exts";
      import "mid";
      fn main() -> i32 {
        let p: geo.Point = geo.make(3, 4);
        if mid.check(p) != 7 {
          return 1;
        }
        return p.len();
      }
      `,
      {
        "geo.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
        "exts.rho": `
        import "geo";
        ext geo.Point {
          pub fn len(self) -> i32 {
            return self.x + self.y;
          }
        }
        `,
        "mid.rho": `
        import "geo";
        pub fn check(p: geo.Point) -> i32 {
          return p.len();
        }
        `,
      },
    );
    assert.equal(value, 7);
  });

  it("a trait impl of an imported trait for a local type stays legal (the orphan rule)", async () => {
    const { value } = await runProject(
      `
      import "geo";
      struct Local { v: i32 }
      fn main() -> i32 {
        let l = Local { v: 1 };
        return l.show().len();
      }
      impl geo.Show for Local {
        fn show(self) -> string {
          return "pt";
        }
      }
      `,
      {
        "geo.rho": `
        pub trait Show { fn show(self) -> string; }
        pub struct Point { x: i32, y: i32 }
        pub fn make(x: i32, y: i32) -> Point {
          return Point { x: x, y: y };
        }
        `,
      },
    );
    assert.equal(value, 2);
  });
});

describe("multi-file: pub marks the module's surface", () => {
  // `pub` on every kind of item, in a NON-root file: the struct, the enum,
  // the trait and the constant are the module's surface — the importing
  // root constructs the struct, matches the enum's variants, reads the
  // constant qualified, and calls the trait method through the module's own
  // impl — and the whole program runs leak-free. (The old checker refused
  // `pub` on these kinds in the root file; the refusal is gone and `pub`
  // means the same thing in every file.)
  it("a non-root file's pub struct, enum, trait and const are all usable through the import", async () => {
    const { value, live } = await runProject(
      `
      import "lib";
      fn main() -> i32 {
        let m = lib.Meter { v: 7 };
        let u = lib.Unit.M;
        let rendered = match u { lib.Unit.M => m.labeled(), lib.Unit.Cm => 0 };
        let scaled = lib.scaled(5);
        println("\${lib.SCALE} \${rendered} \${scaled}");
        return lib.SCALE + rendered + scaled;
      }
      `,
      {
        "lib.rho": `
        pub struct Meter { v: i32 }
        pub enum Unit { M, Cm }
        pub const SCALE: i32 = 3;
        pub trait Labeled {
          fn labeled(self) -> i32;
        }
        impl Labeled for Meter {
          fn labeled(self) -> i32 { self.v }
        }
        pub fn scaled(n: i32) -> i32 {
          n * SCALE
        }
        `,
      },
    );
    assert.equal(value, 25);
    assert.equal(live, 0);
  });

  it("the module's pub types still answer only through qualification", () => {
    // The surface mark changes nothing about the namespace law: an
    // unqualified use of the module's pub struct is still undefined in the
    // root, exactly as for a non-pub one.
    const result = checkProject(
      [
        'import "lib";',
        "fn main() -> i32 {",
        "  let m = Meter { v: 1 };",
        "  return m.v;",
        "}",
        "",
      ].join("\n"),
      { resolve: (p) => (p === "lib.rho" ? "pub struct Meter { v: i32 }\n" : null) },
    );
    assert.equal(result.check.ok, false, "the unqualified use must stay undefined");
    assert.ok(
      result.check.diagnostics.some((d) => d.message.includes("Meter")),
      `expected the unknown-name diagnostic, got: ${JSON.stringify(result.check.diagnostics.map((d) => d.message))}`,
    );
  });
});

describe("a std unit checked as a root file", () => {
  // `rho check std/bits.rho` outside a project reads the unit as the ROOT:
  // its pub fns take the export roles and every pub item must check
  // clean. std/bits.rho carries a pub struct (`BitW`, the writer state
  // crossing the export boundary inside the pub fns' signatures), so this
  // is exactly that shape.
  it("std/bits.rho checks clean with its pub items and export-shaped pub fns", () => {
    const stdDir = fileURLToPath(new URL("../../../../packages/std/src/", import.meta.url));
    const path = `${stdDir}bits.rho`;
    const source = readFileSync(path, "utf8");
    const checked = checkProject(source, {
      path,
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${p}`;
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
      scopes: [{ dir: stdDir, dependencies: [] }],
    });
    assert.equal(
      checked.check.ok,
      true,
      `std/bits.rho as a root file must check: ${JSON.stringify(checked.check.diagnostics)}`,
    );
    assert.equal(checked.check.diagnostics.length, 0, "no diagnostics of any kind");
  });
});

describe("multi-file: generics across modules", () => {
  it("monomorphizes a module's generic per use site", async () => {
    const { value } = await runProject(
      `
      import "boxes";
      fn main() -> i64 {
        let a = boxes.pick(41, 0);
        let b = boxes.pick(21i64, 0i64);
        return a as i64 + b;
      }
      `,
      {
        "boxes.rho": `
        pub struct Pair[T] { first: T, second: T }
        pub fn pick[T](a: T, b: T) -> T {
          return Pair[T] { first: a, second: b }.first;
        }
        `,
      },
    );
    assert.equal(value, 62n);
  });

  it("instantiates a module generic from inside another module", async () => {
    const { value } = await runProject(
      `
      import "outer";
      fn main() -> i32 {
        return outer.wrap(42);
      }
      `,
      {
        "outer.rho": `
        import "inner";
        pub fn wrap(x: i32) -> i32 {
          return inner.id(x) + inner.id(1);
        }
        `,
        "inner.rho": `
        pub fn id[T](x: T) -> T { return x; }
        `,
      },
    );
    assert.equal(value, 43);
  });
});

describe("multi-file: module scoping", () => {
  it("keeps same-name helpers in two modules distinct", async () => {
    const { value } = await runProject(
      `
      import "a";
      import "b";
      fn helper() -> i32 { return 100; }
      fn main() -> i32 {
        return a.helper() + b.helper() + helper();
      }
      `,
      {
        "a.rho": `
        pub fn helper() -> i32 { return 10; }
        pub enum Fruit { Apple, Pear }
        pub fn which(f: Fruit) -> i32 {
          match f {
            Fruit.Apple => 1,
            Fruit.Pear => 2,
          }
        }
        `,
        "b.rho": `
        pub fn helper() -> i32 { return 5; }
        `,
      },
    );
    assert.equal(value, 115);
  });

  it("scopes an enum's variants to their own module", () => {
    // Inside a.rho the variants are unqualified; from the root they must be
    // written qualified — the bare form is not re-exported.
    expectProjectError(
      `
      import "a";
      fn main() -> i32 {
        match a.which2() {
          Apple => 1,
          Pear => 2,
        }
      }
      `,
      {
        "a.rho": `
        pub enum Fruit { Apple, Pear }
        pub fn which2() -> Fruit { return Fruit.Apple; }
        `,
      },
      "unknown variant 'Apple'",
    );
  });

  it("matches an imported enum only through qualified patterns", async () => {
    const { value } = await runProject(
      `
      import "a";
      fn main() -> i32 {
        match a.which2() {
          a.Fruit.Apple => 1,
          a.Fruit.Pear => 2,
        }
      }
      `,
      {
        "a.rho": `
        pub enum Fruit { Apple, Pear }
        pub fn which2() -> Fruit { return Fruit.Pear; }
        `,
      },
    );
    assert.equal(value, 2);
  });

  it("does not re-export transitive imports", () => {
    expectProjectError(
      `
      import "vector";
      fn main() -> i32 {
        return math.add(1, 2);
      }
      `,
      {
        "vector.rho": `
        import "math";
        pub fn len() -> i32 { return math.add(0, 0); }
        `,
        "math.rho": `
        pub fn add(a: i32, b: i32) -> i32 { return a + b; }
        `,
      },
      "module 'math' is not imported here",
    );
  });

  it("does not leak a module's items into the root namespace", () => {
    expectProjectError(
      `
      import "lib";
      fn main() -> i32 {
        return frob(3);
      }
      `,
      {
        "lib.rho": `
        pub fn frob(x: i32) -> i32 { return x + 1; }
        `,
      },
      "undefined function 'frob'",
    );
  });
});

describe("multi-file: resolution", () => {
  it("an import never spells the self segment: './vector' is refused with the pointed fix", () => {
    const project = compileProject('import "./vector";\nfn main() -> i32 { 0 }\n', {
      resolve: files({ "vector.rho": "pub fn f() -> i32 { 0 }" }),
    });
    assert.equal(project.result.ok, false);
    const refusal = project.result.diagnostics.find((d) => d.severity === "error");
    assert.ok(refusal !== undefined, JSON.stringify(project.result.diagnostics));
    assert.match(
      refusal.message,
      /import '\.\/vector' spells the self segment '\.': write 'vector', not '\.\/vector'/,
    );
  });

  it("diagnoses a missing import on the import line", () => {
    const project = compileProject(
      'import "vector";\nfn main() -> i32 { return 0; }\n',
      { resolve: files({}) },
    );
    assert.equal(project.result.ok, false);
    const diag = project.result.diagnostics.find((d) =>
      d.message.includes("cannot resolve import 'vector'; tried 'vector.rho', 'vector/mod.rho'"),
    );
    assert.ok(diag, "expected the cannot-resolve diagnostic");
    const { module, local } = locateDiagnostic(diag!, project.modules);
    assert.equal(module.path, "<root>");
    assert.equal(local.start, 0);
    const text = formatDiagnostic(module.source, local, module.path);
    assert.ok(text.includes("1:1"), `expected line 1 in: ${text}`);
  });

  it("reports a cycle naming the chain", () => {
    expectProjectError(
      'import "a";\nfn main() -> i32 { return 0; }\n',
      {
        "a.rho": 'import "b";\nfn af() -> i32 { return 1; }\n',
        "b.rho": 'import "a";\nfn bf() -> i32 { return 2; }\n',
      },
      "circular import: a -> b -> a",
    );
  });

  it("walks a deep chain a -> b -> c", async () => {
    const { value } = await runProject(
      `
      import "a";
      fn main() -> i32 {
        return a.deep();
      }
      `,
      {
        "a.rho": `
        import "b";
        pub fn deep() -> i32 { return b.deeper() + 1; }
        `,
        "b.rho": `
        import "c";
        pub fn deeper() -> i32 { return c.deepest() + 10; }
        `,
        "c.rho": `
        pub fn deepest() -> i32 { return 100; }
        `,
      },
    );
    assert.equal(value, 111);
  });

  it("diagnoses an invalid module name from the file stem", () => {
    expectProjectError(
      'import "my-lib";\nfn main() -> i32 { return 0; }\n',
      { "my-lib.rho": "fn f() -> i32 { return 0; }\n" },
      "not a valid identifier",
    );
  });

  it("diagnoses a stem that is no identifier", () => {
    expectProjectError(
      'import "vector.txt";\nfn main() -> i32 { return 0; }\n',
      { "vector.txt": "fn f() -> i32 { return 0; }\n" },
      "module names come from the path's last segment, and 'vector.txt' is not a valid identifier",
    );
  });

  it("resolves an extension-less import to the file module", async () => {
    const { value, live } = await runProject(
      `
      import "vector";
      fn main() -> i32 {
        return vector.value();
      }
      `,
      {
        "vector.rho": `
        pub fn value() -> i32 { return 42; }
        `,
      },
    );
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("normalizes two imports of one module to one load", async () => {
    const { value } = await runProject(
      `
      import "vector";
      import "vector";
      fn main() -> i32 {
        return vector.value();
      }
      `,
      {
        "vector.rho": `
        pub fn value() -> i32 { return 42; }
        `,
      },
    );
    assert.equal(value, 42);
  });

  it("reports an ambiguity across module shapes, naming every answer", () => {
    expectProjectError(
      'import "vector";\nfn main() -> i32 { return 0; }\n',
      {
        "vector.rho": "pub fn f() -> i32 { return 1; }\n",
        "vector/mod.rho": "pub fn f() -> i32 { return 2; }\n",
      },
      "import 'vector' is ambiguous: it resolves to both 'vector.rho' and 'vector/mod.rho'; a module binding must resolve to exactly one module",
    );
  });

  it("reports a module's diagnostics prefixed with its path", () => {
    const project = compileProject(
      'import "lib";\nfn main() -> i32 { return lib.f(); }\n',
      { resolve: files({ "lib.rho": "pub fn f() -> string { return 1; }\n" }) },
    );
    assert.equal(project.result.ok, false);
    const diag = project.result.diagnostics.find((d) => d.file === "lib.rho");
    assert.ok(diag, "expected a diagnostic attributed to lib.rho");
    assert.ok(
      diag.message.includes("type mismatch") || diag.message.length > 0,
      diag.message,
    );
    // The composite source keeps each file's true line numbers.
    const { module, local } = locateDiagnostic(diag, project.modules);
    assert.equal(module.path, "lib.rho");
    assert.equal(local.start, diag.start - module.base);
  });
});

describe("multi-file: bare enum-variant constructors resolve by expected type", () => {
  // The resolution law: bare `Some(x)`/`None`/`Ok(x)`/`Err(e)` are NOT
  // nominal names — they resolve against the expected type's Option/Result
  // instantiation. Any unit's struct field or enum payload mentioning
  // Option[P] registers that instantiation in the merged module's
  // unqualified variant index; those entries must never hijack (or hide)
  // another unit's bare constructors, whose own instantiations are created
  // later — at fn-signature and body time — and are not in the index at all.
  // (On the old gate `variantIndex.has(name)` this exact shape failed to
  // compile: the first unit's bare `Some` was checked against the second
  // unit's monomorphized constructor.)

  it("compiles one unit's bare Some/None over Option[Array[byte]] next to another unit's Option over a struct", async () => {
    const mainSource = `
      import "helper";
      fn first(xs: Array[byte]) -> Option[Array[byte]] {
        if xs.len() > 0 { Some(xs) } else { None }
      }
      fn main() -> i32 {
        let mut xs: Array[byte] = Array.new();
        xs.push(7 as byte);
        let got = match first(xs) {
          Some(b) => b.len(),
          None => -1,
        };
        let s = helper.filled();
        let tagX = match s.tag {
          Some(p) => p.x,
          None => -100,
        };
        let empty: Array[byte] = Array.new();
        let noneMark = match first(empty) {
          Some(_) => -1000,
          None => 100,
        };
        return got + tagX + noneMark;
      }
    `;
    const units = {
      "helper.rho": `
        pub struct Point { x: i32, y: i32 }
        pub struct Slot {
          tag: Option[Point],
        }
        pub fn filled() -> Slot {
          return Slot { tag: Some(Point { x: 1, y: 2 }) };
        }
      `,
    };
    const { value, live } = await runProject(mainSource, units);
    // Some(b) over the root's own Array[byte] instantiation, Some(p) over
    // the helper's Point instantiation, the None arms per expected type.
    assert.equal(value, 102);
    assert.equal(live, 0);
    // The old bug was a compile ERROR, so its absence is provable at the
    // diagnostic level, not just by running: the same project must check
    // with not a single diagnostic — no form of the historical
    // misresolution message (`payload 1 of 'Option[..].Some': expected
    // ..., found ...`) may exist.
    const checked = checkProject(mainSource, { resolve: files(units) });
    assert.deepEqual(checked.check.diagnostics, []);
  });

  it("resolves each unit's bare constructors per its own payload type", async () => {
    const { value, live } = await runProject(
      `
      import "u";
      import "m";
      fn main() -> i32 {
        let mut xs: Array[byte] = Array.new();
        xs.push(3 as byte);
        let a = match u.firstTail(xs) {
          Some(b) => b.len(),
          None => -1,
        };
        let b = match m.mark(true) {
          Some(k) => k.at,
          None => -1,
        };
        let c = match m.mark(false) {
          Some(_) => -1,
          None => 42,
        };
        let d = match u.firstTail(Array.new()) {
          Some(_) => -1,
          None => 7,
        };
        return a * 100 + b * 10 + c + d;
      }
      `,
      {
        "u.rho": `
        pub fn firstTail(xs: Array[byte]) -> Option[Array[byte]] {
          if xs.len() > 0 { Some(xs) } else { None }
        }
        `,
        "m.rho": `
        pub struct Mark { at: i32 }
        pub fn mark(b: bool) -> Option[Mark] {
          if b { Some(Mark { at: 5 }) } else { None }
        }
        `,
      },
    );
    // 1*100 + 5*10 + 42 + 7 — four bare matches, two units, two payloads,
    // each resolved by its own expected type.
    assert.equal(value, 199);
    assert.equal(live, 0);
  });

  it("shares ONE instantiation when two units construct the same payload", async () => {
    // Same enum, same payload, two units: every mention resolves to the one
    // cached instantiation — the value crosses units nominally, and the
    // checker records exactly one ctor def for the payload.
    const main = `
      import "shared";
      import "extra";
      fn main() -> i32 {
        let o = shared.make(3, 4);
        return extra.getX(o) + match o {
          Some(p) => p.y,
          None => 0,
        };
      }
    `;
    const map = {
      "shared.rho": `
      pub struct Pt { x: i32, y: i32 }
      pub fn make(x: i32, y: i32) -> Option[Pt] {
        Some(Pt { x: x, y: y })
      }
      `,
      "extra.rho": `
      import "shared";
      pub fn getX(o: Option[shared.Pt]) -> i32 {
        match o {
          Some(p) => p.x,
          None => -1,
        }
      }
      `,
    };
    const { value, live } = await runProject(main, map);
    assert.equal(value, 7);
    assert.equal(live, 0);
    const project = checkProject(main, { resolve: files(map) });
    const defs = new Set<unknown>();
    for (const info of project.check.enumCtors.values()) {
      if (info.def.name === "Option[shared.Pt]") defs.add(info.def);
    }
    assert.equal(defs.size, 1, "one shared instantiation for Option[shared.Pt]");
  });

  it("a user enum's Some/None in one module neither hijacks nor hides another's bare names", async () => {
    // The shadow law mirrors variant visibility: a user enum's variants are
    // module-scoped, so its `Some`/`None` variants bind only inside their
    // own module — where they keep winning over the built-ins (the bare
    // `Some(9)` call and the bare `Some(v)`/`None` patterns inside
    // other.rho below). From any other unit the same names resolve by the
    // expected type instead, and the foreign enum stays reachable only
    // qualified.
    const { value, live } = await runProject(
      `
      import "other";
      fn main() -> i32 {
        let o: Option[i64] = Some(12i64);
        let a = match o {
          Some(v) => v as i32,
          None => 0,
        };
        let mut xs: Array[byte] = Array.new();
        xs.push(2 as byte);
        let b = match Some(xs) {
          Some(bytes) => bytes.len(),
          None => 0,
        };
        let c = match None {
          Some(v) => v,
          None => 5,
        };
        let d = match other.value() {
          other.Answer.Some(v) => v,
          other.Answer.None => 0,
        };
        let e = other.unwrapOr(other.none(), 3);
        return a + b * 100 + c * 10000 + d * 1000000 + e * 10000000;
      }
      `,
      {
        "other.rho": `
        pub enum Answer { Some(i32), None }
        pub fn value() -> Answer {
          // Bare inside the owning module: the user enum's Some wins over
          // the built-in Option constructor by expected type.
          return Some(9);
        }
        pub fn none() -> Answer {
          // A payload-less user variant has no bare expression spelling —
          // only the constructor call does — so this arm stays qualified.
          return Answer.None;
        }
        pub fn unwrapOr(a: Answer, d: i32) -> i32 {
          match a {
            Some(v) => v,
            None => d,
          }
        }
        `,
      },
    );
    assert.equal(value, 39050112);
    assert.equal(live, 0);
  });

  it("still refuses a genuinely wrong cross-unit payload, naming the caller's own expected payload", () => {
    // The negative face of the law: resolution by expected type is not
    // leniency. With the helper's Option[Point] sitting in the bare-name
    // index, a bare Some whose caller expects Option[Array[byte]] must be
    // refused FOR THE CALLER'S payload. The old gate refused it too, but
    // through the foreign instantiation — it resolved the call against
    // `Option[helper.Point]` and reported
    // `payload 1 of 'Option[helper.Point].Some': expected 'helper.Point', found 'i32'`,
    // blaming a type the caller never wrote. The refusal must speak in the
    // expected type's terms and must not mention the foreign one.
    const project = compileProject(
      `
      import "helper";
      fn main() -> i32 {
        let o: Option[Array[byte]] = Some(7);
        return 0;
      }
      `,
      {
        resolve: files({
          "helper.rho": `
          pub struct Point { x: i32, y: i32 }
          pub struct Slot { tag: Option[Point] }
          `,
        }),
      },
    );
    assert.equal(project.result.ok, false, "expected a compile error, got ok");
    const errors = project.result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(errors.length, 1, `expected exactly one error, got: ${JSON.stringify(errors.map((d) => d.message))}`);
    assert.ok(
      errors[0]!.message.includes("expected 'Array[byte]', found 'i32'"),
      `expected the caller's payload to be blamed, got: ${errors[0]!.message}`,
    );
    assert.ok(
      !errors[0]!.message.includes("helper.Point"),
      `the foreign instantiation must not appear in the diagnostic, got: ${errors[0]!.message}`,
    );
  });

  it("a foreign user enum's Some is not constructible bare from another unit", () => {
    // The hide face: `other.Answer`'s Some/None are module-scoped, so from
    // the root a bare `Some(9)` against an `other.Answer` expectation must
    // be refused — the bare name builds Option[i32], which is not the
    // foreign enum. (Before the visibility filter a foreign user enum
    // leaked into every other unit's shadow decision; this pins the
    // refusal that replaces the leak.)
    expectProjectError(
      `
      import "other";
      fn main() -> i32 {
        let bad: other.Answer = Some(9);
        return 0;
      }
      `,
      { "other.rho": `pub enum Answer { Some(i32), None }` },
      "expected 'other.Answer', found 'Option[i32]'",
    );
  });

  it("a same-file Option mention in a struct field does not poison bare constructors", async () => {
    // The single-file face of the same law: the struct field registers
    // Option[Point] in the unqualified index during type-body collection,
    // while first()'s Option[Array[byte]] is created later at
    // signature-checking time — the bare `Some(xs)` must still resolve by
    // its expected type, and the bare Ok/Err twins likewise.
    const { value, live } = await runProject(
      `
      struct Point { x: i32, y: i32 }
      struct Slot { tag: Option[Point] }
      struct Carry { r: Result[i32, string] }
      fn first(xs: Array[byte]) -> Option[Array[byte]] {
        if xs.len() > 0 { Some(xs) } else { None }
      }
      fn ok2() -> Result[i32, string] {
        Ok(2)
      }
      fn main() -> i32 {
        let mut xs: Array[byte] = Array.new();
        xs.push(7 as byte);
        let a = match first(xs) {
          Some(b) => b.len(),
          None => -1,
        };
        let s = Slot { tag: Some(Point { x: 6, y: 7 }) };
        let b = match s.tag {
          Some(p) => p.x + p.y,
          None => -1,
        };
        let c = match first(Array.new()) {
          Some(_) => -1,
          None => 5,
        };
        let d = match ok2() {
          Ok(v) => v,
          Err(_) => -1,
        };
        return a + b * 10 + c * 100 + d * 1000;
      }
      `,
      {},
    );
    assert.equal(value, 2631);
    assert.equal(live, 0);
  });
});

describe("multi-file: main ownership", () => {
  it("errors on a module-defined main and keeps the module usable", () => {
    const project = compileProject(
      `
      import "lib";
      fn main() -> i32 { return lib.f(); }
      `,
      {
        resolve: files({
          "lib.rho": `
          pub fn f() -> i32 { return 1; }
          pub fn main() -> i32 { return 2; }
          `,
        }),
      },
    );
    assert.equal(project.result.ok, false);
    // Exactly the ownership diagnostic: the module's other items still
    // resolve, and the error is attributed to the module's file.
    const errors = project.result.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(
      errors.map((d) => `${d.file}: ${d.message}`),
      ["lib.rho: main is only valid in the program's root file"],
    );
  });

  it("honors the root-only main", async () => {
    // The root's main is the entry point; modules contribute no main.
    const { value } = await runProject(
      `
      import "pure";
      fn main() -> i32 { return pure.answer(); }
      `,
      {
        "pure.rho": "pub fn answer() -> i32 { return 42; }\n",
      },
    );
    assert.equal(value, 42);
  });

  it("accepts a library module without main", async () => {
    const { value, live } = await runProject(
      `
      import "pure";
      fn main() -> i64 {
        let s = pure.sum_to(10);
        return s;
      }
      `,
      {
        "pure.rho": `
        pub fn sum_to(n: i64) -> i64 {
          let mut acc: i64 = 0;
          for i in 1i64..=n {
            acc += i;
          }
          return acc;
        }
        `,
      },
    );
    assert.equal(value, 55n);
    assert.equal(live, 0);
  });
});

describe("multi-file: the resolver seam", () => {
  it("calls resolve with the candidate path and the importing file", () => {
    const seen: Array<[string, string]> = [];
    compileProject(
      'import "sub/one";\nfn main() -> i32 { return 0; }\n',
      {
        path: "prog/main.rho",
        resolve: (path, importingFile) => {
          seen.push([path, importingFile]);
          // The candidate law probes both module shapes: the file module's
          // answer carries the nested import, the directory-entry probes
          // answer nothing.
          if (path === "sub/one.rho") return 'import "../two";\nfn f() -> i32 { return 0; }\n';
          if (path === "../two.rho") return "fn g() -> i32 { return 0; }\n";
          return null;
        },
        onPath: (importingFile, path) => {
          seen.push([`onPath:${importingFile}`, path]);
        },
      },
    );
    assert.deepEqual(seen, [
      ["onPath:prog/main.rho", "sub/one"],
      ["sub/mod.rho", "prog/main.rho"],
      ["sub/one.rho", "prog/main.rho"],
      ["sub/one/mod.rho", "prog/main.rho"],
      ["onPath:prog/sub/one.rho", "../two"],
      ["../two.rho", "prog/sub/one.rho"],
      ["../two/mod.rho", "prog/sub/one.rho"],
    ]);
  });

  it("keeps single-file compile(source) rejecting imports, naming the project path", () => {
    const result = compile('import "vector";\nfn main() -> i32 { return 0; }\n');
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
      ["imports resolve in a multi-file project (a rho.toml naming the files) — a single-file program cannot resolve them; move the sources into a project or drop the import"],
    );
    // check() behaves the same.
    const checked = check('import "vector";\nfn main() -> i32 { return 0; }\n');
    assert.equal(checked.ok, false);
    assert.ok(
      checked.diagnostics.some((d) =>
        d.message.includes("imports resolve in a multi-file project"),
      ),
    );
  });

  it("names a module file that fails to parse", () => {
    expectProjectError(
      'import "broken";\nfn main() -> i32 { return 0; }\n',
      { "broken.rho": "pub fn f( { return 0; }\n" },
      "expected",
    );
  });
});

// Import-resolution diagnostics must all be reachable and pinned.
describe("multi-file: import diagnostics are pinned", () => {
  it("the import path laws each carry their own message", () => {
    expectProjectError('import "";', {}, "import path is empty");
    expectProjectError(
      'import "./vector";',
      {},
      "import './vector' spells the self segment '.': write 'vector', not './vector'",
    );
    expectProjectError('import ".";', {}, "import '.' spells the self segment '.'");
    expectProjectError(
      'import "/abs/vector";',
      {},
      "import '/abs/vector' must be a relative path (imports resolve against the importing file's directory)",
    );
    expectProjectError(
      'import "vector.txt";',
      {},
      "module names come from the path's last segment, and 'vector.txt' is not a valid identifier",
    );
    expectProjectError(
      'import "Option";',
      { "Option.rho": "pub fn f() -> i32 { 0 }" },
      "import 'Option': module name 'Option' is reserved; rename the module",
    );
    // Two imports of ONE file binding the same name to two different
    // modules: the per-file collision, one error naming both lines and the
    // `as` fix. The project-wide stem-uniqueness rule is gone — two files
    // with the same stem import side by side under aliases (pinned below).
    const collision = compileProject('import "a/vector";\nimport "b/vector";', {
      resolve: files({
        "a/vector.rho": "pub fn f() -> i32 { 0 }",
        "b/vector.rho": "pub fn g() -> i32 { 0 }",
      }),
    });
    assert.equal(collision.result.ok, false);
    const collisionErrors = collision.result.diagnostics.filter((d) => d.severity === "error");
    assert.equal(collisionErrors.length, 1, `expected one error, got: ${JSON.stringify(collisionErrors.map((d) => d.message))}`);
    assert.ok(
      collisionErrors[0]!.message.includes("both bind the module name 'vector'"),
      collisionErrors[0]!.message,
    );
    assert.ok(collisionErrors[0]!.message.includes("(line 1 and line 2)"), collisionErrors[0]!.message);
    assert.ok(collisionErrors[0]!.message.includes("rename one with 'as'"), collisionErrors[0]!.message);
    expectProjectError(
      'import "a/util" as helper;\nfn helper() -> i32 { return 0; }\nfn main() -> i32 { return helper(); }',
      { "a/util.rho": "pub fn one() -> i32 { return 1; }" },
      "import 'a/util': alias 'helper' collides with a top-level fn of this file; choose another name",
    );
    expectProjectError(
      'import "a/util" as Option;\nfn main() -> i32 { return 0; }',
      { "a/util.rho": "pub fn one() -> i32 { return 1; }" },
      "import 'a/util': module alias 'Option' is reserved; choose another name",
    );
    expectProjectError(
      'import "a/util" as fn;\nfn main() -> i32 { return 0; }',
      { "a/util.rho": "pub fn one() -> i32 { return 1; }" },
      "an identifier after 'as'",
    );
  });

  it("module paths are bounded at module.Type.Variant", () => {
    expectProjectError(
      'import "vector";\nfn main() -> i32 { vector.one.two.three; }',
      { "vector.rho": "pub fn one() -> i32 { 1 }" },
      "path 'vector.one.two.three' has too many segments; at most module.Type.Variant is supported",
    );
  });
});

// Import aliases: `import "path" as name;` binds the module under a
// file-local name. The law under test:
// - two same-stem modules import together under two aliases, and every
//   qualified form (fn, struct literal, type, variant, pattern) resolves
//   through the alias;
// - the same name binds DIFFERENTLY in different files — module namespaces
//   are per file;
// - the same resolved file imported twice (plain and aliased) is one module
//   bound under two names;
// - an alias replaces the stem entirely, so a file whose stem is no usable
//   identifier becomes importable.
describe("multi-file: import aliases", () => {
  it("imports two same-stem modules under two aliases and runs qualified uses", async () => {
    const { value, live } = await runProject(
      `
      import "a/vec" as va;
      import "b/vec" as vb;
      fn main() -> i32 {
        let p = va.Point { x: 20, y: 22 };
        let q = vb.Point { x: 3, y: 4 };
        let s = va.Shape.Square(4);
        return va.sum(p) * 100 + vb.sum(q) * 10 + va.area(s) + match s {
          va.Shape.Square(n) => n,
          va.Shape.Circle(_) => 0,
        };
      }
      `,
      {
        "a/vec.rho": `
        pub struct Point { x: i32, y: i32 }
        pub enum Shape { Circle(i32), Square(i32) }
        pub fn sum(p: Point) -> i32 { return p.x + p.y; }
        pub fn area(s: Shape) -> i32 {
          return match s { Shape.Circle(r) => 3 * r * r, Shape.Square(n) => n };
        }
        `,
        "b/vec.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn sum(p: Point) -> i32 { return p.x + p.y; }
        `,
      },
    );
    assert.equal(value, 4278);
    assert.equal(live, 0);
  });

  it("binds the same name to different modules in different files", async () => {
    const { value, live } = await runProject(
      `
      import "mid";
      fn main() -> i32 { return mid.pick(); }
      `,
      {
        "mid.rho": `
        import "a/util" as util;
        import "b/util" as other;
        pub fn pick() -> i32 { return util.one() * 10 + other.two(); }
        `,
        "a/util.rho": "pub fn one() -> i32 { return 1; }",
        "b/util.rho": "pub fn two() -> i32 { return 2; }",
      },
    );
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("binds one resolved file under two names when imported twice", async () => {
    const { value, live } = await runProject(
      `
      import "a/util";
      import "a/util" as again;
      fn main() -> i32 { return util.one() + again.one(); }
      `,
      { "a/util.rho": "pub fn one() -> i32 { return 1; }" },
    );
    assert.equal(value, 2);
    assert.equal(live, 0);
  });

  it("an alias replaces the stem, so an unidentifiable stem becomes importable", async () => {
    const { value, live } = await runProject(
      `
      import "my-tools" as tools;
      fn main() -> i32 { return tools.answer(); }
      `,
      { "my-tools.rho": "pub fn answer() -> i32 { return 42; }" },
    );
    assert.equal(value, 42);
    assert.equal(live, 0);
  });
});

// A module error that kills a signature poisons every call into it: a match
// on such a call checks its arms loosely and their pattern bindings are never
// declared, so each binding use reports `undefined variable` — far from the
// cause, reading as an independent bug in the importing file. The checker
// proves the link (the name is one the arm pattern binds) and marks the
// diagnostic downstream of the module's own error; nothing is suppressed.
describe("multi-file: cascade attribution", () => {
  it("a module's signature failure names itself on the importing file's lost binding", () => {
    const checked = checkProject(
      'import "events";\n\nfn main() -> i32 {\n  match events.load() {\n    events.Loaded(evs) => evs,\n    events.Empty => 0,\n  }\n}\n',
      {
        path: "main.rho",
        resolve: files({
          "events.rho":
            "pub enum Event {\n  Loaded(i32),\n  Empty,\n}\n\npub fn load() -> Evnt {\n  return Event.Empty;\n}\n",
        }),
      },
    );
    assert.equal(checked.ok, false);
    const root = checked.diagnostics.find((d) => d.message.includes("unknown type 'Evnt'"));
    assert.ok(root !== undefined, `root error missing: ${JSON.stringify(checked.diagnostics)}`);
    assert.equal(root.file, "events.rho", "the root error sits in the module");
    assert.equal(root.downstream, undefined, "the root is not marked downstream");
    const follow = checked.diagnostics.find(
      (d) =>
        d.message.includes("undefined variable 'evs'") &&
        d.message.includes("the match scrutinee failed to check"),
    );
    assert.ok(follow !== undefined, `attributed follower missing: ${JSON.stringify(checked.diagnostics)}`);
    assert.equal(follow.file, "main.rho", "the follower sits in the importing file");
    assert.equal(follow.downstream, true, "the follower is marked downstream");
  });

  it("a module's signature failure names itself on the importing file's lost destructuring", () => {
    // The same root, the other shape in the family: the destructuring `let`
    // never sees a tuple, declares nothing, and its later uses are attributed
    // to the module's own error — still nothing suppressed.
    const checked = checkProject(
      'import "events";\n\nfn main() -> i32 {\n  let (a, b) = events.load();\n  a + b\n}\n',
      {
        path: "main.rho",
        resolve: files({
          "events.rho":
            "pub enum Event {\n  Loaded(i32),\n  Empty,\n}\n\npub fn load() -> Evnt {\n  return Event.Empty;\n}\n",
        }),
      },
    );
    assert.equal(checked.ok, false);
    const root = checked.diagnostics.find((d) => d.message.includes("unknown type 'Evnt'"));
    assert.ok(root !== undefined, `root error missing: ${JSON.stringify(checked.diagnostics)}`);
    assert.equal(root.file, "events.rho", "the root error sits in the module");
    assert.equal(root.downstream, undefined, "the root is not marked downstream");
    for (const name of ["a", "b"]) {
      const follow = checked.diagnostics.find(
        (d) =>
          d.message.includes(`undefined variable '${name}'`) &&
          d.message.includes("the destructuring 'let' initializer failed to check"),
      );
      assert.ok(follow !== undefined, `attributed follower '${name}' missing: ${JSON.stringify(checked.diagnostics)}`);
      assert.equal(follow.file, "main.rho", `the follower '${name}' sits in the importing file`);
      assert.equal(follow.downstream, true, `the follower '${name}' is marked downstream`);
    }
  });

  it("a module's signature failure names itself on the importing file's lost assignment target", () => {
    // The write-side shape across files: the assignment target walk — not
    // just the read side — answers to the module's error.
    const checked = checkProject(
      'import "events";\n\nfn main() -> i32 {\n  match events.load() {\n    events.Loaded(evs) => { evs = 1; 0 },\n    events.Empty => 0,\n  }\n}\n',
      {
        path: "main.rho",
        resolve: files({
          "events.rho":
            "pub enum Event {\n  Loaded(i32),\n  Empty,\n}\n\npub fn load() -> Evnt {\n  return Event.Empty;\n}\n",
        }),
      },
    );
    assert.equal(checked.ok, false);
    const root = checked.diagnostics.find((d) => d.message.includes("unknown type 'Evnt'"));
    assert.ok(root !== undefined, `root error missing: ${JSON.stringify(checked.diagnostics)}`);
    assert.equal(root.downstream, undefined, "the root is not marked downstream");
    const follow = checked.diagnostics.find(
      (d) =>
        d.message.includes("undefined variable 'evs'") &&
        d.message.includes("the match scrutinee failed to check"),
    );
    assert.ok(follow !== undefined, `attributed follower missing: ${JSON.stringify(checked.diagnostics)}`);
    assert.equal(follow.file, "main.rho", "the follower sits in the importing file");
    assert.equal(follow.downstream, true, "the follower is marked downstream");
  });
});

// The toolchain's std is an ordinary dependency named `std`: the host
// registers it (the CLI, LSP and browser hosts each point it at the
// toolchain's std directory), and the driver routes `std/…` imports with the
// same first-segment law as any `[dependencies]` entry — no std-specific
// code inside the compiler.
describe("multi-file: the builtin std dependency", () => {
  /**
   * A disk-like resolver over a map of display path -> source: a rooted
   * candidate — absolute, or `./`-prefixed when the root spelled itself
   * relative — answers directly, a relative one resolves against the
   * importing file's directory first, exactly what the CLI's resolver does.
   */
  function diskLikeFiles(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
    return (path, importingFile) => {
      const rooted = path.startsWith("/") || path.startsWith("./");
      const name = rooted ? path.replace(/^\.\//, "") : path;
      if (map[name] !== undefined) return map[name];
      if (rooted) return null;
      const cut = Math.max(importingFile.lastIndexOf("/"), importingFile.lastIndexOf("\\"));
      if (cut === -1) return null;
      return map[`${importingFile.slice(0, cut)}/${path}`] ?? null;
    };
  }

  /** A scope table with one dependency named `std` rooted at `stdlib/`. */
  function stdScopes(): ProjectScope[] {
    return [{ dir: "", dependencies: [{ name: "std", root: "stdlib" }] }];
  }

  function expectAmbiguous(main: string, map: Record<string, string>, needle: string): void {
    const project = compileProject(main, { resolve: files(map), scopes: stdScopes() });
    assert.equal(project.result.ok, false, "expected a compile error, got ok");
    assert.ok(
      project.result.diagnostics.some((d) => d.severity === "error" && d.message.includes(needle)),
      `expected an error containing '${needle}', got: ${JSON.stringify(
        project.result.diagnostics.map((d) => `${d.file}: ${d.message}`),
      )}`,
    );
  }

  it("routes an extension-less std import into the dependency root", async () => {
    const project = compileProject(
      `
      import "std/json";
      fn main() -> i32 {
        return json.parse("[3, 14]".intoBytes());
      }
      `,
      {
        resolve: diskLikeFiles({
          // The dep-routed unit imports a bare sibling the way the real std
          // units do: it must resolve under the dependency's root, not the
          // importing file's directory.
          "stdlib/json.rho": `
          import "bytesio";
          pub fn parse(text: Bytes) -> i32 { return text.len() + sibling(); }
          pub fn sibling() -> i32 { return 1; }
          `,
          "stdlib/bytesio.rho": "pub fn unit() -> i32 { return 0; }\n",
        }),
        scopes: stdScopes(),
      },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
  });

  it("the dependency root answers when the importing file's directory has nothing", async () => {
    const project = compileProject(
      `
      import "std/json";
      fn main() -> i32 {
        return json.parse("[]".intoBytes());
      }
      `,
      {
        resolve: diskLikeFiles({
          "stdlib/json.rho": "pub fn parse(text: Bytes) -> i32 { return 0; }\n",
        }),
        scopes: stdScopes(),
      },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
  });

  it("ambiguity across locations names both candidates", () => {
    expectAmbiguous(
      'import "std/vec";\nfn main() -> i32 { return 0; }\n',
      {
        "std/vec.rho": "pub fn f() -> i32 { return 1; }\n",
        "stdlib/vec.rho": "pub fn f() -> i32 { return 2; }\n",
      },
      "it resolves to both 'std/vec.rho' and 'stdlib/vec.rho'",
    );
  });

  it("ambiguity across module shapes inside one location names both", () => {
    expectAmbiguous(
      'import "stdlib/vec";\nfn main() -> i32 { return 0; }\n',
      {
        "stdlib/vec.rho": "pub fn f() -> i32 { return 1; }\n",
        "stdlib/vec/mod.rho": "pub fn f() -> i32 { return 2; }\n",
      },
      "it resolves to both 'stdlib/vec.rho' and 'stdlib/vec/mod.rho'",
    );
  });

  it("the cannot-resolve hint lists the module shapes", () => {
    expectAmbiguous(
      'import "std/jso";\nfn main() -> i32 { return 0; }\n',
      {},
      "cannot resolve import 'std/jso'; tried 'std/jso.rho', 'std/jso/mod.rho': imports resolve against the importing file's directory, then under dependency 'std' at 'stdlib'",
    );
  });

  it("a bare name never reaches into the std dependency", () => {
    expectAmbiguous(
      'import "json";\nfn main() -> i32 { return 0; }\n',
      { "stdlib/json.rho": "pub fn f() -> i32 { return 1; }\n" },
      "cannot resolve import 'json'; tried 'json.rho', 'json/mod.rho': imports resolve against the importing file's directory",
    );
  });
});

describe("multi-file: cross-module rewriting of every construct family", () => {
  // The merge rewrites each module's AST into one mangled program; these tests
  // walk rewriter paths that plain struct/function imports never reach.
  it("a trait and its impls rewrite across modules (qualified and own-module impl)", async () => {
    const { value } = await runProject(
      `
      import "shapes";
      struct Square { s: i32 }
      impl shapes.Describe for Square {
        fn describe(self) -> i32 { return self.s * 2; }
      }
      fn main() -> i32 {
        let sq = Square { s: 10 };
        return shapes.render(Square { s: 3 }) + sq.describe();
      }
      `,
      {
        // The trait lives in the module and is impl'd there too, so the
        // rewriter must prefix the impl's trait name inside its own module.
        "shapes.rho": `
        pub trait Describe { fn describe(self) -> i32; }
        pub fn render[T: Describe](shown: T) -> i32 { return shown.describe(); }
        pub struct Dot { r: i32 }
        impl Describe for Dot { fn describe(self) -> i32 { return self.r; } }
        `,
      },
    );
    assert.equal(value, 3 * 2 + 10 * 2);
  });

  it("closures, while loops, if/else, unary and field reads rewrite inside a module", async () => {
    const { value } = await runProject(
      'import "lib";\nfn main() -> i32 { return lib.run(5); }\n',
      {
        "lib.rho": `
        pub fn run(n: i32) -> i32 {
          let f = fn(x: i32) -> i32 { return x * 2; };
          let mut acc = 0;
          let mut i = 0;
          while i < n {
            if i % 2 == 0 {
              acc = acc + f(i);
            } else {
              acc = acc - 1;
            }
            i += 1;
          }
          return -acc;
        }
        `,
      },
    );
    // i=0,2,4 add f(i)=0,4,8; i=1,3 subtract 1 each -> 12 - 2 = 10, negated.
    assert.equal(value, -10);
  });

  it("a function type annotation rewrites inside a module", async () => {
    const { value } = await runProject(
      'import "apply";\nfn main() -> i32 { return apply.run(fn(x: i32) -> i32 { return x + 1; }, 5); }\n',
      {
        "apply.rho": `pub fn run(f: (i32) -> i32, v: i32) -> i32 { return f(v); }\n`,
      },
    );
    assert.equal(value, 6);
  });

  it("indexing sugar rewrites across modules: indexed call result, path in the index, path in an index write", async () => {
    const { value } = await runProject(
      `
      import "lib";
      fn main() -> i32 {
        // The indexed expression is an imported module's call result.
        let first = lib.make()[0];
        // The path sits inside the brackets.
        let mut xs: Array[i32] = Array.new();
        xs.push(10);
        xs.push(20);
        let picked = xs[lib.pick(1)];
        // The same two positions on an index WRITE (and its compound form).
        xs[lib.pick(0)] = 30;
        xs[1] += lib.pick(2);
        return first + picked + xs[0] + xs[1];
      }
      `,
      {
        "lib.rho": `
        pub fn make() -> Array[i32] {
          let mut out: Array[i32] = Array.new();
          out.push(7);
          return out;
        }
        pub fn pick(i: i32) -> i32 { return i; }
        `,
      },
    );
    // 7 + 20 + 30 + (20 + 2) = 79.
    assert.equal(value, 79);
  });

  it("a for loop's index binding shadows this module's fns inside its body", async () => {
    const { value } = await runProject(
      'import "lib";\nfn main() -> i32 { return lib.sum(); }\n',
      {
        // Inside sum's body the `for i, v in ...` loop binds `i`; the bare
        // `i` references below must read the loop index, NOT the module's
        // own top-level fn `i`, or the merge renames them under the binding.
        "lib.rho": `
        pub fn i() -> i32 { return 1000; }
        pub fn sum() -> i32 {
          let mut xs: Array[i32] = Array.new();
          xs.push(3);
          xs.push(4);
          let mut acc = 0;
          for i, v in xs {
            acc += v * i;
          }
          return acc;
        }
        `,
      },
    );
    // 3*0 + 4*1 = 4 (a wrong rewrite would answer 3004 or fail to compile).
    assert.equal(value, 4);
  });

  it("a module-qualified variant pattern from a module this file did not import is an error", () => {
    expectProjectError(
      'import "mid";\nimport "leaf";\nfn main() -> i32 { return mid.go(); }\n',
      {
        // mid sees leaf loaded in the project but does not import it itself.
        "mid.rho": `pub fn go() -> i32 { let e = leaf.E.A; return match e { leaf.E.A => 1 }; }\n`,
        "leaf.rho": "pub enum E { A }\n",
      },
      'module \'leaf\' is not imported here; imports are not re-exported, add import "leaf" to this file',
    );
  });

  it("a nested ../ import joins into a display path and resolves against the parent dir", async () => {
    // The resolver receives the path as written ("../lib.rho"), like a disk
    // reader would; display paths are joined lexically for diagnostics.
    const project = compileProject('import "sub/x";\nfn main() -> i32 { return x.go(); }\n', {
      resolve: (path) => {
        if (path === "sub/x.rho") return 'import "../lib";\npub fn go() -> i32 { return lib.go() + 1; }\n';
        if (path === "../lib.rho" || path === "lib.rho") return "pub fn go() -> i32 { return 2; }\n";
        return null;
      },
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    const instance = await instantiateRho(project.result.wasm!.slice());
    const mainFn = instance.exports.main as () => number | bigint;
    assert.equal(mainFn(), 3);
  });
});

describe("module-file rewrite edges (2026 audit)", () => {
  it("rewrites dyn traits, for-in, casts, try, struct literals, block exprs and interpolation inside a module", async () => {
    // Every construct here gains the module prefix during flattening when it
    // names one of this module's own items; each one is pinned here.
    const { value, live } = await runProject(
      `import "aux";
       fn main() -> i32 {
         let mut xs: Array[i32] = Array.new();
         xs.push(3);
         xs.push(4);
         let t = aux.open(Ok(5));
         let unwrapped = match t { Ok(v) => v, Err(_) => 0 };
         aux.sum(xs) + aux.floor(2.9) + unwrapped + aux.lit()
       }`,
      {
        "aux.rho": `pub trait Hello { fn hi(self) -> i32; }
pub struct Impl {}
impl Hello for Impl { fn hi(self) -> i32 { 7 } }
pub fn greet() -> i32 { let o: dyn Hello = Impl {}; o.hi() }
pub fn sum(xs: Array[i32]) -> i32 {
  let mut t = 0;
  for x in xs { t += x; }
  t
}
pub fn floor(f: f64) -> i32 { f as i32 }
pub fn open(r: Result[i32, string]) -> Result[i32, string] { let v = r?; Ok(v + 1) }
pub struct Pt { x: i32, y: i32 }
pub fn lit() -> i32 {
  let p = Pt { x: 2, y: 3 };
  let q = { p.x + p.y };
  let s = "q=\${q}";
  greet() + q + s.len()
}`,
      },
    );
    // 3+4, floor(2.9)=2, unwrap=6, lit = greet 7 + q 5 + "q=5".len() 3
    assert.equal(value, (3 + 4) + 2 + 6 + (7 + 5 + 3));
    assert.equal(live, 0);
  });

  it("rewrites a tuple literal naming a module function, like any value position", async () => {
    const { value } = await runProject(
      `import "aux";
       fn main() -> i32 {
         let pair = (aux.five, aux.six);
         pair.0() + pair.1()
       }`,
      {
        "aux.rho": `pub fn five() -> i32 { 5 }
pub fn six() -> i32 { 6 }`,
      },
    );
    assert.equal(value, 11);
  });
});

describe("multi-file: bare ctors — shadow, value, and nested-payload edges", () => {
  it("user variants named Ok and Some in TWO foreign units leave every root bare ctor by expected type", async () => {
    // The gate is `entries.some(e => variantVisibleInModule(e.def))` over
    // the ONE flat bare-name table: a foreign user enum's Ok/Some entries
    // sit in the index, but they are visible only in their OWN module. The
    // unpinned shape was the second foreign unit: with `Ok` shadowing in
    // a.rho and `Some` in b.rho, the root's four bare spellings must all
    // resolve through the builtins' expected-type path — and inside each
    // owning module the user variant keeps winning (the Answer test pinned
    // that face for one module; these are the Result-twin and the
    // two-at-once shape).
    const { value, live } = await runProject(
      `
      import "a";
      import "b";
      fn main() -> i32 {
        let r: Result[i32, string] = Ok(5);
        let o: Option[char] = Some('z');
        let x = match r { Ok(v) => v, Err(_) => -1 };
        let y = match o { Some(c) => c as i32, None => -1 };
        let q = match a.pick() { a.Verdict.Ok(n) => n, a.Verdict.Bad => 0 };
        let w = match b.maybe() { b.Cell.Some(c) => c as i32, b.Cell.None => 0 };
        x + y + q + w
      }
      `,
      {
        "a.rho": `
        pub enum Verdict { Ok(i32), Bad }
        pub fn pick() -> Verdict {
          // Bare inside the owning module: the user enum's Ok wins over the
          // built-in Result constructor by the module-scoped shadow law.
          Ok(7)
        }
        `,
        "b.rho": `
        pub enum Cell { Some(char), None }
        pub fn maybe() -> Cell {
          Some('q')
        }
        `,
      },
    );
    // 5 + 122 + 7 + 113.
    assert.equal(value, 247);
    assert.equal(live, 0);
  });

  it("`Some` as a pattern, as a call, and as a bare fn VALUE in one program", async () => {
    // A payload-carrying variant has no value spelling: the bare NAME in
    // value position is `undefined variable 'Some'`, while the CALL and the
    // PATTERN in the same program keep resolving by expected type. (Before
    // the ctor-resolution gate this tri failed at the call; the value face
    // was never pinned.)
    expectProjectError(
      `
      fn main() -> i32 {
        let o: Option[i32] = Some(3);
        let n = match o { Some(v) => v, None => 0 };
        let f = Some;
        f(1) + n
      }
      `,
      {},
      "undefined variable 'Some'",
    );
    // The same three positions minus the value: everything resolves.
    const { value, live } = await runProject(
      `
      fn main() -> i32 {
        let o: Option[i32] = Some(3);
        let n = match o { Some(v) => v, None => 0 };
        n * 10
      }
      `,
      {},
    );
    assert.equal(value, 30);
    assert.equal(live, 0);
  });

  it("a local fn named Some wins the calls; Option's patterns and qualified spelling keep working", async () => {
    // The shadow order's other corner, same file: `functions.has(name)`
    // short-circuits the builtin gate, so `Some(...)` CALLS go to the user
    // fn (even under an Option expectation — the honest escape is the
    // qualified `Option.Some`), while PATTERN matching never consults the
    // fn table and keeps binding Option's variant.
    const { value, live } = await runProject(
      `
      fn Some(x: i32) -> i32 { x * 2 }
      fn main() -> i32 {
        let a = Some(3);
        let mut m: Map[string, i32] = Map.new();
        m.set("k", 5);
        let b = match m.get("k") { Some(v) => v, None => 0 };
        let c: Option[i32] = Option.Some(4);
        a + b + c.unwrapOr(0)
      }
      `,
      {},
    );
    assert.equal(value, 15);
    assert.equal(live, 0);
    // The annotation form under the shadow: the fn wins the call, and the
    // refusal speaks in the caller's types (the qualified spelling above is
    // the escape hatch).
    expectProjectError(
      `
      fn Some(x: i32) -> i32 { x * 2 }
      fn main() -> i32 {
        let e: Option[i32] = Some(3);
        e.unwrapOr(0)
      }
      `,
      {},
      "expected 'Option[i32]', found 'i32'",
    );
  });

  it("bare ctors resolve across units under the root unit's expected payload", async () => {
    // Bare Some/None resolve by the caller's expected type across units, and
    // the foreign unit's Option[string] struct field sits in the shared
    // bare-name index the whole time — the root's own expected payloads must
    // still win. (The old array-literal row moved: inline enums refuse
    // collection slots — E0223 — so the composition rides locals and the
    // struct field instead.)
    const { value, live } = await runProject(
      `
      import "h";
      fn take(o: Option[i32]) -> i32 { return o.unwrapOr(0); }
      fn main() -> i32 {
        let mut acc = take(Some(1)) + take(None) + take(Some(3));
        let none: Option[i32] = None;
        acc += take(none) + take(Some(9));
        let s = h.Slot { tag: Some("hello") };
        acc + match s.tag { Some(t) => t.charsCount(), None => 0 }
      }
      `,
      {
        "h.rho": `
        pub struct Slot { tag: Option[string] }
        `,
      },
    );
    assert.equal(value, 18);
    assert.equal(live, 0);
  });

  it("Option inside Result inside Option: nested payloads resolve across units", async () => {
    // The mine the flat bare-name table sat on: every nested instantiation
    // here is created at fn-signature time (never in the index), the root
    // flattens Option[Result[i32, string]] with bare Some/Ok/Err/None at
    // every level, a foreign fn passes a Result[Option[i32], string] through,
    // and the root builds a foreign struct literal whose field payload is
    // the foreign unit's own Option[Point] instantiation.
    const { value, live } = await runProject(
      `
      import "h";
      fn flatten(r: Option[Result[i32, string]]) -> i32 {
        match r { Some(Ok(v)) => v, Some(Err(_)) => -1, None => -2 }
      }
      fn main() -> i32 {
        let s = h.Slot { tag: Some(h.Point { x: 4, y: 5 }) };
        let a = match s.tag { Some(p) => p.x + p.y, None => -1 };
        let b = flatten(Some(Ok(7)));
        let c = flatten(Some(Err("e")));
        let d = flatten(None);
        let deep = h.wrap(Ok(Some(3)));
        let e = match deep { Ok(Some(v)) => v, _ => -3 };
        a * 1000 + b * 100 + c + d + e * 10
      }
      `,
      {
        "h.rho": `
        pub struct Point { x: i32, y: i32 }
        pub struct Slot { tag: Option[Point] }
        pub fn wrap(r: Result[Option[i32], string]) -> Result[Option[i32], string] { r }
        `,
      },
    );
    // 9*1000 + 7*100 + (-1) + (-2) + 3*10.
    assert.equal(value, 9727);
    assert.equal(live, 0);
    // And not a single diagnostic: the old gate failed this family at
    // compile time, so the absence of errors is the pin.
    const checked = checkProject(
      `
      import "h";
      fn flatten(r: Option[Result[i32, string]]) -> i32 {
        match r { Some(Ok(v)) => v, Some(Err(_)) => -1, None => -2 }
      }
      fn main() -> i32 {
        let deep = h.wrap(Ok(Some(3)));
        match deep { Ok(Some(v)) => v, _ => -3 }
      }
      `,
      { resolve: files({
        "h.rho": `
        pub struct Point { x: i32, y: i32 }
        pub fn wrap(r: Result[Option[i32], string]) -> Result[Option[i32], string] { r }
        `,
      }) },
    );
    assert.deepEqual(checked.check.diagnostics, []);
  });
});

describe("multi-file: the fixed resolution order around module names", () => {
  const files = (m: Record<string, string>) => (candidate: string) => m[candidate] ?? null;

  it("warns when a binding shadows an imported module the file uses later, naming the alias fix", () => {
    const checked = checkProject(
      `
      import "lib";
      fn main() -> i32 {
        let lib = lib.make();
        let _ = lib.used();
        0
      }
      `,
      { resolve: files({
        "lib.rho": `
        pub struct Box { n: i32 }
        pub fn make() -> Box { Box { n: 7 } }
        pub fn used(self: Box) -> i32 { self.n }
        `,
      }) },
    );
    assert.equal(checked.check.ok, true, "the shadow is a warning, not a refusal");
    const lint = checked.check.diagnostics.find((d) => d.code === "W0009");
    assert.ok(lint !== undefined, JSON.stringify(checked.check.diagnostics));
    assert.equal(lint.severity, "warning");
    assert.match(lint.message, /'lib' shadows the imported module 'lib'/);
    assert.match(lint.message, /import "lib" as libMod/);
    // The initializer's own `lib.make` is not a shadowed use: the warning
    // counts the later use, not the initializer.
    assert.match(lint.message, /one later use/);
  });

  it("a name that is both a module and a type in one file is an error at the import", () => {
    const checked = checkProject(
      `
      import "json";
      struct json { x: i32 }
      fn main() -> i32 {
        let _ = json.go();
        0
      }
      `,
      { resolve: files({ "json.rho": "pub fn go() -> i32 { 5 }" }) },
    );
    assert.equal(checked.check.ok, false);
    const hit = checked.check.diagnostics.find((d) => d.message.includes("collides with a top-level type"));
    assert.ok(hit !== undefined, JSON.stringify(checked.check.diagnostics));
    assert.match(hit.message, /import "json" as jsonMod/);
  });

  it("a local binding wins the fixed order: the shadowed chain reads the binding's fields", () => {
    const checked = checkProject(
      `
      import "lib";
      fn main() -> i32 {
        let lib = lib.make();
        let _ = lib.used();
        0
      }
      `,
      { resolve: files({
        "lib.rho": `
        pub struct Box { n: i32 }
        pub fn make() -> Box { Box { n: 7 } }
        pub fn used(self: Box) -> i32 { self.n }
        `,
      }) },
    );
    // The later `lib.used()` resolved as the METHOD on the binding (the
    // first answer of the fixed order), not as a module item — the program
    // compiles clean apart from the shadow warning.
    const errors = checked.check.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors, []);
  });

  it("module items ride dot chains in every position: calls, types, patterns", () => {
    const checked = checkProject(
      `
      import "vec";
      fn main() -> i32 {
        let v = vec.make(1, 2);
        let p: vec.Point = v;
        let area = match p.kind { vec.Kind.Square => 1, vec.Kind.Circle => 2 };
        print(vec.label(area));
        0
      }
      `,
      { resolve: files({
        "vec.rho": `
        pub enum Kind { Square, Circle }
        pub struct Point { kind: Kind }
        pub fn make(_x: i32, _y: i32) -> Point { Point { kind: Kind.Square } }
        pub fn label(n: i32) -> string { "area" }
        `,
      }) },
    );
    assert.deepEqual(
      checked.check.diagnostics.filter((d) => d.severity === "error"),
      [],
      JSON.stringify(checked.check.diagnostics),
    );
  });
});

// The module law: a module is a file `x.rho` or a
// directory `x/` holding the entry `mod.rho` beside its sibling units; the
// files of a directory module share ONE namespace — a split is cut and
// paste, no import edits, call sites unchanged — and the refusals pin the
// boundary: the file spelling in an import, a path that names a file inside
// a module, and the ambiguity of both module shapes answering.
describe("multi-file: directory modules", () => {
  const geo = {
    "geo/mod.rho": `
    /// The geo module: the entry file holds code like any unit.
    pub const GRID: i32 = 10;
    pub fn origin() -> Point { return Point { x: 0, y: 0 }; }
    `,
    "geo/point.rho": `
    pub struct Point { x: i32, y: i32 }
    pub fn sum(p: Point) -> i32 { return p.x + p.y; }
    `,
    "geo/shape.rho": `
    pub enum Shape { Circle(i32), Square(i32) }
    pub fn area(s: Shape) -> i32 {
      return match s {
        Shape.Circle(r) => 3 * r * r,
        Shape.Square(side) => side * side,
      };
    }
    `,
  };

  it("compiles a split-over-three-files module, runs it and leaks nothing", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let p = geo.origin();
        let s = geo.Shape.Square(4);
        return geo.sum(p) + geo.area(s) + geo.GRID;
      }
      `,
      geo,
    );
    assert.equal(value, 26);
    assert.equal(live, 0);
  });

  it("shares one namespace: a sibling file's items are bare inside the module", async () => {
    // The entry calls Point and sum WITHOUT an import: the files of a
    // directory module are one namespace, so the split below is cut and
    // paste with no import edits.
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let p = geo.Point { x: 2, y: 3 };
        return geo.sum(p) + geo.distance(p);
      }
      `,
      {
        ...geo,
        "geo/dist.rho": `
        pub fn distance(p: Point) -> i32 { return sum(p) * 10; }
        `,
      },
    );
    assert.equal(value, 55);
    assert.equal(live, 0);
  });

  it("nests a plain folder of file modules under a module directory", async () => {
    // geo/ is a module (it holds mod.rho); geo/deep/ has none, so deep/util
    // stays an importable file module and util.rho is not geo's sibling.
    const { value } = await runProject(
      `
      import "geo";
      import "geo/deep/util";
      fn main() -> i32 { return geo.GRID + util.depth(); }
      `,
      {
        "geo/mod.rho": "pub const GRID: i32 = 10;\n",
        "geo/deep/util.rho": "pub fn depth() -> i32 { return 7; }\n",
      },
    );
    assert.equal(value, 17);
  });

  it("a directory without mod.rho stays a folder of file modules", async () => {
    const { value, live } = await runProject(
      `
      import "geom/vec";
      fn main() -> i32 {
        let v = vec.Vec3 { x: 1, y: 2, z: 3 };
        return vec.dot(v, v);
      }
      `,
      {
        "geom/vec.rho": `
        pub struct Vec3 { x: i32, y: i32, z: i32 }
        pub fn dot(a: Vec3, b: Vec3) -> i32 { return a.x * b.x + a.y * b.y + a.z * b.z; }
        `,
      },
    );
    assert.equal(value, 14);
    assert.equal(live, 0);
  });

  it("refuses a duplicate name across two files of one module, naming both files", () => {
    const project = checkProject('import "geo";\nfn main() -> i32 { 0 }', {
      resolve: files({
        "geo/mod.rho": "pub fn helper() -> i32 { return 1; }\n",
        "geo/other.rho": "pub fn helper() -> i32 { return 2; }\n",
      }),
    });
    assert.equal(project.ok, false);
    const dup = project.diagnostics.find((d) => d.code === "E0208");
    assert.ok(dup, `expected the E0208 duplicate: ${JSON.stringify(project.diagnostics.map((d) => d.message))}`);
    assert.ok(dup.message.includes("duplicate name 'helper' in module 'geo'"), dup.message);
    assert.ok(dup.message.includes("geo/other.rho:1:8"), dup.message);
    assert.ok(dup.message.includes("geo/mod.rho:1:8"), dup.message);
    assert.ok(dup.message.includes("share one namespace"), dup.message);
    // Exactly one error: the later declaration dropped, so no checker-level
    // duplicate-definition error cascades.
    assert.equal(
      project.diagnostics.filter((d) => d.severity === "error").length,
      1,
      JSON.stringify(project.diagnostics.map((d) => d.message)),
    );
  });

  it("per-file positions survive the merge: a sibling's error names its file and line", () => {
    const project = checkProject('import "geo";\nfn main() -> i32 { 0 }', {
      resolve: files({
        "geo/mod.rho": "pub const OK: i32 = 1;\n",
        "geo/broken.rho": "pub const BAD: i32 = \"no\";\n",
      }),
    });
    assert.equal(project.ok, false);
    const bad = project.diagnostics.find((d) => d.severity === "error");
    assert.ok(bad !== undefined);
    assert.equal(bad.file, "geo/broken.rho");
  });
});

// The merge's pattern-head rewrite must reach a qualified enum head at ANY
// depth: the walk used to descend into variant payloads only, so a sibling
// unit's `(Json.Null, Json.Null)` tuple pattern (or an or-alternative, an
// at-binding's sub-pattern, a slice element) left its heads unrewritten and
// the merged checker reported "unknown enum 'Json'". The rewrite law is
// unchanged (own-module heads gain the module prefix, qualified ones resolve
// through the import map); these pins hold the walk to every composite shape
// the parser produces — tuple elements, or-alternatives, at-binding
// sub-patterns, slice elements, variant payloads, struct fields, and the
// `if let`/`while let` headers.
describe("multi-file: directory modules' composite pattern heads", () => {
  const geo = {
    "geo/mod.rho": `pub fn entry() -> i32 { return 0; }\n`,
    "geo/json.rho": `
    pub enum Json { Null, Bool(bool), Int(i32), Cell(Json) }
    pub struct Slot { inner: Json }
    pub fn isNull(v: Json) -> i32 {
      return match v {
        Json.Null => 1,
        _ => 0,
      };
    }
    `,
    // The probe unit: a sibling whose patterns carry qualified heads inside
    // each composite shape.
    "geo/pats.rho": `
    pub fn tuplePat(v: (Json, Json)) -> i32 {
      return match v {
        (Json.Null, Json.Null) => 1,
        (Json.Int(a), _) => a,
        _ => 0,
      };
    }
    pub fn orPat(v: Json) -> i32 {
      return match v {
        Json.Null | Json.Bool(_) => 1,
        Json.Int(n) => n,
        Json.Cell(_) => 0,
      };
    }
    pub fn atPat(v: Json) -> i32 {
      return match v {
        n @ Json.Null => isNull(n),
        Json.Int(_) => 2,
        _ => 0,
      };
    }
    pub fn slicePat(vs: Array[Json]) -> i32 {
      return match vs {
        [Json.Null, ..rest] => rest.len(),
        [Json.Int(_), ..] => 10,
        [Json.Bool(_), ..] => 100,
        _ => 1000,
      };
    }
    pub fn payloadPat(v: Json) -> i32 {
      return match v {
        Json.Cell(Json.Null) => 1,
        Json.Cell(Json.Cell(Json.Int(n))) => n,
        Json.Cell(_) => 0,
        _ => 100,
      };
    }
    pub fn structPat(s: Slot) -> i32 {
      return match s {
        Slot { inner: Json.Null } => 1,
        Slot { inner: Json.Int(n) } => n,
        Slot { .. } => 0,
      };
    }
    pub fn ifLetPat(pair: (Json, Json)) -> i32 {
      if let (Json.Null, Json.Int(n)) = pair {
        return n;
      }
      return 0;
    }
    pub fn whileLetPat(vs: Array[Json]) -> i32 {
      let mut total = 0;
      let mut cur = vs;
      while let Json.Int(n) = cur.pop() {
        total += n;
      }
      return total;
    }
    `,
  };

  it("a tuple pattern's qualified enum heads rewrite and bind per element", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.tuplePat((geo.Json.Null, geo.Json.Null));
        let b = geo.tuplePat((geo.Json.Int(4), geo.Json.Null));
        return a * 10 + b;
      }
      `,
      geo,
    );
    // (Null, Null) takes the all-Null arm (1); (Int(4), _) takes the second
    // arm, whose qualified element head rewrote and whose element binding
    // carried the payload out (4).
    assert.equal(value, 14);
    assert.equal(live, 0);
  });

  it("an or-alternative's qualified enum heads rewrite on each side", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.orPat(geo.Json.Bool(true));
        let b = geo.orPat(geo.Json.Int(5));
        let c = geo.orPat(geo.Json.Null);
        return a * 100 + b * 10 + c;
      }
      `,
      geo,
    );
    // Bool(true) matches the second alternative (1), Int(5) matches its own
    // arm and binds (5), Null matches the first (1).
    assert.equal(value, 151);
    assert.equal(live, 0);
  });

  it("an at-binding's qualified sub-pattern rewrites and binds the whole value", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.atPat(geo.Json.Null);
        let b = geo.atPat(geo.Json.Int(7));
        return a * 10 + b;
      }
      `,
      geo,
    );
    // Null matches the at-binding, so the qualified head inside the `@`
    // rewrote AND the bound whole value flowed to the sibling's isNull (1);
    // Int(7) falls through to the Int arm (2).
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("a slice pattern's qualified element heads rewrite in the prefix", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let mut xs: Array[geo.Json] = Array.new();
        xs.push(geo.Json.Null);
        xs.push(geo.Json.Int(3));
        let mut ys: Array[geo.Json] = Array.new();
        ys.push(geo.Json.Int(9));
        let mut zs: Array[geo.Json] = Array.new();
        zs.push(geo.Json.Bool(true));
        let a = geo.slicePat(xs);
        let b = geo.slicePat(ys);
        let c = geo.slicePat(zs);
        let d = geo.slicePat(Array.new());
        return a + b + c + d;
      }
      `,
      geo,
    );
    // [Null, Int(3)] matches the first arm on its rewritten head with the
    // tail bound (rest.len() = 1); [Int(9)] takes the Int arm (10);
    // [Bool(true)] the Bool arm (100); the empty array the catch-all (1000).
    assert.equal(value, 1111);
    assert.equal(live, 0);
  });

  it("a variant payload's nested qualified heads rewrite at any depth", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.payloadPat(geo.Json.Cell(geo.Json.Null));
        let b = geo.payloadPat(geo.Json.Cell(geo.Json.Cell(geo.Json.Int(8))));
        let c = geo.payloadPat(geo.Json.Cell(geo.Json.Bool(true)));
        let d = geo.payloadPat(geo.Json.Null);
        return a + b + c + d;
      }
      `,
      geo,
    );
    // Cell(Null) takes the payload arm (1); Cell(Cell(Int(8))) reaches the
    // Int head two payloads deep and binds (8); Cell(Bool) the wildcard
    // payload arm (0); bare Null the catch-all (100).
    assert.equal(value, 109);
    assert.equal(live, 0);
  });

  it("a struct pattern's head and field sub-patterns rewrite", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.structPat(geo.Slot { inner: geo.Json.Null });
        let b = geo.structPat(geo.Slot { inner: geo.Json.Int(9) });
        let c = geo.structPat(geo.Slot { inner: geo.Json.Bool(true) });
        return a * 100 + b * 10 + c;
      }
      `,
      geo,
    );
    // The sibling-written `Slot` head resolves through the merge (it gains
    // the module prefix like a struct literal's head) and the field
    // sub-patterns are the rewrite targets: Null takes the first arm (1),
    // Int(9) binds through its rewritten head (9), Bool the rest arm (0).
    assert.equal(value, 190);
    assert.equal(live, 0);
  });

  it("an 'if let' header's qualified composite pattern rewrites", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let a = geo.ifLetPat((geo.Json.Null, geo.Json.Int(6)));
        let b = geo.ifLetPat((geo.Json.Bool(true), geo.Json.Int(6)));
        return a * 10 + b;
      }
      `,
      geo,
    );
    // The matching pair's heads rewrote and the element bound (6); a first
    // element that is not Null falls out of the if let (0).
    assert.equal(value, 60);
    assert.equal(live, 0);
  });

  it("a 'while let' header's qualified head rewrites and the drain ends itself", async () => {
    const { value, live } = await runProject(
      `
      import "geo";
      fn main() -> i32 {
        let mut xs: Array[geo.Json] = Array.new();
        xs.push(geo.Json.Bool(true));
        xs.push(geo.Json.Int(2));
        xs.push(geo.Json.Int(3));
        let mut ys: Array[geo.Json] = Array.new();
        ys.push(geo.Json.Null);
        ys.push(geo.Json.Int(7));
        let a = geo.whileLetPat(xs);
        let b = geo.whileLetPat(ys);
        return a * 10 + b;
      }
      `,
      geo,
    );
    // The header's `Json.Int(n)` head rewrote: the loop drains the Ints off
    // the top (2+3 = 5) and the Bool bottom ends it; the second drain
    // answers 7 and its Null bottom ends it. The non-matching bottoms keep
    // `pop` off the empty array.
    assert.equal(value, 57);
    assert.equal(live, 0);
  });

  it("the whole composite program checks with not a single diagnostic", () => {
    const main = `
      import "geo";
      fn main() -> i32 {
        let a = geo.tuplePat((geo.Json.Null, geo.Json.Null));
        let b = geo.orPat(geo.Json.Bool(true));
        let c = geo.atPat(geo.Json.Null);
        let mut xs: Array[geo.Json] = Array.new();
        xs.push(geo.Json.Null);
        let d = geo.slicePat(xs);
        let e = geo.payloadPat(geo.Json.Cell(geo.Json.Cell(geo.Json.Int(8))));
        let f = geo.structPat(geo.Slot { inner: geo.Json.Int(9) });
        let g = geo.ifLetPat((geo.Json.Null, geo.Json.Int(6)));
        let h = geo.whileLetPat(xs);
        return a + b + c + d + e + f + g + h;
      }
    `;
    const checked = checkProject(main, { resolve: files(geo) });
    assert.deepEqual(
      checked.check.diagnostics,
      [],
      JSON.stringify(checked.check.diagnostics, null, 2),
    );
  });
});

// The refusal trio of the module law, each with its pointed fix.
describe("multi-file: sub-modules", () => {
  // A directory module whose sibling units include sub-module directories:
  // geo/mod.rho (the entry, its own item), geo/vec/ (a sub-module whose files
  // name mat's items unqualified — the cut-and-paste namespace), geo/mat/,
  // and geo/extra.rho (a plain sibling file beside the entry).
  const geo = {
    "geo/mod.rho": "pub fn origin() -> i32 { return 1; }\n",
    "geo/vec/mod.rho": "pub fn zero() -> i32 { return matSide() + 1; }\n",
    "geo/mat/mod.rho": "pub fn matSide() -> i32 { return 4; }\n",
    "geo/extra.rho": "pub fn spare() -> i32 { return 9; }\n",
  };

  it("a sub-module imports as its own module and runs", async () => {
    const { value, live } = await runProject(
      `import "geo/vec" as vec;
      fn main() -> i32 { return vec.zero(); }
      `,
      geo,
    );
    // zero() answers mat's item plus one: the sub-module's namespace is the
    // enclosing module's minus the enclosing entries, so its cut-and-paste
    // names resolve.
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("the parent still merges every sub-module: the entry names their items bare", async () => {
    const { value } = await runProject(
      `import "geo";
      fn main() -> i32 { return geo.origin() + geo.zero() + geo.matSide() + geo.spare(); }
      `,
      geo,
    );
    assert.equal(value, 1 + 5 + 4 + 9);
  });

  it("both spellings in one program compile and run", async () => {
    const { value } = await runProject(
      `import "geo";
      import "geo/vec" as vec;
      fn main() -> i32 { return geo.zero() * 10 + vec.zero(); }
      `,
      geo,
    );
    assert.equal(5 * 10 + 5, value);
  });

  it("a standalone sub-module does not carry the enclosing entry's own items", () => {
    const project = checkProject(
      `import "geo/vec" as vec;
      fn main() -> i32 { return vec.origin(); }
      `,
      { resolve: files(geo) },
    );
    assert.equal(project.ok, false);
    const miss = project.diagnostics.find((d) => d.severity === "error");
    assert.ok(miss !== undefined);
    assert.ok(
      miss.message.includes("origin"),
      `expected the unknown-name diagnostic: ${miss.message}`,
    );
  });

  it("the files-inside-module refusal keeps firing for a sibling file", () => {
    const project = checkProject(`import "geo/extra";\nfn main() -> i32 { 0 }`, {
      resolve: files(geo),
    });
    assert.equal(project.ok, false);
    const refusal = project.diagnostics.find((d) => d.code === "E0201");
    assert.ok(refusal, `expected E0201: ${JSON.stringify(project.diagnostics.map((d) => `${d.code}: ${d.message}`))}`);
    assert.equal(refusal.message, "the files of 'geo' are not modules; import 'geo'", refusal.message);
  });

  it("a nested file reaches its package root's siblings by bare name", () => {
    // The candidate law: the package the importing file itself lives in (the
    // dependency root that prefixes its path) is a candidate location, so
    // `import "color";` from inside graphics/linalg/vec/ resolves at the
    // graphics root.
    const map = {
      "/p/main.rho": `import "graphics/linalg/vec" as vec;
      pub fn main() -> i32 { return vec.tinted(); }`,
      "/g/linalg/vec/mod.rho": `import "color";
      pub fn tinted() -> i32 { return color.tint(); }`,
      "/g/color.rho": "pub fn tint() -> i32 { return 7; }",
    };
    const scopes: ProjectScope[] = [
      { dir: "/p", dependencies: [{ name: "graphics", root: "/g" }] },
    ];
    const project = checkProject(map["/p/main.rho"]!, {
      path: "/p/main.rho",
      resolve: files(map),
      scopes,
    });
    assert.equal(
      project.ok,
      true,
      `compile failed: ${JSON.stringify(project.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
  });
});

describe("multi-file: the module refusals", () => {
  it("refuses the .rho spelling outright with the module spelling as the fix", () => {
    const project = checkProject('import "json.rho";\nfn main() -> i32 { 0 }', {
      resolve: files({ "json.rho": "pub fn parse() -> i32 { return 0; }\n" }),
    });
    assert.equal(project.ok, false);
    const refusal = project.diagnostics.find((d) => d.code === "E0203");
    assert.ok(refusal, `expected E0203: ${JSON.stringify(project.diagnostics.map((d) => `${d.code}: ${d.message}`))}`);
    assert.equal(
      refusal.message,
      "an import names a module, not a file: write 'json'",
      refusal.message,
    );
  });

  it("refuses a file inside a module with the module import as the fix", () => {
    const project = checkProject('import "json/parser";\nfn main() -> i32 { 0 }', {
      resolve: files({
        "json/mod.rho": "pub fn parse() -> i32 { return 0; }\n",
        "json/parser.rho": "pub fn tokens() -> i32 { return 0; }\n",
      }),
    });
    assert.equal(project.ok, false);
    const refusal = project.diagnostics.find((d) => d.code === "E0201");
    assert.ok(refusal, `expected E0201: ${JSON.stringify(project.diagnostics.map((d) => `${d.code}: ${d.message}`))}`);
    assert.equal(
      refusal.message,
      "the files of 'json' are not modules; import 'json'",
      refusal.message,
    );
  });

  it("a files-inside-module path under a plain folder still resolves", async () => {
    // json/ has no mod.rho: json/parser is the ordinary file-module shape.
    const { value, live } = await runProject(
      'import "json/parser";\nfn main() -> i32 { return parser.tokens(); }',
      {
        "json/parser.rho": "pub fn tokens() -> i32 { return 5; }\n",
      },
    );
    assert.equal(value, 5);
    assert.equal(live, 0);
  });
});

describe("multi-file: pub is the import gate", () => {
  // `pub` is the module's import surface: the module's own files read every
  // name bare, and another file reaches the module only through an import,
  // so a qualified head answers the module's `pub` declarations alone (the
  // refusal is E0205, the fix the `pub` mark; an extern declaration rides
  // the surface beside the pub rows — the import table keys it qualified).
  it("a qualified call to a pub module fn crosses; a non-pub one refuses with the mark for the fix", async () => {
    const { value, live } = await runProject(
      `
      import "lib";
      pub fn go(n: i32) -> i32 {
        return lib.hidden(n) + 1;
      }
      fn main() -> i32 {
        return go(20);
      }
      `,
      {
        "lib.rho": `
        pub fn hidden(x: i32) -> i32 { return x * 2; }
        pub fn exposed(x: i32) -> i32 { return hidden(x); }
        `,
      },
    );
    assert.equal(value, 41);
    assert.equal(live, 0);

    // The gate: the same call against a module fn without the mark refuses
    // at the use site, naming the declaring module and the two ways out.
    const refused = checkProject(
      `
      import "lib";
      pub fn go(n: i32) -> i32 {
        return lib.secret(n) + 1;
      }
      fn main() -> i32 {
        return go(20);
      }
      `,
      {
        resolve: files({
          "lib.rho": `
          pub fn hidden(x: i32) -> i32 { return x * 2; }
          fn secret(x: i32) -> i32 { return x * 3; }
          pub fn exposed(x: i32) -> i32 { return secret(x); }
          `,
        }),
      },
    );
    assert.equal(refused.ok, false);
    const hit = refused.diagnostics.find((d) => d.code === "E0205");
    assert.ok(hit !== undefined, JSON.stringify(refused.diagnostics));
    assert.match(hit.message, /'lib\.secret' is not pub/);
    assert.match(hit.message, /import surface is its 'pub' declarations/);
    // The module's own code keeps reading the name bare: `exposed` calls
    // `secret` without an import and compiles.
    const inside = checkProject(
      'import "lib";\nfn main() -> i32 { return lib.exposed(2); }',
      {
        resolve: files({
          "lib.rho": `
          fn secret(x: i32) -> i32 { return x * 3; }
          pub fn exposed(x: i32) -> i32 { return secret(x); }
          `,
        }),
      },
    );
    assert.equal(inside.ok, true, JSON.stringify(inside.diagnostics));
  });

  it("a module's type and const cross only pub: the literal and the read refuse without the mark", () => {
    const refused = checkProject(
      'import "pair";\nfn main() -> i32 {\n  let p = pair.Pair { a: 1, b: 2 };\n  return p.a + pair.LIMIT;\n}',
      {
        resolve: files({
          "pair.rho": `
          struct Pair { a: i32, b: i32 }
          const LIMIT: i32 = 9;
          `,
        }),
      },
    );
    assert.equal(refused.ok, false);
    const hits = refused.diagnostics.filter((d) => d.code === "E0205");
    assert.deepEqual(
      hits.map((d) => d.data?.name).sort(),
      ["LIMIT", "Pair"],
      JSON.stringify(refused.diagnostics),
    );
    // The pub spelling compiles end to end.
    const ok = compileProject(
      'import "pair";\nfn main() -> i32 {\n  let p = pair.Pair { a: 1, b: 2 };\n  return p.a + pair.LIMIT;\n}',
      {
        resolve: files({
          "pair.rho": `
          pub struct Pair { a: i32, b: i32 }
          pub const LIMIT: i32 = 9;
          `,
        }),
      },
    );
    assert.equal(ok.result.ok, true, JSON.stringify(ok.result.diagnostics));
  });

  it("a name the module declares nowhere keeps its own diagnostic: the boundary speaks only about declared names", () => {
    // `pair.addI8` names no declaration of the module — the refusal is the
    // checker's unknown-member voice (E0225), never the visibility gate's
    // E0205, which would invent a declaration that does not exist.
    const refused = checkProject(
      'import "pair";\nfn main() -> i32 {\n  return pair.addI8(0, 1);\n}',
      {
        resolve: files({
          "pair.rho": `
          pub fn add(a: i32, b: i32) -> i32 { return a + b; }
          `,
        }),
      },
    );
    assert.equal(refused.ok, false);
    assert.equal(
      refused.diagnostics.filter((d) => d.code === "E0205").length,
      0,
      JSON.stringify(refused.diagnostics),
    );
    const hit = refused.diagnostics.find((d) => d.code === "E0225");
    assert.ok(hit !== undefined, JSON.stringify(refused.diagnostics));
    assert.match(hit.message, /addI8/);
  });

  it("the module's own method-call sugar reads its non-pub helpers inside the consumer compile", async () => {
    // The shape every library lives: a pub method's body calls the module's
    // non-pub free fn through the sugar. The consumer compile re-checks the
    // library's bodies in its own scope — the declaring module's own code
    // reads every name it declares there too, or no library with an
    // internal helper could compile for any importer.
    const { value, live } = await runProject(
      `
      import "lib";
      fn main() -> i32 {
        return lib.Meter { v: 6 }.scaled();
      }
      `,
      {
        "lib.rho": `
        pub struct Meter { v: i32 }
        fn scaleImpl(n: i32) -> i32 { return n * 3; }
        impl Meter {
          pub fn scaled(self) -> i32 {
            return self.v.scaleImpl();
          }
        }
        `,
      },
    );
    assert.equal(value, 18);
    assert.equal(live, 0);
  });
});

describe("the mapped diagnostic carries its mechanical fix in the module's own coordinates", () => {
  it("a lint aimed at an imported module maps its fix edits to the file's own offsets", () => {
    // The lint voice computes its mechanical edits over the composite
    // (module-base-offset) spans; `locateDiagnostic`'s answer is the
    // diagnostic in the file's own coordinates, so the fix must ride the
    // same mapping — the exact bytes `rho lint --fix` applies to the file
    // and the quick-fix layer offers, wherever the mapped diagnostic lands.
    const libSource = "pub fn f() -> i32 {\n  return 1;\n}\n";
    const project = compileProject('import "lib";\nfn main() -> i32 {\n  return lib.f();\n}\n', {
      resolve: files({ "lib.rho": libSource }),
      lints: { targets: ["lib.rho"] },
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const raw = project.result.diagnostics.find((d) => d.code === MISSING_DOC_LINT_CODE);
    assert.ok(raw !== undefined, JSON.stringify(project.result.diagnostics));
    const { module, local } = locateDiagnostic(raw, project.modules);
    assert.equal(module.path, "lib.rho");
    assert.ok(local.fix !== undefined, "the mapped diagnostic carries the fix");
    const edit = local.fix!.edits[0]!;
    // The offsets are the FILE's own: every edit lands inside the module's
    // source, and applying it there inserts the skeleton at the fn's line.
    assert.ok(edit.start < libSource.length, `${edit.start} must be file-local`);
    const fixed = libSource.slice(0, edit.start) + edit.text + libSource.slice(edit.end);
    assert.match(fixed, /\/\/\/ Describe fn `f`\.\npub fn f\(\)/);
    // And the mapped offsets are the composite's minus the module's base —
    // the arithmetic every consumer of the mapped shape reads.
    const rawEdit = raw.fix!.edits[0]!;
    assert.equal(edit.start, rawEdit.start - module.base);
    assert.equal(edit.end, rawEdit.end - module.base);
    assert.equal(edit.text, rawEdit.text);
  });
});
