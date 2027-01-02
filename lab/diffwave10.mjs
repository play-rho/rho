/**
 * covwave10 differential sweep: the mono/trait adversarial corpus across
 * the six build configurations (opt none/size/speed x SIMD surface on/off).
 * The law (tools/diffmatrix.mjs's): every configuration is identical in
 * observable results against the `none|on` oracle — stdout bytes, exit
 * status, trap-face, and `__rho_live_objects()` at exit (the RC-balance
 * law: 0 for every clean run). The oracle runs twice; a program that
 * cannot sit still is named, never judged.
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 600 -- node lab/diffwave10.mjs
 *
 * Rows print per program; the tail prints the tally. `identical` for every
 * row is the gate.
 */
import { run } from "../packages/compiler/dist/src/index.js";

/** The corpus: every green face this wave pinned, keyed for the report. */
const CORPUS = [
  {
    name: "key-collision-generic-vs-plain",
    src: `
      struct A { v: i32 }

      impl A {
        fn f[U](self, u: U) -> i64 { return 100; }
        fn f__i32(self, u: i32) -> i64 { return 200; }
      }

      fn main() -> i32 {
        let a = A { v: 1 };
        let mut acc = a.f[i32](5) + a.f__i32(5);
        let mut i = 0;
        while i < 2000 { acc += a.f(i) + a.f[i64](i as i64) + a.f__i32(i); i += 1; }
        return (acc % 251) as i32;
      }
    `,
  },
  {
    name: "key-collision-cross-type",
    src: `
      struct A { v: i32 }
      struct A__f { v: i32 }

      impl A {
        fn f__g(self) -> i32 { return self.v + 10; }
      }
      impl A__f {
        fn g(self) -> i32 { return self.v + 20; }
      }

      fn main() -> i32 {
        let mut acc = 0;
        let a: A = A { v: 1 };
        let b: A__f = A__f { v: 2 };
        for i in 0..500 { acc += a.f__g() + b.g() + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "key-collision-from-bridge",
    src: `
      struct Meters { v: i32 }
      struct Meters2 { v: i32 }

      impl From[i32] for Meters {
        fn from(e: i32) -> Meters { return Meters { v: e }; }
      }

      impl Meters2 {
        fn from__i32(self, e: i32) -> i64 { return 500; }
      }

      fn main() -> i32 {
        let m = 21 as Meters;
        let m2 = Meters2 { v: 0 };
        let mut acc = m.v + m2.from__i32(1) as i32;
        for i in 0..300 { acc += (i as Meters).v; }
        return acc % 251;
      }
    `,
  },
  {
    name: "cross-module-instances",
    src: `
      struct Wrap[T] { v: T }
      struct Mark { v: i32 }

      fn even[T](w: Wrap[T], n: i32) -> i32 {
        if n <= 0 { return 0; }
        let m = Mark { v: 1 };
        return 1 + odd(m, n - 1);
      }

      fn odd[T](m: T, n: i32) -> i32 {
        if n <= 0 { return 0; }
        let w = Wrap { v: m };
        return 1 + even(w, n - 1);
      }

      fn main() -> i32 {
        let w: Wrap[i32] = Wrap { v: 5 };
        let mut acc = 0;
        for i in 0..400 { acc += even(w, 6) + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "nested-const-widths",
    src: `
      fn gridSum[const N: i32, const M: i32](g: [[i32; N]; M]) -> i32 {
        let mut s = 0;
        for r in 0..M {
          for c in 0..N {
            s = s + g[r][c];
          }
        }
        return s;
      }

      fn main() -> i32 {
        let mut g: [[i32; 8]; 8] = [[0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]];
        let mut acc = 0;
        for r in 0..8 { for c in 0..8 { g[r][c] = r * 8 + c; } }
        for i in 0..40 { acc += gridSum[8, 8](g) + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "const-distinct-instances",
    src: `
      fn scale[const N: i32](x: i32) -> i32 { return x * N; }

      fn main() -> i32 {
        let mut acc = 0;
        for i in 0..100 { acc += scale[3](i) + scale[7](i) + scale[11](i); }
        return acc % 251;
      }
    `,
  },
  {
    name: "projection-supertrait-hops",
    src: `
      trait Base { type Item; }
      trait Mid: Base {}
      trait Top: Mid {}

      struct Store { v: i32 }

      impl Base for Store { type Item = i64; }
      impl Mid for Store {}
      impl Top for Store {}

      fn head[T: Top](x: T) -> i64 {
        let probe: T.Item = 7;
        return probe;
      }

      fn main() -> i32 {
        let s = Store { v: 1 };
        let mut acc = 0;
        for i in 0..500 { acc += head(s) as i32 + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "projection-per-instantiation",
    src: `
      trait Unit { type Step; const BASE: i32; }

      struct Meters { v: i32 }
      struct Seconds { v: i32 }

      impl Unit for Meters { type Step = i32; const BASE: i32 = 100; }
      impl Unit for Seconds { type Step = i64; const BASE: i32 = 200; }

      fn score[T: Unit](x: T) -> i64 {
        let s: T.Step = 1;
        return T.BASE as i64 + s as i64;
      }

      fn main() -> i32 {
        let m = Meters { v: 1 };
        let s = Seconds { v: 1 };
        let mut acc = 0;
        for i in 0..400 { acc += (score(m) + score(s)) as i32 + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "dyn-through-generic-body",
    src: `
      trait Speak { fn word(self) -> i32; }
      struct A2 { v: i32 }
      struct B2 { v: i32 }
      impl Speak for A2 { fn word(self) -> i32 { return self.v + 1; } }
      impl Speak for B2 { fn word(self) -> i32 { return self.v + 2; } }

      fn loudest[T: Speak](xs: Array[T]) -> i32 {
        let mut best = 0;
        for x in xs {
          let d: dyn Speak = x;
          if d.word() > best { best = d.word(); }
        }
        return best;
      }
      fn main() -> i32 {
        let a: Array[A2] = [A2 { v: 10 }, A2 { v: 20 }];
        let b: Array[B2] = [B2 { v: 30 }];
        let mut acc = 0;
        for i in 0..200 { acc += loudest(a) + loudest(b) + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "const-pattern-trait-impls",
    src: `
      trait Probe { fn id(self) -> i32; }

      struct Tile[T, const N: i32] { v: T }

      impl Probe for Tile[i32, 2] { fn id(self) -> i32 { return 2; } }
      impl Probe for Tile[i32, 5] { fn id(self) -> i32 { return 5; } }
      impl Probe for Tile[i32, 9] { fn id(self) -> i32 { return 9; } }

      fn probe[T: Probe](x: T) -> i32 { return x.id(); }

      fn main() -> i32 {
        let a: Tile[i32, 2] = Tile { v: 0 };
        let b: Tile[i32, 5] = Tile { v: 0 };
        let c: Tile[i32, 9] = Tile { v: 0 };
        let mut acc = 0;
        for i in 0..300 { acc += probe(a) + probe(b) + probe(c) + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "numeric-instance-loop",
    src: `
      fn fold[T](xs: Array[T], seed: i64) -> i64 {
        let mut acc = seed;
        for v in xs { acc = acc + v as i64; }
        return acc;
      }

      fn main() -> i32 {
        let xs: Array[i32] = Array.new(64, 3);
        let ys: Array[f64] = Array.new(64, 1.5);
        let mut acc = 0;
        for i in 0..100 { acc += (fold(xs, 0) + fold(ys, 2)) as i32 + i; }
        return acc % 251;
      }
    `,
  },
  {
    name: "simd-instance-loop",
    src: `
      fn dot[const N: i32](a: [f32; N], b: [f32; N]) -> f32 {
        let mut s: f32 = 0.0;
        for i in 0..N { s = s + a[i] * b[i]; }
        return s;
      }

      fn main() -> i32 {
        let a: [f32; 16] = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0];
        let b: [f32; 16] = [2.0; 16];
        let mut acc = 0;
        for i in 0..200 { acc += dot[16](a, b) as i32 + i; }
        return acc % 251;
      }
    `,
  },
];

const CONFIGS = [
  { key: "none|on", opt: "none", features: undefined },
  { key: "size|on", opt: "size", features: undefined },
  { key: "speed|on", opt: "speed", features: undefined },
  { key: "none|off", opt: "none", features: [] },
  { key: "size|off", opt: "size", features: [] },
  { key: "speed|off", opt: "speed", features: [] },
];

/** One observation: exit, stdout bytes, live objects. */
async function observe(src, cfg) {
  const ran = await run(src, { opt: cfg.opt, ...(cfg.features !== undefined ? { build: { features: cfg.features } } : {}) });
  if (!ran.ok) {
    return { ok: false, exit: ran.exit, stdout: ran.stdout ?? "", error: ran.error ?? "?" };
  }
  return {
    ok: true,
    exit: ran.exit,
    stdout: ran.stdout ?? "",
    live: ran.instance?.exports?.__rho_live_objects?.() ?? -1,
  };
}

let rows = 0;
let identical = 0;
let diverged = 0;
let nonComparable = 0;

for (const program of CORPUS) {
  // The oracle twice: the determinism guard.
  const o1 = await observe(program.src, CONFIGS[0]);
  const o2 = await observe(program.src, CONFIGS[0]);
  if (JSON.stringify(o1) !== JSON.stringify(o2)) {
    console.log(`[${program.name}] NONDETERMINISTIC ORACLE`);
    diverged += 1;
    rows += 6;
    continue;
  }
  let rowOk = true;
  for (const cfg of CONFIGS) {
    rows += 1;
    const obs = await observe(program.src, cfg);
    if (JSON.stringify(obs) !== JSON.stringify(o1)) {
      console.log(`[${program.name}] DIVERGED at ${cfg.key}:`);
      console.log(`  oracle: ${JSON.stringify(o1)}`);
      console.log(`  config: ${JSON.stringify(obs)}`);
      rowOk = false;
      diverged += 1;
    }
  }
  if (rowOk) {
    identical += 6;
    console.log(`[${program.name}] identical (6 configs; exit=${o1.exit} stdoutBytes=${o1.stdout.length} live=${o1.live ?? "-"})`);
  }
}

console.log(`\nSWEPT ${CORPUS.length} programs x 6 configs = ${rows} rows: ${identical} identical, ${diverged} diverged, ${nonComparable} non-comparable`);
if (diverged > 0) process.exit(1);
