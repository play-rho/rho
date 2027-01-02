/**
 * The capability page generator: docs/capabilities.md, rendered from the
 * std tree's sources through the compiler's own capability inference — the
 * same `inferSourceCapabilities` walk `rho doc --capabilities` runs, so the
 * page, the command and the `rho_abi` section's vocabulary cannot drift.
 *
 * One row per unit (the `.rho` stems directly under `std/`), one capability
 * set per row: the stated `#[requires(...)]` tiers, the `simd` tier the
 * body's own calls infer, and the built-in `rho_*` host groups the unit's
 * extern declarations name. A unit with none is pure — it instantiates from
 * the empty import object on any baseline engine. The page is committed;
 * tools/capabilities.test.mjs regenerates it in memory and fails when
 * the file and the tree disagree — after changing a std unit, run
 *
 *   node tools/capabilities-page.mjs
 *
 * to re-render.
 *
 * THE ENGINE CROSS. The unit matrix is crossed with the engine matrix:
 * ENGINE_GRID commits the three engines this repo tests — the
 * rows docs/engine-matrix.md publishes, answered by the glue's own probe
 * bytes (tools/enginematrix.mjs re-answers the grid live on any machine) —
 * and `engineCross` derives, per engine, the units whose maximal tier set
 * the engine refuses. The committed grid cannot drift from the probes:
 * tools/capabilities.test.mjs re-answers the Node row in-process (and the
 * wasmtime row when one is on PATH) and holds these cells to the answers.
 *
 * THE PLAYGROUND MARKING. `playgroundMarking` renders the same rows into
 * the per-unit index the playground's std picker badges — the site's
 * prepare step writes it as a generated module the playground bundle
 * imports, so the page, the command and the picker answer from one
 * inference.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_POLICY_NAMES,
  HOST_GROUP_NAMES,
  WASI_TIERS,
  inferSourceCapabilities,
  parse,
  SIMD_SURFACE_METHOD_NAMES,
  WASM_FEATURES,
  hostGroupLabel,
} from "../packages/compiler/dist/src/index.js";
import { LIBRARIES, libRoot, unitNames, unitSources } from "./package-catalog.mjs";

const STD_DIR = fileURLToPath(new URL("../packages/std/src/", import.meta.url));

/**
 * The engine rows the repo tests, exactly the grid docs/engine-matrix.md
 * publishes: per engine, per probeable tier, the probe answer; the tiers
 * with no probe (the import-shaped reserved ones) spell "n/a" and the
 * engine answers at instantiate. A NO cell is what the tier law's named
 * refusal acts on — the grid is the law's data, not a defect list.
 */
export const ENGINE_GRID = [
  {
    name: "Node (in-process WebAssembly)",
    probes: {
      simd: true,
      "relaxed-simd": true,
      threads: true,
      "tail-call": true,
      "exception-handling": true,
      memory64: true,
    },
  },
  {
    name: "wasmtime (the parity sweep's reference runtime)",
    probes: {
      simd: true,
      "relaxed-simd": true,
      threads: true,
      "tail-call": true,
      // The pinned runtime answers yes: CI installs wasmtime v52.0.1 (the
      // ci.yml digest pin), and the capability test re-answers this cell
      // against the live probe whenever a wasmtime is on PATH. The floor
      // reading stays in
      // lab/results/exception-handling.json: plain wasmtime 40 refuses the
      // probe, the landscape floor is 47, and older installs still refuse —
      // which is why the panic default stays abort even with this cell yes.
      "exception-handling": true,
      memory64: true,
    },
  },
  {
    name: "Chrome / Chromium (headless, the browser legs)",
    probes: {
      simd: true,
      "relaxed-simd": true,
      threads: true,
      "tail-call": true,
      "exception-handling": true,
      memory64: true,
    },
  },
];

/** The tiers the probe table carries, in canonical order. */
const PROBEABLE = [
  "simd",
  "relaxed-simd",
  "threads",
  "tail-call",
  "exception-handling",
  "memory64",
  "js-promise-integration",
];

