import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The `impl Drop` pins: a struct's drop hook (`fn drop(mut self)`)
 * runs exactly once when the value's strong count reaches zero, BEFORE the
 * heap fields are disposed and the block returns to its free list — so the
 * body can still read its own fields — through `?` early returns and
 * `break`, in reverse declaration order at a scope's end, and iteratively
 * through the disposal walk (a 20k-deep chain of hooks stays at constant
 * Wasm call depth). The refusals pin the E0232 header law (heap structs
 * only, one `fn drop(mut self)`, no return value, no generic-parameter
 * form, no `dyn Drop`, no re-declared trait). The byte pins hold the
 * release build to the pre-hook shape for Drop-free programs: the hashes
 * were captured from master f501a32c's compiler and re-captured whenever a
 * deliberate whole-module shape lands (last: the constant-time character
 * access landing — the string header's side-index slot moved every string
 * object's layout and rho_drop gained the side-index release branch, so
 * every Drop-free hash moved; trivial, which carries no drop walk delta,
 * held).
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Compile, run main, collect stdout, and answer the run's facts. */
async function run(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ ret: unknown; out: string; liveObjects: number }> {
  const compiled = compile(source, opts);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let out = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (s) => {
    out += s;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, out, liveObjects: live() };
}

/** Assert the ONLY error is `code` whose message is exactly `text`. */
function expectError(source: string, code: string, text: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === code && errs[0]!.message === text,
    `expected exactly one ${code} '${text}', got: ${JSON.stringify(errs)}`,
  );
}

