/**
 * Path dependencies through the project driver: a rho.toml `[dependencies]`
 * table, resolved by the host into `scopes`, routes `name/…` imports under
 * the named dependency's root. Pure and browser-compatible: an in-memory
 * resolver plays the disk, no Node API anywhere.
 *
 * The law under test:
 * - an import whose first path segment names a dependency resolves the rest
 *   of the path under that dependency's root; the importing file's directory
 *   answers first, and an import BOTH could answer is an ambiguity error
 *   naming both candidates;
 * - a bare `import "vec";` never reaches into a dependency;
 * - a dependency's own files route imports against THAT dependency's own
 *   table (transitive path dependencies), never the root's;
 * - module names are per file: two dependencies can ship the same stem
 *   (imported under two aliases), while one file binding the same name to
 *   two different modules is the collision error;
 * - containment (every dependency root sits strictly inside its declaring
 *   project) keeps the graph acyclic; an import cycle across projects is
 *   still the circular-import error;
 * - only the root file owns `main`, and a dependency's unreachable code
 *   contributes nothing to the module.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compileProject,
  instantiateRho,
  locateDiagnostic,
  type ProjectOptions,
  type ProjectScope,
} from "../src/index.js";

/** Lexical join of an importing file's directory and an import path — the disk law. */
function joinDisplay(dir: string, path: string): string {
  const raw = `${dir.length > 0 ? `${dir}/` : ""}${path}`;
  const absolute = raw.startsWith("/");
  const out: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/");
}

function dirOf(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut === -1 ? "" : path.slice(0, cut);
}

/**
 * An in-memory disk over display paths, resolving like the CLI's: the import
 * as written against the importing file's directory, or the rooted dependency
 * candidate path the driver hands over when a route answers.
 */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path, importingFile) => {
    const joined = path.startsWith("/") ? path : joinDisplay(dirOf(importingFile), path);
    return map[joined] ?? null;
  };
}

const MAIN_GEOM = [
  'import "geom/vec";',
  "fn main() -> i32 {",
  "  let p = vec.Point { x: 20, y: 22 };",
  "  return vec.sum(p);",
  "}",
].join("\n");

const VEC_SOURCE = [
  "pub struct Point { x: i32, y: i32 }",
  "pub fn sum(p: Point) -> i32 {",
  "  return p.x + p.y;",
  "}",
].join("\n");

/** The two-scope project: root + an un-manifested dependency at vendor/geom. */
const GEOM_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] },
  { dir: "/proj/vendor/geom", dependencies: [] },
];

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
async function runProject(
  main: string,
  map: Record<string, string>,
  scopes: ProjectScope[],
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { resolve: files(map), scopes });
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

/** Assert a project fails to compile with an error containing `needle`. */
function expectProjectError(
  main: string,
  map: Record<string, string>,
  scopes: ProjectScope[],
  needle: string,
  rootPath = "/proj/src/main.rho",
  code?: string,
): void {
  const project = compileProject(main, { path: rootPath, resolve: files(map), scopes });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const hit = project.result.diagnostics.find(
    (d) => d.severity === "error" && d.message.includes(needle),
  );
  assert.ok(
    hit !== undefined,
    `expected an error containing '${needle}', got: ${JSON.stringify(
      project.result.diagnostics.map((d) => `${d.file}: ${d.message}`),
    )}`,
  );
  if (code !== undefined) {
    assert.equal(hit.code, code, `the refusal carries its diagnostic code: ${JSON.stringify(hit)}`);
  }
}

describe("project dependencies: the forgotten-import hint", () => {
  it("a qualified reference into an unimported dependency unit names the unit import", () => {
    // The host's unit enumeration rides beside the scopes: the compiler's
    // unknown-qualifier diagnostic becomes the import spelling itself.
    const project = compileProject(
      "fn main() -> i32 { let l = vec.length(3, 4); l }",
      {
        resolve: files({
          "/proj/vendor/geom/vec.rho": "pub fn length(x: i32, y: i32) -> i32 { x * x + y * y }",
        }),
        scopes: GEOM_SCOPES,
        dependencyUnits: new Map([["geom", ["vec"]]]),
      },
    );
    assert.equal(project.result.ok, false);
    const hit = project.result.diagnostics.find((d) => d.message.includes("unknown name 'vec'"));
    assert.ok(hit !== undefined, JSON.stringify(project.result.diagnostics.map((d) => d.message)));
    assert.equal(
      hit.message,
      "unknown name 'vec' — geom/vec exists but is not imported; add 'import \"geom/vec\";'",
    );
    assert.equal(hit.code, "E0208");
  });

  it("without the unit table the same reference keeps the plain unknown wording", () => {
    const project = compileProject(
      "fn main() -> i32 { let l = vec.length(3, 4); l }",
      {
        resolve: files({
          "/proj/vendor/geom/vec.rho": "pub fn length(x: i32, y: i32) -> i32 { x * x + y * y }",
        }),
        scopes: GEOM_SCOPES,
      },
    );
    assert.equal(project.result.ok, false);
    assert.ok(
      project.result.diagnostics.some((d) => d.message.includes("unknown enum 'vec'")),
      JSON.stringify(project.result.diagnostics.map((d) => d.message)),
    );
  });
});