/**
 * The engine cross over the unit rows: per engine, the units whose maximal
 * tier set the engine's probe row does not answer, each with the missing
 * tiers. A host group never appears here — a group is the host's binding
 * business, not the engine's, and the page says so next to this list.
 */
export function engineCross(rows) {
  return ENGINE_GRID.map((engine) => {
    const refused = [];
    for (const row of rows) {
      const missing = PROBEABLE.filter(
        (tier) => row.features.includes(tier) && engine.probes[tier] !== true,
      );
      if (missing.length > 0) refused.push({ unit: row.unit, missing });
    }
    return { engine: engine.name, probes: engine.probes, refused };
  });
}

/** The std units, in sorted unit order — the page's row order. */
export function stdUnits() {
  return unitNames(STD_DIR);
}

/**
 * One unit's inferred capability row: { unit, features, hostGroups }. The
 * reading covers the whole module: a directory module's capability set is
 * the union over its files (entry first, then siblings) — one row per
 * module either way.
 */
export function unitCapabilities(unit, dir = STD_DIR) {
  const features = [];
  const hostGroups = [];
  for (const { source } of unitSources(dir, unit)) {
    const inferred = inferSourceCapabilities(parse(source).module, SIMD_SURFACE_METHOD_NAMES);
    for (const f of inferred.features) if (!features.includes(f)) features.push(f);
    for (const g of inferred.hostGroups) if (!hostGroups.includes(g)) hostGroups.push(g);
  }
  return { unit, features, hostGroups };
}

/** One @rho-libs package's unit rows, read from the package's own root. */
export function libUnitRows(lib) {
  const dir = libRoot(lib.pkg);
  return unitNames(dir).map((name) => unitCapabilities(name, dir));
}

/**
 * One matrix section: the rows in stem order under the column header the
 * page's tables share. Columns: pure (spelled when the set is empty), the
 * six wasm tiers, then the seven host groups — the canonical order both
 * `features.ts` and `capabilities.ts` write.
 */
function matrixSection(rows) {
  const tierColumns = [...WASM_FEATURES];
  const groupColumns = [...HOST_GROUP_NAMES, ...WASI_TIERS];
  const lines = [];
  lines.push(
    `| Unit | pure | ${tierColumns.concat(groupColumns.map((g) => (g.startsWith("wasi-") ? g : hostGroupLabel(g)))).join(" | ")} |`,
  );
  lines.push(
    `| --- | --- | ${tierColumns.concat(groupColumns).map(() => ":---:").join(" | ")} |`,
  );
  for (const row of rows) {
    const cells = tierColumns.map((tier) =>
      row.features.includes(tier) ? "**yes**" : "·",
    );
    const groups = groupColumns.map((group) =>
      row.hostGroups.includes(group) ? "**yes**" : "·",
    );
    const pure = row.features.length === 0 && row.hostGroups.length === 0 ? "**pure**" : "·";
    lines.push(`| \`${row.unit}\` | ${pure} | ${cells.concat(groups).join(" | ")} |`);
  }
  return lines;
}

/**
 * The build-policy names the page's section renders, in the compiler's
 * own `BUILD_POLICY_NAMES` order minus the target trio, each with the
 * place the decision comes from — the grouping the trailing paragraph
 * states. THE COUNT LAW: the count word and the grouping are derived
 * from this table, never a hardcoded number, and the render fails when
 * this table and the compiler's `BUILD_POLICY_NAMES` disagree — a
 * policy the compiler adds cannot land without this page naming it,
 * and a row here cannot outlive the vocabulary that records it.
 */
const TARGET_POLICY_NAMES = ["target-wasm", "target-browser", "target-node"];
const BUILD_POLICIES = [
  { name: "allow-leaks", from: "manifest" },
  { name: "overflow-trap", from: "manifest" },
  { name: "optional-externs", from: "source" },
  { name: "canonical-flat", from: "abi" },
  { name: "fn-values", from: "source" },
  { name: "handles", from: "source" },
  { name: "component", from: "manifest" },
  { name: "extern-handles", from: "source" },
  { name: "dynamic", from: "source" },
];

