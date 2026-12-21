// showcase/mathpaper — the LaTeX-math-subset typesetter, tested through
// the REAL pipeline the way the std units are: every driver here is
// compiled as a multi-file project (the showcase sources plus std) and
// run in wasm, and this file pins the exact stdout. The pins:
//   - tests/pipeline_api.rho  — 22 golden formulas parse and lay out,
//     10 malformed sources refuse at the documented character offsets,
//     the layout laws (fraction stack, script scale/shift, radical box,
//     bbox containment, the TeX spacing table incl. binary demotion)
//     hold numerically, and the golden SVGs' lengths + CRC-32s match.
//   - tests/golden_svg.rho    — one formula's SVG pinned BYTE FOR BYTE
//     (the diff-able artifact: a change in glyph design, metrics,
//     spacing or the emitter shows up as a diff in this pin).
//   - main.rho                — the demo entry runs end to end.
//   - every command the parser accepts has a glyph that lays out (the
//     font-coverage walk compiles the inventory into a driver).
// Plus the repo laws: every showcase .rho file is formatter-clean, the
// compile is deterministic (two compiles, one wasm), and every run ends
// with zero live heap objects.
import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  format,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const mpDir = join(root, "showcase", "mathpaper");
const testsDir = join(mpDir, "tests");
const stdDir = join(root, "std");

/**
 * Compile + run one showcase driver through the real pipeline. The
 * scopes register std and the showcase module root exactly the way the
 * CLI's host law does (the loader walks the candidates, the resolver
 * just reads the paths it is given).
 */