describe("project dependencies: resolution", () => {
  it("routes a first-segment import under the dependency's root and runs qualified", async () => {
    const { value, live } = await runProject(
      MAIN_GEOM,
      { "/proj/src/main.rho": MAIN_GEOM, "/proj/vendor/geom/vec.rho": VEC_SOURCE },
      GEOM_SCOPES,
    );
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("keeps the importing file's directory first when only it answers", () => {
    const main = `import "geom/util";\nfn main() -> i32 { return util.pick(); }`;
    const map = {
      "/proj/src/main.rho": main,
      // Only the local candidate exists: the dependency has no util.rho.
      "/proj/src/geom/util.rho": "pub fn pick() -> i32 { return 7; }",
      "/proj/vendor/geom/vec.rho": VEC_SOURCE,
    };
    const project = compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: files(map),
      scopes: GEOM_SCOPES,
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.equal(project.modules[1]!.path, "/proj/src/geom/util.rho");
  });

  it("never routes a bare name into a dependency", () => {
    const main = `import "vec";\nfn main() -> i32 { return vec.sum(1); }`;
    expectProjectError(
      main,
      { "/proj/src/main.rho": main, "/proj/vendor/geom/vec.rho": VEC_SOURCE },
      GEOM_SCOPES,
      "cannot resolve import 'vec'; tried 'vec.rho', 'vec/mod.rho'",
    );
  });

  it("reports an import two candidates could answer as ambiguous, naming both", () => {
    const main = `import "geom/vec";\nfn main() -> i32 { return vec.sum(1); }`;
    expectProjectError(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/src/geom/vec.rho": VEC_SOURCE,
        "/proj/vendor/geom/vec.rho": VEC_SOURCE,
      },
      GEOM_SCOPES,
      "import 'geom/vec' is ambiguous: it resolves to both '/proj/src/geom/vec.rho' and '/proj/vendor/geom/vec.rho'; a module binding must resolve to exactly one module",
    );
  });

  it("routes a dependency's own imports against the dependency's own table", async () => {
    const xSource = 'import "b/util";\npub fn pick() -> i32 { return util.answer(); }';
    const main = 'import "a/x";\nfn main() -> i32 { return x.pick(); }';
    const scopes: ProjectScope[] = [
      { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
      { dir: "/proj/vendor/a", dependencies: [{ name: "b", root: "/proj/vendor/a/vendor/b" }] },
      { dir: "/proj/vendor/a/vendor/b", dependencies: [] },
    ];
    const { value, live } = await runProject(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/a/x.rho": xSource,
        "/proj/vendor/a/vendor/b/util.rho": "pub fn answer() -> i32 { return 99; }",
      },
      scopes,
    );
    assert.equal(value, 99);
    assert.equal(live, 0);
  });

  it("does not route the root's imports through a dependency of a dependency", () => {
    const main = 'import "b/util";\nfn main() -> i32 { return util.answer(); }';
    const scopes: ProjectScope[] = [
      { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
      { dir: "/proj/vendor/a", dependencies: [{ name: "b", root: "/proj/vendor/a/vendor/b" }] },
      { dir: "/proj/vendor/a/vendor/b", dependencies: [] },
    ];
    expectProjectError(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/a/x.rho": 'import "b/util";\npub fn pick() -> i32 { return 1; }',
        "/proj/vendor/a/vendor/b/util.rho": "pub fn answer() -> i32 { return 99; }",
      },
      scopes,
      "cannot resolve import 'b/util';",
    );
  });

  it("diagnoses an import cycle that crosses into dependencies, without looping", () => {
    // The cycle: main -> a/x -> a's dependency b -> y, and y imports itself
    // — the chain the loader's stack already names, across project bounds.
    const main = 'import "a/x";\nfn main() -> i32 { return x.pick(); }';
    const scopes: ProjectScope[] = [
      { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
      { dir: "/proj/vendor/a", dependencies: [{ name: "b", root: "/proj/vendor/a/vendor/b" }] },
      { dir: "/proj/vendor/a/vendor/b", dependencies: [] },
    ];
    expectProjectError(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/a/x.rho": 'import "b/y";\npub fn pick() -> i32 { return y.f(); }',
        "/proj/vendor/a/vendor/b/y.rho": 'import "y";\npub fn f() -> i32 { return 1; }',
      },
      scopes,
      "circular import: y -> y",
      "/proj/src/main.rho",
      "E0200",
    );
  });

  it("lets two dependencies ship the same stem under two aliases, and collides the bare form", async () => {
    const aliased =
      'import "a/util" as au;\nimport "c/util" as cu;\nfn main() -> i32 { return au.one() * 10 + cu.two(); }';
    const map = {
      "/proj/src/main.rho": aliased,
      "/proj/vendor/a/util.rho": "pub fn one() -> i32 { return 1; }",
      "/proj/vendor/c/util.rho": "pub fn two() -> i32 { return 2; }",
    };
    const scopes: ProjectScope[] = [
      {
        dir: "/proj",
        dependencies: [
          { name: "a", root: "/proj/vendor/a" },
          { name: "c", root: "/proj/vendor/c" },
        ],
      },
      { dir: "/proj/vendor/a", dependencies: [] },
      { dir: "/proj/vendor/c", dependencies: [] },
    ];
    // Module names are per file: two same-stem units import together, each
    // under the name its import spells.
    const project = compileProject(aliased, { resolve: files(map), scopes });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    const instance = await instantiateRho(project.result.wasm!.slice());
    assert.equal((instance.exports.main as () => number)(), 12);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);

    // The bare form binds the same name twice in one file — one error naming
    // both lines and the `as` fix.
    const bare = 'import "a/util";\nimport "c/util";\nfn main() -> i32 { return 0; }';
    expectProjectError(
      bare,
      { ...map, "/proj/src/main.rho": bare },
      scopes,
      "two imports of this file both bind the module name 'util'",
    );
  });

  it("keeps main the root file's alone across the boundary", () => {
    const main = 'import "a/entry";\nfn main() -> i32 { return 0; }';
    expectProjectError(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/a/entry.rho": "fn main() -> i32 { return 1; }",
      },
      [
        { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
        { dir: "/proj/vendor/a", dependencies: [] },
      ],
      "main is only valid in the program's root file",
    );
  });

  it("diagnostics of a dependency file name their own file", () => {
    const main = 'import "a/broken";\nfn main() -> i32 { return 0; }';
    const project = compileProject(main, {
      resolve: files({
        "/proj/src/main.rho": main,
        "/proj/vendor/a/broken.rho": "fn f() -> i32 { return ghost; }",
      }),
      scopes: [
        { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
        { dir: "/proj/vendor/a", dependencies: [] },
      ],
    });
    assert.equal(project.result.ok, false);
    const first = project.result.diagnostics.find((d) => d.severity === "error");
    assert.ok(first !== undefined);
    const { module } = locateDiagnostic(first, project.modules);
    assert.equal(module.path, "/proj/vendor/a/broken.rho");
  });

  it("routes by whole first segment, never a prefix: geo and geom stay apart", async () => {
    const main = 'import "geom/vec";\nimport "geo/one";\nfn main() -> i32 { return vec.sum() + one.n(); }';
    const { value, live } = await runProject(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/geom/vec.rho": "pub fn sum() -> i32 { return 42; }",
        "/proj/vendor/geo/one.rho": "pub fn n() -> i32 { return 1; }",
      },
      [
        {
          dir: "/proj",
          dependencies: [
            { name: "geo", root: "/proj/vendor/geo" },
            { name: "geom", root: "/proj/vendor/geom" },
          ],
        },
        { dir: "/proj/vendor/geo", dependencies: [] },
        { dir: "/proj/vendor/geom", dependencies: [] },
      ],
    );
    assert.equal(value, 43);
    assert.equal(live, 0);
  });

  it("a first segment that merely extends a dependency's name resolves nothing", () => {
    const main = 'import "geom2/vec";\nfn main() -> i32 { return 0; }';
    expectProjectError(
      main,
      { "/proj/src/main.rho": main, "/proj/vendor/geom/vec.rho": VEC_SOURCE },
      GEOM_SCOPES,
      "cannot resolve import 'geom2/vec';",
    );
  });

  it("a dependency root that makes the dep candidate the local candidate answers once, not ambiguously", () => {
    // The dependency root IS the directory the local join lands in: both
    // candidate paths name the same file, so the exactly-one law is satisfied
    // by that one file and the ambiguity error must not fire.
    const main = 'import "geom/util";\nfn main() -> i32 { return util.pick(); }';
    const map = {
      "/proj/src/main.rho": main,
      "/proj/src/geom/util.rho": "pub fn pick() -> i32 { return 7; }",
    };
    const project = compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: files(map),
      scopes: [
        { dir: "/proj", dependencies: [{ name: "geom", root: "/proj/src/geom" }] },
        { dir: "/proj/src/geom", dependencies: [] },
      ],
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    assert.equal(project.modules[1]!.path, "/proj/src/geom/util.rho");
  });

  it("a dependency's file cannot import through the ROOT's dependency table", () => {
    // Mirror of the root-side law: a's own table is the only table a's files
    // route against, so the root's `geom` dependency is invisible from a/.
    const main = 'import "a/lib";\nfn main() -> i32 { return lib.f(); }';
    expectProjectError(
      main,
      {
        "/proj/src/main.rho": main,
        "/proj/vendor/a/lib.rho": 'import "geom/vec";\npub fn f() -> i32 { return vec.sum(); }',
        "/proj/vendor/geom/vec.rho": VEC_SOURCE,
      },
      [
        {
          dir: "/proj",
          dependencies: [
            { name: "a", root: "/proj/vendor/a" },
            { name: "geom", root: "/proj/vendor/geom" },
          ],
        },
        { dir: "/proj/vendor/a", dependencies: [] },
        { dir: "/proj/vendor/geom", dependencies: [] },
      ],
      "cannot resolve import 'geom/vec';",
    );
  });
});

