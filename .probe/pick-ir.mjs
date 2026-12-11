// Dump the lowered IR of the failing or-pattern probe.
const { compile } = await import("../packages/compiler/dist/src/index.js");
const src = `enum E {
  A(string),
  B(string),
  N
}
fn pick(e: E) -> string {
  match e {
    E::A(s) | E::B(s) => {
      return s;
    }
    E::N => {
      return "zz";
    }
  }
}
fn main() -> i32 {
  let a = pick(E::A("ab"));
  let b = pick(E::B("cdef"));
  return a.len() * 10 + b.len() + pick(E::N).len() - 2;
}
`;
const c = compile(src);
if (c.ok) {
  console.log("compiled OK?!", c.wasm.length);
} else {
  console.log("diagnostics:", c.diagnostics.map((d) => d.message).slice(0, 3));
}
const { check, lowerModule } = await import("../packages/compiler/dist/src/index.js");
const chk = check(src);
if (chk.ok) {
  const ir = lowerModule(chk);
  const pick = ir.funcs.find((f) => f.name === "pick");
  const brief = (instrs, d = 0) => {
    for (const i of instrs) {
      const pad = "  ".repeat(d);
      if (i.k === "if") {
        console.log(`${pad}if ${i.cond} then=[${i.then.length}] else=[${i.else.length}]`);
        brief(i.then, d + 1);
        brief(i.else, d + 1);
      } else if (i.k === "while") {
        console.log(`${pad}while ...`);
      } else {
        console.log(`${pad}${i.k} ${JSON.stringify(i).slice(0, 90)}`);
      }
    }
  };
  brief(pick.body);
}
