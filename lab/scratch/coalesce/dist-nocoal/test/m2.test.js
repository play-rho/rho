import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format } from "../src/index.js";
// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS = {
    wasi_snapshot_preview1: { proc_exit: () => undefined },
    rho: { oom: () => { throw new Error("out of memory"); } },
};
async function runMain(source) {
    const compiled = compile(source);
    assert.equal(compiled.ok, true, `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
    assert.ok(compiled.wasm);
    assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed");
    const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
    const main = instance.exports["main"];
    const live = instance.exports["__rho_live_objects"];
    assert.equal(typeof main, "function", "missing exported main");
    const result = main();
    const liveObjects = live();
    return { result, liveObjects };
}
describe("M2 features", () => {
    it("formats rho source deterministically and idempotently", () => {
        const messy = `
struct   Point{x:i32,y:i32,}
trait Measurable{fn norm2(self)->i32;}
impl Measurable for Point{fn norm2(self)->i32{self.x*self.x+self.y*self.y}}
fn main()->i32{let p=Point{x:3,y:4};p.norm2()}
`;
        const first = format(messy);
        const second = format(first);
        assert.equal(second, first, "format() must be idempotent");
        assert.ok(first.includes("struct Point {\n  x: i32,\n  y: i32,\n}"));
        assert.ok(first.includes("trait Measurable {\n  fn norm2(self) -> i32;\n}"));
        assert.ok(first.includes("impl Measurable for Point {"));
        assert.ok(first.includes("self.x * self.x + self.y * self.y"));
    });
    it("executes trait impl and inherent impl method calls with zero leaks", async () => {
        const src = `
      struct Vec2 { x: i32, y: i32 }

      trait Norm {
        fn norm2(self) -> i32;
      }

      impl Norm for Vec2 {
        fn norm2(self) -> i32 {
          self.x * self.x + self.y * self.y
        }
      }

      impl Vec2 {
        fn add_xy(self, dx: i32, dy: i32) -> i32 {
          self.x + dx + self.y + dy
        }
      }

      fn main() -> i32 {
        let v = Vec2 { x: 3, y: 4 };
        let a = v.norm2();
        let b = v.add_xy(10, 20);
        a + b
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 25 + 37);
        assert.equal(liveObjects, 0);
    });
    it("reports missing trait methods during type checking", () => {
        const src = `
      struct Foo { a: i32 }
      trait Bar {
        fn required_method(self) -> i32;
      }
      impl Bar for Foo {}
    `;
        const res = check(src);
        assert.equal(res.ok, false);
        assert.ok(res.diagnostics.some((d) => d.message.includes("missing method 'required_method'")));
    });
    it("supports built-in Option[T], Result[T, E], and ? operator (Ok and Err paths)", async () => {
        const src = `
      fn safe_div(a: i32, b: i32) -> Result[i32, string] {
        if b == 0 {
          return Result::Err("div by zero");
        }
        Result::Ok(a / b)
      }

      fn compute(a: i32, b: i32, c: i32) -> Result[i32, string] {
        let x = safe_div(a, b)?;
        let y = safe_div(x, c)?;
        Result::Ok(y + 1)
      }

      fn unwrap_or(r: Result[i32, string], fallback: i32) -> i32 {
        match r {
          Result::Ok(v) => v,
          Result::Err(_) => fallback,
        }
      }

      fn main() -> i32 {
        let ok_val = unwrap_or(compute(100, 5, 2), -1);
        let err_val = unwrap_or(compute(100, 0, 2), -1);
        ok_val * 100 + (err_val + 2)
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // compute(100, 5, 2) = Ok(11), compute(100, 0, 2) = Err -> fallback -1 => 11 * 100 + 1 = 1101
        assert.equal(result, 1101);
        assert.equal(liveObjects, 0);
    });
    it("supports ? with a string Ok payload: move out, chained call, two in one fn, zero leaks", async () => {
        const src = `
      fn get() -> Result[string, string] {
        Result::Ok("hello")
      }

      // The shape the JSON demo needed: bind the heap payload, read it, wrap.
      fn use_r() -> Result[i32, string] {
        let p = get()?;
        Result::Ok(p.len() as i32)
      }

      // Method call directly on the try expression.
      fn chained() -> Result[i32, string] {
        let n = get()?.len();
        Result::Ok(n as i32)
      }

      fn two() -> Result[i32, string] {
        let a = get()?;
        let b = get()?;
        Result::Ok((a.len() + b.len()) as i32)
      }

      fn main() -> i32 {
        let a = match use_r() {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        let b = match chained() {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        let c = match two() {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        a * 100 + b * 10 + c
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // use_r = 5 ("hello"), chained = 5, two = 10 (5 + 5) => 560
        assert.equal(result, 560);
        assert.equal(liveObjects, 0);
    });
    it("supports ? with an Array Ok payload with zero leaks", async () => {
        const src = `
      fn make() -> Result[Array[i32], string] {
        let xs: Array[i32] = array_new();
        xs.push(3);
        Result::Ok(xs)
      }

      fn keep() -> Result[i32, string] {
        let a = make()?;
        a.push(4);
        Result::Ok(a.len() as i32)
      }

      fn main() -> i32 {
        match keep() {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        }
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // [3] grows to [3, 4] => len 2
        assert.equal(result, 2);
        assert.equal(liveObjects, 0);
    });
    it("supports ? with struct Ok payloads (scalar-only and heap-holding) with zero leaks", async () => {
        const src = `
      struct P { x: i32, y: i32 }
      struct H { name: string, n: i32 }
      struct JErr { msg: string, pos: i32 }

      fn scalar_payload(r: Result[P, JErr]) -> Result[i32, JErr] {
        let p = r?;
        Result::Ok(p.x + p.y)
      }

      fn heap_field_read(r: Result[H, JErr]) -> Result[i32, JErr] {
        let h = r?;
        Result::Ok(h.name.len() as i32 + h.n)
      }

      fn main() -> i32 {
        let a = match scalar_payload(Result::Ok(P { x: 2, y: 3 })) {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        let b = match heap_field_read(Result::Ok(H { name: "abcd", n: 10 })) {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        a * 10 + b
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // scalar: 2 + 3 = 5; heap field read: 4 + 10 = 14 => 64
        assert.equal(result, 64);
        assert.equal(liveObjects, 0);
    });
    it("propagates ? through the Err path of an aggregate Result and drops the payload with zero leaks", async () => {
        const src = `
      fn get(fail: bool) -> Result[string, string] {
        if fail {
          return Result::Err("boom");
        }
        Result::Ok("abcdef")
      }

      fn take(fail: bool) -> Result[i32, string] {
        let s = get(fail)?;
        Result::Ok(s.len())
      }

      fn main() -> i32 {
        let ok_val = match take(false) {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        let err_val = match take(true) {
          Result::Ok(n) => n,
          Result::Err(e) => e.len(),
        };
        ok_val * 10 + err_val
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // take(false) = 6 ("abcdef"); take(true) propagates Err("boom") => 4 => 64
        assert.equal(result, 64);
        assert.equal(liveObjects, 0);
    });
    it("supports ? inside a loop with a fresh value per iteration and zero leaks", async () => {
        const src = `
      fn pick(i: i32, fail_first: bool) -> Result[string, string] {
        if fail_first && i == 0 {
          return Result::Err("zero");
        }
        Result::Ok("iter")
      }

      fn loopwork(fail_first: bool) -> Result[i32, string] {
        let mut total = 0;
        let mut i = 0;
        while i < 3 {
          let s = pick(i, fail_first)?;
          total = total + s.len() as i32;
          i = i + 1;
        }
        Result::Ok(total)
      }

      fn main() -> i32 {
        let ok_val = match loopwork(false) {
          Result::Ok(n) => n,
          Result::Err(_) => -1,
        };
        let err_val = match loopwork(true) {
          Result::Ok(n) => n,
          Result::Err(e) => e.len(),
        };
        ok_val * 10 + err_val
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // 3 iterations x len("iter") = 12; failing run propagates len("zero") = 4 => 124
        assert.equal(result, 124);
        assert.equal(liveObjects, 0);
    });
    it("keeps the explicit-match workaround (pre-declared mut dummies) compiling with zero leaks", async () => {
        const src = `
      struct Parsed {
        val: Array[string],
        pos: i32,
      }

      struct JErr {
        msg: string,
        pos: i32,
      }

      fn step(r: Result[Parsed, JErr]) -> Result[Parsed, JErr] {
        let mut v: Array[string] = array_new();
        let mut q: i32 = 0;
        match r {
          Result::Ok(p) => {
            v = p.val;
            q = p.pos;
          },
          Result::Err(e) => {
            return Result::Err(e);
          },
        }
        Result::Ok(Parsed { val: v, pos: q + 1 })
      }

      fn main() -> i32 {
        let arr: Array[string] = array_new();
        arr.push("x");
        match step(Result::Ok(Parsed { val: arr, pos: 7 })) {
          Result::Ok(p) => p.pos,
          Result::Err(_) => -1,
        }
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // pos 7 + 1 = 8
        assert.equal(result, 8);
        assert.equal(liveObjects, 0);
    });
    it("supports weak[T] upgrade while alive and returns None after strong drop with zero leaks", async () => {
        const src = `
      struct Node { val: i32 }

      fn upgrade_val(w: weak[Node]) -> i32 {
        let opt = weak_upgrade(w);
        match opt {
          Option::Some(n) => n.val,
          Option::None => -1,
        }
      }

      fn main() -> i32 {
        let mut n = Node { val: 42 };
        let w = weak_new(n);
        let alive = upgrade_val(w);
        // Overwrite n so the original Node's strong_rc drops to 0 while w still holds weak_rc = 1
        n = Node { val: 99 };
        let dead = upgrade_val(w);
        alive * 10 + (dead + 2)
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // alive = 42, dead = -1 => 42 * 10 + 1 = 421
        assert.equal(result, 421);
        assert.equal(liveObjects, 0);
    });
    it("supports Array[i32] and Array[string] with growth and zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let a: Array[i32] = array_new();
        let mut i = 0;
        while i < 10 {
          a.push(i * 2);
          i += 1;
        }
        a.set(0, 100);
        let last = a.pop();
        let sum = a.get(0) + a.get(5) + last + a.len();

        let s: Array[string] = array_new();
        s.push("hello");
        s.push("world");
        s.set(1, "rho");
        let slen = s.get(0).len() + s.get(1).len() + s.len();

        sum + slen
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // a: [100, 2, 4, 6, 8, 10, 12, 14, 16], popped 18, len=9 => sum = 100 + 10 + 18 + 9 = 137
        // s: ["hello", "rho"] => slen = 5 + 3 + 2 = 10
        assert.equal(result, 147);
        assert.equal(liveObjects, 0);
    });
    it("supports Bytes push, get, len with growth and zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let b = bytes_new();
        let mut i = 0;
        while i < 16 {
          bytes_push(b, 65 + i);
          i += 1;
        }
        bytes_get(b, 0) + bytes_get(b, 15) + bytes_len(b)
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 65 + 80 + 16);
        assert.equal(liveObjects, 0);
    });
    it("supports Map[string, i32] with set, overwrite, get, has, len and zero leaks", async () => {
        const src = `
      fn unwrap_opt(o: Option[i32], def: i32) -> i32 {
        match o {
          Some(v) => v,
          None => def,
        }
      }

      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        m.set("alpha", 10);
        m.set("beta", 20);
        m.set("alpha", 15);
        let a = unwrap_opt(m.get("alpha"), 0);
        let b = unwrap_opt(m.get("beta"), 0);
        let c = unwrap_opt(m.get("gamma"), 99);
        let h1 = if m.has("beta") { 1 } else { 0 };
        let h2 = if m.has("gamma") { 1 } else { 0 };
        a + b + c + h1 * 10 + h2 + m.len()
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // 15 + 20 + 99 + 10 + 0 + 2 = 146
        assert.equal(result, 146);
        assert.equal(liveObjects, 0);
    });
    it("supports Set[i32] and Set[string] with deduplication and zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let s: Set[i32] = set_new();
        s.add(1);
        s.add(2);
        s.add(2);
        s.add(3);
        let c1 = s.len() + if s.has(2) { 10 } else { 0 } + if s.has(9) { 100 } else { 0 };

        let ss: Set[string] = set_new();
        ss.add("foo");
        ss.add("bar");
        ss.add("foo");
        let c2 = ss.len() + if ss.has("bar") { 20 } else { 0 };

        c1 + c2
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // c1 = 3 + 10 + 0 = 13, c2 = 2 + 20 = 22 => 35
        assert.equal(result, 35);
        assert.equal(liveObjects, 0);
    });
    it("supports string equality (==, !=) and str_len with zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let a = "hello";
        let b = "hello";
        let c = "world";
        let eq1 = if a == b { 1 } else { 0 };
        let eq2 = if a == c { 10 } else { 0 };
        let ne1 = if a != c { 100 } else { 0 };
        let ne2 = if a != b { 1000 } else { 0 };
        eq1 + eq2 + ne1 + ne2 + str_len(a)
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 1 + 0 + 100 + 0 + 5);
        assert.equal(liveObjects, 0);
    });
    it("grows a string-keyed map past several rehashes with zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        while i < 300 {
          m.set("entry-\${i}", i + 1);
          i += 1;
        }
        let mut total = 0;
        let mut j = 0;
        while j < 300 {
          let v = match m.get("entry-\${j}") { Some(x) => x, None => 0 };
          total += v;
          j += 1;
        }
        let miss = match m.get("entry-300") { Some(x) => x, None => 0 };
        total - miss + m.len()
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, (300 * 301) / 2 + 300);
        assert.equal(liveObjects, 0);
    });
    it("supports i32, i64, byte, char and bool keys with zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let mi: Map[i32, i32] = map_new();
        mi.set(5, 50);
        mi.set(-7, 70);
        mi.set(1000000, 10);
        let i = match mi.get(5) { Some(x) => x, None => 0 }
          + match mi.get(-7) { Some(x) => x, None => 0 }
          + match mi.get(1000000) { Some(x) => x, None => 0 };

        let ml: Map[i64, i32] = map_new();
        ml.set(1i64, 1);
        ml.set(4294967296i64, 2);
        ml.set(-1i64, 3);
        let l = match ml.get(1i64) { Some(x) => x, None => 0 }
          + match ml.get(4294967296i64) { Some(x) => x, None => 0 }
          + match ml.get(-1i64) { Some(x) => x, None => 0 };

        let mb: Map[byte, i32] = map_new();
        mb.set(200byte, 4);
        let b = match mb.get(200byte) { Some(x) => x, None => 0 };

        let mc: Map[char, i32] = map_new();
        mc.set('x', 5);
        let c = match mc.get('x') { Some(x) => x, None => 0 };

        let mbool: Map[bool, i32] = map_new();
        mbool.set(true, 6);
        mbool.set(false, 7);
        let bo = match mbool.get(true) { Some(x) => x, None => 0 }
          + match mbool.get(false) { Some(x) => x, None => 0 };

        i + l * 10 + b * 100 + c * 1000 + bo * 10000
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // 130 + 6*10 + 4*100 + 5*1000 + 13*10000
        assert.equal(result, 135590);
        assert.equal(liveObjects, 0);
    });
    it("keeps crafted FNV-1a collision keys distinct with zero leaks", async () => {
        // Find two strings whose FNV-1a hashes collide (the runtime must fall
        // back to full key comparison, never trust the cached hash alone).
        const fnv1a = (bytes) => {
            let h = 2166136261;
            for (const b of bytes)
                h = Math.imul(h ^ b, 16777619);
            return h >>> 0;
        };
        const seen = new Map();
        let collA = "";
        let collB = "";
        for (let n = 0; collB === "" && n < 1_000_000; n++) {
            const s = `c${n}${String.fromCharCode(97 + (n % 26))}`;
            const h = fnv1a(Array.from(new TextEncoder().encode(s)));
            const other = seen.get(h);
            if (other !== undefined && other !== s) {
                collA = other;
                collB = s;
            }
            else {
                seen.set(h, s);
            }
        }
        assert.notEqual(collB, "", "test bug: no collision found");
        assert.equal(fnv1a(Array.from(new TextEncoder().encode(collA))), fnv1a(Array.from(new TextEncoder().encode(collB))));
        const src = `
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        m.set("${collA}", 11);
        m.set("${collB}", 22);
        let a = match m.get("${collA}") { Some(x) => x, None => 0 };
        let b = match m.get("${collB}") { Some(x) => x, None => 0 };
        a * 100 + b + m.len()
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 1124);
        assert.equal(liveObjects, 0);
    });
    it("removes map entries and set members, reporting hits and misses", async () => {
        const src = `
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        m.set("x", 10);
        m.set("y", 20);
        let hit = if m.remove("x") { 1 } else { 0 };
        let repeat = if m.remove("x") { 1 } else { 0 };
        let absent = if m.remove("nope") { 1 } else { 0 };
        let after = match m.get("x") { Some(v) => v, None => -1 };
        m.set("x", 30);
        let back = match m.get("x") { Some(v) => v, None => -1 };

        let s: Set[i32] = set_new();
        s.add(1);
        s.add(2);
        s.add(2);
        let sHit = if s.remove(2) { 1 } else { 0 };
        let sRepeat = if s.remove(2) { 1 } else { 0 };
        let sAbsent = if s.remove(9) { 1 } else { 0 };
        let sHas = if s.has(2) { 1 } else { 0 };
        s.add(2);
        let sBack = if s.has(2) { 1 } else { 0 };

        hit * 100000 + repeat * 10000 + absent * 1000 + after * 100 + back * 10
          + sHit + sRepeat * 10 + sAbsent * 100 + sHas * 1000 + sBack * 10000
          + m.len() * 1000000 + s.len() * 10000000
      }
    `;
        const { result, liveObjects } = await runMain(src);
        // map: 1,0,0,-1,30 len2; set: 1,0,0,0,1 len2
        assert.equal(result, 100000 + 0 + 0 - 100 + 300 + 1 + 0 + 0 + 0 + 10000 + 2000000 + 20000000);
        assert.equal(liveObjects, 0);
    });
    it("holds heap values and lives inside structs with zero leaks", async () => {
        const src = `
      struct Registry {
        names: Map[string, string],
        count: i32,
      }

      fn main() -> i32 {
        let r = Registry { names: map_new(), count: 0 };
        r.names.set("a", "alpha");
        r.names.set("b", "beta");
        r.names.set("a", "alpha2");
        let a = match r.names.get("a") { Some(v) => v.len(), None => 0 };
        let b = match r.names.get("b") { Some(v) => v.len(), None => 0 };
        a + b + r.count + r.names.len()
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 6 + 4 + 0 + 2);
        assert.equal(liveObjects, 0);
    });
    it("survives heavy insert/remove churn with zero leaks", async () => {
        const src = `
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        while i < 2000 {
          m.set("k\${i}", i);
          i += 1;
        }
        let mut removed = 0;
        let mut j = 0;
        while j < 2000 {
          if m.remove("k\${j}") { removed += 1; }
          j += 1;
        }
        let ghost = if m.remove("ghost") { 1 } else { 0 };
        removed / 2 + ghost + m.len()
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 1000);
        assert.equal(liveObjects, 0);
    });
    it("interpolates brace-delimited bodies — blocks, if, match, struct literals", async () => {
        const src = `
      struct P { x: i32 }

      fn main() -> i32 {
        let a = "x=\${ {5} }";
        let b = "\${ { let q = 7; q } }";
        let c = "\${ if true { 1 } else { 2 } }";
        let d = "\${ if false { 1 } else { 2 } }";
        let n = 3;
        let e = "\${ match n { _ => 5 } }";
        let p = P { x: 9 };
        let f = "v=\${ P { x: 9 }.x } w=\${ p.x }";
        let mut r = 0;
        if a == "x=5" { r += 1; }
        if b == "7" { r += 10; }
        if c == "1" { r += 100; }
        if d == "2" { r += 1000; }
        if e == "5" { r += 10000; }
        if f == "v=9 w=9" { r += 100000; }
        return r;
      }
    `;
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 111111);
        assert.equal(liveObjects, 0);
    });
    it("runs the numeric suffix matrix over hex literals with exact values", async () => {
        const src = `
      fn main() -> i32 {
        let b = 0xFFbyte;
        let i = 0xFFi32;
        let l = 0xFFi64;
        let fs: f32 = 0xFFf32;
        let fd: f64 = 0xFFf64;
        let sum = b as i32 + i + l as i32 + fs as i32 + fd as i32;
        let sep = 0x_F_F_byte;
        return sum * 2 + sep as i32;
      }
    `;
        // (255 * 5) * 2 + 255
        const { result, liveObjects } = await runMain(src);
        assert.equal(result, 2805);
        assert.equal(liveObjects, 0);
    });
    it("rejects out-of-range suffixed literals, hex included, with the range error", () => {
        for (const bad of ["256byte", "0x100byte", "0x100000000i32"]) {
            const result = check(`fn main() -> i32 {\n  let x = ${bad};\n  return 0;\n}\n`);
            assert.equal(result.ok, false, `${bad} must not check`);
            assert.ok(result.diagnostics.some((d) => d.message.includes("is out of range")), `${bad}: expected a range error, got: ${result.diagnostics.map((d) => d.message).join("; ")}`);
        }
    });
    it("rejects unhashable Map keys and Set elements with a clear error", () => {
        const cases = [
            ["Map[Point, i32]", "Point"],
            ["Map[f64, i32]", "f64"],
            ["Map[Array[i32], i32]", "Array[i32]"],
            ["Map[Map[i32, i32], i32]", "Map[i32, i32]"],
            ["Set[Point]", "Point"],
            ["Set[weak[string]]", "weak[string]"],
            ["Set[unit]", "unit"],
        ];
        for (const [generic, printed] of cases) {
            const src = `
        struct Point { x: i32, y: i32 }

        fn main() -> i32 {
          let m: ${generic} = map_new();
          0
        }
      `;
            const result = check(src);
            assert.equal(result.ok, false, `${generic} must not check`);
            const messages = result.diagnostics.map((d) => d.message).join("\n");
            assert.ok(messages.includes("cannot be hashed"), `${generic}: expected the hashable-key error, got: ${messages}`);
            assert.ok(messages.includes(printed), `${generic}: expected '${printed}' named in: ${messages}`);
        }
    });
});
describe("map remove + reinsert cycles", () => {
    it("keeps reinserted values exact and leaves nothing live after 500 cycles", async () => {
        const { result, liveObjects } = await runMain(`
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        while i < 500 {
          m.set("key", i);
          if m.remove("key") != true { return -1; }
          m.set("key", i * 2);
          let probe = match m.get("key") { Some(v) => v, None => -1000000 };
          if probe != i * 2 { return -2; }
          if m.remove("key") != true { return -3; }
          i += 1;
        }
        if m.len() != 0 { return -4; }
        return m.len();
      }
    `);
        assert.equal(result, 0);
        assert.equal(liveObjects, 0);
    });
    it("survives 10,000 rounds of set/get/remove churn over rotating keys", async () => {
        // Heavy mixing leaves tombstones in the hash table. The laws pinned here:
        // lookups through tombstone-heavy buckets stay exact, a removed key reads
        // as gone, a never-inserted key never reads as present, periodic
        // re-inserts overwrite cleanly, and the table ends empty with nothing
        // live — tombstones must neither corrupt results nor leak. Rotating keys
        // of four different lengths spread the churn over several buckets.
        const { result, liveObjects } = await runMain(`
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        let mut checksum = 0;
        while i < 10_000 {
          let k = match i % 4 { 0 => "a", 1 => "bb", 2 => "ccc", _ => "dddd" };
          m.set(k, i);
          let got = match m.get(k) { Some(v) => v, None => -1 };
          if got != i { return -1; }
          if m.remove(k) != true { return -2; }
          if m.has(k) { return -3; }
          if m.has("zzzz") { return -4; }
          if i % 10 == 0 {
            m.set(k, i);
            checksum += match m.get(k) { Some(v) => v, None => 0 };
          }
          i += 1;
        }
        if m.len() != 0 { return -5; }
        return checksum;
      }
    `);
        // checksum = 0 + 10 + 20 + ... + 9990 = 10 * (0 + 1 + ... + 999).
        assert.equal(result, 4995000);
        assert.equal(liveObjects, 0);
    });
});
//# sourceMappingURL=m2.test.js.map