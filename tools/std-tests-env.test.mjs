// std/env — the program-environment unit over its rho_env extern group:
// the driver laws under a fixed host snapshot (the run's own argv never
// leaks into a pin), the group's host-side -1 laws, the qualified import
// spelling, and the loud refusal a host without the group gives.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileProject, instantiateRho, rhoEnvGroupFor } from "../packages/compiler/dist/src/index.js";
import { resolverTarget } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { testsDir, driverLines } from "./std-test-shared.mjs";

/**
 * The fixed snapshot the driver laws read: the program's own name first,
 * then the user's arguments (Unicode and an empty string among them), and
 * the environment's pairs — a Unicode value, an empty value, a duplicated
 * name, the malformed-byte entry the text law decodes lossily, and a
 * 300-pair bulk tail for the large-environ law. The BAD entry carries the
 * raw bytes C3 28 E0 80 80 F0 9F 8C 8D: what the WHATWG lossy decode turns
 * into U+FFFD `(` U+FFFD U+FFFD U+FFFD 🌍 — one replacement per maximal
 * malformed subpart (C3, E0, then each lone 80 its own), exactly the
 * browser text layer's answer and `string.fromBytesLossy`'s.
 */
function envSnapshotGroup() {
  const enc = new TextEncoder();
  const args = ["env_api.rho", "Zoë 🌍", "", "third"].map((s) => enc.encode(s));
  const keys = [
    "HOME",
    "EMPTY",
    "DUP",
    "DUP",
    "BAD",
    ...Array.from({ length: 300 }, (_, i) => `bulk-${String(i).padStart(3, "0")}`),
  ].map((s) => enc.encode(s));
  const vals = [
    "/Users/zoë",
    "",
    "first",
    "second",
    "",
    ...Array.from({ length: 300 }, (_, i) => `v${String(i).padStart(3, "0")}`),
  ].map((s) => enc.encode(s));
  // The malformed entry's bytes replace the (never-read) empty encoding.
  vals[4] = Uint8Array.of(0xc3, 0x28, 0xe0, 0x80, 0x80, 0xf0, 0x9f, 0x8c, 0x8d);
  const at = (list, i) => (Number.isInteger(i) && i >= 0 && i < list.length ? list[i] : undefined);
  const len = (list, i) => {
    const entry = at(list, i);
    return entry === undefined ? -1 : entry.length;
  };
  const byte = (list, i, j) => {
    const entry = at(list, i);
    return entry !== undefined && Number.isInteger(j) && j >= 0 && j < entry.length ? entry[j] : -1;
  };
  return {
    typedImports: {
      rho_env: {
        envArgCount: () => args.length,
        envArgLen: (i) => len(args, i),
        envArgByte: (i, j) => byte(args, i, j),
        envPairCount: () => keys.length,
        envKeyLen: (i) => len(keys, i),
        envKeyByte: (i, j) => byte(keys, i, j),
        envValLen: (i) => len(vals, i),
        envValByte: (i, j) => byte(vals, i, j),
      },
    },
  };
}

describe("std/env", () => {
  it("covers the argv, lookup, order, text and large-environ laws under a fixed snapshot, leak-free", async () => {
    const out = await driverLines("env_api.rho", false, envSnapshotGroup());
    assert.deepEqual(out.split("\n"), [
      // law1: the argv snapshot — the program's own name leads, the user's
      // arguments follow in order, the empty string and Unicode intact.
      "args=4 [env_api.rho] [Zoë 🌍] [] [third]",
      // law2: the lookups — the Unicode value read back, the duplicated
      // name answering its LAST pair, the empty value has tells from a
      // missing one.
      "home=/Users/zoë",
      "dup=second",
      "empty: has=true len=0",
      "missing: has=false none",
      // law3: envAll — the host's order kept, duplicates included, the
      // bulk tail counted at the end.
      "pairs=305",
      "order=HOME=/Users/zoë EMPTY=<> DUP/DUP",
      "bulk first=bulk-000 last=bulk-299",
      // law4: the text law — one U+FFFD per maximal malformed subpart
      // (C3 |, E0, lone 80, lone 80), the well-formed 🌍 untouched; 17 bytes.
      "lossy=\uFFFD(\uFFFD\uFFFD\uFFFD🌍 len=17",
      // law5: the deep lookup in the large environment.
      "deep=v299",
      "",
    ]);
  });

  it("the group's host-side law: out-of-range indexes answer -1, the count answers the snapshot", () => {
    const wasm = compileProject(readFileSync(join(testsDir, "env_api.rho"), "utf8"), {
      path: join(testsDir, "env_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: (p, importingFile) => {
        try {
          return readFileSync(resolverTarget(p, importingFile), "utf8");
        } catch {
          return null;
        }
      },
    }).result.wasm;
    const group = rhoEnvGroupFor(wasm, { args: ["a", "b"], vars: [["K", "v"]] });
    assert.ok(group !== undefined, "an env-reading module builds the group");
    // The group binds under the field spellings the module declares — the
    // qualified ones a std unit's extern carries — and answers the -1 laws
    // from the snapshot alone.
    const fns = (name) => group.rho_env[`env.${name}`];
    assert.equal(fns("envArgCount")(), 2);
    assert.equal(fns("envPairCount")(), 1);
    assert.equal(fns("envArgLen")(0), 1);
    assert.equal(fns("envArgLen")(2), -1, "past the snapshot");
    assert.equal(fns("envArgLen")(-1), -1, "a negative index is out of range too");
    assert.equal(fns("envArgByte")(0, 0), 97);
    assert.equal(fns("envArgByte")(0, 1), -1, "past the entry's own length");
    assert.equal(fns("envKeyLen")(0), 1);
    assert.equal(fns("envKeyLen")(1), -1);
    assert.equal(fns("envKeyByte")(0, 1), -1);
    assert.equal(fns("envValLen")(0), 1);
    assert.equal(fns("envValByte")(0, 0), 118);
    assert.equal(fns("envValByte")(0, 1), -1);
    // A module that reads no environment builds no group at all: the
    // empty-import default keeps.
    const pure = compileProject("fn main() -> i32 { 0 }", { path: join(testsDir, "pure.rho") }).result.wasm;
    assert.equal(rhoEnvGroupFor(pure, { args: ["x"], vars: [] }), undefined);
  });

  it("the import section spells the qualified pair, and a host without the group refuses at instantiate naming it", async () => {
    const src = readFileSync(join(testsDir, "env_api.rho"), "utf8");
    const project = compileProject(src, {
      path: join(testsDir, "env_api.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      resolve: (p, importingFile) => {
        try {
          return readFileSync(resolverTarget(p, importingFile), "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true);
    const mod = await WebAssembly.compile(project.result.wasm);
    const pairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_env")
      .map((imp) => imp.name);
    assert.ok(pairs.includes("env.envArgCount"), `got ${pairs.join(", ")}`);
    // The plain-instantiate law: no group, no run. The engine refuses the
    // instantiation, and the namespace it names is the law.
    let refused = false;
    try {
      await instantiateRho(project.result.wasm.slice(), () => {}, () => null, undefined);
    } catch (err) {
      refused = true;
      assert.ok(String(err).includes("rho_env"), `the refusal names the namespace, got: ${err}`);
    }
    assert.ok(refused, "an env-reading module without the group refuses to instantiate");
  });
});
