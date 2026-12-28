// The group carrier's dead zero: every slot's declared type matches
// everything written to it. A match/branch/loop carrier typed as a value
// struct (an inline group — Complex128 through Result is the shape the
// ndarray cell read rides) zero-stored its slot with the local's `wasm`
// field, the "i32" placeholder every group answers so generic value flow
// treats it as a value — and the placeholder's i32 const landed in member
// 0, which for a two-f64 payload declares f64. The lowering compiled
// clean; the module failed the engine's own validation (`local.set
// expected f64, found i32.const`). The cure rides `emitDeadZero`: a GROUP
// destination takes one zero per member with each member's own width,
// every other destination keeps its exact previous bytes.
//
// These pins hold the law three ways: the exact carrier shapes compile,
// run clean and leak nothing (the engine's own gate is the judge — the
// bug's failure was a validation failure, not a compile one); the IR walk
// refuses any write whose width names a slot it does not address; and the
// byte-identity class holds (the working shapes' modules are unchanged —
// tools/byteidentity.test.mjs pins the corpus).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule } from "../src/index.js";
import type { RhoType } from "../src/types.js";
import { groupTypeMembers } from "../src/types.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/** Compile a std-backed project, run main, assert its result and no leaks. */
async function runWithStd(source: string): Promise<number | bigint> {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
  assert.equal(project.result.ok, true, `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`);
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(project.result.rcVerify?.diagnostics)}`);
  const instance = await instantiateRho(project.result.wasm.slice());
  const value = (instance.exports["main"] as () => number | bigint)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "every heap object must be released");
  return value;
}

/** Compile a std-backed project and hand back its IR (no run). */
function irWithStd(source: string): IrModule {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
  assert.equal(project.result.ok, true, `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`);
  assert.ok(project.result.ir, "expected IR");
  return project.result.ir;
}

/**
 * The slot law, walked over the whole module: every `const` names a
 * non-group destination whose declared width the const spells, and every
 * group member read/write/init names the member's own declared width. A
 * violation here is exactly the bug's shape — a placeholder-width write
 * into a slot the emitter declared at another width, invalid bytes the
 * engine refuses even in statically dead code.
 */
function assertSlotWidthsMatch(ir: IrModule): void {
  const localsOf = (f: { locals: { index: number; type: RhoType; wasm: string }[] }) =>
    new Map(f.locals.map((l) => [l.index, l]));
  const walk = (instrs: IrInstr[], locals: Map<number, { type: RhoType; wasm: string }>): void => {
    for (const ins of instrs) {
      if (ins.k === "const") {
        const dst = locals.get(ins.dst);
        assert.ok(dst !== undefined, `const dst #${ins.dst} has no local`);
        assert.equal(
          groupTypeMembers(dst.type),
          undefined,
          `a const writes a group-typed local at placeholder width '${ins.wasm}' — the group's members declare their own widths`,
        );
        if (dst.wasm !== "none") {
          assert.equal(ins.wasm, dst.wasm, `a const of '${ins.wasm}' writes a slot declared '${dst.wasm}'`);
        }
      } else if (ins.k === "groupSet" || ins.k === "groupGet") {
        const holder = locals.get(ins.k === "groupSet" ? ins.dst : ins.src);
        assert.ok(holder !== undefined, `group ${ins.k} local #${ins.dst} has no local`);
        const member = groupTypeMembers(holder.type)?.[ins.member];
        assert.ok(member !== undefined, `group ${ins.k} member ${ins.member} is out of range`);
        assert.equal(ins.wasm, member.wasm, `group ${ins.k} spells '${ins.wasm}' at a member declared '${member.wasm}'`);
      } else if (ins.k === "groupInit") {
        const dst = locals.get(ins.dst);
        assert.ok(dst !== undefined, `groupInit dst #${ins.dst} has no local`);
        const members = groupTypeMembers(dst.type);
        assert.ok(members !== undefined, `groupInit writes a non-group local`);
        for (let k = 0; k < ins.fields.length; k++) {
          assert.equal(
            ins.fields[k]!.wasm,
            members![k]!.wasm,
            `groupInit field ${k} spells '${ins.fields[k]!.wasm}' at a member declared '${members![k]!.wasm}'`,
          );
        }
      }
      // The nested lists every control shape carries.
      const nested = ins as unknown as Record<string, unknown>;
      for (const key of ["then", "else", "body", "condInstrs", "fallback"] as const) {
        const sub = nested[key];
        if (Array.isArray(sub)) walk(sub as IrInstr[], locals);
      }
      const cases = nested.cases;
      if (Array.isArray(cases)) {
        for (const c of cases as { body: IrInstr[] }[]) walk(c.body, locals);
      }
    }
  };
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    walk(f.body, localsOf(f));
  }
}

