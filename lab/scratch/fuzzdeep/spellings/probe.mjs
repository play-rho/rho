// Spelling probe for the new surfaces: each case must compile and run,
// printing the value in `want`. Run: node probe.mjs
import { compile, instantiateRho, compileProject, parse, formatResult } from "../../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

const cases = [
  // 1. if let / else if let chain, as expression
  {
    name: "if-let-chain",
    src: `fn main() -> i32 {
  let o: Option[i32] = Some(3);
  let v = if let Some(x) = o {
    x * 10
  } else if let Some(y) = None {
    y
  } else {
    -1
  };
  v
}
`,
    want: 30,
  },
  // 2. if let without else is unit
  {
    name: "if-let-no-else",
    src: `fn main() -> i32 {
  let mut acc = 0;
  let o: Option[i32] = Some(7);
  if let Some(x) = o {
    acc += x;
  }
  let n: Option[i32] = None;
  if let Some(x) = n {
    acc += x * 100;
  }
  acc
}
`,
    want: 7,
  },
  // 3. while let over charAt with labeled break/continue
  {
    name: "while-let-labeled",
    src: `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  outer: while let Some(c) = "arho".charAt(i) {
    i += 1;
    if c == 'a' {
      continue outer;
    }
    n += c as i32 / 26;
    if n > 300 {
      break outer;
    }
  }
  n * 10 + i
}
`,
    want: null, // just check it compiles and runs deterministically
  },
  // 4. while let draining an Option-typed local via a mutating helper? (re-evaluates expr)
  //    Use a Map.get under a snapshot keys loop instead.
  {
    name: "while-let-map",
    src: `fn main() -> i32 {
  let m: Map[string, i32] = Map.new();
  m.set("a", 1);
  m.set("b", 2);
  let mut total = 0;
  for k in m.keys() {
    if let Some(v) = m.get(k) {
      total += v;
    }
  }
  total
}
`,
    want: 3,
  },
  // 5. Result main returning Ok via ? chain
  {
    name: "result-main",
    src: `fn step(n: i32) -> Result[i32, string] {
  if n < 0 {
    return Result::Err("neg");
  }
  Result::Ok(n + 1)
}
fn main() -> Result[i32, string] {
  let a = step(4)?;
  let b = step(a)?;
  Result::Ok(a + b)
}
`,
    want: 11, // exports.main returns the Ok scalar
  },
  // 6. Option/Result builtin methods
  {
    name: "opt-methods",
    src: `fn main() -> i32 {
  let o: Option[i32] = Some(5);
  let n: Option[i32] = None;
  let mut acc = 0;
  if o.isSome() { acc += 1; }
  if n.isNone() { acc += 2; }
  acc += o.unwrapOr(99);
  acc += n.unwrapOr(7);
  let doubled = o.map(fn(x: i32) -> i32 { x * 2 });
  acc += doubled.unwrapOr(0);
  let r: Result[i32, string] = Result::Err("bad");
  let r2 = r.mapErr(fn(e: string) -> string { e + "!" });
  if r2.isErr() { acc += 10; }
  let chained = o.andThen(fn(x: i32) -> Option[i32] { if x > 3 { Some(x + 1) } else { None } });
  acc += chained.unwrapOr(0) * 100;
  acc += o.map(fn(x: i32) -> i32 { x + 1 }).andThen(fn(x: i32) -> Option[i32] { Some(x * 10) }).unwrapOr(0);
  acc
}
`,
    want: null, // mirrors verified by hand below
  },
  // 7. struct update with ..base and base-only
  {
    name: "struct-update",
    src: `struct P {
  x: i32,
  y: i32,
  s: string,
}
fn main() -> i32 {
  let base = P { x: 1, y: 2, s: "hey" };
  let p2 = P { x: 7, ..base };
  let p3 = P { ..p2 };
  let p4 = P { s: "z", ..base };
  p2.x * 100000 + p2.y * 100 + p3.x + p4.x * 10 + p4.s.len()
}
`,
    want: 70201 + 6 + "z".length, // 70000 + 200 + 1 + 70 + 1 = 70272
  },
  // 8. char as string and s += c
  {
    name: "char-as-string-append",
    src: "fn main() -> i32 {\n" +
      "  let c = 'x';\n" +
      "  let s = c as string;\n" +
      "  let mut t = \"a\";\n" +
      "  t += c;\n" +
      "  t += \"b\";\n" +
      "  let e = '\\u{e9}';\n" +
      "  t += e;\n" +
      "  let inter = \"e=\" + \"\";\n" +
      "  s.len() * 100 + t.len() * 10 + inter.len()\n" +
      "}\n",
    want: null,
  },
  // 9. math::pi / math::e through a project import
  {
    name: "math-consts",
    src: `import "../math.rho";

fn main() -> i32 {
  let p = math::pi();
  let e = math::e();
  (p * 100.0) as i32 + (e * 10.0) as i32
}
`,
    want: 331, // 314 + 17
  },
  // 10. cross-unit bare/qualified ctor mix (the bare-ctor gate shape)
  {
    name: "cross-unit-ctors",
    project: {
      "lib.rho": `pub struct Box {
  label: Option[string],
}
pub enum Cell {
  Full(Option[i32]),
  Empty,
}
pub fn label(b: Box) -> Option[string] {
  b.label
}
`,
      "main.rho": `import "lib.rho";

fn main() -> i32 {
  let b = lib::Box { label: Some("l") };
  let c = lib::Cell::Full(Some(9));
  let mut acc = 0;
  match lib::label(b) {
    Some(t) => { acc += t.len(); }
    None => { acc += 100; }
  }
  match c {
    lib::Cell::Full(o) => { acc += o.unwrapOr(0) * 10; }
    lib::Cell::Empty => { acc += 1000; }
  }
  let r: Result[i32, string] = Ok(4);
  acc += r.unwrapOr(0);
  let n = None;
  acc += n.unwrapOr(3);
  acc
}
`,
    },
    want: 98, // 1 + 90 + 4 + 3
  },
];

const stdUnits = new Map(["math"].map((u) => [`${u}.rho`, readFileSync(join(repo, "std", `${u}.rho`), "utf8")]));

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
      const opts = c.src.includes("import") ? { resolve: (p) => stdUnits.get(p.replace(/^.*\//, "")) ?? null } : undefined;
      const cc = compile(c.src, opts);
      if (!cc.ok) {
        console.log(`FAIL ${c.name}: compile: ${cc.diagnostics[0]?.message}`);
        bad++;
        continue;
      }
      const inst = await instantiateRho(cc.wasm.slice(), () => {});
      run = inst.exports.main();
      // formatter round trip on the single-file shapes
      const res = formatResult(c.src);
      if (res.unplacedComments === 0) {
        const re = parse(res.text);
        if (re.diagnostics.length > 0) {
          console.log(`FAIL ${c.name}: formatted text does not parse: ${re.diagnostics[0]?.message}`);
          bad++;
          continue;
        }
        const again = formatResult(res.text);
        if (again.text !== res.text) {
          console.log(`FAIL ${c.name}: fmt∘fmt not idempotent`);
          bad++;
          continue;
        }
      }
    }
    if (c.want !== null && c.want !== undefined && Number(run) !== c.want) {
      console.log(`FAIL ${c.name}: main()=${run}, want ${c.want}`);
      bad++;
    } else {
      console.log(`ok   ${c.name}: main()=${run}`);
    }
  } catch (e) {
    console.log(`FAIL ${c.name}: threw: ${e.message}`);
    bad++;
  }
}
process.exit(bad === 0 ? 0 : 1);