describe("project dependencies: tree-shaking across the boundary", () => {
  it("a dependency's unreachable code contributes no module bytes", () => {
    const dep = "pub fn used() -> i32 { return 1; }\npub fn unused() -> i32 { return 2; }";
    const withUse = 'import "a/lib";\nfn main() -> i32 { return lib.used(); }';
    const withoutUse = 'import "a/lib";\nfn main() -> i32 { return 0; }';
    const scopes: ProjectScope[] = [
      { dir: "/proj", dependencies: [{ name: "a", root: "/proj/vendor/a" }] },
      { dir: "/proj/vendor/a", dependencies: [] },
    ];
    // Equal-length root display paths, so the emitted module names cannot
    // skew the byte comparison.
    const map = {
      "/proj/vendor/a/lib.rho": dep,
      "/proj/src/one.rho": withUse,
      "/proj/src/two.rho": withoutUse,
    };
    const used = compileProject(withUse, { path: "/proj/src/one.rho", resolve: files(map), scopes });
    const unused = compileProject(withoutUse, {
      path: "/proj/src/two.rho",
      resolve: files(map),
      scopes,
    });
    assert.equal(used.result.ok, true);
    assert.equal(unused.result.ok, true);
    assert.ok(used.result.wasm && unused.result.wasm);
    // The reachable dependency function costs bytes; the imported-but-unused
    // one costs none — the module carries exactly what main can reach, and
    // `unused` never crosses the boundary.
    assert.ok(used.result.wasm.length > unused.result.wasm.length);
    assert.ok(!new TextDecoder().decode(unused.result.wasm).includes("lib.unused"));
  });
});