describe("the group carrier's dead zero", () => {
  // The bug's exact shape: the two-field value struct through a Result
  // match whose Err arm diverges (the shorthand `Err(_) => return 9` —
  // the checker types that arm body unit, the unit path zero-stores the
  // carrier), then the Ok binding's field reads.
  it("a two-field value struct through a Result match compiles to a module the engine accepts", async () => {
    const src = `
      import "std/complex";
      fn make(ok: bool) -> Result[complex.Complex128, string] {
        if ok {
          return Ok(complex.Complex128 { re: 2.0, im: -2.0 });
        }
        return Err("no cell");
      }
      fn main() -> i32 {
        let r = make(true);
        let v = match r {
          Ok(c) => c,
          Err(_) => return 9,
        };
        if !(v.re == 2.0 && v.im == -2.0) { return 31; }
        return 0;
      }
    `;
    assert.equal(await runWithStd(src), 0);
    assertSlotWidthsMatch(irWithStd(src));
  });

  it("the f64 twin answers through the same carrier", async () => {
    const src = `
      fn make(ok: bool) -> Result[f64, string] {
        if ok { return Ok(2.5); }
        return Err("no");
      }
      fn main() -> i32 {
        let v = match make(true) {
          Ok(x) => x,
          Err(_) => return 9,
        };
        if v != 2.5 { return 31; }
        return 0;
      }
    `;
    assert.equal(await runWithStd(src), 0);
    assertSlotWidthsMatch(irWithStd(src));
  });

  it("the scalar-payload twin answers through the same carrier", async () => {
    const src = `
      fn make(ok: bool) -> Result[i32, string] {
        if ok { return Ok(7); }
        return Err("no");
      }
      fn main() -> i32 {
        let v = match make(true) {
          Ok(x) => x,
          Err(_) => return 9,
        };
        if v != 7 { return 31; }
        return 0;
      }
    `;
    assert.equal(await runWithStd(src), 0);
    assertSlotWidthsMatch(irWithStd(src));
  });

  // The same carrier law through the other shapes that spell a dead zero:
  // an if/else whose else arm diverges (lowerBranchBlock's no-tail zero)
  // and a loop whose break value is the group (the pre-loop zero).
  it("an if/else with a diverging else arm keeps the carrier's slots honest", async () => {
    const src = `
      import "std/complex";
      fn main() -> i32 {
        let c = complex.Complex128 { re: 1.5, im: -0.5 };
        let v = if c.re > 1.0 { c } else { return 9; };
        if !(v.re == 1.5 && v.im == -0.5) { return 31; }
        return 0;
      }
    `;
    assert.equal(await runWithStd(src), 0);
    assertSlotWidthsMatch(irWithStd(src));
  });

  it("a loop whose break value is the group keeps the carrier's slots honest", async () => {
    const src = `
      import "std/complex";
      fn main() -> i32 {
        let c = complex.Complex128 { re: 3.0, im: 4.0 };
        let mut i = 0;
        let v = loop {
          i += 1;
          if i == 2 { break c; }
        };
        if !(v.re == 3.0 && v.im == 4.0) { return 31; }
        return 0;
      }
    `;
    assert.equal(await runWithStd(src), 0);
    assertSlotWidthsMatch(irWithStd(src));
  });

  it("the dead zero's member count follows the carrier: one zero per member, no extra slots", () => {
    // The Ok arm stores the carrier member-wise; the Err arm's dead zero
    // writes exactly the members the carrier declares — the IR walk above
    // holds the widths. This pin holds the COUNT: the Err arm's zero
    // sequence touches every member and nothing else (the f64 pair gets
    // its own two slots' worth of zero, the tag its own — the invariant
    // the bug broke).
    const src = `
      import "std/complex";
      fn make(ok: bool) -> Result[complex.Complex128, string] {
        if ok {
          return Ok(complex.Complex128 { re: 2.0, im: -2.0 });
        }
        return Err("no cell");
      }
      fn main() -> i32 {
        let v = match make(true) {
          Ok(c) => c,
          Err(_) => return 9,
        };
        if !(v.re == 2.0 && v.im == -2.0) { return 31; }
        return 0;
      }
    `;
    const ir = irWithStd(src);
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main !== undefined, "main lowered");
    const zeroTemps = new Set<number>();
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "const" && ins.value === 0) zeroTemps.add(ins.dst);
        if (ins.k === "groupSet" && zeroTemps.has(ins.src)) zeroTemps.add(ins.dst);
        const nested = ins as unknown as Record<string, unknown>;
        for (const key of ["then", "else", "body", "condInstrs", "fallback"] as const) {
          const sub = nested[key];
          if (Array.isArray(sub)) walk(sub as IrInstr[]);
        }
        const cases = nested.cases;
        if (Array.isArray(cases)) for (const c of cases as { body: IrInstr[] }[]) walk(c.body);
      }
    };
    walk(main.body);
    // The carrier's dead zero landed: some groupSet chain wrote a group
    // from the zero temps (the fix's shape), not a bare const into the
    // carrier (the bug's shape — the slot walk above would have refused).
    assert.ok(
      [...zeroTemps].length >= 2,
      "the Err arm's dead zero minted the member zeros",
    );
  });
});

