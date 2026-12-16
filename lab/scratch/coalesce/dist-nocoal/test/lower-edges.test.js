import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, emitWasm, instantiateRho, RhoAbiMismatch, RHO_ABI_VERSION, readRhoAbiVersion, } from "../src/index.js";
/**
 * Edge paths of lowering and emission that no other suite exercises:
 * discarded-value statements (the lowerer's `dst === undefined` shapes),
 * the bool interpolation formatter (a branch, not a runtime call), the
 * free-call spellings of the collection builtins, tail calls to unit
 * functions, emitWasm option validation, and the ABI-version refusal.
 * Every behavioral case compiles, runs in wasm, and checks its result.
 */
async function runMain(source) {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    const printed = { text: "" };
    const instance = await instantiateRho(result.wasm.slice(), (chunk) => {
        printed.text += chunk;
    });
    const value = instance.exports["main"]();
    const liveObjects = instance.exports["__rho_live_objects"]();
    return { value, printed: printed.text, liveObjects };
}
describe("discarded-value statements (lowerer dst === undefined paths)", () => {
    it("evaluates a discarded binary expression for effect", async () => {
        const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let x = 1;
        x + 1;
        x
      }
    `);
        assert.equal(value, 1);
        assert.equal(liveObjects, 0);
    });
    it("evaluates a discarded cast for effect", async () => {
        const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let x = 65;
        (x as i64);
        x
      }
    `);
        assert.equal(value, 65);
        assert.equal(liveObjects, 0);
    });
    it("evaluates a discarded unary negation for effect", async () => {
        const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let x = 3;
        (-x);
        x
      }
    `);
        assert.equal(value, 3);
        assert.equal(liveObjects, 0);
    });
    it("evaluates a discarded string comparison for effect", async () => {
        const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let a = "aa";
        a == "bb";
        a.len()
      }
    `);
        assert.equal(value, 2);
        assert.equal(liveObjects, 0);
    });
});
describe("bool interpolation (formatter branch, not a runtime call)", () => {
    it("prints true and false", async () => {
        const { printed, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t = 1 < 2;
        let f = 2 < 1;
        print("\${t} \${f}");
        0
      }
    `);
        assert.equal(printed, "true false");
        assert.equal(liveObjects, 0);
    });
    it("formats a bool returned from a call and inside a larger message", async () => {
        const { printed } = await runMain(`
      fn isEven(n: i32) -> bool { n % 2 == 0 }
      fn main() -> i32 {
        print("even=\${isEven(10)} odd=\${isEven(7)}");
        0
      }
    `);
        assert.equal(printed, "even=true odd=false");
    });
});
describe("i64 interpolation (wide digit piece)", () => {
    it("prints values across the 32-bit boundary and negatives", async () => {
        const { printed } = await runMain(`
      fn main() -> i32 {
        let a: i64 = 4294967297i64;
        let b: i64 = -4294967297i64;
        print("\${a} \${b}");
        0
      }
    `);
        assert.equal(printed, "4294967297 -4294967297");
    });
});
describe("free-call collection builtins (the plain-function spellings)", () => {
    it("array_set/array_get/array_len on word slots", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        a.push(1);
        array_set(a, 0, 42);
        array_get(a, 0) + array_len(a)
      }
    `);
        assert.equal(value, 43);
    });
    it("array_set/array_get on wide (i64) slots keep 64-bit values", async () => {
        const { value } = await runMain(`
      fn main() -> i64 {
        let a: Array[i64] = array_new();
        a.push(1i64);
        array_set(a, 0, 4294967297i64);
        array_get(a, 0)
      }
    `);
        assert.equal(BigInt(value), 4294967297n);
    });
    it("array_set/array_get on f64 slots keep exact doubles", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let a: Array[f64] = array_new();
        a.push(1.5);
        array_set(a, 0, 2.25);
        if array_get(a, 0) == 2.25 { 1 } else { 0 }
      }
    `);
        assert.equal(value, 1);
    });
    it("map_has/map_remove via free calls agree with the method spellings", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[i64, i64] = map_new();
        m.set(7i64, 1i64);
        let had = map_has(m, 7i64);
        let gone = map_remove(m, 7i64);
        let after = map_has(m, 7i64);
        if had && gone && !after { 1 } else { 0 }
      }
    `);
        assert.equal(value, 1);
    });
    it("set_has/set_remove via free calls agree with the method spellings", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let mut s: Set[i64] = set_new();
        s.add(5i64);
        let had = set_has(s, 5i64);
        let gone = set_remove(s, 5i64);
        let after = set_has(s, 5i64);
        if had && gone && !after { 1 } else { 0 }
      }
    `);
        assert.equal(value, 1);
    });
    it("string-scan free calls count chars and read one, multi-byte intact", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let s = "héi";
        let n = str_chars_count(s);
        match str_char_at(s, 1) {
          Some(c) => n * 1000 + (c as i32),
          None => 0,
        }
      }
    `);
        // 3 chars; the middle char is é (233) — one char, two bytes.
        assert.equal(value, 3 * 1000 + 233);
    });
});
describe("unit-returning calls in tail position and inference corners", () => {
    it("a generic unit function called as the last statement returns cleanly", async () => {
        const { value } = await runMain(`
      fn touch[T](x: T) { let y = x; }
      fn main() -> i32 {
        touch(1);
        touch("s");
        7
      }
    `);
        assert.equal(value, 7);
    });
    it("Ok/Err infer their Result type from context when unannotated", async () => {
        const { value } = await runMain(`
      fn main() -> i32 {
        let r = Ok(1);
        let e = Err("bad");
        let a = match r { Ok(v) => v, Err(_) => 0 };
        let b = match e { Ok(_) => 0, Err(_) => 5 };
        a + b
      }
    `);
        assert.equal(value, 6);
    });
    it("a generic function returning Result[T, i32] type-checks Ok(x)", () => {
        const result = check("fn wrap[T](x: T) -> Result[T, i32] { Ok(x) }\nfn main() -> i32 { 0 }");
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    });
    it("a unit argument instantiates a generic parameter with unit", async () => {
        const { value } = await runMain(`
      fn id[T](x: T) -> T { x }
      fn main() -> i32 {
        let u = id(());
        3
      }
    `);
        assert.equal(value, 3);
    });
});
describe("nested string interpolation (lexer brace tracking)", () => {
    it("a string literal containing braces inside an interpolation keeps the close brace", async () => {
        const { value, printed } = await runMain(`
      fn main() -> i32 {
        let inner = "}";
        let s = "a\${inner}b";
        print(s);
        if s == "a}b" { 1 } else { 0 }
      }
    `);
        assert.equal(value, 1);
        assert.equal(printed, "a}b");
    });
    it("an interpolation containing a string with an escaped quote and braces", async () => {
        const { value, printed } = await runMain(`
      fn main() -> i32 {
        let s = "x\${ "\\"{}\\"" }y";
        print(s);
        if s == "x\\"{}\\"y" && s.len() == 6 { 1 } else { 0 }
      }
    `);
        // The inner literal's content is the 4 characters `"{}"` (escaped quotes
        // are content), so the outer value is x"{}"y.
        assert.equal(value, 1);
        assert.equal(printed, 'x"{}"y');
    });
});
describe("emitWasm option validation", () => {
    const good = compile("fn main() -> i32 { 0 }");
    assert.ok(good.ok && good.ir);
    it("rejects an unknown oom mode", () => {
        assert.throws(() => emitWasm(good.ir, "main.rho", { oom: "banana" }), /emitWasm: oom must be "trap" or "hook", found banana/);
    });
    it("rejects non-integer and out-of-range initialPages", () => {
        assert.throws(() => emitWasm(good.ir, "m", { initialPages: 0 }), /initialPages must be an integer in 1\.\.65536, found 0/);
        assert.throws(() => emitWasm(good.ir, "m", { initialPages: 1.5 }), /initialPages must be an integer/);
        assert.throws(() => emitWasm(good.ir, "m", { initialPages: 65537 }), /initialPages must be an integer/);
    });
    it("rejects an initialPages too small for the static data", () => {
        // Force a module whose static data ends past the first page: the explicit
        // initialPages must be refused with the required page count named.
        const big = { ...good.ir, heapStart: 70000 };
        assert.throws(() => emitWasm(big, "m", { initialPages: 1 }), /initialPages 1 cannot hold this module's static data, which ends at byte 70000 and needs 2 pages/);
        // Without an explicit value the memory auto-fits to the data's pages.
        const wasm = emitWasm(big, "m");
        assert.ok(wasm.length > 0);
    });
    it("rejects fixedMemory with a contradictory maxPages", () => {
        assert.throws(() => emitWasm(good.ir, "m", { fixedMemory: true, initialPages: 2, maxPages: 3 }), /fixedMemory pins the memory maximum to initialPages/);
    });
    it("accepts fixedMemory with maxPages equal to initialPages and emits no grow", async () => {
        const wasm = emitWasm(good.ir, "m", { fixedMemory: true, initialPages: 2, maxPages: 2 });
        const instance = await instantiateRho(wasm.slice(), () => { });
        assert.equal(instance.exports["main"](), 0);
    });
    it("rejects a maxPages below initialPages or beyond the wasm limit", () => {
        assert.throws(() => emitWasm(good.ir, "m", { maxPages: 0 }), /maxPages must be an integer/);
        assert.throws(() => emitWasm(good.ir, "m", { maxPages: 65537 }), /maxPages must be an integer/);
    });
    it("rejects a bogus depthLimit", () => {
        assert.throws(() => emitWasm(good.ir, "m", { depthLimit: 0 }), /depthLimit must be a positive integer or false/);
        assert.throws(() => emitWasm(good.ir, "m", { depthLimit: -3 }), /depthLimit must be a positive integer or false/);
        const wasm = emitWasm(good.ir, "m", { depthLimit: false });
        assert.ok(wasm.length > 0);
    });
});
describe("ABI version refusal (host.ts)", () => {
    it("readRhoAbiVersion returns the version for a compiled module", () => {
        const result = compile("fn main() -> i32 { 0 }");
        assert.ok(result.ok && result.wasm);
        assert.equal(readRhoAbiVersion(result.wasm), RHO_ABI_VERSION);
    });
    it("readRhoAbiVersion returns undefined for bytes without the section", () => {
        const noAbi = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
        assert.equal(readRhoAbiVersion(noAbi), undefined);
    });
    it("instantiateRho refuses a module whose ABI version differs, with exact message", async () => {
        const result = compile("fn main() -> i32 { 0 }");
        assert.ok(result.ok && result.wasm);
        const wasm = result.wasm.slice();
        // Patch the version byte inside the rho_abi custom section: find the
        // section, then bump its version payload.
        const version = readRhoAbiVersion(wasm);
        assert.equal(version, RHO_ABI_VERSION);
        let patched = false;
        for (let p = 8; p < wasm.length - 4;) {
            const id = wasm[p++];
            let size = 0;
            let shift = 0;
            for (;;) {
                const b = wasm[p++];
                size |= (b & 0x7f) << shift;
                shift += 7;
                if ((b & 0x80) === 0)
                    break;
            }
            if (id === 0 && size > 0) {
                // Custom section: name_len, name ("rho_abi"), then the version byte.
                const nameLen = wasm[p];
                const name = String.fromCharCode(...wasm.slice(p + 1, p + 1 + nameLen));
                if (name === "rho_abi") {
                    const verPos = p + 1 + nameLen;
                    wasm[verPos] = (wasm[verPos] + 1) & 0xff;
                    patched = true;
                    break;
                }
            }
            p += size;
        }
        assert.ok(patched, "rho_abi section not found in emitted module");
        assert.equal(readRhoAbiVersion(wasm), RHO_ABI_VERSION + 1);
        await assert.rejects(() => instantiateRho(wasm, () => { }), (err) => err instanceof RhoAbiMismatch &&
            err.name === "RhoAbiMismatch" &&
            err.message ===
                `module needs rho ABI version ${RHO_ABI_VERSION + 1}, this host implements ${RHO_ABI_VERSION} — recompile the module`);
    });
});
describe("generic-shape inference from fn and tuple parameter types (2026 audit)", () => {
    it("binds T from a fn-typed parameter's parameter and result", async () => {
        // `f: (T) -> T` with a concrete fn argument: the unification descends
        // into the fn type's own params instead of refusing the shape. (The
        // value argument is annotated: a bare `21` would bind T = i32 first and
        // a genuine conflict would be right to refuse.)
        const { value, liveObjects } = await runMain(`
      fn call[T](f: (T) -> T, v: T) -> T { f(v) }
      fn double(x: i64) -> i64 { x * 2 }
      fn main() -> i64 {
        let v: i64 = 21;
        call(double, v)
      }
    `);
        assert.equal(value, 42n);
        assert.equal(liveObjects, 0);
    });
    it("binds T from a tuple-typed parameter's element", async () => {
        const { value, liveObjects } = await runMain(`
      fn second[T](p: (i32, T)) -> T { p.1 }
      fn main() -> i32 {
        let s = second((1, "xy"));
        s.len()
      }
    `);
        assert.equal(value, 2);
        assert.equal(liveObjects, 0);
    });
    it("a bare None with no Option context defaults to Option[i32] and matches", async () => {
        const { value, liveObjects } = await runMain(`
      fn pick(o: Option[i32]) -> i32 {
        match o { None => 7, Some(v) => v }
      }
      fn main() -> i32 {
        pick(None) + pick(Some(5))
      }
    `);
        assert.equal(value, 12);
        assert.equal(liveObjects, 0);
    });
});
//# sourceMappingURL=lower-edges.test.js.map