describe("one package resolved through two install roots", () => {
  // The same unit reached twice — the root's own dependency edge and a
  // dependency's transitive edge onto its own copy of the same package
  // (bytes-equal, two roots) — registers twice under the loader's `$N`
  // mint. The method-call sugar's fallback searches the merged table, so
  // without the mint-alias collapse a receiver call in EITHER copy's
  // consumer read one function as several candidates and refused E0225,
  // while the qualified spelling (what the sugar desugars to) resolved
  // through each file's own binding without a whisper. The collapse makes
  // the two registrations one candidate again.
  const TAG = ["pub fn tag(s: string) -> string {", '  return "<" + s + ">";', "}"].join("\n");
  const HELPER = ['import "util/util";', "", "pub fn wrap(s: string) -> string {", "  return s.tag();", "}"].join("\n");
  const MAIN = [
    'import "util/util";',
    'import "app/helper";',
    "",
    "fn main() -> i32 {",
    '  let direct = "x".tag();',
    '  let throughHelper = helper.wrap("x");',
    "  if direct != throughHelper {",
    "    return 1;",
    "  }",
    "  return 0;",
    "}",
  ].join("\n");
  const SCOPES: ProjectScope[] = [
    {
      dir: "/proj",
      dependencies: [
        { name: "util", root: "/proj/vendor/util" },
        { name: "app", root: "/proj/vendor/app" },
      ],
    },
    { dir: "/proj/vendor/util", dependencies: [] },
    { dir: "/proj/vendor/app", dependencies: [{ name: "util", root: "/proj/vendor/app/vendor/util" }] },
  ];
  const map: Record<string, string> = {
    "/proj/src/main.rho": MAIN,
    // The root edge's copy and the app edge's copy: bytes-equal entries at
    // two roots — exactly the two-install-roots shape a nested link mints.
    "/proj/vendor/util/util.rho": TAG,
    "/proj/vendor/app/vendor/util/util.rho": TAG,
    "/proj/vendor/app/helper.rho": HELPER,
  };

  it("the receiver form resolves: the two registrations are one candidate", async () => {
    const run = await runProject(MAIN, map, SCOPES);
    assert.equal(run.value, 0, "main returns the equality verdict");
    assert.equal(run.live, 0, "the run leaks nothing");
  });
});


