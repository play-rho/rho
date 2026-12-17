// Fifth probe: corrected leftovers. Run: node probe5.mjs
import { compile, instantiateRho, compileProject } from "../../../../packages/compiler/dist/src/index.js";

const cases = [
  {
    name: "qualified-builtin-ctors",
    src: `fn main() -> i32 {
  let o = Option::Some(4);
  let n: Option[i32] = Option::None;
  let r = Result::Ok(6);
  let e: Result[i32, string] = Result::Err("xy");
  o.unwrapOr(0) + n.unwrapOr(1) + r.unwrapOr(0) + e.unwrapOr(9)
}
`,
    want: 20,
  },
  {
    name: "bare-err-annotated",
    src: `fn main() -> i32 {
  let r: Result[i32, string] = Err("no");
  r.mapErr(fn(e: string) -> i32 { e.len() }).unwrapOr(0)
}
`,
    want: 2,
  },
  {
    name: "shadow-own-unit-law",
    project: {
      "store.rho": `pub enum Maybe {
  Some(bool),
  None,
}
pub fn pick(flag: bool) -> i32 {
  let m: Maybe = Some(flag);
  let o: Option[bool] = Option::Some(false);
  match m {
    Maybe::Some(b) => if b { 10 } else { 20 },
    Maybe::None => 30,
  }
}
pub fn optPath() -> i32 {
  let o: Option[i32] = Option::Some(4);
  o.unwrapOr(0)
}
`,
      "main.rho": `import "store.rho";

fn main() -> i32 {
  let a = store::pick(true);
  let b = store::optPath();
  let m2 = store::Maybe::Some(false);
  let v = match m2 {
    store::Maybe::Some(bb) => if bb { 1 } else { 2 },
    store::Maybe::None => 3,
  };
  a * 100 + b * 10 + v
}
`,
    },
    want: 1042,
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
