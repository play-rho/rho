import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile, compileProject } from "../src/index.js";
import { scanBodyCalls } from "../src/wasm/scan.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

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
function funcNames(wasm: Uint8Array): string[] {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0;
    let s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  const names: string[] = [];
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, payload] = readU32(wasm, p);
    const sectionEnd = payload + size;
    p = payload;
    if (id === 0) {
      const [nameLen, q1] = readU32(wasm, p);
      const decoder = new TextDecoder();
      if (decoder.decode(wasm.slice(q1, q1 + nameLen)) === "name") {
        let q = q1 + nameLen;
        while (q < sectionEnd) {
          const sub = wasm[q++]!;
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
function assertHelpers(source: string, must: string[], build?: { fixedMemory?: boolean }): string[] {
  const result = compile(source, build !== undefined ? { build } : undefined);
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must hold");
  const names = funcNames(result.wasm!);
  for (const name of must) {
    assert.ok(
      names.includes(name),
      `expected the '${name}' body in the module; got: ${names.join(", ")}`,
    );
  }
  return names;
}

describe("emit: demanded runtime helpers materialize", () => {
  it("a consumed wide pop keeps the borrowed pop8 helpers (the receiver is a mut local)", () => {
    // pop has no in-place expansion, so a mutable local receiver keeps the
    // helper. (A call-result receiver is refused under the one mutability
    // law — the write would die with the temp.)
    assertHelpers(
      `fn nums() -> Array[i64] { let mut v: Array[i64] = Array.new(); v.push(7i64); return v; }` +
        `fn reals() -> Array[f64] { let mut v: Array[f64] = Array.new(); v.push(0.5); return v; }` +
        `fn main() -> i32 {` +
        ` let mut a = nums();` +
        ` let mut b = reals();` +
        ` let x = a.pop() as i32;` +
        ` let y = b.pop() as i32;` +
        ` return x + y; }`,
      ["rho_array_pop8_b", "rho_array_pop8f_b"],
    );
  });

  it("the borrowed 8-byte push body serves the wide element (a mut local receiver)", () => {
    assertHelpers(
      `fn mk() -> Array[i64] { return Array.new(); } fn main() -> i32 { let mut a = mk(); a.push(1i64); return 0; }`,
      ["rho_array_push8_b"],
    );
  });

  it("wide-value maps demand the 8/8f set, get, has, remove and new bodies", () => {
    // The helper suffix follows the VALUE's slot width; has/remove only need
    // the table stride, so `Map[i32, i64]` picks them too. Each shape stays
    // in its own function so the RC pass's per-site receiver decision is the
    // simple one: the receiver is the function's own mutable local.
    assertHelpers(
      `fn iimap() -> Map[i32, i64] { let mut m: Map[i32, i64] = Map.new(); m.set(1, 2i64); return m; }` +
        `fn main() -> i32 {` +
        ` let mut m = iimap();` +
        ` m.set(2, 3i64);` +
        ` let v = match m.get(1) { Some(x) => x as i32, None => 0 };` +
        ` let r = m.remove(2);` +
        ` let mut n = v;` +
        ` if r { n += 1; }` +
        ` return n; }`,
      // The get answers Option[i64] — an INLINE enum, so the flat (tag,
      // value) lookup flavor carries the site, borrowed twin included.
      ["rho_map_new8", "rho_map_set8_b", "rho_map_get8_o_b", "rho_map_remove8_b"],
    );
    assertHelpers(
      `fn iimap() -> Map[i32, i64] { let mut m: Map[i32, i64] = Map.new(); m.set(1, 2i64); return m; }` +
        `fn main() -> i32 { if iimap().has(1) { return 1; } return 0; }`,
      ["rho_map_has8"],
    );
    assertHelpers(
      `fn fmap() -> Map[i32, f64] { let mut m: Map[i32, f64] = Map.new(); m.set(1, 0.5); return m; }` +
        `fn main() -> i32 { let mut m = fmap(); m.set(2, 0.25); let v = match m.get(1) { Some(x) => x, None => 0.0 };` +
        ` if v == 0.5 { return 1; } return 0; }`,
      ["rho_map_set8f_b", "rho_map_get8f_o_b"],
    );
  });

  it("wide i64 keys stage the hash-compare slot loads (rho_map_* with i64 keys)", () => {
    // A wide key rides the hash staging area; the compare loads it from the
    // staged slot (emitKeyEq64's slot form) rather than caller locals.
    assertHelpers(
      `fn mk() -> Map[i64, i32] { let mut m: Map[i64, i32] = Map.new(); m.set(1i64, 2); return m; }` +
        `fn main() -> i32 {` +
        ` let v = match mk().get(1i64) { Some(x) => x, None => 0 };` +
        ` return v; }`,
      // Map[i64, i32]'s get answers Option[i32] — an INLINE enum: the flat
      // lookup flavor, the wide key staging unchanged.
      ["rho_map_get_o"],
    );
  });

  it("snapshots of wide entries: keys()/values() with owned receivers, the live walk borrowed", () => {
    // A call-result receiver is consumed, so the keys()/values() snapshots
    // stay owned. The Set loop walks the LIVE table — the loop owns the set
    // across the walk, so rc-insert picks the borrowed walkers (and the
    // i64 element rides the 8-byte key-field twin).
    assertHelpers(
      `fn mii() -> Map[i64, i32] { let mut m: Map[i64, i32] = Map.new(); m.set(1i64, 2); return m; }` +
        `fn mvi() -> Map[i32, i64] { let mut m: Map[i32, i64] = Map.new(); m.set(1, 2i64); return m; }` +
        `fn mvv() -> Map[i64, i64] { let mut m: Map[i64, i64] = Map.new(); m.set(1i64, 2i64); return m; }` +
        `fn mvf() -> Map[i64, f64] { let mut m: Map[i64, f64] = Map.new(); m.set(1i64, 0.5); return m; }` +
        `fn bigset() -> Set[i64] { let mut s: Set[i64] = Set.new(); s.add(1i64); return s; }` +
        `fn main() -> i32 {` +
        ` let a = mii().keys();` +
        ` let b = mvi().keys();` +
        ` let c = mvv().keys();` +
        ` let d = mvv().values();` +
        ` let e = mvf().values();` +
        ` let mut n = 0;` +
        ` for x in bigset() { n += 1; }` +
        ` return a.len() + b.len() + c.len() + d.len() + e.len() + n; }`,
      [
        "rho_map_keys8",
        "rho_map_keys_v8",
        "rho_map_keys8_v8",
        "rho_map_values8",
        "rho_map_values8f",
        "rho_ht_live_b",
        "rho_ht_key8_b",
      ],
    );
  });

  it("a borrowed keys() on a wide-key map keeps rho_map_keys8_b", () => {
    // The map survives the call, so the RC pass keeps it owned at the call
    // site and the runtime must not drop it.
    assertHelpers(
      `fn main() -> i32 {` +
        ` let mut m: Map[i64, i32] = Map.new();` +
        ` m.set(1i64, 2);` +
        ` let ks = m.keys();` +
        ` return ks.len() + m.len(); }`,
      ["rho_map_keys8_b"],
    );
  });

  it("for over m materializes the per-slot walker width variants", () => {
    // Every (key, value) width pair rides its own walker twins: the live
    // check and the key/value loads. The loops own their call-result tables
    // across the walk, so rc-insert picks the borrowed forms everywhere; the
    // entry width picks 8/8f, the value word stays base.
    assertHelpers(
      `fn pii() -> Map[i32, i32] { let mut m: Map[i32, i32] = Map.new(); m.set(1, 2); return m; }` +
        `fn kii() -> Map[i64, i32] { let mut m: Map[i64, i32] = Map.new(); m.set(1i64, 2); return m; }` +
        `fn ivi() -> Map[i32, i64] { let mut m: Map[i32, i64] = Map.new(); m.set(1, 2i64); return m; }` +
        `fn ivf() -> Map[i32, f64] { let mut m: Map[i32, f64] = Map.new(); m.set(1, 0.5); return m; }` +
        `fn kvv() -> Map[i64, i64] { let mut m: Map[i64, i64] = Map.new(); m.set(1i64, 2i64); return m; }` +
        `fn kvf() -> Map[i64, f64] { let mut m: Map[i64, f64] = Map.new(); m.set(1i64, 0.5); return m; }` +
        `fn count(m: Map[i32, i32]) -> i32 { let mut n = 0; for kv in m { n += 1; } return n; }` +
        `fn main() -> i32 {` +
        ` let mut n = 0;` +
        ` for (k, v) in pii() { n += 1; }` +
        ` for kv in kii() { n += 1; }` +
        ` for (k, v) in ivi() { n += 1; }` +
        ` for (k, v) in ivf() { n += 1; }` +
        ` for kv in kvv() { n += 1; }` +
        ` for (k, v) in kvf() { n += 1; }` +
        ` return n + count(pii()); }`,
      [
        "rho_ht_live_b",
        "rho_ht_key_b",
        "rho_ht_key8_b",
        "rho_ht_val_b",
        "rho_ht_val8_b",
        "rho_ht_val8f_b",
      ],
    );
  });

  it("a single-piece interpolation keeps the scalar formatter (rho_fmt_i64 / rho_fmt_byte)", () => {
    // A lone scalar piece has no concat siblings, so the text formatter runs.
    assertHelpers(
      `fn main() -> i32 {` +
        ` let n: i64 = 123456789012i64;` +
        ` let b: byte = 200;` +
        ` return "\${n}".len() + "\${b}".len(); }`,
      ["rho_fmt_i64", "rho_fmt_byte"],
    );
  });

  it("a multi-piece interpolation with a byte rides the concat byte piece", () => {
    assertHelpers(
      `fn main() -> i32 { let b: byte = 65; let s = "c=\${b}!"; return s.len(); }`,
      // The concat body for (str, byte) pieces: one arity entry of the shared body.
      ["rho_str_concat_n/3:str,byte,str"],
    );
  });

  it("an f32 value rides the word-slot push with the f32bits conversion", () => {
    // Array[f32] elements live in word slots; the value crosses into the
    // word-typed runtime helper as reinterpreted bits (emitInstr's f32bits arm).
    assertHelpers(
      `fn main() -> i32 { let mut a: Array[f32] = Array.new(); a.push(1.0); a.push(2.0); return a.len(); }`,
      ["rho_array_push_b"],
    );
  });

  it("an f32 element pops back through the word pop with the bitsf32 result", () => {
    // pop has no in-place expansion: the word helper hands back the raw word
    // and the call site reinterprets it as f32 (the resultConv arm).
    assertHelpers(
      `fn mk() -> Array[f32] { let mut a: Array[f32] = Array.new(); a.push(1.0); return a; }` +
        `fn main() -> i32 { let mut a = mk(); let x = a.pop(); return x as i32; }`,
      ["rho_array_pop_b"],
    );
  });

  it("mut-local receivers keep the borrowed set bodies; the string compare stays owned", () => {
    // The set mutators through a mutable local drive the borrowed twins;
    // the string compare is a read and never refused, so the owned
    // rho_str_eq body stays what a fresh call result demands.
    assertHelpers(
      `fn set() -> Set[i32] { let mut s: Set[i32] = Set.new(); s.add(1); return s; }` +
        `fn word() -> string { return "ab"; }` +
        `fn main() -> i32 {` +
        ` let mut s = set();` +
        ` s.add(2);` +
        ` let h = s.has(1);` +
        ` let r = s.remove(2);` +
        ` let eq = word() == "ab";` +
        ` let mut n = 0;` +
        ` if h { n += 1; }` +
        ` if r { n += 1; }` +
        ` if eq { n += 1; }` +
        ` return n; }`,
      ["rho_set_add_b", "rho_set_has_b", "rho_set_remove_b", "rho_str_eq"],
    );
  });

  it("a module with a pub fn exports it beside main, in the ABI's own names", () => {
    // The rich boundary: every non-main exported function is its own module
    // entry point, so the demand-driven runtime includes what it reaches.
    const names = assertHelpers(
      `pub fn double(x: i32) -> i32 { return x * 2; }` +
        `pub fn shout(s: string) -> string { return s + "!"; }` +
        `fn main() -> i32 { return double(2); }`,
      ["double", "shout"],
    );
    // The boundary plumbing rides along: the host parameter-buffer allocator
    // and the free side (the runtime's own rho_drop under its ABI name).
    assert.ok(names.includes("rho_abi_alloc"), `rich boundary allocator expected: ${names.join(", ")}`);
  });

  it("initialPages that cannot hold the static data fail at compile time, naming the page count", () => {
    // A 70 KB string literal puts the data past one 64 KiB page.
    const big = "x".repeat(70_000);
    const source = `fn main() -> i32 { let s = "${big}"; return s.len(); }`;
    assert.throws(
      () => compile(source, { build: { initialPages: 1 } }),
      /initialPages 1 cannot hold this module's static data.*needs 2 pages/,
    );
  });
});

/** The toolchain's real std tree, served through the module law's whole-tree answer. */
const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");
const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));
const STD_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/**
 * The binary's function-index facts, read off the sections: how many
 * functions the import section declares (the index space's head) and every
 * defined function's raw body bytes (locals declaration included —
 * `scanBodyCalls` reads it), in code-section order, which is the name
 * section's order too.
 */
function moduleBodies(wasm: Uint8Array): { importedFuncs: number; bodies: Uint8Array[] } {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0;
    let s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let importedFuncs = 0;
  const bodies: Uint8Array[] = [];
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, payload] = readU32(wasm, p);
    const sectionEnd = payload + size;
    p = payload;
    if (id === 2) {
      // Import section: per entry two names, then the kind byte; kind 0x00
      // is a function (its type index LEB follows), the other kinds carry
      // no function index.
      const [count, q1] = readU32(wasm, p);
      let q = q1;
      for (let i = 0; i < count; i++) {
        const [nl, a] = readU32(wasm, q);
        const [fl, c] = readU32(wasm, a + nl);
        q = c + fl;
        const kind = wasm[q++]!;
        if (kind === 0x00) {
          importedFuncs += 1;
          const [, after] = readU32(wasm, q);
          q = after;
        } else if (kind === 0x01) {
          q += 1; // the table's element type
          const lim = wasm[q++]!;
          if (lim === 0x01) q += 2; // min + max
          else q += 1; // min
        } else if (kind === 0x02) {
          const lim = wasm[q++]!;
          if (lim === 0x01) q += 2;
          else q += 1;
        } else if (kind === 0x03) {
          q += 2; // valtype + mutability
        } else if (kind === 0x04) {
          q += 2; // attribute byte + type index (the tag)
        }
      }
    } else if (id === 10) {
      const [count, q1] = readU32(wasm, p);
      let q = q1;
      for (let i = 0; i < count; i++) {
        const [size, start] = readU32(wasm, q);
        bodies.push(wasm.slice(start, start + size));
        q = start + size;
      }
    }
    p = sectionEnd;
  }
  return { importedFuncs, bodies };
}