describe("project imports: an ambiguous bare imported trait (the E0206 cure)", () => {
  const A = "pub trait Tr { fn a(self) -> i32; }";
  const B = "pub trait Tr { fn b(self) -> i32; }";
  const compile = (main: string, filesMap: Record<string, string>) =>
    compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: files(filesMap),
      scopes: [{ dir: "/proj/src", dependencies: [] }],
    });
  const ambiguousMain = (imports: string, implTrait = "Tr", method = "a") =>
    [
      imports,
      "struct Local { v: i32 }",
      `impl ${implTrait} for Local { fn ${method}(self) -> i32 { return self.v; } }`,
      "fn main() -> i32 { return 0; }",
    ].join("\n");

  it("a bare imported trait two imports declare refuses the same way in both import orders", () => {
    const map = {
      "/proj/src/a.rho": A,
      "/proj/src/b.rho": B,
    };
    const first = compile(ambiguousMain('import "a";\nimport "b";'), {
      ...map,
      "/proj/src/main.rho": ambiguousMain('import "a";\nimport "b";'),
    });
    const second = compile(ambiguousMain('import "b";\nimport "a";'), {
      ...map,
      "/proj/src/main.rho": ambiguousMain('import "b";\nimport "a";'),
    });
    for (const result of [first, second]) {
      assert.equal(result.result.ok, false, "the bare ambiguous trait refuses");
      const errors = result.result.diagnostics.filter((d) => d.severity === "error");
      const hit = errors.find((d) => d.code === "E0206");
      assert.ok(hit !== undefined, JSON.stringify(errors.map((d) => [d.code, d.message])));
      assert.equal(
        hit.message,
        "bare trait 'Tr' is ambiguous: the imported modules 'a' and 'b' each declare a pub trait 'Tr' — spell the trait with its module qualifier ('a.Tr' or 'b.Tr') so the impl names one trait",
      );
      // The ambiguity is the one root cause: no E0234 cascade blaming a
      // silently chosen import's requirements.
      assert.ok(
        !errors.some((d) => d.code === "E0234" || d.code === "E0231"),
        JSON.stringify(errors.map((d) => [d.code, d.message])),
      );
    }
    assert.deepEqual(
      first.result.diagnostics.map((d) => [d.code, d.message]),
      second.result.diagnostics.map((d) => [d.code, d.message]),
      "both import orders produce the same refusal",
    );
  });

  it("the qualified spelling picks either imported trait in either import order", () => {
    for (const order of ['import "a";\nimport "b";', 'import "b";\nimport "a";']) {
      for (const [trait, method] of [["a.Tr", "a"], ["b.Tr", "b"]] as const) {
        const main = ambiguousMain(order, trait, method);
        const result = compile(main, {
          "/proj/src/main.rho": main,
          "/proj/src/a.rho": A,
          "/proj/src/b.rho": B,
        });
        assert.equal(result.result.ok, true, JSON.stringify(result.result.diagnostics));
      }
    }
  });

  it("a single imported module owning the bare trait name still binds without ambiguity", () => {
    const main = ambiguousMain('import "a";');
    const result = compile(main, {
      "/proj/src/main.rho": main,
      "/proj/src/a.rho": A,
    });
    assert.equal(result.result.ok, true, JSON.stringify(result.result.diagnostics));
  });
});

