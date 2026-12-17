// Third probe: exact edge shapes. Run: node probe3.mjs
import { compile, instantiateRho } from "../../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const stdUnit = (name) => readFileSync(join(repo, "std", name), "utf8");

const cases = [
  {
    name: "bare-zero-payload-annotated",
    src: `enum Cell {
  Full(Option[i32]),
  Empty,
}
fn main() -> i32 {
  let e: Cell = Empty;
  match e {
    Full(o) => o.unwrapOr(0),
    Empty => 7,
  }
}
`,
  },
  {
    name: "semicolon-after-block-iflet",
    src: `fn main() -> i32 {
  let o: Option[i32] = Some(4);
  let mut acc = 0;
  if let Some(x) = o {
    acc += x;
  };
  acc
}
`,
  },
  {
    name: "array-pop-signature",
    src: `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3);
  let v = a.pop();
  v
}
`,
  },
  {
    name: "while-let-reassigned-local",
    src: `fn main() -> i32 {
  let mut o: Option[i32] = Some(5);
  let mut total = 0;
  while let Some(x) = o {
    total += x;
    o = if x > 1 { Some(x - 1) } else { None };
  }
  total
}
`,
  },
  {
    name: "generic-update-field-listed",
    src: `struct G[T] {
  a: T,
  b: T,
}
fn main() -> i32 {
  let g = G { a: 1, b: 2 };
  let g2 = G[i32] { a: 8, ..g };
  g2.a * 10 + g2.b
}
`,
  },
  {
    name: "generic-update-base-only-annotated",
    src: `struct G[T] {
  a: T,
  b: T,
}
fn main() -> i32 {
  let g3: G[string] = G { a: "x", b: "yy" };
  let g4: G[string] = G { ..g3 };
  g4.a.len() * 10 + g4.b.len()
}
`,
  },
  {
    name: "generic-update-base-only-explicit-args",
    src: `struct G[T] {
  a: T,
  b: T,
}
fn main() -> i32 {
  let g3: G[string] = G { a: "x", b: "yy" };
  let g4 = G[string] { ..g3 };
  g4.a.len() * 10 + g4.b.len()
}
`,
  },
  {
    name: "iflet-refutable-struct-literal-field",
    src: `struct P {
  x: i32,
  y: i32,
}
fn main() -> i32 {
  let q = P { x: 3, y: 9 };
  if let P { x: 3, y } = q {
    y
  } else {
    -1
  }
}
`,
  },
  {
    name: "whilelet-labeled-continue-only",
    src: `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  loop1: while let Some(c) = "abAB".charAt(i) {
    i += 1;
    if c == 'a' || c == 'A' {
      continue loop1;
    }
    n += 1;
  }
  n * 10 + i
}
`,
  },
  {
    name: "question-inside-loop-in-result-main",
    src: `fn step(n: i32) -> Result[i32, string] {
  Result::Ok(n + 1)
}
fn main() -> Result[i32, string] {
  let mut t = 0;
  for i in 0..4 {
    t += step(i)?;
  }
  Result::Ok(t)
}
`,
  },
  {
    name: "opt-methods-on-map-get-chain",
    src: `fn main() -> i32 {
  let m: Map[string, i32] = Map.new();
  m.set("k", 5);
  let doubled: Option[i32] = m.get("k").map(fn(v: i32) -> i32 { v * 2 });
  let flat = m.get("k").andThen(fn(v: i32) -> Option[i32] { if v > 3 { Some(v * 10) } else { None } });
  let miss = m.get("nope").unwrapOr(1);
  doubled.unwrapOr(0) + flat.unwrapOr(0) + miss
}
`,
  },
  {
    name: "result-map-chain-ok",
    src: `fn main() -> i32 {
  let r: Result[i32, string] = Result::Ok(4);
  let a = r.map(fn(v: i32) -> i32 { v + 1 });
  let b = a.andThen(fn(v: i32) -> Result[i32, string] { if v > 4 { Result::Ok(v * 10) } else { Result::Err("small") } });
  let c = b.mapErr(fn(e: string) -> i32 { e.len() });
  c.unwrapOr(0)
}
`,
  },
  {
    name: "math-in-expression-positions",
    src: `import "../math.rho";

fn main() -> i32 {
  let mut acc = 0;
  let t = math::pi() * 2.0;
  if t > 6.0 && t < 7.0 {
    acc += 1;
  }
  acc += (math::e() * 10.0) as i32;
  let root = math::sqrt(16.0);
  acc += root as i32;
  for i in 0..3 {
    acc += math::abs(0.0 - (i as f64)) as i32;
  }
  acc
}
`,
    std: ["math"],
  },
];

let bad = 0;
for (const c of cases) {
  try {
    let run;
    const opts = c.src.includes("import")
      ? { resolve: (p) => (c.std ?? ["math"]).map((u) => `${u}.rho`).includes(p.replace(/^.*\//, "")) ? stdUnit(p.replace(/^.*\//, "")) : null }
      : undefined;
    const cc = compile(c.src, opts);
    if (!cc.ok) {
      console.log(`FAIL ${c.name}: compile: ${cc.diagnostics[0]?.message}`);
      bad++;
      continue;
    }
    const inst = await instantiateRho(cc.wasm.slice(), () => {});
    run = inst.exports.main();
    console.log(`ok   ${c.name}: main()=${run}`);
  } catch (e) {
    console.log(`FAIL ${c.name}: threw: ${e.message}`);
    bad++;
  }
}