describe("emit: hook-mode OOM coverage reaches every included bump-path helper", () => {
  // A string print drops the literal's borrow, so the text helper's edge
  // pulls `rho_drop`, and `rho_drop` pulls the disposal walk's stack push —
  // a bump-path body. The literal itself is static data, so no allocator
  // rides in. The mode law: every included bump-path body's refused-grow
  // path has its report target — hook mode answers it with the `rho.oom`
  // import exactly as trap mode answers it with the `__rho_trap` edge — so
  // the body never calls a function index the module does not carry.
  it("a manifest project importing std compiles with the OOM hook on a bump-path body and no allocator", () => {
    const project = compileProject(
      `import "std/json";\n\nfn main() -> i32 {\n  println("hi");\n  0\n}\n`,
      {
        path: "/proj/src/main.rho",
        resolve: resolveStd,
        scopes: STD_SCOPES,
        build: { oom: "hook" },
      },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
    const wasm = project.result.wasm!;
    const names = funcNames(wasm);
    // The inclusion shape under test: the walk's push is in, the allocator is not.
    assert.ok(names.includes("__rho_drop_push"), `the drop-stack push expected: ${names.join(", ")}`);
    assert.ok(!names.includes("rho_alloc"), "the literal print must not pull the allocator");
    // The import section answers the push's report: rho.oom comes first.
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice())).map(
      (i) => `${i.module}.${i.name}`,
    );
    assert.equal(imports[0], "rho.oom", `rho.oom must lead the import section: ${imports.join(", ")}`);
    // Every call in the push's body names a function the module actually has.
    // The name section names imports too, so the body slot is the absolute
    // index minus the import count.
    const { importedFuncs, bodies } = moduleBodies(wasm);
    const pushBody = bodies[names.indexOf("__rho_drop_push") - importedFuncs]!;
    const calls = scanBodyCalls(pushBody);
    assert.ok(calls.length > 0, "the push body carries its refused-grow report call");
    for (const target of calls) {
      assert.ok(
        target < importedFuncs + names.length,
        `the push body calls #${target}, outside the module's ${importedFuncs + names.length} functions`,
      );
    }
    // The trap-mode twin of the same shape stays import-free: the report is
    // the `__rho_trap` edge instead, and the module binds with WASI alone.
    const plain = compileProject(
      `import "std/json";\n\nfn main() -> i32 {\n  println("hi");\n  0\n}\n`,
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    assert.equal(plain.result.ok, true);
    const plainImports = WebAssembly.Module.imports(new WebAssembly.Module(plain.result.wasm!.slice())).map(
      (i) => `${i.module}.${i.name}`,
    );
    assert.ok(!plainImports.includes("rho.oom"), `trap mode imports no rho.oom: ${plainImports.join(", ")}`);
  });
});

describe("emit: a dead range-method user retains no core helper", () => {
  it("a dead fn using (0..n).rev() does not root the Range exported-type helper set", () => {
    // The checker materializes the compiler-provided Range on any checked
    // range value, a dead function's included; the emitter must not treat
    // that def as a user #[export] type (value structs cannot cross the
    // boundary, E0220) and seed rho_abi_alloc_obj / rho_drop / rho_alloc.
    const compiled = compile(
      [
        "fn dead(n: i32) -> i32 {",
        "  let mut s = 0;",
        "  for i in (0..n).rev() {",
        "    s = s + i;",
        "  }",
        "  s",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n"),
      { path: "/tmp/dead-rev.rho" },
    );
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const names = funcNames(compiled.wasm!);
    for (const helper of [
      "rho_alloc",
      "rho_drop",
      "rho_abi_alloc_obj",
      "__rho_drop_push",
      "__rho_drop_child",
      "__rho_stats_alloc",
    ]) {
      assert.ok(
        !names.includes(helper),
        `a dead .rev() user retained '${helper}': ${names.join(", ")}`,
      );
    }
  });
});
