/**
 * The capability design's pins: the conditional-compilation
 * selection law (`#[cfg]` / `#[cfg(not)]` — the build compiles exactly the
 * variants its features select, and a use of a dropped name is the ordinary
 * undefined-name error naming the variant), the stated-contract law
 * (`#[requires]` / `#![requires]` — the item stays defined under every
 * build, and a build whose features lack the capability refuses the use
 * with E0318 naming the capability and the flag), the capability inference
 * (extern namespaces -> host groups, V128 -> simd, stated contracts ->
 * recorded tiers), and the ABI v6 recording (features then capabilities in
 * canonical order in the `rho_abi` section).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  parse,
  inferSourceCapabilities,
  SIMD_SURFACE_METHOD_NAMES,
  enabledFeatures,
  attributeSelects,
  readRhoAbi,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  instantiateRho,
  BUILD_POLICY_NAMES,
  HOST_GROUP_NAMES,
  WASI_TIERS,
  WASM_FEATURES,
} from "../src/index.js";

/** Compile `source`, failing loudly on anything but a clean result. */
function compileOk(source: string, build?: { features?: string[] }) {
  const result = compile(source, build !== undefined ? { build } : undefined);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
  );
  return result;
}

describe("capabilities: the target selection law", () => {
  const TWO_TARGETS = `#[cfg(target(node))]
fn readConfig() -> i32 { 7 }

#[cfg(not(target(node)))]
fn readConfig() -> i32 { 3 }

fn main() -> i32 { readConfig() }
`;

  /** The single-file compile under one target. */
  function under(target?: string) {
    return compile(TWO_TARGETS, target !== undefined ? { build: { target } } : undefined);
  }

  it("the build's target selects one arm; the default is wasm", async () => {
    const arms = async (target?: string) => {
      const r = under(target);
      assert.equal(r.ok, true, r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
      const instance = await instantiateRho(r.wasm!.slice(), () => {});
      return Number((instance.exports.main as () => number)());
    };
    assert.equal(await arms(undefined), 3, "the default target is wasm: the not(node) arm runs");
    assert.equal(await arms("wasm"), 3, "the spelled wasm target answers the same arm");
    assert.equal(await arms("node"), 7, "the node target runs the node arm");
    assert.equal(await arms("browser"), 3, "the browser target also keeps the not(node) arm");
  });

  it("a use of a target-dropped name names the target variant", () => {
    const gone = compile(
      "#[cfg(target(browser))]\nfn shim() -> i32 { 1 }\n#[cfg(not(target(browser)))]\nfn shim() -> i32 { 2 }\nfn main() -> i32 { shim() }",
      { build: { target: "node" } },
    );
    assert.equal(gone.ok, true, gone.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    const dropped = compile(
      "#[cfg(target(browser))]\nfn shim() -> i32 { 1 }\n#[cfg(target(node))]\nfn shim() -> i32 { 2 }\nfn main() -> i32 { 0 }\nfn probe() -> i32 { shim() }",
      { build: { target: "wasm" } },
    );
    // Both arms drop under wasm, so the name has no surviving declaration;
    // the coverage refusal (E0321) names the arms and the build's target.
    assert.equal(dropped.ok, false);
    const cover = dropped.diagnostics.find((d) => d.code === "E0321");
    assert.ok(cover, dropped.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.match(cover.message, /no arm of 'shim' survives this build/);
    assert.match(cover.message, /target\(browser\), target\(node\)/);
    assert.match(cover.message, /the build's target is 'wasm'/);
  });

  it("a refused target name arms no coverage group — the parse refusal is the one diagnostic", () => {
    // The parser refused 'avr' with its pointed E0100 and kept the attribute
    // for recovery; the coverage gate judges only names the vocabulary
    // accepted, so the dropped arm never reports an E0321 twin (the item
    // form and the module form both stay one diagnostic).
    const single = compile("#[cfg(target(avr))]\nfn art() -> i32 { 1 }\nfn main() -> i32 { 0 }");
    assert.equal(single.ok, false);
    assert.equal(single.diagnostics.length, 1, single.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(single.diagnostics[0]!.code, "E0100");
    assert.match(single.diagnostics[0]!.message, /unknown target name 'avr'/);
    const moduleForm = compile("#![cfg(target(avr))]\nfn main() -> i32 { 0 }");
    assert.equal(moduleForm.ok, false);
    assert.equal(moduleForm.diagnostics.length, 1, moduleForm.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(moduleForm.diagnostics[0]!.code, "E0100");
    // The project driver's coverage gate answers the same way.
    const { result } = compileProject('import "s";\nfn main() -> i32 { 0 }', {
      resolve: (p) => (p === "s.rho" ? "#[cfg(target(avr))]\npub fn make() -> i32 { 1 }" : null),
    });
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 1, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(result.diagnostics[0]!.code, "E0100");
    // A refused arm beside an accepted one: the coverage gate judges the
    // accepted spelling alone.
    const mixed = compile(
      "#[cfg(target(avr))]\nfn shim() -> i32 { 1 }\n#[cfg(target(node))]\nfn shim() -> i32 { 2 }\nfn main() -> i32 { 0 }",
      { build: { target: "wasm" } },
    );
    assert.equal(mixed.ok, false);
    const mixedCover = mixed.diagnostics.find((d) => d.code === "E0321");
    assert.ok(mixedCover, mixed.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.match(mixedCover.message, /target\(node\)/);
    assert.ok(!/avr/.test(mixedCover.message), "the refused name never rides the coverage refusal");
    // The gate's own law stays: an accepted-but-unmet target on the same
    // shape still refuses E0321.
    const unmet = compile("#[cfg(target(browser))]\nfn art() -> i32 { 1 }\nfn main() -> i32 { 0 }");
    assert.equal(unmet.ok, false);
    const unmetCover = unmet.diagnostics.find((d) => d.code === "E0321");
    assert.ok(unmetCover, unmet.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.match(unmetCover.message, /no arm of 'art' survives this build/);
  });

  it("an unconditional fallback closes the target group", () => {
    const r = compile(
      "#[cfg(target(browser))]\nfn read() -> i32 { 1 }\nfn read() -> i32 { 2 }\nfn main() -> i32 { read() }",
      { build: { target: "node" } },
    );
    assert.equal(r.ok, true, r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  });

  it("a feature-cfg'd unit keeps the drop-to-nothing law (no coverage refusal)", () => {
    // std/atomic's shape: every item cfg'd out under a build without the
    // tier compiles to nothing, silently.
    const r = compile("#[cfg(threads)]\nfn worker() -> i32 { 1 }\nfn main() -> i32 { 0 }", {
      build: { features: [] },
    });
    assert.equal(r.ok, true, r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  });

  it("an unknown build target is a hard refusal naming the vocabulary", () => {
    assert.throws(
      () => compile("fn main() -> i32 { 0 }", { build: { target: "wasmtime" } }),
      /unknown build target 'wasmtime'/,
    );
  });

  it("a spelled target records its build-policy name; the default records nothing", () => {
    const spelled = compileOk("fn main() -> i32 { 0 }", { target: "browser" });
    const caps = readRhoAbi(spelled.wasm!.slice())!.capabilities;
    assert.ok(caps.includes("target-browser"), `capabilities: ${caps.join(", ")}`);
    const plain = compileOk("fn main() -> i32 { 0 }");
    assert.equal(
      readRhoAbi(plain.wasm!.slice())!.capabilities.some((c) => c.startsWith("target-")),
      false,
      "the default target records nothing",
    );
  });

  /** Compile `source`, failing loudly on anything but a clean result. */
  function compileOk(source: string, build?: { target?: string; features?: string[] }) {
    const result = compile(source, build !== undefined ? { build } : undefined);
    assert.equal(
      result.ok,
      true,
      `compile failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
    return result;
  }
});

describe("capabilities: the selection law", () => {
  const TWO_ARMS = `#[cfg(simd)]
fn pick() -> i32 { 1 }

#[cfg(not(simd))]
fn pick() -> i32 { 2 }

fn main() -> i32 { pick() }
`;

  it("a simd build compiles the positive variant; a no-features build the negative one", async () => {
    // main answers pick()'s value, so the run itself names the arm.
    let instance = await instantiateRho(compileOk(TWO_ARMS, { features: ["simd"] }).wasm!.slice(), () => {});
    assert.equal(Number((instance.exports.main as () => number)()), 1, "the simd arm runs");
    instance = await instantiateRho(compileOk(TWO_ARMS, { features: [] }).wasm!.slice(), () => {});
    assert.equal(Number((instance.exports.main as () => number)()), 2, "the baseline arm runs");
    // The default build is the simd surface: the positive variant.
    instance = await instantiateRho(compileOk(TWO_ARMS).wasm!.slice(), () => {});
    assert.equal(Number((instance.exports.main as () => number)()), 1, "the default is the simd surface");
  });

  it("a use of a cfg'd-out name is the ordinary undefined-name error naming the variant", () => {
    const gone = compile("#[cfg(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }", {
      build: { features: [] },
    });
    assert.equal(gone.ok, false);
    const diag = gone.diagnostics.find((d) => d.code === "E0225");
    assert.ok(diag, `expected an E0225, got: ${gone.diagnostics.map((d) => d.code).join(", ")}`);
    assert.match(diag.message, /^undefined function 'fast'/);
    assert.match(diag.message, /declared only under #\[cfg\(simd\)\], which this build does not select/);
    assert.match(diag.message, /\[build\]\.features list omits 'simd'/);
    // The default build selects the variant: the same program compiles.
    compileOk("#[cfg(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }");
  });

  it("an undefined variable through a dropped import names the import's variant", () => {
    const { result } = compileProject('import "s";\nfn main() -> i32 { let v = s.make(); 0 }', {
      resolve: (p) => (p === "s.rho" ? "#[cfg(simd)]\npub fn make() -> i32 { 1 }" : null),
      build: { features: [] },
    });
    assert.equal(result.ok, false);
    const diag = result.diagnostics.find((d) => d.code === "E0225");
    assert.ok(diag);
    assert.match(diag.message, /declared only under #\[cfg\(simd\)\]/);
    // The same project under a simd build compiles and runs clean.
    const on = compileProject('import "s";\nfn main() -> i32 { let v = s.make(); 0 }', {
      resolve: (p) => (p === "s.rho" ? "#[cfg(simd)]\npub fn make() -> i32 { 1 }" : null),
      build: { features: ["simd"] },
    });
    assert.equal(on.result.ok, true, on.result.diagnostics.map((d) => d.message).join("; "));
  });

  it("a use of a dropped method names the method's variant", () => {
    const src = `struct W { x: i32 }
impl W {
  #[cfg(simd)]
  fn n(self) -> i32 { 1 }
}
fn main() -> i32 { let w = W { x: 5 }; w.n(); 0 }`;
    const gone = compile(src, { build: { features: [] } });
    assert.equal(gone.ok, false);
    const diag = gone.diagnostics.find((d) => d.code === "E0231");
    assert.ok(diag);
    assert.match(diag.message, /type 'W' has no method 'n'/);
    assert.match(diag.message, /declared only under #\[cfg\(simd\)\]/);
  });

  it("a cfg'd-out type takes its impl with it; uses name the variant", () => {
    const src = `#[cfg(simd)]
struct Wide { n: i32 }
impl Wide {
  fn n(self) -> i32 { self.n }
}
fn main() -> i32 { let w = Wide { n: 3 }; 0 }`;
    const gone = compile(src, { build: { features: [] } });
    assert.equal(gone.ok, false);
    const rows = gone.diagnostics.filter((d) => d.severity === "error");
    // The impl never reaches the checker against its dropped target: the
    // only errors are the use site's own rows (the type position and the
    // struct literal), and EACH names the variant — no third cascade.
    assert.equal(rows.length, 2, rows.map((d) => d.message).join("; "));
    for (const row of rows) {
      assert.match(row.message, /declared only under #\[cfg\(simd\)\], which this build does not select/);
    }
    compileOk(src, { features: ["simd"] });
  });

  it("stacked cfg attributes conjunct; two selected variants of one name stay a duplicate error", () => {
    // Both arms cfg(simd): under a no-simd build both drop and the use
    // names the variant; under a simd build both survive and the ordinary
    // duplicate law refuses the program.
    const both = "#[cfg(simd)]\nfn f() -> i32 { 1 }\n#[cfg(simd)]\nfn f() -> i32 { 2 }\nfn main() -> i32 { 0 }";
    assert.equal(compile(both, { build: { features: [] } }).ok, true, "both dropped compiles");
    const dup = compile(both);
    assert.equal(dup.ok, false);
    assert.ok(dup.diagnostics.some((d) => /already defined/.test(d.message)));
  });
});

describe("capabilities: the stated-contract law (E0318)", () => {
  it("a call whose function states an unmet #[requires] refuses, naming the capability and the flag", () => {
    const off = compile("#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }", {
      build: { features: [] },
    });
    assert.equal(off.ok, false);
    const diag = off.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag, `expected an E0318, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
    assert.match(diag.message, /'fast' states #\[requires\(simd\)\]/);
    assert.match(diag.message, /does not provide 'simd'/);
    assert.match(diag.message, /add "simd" to the build's \[build\]\.features list/);
    // The contract met: the same program compiles, default surface included.
    compileOk("#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }");
    compileOk("#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }", {
      features: ["simd"],
    });
  });

  it("an unused stated contract compiles under a build that lacks it — the use is the refusal", () => {
    // The declaration compiles: a library states contracts its consumers'
    // builds must meet. DCE drops the never-called fn; nothing refuses.
    compileOk("#[requires(threads)]\nfn scheduled() -> i32 { 7 }\nfn main() -> i32 { 0 }", {
      features: [],
    });
  });

  it("a first-class fn use and a method value are uses (E0318)", () => {
    const fnValue = compile("#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { let f = fast; 0 }", {
      build: { features: [] },
    });
    assert.equal(fnValue.ok, false);
    assert.ok(fnValue.diagnostics.some((d) => d.code === "E0318"));
    const methodValue = compile(
      "#[requires(simd)]\nstruct W { x: i32 }\nimpl W {\n  fn n(self) -> i32 { self.x }\n}\nfn main() -> i32 { let w = W { x: 1 }; let m = w.n; 0 }",
      { build: { features: [] } },
    );
    assert.equal(methodValue.ok, false);
    assert.ok(methodValue.diagnostics.some((d) => d.code === "E0318"));
  });

  it("a constant's contract refuses at the use that inlines it", () => {
    const off = compile("#[requires(simd)]\nconst K: i32 = 5;\nfn main() -> i32 { println(\"${K}\"); 0 }", {
      build: { features: [] },
    });
    assert.equal(off.ok, false);
    assert.ok(off.diagnostics.some((d) => d.code === "E0318" && /K/.test(d.message)));
    compileOk("#[requires(simd)]\nconst K: i32 = 5;\nfn main() -> i32 { 0 }", { features: [] });
  });

  it("a type item's contract refuses at the declaration — every use would carry the capability", () => {
    const off = compile("#[requires(simd)]\nstruct Wide { n: i32 }\nfn main() -> i32 { 0 }", {
      build: { features: [] },
    });
    assert.equal(off.ok, false);
    const diag = off.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag);
    assert.match(diag.message, /struct 'Wide' states #\[requires\(simd\)\]/);
    compileOk("#[requires(simd)]\nstruct Wide { n: i32 }\nfn main() -> i32 { 0 }");
  });

  it("an extern's stated contract gates its calls and records over the kept import", () => {
    // The extern has no FnDecl node for the use sites to read — the
    // signature's own `requires` row is the contract's carrier (types.ts's
    // claim; the setter was the missing half of the wiring). A call under a
    // build that lacks the tier refuses E0318 exactly like a body
    // function's call does.
    const off = compile('#[requires(simd)]\nextern "env" fn hostScale(x: f32) -> f32;\nfn main() -> i32 { let _ = hostScale(1.0); 0 }', {
      build: { features: [] },
    });
    assert.equal(off.ok, false);
    const diag = off.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag, `expected an E0318, got: ${off.diagnostics.map((d) => d.code).join(", ")}`);
    assert.match(diag.message, /'hostScale' states #\[requires\(simd\)\]/);
    // Met: the build compiles, and the kept import's contract records into
    // the section's feature list — the program's bodies stay baseline, so
    // the recorded tier is the contract's own doing.
    const met = compileOk(
      '#[requires(simd)]\nextern "env" fn hostScale(x: f32) -> f32;\nfn main() -> i32 { let _ = hostScale(1.0); 0 }',
      { features: ["simd"] },
    );
    assert.deepEqual(readRhoAbi(met.wasm!)!.features, ["simd"]);
    // The never-called contracted extern stays defined under the lacking
    // build (the item law) and contributes no import and no feature — the
    // tree-shaking law the bodies ride.
    const dead = compileOk('#[requires(simd)]\nextern "env" fn hostScale(x: f32) -> f32;\nfn main() -> i32 { 0 }', {
      features: [],
    });
    const deadAbi = readRhoAbi(dead.wasm!)!;
    assert.deepEqual(deadAbi.features, []);
    assert.deepEqual(deadAbi.imports, []);
  });

  it("a module contract (#![requires]) refuses the file before anything type-checks", () => {
    const off = compile("#![requires(threads)]\nfn helper() -> i32 { 1 }\nfn main() -> i32 { helper() }", {
      build: { features: [] },
    });
    assert.equal(off.ok, false);
    const diag = off.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag);
    assert.match(diag.message, /this module states #!\[requires\(threads\)\]/);
    assert.match(diag.message, /add "threads" to the build's \[build\]\.features list/);
    // Met: the module compiles and records the tier.
    const met = compileOk(
      "#![requires(threads)]\nfn helper() -> i32 { 1 }\nfn main() -> i32 { helper() }",
      { features: ["threads"] },
    );
    assert.deepEqual(readRhoAbi(met.wasm!)!.features, ["threads"]);
  });

  it("a module contract naming an unknown capability reports the parse refusal once", () => {
    // The parser refused 'no-simd-ext' with its pointed E0100 and kept the
    // attribute for recovery; the contract gate judges only names the
    // vocabulary accepted, so the module form answers exactly like the item
    // form — one E0100, no E0318 twin — on the single-file path and through
    // the project driver alike. A use of the item's stated contract skips
    // the refused spelling the same way.
    const single = compile("#![requires(no-simd-ext)]\nfn main() -> i32 { 0 }");
    assert.equal(single.ok, false);
    assert.equal(single.diagnostics.length, 1, single.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(single.diagnostics[0]!.code, "E0100");
    assert.match(single.diagnostics[0]!.message, /unknown capability name 'no-simd-ext'/);
    const used = compile("#[requires(no-simd-ext)]\nfn art() -> i32 { 1 }\nfn main() -> i32 { art() }");
    assert.equal(used.ok, false);
    assert.equal(used.diagnostics.length, 1, used.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(used.diagnostics[0]!.code, "E0100");
    const { result } = compileProject('import "s";\nfn main() -> i32 { 0 }', {
      resolve: (p) => (p === "s.rho" ? "#![requires(no-simd-ext)]\npub fn make() -> i32 { 1 }" : null),
    });
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 1, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.equal(result.diagnostics[0]!.code, "E0100");
    assert.match(result.diagnostics[0]!.message, /unknown capability name 'no-simd-ext'/);
  });

  it("an imported module's contract refuses the project at the module's attribute", () => {
    const { result } = compileProject('import "s";\nfn main() -> i32 { 0 }', {
      resolve: (p) => (p === "s.rho" ? "#![requires(threads)]\npub fn make() -> i32 { 1 }" : null),
      build: { features: [] },
    });
    assert.equal(result.ok, false);
    const diag = result.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag);
    assert.match(diag.message, /this module states #!\[requires\(threads\)\]/);
    // Met under a threads build (and the tier rides the abi section).
    const met = compileProject('import "s";\nfn main() -> i32 { println("${s.make()}"); 0 }', {
      resolve: (p) => (p === "s.rho" ? "#![requires(threads)]\npub fn make() -> i32 { 1 }" : null),
      build: { features: ["threads"] },
    });
    assert.equal(met.result.ok, true, met.result.diagnostics.map((d) => d.message).join("; "));
    assert.deepEqual(readRhoAbi(met.result.wasm!)!.features, ["threads"]);
  });

  it("the E0318 use-site law holds through an import: the call names the imported fn", () => {
    const { result } = compileProject(
      'import "s";\nfn main() -> i32 { println("${s.fast()}"); 0 }',
      {
        resolve: (p) => (p === "s.rho" ? "#[requires(simd)]\npub fn fast() -> i32 { 1 }" : null),
        build: { features: [] },
      },
    );
    assert.equal(result.ok, false);
    const diag = result.diagnostics.find((d) => d.code === "E0318");
    assert.ok(diag);
    assert.match(diag.message, /s\.fast/);
    assert.match(diag.message, /#\[requires\(simd\)\]/);
  });
});

describe("capabilities: the inference and the ABI v6 recording", () => {
  it("a reachable rho_clock extern infers the clock host group; a pure module records none", () => {
    const clock = compileOk(
      'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() -> i32 { let _t = monotonicMs(); 0 }',
      { features: [] },
    );
    const abi = readRhoAbi(clock.wasm!)!;
    assert.deepEqual(abi.features, []);
    // The groups first, then the seam tier: the status main's `_start`
    // wrapper imports proc_exit, and the fixed import records its tier
    // beside the declared extern's group (the recording follows the import
    // section, wherever each import was born).
    assert.deepEqual(abi.capabilities, ["rho_clock", "wasi-streams"]);
    // The dead-extern law keeps its shape: an uncalled extern binds no
    // import, so the group stays unrecorded — the wrapper's tier alone.
    const dead = compileOk('extern "rho_clock" fn monotonicMs() -> f64;\nfn main() -> i32 { 0 }');
    assert.deepEqual(readRhoAbi(dead.wasm!)!.capabilities, ["wasi-streams"]);
    // A unit main's wrapper imports nothing at all: pure.
    const pure = compileOk("fn main() { }", { features: [] });
    assert.deepEqual(readRhoAbi(pure.wasm!)!.capabilities, []);
    assert.deepEqual(readRhoAbi(pure.wasm!)!.features, [], JSON.stringify(readRhoAbi(pure.wasm!)!.features));
  });

  it("used v128 records the simd tier first; a stated contract joins after it", () => {
    const used = compileOk(
      "fn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }\n}",
    );
    const abi = readRhoAbi(used.wasm!)!;
    assert.deepEqual(abi.features, ["simd"]);
    // The status main's wrapper tier joins after the used tier.
    assert.deepEqual(abi.capabilities, ["simd", "wasi-streams"]);
    const stated = compileOk(
      "#[requires(threads)]\nfn scheduled() -> i32 { 1 }\n\nfn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  scheduled();\n  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }\n}",
      { features: ["simd", "threads"] },
    );
    assert.deepEqual(readRhoAbi(stated.wasm!)!.features, ["simd", "threads"]);
    assert.deepEqual(readRhoAbi(stated.wasm!)!.capabilities, ["simd", "threads", "wasi-streams"]);
  });

  it("an unused stated contract on an exported fn still records its tier (the export keeps it)", () => {
    // A pub fn of the root is an export root: DCE keeps it, and the
    // contract it states must hold at instantiate exactly as a declared
    // tier does — the host probes for it by name.
    const kept = compileOk(
      "#[requires(threads)]\npub fn scheduled() -> i32 { 7 }\nfn main() -> i32 { 0 }",
      { features: [] },
    );
    assert.deepEqual(readRhoAbi(kept.wasm!)!.features, ["threads"]);
    assert.deepEqual(readRhoAbi(kept.wasm!)!.capabilities, ["threads", "wasi-streams"]);
  });

  it("the capability list stays inside the canonical vocabulary", () => {
    const abi = readRhoAbi(
      compileOk(
        'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() -> i32 { let _t = monotonicMs(); 0 }',
      ).wasm!,
    )!;
    for (const capability of abi.capabilities) {
      assert.ok(
        WASM_FEATURES.includes(capability as never) ||
        HOST_GROUP_NAMES.includes(capability as never) ||
        WASI_TIERS.includes(capability as never) ||
        BUILD_POLICY_NAMES.includes(capability as never),
        `unknown capability '${capability}' in the section`,
      );
    }
    assert.equal(RHO_ABI_MAJOR, 1, "abi 1.0: the record grammar restarts the numbering (the pre-grammar counter's 1..8 left the tree)");
    assert.equal(RHO_ABI_MINOR, 9, "abiMinor 9: the dynamic VALUE kind (code 24, the builtin dynamic type's held-opaque JavaScript value) rides beside 1.8's async face's records (the async-exports record 15 and the async-imports record 16, the Promise face's rows) beside 1.7's docs and worker-exports records — declaration polish's additions — and the extern-handle kind (code 23, the extern \"ns\" type/class declarations' opaque host-object references, the externs-from slice), riding the additions-bump-minor law beside 1.6's array-packed kind (edge 22, the packed-element array crossing OUT through), the handle kind (1.5 — code 21, the handle face's method exports, the exported-type rows' face bytes and the rho_release door, the handle face), the fn value kind (1.4 — code 20, the rho_invoke/rho_js_release specification exports and the registration law, the closures-out slice) and 1.3's link and core records");
  });

  it("the source-level inference matches the abi recording on the same source", () => {
    const src =
      'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() -> i32 {\n  let _t = monotonicMs();\n  let v = 2.0f32.f32x4Splat();\n  if v.f32x4ExtractLane(0) == 2.0 { 0 } else { 1 }\n}';
    const inferred = inferSourceCapabilities(parse(src).module, SIMD_SURFACE_METHOD_NAMES);
    assert.deepEqual(inferred.hostGroups, ["rho_clock"]);
    assert.ok(inferred.features.includes("simd"));
    const abi = readRhoAbi(compileOk(src).wasm!)!;
    assert.ok(abi.capabilities.includes("rho_clock"));
    assert.ok(abi.capabilities.includes("simd"));
  });
});

describe("capabilities: the vocabulary helpers", () => {
  it("enabledFeatures reads the list law alone; the retired simd boolean has no say", () => {
    assert.deepEqual(enabledFeatures(), ["simd"]);
    assert.deepEqual(enabledFeatures({ features: ["threads"] }), ["threads"]);
    assert.deepEqual(enabledFeatures({ features: [] }), []);
    // The retired `simd` key spelled through an untyped surface is dead
    // weight: the alias is gone (the manifest refuses it, the API's type no
    // longer carries it), so the default surface applies as if absent.
    const legacy = { simd: false } as unknown as { features?: string[] };
    assert.deepEqual(enabledFeatures(legacy), ["simd"]);
  });

  it("attributeSelects answers cfg, never requires; stacked cfgs conjunct", () => {
    assert.equal(attributeSelects({ attr: "cfg", negated: false, name: "simd" }, ["simd"]), true);
    assert.equal(attributeSelects({ attr: "cfg", negated: false, name: "simd" }, []), false);
    assert.equal(attributeSelects({ attr: "cfg", negated: true, name: "simd" }, []), true);
    assert.equal(attributeSelects({ attr: "requires", negated: false, name: "threads" }, []), true);
  });
});
