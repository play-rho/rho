// Second spelling probe: shapes the generators will emit. Run: node probe2.mjs
import { compile, instantiateRho, compileProject } from "../../../../packages/compiler/dist/src/index.js";

const cases = [
  // bare user enum ctor inside its own unit
  {
    name: "bare-own-unit-ctor",
    src: `enum Cell {
  Full(Option[i32]),
  Empty,
}
fn main() -> i32 {
  let c = Full(Some(9));
  let e = Empty;
  match c {
    Full(o) => o.unwrapOr(0),
    Empty => 1000,
  }
}
`,
    want: 9,
  },
  // qualified user ctor in own unit (mixed spellings)
  {
    name: "qualified-own-unit-ctor",
    src: `enum Cell {
  Full(Option[i32]),
  Empty,
}
fn main() -> i32 {
  let c = Cell::Full(None);
  match c {
    Full(o) => o.unwrapOr(5),
    Empty => 1000,
  }
}
`,
    want: 5,
  },
  // if let with a struct pattern carrying a rest
  {
    name: "if-let-struct-pattern",
    src: `struct P {
  x: i32,
  y: i32,
}
fn main() -> i32 {
  let q = P { x: 3, y: 4 };
  if let P { x, .. } = q {
    x * 10
  } else {
    -1
  }
}
`,
    want: 30,
  },
  // if let with a tuple pattern
  {
    name: "if-let-tuple-pattern",
    src: `fn main() -> i32 {
  let t: (i32, Option[string]) = (2, Some("ab"));
  if let (a, Some(s)) = t {
    a * 100 + s.len()
  } else {
    -1
  }
}
`,
    want: 202,
  },
  // nested Option: if let Some(Some(x))
  {
    name: "if-let-nested",
    src: `fn main() -> i32 {
  let o: Option[Option[i32]] = Some(Some(6));
  if let Some(inner) = o {
    if let Some(x) = inner {
      return x;
    }
  }
  -1
}
`,
    want: 6,
  },
  // while let over Option from a helper fn (re-evaluated): pop-drain shape via Array.pop
  {
    name: "while-let-pop-drain",
    src: `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3);
  a.push(4);
  a.push(5);
  let mut total = 0;
  while let Some(v) = a.pop() {
    total += v;
  }
  total
}
`,
    want: 12,
  },
  // struct update on a qualified foreign struct, base a call
  {
    name: "struct-update-qualified-call-base",
    project: {
      "vec.rho": `pub struct Spec {
  w: i32,
  p: i32,
}
pub fn spec() -> Spec {
  Spec { w: 0, p: 6 }
}
`,
      "main.rho": `import "vec.rho";

fn main() -> i32 {
  let s = vec::Spec { w: 9, ..vec::spec() };
  let c = vec::Spec { ..s };
  s.w * 100 + s.p * 10 + c.w
}
`,
    },
    want: 966,
  },
  // generic struct update
  {
    name: "struct-update-generic",
    src: `struct G[T] {
  a: T,
  b: T,
}
fn main() -> i32 {
  let g = G { a: 1, b: 2 };
  let g2 = G[i32] { a: 8, ..g };
  let g3: G[string] = G { a: "x", b: "yy" };
  let g4 = G { ..g3 };
  g2.a * 10 + g2.b + g4.b.len()
}
`,
    want: 83,
  },
  // Result main with enum error and ? inside main; Ok by construction
  {
    name: "result-main-enum-err",
    src: `enum Fail {
  Bad,
  Worse(i32),
}
fn step(n: i32) -> Result[i32, Fail] {
  if n > 100 {
    return Result::Err(Fail::Bad);
  }
  if n < 0 {
    return Result::Err(Fail::Worse(n));
  }
  Result::Ok(n * 2)
}
fn main() -> Result[i32, Fail] {
  let a = step(3)?;
  let b = step(a)?;
  Result::Ok(a + b)
}
`,
    want: 18, // a=6, b=12
  },
  // else-if-let chain ending in plain else, over Result scrutinees
  {
    name: "else-if-let-result",
    src: `fn classify(r: Result[i32, string]) -> i32 {
  if let Ok(v) = r {
    v
  } else if let Err(e) = r {
    0 - e.len()
  } else {
    -99
  }
}
fn main() -> i32 {
  classify(Ok(7)) * 10 + classify(Result::Err("abc"))
}
`,
    want: 67,
  },
  // struct update where base is let mut and field is a string (heap field copy)
  {
    name: "struct-update-heap-field",
    src: `struct S {
  n: i32,
  tag: string,
}
fn main() -> i32 {
  let mut base = S { n: 1, tag: "abc" };
  let s2 = S { n: 5, ..base };
  base.tag += "!";
  s2.n * 100 + s2.tag.len() * 10 + base.tag.len()
}
`,
    want: 534,
  },
];

let bad = 0;
for (const c of cases) {
  try {
    let run;
    if (c.project) {
      const table = new Map(Object.entries(c.project));
      const pc = compileProject(table.get("main.rho"), {
        path: "main.rho",
        resolve: (p) => table.get(p.replace(/^\.\//, "")) ?? null,
      });
      if (!pc.result.ok) {
        console.log(`FAIL ${c.name}: compile: ${pc.result.diagnostics[0]?.message}`);
        bad++;
        continue;
      }
      const inst = await instantiateRho(pc.result.wasm.slice(), () => {});
      run = inst.exports.main();
    } else {
      const cc = compile(c.src);
      if (!cc.ok) {
        console.log(`FAIL ${c.name}: compile: ${cc.diagnostics[0]?.message}`);
        bad++;
        continue;
      }
      const inst = await instantiateRho(cc.wasm.slice(), () => {});
      run = inst.exports.main();
    }
    if (c.want !== null && c.want !== undefined && Number(run) !== c.want) {
      console.log(`NOTE ${c.name}: main()=${run}, want ${c.want}`);
    } else {
      console.log(`ok   ${c.name}: main()=${run}`);
    }
  } catch (e) {
    console.log(`FAIL ${c.name}: threw: ${e.message}`);
    bad++;
  }
}
process.exit(bad === 0 ? 0 : 1);
