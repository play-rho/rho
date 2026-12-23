// The path-alias and target-selection claims: the dotted `use` binding
// resolving a three-deep module path to a short alias (qualified uses and
// consts through it, the plain form binding the last segment, a use of a
// directory module's entry, the alias riding a target arm), and the
// `cfg(target(…))` selection law — the build's target picking one arm of a
// pair, the complement arms covering the targets the program does not arm,
// and the fallback refusal (E0239) naming the arms, the build's target and
// the two fixes. A use rides the same resolution machinery as the quoted
// import, so the alias participates in the module law end to end.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order. "TARGET-RUN" marks a
// probe compiled under wantRet.target; "USE-PROJECT" marks the multi-file
// probes (wantRet.files keys the candidate file paths).

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")
// select the specialized passes the runner in tools/claimcheck.mjs carries.

const aliasFiles = {
  "main.rho":
    'use stage.linalg.transform as xf;\n\nfn main() -> i32 {\n  let doubled = xf.compose(5);\n  println("compose(5) = ${doubled} scale ${xf.SCALE}");\n  doubled + xf.SCALE\n}\n',
  "stage/linalg/transform.rho":
    "pub const SCALE: i32 = 2;\n\npub fn compose(x: i32) -> i32 {\n  x * SCALE + 1\n}\n",
};

const dirUnitFiles = {
  "main.rho":
    'use stage.paint as paint;\n\nfn main() -> i32 {\n  println("mixed: ${paint.mix(3, 4)}");\n  paint.mix(1, 1)\n}\n',
  "stage/paint/mod.rho":
    "pub fn mix(r: i32, b: i32) -> i32 {\n  blend(r, b)\n}\n\nfn blend(r: i32, b: i32) -> i32 {\n  r * 10 + b\n}\n",
};

export const aliastgt = [
  // The dotted binding: a three-deep path, aliased, used qualified.
  ["usetgt/alias-three-deep",
    "",
    "USE-PROJECT",
    { files: aliasFiles, want: 13, out: "compose(5) = 11 scale 2\n" }],
  // The plain form binds the path's last segment.
  ["usetgt/plain-form-binds-stem",
    "",
    "USE-PROJECT",
    { files: {
      ...aliasFiles,
      // The plain form's own root, spread after so it wins the key.
      "main.rho": "use stage.linalg.transform;\n\nfn main() -> i32 {\n  transform.compose(1)\n}\n",
    }, want: 3 }],
  // A directory module's entry binds through the dotted spelling too, and
  // the entry's private helpers resolve inside it.
  ["usetgt/directory-module",
    "",
    "USE-PROJECT",
    { files: dirUnitFiles, want: 11, out: "mixed: 34\n" }],
  // The alias is file-local: the imported sibling binds the same path under
  // its own name and the root qualifies both.
  ["usetgt/alias-file-local",
    "",
    "USE-PROJECT",
    { files: {
      "main.rho":
        'use stage.linalg.transform as xf;\nimport "helper" as h;\n\nfn main() -> i32 {\n  xf.compose(h.twice(2))\n}\n',
      "stage/linalg/transform.rho": "pub const SCALE: i32 = 2;\n\npub fn compose(x: i32) -> i32 {\n  x * SCALE\n}\n",
      "helper.rho": "use stage.linalg.transform as t;\n\npub fn twice(x: i32) -> i32 {\n  t.compose(x) * 2\n}\n",
    }, want: 16 }],
  // The target arms: the build's target picks the arm that runs.
  ["cfgt/node-arm-under-node",
    "",
    "TARGET-RUN",
    { target: "node",
      want: 7,
      src: "#[cfg(target(node))]\nfn readConfig() -> i32 { 7 }\n\n#[cfg(not(target(node)))]\nfn readConfig() -> i32 { 3 }\n\nfn main() -> i32 { readConfig() }\n" }],
  ["cfgt/complement-arm-under-default",
    'fn readConfig() -> i32 {\n  3\n}\n\nfn probeComplement() -> i32 {\n  0\n}\n\nfn main() -> i32 {\n  readConfig()\n}\n',
    "", 3],
  ["cfgt/browser-arm-under-browser",
    "",
    "TARGET-RUN",
    { target: "browser",
      want: 41,
      src: "#[cfg(target(browser))]\nfn pick() -> i32 { 41 }\n\n#[cfg(not(target(browser)))]\nfn pick() -> i32 { 4 }\n\nfn main() -> i32 { pick() }\n" }],
  ["cfgt/wasm-arm-under-wasm",
    "",
    "TARGET-RUN",
    { target: "wasm",
      want: 5,
      src: "#[cfg(target(wasm))]\nfn pick() -> i32 { 5 }\n\n#[cfg(target(browser))]\nfn pick() -> i32 { 50 }\n\n#[cfg(target(node))]\nfn pick() -> i32 { 500 }\n\nfn main() -> i32 { pick() }\n" }],
  // A use riding a target arm: the binding itself selects with the build.
  ["cfgt/aliased-use-target-arm",
    "",
    "USE-PROJECT",
    { target: "node",
      want: 8,
      files: {
        "main.rho":
          '#[cfg(target(node))]\nuse stage.linalg.transform as xf;\n\nfn main() -> i32 {\n  xf.compose(4)\n}\n',
        "stage/linalg/transform.rho": "pub const SCALE: i32 = 2;\n\npub fn compose(x: i32) -> i32 {\n  x * SCALE\n}\n",
      } }],
  // The fallback law: arms with no survivor under the build's target refuse
  // by name, spelling the arms and the target.
  ["cfgt/no-arm-refuses-by-name",
    "#[cfg(target(browser))]\nfn readConfig() -> i32 { 1 }\n\n#[cfg(target(node))]\nfn readConfig() -> i32 { 2 }\n\nfn main() -> i32 { readConfig() }\n",
    "DIAG",
    { message: "no arm of 'readConfig' survives this build" }],
  // An unconditional fallback closes the group for the target no arm serves.
  ["cfgt/fallback-closes-the-group",
    "#[cfg(target(browser))]\nfn readConfig() -> i32 { 1 }\n\nfn readConfig() -> i32 { 9 }\n\nfn main() -> i32 { readConfig() }\n",
    "", 9],
];
