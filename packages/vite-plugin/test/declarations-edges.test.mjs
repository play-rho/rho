/**
 * `generateModuleDeclarations` over shapes the fixture app does not cover:
 * a module with nothing in it, a module with only an unexported `main`, the
 * scalar spellings an i64 / void / f64 surface produces, and the externs
 * interface — which externs ride, how they group, and the rich-result
 * `| null` law. Every module is compiled through the real compiler; the
 * declarations are read off the compiled module's own rho_abi section.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileProject } from "@play-rho/compiler";
import { generateModuleDeclarations } from "../dist/index.js";

/** Compile `source` as app.rho and generate its declarations. */
function declarationsOf(source, moduleName = "app") {
  const project = compileProject(source, { path: "app.rho" });
  assert.equal(
    project.result.ok,
    true,
    `the module must compile: ${project.result.ok ? "" : project.result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  return generateModuleDeclarations(project.result.wasm, { moduleName });
}

describe("generateModuleDeclarations: edge shapes", () => {
  it("an empty module declares only the runtime pair, and no imports interface", () => {
    const dts = declarationsOf("// nothing is declared in this module\n");
    assert.ok(!dts.includes("export declare const main"), "an empty module declares no main");
    assert.ok(!dts.includes("export interface"), "an empty module has no externs to declare");
    assert.ok(dts.includes("export declare const liveObjects: () => Promise<number>;"));
    assert.ok(dts.includes("export declare function setWrite(write: (text: string, fd: number) => void): void;"));
  });

  it("the import hint spells the module's own name, with the default spelling too", () => {
    const named = declarationsOf("pub fn two() -> i32 {\n  2\n}\n", "app");
    assert.ok(named.includes('import { fn } from "./app.rho";'), "the hint names the configured module");
    const unnamed = (() => {
      const project = compileProject("pub fn two() -> i32 {\n  2\n}\n", { path: "app.rho" });
      assert.equal(project.result.ok, true);
      return generateModuleDeclarations(project.result.wasm);
    })();
    assert.ok(unnamed.includes('import { fn } from "./module.rho";'), "the default module name is 'module'");
  });

  it("a module with only an unexported main still declares main", () => {
    const dts = declarationsOf("fn main() -> i32 {\n  7\n}\n");
    assert.ok(dts.includes("export declare const main: () => Promise<number>;"), "main is declared even without any pub fn");
    assert.ok(!dts.includes("export interface"), "an extern-free module declares no imports interface");
  });

  it("an i64 parameter spells the safe-integer union and the result stays bigint; a unit export spells void", () => {
    const dts = declarationsOf("pub fn big(x: i64) -> i64 {\n  x\n}\npub fn noop() {\n}\nfn main() -> i32 {\n  1\n}\n");
    assert.ok(dts.includes("export declare const big: (x: bigint | number) => Promise<bigint>;"), `the i64 parameter takes bigint or a safe integer, the result stays bigint:\n${dts}`);
    assert.ok(dts.includes("export declare const noop: () => Promise<void>;"), "a unit result is void");
  });

  it("reachable externs group per import module with the glue's natural spellings", () => {
    const dts = declarationsOf(
      [
        'extern "rho_clock" fn monotonicMs() -> f64;',
        'extern "env" fn blob(tag: string) -> string;',
        'extern "env" fn flag(t: i64) -> bool;',
        "fn main() -> i32 {",
        "  let _ = monotonicMs();",
        '  let _ = blob("x");',
        "  let _ = flag(1);",
        "  1",
        "}",
        "",
      ].join("\n"),
    );
    // Grouped by the wasm import section's module name, in first-seen order.
    const clockIndex = dts.indexOf('"rho_clock"');
    const envIndex = dts.indexOf('"env"');
    assert.ok(clockIndex !== -1 && envIndex !== -1, `both import modules are declared:\n${dts}`);
    assert.ok(clockIndex < envIndex, "the groups follow the section's order");
    assert.ok(dts.includes('"monotonicMs"(): number;'), "an f64 extern result spells number");
    assert.ok(dts.includes('"blob"(tag: string): string | null;'), "a rich result carries the allocation-failure null");
    assert.ok(dts.includes('"flag"(t: bigint): boolean;'), "i64 spells bigint and bool spells boolean");
    assert.ok(dts.includes("export interface AppRhoImports {"), "the interface carries the module-named type");
  });

  it("an extern nothing reaches is dropped from the declarations", () => {
    // Declared but never called: the walk keeps it out, so an app that
    // never uses the host function owes no externs module.
    const dts = declarationsOf('extern "env" fn unused(n: i32) -> i32;\nfn main() -> i32 {\n  1\n}\n');
    assert.ok(!dts.includes("export interface"), `the unreachable extern is absent:\n${dts}`);
    assert.ok(!dts.includes("unused"), "the dropped extern is not even named");
  });
});
