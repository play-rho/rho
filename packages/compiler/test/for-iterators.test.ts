import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  check,
  compile,
  compileProject,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");

/**
 * `for` over an iterator: a type implementing the iterator trait drives the
 * loop, one value at a time. The design record
 * (`spec/internals/numeric-surface.md` section 12) fixes the trait —
 * `Iterator` in std/iter, one associated `type Item` and one requirement
 * `fn next(mut self) -> Option[Self.Item]` — and these tests run against the
 * shipped unit, not a stub: the trait the tests compile is the trait users
 * import.
 *
 * The lowered shape pins: the iterable evaluates once into the loop's own
 * `mut` iterator binding, the first pull runs before the condition (the tag
 * compare reads the answer), the body binds the loop variable from the Some
 * payload fresh per iteration, and every path back to the loop head re-pulls
 * through the step — one `next` call per iteration, none in the condition,
 * and no allocation the `while let` spelling would not make. The receiver
 * follows the iterator's kind: a heap struct borrows (`borrowRecv`), a value
 * struct rides the group ABI in and out.
 */

/**
 * The toolchain's own std/iter unit: the directory unit reads as its
 * composite — the entry first, then its sibling units sorted, the
 * `*.test.rho` drivers excluded — the one text carrying the module's whole
 * merged namespace (the method-sugar suite's loader, unchanged).
 */
function unitComposite(root: string, unit: string): string {
  const dir = join(root, unit);
  const entry = join(dir, "mod.rho");
  if (existsSync(entry)) {
    const parts = [readFileSync(entry, "utf8")];
    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(".rho") && name !== "mod.rho" && !name.endsWith(".test.rho")) {
        parts.push(readFileSync(join(dir, name), "utf8"));
      }
    }
    return parts.join("\n");
  }
  return readFileSync(join(root, `${unit}.rho`), "utf8");
}

const STD_SRC = join(REPO_ROOT, "packages", "std", "src");
const STD_ITER = unitComposite(STD_SRC, "iter");
const STD_TEST = unitComposite(STD_SRC, "test");