describe("drop hooks: the release law", () => {
  it("prints exactly once at scope end, in reverse declaration order, and reads its own fields", async () => {
    const { ret, out, liveObjects } = await run(`
      struct Logger { name: string }
      impl Drop for Logger {
        fn drop(mut self) {
          println("drop \${self.name}");
        }
      }
      struct First { n: i32 }
      impl Drop for First {
        fn drop(mut self) {
          println("first \${self.n}");
        }
      }
      fn main() -> i32 {
        let a = Logger { name: "one" };
        let f = First { n: 7 };
        let b = Logger { name: "two" };
        println("body");
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    // Reverse declaration order (b, f, a), each exactly once, and the hook
    // bodies read their own fields — the memory is still the object's own.
    assert.equal(out, "body\ndrop two\nfirst 7\ndrop one\n");
  });

  it("runs the hooks through a `?` early return, innermost first", async () => {
    const { ret, out, liveObjects } = await run(`
      struct T { name: string }
      impl Drop for T {
        fn drop(mut self) {
          println("drop \${self.name}");
        }
      }
      fn inner() -> Result[i32, string] {
        let t = T { name: "inner" };
        let boom: Result[i32, string] = Err("boom");
        let _ = boom?;
        Ok(1)
      }
      fn main() -> i32 {
        let outer = T { name: "outer" };
        match inner() {
          Err(e) => { println("caught \${e}"); }
          Ok(v) => { println("ok \${v}"); }
        }
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    assert.equal(out, "drop inner\ncaught boom\ndrop outer\n");
  });

  it("runs the loop body's hooks on `break`, reverse order within the iteration", async () => {
    const { ret, out, liveObjects } = await run(`
      struct T { name: string }
      impl Drop for T {
        fn drop(mut self) {
          println("drop \${self.name}");
        }
      }
      fn main() -> i32 {
        let mut i = 0;
        while i < 5 {
          let a = T { name: "a\${i}" };
          let b = T { name: "b\${i}" };
          if i >= 1 {
            break;
          }
          i += 1;
        }
        println("after");
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    // Iteration 0's pair dies at the iteration's end (reverse order);
    // iteration 1's pair dies at the break — reverse order there too.
    assert.equal(out, "drop b0\ndrop a0\ndrop b1\ndrop a1\nafter\n");
  });

  it("a 20k-deep chain of hooks runs iteratively: constant Wasm depth, every hook fires", async () => {
    const { ret, out, liveObjects } = await run(`
      struct Ledger { total: i32 }
      impl Ledger {
        fn bump(mut self, d: i32) {
          self.total = self.total + d;
        }
      }
      struct Node { next: Option[Node], ledger: Ledger }
      impl Drop for Node {
        fn drop(mut self) {
          self.ledger.bump(1);
        }
      }
      fn main() -> i32 {
        let ledger = Ledger { total: 0 };
        let mut node: Option[Node] = None;
        let mut i = 0;
        while i < 20000 {
          node = Some(Node { next: node, ledger: ledger });
          i += 1;
        }
        node = None;
        if ledger.total != 20000 {
          return 1;
        }
        println("total=\${ledger.total}");
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    assert.equal(out, "total=20000\n");
  });

  it("an explicit `x.drop()` call runs the body without releasing; the hook still fires at death", async () => {
    const { ret, out, liveObjects } = await run(`
      struct T { name: string }
      impl Drop for T {
        fn drop(mut self) {
          println("drop \${self.name}");
        }
      }
      fn main() -> i32 {
        let mut t = T { name: "x" };
        t.drop();
        println("still alive");
        0
      }
    `);
    assert.equal(ret, 0);
    // The explicit call is an ordinary mut call over a borrowed view: the
    // body runs, nothing is freed, and the object's death runs it again.
    assert.equal(out, "drop x\nstill alive\ndrop x\n");
    assert.equal(liveObjects, 0);
  });

  it("a hook's own calls reach the runtime and other user functions", async () => {
    const { ret, out, liveObjects } = await run(`
      struct T { n: i32 }
      fn describe(n: i32) -> string {
        "value=\${n}"
      }
      impl Drop for T {
        fn drop(mut self) {
          println(describe(self.n));
        }
      }
      fn main() -> i32 {
        let t = T { n: 9 };
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    assert.equal(out, "value=9\n");
  });

  it("a weak-reachable-at-death hook block retires when the last weak goes", async () => {
    const { ret, out, liveObjects } = await run(`
      struct S { n: i32 }
      impl Drop for S {
        fn drop(mut self) {
          println("s\${self.n}");
        }
      }
      fn main() -> i32 {
        let mut s = S { n: 1 };
        let w = Weak.new(s);
        s = S { n: 2 };
        if w.upgrade().isSome() {
          println("upgraded a dead object");
          return 1;
        }
        0
      }
    `);
    assert.equal(ret, 0);
    // The first S died while the weak watched: its hook ran at that death,
    // the upgrade answers None (a parked block is not reachable), and the
    // last weak's drop retires it. The second S dies at the scope's end like
    // any Drop struct. Zero leaks through both.
    assert.equal(out, "s1\ns2\n");
    assert.equal(liveObjects, 0);
  });

  it("a cycle of Drop structs never runs the hooks and strands the objects", async () => {
    const { ret, out, liveObjects } = await run(
      `
      struct Node { peer: Option[Node] }
      impl Drop for Node {
        fn drop(mut self) {
          println("never");
        }
      }
      fn main() -> i32 {
        let mut a = Node { peer: None };
        let mut b = Node { peer: None };
        a.peer = Some(b);
        b.peer = Some(a);
        0
      }
    `,
      { build: { allocLog: true } },
    );
    assert.equal(ret, 0);
    // A count that never reaches zero: no hook output, two stranded
    // objects — the leak report's `[Drop]` rows name them. The Some
    // wrappers never allocate (the nullable-pointer repr), so the cycle
    // strands exactly the two Nodes.
    assert.equal(out, "");
    assert.equal(liveObjects, 2);
  });
});

describe("the disposal walk's buffer recycling: the wide-array strand", () => {
  // The walk recycles an array's element buffer by the width the object's
  // tag names. The wide scalar arrays (Array[i64]/Array[u64]/Array[f64],
  // tag 12) were once recycled at cap * 4 — one class below the block's
  // bump reservation — and the exact-class free lists (no split) stranded
  // the block there: a 20k create+fill+drop loop grew 818 pages while the
  // Array[i32] twin held flat 0 (live_objects 0 both sides — a free-list
  // mis-listing, not an RC leak). These pins hold the churn shapes to the
  // twin's flat line through the deterministic page-delta channel.
  async function runPages(
    source: string,
  ): Promise<{ ret: unknown; pagesBefore: number; pagesAfter: number; liveObjects: number }> {
    const compiled = compile(source);
    assert.equal(
      compiled.ok,
      true,
      `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.ok(compiled.wasm);
    assert.equal(
      compiled.rcVerify?.ok,
      true,
      `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
    );
    const instance = await instantiateRho(compiled.wasm.slice(), () => {});
    const memory = instance.exports.memory as WebAssembly.Memory;
    const pagesBefore = memory.buffer.byteLength / 65536;
    const ret = (instance.exports.main as () => unknown)();
    const pagesAfter = memory.buffer.byteLength / 65536;
    const live = instance.exports["__rho_live_objects"] as () => number;
    return { ret, pagesBefore, pagesAfter, liveObjects: live() };
  }

  /** The churn shape the strand probe measured: one 256-slot array created, filled and dropped per iteration, after a one-iteration warm so the growth reallocs' one-time recycle effects cannot mask the shape. */
  const churn = (elem: string, lit: string) => `
    fn churn(n: i32) -> i32 {
      let mut sink = 0;
      let mut i = 0;
      while i < n {
        let mut a: Array[${elem}] = Array.new();
        let mut j = 0;
        while j < 256 { a.push(${lit}); j += 1; }
        sink += a.len();
        i += 1;
      }
      sink
    }
    fn main() -> i32 {
      let warm = churn(1);
      let churned = churn(20000);
      warm + churned
    }
  `;

  it("a 20k create+fill+drop churn of Array[f64] holds the page counter flat, exactly like the Array[i32] twin", async () => {
    const wide = await runPages(churn("f64", "1.5"));
    const word = await runPages(churn("i32", "7"));
    assert.equal(wide.ret, word.ret);
    assert.equal(wide.pagesAfter, wide.pagesBefore, "the f64 churn grew linear memory");
    assert.equal(word.pagesAfter, word.pagesBefore, "the i32 twin grew linear memory");
    assert.equal(wide.liveObjects, 0);
    assert.equal(word.liveObjects, 0);
  });

  it("Array[i64] and Array[u64] churn flat the same way", async () => {
    const word = await runPages(churn("i64", "7i64"));
    const unsigned = await runPages(churn("u64", "7u64"));
    assert.equal(word.pagesAfter, word.pagesBefore, "the i64 churn grew linear memory");
    assert.equal(unsigned.pagesAfter, unsigned.pagesBefore, "the u64 churn grew linear memory");
    assert.equal(word.liveObjects, 0);
    assert.equal(unsigned.liveObjects, 0);
  });

  it("grown-then-dropped wide arrays free their final buffers: three grown arrays in sequence reuse the classes and stay at the start page", async () => {
    const { ret, pagesBefore, pagesAfter, liveObjects } = await runPages(`
      fn grow300(f: f64) -> f64 {
        let mut a: Array[f64] = Array.new();
        let mut i = 0;
        while i < 300 { a.push(f); i += 1; }
        let last = a.get(299);
        last
      }
      fn main() -> i32 {
        let first = grow300(1.5);
        let second = grow300(2.5);
        let third = grow300(3.5);
        if first != 1.5 || second != 2.5 || third != 3.5 { return 1; }
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(pagesAfter, pagesBefore, "the grown arrays' buffers were not recycled");
    assert.equal(liveObjects, 0);
  });
});

describe("drop impl refusals: the E0232 header law", () => {
  it("refuses a value struct — no heap identity, no death to hook", () => {
    expectError(
      `value struct P { x: i32 }
impl Drop for P {
  fn drop(mut self) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "cannot impl 'Drop' for value struct 'P': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run; make 'P' a plain (heap) struct, or move the cleanup into a method the code calls explicitly",
    );
  });

  it("refuses an enum — variants rebuild, they do not mutate in place", () => {
    expectError(
      `enum E { A, B }
impl Drop for E {
  fn drop(mut self) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "cannot impl 'Drop' for 'E': the drop hook rides a heap struct's release — a struct's 'fn drop(mut self)' runs when its strong count reaches zero, and 'E' has no such death to hook",
    );
  });

  it("refuses a primitive", () => {
    expectError(
      `impl Drop for i32 {
  fn drop(mut self) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "cannot impl 'Drop' for 'i32': the drop hook rides a heap struct's release — a struct's 'fn drop(mut self)' runs when its strong count reaches zero, and 'i32' has no such death to hook",
    );
  });

  it("refuses the plain-self spelling — the walk owns the reference", () => {
    expectError(
      `struct S { n: i32 }
impl Drop for S {
  fn drop(self) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "the drop hook's receiver must be mutable: write 'fn drop(mut self)' — the plain 'self' spelling would hand the hook an owned reference and release the object the disposal walk still owns",
    );
  });

  it("refuses extra parameters and a return value", () => {
    expectError(
      `struct S { n: i32 }
impl Drop for S {
  fn drop(mut self, extra: i32) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "the drop hook takes exactly the receiver: write 'fn drop(mut self)' — no other parameters, and no return value",
    );
    expectError(
      `struct S { n: i32 }
impl Drop for S {
  fn drop(mut self) -> i32 {
    return self.n;
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "the drop hook returns nothing: write 'fn drop(mut self)' without a '-> T' — the walk calls it for its effect, and its value has no reader",
    );
  });

  it("refuses an impl block that carries any method but the one hook", () => {
    expectError(
      `struct S { n: i32 }
impl Drop for S {
  fn tidy(mut self) {
    self.n = 0;
  }
}
fn main() -> i32 { 0 }
`,
      "E0232",
      "an impl 'Drop' for 'S' carries exactly one method 'fn drop(mut self)' — the runtime's disposal walk calls it when a 'S' value's strong count reaches zero",
    );
  });

  it("refuses a second impl — one hook per struct (E0230)", () => {
    const errs = errorsOf(`struct S { n: i32 }
impl Drop for S {
  fn drop(mut self) {
    println("one");
  }
}
impl Drop for S {
  fn drop(mut self) {
    println("two");
  }
}
fn main() -> i32 { 0 }
`);
    assert.equal(errs.length, 1);
    assert.equal(errs[0]!.code, "E0230");
    assert.match(errs[0]!.message, /method 'drop' is already defined on 'S'/);
  });

  it("refuses the generic-parameter form — one impl per concrete instantiation", () => {
    const errs = errorsOf(`struct P[T] { a: T }
impl Drop for P[T] {
  fn drop(mut self) {
    println("gone");
  }
}
fn main() -> i32 { 0 }
`);
    assert.equal(errs.length, 1);
    assert.equal(errs[0]!.code, "E0232");
    assert.match(errs[0]!.message, /a Drop impl cannot target a generic type's parameter form/);
  });

  it("refuses a re-declared `trait Drop` (E0230)", () => {
    expectError(
      `trait Drop {
  fn drop(mut self);
}
fn main() -> i32 { 0 }
`,
      "E0230",
      "trait 'Drop' is the compiler's destructor trait — write 'impl Drop for S { fn drop(mut self) { ... } }' to hook a struct's release; the trait itself cannot be re-declared",
    );
  });

  it("boxes `dyn Drop` — the mut requirement keeps the trait-object form", () => {
    // A mut requirement's dispatch is the borrowed shape (the box is read,
    // the thunk hands the hook the borrowed receiver it declares), so the
    // trait-object form exists — and the dispatching binding is a mutable
    // place, the one mutability law's root. The explicit call and the
    // walk's own release stay the object's life paths — the box drops at
    // scope end, the hook fires once, nothing leaks.
    const source = `struct S { n: i32 }
impl Drop for S {
  fn drop(mut self) {
    println("drop \${self.n}");
  }
}
fn main() -> i32 {
  let mut d: dyn Drop = S { n: 1 } as dyn Drop;
  d.drop();
  0
}
`;
    const compiled = compile(source, { path: "t-dyn-drop.rho" });
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
  });

  it("accepts a concrete impl of a generic struct instance and runs it", async () => {
    const { ret, out, liveObjects } = await run(`
      struct P[T] { a: T }
      impl Drop for P[i32] {
        fn drop(mut self) {
          println("p\${self.a}");
        }
      }
      fn main() -> i32 {
        let p = P { a: 42 };
        println("mid");
        0
      }
    `);
    assert.equal(ret, 0);
    assert.equal(liveObjects, 0);
    assert.equal(out, "mid\np42\n");
  });
});

describe("drop hooks: the byte-identity law", () => {
  // A Drop-free release build must emit exactly the pre-hook bytes. The
  // hashes (sha256 over the module; re-captured on the abi-1.3 freeze — the
// prologue's minor byte names the link records' minor, and again on the
// core pair's 1.1 rise — the type registry's addition, the prologue's
// trailing u16 carrying the same bytes at the new value) and byte lengths were captured from
  // master f501a32c's compiler for these exact sources; a red here means
  // codegen moved for programs that carry no Drop impl — re-record only
  // after verifying the move is intended and hook-free shapes stay honest.
  // ABI v6's capability list moved every pin +1 (an empty list is one count
  // byte) and re-hashed them; the code sections are untouched. The
  // borrow-sandwich pass later moved ONLY the structs pin (−60 B: the
  // `dup`/`drop` pair around the `b.label`/`b.items.len()` reads and the
  // `a.n` read is gone, and `rho_dup`'s body drops out of demand); the
  // weak/strings/trivial shapes already rode borrowed paths and stayed.
  // Escape promotion then moved the structs pin again (−259 B: `a` and `b`
  // are both non-escaping constructors — `b`'s every mention is a field
  // base — so both allocations dissolve into frame slots and the allocator
  // itself falls out of demand); the weak pin stays byte-exact: its `s`
  // escapes into `Weak.new` and the refusal leaves no trace in the module.
  // The #[export] landing's ABI v7 wrote one more count byte into the
  // section even for an export-free module (+1 B): 5405 (the law's tree,
  // pre-escape) − 259 (escape's documented delta) = 5146, re-recorded on
  // the composite after the behavior run stayed clean and the other three
  // pins stayed byte-exact — no universal codegen drift, the move is the
  // section's arithmetic. The aggregate-constant landing then moved every
  // pin whose module pulls a runtime helper with a free-list push: the
  // allocator's static-immortal guard (a pointer below the heap base never
  // enters the free lists — one compare per push) rode every push body.
  // Re-measured on the ABI v8 composite: structs +198 (5148 → 5346), weak
  // +198 (3737 → 3935), strings +220 (7295 → 7515, its map mutators carry
  // more push sites) — each pin's code delta is the guard's own bytes, the
  // hashes recomputed over the same sources. trivial stays byte-exact (no
  // helper, no push). The OOM-site landing moved every pin whose module
  // allocates: rho_alloc's site argument becomes universal (an i32.const
  // at every call site, and the two-argument type leaves the type table
  // where nothing else holds it), so the deltas are that signature's own
  // arithmetic — structs +1 (5346 → 5347), weak −2 (3935 → 3933, the
  // dropped two-argument type outweighs its one call's constant), strings
  // +8 (7515 → 7523) — the hashes recomputed over the same sources.
  // trivial stays byte-exact: the module allocates nothing, so no alloc
  // call or signature ever reaches it. The ergonomics batch's
  // replace-in-place law then moved strings alone (−13, 7523 → 7510): its
  // module is the one that sets an existing key, so rho_map_set's
  // modification-counter bump sequence leaves it; the other pins never
  // overwrite and hold.
  // The bytes and hashes re-recorded three times: the rho_abi section's
  // record grammar (the 8-byte prologue plus seven length-framed records,
  // the frames' fixed-width lengths replacing the tail fields) reshaped
  // the metadata, +42 bytes on every module, codegen untouched; the
  // trap-law composite added its own +86 (the __rho_trap_leaked export
  // entry, its name-section entry and body, and main's live-count store);
  // the memory statistics then joined the six getters beside the leak
  // counter in every module's export surface (each its export entry,
  // name-section entry and body, with the counting helpers and the
  // rho_alloc-tail count call riding the fixed runtime) — +602 on the
  // bare module, the allocating pins' deltas carrying their own counting
  // calls on top. The trap record's read side then joined the same frozen
  // specification surface: `rho_trap(ptr, cap) -> len` is its own export
  // entry, section sig row, name-section entry and body, plus the
  // (i32,i32)->i32 type row where no other included helper already holds
  // one — +172 on trivial/structs/weak, +166 on strings (its type table
  // already carries the pair-i32 type, and its larger index fields
  // re-encode one byte narrower). The entry law's record clear rides the
  // existing prologue store slot and moves no user body. The panic hook's
  // merge then bumped the prologue's abiMinor to 1.1 (the grammar's first
  // addition, the panic-hook record): one byte per module — the minor
  // half-word's low byte — with the sizes and the codegen untouched, and
  // the four hashes re-recorded on the composite with that mover named.
  // The tuple/collection boundary kinds then bumped it to 1.2 (the reserved
  // band's first allocations, the same one-byte prologue mover): the sizes
  // hold and the four hashes re-record on the composite with that mover.
  // The temp-IR diet then shaved each allocating pin (structs −4,
  // weak −4, strings −12): the
  // adjacent fold pairs `local.set T; local.get T` for the if/store/return
  // shapes away (the producer rides the operand stack into its consumer,
  // the while-condition fold's straight-line twin), two bytes per pair on
  // each site the pins' bodies spell — trivial stays byte-exact (its body
  // has no producer-consumer pair). Hashes recomputed over the same
  // sources on the union, both movers named. The constant-time character
  // access landing then re-captured three pins on its union (structs
  // 6686, weak 5278, strings 8831 — rho_drop's string branch, the
  // side-index slot's raw buffer release, riding every module's disposal
  // walk), and the [host] wasi recording adds +13 to every pin on this
  // final union (structs 6686 → 6699, weak 5278 → 5291, strings 8831 →
  // 8844): the capability list records the tiers the import section
  // carries, and each pin's status main carries the `_start` wrapper's
  // `proc_exit` — one count byte plus the 12-char `wasi-streams` name;
  // trivial holds its 1374 (1361 + the same 13). Hashes recomputed on
  // the composite with every mover named. The [host] wasi recording
  // then added +13 to every pin (1361 → 1374, 6577 → 6590, 5177 → 5190,
  // 8726 → 8739): the capability list records the tiers the import
  // section carries, and each pin's status main carries the `_start`
  // wrapper's `proc_exit` — one count byte plus the 12-char
  // `wasi-streams` name — the same +13 on all four, hashes recomputed on
  // the composite with that mover named. The hoist widenings
  // (stage B's header-neutral kinds and stage C's per-receiver alias
  // judge, commit 5fe19633) then moved only the strings pin
  // (8844 → 8858, +14): the keys-loop body's map reads now carry the
  // widened hoist's header/receiver claims, a few hoisted-load setup
  // pairs around an otherwise unchanged walk; trivial, structs and weak
  // hold (no qualifying loop shape). Hash recomputed on the composite
  // with that mover named. The handles landing's entry-context save-state
  // init (the closures-out fn value's rho_invoke re-entry needs the saved
  // stack pointer) then added +4 to every pin (1374 → 1378, 6699 → 6703,
  // 5291 → 5295, 8858 → 8862): the entry wrapper's prologue carries the
  // save-state store on every module, the same +4 on all four, hashes
  // recomputed on the composite with that mover named. The
  // half-array disposal branch then extended the shared walk by one tag
  // compare-and-push (Array[f16]/Array[bf16] recycling at cap * 2), +85
  // (weak +88) on every module that carries the walk (structs 6703 →
  // 6788, weak 5295 → 5383, strings 8862 → 8947; trivial carries no
  // disposal walk
  // and holds), the object size recovery's tag-10 range check widening to
  // cover 10..11 as part of the same mover, hashes recomputed on the
  // composite with that mover named. The wide-array strand's heal then
  // extended the walk the same way — the wide tag's compare-and-push
  // (Array[i64]/Array[u64]/Array[f64] recycling at cap * 8), +82 on every
  // module that carries the walk (structs 6788 → 6870, weak 5383 → 5465,
  // strings 8947 → 9029; trivial holds), the object size recovery's
  // tag-10 range check widening to cover 10..12 as part of the same
  // mover, hashes recomputed on the composite with that mover named. The
  // kind's landing rides the ABI
  // pair's sixth addition (1.6, beside master's 1.4 `fn` and 1.5
  // `handle` kinds): the prologue's trailing u16 carries the new minor
  // value in the same two bytes, the byte lengths unchanged, the four
  // hashes re-captured beside the abi-1.3 freeze's. The seventh addition
  // (1.7) carried BOTH movers at once — the declaration polish merge's
  // docs and worker-exports records and the extern-handle
  // kind (code 23; both written only when the module carries them, and
  // absent here) — and the async face's records ride the eighth (1.8, the
  // async-exports and async-imports ordinals, absent here for the same
  // only-when-carried law), the dynamic VALUE kind the ninth (1.9, item
  // 132 — code 24, the builtin dynamic type's held-opaque JavaScript
  // value, absent here the same way): every length holds — the mover is
  // the prologue's minor half-word's low byte — and the four hashes
  // re-recorded on the composite with that mover named. The buffer
  // grow-to-class cap fill is the latest mover (+36 on the two pins that
  // pull an array-push body — the push growth computes class_index and
  // class_size above the fine band instead of doubling unconditionally, the
  // string lever's law generalized to array buffers; trivial and weak pull
  // no push body and hold byte-for-byte). The wide-literal cure's hoisted pair
  // then re-indexed the structs pin's `[1, 2, 3]` literal without moving a
  // length: the hoisted receiver/element pair replaces the per-element
  // temps, the literal's local indices shrink below the byte lengths the
  // small-LEB encodings were using, and the same 6906 bytes carry a new
  // hash (trivial, weak and strings hold no literal push and hold
  // byte-for-byte). The structured-SSA pipeline is the current mover: the
  // disposal walk's legalized spelling adds +4 to every walk-carrying pin
  // (structs 6906 → 6910, weak 5465 → 5469) and +22 to strings (9065 →
  // 9087, whose string branch rides the walk's re-spelled tail); trivial
  // holds byte-for-byte — the mover is the walk, not the prologue. Hashes
  // recomputed on the composite with that mover named. The hoist alias
  // judge's widening (the fresh-birth chase's copy hops and the alias
  // keys' type conjunct) moved strings +20 (9087 → 9107, whose keys
  // loop's map reads now carry the hoisted header words the judge no
  // longer poisons — the loop's accumulator roots at a static string and
  // the alias keys keep it off the map receivers); trivial, structs and
  // weak hold there (no qualifying loop shape). The jump-table dispatch
  // is the next mover, and it pays bytes back: rho_drop's per-death
  // compare chain became a br_table over the type tag (the registered
  // layouts mint dense ids from 16; one arm per present tag, the default
  // arm abandons via objSize 0), so the chain's compare-and-branch
  // ladder leaves and each walk-carrying pin shrinks by its
  // registered-layout count. Both movers ride this composite; hashes
  // recomputed on it with both named. The nullable-pointer Option repr
  // (EnumDef.niche) is the current mover: the structs pin's
  // Option[Node] Some sites lose their rho_alloc calls and the niche
  // enum def's drop-walk arm skips the br_table (6889 -> 6845), and the
  // weak pin's upgrade takes the niche twin (5450 -> 5373) — trivial and
  // strings hold byte-for-byte (no niche Option in either).
  const PINS: { name: string; source: string; bytes: number; sha256: string }[] = [
    { name: "trivial", source: "fn main() -> i32 { 0 }\n", bytes: 1378, sha256: "d4131ba933163931b17f0ac8bc88f0bf56e2d14a3a046564c22d126e633446db" },
    { name: "structs", source: `struct Node { n: i32, next: Option[Node] }
struct Box { label: string, items: Array[i32] }
fn main() -> i32 {
  let a = Node { n: 1, next: None };
  let mut b = Box { label: "b", items: [1, 2, 3] };
  let mut i = 0;
  while i < 50 {
    b.items.push(i);
    i += 1;
  }
  if a.n != 1 {
    return 1;
  }
  println("\${b.label}=\${b.items.len()}");
  0
}

`, bytes: 6845, sha256: "b608d84faaee7848a65c024079159bcabcedf45b99c7020e077e615d50fdd7c3" },
    { name: "weak", source: `struct S { n: i32 }
fn main() -> i32 {
  let s = S { n: 3 };
  let w = Weak.new(s);
  if w.upgrade().isSome() {
    return 1;
  }
  0
}

`, bytes: 5373, sha256: "5e403f1b371993db2b1c00947762610c9b1c8a48d2668cf03736edc1798b812e" },
    { name: "strings", source: `fn main() -> i32 {
  let mut m: Map[string, i32] = Map.new();
  let mut i = 0;
  while i < 30 {
    m.set("k\${i}", i * 7);
    i += 1;
  }
  let mut t = 0;
  for k in m.keys() {
    match m.get(k) {
      Some(v) => { t += v; }
      None => { t += 1000; }
    }
  }
  println("\${t}");
  0
}

`, bytes: 9090, sha256: "afd139a8aa9addab6689f955240d33f0411f7ed0acf67c94c34c8f7e4d573827" },
  ];

  for (const pin of PINS) {
    it(`a Drop-free program compiles byte-identical to the pre-hook shape (${pin.name})`, () => {
      const result = compile(pin.source);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.ok(result.wasm);
      assert.equal(result.wasm.length, pin.bytes, `byte length moved for ${pin.name}`);
      const sha256 = createHash("sha256").update(Buffer.from(result.wasm)).digest("hex");
      assert.equal(sha256, pin.sha256, `bytes moved for ${pin.name}`);
    });
  }
});