/** The phrase the trailing paragraph opens each decision group with. */
const POLICY_FROM_PHRASES = {
  manifest: "the manifest's own decisions",
  abi: "the manifest's `[abi]` table",
  source: "the source's own shape",
};

/**
 * The count spelled as far as the register needs — one through twelve —
 * beyond it the numeral, so a growing list can never render a stale word.
 */
const COUNT_WORDS = [
  "zero", "one", "two", "three", "four", "five",
  "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
];
const countWord = (n) => COUNT_WORDS[n] ?? String(n);

/**
 * Greedy word wrap at the page's hand-set measure, for the paragraphs
 * the count law derives (a derived sentence cannot be hand-wrapped).
 */
function wrapped(text, width = 78) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/**
 * The count law's own check: the page's policy rows must be exactly the
 * compiler's non-target `BUILD_POLICY_NAMES`, in its order. A mismatch
 * is a named error at render time — the page cannot state a count the
 * vocabulary does not carry, nor silently drop one it does.
 */
function assertPolicyTableMatchesCompiler() {
  const page = BUILD_POLICIES.map((p) => p.name);
  const compiler = BUILD_POLICY_NAMES.filter((n) => !TARGET_POLICY_NAMES.includes(n));
  if (page.join("|") !== compiler.join("|")) {
    throw new Error(
      `tools/capabilities-page.mjs's BUILD_POLICIES (${page.length}: ${page.join(", ")}) ` +
        `disagrees with the compiler's BUILD_POLICY_NAMES (${compiler.length}: ` +
        `${compiler.join(", ")}) — add the policy's row and its bullet together`,
    );
  }
}

/**
 * The whole page as one markdown string, deterministic in stem order: the
 * std matrix first, then the @rho-libs packages' rows under their package
 * headings — every library unit of the packages law, each marked as
 * outside the browser playground (the playground serves @play-rho/std
 * only; its std picker never lists a unit these rows carry).
 */