/** An in-memory resolver over a map of file name -> source. */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => map[path.replace(/^\.\//, "")] ?? null;
}

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

/** Assert a project fails to compile with errors containing every needle. */
function expectProjectError(
  main: string,
  map: Record<string, string>,
  needles: string[],
): void {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const messages = project.result.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.message}`);
  for (const needle of needles) {
    assert.ok(
      messages.some((m) => m.includes(needle)),
      `expected an error containing '${needle}', got: ${JSON.stringify(messages)}`,
    );
  }
}

/** Every runtime call name in the function, through nesting. */
function callsOf(fn: { body: unknown[] }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return out;
}

/** A call-name -> count multiset over one function. */
function callCounts(fn: { body: unknown[] }): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of callsOf(fn)) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

const VALUE_ITER = `
import "std/iter";
value struct CountUp { n: i32, limit: i32 }
impl iter.Iterator for CountUp {
  type Item = i32;
  fn next(mut self) -> Option[i32] {
    if self.n >= self.limit { return None; }
    let v = self.n;
    self.n = self.n + 1;
    return Some(v);
  }
}`;

const USER_RANGE_ITER = `
import "std/iter";
impl iter.Iterator for Range {
  type Item = i32;
  fn next(mut self) -> Option[i32] {
    if self.start >= self.end { return None; }
    let v = self.start * 10;
    self.start = self.start + 1;
    return Some(v);
  }
}`;

const REF_ITER = `
import "std/iter";
struct Walker { buf: Array[string], at: i32 }
impl iter.Iterator for Walker {
  type Item = string;
  fn next(mut self) -> Option[string] {
    if self.at >= self.buf.len() { return None; }
    let v = self.buf[self.at];
    self.at = self.at + 1;
    return Some(v);
  }
}`;

describe("for over an iterator: the loop runs and leaks nothing", () => {
  it("a value-struct iterator yields every value once in order (mut self writes the binding back)", async () => {
    const { value, live } = await runProject(
      `${VALUE_ITER}
fn main() -> i32 {
  let c = CountUp { n: 2, limit: 6 };
  let mut order = 0;
  for v in c {
    order = order * 10 + v;
  }
  return order;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(value, 2345);
    assert.equal(live, 0);
  });

  it("a reference-struct iterator yields its strings in order (the loop borrows, next writes through)", async () => {
    const { value, live } = await runProject(
      `${REF_ITER}
fn main() -> i32 {
  let w = Walker { buf: ["alpha", "beta", "gamma"], at: 0 };
  let mut joined = "";
  for word in w {
    joined += word;
  }
  if joined != "alphabetagamma" { return 1; }
  0
}
`,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("break, continue and a labelled outer loop compose; the unpulled values go unpulled", async () => {
    const { value, live } = await runProject(
      `${VALUE_ITER}
fn main() -> i32 {
  let mut seen = 0;
  let c1 = CountUp { n: 0, limit: 100 };
  for v in c1 {
    if v == 3 { break; }
    seen += 1;
  }
  let mut odds = 0;
  let c2 = CountUp { n: 0, limit: 6 };
  for v in c2 {
    if v % 2 == 0 { continue; }
    odds += v;
  }
  let mut picked = 0;
  let mut rounds = 0;
  outer: for i in 0..3 {
    rounds += 1;
    let c3 = CountUp { n: 0, limit: 50 };
    for v in c3 {
      if v == 1 && i == 0 { continue outer; }
      if v == 2 { break outer; }
      picked = picked * 10 + v;
    }
  }
  return seen * 10000 + odds * 100 + picked * 10 + rounds;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    // seen=3, odds=9, picked=1, rounds=2
    assert.equal(value, 30912);
    assert.equal(live, 0);
  });

  it("a heap-carrying iterator dropped by break leaks nothing", async () => {
    const { value, live } = await runProject(
      `${REF_ITER}
fn main() -> i32 {
  let w = Walker { buf: ["a", "b", "c", "d", "e"], at: 0 };
  let mut n = 0;
  for word in w {
    n += 1;
    if word == "c" { break; }
  }
  return n;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("a generic template impl serves two instantiations, and a generic fn drives any iterator through the bound", async () => {
    const { value, live } = await runProject(
      `
import "std/iter";
struct Steps[T] { xs: Array[T], at: i32 }
impl iter.Iterator for Steps[T] {
  type Item = T;
  fn next(mut self) -> Option[T] {
    if self.at >= self.xs.len() { return None; }
    let v = self.xs[self.at];
    self.at = self.at + 1;
    return Some(v);
  }
}
fn drain[I: iter.Iterator](it: I) -> i32 {
  let mut count = 0;
  for v in it {
    count += 1;
  }
  return count;
}
fn main() -> i32 {
  let a = drain(Steps { xs: [7, 8, 9], at: 0 });
  let b = drain(Steps { xs: ["x", "y"], at: 0 });
  let nums: Steps[i32] = Steps { xs: [7, 8, 9], at: 0 };
  let mut sum = 0;
  for v in nums {
    sum += v;
  }
  return sum * 100 + a * 10 + b;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(value, 2432);
    assert.equal(live, 0);
  });

  it("the adoption carve: the trait impl's next sits beside an inherent next, takes the name, and both callers dispatch it", async () => {
    const { value, live } = await runProject(
      `
import "std/iter";
struct Toks { n: i32 }
impl Toks {
  fn next(mut self) -> Option[i32] {
    if self.n <= 0 { return None; }
    let v = self.n;
    self.n = self.n - 1;
    return Some(v);
  }
}
impl iter.Iterator for Toks {
  type Item = i32;
  fn next(mut self) -> Option[i32] {
    if self.n <= 0 { return None; }
    let v = self.n * 10;
    self.n = self.n - 1;
    return Some(v);
  }
}
fn main() -> i32 {
  let t = Toks { n: 3 };
  let mut sum = 0;
  for v in t {
    sum += v;
  }
  let t2 = Toks { n: 2 };
  let mut it = t2;
  let mut s2 = 0;
  while let Some(w) = it.next() { s2 += w; }
  return sum * 100 + s2;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    // The trait's member is the trait's: the loop pulls x10 (30+20+10), the
    // written call dispatches the same member (20+10).
    assert.equal(value, 6030);
    assert.equal(live, 0);
  });

  it("a user impl Iterator for Range wins for a range binding (the hasTraitImpl carve)", async () => {
    const { value, live } = await runProject(
      `${USER_RANGE_ITER}
fn main() -> i32 {
  let r = 0..3;
  let mut sum = 0;
  for w in r {
    sum += w;
  }
  return sum;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    // The trait impl's next yields start * 10: 0 + 10 + 20 = 30.
    assert.equal(value, 30, "the user impl's next drives the range binding's loop");
    assert.equal(live, 0);
  });

  it("a literal range header stays the builtin counter loop beside a user impl Iterator for Range", async () => {
    const { value, live } = await runProject(
      `${USER_RANGE_ITER}
fn main() -> i32 {
  let mut sum = 0;
  for v in 0..4 {
    sum += v;
  }
  return sum;
}
`,
      { "std/iter.rho": STD_ITER },
    );
    // The header spelling takes the builtin counter loop: 0 + 1 + 2 + 3 = 6.
    assert.equal(value, 6, "the literal range header keeps the builtin counter loop (the adoption carve)");
    assert.equal(live, 0);
  });
});

describe("for over an iterator: the lowered shape", () => {
  const FOR_SRC = `${VALUE_ITER}
fn main() -> i32 {
  let c = CountUp { n: 2, limit: 6 };
  let mut order = 0;
  for v in c {
    order = order * 10 + v;
  }
  return order;
}
`;
  const WHILE_LET_SRC = `${VALUE_ITER}
fn main() -> i32 {
  let c = CountUp { n: 2, limit: 6 };
  let mut it = c;
  let mut order = 0;
  while let Some(v) = it.next() {
    order = order * 10 + v;
  }
  return order;
}
`;

  function mainOf(source: string) {
    const project = compileProject(source, { resolve: files({ "std/iter.rho": STD_ITER }) });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
    const main = project.result.ir!.funcs.find((f) => f.name === "main");
    assert.ok(main, "expected a main function");
    return main!;
  }

  it("one next call per iteration: the first pull before the loop, the step in the body, none in the condition", () => {
    const main = mainOf(FOR_SRC);
    const walk = (instrs: any[], visit: (instr: any) => void): void => {
      for (const instr of instrs) {
        visit(instr);
        if (instr.k === "while") {
          walk(instr.condInstrs, visit);
          walk(instr.body, visit);
        } else if (instr.k === "if") {
          walk(instr.then, visit);
          walk(instr.else, visit);
        } else if (instr.k === "blockScope") walk(instr.body, visit);
      }
    };
    let condCalls = 0;
    let bodyCalls = 0;
    let total = 0;
    let sawWhile = false;
    walk(main.body, (instr) => {
      if (instr.k !== "call" || instr.func !== "CountUp__next") return;
      total += 1;
      if (instr.inCond === true) condCalls += 0; // unreachable; counted below
    });
    // The condition's calls: walk the while node directly.
    walk(main.body, (instr) => {
      if (instr.k !== "while") return;
      sawWhile = true;
      for (const ci of instr.condInstrs) {
        if (ci.k === "call" && ci.func === "CountUp__next") condCalls += 1;
      }
      for (const bi of instr.body) {
        if (bi.k === "call" && bi.func === "CountUp__next") bodyCalls += 1;
      }
    });
    assert.ok(sawWhile, "expected the lowered while");
    assert.equal(total, 2, "exactly two next calls: the first pull and the step");
    assert.equal(condCalls, 0, "the condition never pulls");
    assert.equal(bodyCalls, 1, "the body's step pulls once per iteration");
  });

  it("no allocation the while-let spelling would not make: the loop bodies' helper calls match", () => {
    // The while-let desugar keeps its whole dispatch in the while's body (a
    // constant-true condition): one pull per iteration inside the body. The
    // iterator for hoists the FIRST pull before the loop (the record's
    // shape — the condition reads the tag) and re-pulls in the body, so the
    // per-iteration pull count matches and the bodies' helper-call shapes
    // (everything but the pull itself) match too: no allocation the
    // while-let spelling would not make.
    const forMain = mainOf(FOR_SRC);
    const whileMain = mainOf(WHILE_LET_SRC);
    const bodyCounts = (main: { body: unknown[] }): Map<string, number> => {
      let whileNode: { body: unknown[] } | undefined;
      const find = (instrs: any[]): void => {
        for (const instr of instrs) {
          if (instr.k === "while" && whileNode === undefined) whileNode = instr;
          if (instr.k === "if") {
            find(instr.then);
            find(instr.else);
          } else if (instr.k === "blockScope") find(instr.body);
        }
      };
      find(main.body as any[]);
      assert.ok(whileNode, "expected the lowered while");
      return callCounts(whileNode!);
    };
    const forBody = bodyCounts(forMain);
    const whileBody = bodyCounts(whileMain);
    assert.equal(forBody.get("CountUp__next"), 1, "one pull per iteration");
    assert.equal(whileBody.get("CountUp__next"), 1, "the while-let pulls once per iteration too");
    forBody.delete("CountUp__next");
    whileBody.delete("CountUp__next");
    assert.deepEqual(
      [...forBody.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      [...whileBody.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      "the loop bodies' helper-call shapes match — no extra allocation",
    );
    assert.equal(forBody.size, 0, `no helper calls in the loop body, got: ${[...forBody.keys()]}`);
  });

  it("the pull's receiver follows the iterator's kind: the heap struct borrows, the value struct rides the group ABI", () => {
    const heapMain = mainOf(
      `${REF_ITER}
fn main() -> i32 {
  let w = Walker { buf: ["a"], at: 0 };
  let mut n = 0;
  for word in w {
    n += 1;
  }
  return n;
}
`,
    );
    let borrowRecvSites = 0;
    let dst2Sites = 0;
    const walk = (instrs: any[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "Walker__next") {
          assert.equal(instr.borrowRecv, true, "the heap iterator's pull borrows the receiver");
          borrowRecvSites += 1;
        } else if (instr.k === "while") {
          walk(instr.condInstrs);
          walk(instr.body);
        } else if (instr.k === "if") {
          walk(instr.then);
          walk(instr.else);
        } else if (instr.k === "blockScope") walk(instr.body);
      }
    };
    walk(heapMain.body);
    assert.equal(borrowRecvSites, 2, "the first pull and the step both borrow");
    const valueMain = mainOf(FOR_SRC);
    const walk2 = (instrs: any[]): void => {
      for (const instr of instrs) {
        if (instr.k === "call" && instr.func === "CountUp__next") {
          assert.equal(instr.borrowRecv, undefined, "the value struct's pull carries no borrow flag");
          assert.notEqual(instr.dst2, undefined, "the value struct's pull collects the writeback");
          dst2Sites += 1;
        } else if (instr.k === "while") {
          walk2(instr.condInstrs);
          walk2(instr.body);
        } else if (instr.k === "if") {
          walk2(instr.then);
          walk2(instr.else);
        } else if (instr.k === "blockScope") walk2(instr.body);
      }
    };
    walk2(valueMain.body);
    assert.equal(dst2Sites, 2, "both pulls ride the group ABI's writeback");
  });
});

describe("for over an iterator: the refusals, exactly worded", () => {
  const TRAIT = `trait Iterator { type Item; fn next(mut self) -> Option[Self.Item]; }`;
  const COUNTING = `
value struct CountUp { n: i32, limit: i32 }
impl Iterator for CountUp {
  type Item = i32;
  fn next(mut self) -> Option[i32] {
    if self.n >= self.limit { return None; }
    let v = self.n;
    self.n = self.n + 1;
    return Some(v);
  }
}`;

  it("for over a type without the trait names the trait with the iterate law (E0207)", () => {
    const res = check(`
struct Plain { x: i32 }
fn main() -> i32 {
  let p = Plain { x: 1 };
  for v in p {
    print(v);
  }
  0
}
`);
    const hit = res.diagnostics.find((d) => d.severity === "error" && d.message.includes("cannot iterate a value of type 'Plain'"));
    assert.ok(hit, `expected the iterate refusal, got: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0207");
    assert.equal(
      hit.message,
      "cannot iterate a value of type 'Plain'; only Array[T] values, Set[T] values, Map[K, V] values, Bytes values, string values and integer ranges can be iterated — a value whose type implements the iterator trait ('Iterator': an associated 'type Item' plus 'fn next(mut self) -> Option[Item]') iterates through 'for' as well",
    );
  });

  it("a trait named Iterator without the record's shape is not the for-gate's trait", () => {
    const res = check(`
trait Iterator { fn advance(mut self) -> bool; }
struct Fake { n: i32 }
impl Iterator for Fake {
  fn advance(mut self) -> bool { self.n = self.n + 1; return self.n < 3; }
}
fn main() -> i32 {
  let f = Fake { n: 0 };
  for v in f {
    print(v);
  }
  0
}
`);
    const hit = res.diagnostics.find((d) => d.severity === "error" && d.message.includes("cannot iterate a value of type 'Fake'"));
    assert.ok(hit, `expected the iterate refusal, got: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0207");
  });

  it("the zip form is not extended to iterators: either side refuses with the zip voice (E0207)", () => {
    const src = (side: string) => `
${TRAIT}
${COUNTING}
fn main() -> i32 {
  let c = CountUp { n: 0, limit: 3 };
  for a, b in ${side} {
    print(a);
  }
  0
}
`;
    for (const [name, side] of [
      ["first side", "c, [1, 2]"],
      ["second side", "[1, 2], c"],
    ] as const) {
      const res = check(src(side));
      const hit = res.diagnostics.find(
        (d) => d.severity === "error" && d.message.includes("the zip form rides the index loop"),
      );
      assert.ok(hit, `${name}: expected the zip refusal, got: ${JSON.stringify(res.diagnostics)}`);
      assert.equal(hit.code, "E0207");
      assert.equal(
        hit.message,
        "the zip form rides the index loop: an iterator's 'for' pulls one value at a time with no index — iterate it alone ('for v in it')",
      );
    }
  });

  it("the index bind refuses with the dynamic stream's voice (E0215)", () => {
    const res = check(`
${TRAIT}
${COUNTING}
fn main() -> i32 {
  let c = CountUp { n: 0, limit: 3 };
  for i, v in c {
    print(v);
  }
  0
}
`);
    const hit = res.diagnostics.find((d) => d.severity === "error" && d.message.includes("binds the element alone"));
    assert.ok(hit, `expected the index-bind refusal, got: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0215");
    assert.equal(
      hit.message,
      "an iterator 'for' binds the element alone: the iterator's 'next' yields one value with no index — count your own iterations in the body",
    );
  });

  // The adoption re-audit named the shape — a matrix library's row iterator
  // (`type Item = Slice[i32]`, `for row in m.rows()`) — and the refusal
  // stands, pinned byte-exact. The assessment behind the deferral (the
  // record lives in spec/reference/statements.md, the for-over-iterator
  // bullet): the view's borrow discipline is scope-based over root-owner
  // BINDINGS, and `Option[Slice[i32]]` is an ordinary value — once next()'s
  // signature answers it, any caller can bind it, return it or store it,
  // and no owner binding exists whose scope could protect the region or
  // whose freeze the move/drop law could read. Containing the value inside
  // the loop (the loop's iterator binding outlives every iteration) needs
  // new machinery — a scoped-result law tying a heap-carried view to the
  // receiver's binding scope, with the manual `next()` hole answered — not
  // a special case this checker can derive today. The owning window
  // iterator (Item a fresh `Array[T]` per pull) is sound but is the owning
  // snapshot, not the row view: one allocation and copy per row, the exact
  // cost the audited ceremony (root-slice + re-slice over the caller's
  // storage) exists to avoid, so it is a different surface, not this gap's
  // cure.
  it("an iterator yielding a view is refused by the ordinary slice laws, never relaxed for for (E0221, byte-exact)", () => {
    const res = check(`
trait Iterator { type Item; fn next(mut self) -> Option[Self.Item]; }
struct Rows { data: Array[i32], n: i32 }
impl Iterator for Rows {
  type Item = Slice[i32];
  fn next(mut self) -> Option[Slice[i32]] {
    return None;
  }
}
fn main() -> i32 { 0 }
`);
    const hits = res.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("cannot carry 'Slice[i32]'"),
    );
    assert.ok(
      hits.length > 0,
      `expected the slice-placement refusal at the Option's payload slot, got: ${JSON.stringify(res.diagnostics)}`,
    );
    for (const hit of hits) {
      assert.equal(hit.code, "E0221");
      assert.equal(
        hit.message,
        "enum variants cannot carry 'Slice[i32]': a slice is a borrowing three-i32 view that never lives on the heap and payload slots live inside a heap object's tagged layout that outlives one scope — give the variant a plain-struct payload instead",
      );
    }
  });

  it("a slice-typed next return refuses at the trait boundary (E0221, byte-exact)", () => {
    const res = check(`
trait Iterator { type Item; fn next(mut self) -> Option[Self.Item]; }
struct Rows { data: Array[i32], n: i32 }
impl Iterator for Rows {
  type Item = i32;
  fn next(mut self) -> Slice[i32] {
    let s = self.data.view(0, self.n);
    return s;
  }
}
fn main() -> i32 { 0 }
`);
    const hit = res.diagnostics.find(
      (d) => d.severity === "error" && d.message.includes("cannot return 'Slice[i32]' from a trait method"),
    );
    assert.ok(hit, `expected the trait-method slice-return refusal, got: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0221");
    assert.equal(
      hit.message,
      "cannot return 'Slice[i32]' from a trait method: a slice is a borrowing three-i32 view that never lives on the heap and a view returned across a trait boundary dispatches through the dyn vtable, whose indirect call carries no borrow marks — the dispatch could not tell the caller which argument's region the view borrows, so the caller's move/drop law could not be derived (a value-struct or owning return crosses the vtable fine; a borrowing view cannot); dispatch statically through a generic bound ('fn f[T: Trait](...) -> Slice[i32]', whose monomorphized call sites the slice-return law checks), or return the owning array and slice at the call site",
    );
  });

  it("the iterator trait has no dyn form: its associated member refuses the object type (E0230)", () => {
    const res = check(`
trait Iterator { type Item; fn next(mut self) -> Option[Self.Item]; }
fn drive(it: dyn Iterator) -> i32 { return 0; }
fn main() -> i32 { 0 }
`);
    const hit = res.diagnostics.find((d) => d.severity === "error" && d.message.includes("no trait-object form"));
    assert.ok(hit, `expected the dyn refusal, got: ${JSON.stringify(res.diagnostics)}`);
    assert.equal(hit.code, "E0230");
  });
});

describe("for over an iterator: the surfaces around the loop", () => {
  it("the corpus file compiles, runs and leaks nothing", async () => {
    const source = readFileSync(join(REPO_ROOT, "tests", "syntax", "for-iterators.rho"), "utf8");
    const { value, live } = await runProject(source, { "std/iter.rho": STD_ITER, "std/test.rho": STD_TEST });
    assert.equal(value, 0, "the std/test suite answers 0");
    assert.equal(live, 0);
  });

  it("a program that never declares the trait refuses by the ordinary law alone", () => {
    const res = check(`
struct Plain { x: i32 }
fn main() -> i32 {
  let p = Plain { x: 1 };
  for v in p {
    print(v);
  }
  0
}
`);
    assert.equal(res.ok, false);
    const hit = res.diagnostics.find((d) => d.message.includes("cannot iterate a value of type 'Plain'"));
    assert.ok(hit);
    assert.equal(hit.code, "E0207");
  });
});
