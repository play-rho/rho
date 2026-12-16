/**
 * The host boundary's type-level contract, checked with the real `tsc`.
 *
 * The documented glue flow — `compile(source)`, then `instantiateRho(result.wasm)`
 * straight, no re-wrap — must type-check under `--strict`. It used not to:
 * TS 5.7+ gave the typed arrays a buffer-type parameter whose default makes
 * `CompileResult.wasm`'s `Uint8Array` mean `Uint8Array<ArrayBufferLike>`,
 * while the DOM lib's `BufferSource` narrowed to `ArrayBufferView<ArrayBuffer>`,
 * so hosts needed a `new Uint8Array(wasm)` ceremony that changes nothing at
 * runtime. The fix widened `instantiateRho`'s parameter on the host side (see
 * host.ts for the reasoning); this file pins the flow with a real compile.
 *
 * Mirrors dts.test.ts's tsc invocation (locate typescript, spawn it over a
 * generated fixture in a temp directory); lives in its own file so the dts
 * suite stays untouched.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/** The built compiler package this compiled test ships in (dist/test -> package root). */
const compilerPkg = fileURLToPath(new URL("../..", import.meta.url));
describe("host types: the documented compile -> instantiate flow under tsc --strict", () => {
    // Located from this compiled test file; the tests skip loudly where the
    // workspace's typescript is not installed (same shape as dts.test.ts).
    const tscBin = () => {
        try {
            const tscJs = createRequire(import.meta.url).resolve("typescript");
            const bin = join(dirname(tscJs), "..", "bin", "tsc");
            return existsSync(bin) ? bin : undefined;
        }
        catch {
            return undefined; // typescript not installed
        }
    };
    /**
     * A scratch project the fixture imports through the normal node resolution:
     * `node_modules/@play-rho/compiler` symlinked to the built package, exactly
     * the link pnpm builds for every workspace consumer of the published types.
     */
    function scratchDir() {
        const dir = mkdtempSync(join(tmpdir(), "rho-host-types-"));
        mkdirSync(join(dir, "node_modules", "@play-rho"), { recursive: true });
        symlinkSync(compilerPkg, join(dir, "node_modules", "@play-rho", "compiler"), "dir");
        return dir;
    }
    function runTsc(dir, file) {
        const bin = tscBin();
        assert.ok(bin, "typescript's bin/tsc should exist next to its lib");
        const run = spawnSync(process.execPath, [
            bin,
            "--noEmit",
            "--strict",
            "--target",
            "es2023",
            "--lib",
            "es2023,dom",
            "--module",
            "nodenext",
            "--moduleResolution",
            "nodenext",
            file,
        ], { encoding: "utf8", cwd: dir });
        return { status: run.status, output: `${run.stdout}${run.stderr}` };
    }
    it("compile(result).wasm passes straight to instantiateRho with no re-wrap", () => {
        if (tscBin() === undefined) {
            console.log("SKIP host-types: typescript not installed");
            return;
        }
        const dir = scratchDir();
        try {
            // The fixture is the documented glue flow verbatim: no `new Uint8Array`
            // ceremony between the compile result and the host call.
            const file = join(dir, "flow.ts");
            writeFileSync(file, [
                'import { compile, instantiateRho } from "@play-rho/compiler";',
                "",
                "export async function run(): Promise<WebAssembly.Instance> {",
                '  const result = compile("fn main() -> i32 { 41 }\\n");',
                '  if (!result.ok || result.wasm === undefined) throw new Error("compile failed");',
                "  const instance = await instantiateRho(result.wasm, () => {}, () => null);",
                "  return instance;",
                "}",
                "",
            ].join("\n"));
            const { status, output } = runTsc(dir, file);
            assert.equal(status, 0, `tsc --strict must accept the documented flow:\n${output}`);
        }
        finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    it("the harness still rejects a genuinely ill-typed argument", () => {
        if (tscBin() === undefined)
            return; // covered by the loud skip above
        const dir = scratchDir();
        try {
            // Negative control: proves this suite can see type errors at all.
            const file = join(dir, "bad.ts");
            writeFileSync(file, [
                'import { instantiateRho } from "@play-rho/compiler";',
                "",
                "export async function run(): Promise<WebAssembly.Instance> {",
                '  return instantiateRho("not webassembly bytes");',
                "}",
                "",
            ].join("\n"));
            const { status, output } = runTsc(dir, file);
            assert.notEqual(status, 0, "a string argument must not type-check as module bytes");
            // The diagnostic names the widened parameter type itself — pinning it
            // here keeps the rejection and the widening honest together.
            assert.ok(output.includes("Uint8Array<ArrayBufferLike> | BufferSource"), `the diagnostic should name the parameter's widened type:\n${output}`);
        }
        finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
//# sourceMappingURL=host-types.test.js.map