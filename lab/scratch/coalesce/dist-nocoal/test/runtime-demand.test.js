import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";
/**
 * The wide-slot, borrowed-receiver, snapshot and text runtime helpers are
 * included on demand: a helper's body is emitted only when some program (or
 * an included helper) can reach it. These tests construct the source shapes
 * that reach the never-yet-demanded bodies and pin which functions the
 * compiled module actually carries — read from the name section, the same
 * names `wasmtime`'s crash reports use, so the assertion is exactly the
 * module shape (not a byte-for-byte golden).
 *
 * Two receiver laws decide between an owned helper and its `_b` twin: the RC
 * pass hands the receiver over (owned) when the call consumes it — a call
 * result does — and keeps it (borrowed) when a local provably stays owned
 * across the call.
 */
/** Function names from the module's `name` custom section. */
function funcNames(wasm) {
    const readU32 = (b, p) => {
        let r = 0;
        let s = 0;
        for (;;) {
            const x = b[p++];
            r |= (x & 0x7f) << s;
            if ((x & 0x80) === 0)
                break;
            s += 7;
        }
        return [r >>> 0, p];
    };
    let p = 8;
    const names = [];
    while (p < wasm.length) {
        const id = wasm[p++];
        const [size, payload] = readU32(wasm, p);
        const sectionEnd = payload + size;
        p = payload;
        if (id === 0) {
            const [nameLen, q1] = readU32(wasm, p);
            const decoder = new TextDecoder();
            if (decoder.decode(wasm.slice(q1, q1 + nameLen)) === "name") {
                let q = q1 + nameLen;
                while (q < sectionEnd) {
                    const sub = wasm[q++];
                    const [subSize, q2] = readU32(wasm, q);
                    q = q2;
                    if (sub === 1) {
                        const [count, q3] = readU32(wasm, q);
                        let r = q3;
                        for (let i = 0; i < count; i++) {
                            const [, r1] = readU32(wasm, r);
                            const [nl, r2] = readU32(wasm, r1);
                            names.push(decoder.decode(wasm.slice(r2, r2 + nl)));
                            r = r2 + nl;
                        }
                    }
                    q += subSize;
                }
            }
        }
        p = sectionEnd;
    }
    return names;
}
/** Compile `source` and assert every name in `must` is a function of the module. */
function assertHelpers(source, must, build) {
    const result = compile(source, build !== undefined ? { build } : undefined);
    assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must hold");
    const names = funcNames(result.wasm);
    for (const name of must) {
        assert.ok(names.includes(name), `expected the '${name}' body in the module; got: ${names.join(", ")}`);
    }
    return names;
}
describe("emit: demanded runtime helpers materialize", () => {
    it("a call-result receiver drives the owned wide pops (rho_array_pop8 / rho_array_pop8f)", () => {
        // pop has no in-place expansion, so a consumed receiver keeps the helper.
        assertHelpers(`fn nums() -> Array[i64] { let v: Array[i64] = array_new(); v.push(7i64); return v; }` +
            `fn reals() -> Array[f64] { let v: Array[f64] = array_new(); v.push(0.5); return v; }` +
            `fn main() -> i32 {` +
            ` let a = nums().pop() as i32;` +
            ` let b = reals().pop() as i32;` +
            ` return a + b; }`, ["rho_array_pop8", "rho_array_pop8f"]);
    });
    it("an owned push on a call result keeps rho_array_push8", () => {
        assertHelpers(`fn mk() -> Array[i64] { return array_new(); } fn main() -> i32 { mk().push(1i64); return 0; }`, ["rho_array_push8"]);
    });
    it("wide-value maps demand the 8/8f set, get, has, remove and new bodies", () => {
        // The helper suffix follows the VALUE's slot width; has/remove only need
        // the table stride, so `Map[i32, i64]` picks them too. Each shape stays
        // in its own function so the RC pass's per-site receiver decision is the
        // simple one: a call-result receiver is handed over (owned helpers).
        assertHelpers(`fn iimap() -> Map[i32, i64] { let m: Map[i32, i64] = map_new(); m.set(1, 2i64); return m; }` +
            `fn main() -> i32 {` +
            ` iimap().set(2, 3i64);` +
            ` let v = match iimap().get(1) { Some(x) => x as i32, None => 0 };` +
            ` let r = iimap().remove(2);` +
            ` let mut n = v;` +
            ` if r { n += 1; }` +
            ` return n; }`, ["rho_map_new8", "rho_map_set8", "rho_map_get8", "rho_map_remove8"]);
        assertHelpers(`fn iimap() -> Map[i32, i64] { let m: Map[i32, i64] = map_new(); m.set(1, 2i64); return m; }` +
            `fn main() -> i32 { if iimap().has(1) { return 1; } return 0; }`, ["rho_map_has8"]);
        assertHelpers(`fn fmap() -> Map[i32, f64] { let m: Map[i32, f64] = map_new(); m.set(1, 0.5); return m; }` +
            `fn main() -> i32 { fmap().set(2, 0.25); let v = match fmap().get(1) { Some(x) => x, None => 0.0 };` +
            ` if v == 0.5 { return 1; } return 0; }`, ["rho_map_set8f", "rho_map_get8f"]);
    });
    it("wide i64 keys stage the hash-compare slot loads (rho_map_* with i64 keys)", () => {
        // A wide key rides the hash staging area; the compare loads it from the
        // staged slot (emitKeyEq64's slot form) rather than caller locals.
        assertHelpers(`fn mk() -> Map[i64, i32] { let m: Map[i64, i32] = map_new(); m.set(1i64, 2); return m; }` +
            `fn main() -> i32 {` +
            ` let v = match mk().get(1i64) { Some(x) => x, None => 0 };` +
            ` return v; }`, ["rho_map_get"]);
    });
    it("snapshots of wide entries: keys()/values()/elements() with owned receivers", () => {
        // A call-result receiver is consumed, so the snapshot stays owned — the
        // word for-in snapshots are borrowed and never reach these bodies.
        assertHelpers(`fn mii() -> Map[i64, i32] { let m: Map[i64, i32] = map_new(); m.set(1i64, 2); return m; }` +
            `fn mvi() -> Map[i32, i64] { let m: Map[i32, i64] = map_new(); m.set(1, 2i64); return m; }` +
            `fn mvv() -> Map[i64, i64] { let m: Map[i64, i64] = map_new(); m.set(1i64, 2i64); return m; }` +
            `fn mvf() -> Map[i64, f64] { let m: Map[i64, f64] = map_new(); m.set(1i64, 0.5); return m; }` +
            `fn bigset() -> Set[i64] { let s: Set[i64] = set_new(); s.add(1i64); return s; }` +
            `fn main() -> i32 {` +
            ` let a = mii().keys();` +
            ` let b = mvi().keys();` +
            ` let c = mvv().keys();` +
            ` let d = mvv().values();` +
            ` let e = mvf().values();` +
            ` let mut n = 0;` +
            ` for x in bigset() { n += 1; }` +
            ` return a.len() + b.len() + c.len() + d.len() + e.len() + n; }`, [
            "rho_set_elems8",
            "rho_map_keys8",
            "rho_map_keys_v8",
            "rho_map_keys8_v8",
            "rho_map_values8",
            "rho_map_values8f",
        ]);
    });
    it("a borrowed keys() on a wide-key map keeps rho_map_keys8_b", () => {
        // The map survives the call, so the RC pass keeps it owned at the call
        // site and the runtime must not drop it.
        assertHelpers(`fn main() -> i32 {` +
            ` let m: Map[i64, i32] = map_new();` +
            ` m.set(1i64, 2);` +
            ` let ks = m.keys();` +
            ` return ks.len() + m.len(); }`, ["rho_map_keys8_b"]);
    });
    it("for (k, v) in m materializes the rho_map_pairs width variants", () => {
        // Each (key, value) width pair is its own helper; the borrowed set add is
        // what the loop's body drives through its mutation of the map.
        assertHelpers(`fn pii() -> Map[i32, i32] { let m: Map[i32, i32] = map_new(); m.set(1, 2); return m; }` +
            `fn kii() -> Map[i64, i32] { let m: Map[i64, i32] = map_new(); m.set(1i64, 2); return m; }` +
            `fn ivi() -> Map[i32, i64] { let m: Map[i32, i64] = map_new(); m.set(1, 2i64); return m; }` +
            `fn ivf() -> Map[i32, f64] { let m: Map[i32, f64] = map_new(); m.set(1, 0.5); return m; }` +
            `fn kvv() -> Map[i64, i64] { let m: Map[i64, i64] = map_new(); m.set(1i64, 2i64); return m; }` +
            `fn kvf() -> Map[i64, f64] { let m: Map[i64, f64] = map_new(); m.set(1i64, 0.5); return m; }` +
            `fn count(m: Map[i32, i32]) -> i32 { let mut n = 0; for kv in m { n += 1; } return n; }` +
            `fn main() -> i32 {` +
            ` let mut n = 0;` +
            ` for (k, v) in pii() { n += 1; }` +
            ` for kv in kii() { n += 1; }` +
            ` for (k, v) in ivi() { n += 1; }` +
            ` for (k, v) in ivf() { n += 1; }` +
            ` for kv in kvv() { n += 1; }` +
            ` for (k, v) in kvf() { n += 1; }` +
            ` return n + count(pii()); }`, [
            "rho_map_pairs",
            "rho_map_pairsk8",
            "rho_map_pairs_v8",
            "rho_map_pairs_v8f",
            "rho_map_pairsk8_v8",
            "rho_map_pairsk8_v8f",
        ]);
    });
    it("a single-piece interpolation keeps the scalar formatter (rho_fmt_i64 / rho_fmt_byte)", () => {
        // A lone scalar piece has no concat siblings, so the text formatter runs.
        assertHelpers(`fn main() -> i32 {` +
            ` let n: i64 = 123456789012i64;` +
            ` let b: byte = 200;` +
            ` return "\${n}".len() + "\${b}".len(); }`, ["rho_fmt_i64", "rho_fmt_byte"]);
    });
    it("a multi-piece interpolation with a byte rides the concat byte piece", () => {
        assertHelpers(`fn main() -> i32 { let b: byte = 65; let s = "c=\${b}!"; return s.len(); }`, 
        // The concat body for (str, byte) pieces: one arity entry of the shared body.
        ["rho_str_concat_n/3:str,byte,str"]);
    });
    it("an f32 value rides the word-slot push with the f32bits conversion", () => {
        // Array[f32] elements live in word slots; the value crosses into the
        // word-typed runtime helper as reinterpreted bits (emitInstr's f32bits arm).
        assertHelpers(`fn main() -> i32 { let a: Array[f32] = array_new(); a.push(1.0); a.push(2.0); return a.len(); }`, ["rho_array_push_b"]);
    });
    it("an f32 element pops back through the word pop with the bitsf32 result", () => {
        // pop has no in-place expansion: the word helper hands back the raw word
        // and the call site reinterprets it as f32 (the resultConv arm).
        assertHelpers(`fn mk() -> Array[f32] { let a: Array[f32] = array_new(); a.push(1.0); return a; }` +
            `fn main() -> i32 { let x = mk().pop(); return x as i32; }`, ["rho_array_pop"]);
    });
    it("a call-result receiver keeps the owned set and string-compare bodies", () => {
        // The borrowed twins (set_add_b, str_eq_borrow) run when a local stays
        // owned across the call; the receiver of a call result is handed over,
        // so these owned bodies are what a consumed receiver demands.
        assertHelpers(`fn set() -> Set[i32] { let s: Set[i32] = set_new(); s.add(1); return s; }` +
            `fn word() -> string { return "ab"; }` +
            `fn main() -> i32 {` +
            ` set().add(2);` +
            ` let h = set().has(1);` +
            ` let r = set().remove(2);` +
            ` let eq = word() == "ab";` +
            ` let mut n = 0;` +
            ` if h { n += 1; }` +
            ` if r { n += 1; }` +
            ` if eq { n += 1; }` +
            ` return n; }`, ["rho_set_add", "rho_set_has", "rho_set_remove", "rho_str_eq"]);
    });
    it("a module with a pub fn exports it beside main, in the ABI's own names", () => {
        // The rich boundary: every non-main exported function is its own module
        // entry point, so the demand-driven runtime includes what it reaches.
        const names = assertHelpers(`pub fn double(x: i32) -> i32 { return x * 2; }` +
            `pub fn shout(s: string) -> string { return s + "!"; }` +
            `fn main() -> i32 { return double(2); }`, ["double", "shout"]);
        // The boundary plumbing rides along: the host parameter-buffer allocator
        // and the free side (the runtime's own rho_drop under its ABI name).
        assert.ok(names.includes("rho_abi_alloc"), `rich boundary allocator expected: ${names.join(", ")}`);
    });
    it("initialPages that cannot hold the static data fail at compile time, naming the page count", () => {
        // A 70 KB string literal puts the data past one 64 KiB page.
        const big = "x".repeat(70_000);
        const source = `fn main() -> i32 { let s = "${big}"; return s.len(); }`;
        assert.throws(() => compile(source, { build: { initialPages: 1 } }), /initialPages 1 cannot hold this module's static data.*needs 2 pages/);
    });
});
//# sourceMappingURL=runtime-demand.test.js.map