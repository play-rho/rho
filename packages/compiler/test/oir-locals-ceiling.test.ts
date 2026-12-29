import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path, { basename } from "node:path";
import { compileProject, instantiateRho } from "../src/index.js";

/**
 * The substrate's locals-ceiling gate: the two OIR treatments that REPLACE a
 * function's local table wholesale (the constprop and bounds legalizers'
 * splices) refuse the adoption — with the named reason
 * `substrate-locals-ceiling` riding the same bail channels the substrate's
 * size cap uses — when the table they are about to install would declare
 * more slots than the engine instantiates (V8 refuses 50,001 with
 * `local count too large`, a failure the COMPILE reports as ok and only the
 * host sees).
 *
 * The repro is a real program this gate cured: the std/omap grid driver's
 * generated main splices ~2000 helper bodies through the inliner, its table
 * crosses 41,000 rows, and the pre-gate pipeline's second legalizer pushed
 * it past the engine ceiling — compile ok, instantiate dead. With the gate
 * both adoptions decline, main keeps its inlined (pre-substrate) table, and
 * the module instantiates.
 */

const STD_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

/** The seeded grid the std-tests leg generates (same seed, same mix). */
function gridDriver(): string {
  let s = 20261225;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
  let src =
    'import "std/omap";\n\nfn less(a: i64, b: i64) -> bool {\n  a < b\n}\n\nfn showOpt(v: Option[i64]) -> string {\n  match v {\n    Some(x) => {\n      let out = "\${x}";\n      out\n    },\n    None => {\n      let out = "-";\n      out\n    },\n  }\n}\n\nfn showKeys(m: omap.Omap[i64, i64]) -> string {\n  let ks = m.keys();\n  let mut acc = "";\n  let mut i = 0;\n  while i < ks.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ks.get(i)}";\n    i += 1;\n  }\n  acc\n}\n\nfn showPairs(m: omap.Omap[i64, i64]) -> string {\n  let ps = m.pairs();\n  let mut acc = "";\n  let mut i = 0;\n  while i < ps.len() {\n    if i > 0 {\n      acc += ",";\n    }\n    acc += "\${ps.get(i).0}=\${ps.get(i).1}";\n    i += 1;\n  }\n  acc\n}\n\nfn main() -> i32 {\n  let mut m = omap.new[i64, i64](less);\n';
  let vcounter = 0;
  for (let op = 0; op < 2000; op++) {
    const key = BigInt(Math.floor(rnd() * 3000) - 1500);
    const roll = rnd();
    if (roll < 0.45) {
      vcounter += 1;
      const value = BigInt(vcounter * 7 + 1);
      src += `  m = m.insert(${key}i64, ${value}i64);\n  println("s=\${showOpt(m.get(${key}i64))}");\n`;
    } else if (roll < 0.7) {
      src += `  m = m.remove(${key}i64);\n  println("r=\${m.len()}");\n`;
    } else {
      src += `  println("g=\${showOpt(m.get(${key}i64))}");\n`;
    }
    if (op % 250 === 249) {
      src += `  println("c=\${showKeys(m)}");\n`;
    }
  }
  src += '  println("p=${showPairs(m)}");\n  0\n}\n';
  return src;
}

describe("oir: the locals-ceiling adoption gate", () => {
  it("the std/omap grid main declines both substrate adoptions with the named reason and instantiates", async () => {
    const project = compileProject(gridDriver(), {
      // The builtin std rides the same scope shape every host registers:
      // the dependency-rooted table routes the "std/..." import, the
      // resolver answers each candidate from the std source root.
      scopes: [
        {
          dir: STD_SRC,
          dependencies: [{ name: "std", root: STD_SRC }],
        },
      ],
      resolve: (candidate: string, from: string) => {
        const target = candidate.startsWith("/") || candidate.startsWith("./")
          ? path.resolve(candidate)
          : path.resolve(path.dirname(from === "<root>" ? STD_SRC : from), candidate);
        if (existsSync(target)) {
          if (basename(target) === "mod.rho") {
            return null; // the std tree spells plain single-file modules
          }
          return readFileSync(target, "utf8");
        }
        const asModule = path.join(target, "mod.rho");
        if (existsSync(asModule)) {
          return readFileSync(asModule, "utf8");
        }
        return null;
      },
    });
    assert.equal(project.result.ok, true, project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
    assert.ok(project.result.rcVerify?.ok, "RC balance verification failed");
    // The decline names itself, the way the substrate's size cap does: the
    // constprop output carries the bail tally, and the treatment's count
    // says which function kept its pre-substrate table.
    const bailReasons = project.result.constProp?.bailReasons ?? {};
    assert.equal(
      bailReasons["substrate-locals-ceiling"],
      1,
      "the constprop adoption declined with the named reason",
    );
    assert.equal(project.result.constProp?.bailedFuncs, 1, "main is the declined function");
    // The module instantiates: the emitted main stays inside the engine's
    // declared-locals ceiling (the pre-gate pipeline emitted a main V8
    // refused with `local count too large`).
    const instance = await instantiateRho(project.result.wasm!.slice(), () => {});
    assert.ok(typeof instance.exports["main"] === "function", "main exported");
    const live = instance.exports["__rho_live_objects"] as (() => number) | undefined;
    assert.equal(live?.() ?? 0, 0, "no live objects before main");
  });
});