async function runDriver(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    scopes: [
      {
        dir: dirname(entryPath),
        dependencies: [
          ...repoDependencyTable(),
          { name: "mp", root: mpDir },
        ],
      },
    ],
    resolve: (p, importingFile) => {
      const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
      try {
        return readFileSync(target, "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
  );
  const ret = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return { ret, stdout: stdout.text, wasm: project.result.wasm };
}

function driver(name) {
  return join(testsDir, name);
}

// ---------------------------------------------------------------- pins --

const PIPELINE_OUT = 'g00 ok nodes=2 asc=0.48 desc=0.0 wid=0.5420480000000001\ng01 ok nodes=4 asc=0.97 desc=0.0 wid=0.9520480000000001\ng02 ok nodes=4 asc=0.48 desc=0.534 wid=0.8413164000000002\ng03 ok nodes=10 asc=0.984 desc=0.59 wid=1.9647608444444447\ng04 ok nodes=4 asc=0.72 desc=0.0 wid=2.0536691429981024\ng05 ok nodes=4 asc=0.72 desc=0.0 wid=2.0536691429981024\ng06 ok nodes=6 asc=0.8625 desc=0.6024999999999999 wid=0.7671766985536581\ng07 ok nodes=10 asc=1.1025 desc=0.6024999999999999 wid=2.316041217085017\ng08 ok nodes=4 asc=0.605 desc=0.05 wid=1.042048\ng09 ok nodes=10 asc=1.095 desc=0.25 wid=3.3685404444444447\ng10 ok nodes=18 asc=1.7675 desc=0.5824999999999999 wid=6.243815058636778\ng11 ok nodes=4 asc=0.72 desc=0.04000000000000001 wid=1.44\ng12 ok nodes=4 asc=0.7 desc=0.0 wid=1.8300000000000003\ng13 ok nodes=7 asc=0.9688443344013271 desc=0.0 wid=3.354948328196128\ng14 ok nodes=10 asc=0.9119467667297145 desc=0.0 wid=4.204978374236306\ng15 ok nodes=12 asc=1.1099999999999999 desc=0.0 wid=6.811421356237309\ng16 ok nodes=15 asc=1.0025 desc=0.5875062532608285 wid=6.177814933333333\ng17 ok nodes=12 asc=1.2075 desc=0.6893 wid=4.358645777777778\ng18 ok nodes=17 asc=0.97 desc=0.59 wid=7.206894789665427\ng19 ok nodes=8 asc=0.72 desc=0.59 wid=4.6485404444444445\ng20 ok nodes=6 asc=0.72 desc=0.0 wid=3.3616383600831194\ng21 ok nodes=6 asc=0.7 desc=0.05 wid=7.197578594223056\ne00 expected \'{\' after \\frac @8\ne01 second superscript on the same base @3\ne02 expected \'}\' @2\ne03 unknown command \'foo\' @1\ne04 unexpected character \'~\' @2\ne05 expected an argument after \\sqrt @5\ne06 expected an argument @2\ne07 unexpected \'}\' @0\ne08 expected command name @2\ne09 second subscript on the same base @3\nF1 true\nF2 true\nF3 true\nS+ true\nS- true\nSS true\nQ true true\nB01 true\nB02 true\nB03 true\nB04 true\nSP1 true\nSP2 true\nSP3 true\nSP4 true\nSVG1 len=1222 crc32=41703d12\nSVG2 len=2918 crc32=12e15237\n';

const GOLDEN_SVG_OUT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 359.49 120.88" width="359.49" height="120.88" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"><g><path d="M21.00 108.88L35.88 38.88"/><path d="M35.88 38.88L76.88 38.88"/><path d="M28.65 72.88L61.65 72.88"/><path d="M21.00 108.88L62.00 108.88"/></g><g><path d="M117.66 89.88L155.66 89.88"/><path d="M117.66 77.88L155.66 77.88"/></g><g><path d="M198.44 108.88L208.64 60.88"/><path d="M203.97 82.88L207.28 76.16L210.79 70.66L214.47 66.38L218.34 63.33L222.40 61.50L226.64 60.88L226.64 60.88L216.44 108.88L221.97 82.88L225.28 76.16L228.79 70.66L232.47 66.38L236.34 63.33L240.40 61.50L244.64 60.88L244.64 60.88L234.44 108.88"/></g><g><path d="M299.49 67.91L295.67 63.72L290.65 61.35L284.86 61.00L278.81 62.71L273.00 66.33L267.95 71.55L264.09 77.92L261.74 84.88L261.12 91.85L262.28 98.22L265.11 103.44L269.38 107.06L274.71 108.77L280.64 108.42L286.67 106.05L292.28 101.85"/></g><g><path d="M316.47 18.30L318.70 15.69L321.59 13.69L324.97 12.43L328.59 12.00L332.22 12.43L335.59 13.69L338.49 15.69L340.72 18.30L342.12 21.34L342.59 24.60L342.12 27.86L340.72 30.90L340.70 28.94L315.99 61.00L315.99 61.00L341.19 61.00"/></g></svg>\n';


// ------------------------------------------------------- formatter law --

describe("showcase/mathpaper sources are formatter-clean", () => {
  it("every .rho file under showcase/mathpaper is in canonical format", () => {
    const files = [];
    for (const f of readdirSync(mpDir)) {
      const p = join(mpDir, f);
      if (f.endsWith(".rho") && statSync(p).isFile()) files.push(p);
    }
    for (const f of readdirSync(testsDir)) {
      if (f.endsWith(".rho")) files.push(join(testsDir, f));
    }
    assert.ok(files.length >= 8, "expected the five modules plus the drivers");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.equal(format(src), src, `${f} is not formatter-clean`);
    }
  });
});

// ------------------------------------------------------- the pipeline --

describe("showcase/mathpaper pipeline", () => {
  it("golden parses, positioned refusals and the layout laws pin exactly", async () => {
    const r = await runDriver(readFileSync(driver("pipeline_api.rho"), "utf8"), driver("pipeline_api.rho"));
    assert.equal(r.ret, 0, "the law driver must pass");
    assert.equal(r.stdout, PIPELINE_OUT);
  });

  it("the golden SVG is byte-stable and honest (paths, not text)", async () => {
    const r = await runDriver(readFileSync(driver("golden_svg.rho"), "utf8"), driver("golden_svg.rho"));
    assert.equal(r.ret, 0);
    assert.equal(r.stdout, GOLDEN_SVG_OUT);
    // Honest SVG: the root element, stroke-only style, no <text>.
    assert.ok(r.stdout.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), "the golden snippet must be a standalone svg");
    assert.ok(!r.stdout.includes("<text"), "the typesetter must never emit <text>");
  });

  it("compiling the showcase twice produces the same wasm (determinism)", async () => {
    const src = readFileSync(driver("golden_svg.rho"), "utf8");
    const a = compileProject(src, {
      path: driver("golden_svg.rho"),
      scopes: [
        {
          dir: testsDir,
          dependencies: [
            { name: "std", root: stdDir },
            { name: "mp", root: mpDir },
          ],
        },
      ],
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
    });
    const b = compileProject(src, {
      path: driver("golden_svg.rho"),
      scopes: [
        {
          dir: testsDir,
          dependencies: [
            { name: "std", root: stdDir },
            { name: "mp", root: mpDir },
          ],
        },
      ],
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(a.result.ok, true);
    assert.equal(b.result.ok, true);
    assert.deepEqual(b.result.wasm, a.result.wasm, "two compiles of the same project must agree byte for byte");
  });

  it("the demo entry runs six formulas end to end", async () => {
    const r = await runDriver(readFileSync(join(mpDir, "main.rho"), "utf8"), join(mpDir, "main.rho"));
    assert.equal(r.ret, 0);
    assert.equal(r.stdout.split("\n").filter((l) => l.startsWith("REFUSED")).length, 0, "no formula may be refused in the demo");
    assert.ok(r.stdout.endsWith("mathpaper: 6/6 formulas through parse -> layout -> svg\n"), r.stdout.split("\n").slice(-2).join("|"));
  });
});

// ---------------------------------------------------- font coverage --

// The whole vocabulary THE SUBSET accepts, as the parseable sources the
// coverage driver feeds the pipeline (the parser's own inventory: 52
// latin letters, 10 digits, 21 greek, the literal and command operators,
// brackets, punctuation and the 6 function names).
const VOCAB = [
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  ..."0123456789",
  "+", "-", "=", "<", ">", "(", ")", "[", "]", ",", ".",
  "\\cdot", "\\times", "\\pm", "\\leq", "\\geq", "\\neq", "\\approx", "\\to", "\\infty",
  "\\alpha", "\\beta", "\\gamma", "\\delta", "\\epsilon", "\\theta", "\\lambda",
  "\\mu", "\\pi", "\\rho", "\\sigma", "\\phi", "\\omega",
  "\\Gamma", "\\Delta", "\\Theta", "\\Lambda", "\\Sigma", "\\Pi", "\\Phi", "\\Omega",
  "\\sin", "\\cos", "\\tan", "\\log", "\\lim", "\\exp",
];
const INVENTORY = VOCAB.map((s) => JSON.stringify(s)).join(", ");

describe("showcase/mathpaper font coverage", () => {
  it("every command the parser accepts lays out with real ink", async () => {
    const src = `
import "mp/glyphs";
import "mp/parse";
import "mp/layout";

// Parse one vocabulary item, lay it out, and report whether real ink
// came out (a box of positive width).
fn check(f: glyphs.Font, src: string) -> string {
  match parse.parse(src) {
    Result.Ok(n) => {
      let l = layout.lay(f, n, 1.0);
      if l.wid > 0.0 {
        "ok"
      } else {
        "DEAD"
      }
    },
    Result.Err(_) => {
      "REFUSED"
    },
  }
}

fn main() -> i32 {
  let f = glyphs.fontNew();
  let cases: Array[string] = [{{CASES}}];
  let mut bad = 0;
  for c in cases {
    let verdict = check(f, c);
    if verdict != "ok" {
      println(verdict + " <<" + c + ">>");
      bad += 1;
    }
  }
  println("coverage " + "\${cases.len() - bad}" + "/" + "\${cases.len()}");
  0
}
`.replace("{{CASES}}", INVENTORY);
    const file = driver("coverage_gen.rho");
    const r = await runDriver(src, file);
    assert.equal(r.ret, 0);
    const lines = r.stdout.split("\n").filter((l) => l !== "" && !l.startsWith("coverage"));
    assert.deepEqual(lines, [], `every vocabulary item must lay out; broken: ${lines.join("; ")}`);
    assert.equal(r.stdout.split("\n").filter((l) => l.startsWith("coverage"))[0], `coverage ${VOCAB.length}/${VOCAB.length}`);
  });
});
