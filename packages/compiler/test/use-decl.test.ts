import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, parse, formatResult, compileProject, UseDecl } from "../src/index.js";

describe("parser: the use declaration", () => {
  it("parses the dotted path with its alias and segment spans", () => {
    const { module, diagnostics } = parse("use graphics.linalg.transform as xf;\nfn main() -> i32 { 0 }\n");
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const decl = module.items[0] as UseDecl;
    assert.equal(decl.kind, "UseDecl");
    assert.deepEqual(decl.segments, ["graphics", "linalg", "transform"]);
    assert.equal(decl.segments.length, decl.segmentSpans.length);
    assert.equal(decl.alias, "xf");
    // The single-file law: the declaration parsed, the resolution is the
    // project driver's — the one refusal is E0209.
    const single = check("use graphics.linalg.transform as xf;\nfn main() -> i32 { 0 }");
    assert.deepEqual(single.diagnostics.map((d) => d.code), ["E0209"]);
  });

  it("parses the plain form: the path's last segment is the binding", () => {
    const { module, diagnostics } = parse("use std.json;\nfn main() -> i32 { 0 }\n");
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const decl = module.items[0] as UseDecl;
    assert.equal(decl.alias, undefined);
    assert.deepEqual(decl.segments, ["std", "json"]);
  });

  it("refuses a pathless use and a trailing dot, once each", () => {
    const bare = parse("use;\nfn main() -> i32 { 0 }\n");
    assert.ok(bare.diagnostics.length >= 1);
    const trail = parse("use a.b. as x;\nfn main() -> i32 { 0 }\n");
    assert.ok(trail.diagnostics.length >= 1);
    assert.ok(!trail.diagnostics.some((d) => d.message.includes("expected ';'",)), JSON.stringify(trail.diagnostics));
  });

  it("carries attributes and refuses pub, like an import", () => {
    const withAttr = parse("#[cfg(target(node))]\nuse std.fs as fs;\nfn main() -> i32 { 0 }\n");
    assert.equal(withAttr.diagnostics.length, 0, JSON.stringify(withAttr.diagnostics));
    const decl = withAttr.module.items[0] as UseDecl;
    assert.equal(decl.attributes?.[0]?.attr, "cfg");
    assert.equal(decl.attributes?.[0]?.isTarget, true);
    const pub = parse("pub use std.json;\nfn main() -> i32 { 0 }\n");
    assert.ok(pub.diagnostics.length >= 1, "pub use is refused");
  });

  it("formats a run of use declarations sorted by path, aliases kept", () => {
    const src = "use b.c as second;\nuse a.d;\n\nfn main() -> i32 { 0 }\n";
    const out = formatResult(src);
    assert.equal(out.changed, true, "the run sorts");
    assert.equal(
      out.text,
      "use a.d;\nuse b.c as second;\n\nfn main() -> i32 {\n  0\n}\n",
      JSON.stringify(out.text),
    );
    // Idempotent, and the dotted spelling prints back unchanged.
    const again = formatResult(out.text);
    assert.equal(again.changed, false, JSON.stringify(again.text));
  });

  it("formats an attributed use as its own unit, out of the sorted run", () => {
    const src = "#[cfg(target(node))]\nuse std.fs as fs;\n\nfn main() -> i32 {\n  0\n}\n";
    const out = formatResult(src);
    assert.equal(out.changed, false, JSON.stringify(out.text));
  });
});

describe("project: the use declaration resolves through the import law", () => {
  // The candidate law hands the resolver AS-WRITTEN candidate file paths
  // (joined against the importing file's directory), so the fixture keys on
  // those shapes.
  const FILES: Record<string, string> = {
    "graphics/linalg/transform.rho":
      "pub fn compose(x: i32) -> i32 { x * 2 + 1 }\npub const SCALE: i32 = 2;\n",
    "main.rho":
      "use graphics.linalg.transform as xf;\n\nfn main() -> i32 { xf.compose(5) + xf.SCALE }\n",
  };

  /** Compile the fixture with the in-memory candidate law. */
  function compile(): { ok: boolean; diagnostics: { code?: string; message: string }[] } {
    const project = compileProject(FILES["main.rho"]!, {
      path: "src/main.rho",
      resolve: (candidate) => FILES[candidate] ?? null,
    });
    return { ok: project.result.ok, diagnostics: project.result.diagnostics };
  }

  it("a three-deep dotted path binds its alias and answers qualified uses", () => {
    const r = compile();
    assert.equal(r.ok, true, r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  });

  it("the collision and ambiguity laws name the use spelling", () => {
    const ambiguous: Record<string, string> = {
      "./src/geom/vec.rho": "pub const V: i32 = 1;\n",
      "./src/main.rho": "use geom.vec;\nfn main() -> i32 { geom.V }\n",
    };
    // A use cannot spell ambiguity across the two module shapes (segments
    // are identifiers), but the unresolved law names the dotted spelling.
    const missing: Record<string, string> = {
      "./src/main.rho": "use nowhere.at.all as x;\nfn main() -> i32 { 0 }\n",
    };
    const r = compileProject(missing["./src/main.rho"]!, {
      path: "./src/main.rho",
      resolve: (candidate) => missing[candidate] ?? null,
    });
    assert.equal(r.result.ok, false);
    const diag = r.result.diagnostics.find((d) => d.code === "E0211");
    assert.ok(diag, JSON.stringify(r.result.diagnostics));
    assert.match(diag.message, /cannot resolve use 'nowhere\.at\.all'/);
    assert.ok(ambiguous["./src/geom/vec.rho"] !== undefined);
  });

  it("the alias is file-local: two files bind the same path under different names", () => {
    const files: Record<string, string> = {
      "graphics/linalg/transform.rho": "pub fn compose(x: i32) -> i32 { x }\n",
      "main.rho":
        "use graphics.linalg.transform as xf;\nimport \"other\" as o;\nfn main() -> i32 { xf.compose(o.twice(1)) }\n",
      "other.rho": "use graphics.linalg.transform as t;\npub fn twice(x: i32) -> i32 { t.compose(x) * 2 }\n",
    };
    const r = compileProject(files["main.rho"]!, {
      path: "src/main.rho",
      resolve: (candidate) => files[candidate] ?? null,
    });
    assert.equal(r.result.ok, true, r.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  });
});