describe("project imports: a dependency impl's associated bindings", () => {
  // The merge prefixes a dependency module's own names (Tok -> tok.Tok), and
  // an impl block's associated bindings are type and value positions of
  // their own: `type Item = Tok;` and a const binding's initializer must
  // ride the same rewrite the impl header and the methods take, or the
  // merged checker reads a bare name it does not know ("unknown type 'Tok'")
  // while the same module as the project's entry compiles clean.
  const TOK_LIB = [
    "pub enum Tok { A, B }",
    "pub struct Tokenizer { pos: i32 }",
    "",
    "pub trait Iterator {",
    "  type Item;",
    "  fn next(mut self) -> Option[Self.Item];",
    "}",
    "",
    "impl Iterator for Tokenizer {",
    "  type Item = Tok;",
    "  fn next(mut self) -> Option[Tok] {",
    "    if self.pos >= 2 {",
    "      return None;",
    "    }",
    "    let v = self.pos;",
    "    self.pos = self.pos + 1;",
    "    if v == 0 {",
    "      return Some(Tok.A);",
    "    }",
  "    return Some(Tok.B);",
  "  }",
  "}",
  "",
    "pub fn fresh() -> Tokenizer {",
    "  return Tokenizer { pos: 0 };",
    "}",
  ].join("\n");
  const TOK_MAIN = [
    'import "lib/tok";',
    "",
    "fn main() -> i32 {",
    "  let mut total = 0;",
    "  let mut t = tok.fresh();",
    "  for item in t {",
    "    match item {",
    "      tok.Tok.A => { total += 1; }",
    "      tok.Tok.B => { total += 10; }",
    "    }",
    "  }",
    "  return total;",
    "}",
  ].join("\n");
  const TOK_SCOPES: ProjectScope[] = [
    { dir: "/proj", dependencies: [{ name: "lib", root: "/proj/vendor/lib" }] },
    { dir: "/proj/vendor/lib", dependencies: [] },
  ];

  it("a dependency impl binding a module-level enum compiles and drives for", async () => {
    const { value, live } = await runProject(
      TOK_MAIN,
      { "/proj/src/main.rho": TOK_MAIN, "/proj/vendor/lib/tok.rho": TOK_LIB },
      TOK_SCOPES,
    );
    assert.equal(value, 11, "the loop pulls A then B: 1 + 10");
    assert.equal(live, 0);
  });

  it("the same module as the project's entry compiles the impl unchanged", () => {
    const project = compileProject(TOK_LIB, {
      path: "/proj/src/lib.rho",
      resolve: files({ "/proj/src/lib.rho": TOK_LIB }),
      scopes: [{ dir: "/proj/src", dependencies: [] }],
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  });

  it("a const binding's initializer reads the module's own constants", async () => {
    const lib = [
      "pub const LIMIT: i32 = 7;",
      "pub struct Box2[T] { head: T }",
      "pub struct Slot[T] { v: T }",
      "",
      "pub trait View {",
      "  type Item;",
      "  const CAP: i32;",
      "}",
      "",
      "impl[T] View for Box2[T] {",
      "  type Item = Slot[T];",
      "  const CAP: i32 = LIMIT;",
      "}",
      "",
      "pub fn make[T](v: T) -> Box2[T] {",
      "  return Box2[T] { head: v };",
      "}",
    ].join("\n");
    const main = [
      'import "lib/box";',
      "",
      "fn capOf[V: box.View](x: V) -> i32 {",
      "  return V.CAP;",
      "}",
      "",
      "fn main() -> i32 {",
      "  let b = box.make(3);",
      "  return capOf(b);",
      "}",
    ].join("\n");
    const { value, live } = await runProject(
      main,
      { "/proj/src/main.rho": main, "/proj/vendor/lib/box.rho": lib },
      [
        { dir: "/proj", dependencies: [{ name: "lib", root: "/proj/vendor/lib" }] },
        { dir: "/proj/vendor/lib", dependencies: [] },
      ],
    );
    assert.equal(value, 7, "the projection folds the binding's initializer");
    assert.equal(live, 0);
  });

  it("a binding naming a type the module does not declare still refuses", () => {
    const lib = TOK_LIB.replace("type Item = Tok;", "type Item = NotAType;");
    expectProjectError(
      TOK_MAIN,
      { "/proj/src/main.rho": TOK_MAIN, "/proj/vendor/lib/tok.rho": lib },
      TOK_SCOPES,
      "unknown type 'NotAType'",
      "/proj/src/main.rho",
      "E0208",
    );
  });
});

describe("project imports: range and slice bounds in expression position", () => {
  // A dependency module's own fn called inside a range VALUE or a slice's
  // bounds — `(0..bitLen(a)).rev()` in a for header, a let-bound range, an
  // `xs[0..span(n)]` endpoint — must rewrite its bounds like any callee, or
  // the merged checker reads the bare name the merge prefixed away and
  // refuses E0225 "undefined function 'bitLen'" while the same module as the
  // entry compiles clean. The for header's own `for i in a..b` iterable
  // rewrote its endpoints at the statement; the expression-position nodes
  // (RangeExpr, SliceExpr) reached the rewrite's leaves.
  const FN = "pub fn bitLen(n: i32) -> i32 { return n * 3; }";
  const SCOPES: ProjectScope[] = [
    { dir: "/proj", dependencies: [{ name: "lib", root: "/proj/vendor/lib" }] },
    { dir: "/proj/vendor/lib", dependencies: [] },
  ];
  const compileLib = (lib: string, main: string) =>
    compileProject(main, {
      path: "/proj/src/main.rho",
      resolve: files({ "/proj/src/main.rho": main, "/proj/vendor/lib/w.rho": lib }),
      scopes: SCOPES,
    });

  it("a for header over a range-method chain with a computed bound compiles", async () => {
    const lib = [
      FN,
      "pub fn walk(n: i32) -> i32 {",
      "  let mut total = 0;",
      "  for k in (0..bitLen(n)).rev() {",
      "    total += k;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const main = 'import "lib/w";\nfn main() -> i32 { return w.walk(4); }';
    const project = compileLib(lib, main);
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    assert.equal((instance.exports.main as () => number)(), 66, "bitLen(4)=12: 0+..+11 descending");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("a let-bound range and a slice endpoint with computed bounds compile", async () => {
    const lib = [
      FN,
      "pub fn probe(n: i32) -> i32 {",
      "  let r = 0..bitLen(n);",
      "  let mut total = 0;",
      "  for k in r {",
      "    total += k;",
      "  }",
      "  let mut xs: Array[i32] = Array.new();",
      "  xs.push(1); xs.push(2); xs.push(3); xs.push(4);",
      "  for v in xs[0..bitLen(n) - 8] {",
      "    total += v;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const main = 'import "lib/w";\nfn main() -> i32 { return w.probe(4); }';
    const project = compileLib(lib, main);
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    assert.equal((instance.exports.main as () => number)(), 76, "0..12 sums 66, the slice adds 1+2+3+4");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("the same module as the project's entry compiles the header unchanged", () => {
    const lib = [
      FN,
      "pub fn walk(n: i32) -> i32 {",
      "  let mut total = 0;",
      "  for k in (0..bitLen(n)).rev() {",
      "    total += k;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const project = compileProject(lib, {
      path: "/proj/src/lib.rho",
      resolve: files({ "/proj/src/lib.rho": lib }),
      scopes: [{ dir: "/proj/src", dependencies: [] }],
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  });

  it("a range header calling a function the module does not declare still refuses", () => {
    const lib = [
      FN,
      "pub fn walk(n: i32) -> i32 {",
      "  let mut total = 0;",
      "  for k in (0..ghost(n)).rev() {",
      "    total += k;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const main = 'import "lib/w";\nfn main() -> i32 { return w.walk(4); }';
    expectProjectError(
      main,
      { "/proj/src/main.rho": main, "/proj/vendor/lib/w.rho": lib },
      SCOPES,
      "undefined function 'ghost'",
      "/proj/src/main.rho",
      "E0225",
    );
  });
});