export function renderCapabilitiesPage(units = stdUnits()) {
  assertPolicyTableMatchesCompiler();
  const rows = units.map((unit) => unitCapabilities(unit));
  const cross = engineCross(rows);
  const lines = [];
  lines.push("# The capability matrix");
  lines.push("");
  lines.push("What each std unit needs, inferred from its parsed body by the");
  lines.push("compiler's own walk (`inferSourceCapabilities`, the same one");
  lines.push("`rho doc --capabilities` runs): the wasm feature tiers the unit states");
  lines.push("with `#[requires(...)]` or uses (the `V128` type, a SIMD builtin call),");
  lines.push("and the built-in host groups (`rho_*` import namespaces) its `extern`");
  lines.push("declarations read. A unit with none is **pure**: it instantiates from");
  lines.push("the empty import object on any baseline engine. The matrix is the");
  lines.push("source-level maximal reading; a build's `[build].features` list picks");
  lines.push("which cfg'd bodies compile, and the compiled module's `rho_abi` section");
  lines.push("records the build-shaped union (the section's capabilities record, kind 3).");
  lines.push("");
  lines.push("Regenerate with `node tools/capabilities-page.mjs` after changing a std");
  lines.push("unit — `tools/capabilities.test.mjs` fails when this file and the");
  lines.push("tree disagree, so the page cannot drift from the sources.");
  lines.push("");
  lines.push(...matrixSection(rows));
  lines.push("");
  lines.push("## The @rho-libs packages");
  lines.push("");
  lines.push("The library packages beyond std — installed only when a program needs");
  lines.push("them, each versioned with the toolchain (`spec/versions.md`) — carry");
  lines.push("units under the same inference. The import spells the dependency key");
  lines.push('(`import "graphics/image";`); the capability reading is the unit\'s own');
  lines.push("source, exactly as above. **None of these units ride the browser");
  lines.push("playground** — it serves @play-rho/std only — so a program that needs");
  lines.push("one compiles with the toolchain's CLI or any manifest project");
  lines.push("declaring the package.");
  lines.push("");
  for (const lib of LIBRARIES) {
    lines.push(`### @rho-libs/${lib.pkg}`);
    lines.push("");
    lines.push(...matrixSection(libUnitRows(lib)));
    lines.push("");
  }
  lines.push("## The columns");
  lines.push("");
  lines.push(
    "- **pure** — no capability recorded: the unit instantiates from the empty import object. The capability test pins it: every unit marked pure here compiles under `features = []` and instantiates from `{}`.",
  );
  lines.push(
    "- The wasm tiers (`simd`, the opt-in `threads` and `tail-call` tiers, and the reserved `relaxed-simd`, `memory64`, `js-promise-integration`) are the build's `[build].features` vocabulary — `features.ts` carries the tier table and the per-engine probes (`tail-call`'s codegen — the emitter's `return_call` at the lowered direct tail shapes — records the tier only when a byte went out, like simd's v128 mark). The tables' `exception-handling` column is the panic mode's tier: its switch is `[build] panic = \"unwind\"`, not the features list, and the recording is per-byte like tail-call's — an abort build emits no EH byte and records nothing, an unwind build records the tier so every glue probes before instantiate and refuses by name (the engine floors live in `lab/results/exception-handling.json`; until every target engine measures clean the default panic mode stays abort). A pure-marked unit whose body is one cfg'd arm throughout (std/atomic) still loads pure — the threads requirement is the build's selection rule, named at every dropped use.",
  );
  lines.push(
    "- The host groups (`clock`, `canvas`, `audio`, `serial`, `webcodecs`, `webgl`, `webgpu`, `crypto`, `console`, `stream`, `env`, `debug`) are the built-in `rho_*` import namespaces: a host that cannot bind one refuses the module at instantiate, naming the group. The host-bound units — std's system services and the @rho-libs modules that name a group — say which; every other unit reads none.",
    "- The WASI seam tiers (`wasi-streams`, `wasi-fs`) are preview1's two function sets declared in exactly two std units — fd 0/1/2 (`fd_read`, `fd_write`) in std/stream, the `path_*` file functions and the remaining `fd_*` in std/fs — the host surface the manifest's `[host] wasi` tiers name (`none | streams | fs | full`; absent is `full`). The setting is enforced, not advisory: the print family and `readLine` refuse under `none` at their call sites, a status-returning `main` refuses (its `_start` wrapper imports `proc_exit`; a unit main imports nothing), and an extern declaration whose tier the setting withholds refuses at the declaration (E0320, each naming the setting) — a `none` build instantiates from the empty import object. Hosts bind them per tier: wasmtime natively (a preopen is the fs tier's root), `rho run` over the process's stdio and working directory, the browser shims per page. A host binding neither function of the fs tier refuses the module at instantiate with `RhoFsUnavailable` — the named refusal names the module's fs functions and the fix (bind a shim over `wasi_snapshot_preview1`) — so an fs-tier program under a host with no file system fails with its reason, never a bare missing-import trap; the shared loader (`@play-rho/runtime`'s `instantiateModule`) applies the same gate. The recording follows the imports, not the setting: print's `fd_write` alone records `wasi-streams`, a std/fs call records both tiers, a `none` build records none.",
  );
  lines.push(
    "- Conditional compilation is the vocabulary's selection rule: `#[cfg(tier)]` / `#[cfg(not(tier))]` mark an item as one variant of its name (the build compiles exactly the selected variants; a use of a dropped name is the ordinary undefined-name error naming the variant), `#[requires(tier)]` states a function's own contract (E0318, `feature-disabled`, at the use under a build without the tier), and `#![requires(tier)]` states a module's. The same rule selects by the build's TARGET: `#[cfg(target(browser))]` / `#[cfg(target(node))]` / `#[cfg(target(wasm))]` (and the `not` twins) select by the manifest's `[host].target`, with the fallback rule — a target-armed name keeps an arm under the build's target or the build refuses by name (E0321, `target-arm-coverage`). The worked examples are graphics/image's YUV chain cores (`yuvChainInto`, `rgbChainInto`) and nn's kernels — the accelerated arm under `#[cfg(simd)]`, the bit-identical baseline under `#[cfg(not(simd))]`, every pair checked under both builds (the image row copies moved behind `@rho-libs/kernels`' byte-window primitives, so their wrappers carry no pair of their own).",
  );
  lines.push("");
  lines.push("## The build policies");
  lines.push("");
  lines.push("The section's capability list also carries the *build-policy names* —");
  lines.push("not needs but decisions stated about the build itself, appended after");
  lines.push(`the host groups — ${countWord(BUILD_POLICIES.length)} exist today:`);
  lines.push("");
  lines.push("- `allow-leaks` — the build opted out of the hosts' exit-time");
  lines.push("  live-objects check (`[build] allow-leaks = true`); a conforming host");
  lines.push("  reads the record and skips the check.");
  lines.push("- `overflow-trap` — a release build turned the i32/i64 `+`/`-`/`*`");
  lines.push('  overflow checks on (`[build] overflow = "trap"`); the record is what');
  lines.push("  the bench records read.");
  lines.push("- `optional-externs` — the module carries at least one kept");
  lines.push('  `extern "ns" optional fn ...;` (the protocol, spec/abi.md chapter 8): it');
  lines.push("  instantiates on a host that binds none of the group, dispatches a");
  lines.push("  bound pair through the module's exported `rho_optional` funcref");
  lines.push("  table, and a call to an unbound slot traps with a record naming the");
  lines.push("  extern — the program's own `externBound(ns, name)` probe takes the");
  lines.push("  rho fallback instead. A host reading the capability list knows the");
  lines.push("  module tolerates the group's absence before it instantiates.");
  lines.push('- `canonical-flat` — the manifest spelled `[abi] canonical = "flat"`');
  lines.push("  (the boundary wire, spec/abi.md chapter 5): every flat-eligible");
  lines.push("  composite crossing an export's signature rides the flat wire — one");
  lines.push("  wasm value per slot — with the module's own entry validating tags,");
  lines.push("  ranges and rich parameters' spans in wasm before the body runs. The");
  lines.push("  export rows still describe the shapes; this name is what says the");
  lines.push("  wire is their flat expansion. A host that does not implement the");
  lines.push("  flat wire refuses a module carrying the name — calling the flat");
  lines.push("  wire with the heap convention corrupts the crossing.");
  lines.push("- `fn-values` — the boundary carries an `fn` value (the closures-out");
  lines.push("  crossing, spec/abi.md chapter 5): a signature hands the host a");
  lines.push("  callable built over the module's own `rho_invoke` export, and the");
  lines.push("  module-side registration table keeps the closure's environment");
  lines.push("  alive until the host releases it through `rho_js_release` — whose");
  lines.push("  answer is the table's remaining entries, the pin a test reads. The");
  lines.push("  module also carries the boundary region (the invoke area, the");
  lines.push("  entry-context save stack, the registration table), and its entries");
  lines.push("  save and restore the frame budget per entry depth (chapter 3's");
  lines.push("  entry contract).");
  lines.push("- `handles` — the handle face is present (the handle kind, spec/abi.md");
  lines.push("  chapter 5): an exported struct's instances cross as live pointers the");
  lines.push("  host class holds across calls — the type's `pub` inherent methods are");
  lines.push("  the boundary's method exports (`Type.method`, the exported-type");
  lines.push("  rows' method table), and the module carries the `rho_release(ptr)`");
  lines.push("  export, the one-release spelling the class's `dispose()` /");
  lines.push("  `[Symbol.dispose]()` and the finalizer fallback drive. A handle");
  lines.push("  parameter is answered with the class's own live instance and checked");
  lines.push("  against it; a handle result wraps, never copies.");
  lines.push('- `component` — the component face is on (`rho build --component`, or');
  lines.push("  `[build] component = true`): the module's exports speak the canonical");
  lines.push("  ABI the component model embeds — flattened parameters, one flat word");
  lines.push("  or a layout-area pointer per result — with `cabi_realloc` exported");
  lines.push("  beside the API and a `cabi_post_return_<name>` cleanup function per");
  lines.push("  area result. The build's WIT world (the `#[export]` surface as");
  lines.push("  interface functions) is what a wasmtime-class host binds; the JS");
  lines.push("  glue's function names are absent from this build, and a host");
  lines.push("  speaking the heap convention to these exports corrupts the");
  lines.push("  crossings.");
  lines.push("- `extern-handles` — an `extern \"ns\" type/class` declaration's value");
  lines.push("  crosses a signature (the opaque-handle contract, spec/abi.md chapter");
  lines.push("  5): the module holds the host's object as a");
  lines.push("  `[RC header][namespace][id]` record, its member calls go through the");
  lines.push("  `rho_extern_<ns>` functions the host binding implements, and the record's");
  lines.push("  last drop fires the `rho.js_release(id)` import — one release per");
  lines.push("  object death, so the host's table stays bounded (the count the release");
  lines.push("  answers is the table's live entries).");

  lines.push("- `dynamic` — the bare `dynamic` type name appears in a signature");
  lines.push("  (JavaScript values held opaque, spec/abi.md chapter 5): a");
  lines.push("  JavaScript value crosses as a `[RC header][namespace][id]` record over");
  lines.push("  the extern handles' own object table and release rule, the module");
  lines.push("  drives it through the synthesized `rho_extern_js` functions (`get`,");
  lines.push("  `has`, `index`, `set`, `call`, the JSON form's `json`, the `for`");
  lines.push("  walk's `iter`/`next`/`doneOf`, and the leaf conversion `as` — one");
  lines.push("  function per boundary leaf; the runtime's own bridge, never a user");
  lines.push("  binding), and the shell's last drop fires the same");
  lines.push("  `rho.js_release(id)` import. The bridge keeps the value opaque: a");
  lines.push("  composite is never on the surface — the `as?` cast converts a");
  lines.push("  boundary leaf through `Result[T, JsError]`, every other spelling");
  lines.push("  refuses.");
  lines.push("");
  lines.push('- `target-wasm` / `target-browser` / `target-node` — the manifest named');
  lines.push("  the build target (`[host] target = \"browser\"`), and the");
  lines.push("  conditional-compilation grammar's `#[cfg(target(…))]` arms were");
  lines.push("  selected against it: this is the record of WHICH ARM BUILT, read");
  lines.push("  straight off the section (the selection rule above; the");
  lines.push("  conditional-compilation rules are spec/reference/modules.md's");
  lines.push("  conditional compilation section). The");
  lines.push("  default target (`wasm`) records nothing — a build that names no");
  lines.push("  `[host].target` stays byte-identical to the shape before the");
  lines.push("  vocabulary existed.");
  lines.push("");
  lines.push("Which of them a build states is who decides it — every policy in the");
  lines.push("list above, none left out. The groups, derived from the same table");
  lines.push("that counted them:");
  lines.push("");
  for (const from of ["manifest", "abi", "source"]) {
    const names = BUILD_POLICIES.filter((p) => p.from === from).map((p) => `\`${p.name}\``);
    const bullet = wrapped(`- ${POLICY_FROM_PHRASES[from]} — ${names.join(", ")}.`);
    lines.push(bullet[0]);
    for (const line of bullet.slice(1)) lines.push(`  ${line}`);
  }
  const target = wrapped(
    `- the manifest's \`[host]\` table — ` +
      `${TARGET_POLICY_NAMES.map((n) => `\`${n}\``).join(", ")}, the record of which ` +
      "cfg(target(…)) arm built (above).",
  );
  lines.push(target[0]);
  for (const line of target.slice(1)) lines.push(`  ${line}`);
  lines.push("  The section records all of them so every host that runs the module sees");
  lines.push("  them — which checks it may skip, which wire it must speak, and which");
  lines.push("  arm of every target group compiled.");
  lines.push("");
  lines.push("## The engines");
  lines.push("");
  lines.push("The matrix above is crossed with [the engine matrix](engine-matrix.md)");
  lines.push("(which owns the tier grid and its probe rules): an engine runs a unit");
  lines.push("when its probe row answers yes to every tier the unit's maximal set");
  lines.push("names — a tier it refuses is a named refusal at validate or");
  lines.push("instantiate, never a bare compile error. The host groups are not the");
  lines.push("engine's half of the answer: an engine never binds a group, the host");
  lines.push("around it does (`rho run` and the site's run paths bind the built-in");
  lines.push("groups, crypto where the platform carries it; `instantiateRho` binds");
  lines.push("what the caller passes). The grid below is the probes' own answers");
  lines.push("for the engines this repo tests — `tools/capabilities.test.mjs` holds");
  lines.push("these cells to the live Node probes (and the wasmtime row when one is");
  lines.push("on PATH), and `node tools/enginematrix.mjs` re-answers the grid on any");
  lines.push("machine.");
  lines.push("");
  lines.push(
    `| Engine | ${PROBEABLE.join(" | ")} |`,
  );
  lines.push(
    `| --- | ${PROBEABLE.map(() => ":---:").join(" | ")} |`,
  );
  for (const row of cross) {
    const cells = PROBEABLE.map((tier) =>
      row.probes[tier] === true ? "yes" : row.probes[tier] === false ? "NO" : "n/a — no probe",
    );
    lines.push(`| ${row.engine} | ${cells.join(" | ")} |`);
  }
  lines.push("");
  for (const row of cross) {
    if (row.refused.length === 0) {
      lines.push(
        `- **${row.engine}** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).`,
      );
    } else {
      lines.push(
        `- **${row.engine}** — refuses by tier: ${row.refused.map((r) => `\`${r.unit}\` (needs ${r.missing.join(", ")})`).join(", ")}; every other unit in the matrix runs.`,
      );
    }
  }
  lines.push("");
  lines.push("The playground page reads the same rows: its build step renders this");
  lines.push("inference over the tree into a per-unit index (the browser row above");
  lines.push("crossed with the playground's own host-group binding set), and the std");
  lines.push("picker badges every unit the browser playground cannot run with the");
  lines.push("capability it names here.");
  lines.push("");
  return lines.join("\n");
}

/** Write the page to docs/capabilities.md. */
export function writeCapabilitiesPage() {
  const page = renderCapabilitiesPage();
  const target = fileURLToPath(new URL("../docs/capabilities.md", import.meta.url));
  writeFileSync(target, page, "utf8");
  return { target, bytes: Buffer.byteLength(page, "utf8") };
}

/**
 * THE PLAYGROUND MARKING. The per-unit answer the playground's std picker
 * renders: for each unit row, the capabilities a run in the browser
 * playground lacks — the wasm tiers the engine grid's browser row refuses
 * (the same walk `engineCross` applies, read off `browserProbes`) plus the
 * built-in host groups outside `boundGroups`, the set the playground's run
 * path binds (`@play-rho/playground/core`'s BOUND_HOST_GROUPS). The labels
 * are the page's own column vocabulary — the tier names, and the host
 * groups through `hostGroupLabel` — so a unit's badge names the same word
 * this page's column carries. An empty list is the runnable-here answer:
 * every tier the unit names probes yes and every group it reads is bound.
 *
 * The site's prepare step renders this over the std tree into
 * `app/data/generated/std-capabilities.ts`, the module the playground
 * bundle imports; `tools/capabilities.test.mjs` pins the content law and
 * the generated file's freshness.
 */
export function playgroundMarking(rows, browserProbes, boundGroups) {
  const bound = new Set(boundGroups);
  const marking = {};
  for (const row of rows) {
    const tiers = PROBEABLE.filter(
      (tier) => row.features.includes(tier) && browserProbes[tier] !== true,
    );
    const groups = row.hostGroups
      .filter((group) => !bound.has(group))
      .map((group) => hostGroupLabel(group));
    marking[row.unit] = [...tiers, ...groups];
  }
  return marking;
}

// CLI entry: node tools/capabilities-page.mjs
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { target, bytes } = writeCapabilitiesPage();
  console.log(`wrote ${target} (${bytes} bytes)`);
}
