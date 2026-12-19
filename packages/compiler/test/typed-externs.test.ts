/**
 * The typed extern imports: `run`/`instantiateRho`'s `typedImports` option,
 * where a rich `string`/`Bytes`/`Array[byte]` extern value crosses as its
 * natural JS shape both ways and no host callback ever sees a linear-memory
 * address — the raw pointer/alloc law stays available through `imports` and
 * wins a (module, field) pair both options name. The pins drive the real
 * pipeline: every string here crosses the compiled module's own borrow and
 * alloc paths, and the leak counter judges each scenario's ownership.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, run, typedExternImports } from "../src/index.js";

describe("typedImports: strings both ways", () => {
  it("a string parameter arrives decoded and a string result is allocated for the module", async () => {
    const seen: string[] = [];
    const ran = await run(
      `
      extern "env" fn shout(s: string) -> string;
      fn main() -> i32 {
        let out = shout("héllo");
        println(out);
        out.len() as i32
      }
    `,
      {
        typedImports: {
          env: {
            shout: (s: string) => {
              seen.push(s);
              return s + "!";
            },
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.deepEqual(seen, ["héllo"], "the parameter decoded per the non-fatal UTF-8 law");
    assert.equal(ran.stdout, "héllo!\n", "the module read the host's allocated string result");
    assert.equal(ran.value, 7, "héllo! is 7 UTF-8 bytes");
    assert.equal((ran.instance!.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an empty string result crosses as a real empty string", async () => {
    const ran = await run(
      `
      extern "env" fn pick(flag: bool) -> string;
      fn main() -> i32 {
        let s = pick(true);
        if s != "" { return -1; }
        s.len() as i32
      }
    `,
      { typedImports: { env: { pick: () => "" } } },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 0);
    assert.equal((ran.instance!.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a null result reports allocation failure and the run names the reason at its site", async () => {
    const ran = await run(
      `
      extern "env" fn fetch() -> string;
      fn main() -> i32 {
        fetch().len() as i32
      }
    `,
      { typedImports: { env: { fetch: () => null } } },
    );
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, 1);
    assert.match(
      ran.error!,
      /the extern host function returned no result \(null\) at 4:9/,
      "the kind-6 record surfaces with its call site",
    );
  });
});

describe("typedImports: byte buffers both ways", () => {
  it("Bytes and Array[byte] parameters arrive as copies the host may retain", async () => {
    const kept: Uint8Array[] = [];
    const ran = await run(
      `
      extern "env" fn take(b: Bytes, a: Array[byte]) -> i32;
      fn main() -> i32 {
        let mut b = bytes_new();
        b.push(250);
        b.push(9);
        let mut a: Array[byte] = array_new();
        a.push(7);
        let r = take(b, a);
        if b.get(0) != 250 { return -1; }
        if a.get(0) != 7 { return -2; }
        r
      }
    `,
      {
        typedImports: {
          env: {
            take: (b: Uint8Array, a: Uint8Array) => {
              // Snapshot at call time, then mutate the received arrays: a
              // copy may be retained and written freely, and neither touches
              // the module's own objects.
              kept.push(Uint8Array.from(b), Uint8Array.from(a));
              b[0] = 0;
              a[0] = 0;
              return b.length * 10 + a.length;
            },
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.deepEqual(kept[0], Uint8Array.from([250, 9]), "the Bytes payload copied out");
    assert.deepEqual(kept[1], Uint8Array.from([7]), "the Array[byte] payload copied out");
    assert.equal(ran.value, 21);
    assert.equal((ran.instance!.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a Bytes result crosses back, reads element-wise, and releases exactly once", async () => {
    const ran = await run(
      `
      extern "env" fn fetch() -> Bytes;
      fn main() -> i32 {
        let got = fetch();
        let mut total = 0;
        let mut i = 0;
        while i < got.len() {
          total += got.get(i) as i32;
          i += 1;
        }
        total
      }
    `,
      { typedImports: { env: { fetch: () => Uint8Array.from([9, 8, 7]) } } },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 24);
    assert.equal((ran.instance!.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("an Array[byte] result keeps the array law: the module may push past it", async () => {
    const ran = await run(
      `
      extern "env" fn rows() -> Array[byte];
      fn main() -> i32 {
        let mut a = rows();
        a.push(100);
        a.get(2) as i32
      }
    `,
      { typedImports: { env: { rows: () => Uint8Array.from([5, 6]) } } },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 100);
    assert.equal((ran.instance!.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("typedImports: scalars", () => {
  it("bool crosses as a JS boolean both ways; i64 as bigint; the rest by value", async () => {
    const seen: unknown[] = [];
    const ran = await run(
      `
      extern "env" fn probe(b: bool, n: i64, c: char, y: byte, f: f64) -> bool;
      fn main() -> i32 {
        if probe(true, -5i64, 'A', 200byte, 1.5) {
          return 1;
        }
        0
      }
    `,
      {
        typedImports: {
          env: {
            probe: (b: boolean, n: bigint, c: number, y: number, f: number) => {
              seen.push(b, n, c, y, f);
              return !b;
            },
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.deepEqual(seen, [true, -5n, 65, 200, 1.5]);
    assert.equal(ran.value, 0, "the typed false crossed back as the wasm zero");
  });

  it("a unit result's return value is ignored", async () => {
    let calls = 0;
    const ran = await run(
      `
      extern "env" fn tick();
      fn main() -> i32 {
        tick();
        tick();
        0
      }
    `,
      {
        typedImports: {
          env: {
            tick: () => {
              calls += 1;
              return "ignored";
            },
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(calls, 2);
  });

  it("a non-boolean answer to a bool result is a TypeError naming the import", async () => {
    const ran = await run(
      `
      extern "env" fn isBig(n: i32) -> bool;
      fn main() -> i32 {
        if isBig(5) { 1 } else { 0 }
      }
    `,
      { typedImports: { env: { isBig: () => 1 } } },
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /env\.isBig: the result must be a boolean/);
  });
});

describe("typedImports: the raw law stays beside it", () => {
  it("a rich result answered with a wrong JS value is a TypeError naming the import", async () => {
    const ran = await run(
      `
      extern "env" fn tag(name: string) -> string;
      fn main() -> i32 {
        tag("x").len() as i32
      }
    `,
      { typedImports: { env: { tag: () => 42 } } },
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /env\.tag: the result must be a string/);
  });

  it("raw imports win a (module, field) pair both options name", async () => {
    let typedCalls = 0;
    let rawSaw: unknown;
    const ran = await run(
      `
      extern "env" fn peek(n: i32) -> i32;
      fn main() -> i32 { peek(3) }
    `,
      {
        imports: {
          env: {
            peek: (p: number) => {
              rawSaw = p;
              return p * 2;
            },
          },
        },
        typedImports: {
          env: {
            peek: () => {
              typedCalls += 1;
              return 0;
            },
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 6);
    assert.equal(typedCalls, 0, "the raw form bound the pair");
    assert.equal(rawSaw, 3);
  });

  it("a declared extern the typed table does not cover stays unbound: the named missing-import error", async () => {
    const ran = await run(
      `
      extern "env" fn needed(n: i32) -> i32;
      extern "env" fn covered(n: i32) -> i32;
      fn main() -> i32 { needed(1) + covered(2) }
    `,
      { typedImports: { env: { covered: (n: number) => n } } },
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /env\.needed/);
    assert.doesNotMatch(ran.error!, /env\.covered/, "the covered pair is not named");
  });

  it("a typed table entry no declaration names is ignored", async () => {
    const ran = await run(
      `
      extern "env" fn real(n: i32) -> i32;
      fn main() -> i32 { real(4) }
    `,
      {
        typedImports: {
          env: {
            real: (n: number) => n * 3,
            typo: (n: number) => n,
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 12);
  });
});

describe("typedImports: qualified externs and the standalone wrapper", () => {
  it("an extern declared in an imported file binds by its plain name", async () => {
    const ran = await run(
      'import "lib.rho";\nfn main() -> i32 { lib::shout("ab").len() as i32 }',
      {
        path: "main.rho",
        resolve: (p: string) => (p === "lib.rho" ? 'extern "env" fn shout(s: string) -> string;' : null),
        typedImports: {
          env: {
            shout: (s: string) => s + s,
          },
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 4, "the qualified env.lib::shout import marshaled through env.shout");
  });

  it("typedExternImports standalone: attach-less table for an extern-free module is empty", () => {
    const compiled = compile('pub fn add(a: i32, b: i32) -> i32 { a + b }');
    assert.equal(compiled.ok, true);
    const typed = typedExternImports(compiled.wasm!, { env: { any: () => 0 } });
    assert.deepEqual(Object.keys(typed.imports), [], "no declarations, nothing wrapped");
    typed.attach(undefined as unknown as WebAssembly.Instance); // a no-op attach
  });

  it("instantiateRho takes typedImports directly and the module reads the result", async () => {
    const compiled = compile(
      `
      extern "env" fn greet(name: string) -> string;
      pub fn hello() -> string { greet("rho") }
      fn main() -> i32 {
        let s = hello();
        println(s);
        s.len() as i32
      }
    `,
    );
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {}, () => null, {
      typedImports: {
        env: {
          greet: (name: string) => `hi ${name}`,
        },
      },
    });
    const ret = (instance.exports["main"] as () => number)();
    assert.equal(ret, 6, "hi rho is 6 bytes");
    assert.equal(
      (instance.exports["__rho_live_objects"] as () => number)(),
      0,
      "the host-allocated result released exactly once",
    );
  });
});