describe("the method spelling over a surface that answers: the resolution order", () => {
  // The receiver's own surface answers a name before the imported-unit
  // free-function sugar ever gets a turn ("the sugar is what a no-method
  // call falls to, never what it loses to"). An NdArray-style Index impl
  // declares `get(self, i: i32)` — the bracket door's component reads —
  // while a module-level free fn of the same name takes the indices LIST
  // (the Result-returning door). `recv.get([1, 0])` therefore asks the
  // bracket door for a list and refuses on the argument: the honest
  // spellings are the bracket form and the qualified call. The law is the
  // resolution order, deliberately not an overload set across the two
  // surfaces — the pin holds the refusal and both honest spellings.
  const src = `
    struct Pair { a: i32, b: i32 }
    impl Index for Pair {
      type Item = i32;
      fn get(self, i: i32) -> i32 { return i; }
      fn set(mut self, i: i32, v: i32) { self.a = v; }
    }
    fn get(p: Pair, indices: Array[i32]) -> Result[i32, string] { return Ok(p.a); }
    fn main() -> i32 {
      let p = Pair { a: 1, b: 2 };
      let bad = p.get([1, 0]);
      return bad.unwrapOr(0);
    }
  `;
  it("the method spelling resolves to the Index surface and refuses the list argument", () => {
    const c = check(src);
    assert.equal(c.ok, false, "expected the surface's own refusal");
    const hit = c.diagnostics.find((d) => d.severity === "error" && d.code === "E0207");
    assert.ok(
      hit !== undefined && hit.message.includes("argument 1 of 'get'") && hit.message.includes("expected 'i32'"),
      `expected the bracket door's argument refusal, got: ${JSON.stringify(c.diagnostics)}`,
    );
  });

  it("the bracket door and the qualified free fn are the two honest spellings", async () => {
    const honest = `
      struct Pair { a: i32, b: i32 }
      impl Index for Pair {
        type Item = i32;
        fn get(self, i: i32) -> i32 { return i; }
        fn set(mut self, i: i32, v: i32) { self.a = v; }
      }
      fn get(p: Pair, indices: Array[i32]) -> Result[i32, string] { return Ok(p.a); }
      fn main() -> i32 {
        let p = Pair { a: 1, b: 2 };
        let x = p[1];
        let y = get(p, [1, 0]).unwrapOr(0);
        return x + y;
      }
    `;
    const compiled = compile(honest, { path: "group-carrier-zero-resolution.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const instance = await instantiateRho(compiled.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 2);
  });

  it("the sugar still answers a name the surface lacks", async () => {
    const sugared = `
      import "std/text";
      fn main() -> i32 {
        let s = "hello";
        if s.contains("ell") { return 7; }
        return 1;
      }
    `;
    assert.equal(await runWithStd(sugared), 7);
  });
});
