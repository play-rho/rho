import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * The trait-visibility law, pinned at the parser and the run: a trait
 * method carries no `pub` — it has no visibility of its own and inherits
 * the trait's, whose own `pub` makes the trait and its requirements the
 * module's public surface; a trait impl's method takes no `pub` either (it
 * implements the trait's contract); only an inherent impl's methods spell
 * `pub` for exported access, and an `ext` block's methods keep their
 * `pub fn` spelling. The two refusals are the parser's pointed E0100s: the
 * message says methods inherit the trait's visibility and names the fix
 * (delete `pub` here, or spell `pub` on the trait declaration), the span
 * covers exactly the `pub` modifier, and the structured `data` names the
 * quick-fix family the language server answers with the modifier's
 * deletion. The built-in operator traits are public traits — an `Eq` impl's
 * method is public through the trait and `==` dispatches to it.
 */

/** The trait-body refusal: exact message, E0100 over the `pub` span, the
 * quick-fix family's data, and no cascade behind it. */
function expectTraitBodyPubRefusal(source: string, context: string): void {
  const result = check(source);
  assert.equal(result.ok, false, `${context}: expected the refusal`);
  const message =
    "a trait method takes no 'pub' — a method has no visibility of its own and inherits the trait's: delete 'pub' here, and spell 'pub' on the trait declaration if the trait is meant to be public";
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(hit !== undefined, `${context}: ${JSON.stringify(result.diagnostics)}`);
  assert.equal(hit.code, "E0100", context);
  assert.equal(hit.severity, "error", context);
  const at = source.indexOf("pub fn");
  assert.ok(at >= 0, `${context}: fixture must spell 'pub fn'`);
  assert.deepEqual([hit.start, hit.end], [at, at + 3], `${context}: the span covers 'pub'`);
  assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-body" }, context);
  assert.equal(result.diagnostics.length, 1, `${context}: one diagnostic, no cascade`);
}

/** The trait-impl refusal: same family, the impl-side message and scope. */
function expectTraitImplPubRefusal(source: string, context: string): void {
  const result = check(source);
  assert.equal(result.ok, false, `${context}: expected the refusal`);
  const message =
    "a trait impl's methods take no 'pub' — the method implements the trait's requirement and is visible wherever the trait is: delete 'pub' here (the exported-access spelling is an inherent impl method's 'pub fn')";
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(hit !== undefined, `${context}: ${JSON.stringify(result.diagnostics)}`);
  assert.equal(hit.code, "E0100", context);
  const at = source.indexOf("pub fn");
  assert.ok(at >= 0, `${context}: fixture must spell 'pub fn'`);
  assert.deepEqual([hit.start, hit.end], [at, at + 3], `${context}: the span covers 'pub'`);
  assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-impl" }, context);
  assert.equal(result.diagnostics.length, 1, `${context}: one diagnostic, no cascade`);
}

async function runMain(source: string): Promise<number | bigint> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  return (instance.exports["main"] as () => number | bigint)();
}

describe("trait visibility: the accepted spellings", () => {
  it("a plain trait and its impl compile clean", () => {
    const result = check(`
      trait Greet {
        fn hi(self) -> i32;
      }
      struct Cat {
        w: i32,
      }
      impl Greet for Cat {
        fn hi(self) -> i32 { self.w }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("pub on the trait declaration compiles — the trait's surface is public", () => {
    const result = check(`
      pub trait Greet {
        fn hi(self) -> i32;
      }
      struct Cat {
        w: i32,
      }
      impl Greet for Cat {
        fn hi(self) -> i32 { self.w }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("an inherent impl's pub fn keeps its exported-access meaning", () => {
    const result = check(`
      struct Cat {
        w: i32,
      }
      impl Cat {
        pub fn hi(self) -> i32 { self.w }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("an ext block's pub fn keeps its meaning", () => {
    const result = check(`
      struct Cat {
        w: i32,
      }
      ext Cat {
        pub fn greet(self) -> string { "meow" }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("a default method body in a trait takes no pub either", () => {
    expectTraitBodyPubRefusal(
      `
      trait Greet {
        pub fn hi(self) -> i32 { 7 }
      }
      fn main() -> i32 { 0 }
    `,
      "default body",
    );
  });

  it("the built-in Eq trait's method is public through the trait, and == dispatches", async () => {
    // The operator traits are public traits whose impl methods take no
    // modifier: the method is public through the trait, and the operator
    // expression dispatches to it.
    const value = await runMain(`
      struct Pt {
        x: i32,
        y: i32,
      }
      impl Eq for Pt {
        fn eq(self, other: Pt) -> bool {
          self.x == other.x && self.y == other.y
        }
      }
      fn main() -> i32 {
        let a = Pt { x: 1, y: 2 };
        let b = Pt { x: 1, y: 2 };
        let c = Pt { x: 9, y: 2 };
        if a == b && a != c {
          println("eq through the trait");
        }
        0
      }
    `);
    assert.equal(value, 0);
  });
});

describe("trait visibility: the refused spellings", () => {
  it("pub fn inside a trait body is the pointed visibility refusal", () => {
    expectTraitBodyPubRefusal(
      `
      trait Greet {
        pub fn hi(self) -> i32;
      }
      fn main() -> i32 { 0 }
    `,
      "trait body requirement",
    );
  });

  it("the refusal names the trait-declaration fix in its message", () => {
    const result = check("trait Greet {\n  pub fn hi(self) -> i32;\n}\n");
    const hit = result.diagnostics[0]!;
    assert.match(hit.message, /inherits the trait's visibility|inherits the trait's/);
    assert.match(hit.message, /delete 'pub' here/);
    assert.match(hit.message, /spell 'pub' on the trait declaration/);
  });

  it("pub fn on a trait impl's method is refused with the impl-side message", () => {
    expectTraitImplPubRefusal(
      `
      trait Greet {
        fn hi(self) -> i32;
      }
      struct Cat {
        w: i32,
      }
      impl Greet for Cat {
        pub fn hi(self) -> i32 { self.w }
      }
      fn main() -> i32 { 0 }
    `,
      "trait impl method",
    );
  });

  it("the refusal stays one line and the body's other members parse on", () => {
    const result = check(`
      trait Greet {
        pub fn hi(self) -> i32;
        fn bye(self) -> i32;
      }
      struct Cat {
        w: i32,
      }
      impl Greet for Cat {
        fn hi(self) -> i32 { self.w }
        fn bye(self) -> i32 { 0 }
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 1, JSON.stringify(result.diagnostics));
    assert.match(result.diagnostics[0]!.message, /takes no 'pub'/);
  });

  it("pub before an associated type in a trait body refuses with the member wording", () => {
    const result = check(`
      trait Iter {
        pub type Item;
      }
      fn main() -> i32 { 0 }
    `);
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find((d) => d.message.includes("a trait member takes no 'pub'"));
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.code, "E0100");
    assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-body" });
  });

  it("a doc comment between the modifier and fn leaves the span on 'pub' and parses on", () => {
    // The comment rides between the consumed modifier and the member it
    // documents: the refusal still spans exactly the `pub` token, the member
    // parses (comments are trivia), and nothing cascades behind it.
    const source = "trait Greet {\n  pub /// the trait's voice\n  fn hi(self) -> i32;\n}\nfn main() -> i32 { 0 }\n";
    const result = check(source);
    assert.equal(result.ok, false, "expected the refusal");
    assert.equal(result.diagnostics.length, 1, JSON.stringify(result.diagnostics));
    const hit = result.diagnostics[0]!;
    assert.equal(hit.message.startsWith("a trait method takes no 'pub'"), true, hit.message);
    assert.equal(hit.code, "E0100");
    assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-body" });
    const at = source.indexOf("pub");
    assert.deepEqual([hit.start, hit.end], [at, at + 3], "the span covers 'pub', not the comment or the member");
  });

  it("two pub methods in one trait answer one diagnostic each, and the body parses on", () => {
    const source = `
      trait Greet {
        pub fn hi(self) -> i32;
        pub fn bye(self) -> i32;
        fn last(self) -> i32;
      }
      struct Cat {
        w: i32,
      }
      impl Greet for Cat {
        fn hi(self) -> i32 { self.w }
        fn bye(self) -> i32 { 0 }
        fn last(self) -> i32 { 0 }
      }
      fn main() -> i32 { 0 }
    `;
    const result = check(source);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 2, JSON.stringify(result.diagnostics));
    const hits = result.diagnostics.filter((d) => d.message.startsWith("a trait method takes no 'pub'"));
    assert.equal(hits.length, 2, JSON.stringify(result.diagnostics));
    for (const hit of hits) {
      assert.equal(hit.code, "E0100");
      assert.deepEqual(hit.data, { fix: "remove-pub-modifier", scope: "trait-body" });
      assert.equal(source.slice(hit.start, hit.end), "pub", "each span covers its own modifier");
    }
    // The spans name the two distinct modifiers, in order.
    const first = source.indexOf("pub fn hi");
    const second = source.indexOf("pub fn bye");
    assert.deepEqual(hits.map((h) => h.start), [first, second]);
  });

  it("pub on a trait-impl method for a generic trait refuses with the impl-side message", () => {
    expectTraitImplPubRefusal(
      `
      trait Render {
        fn render(self) -> string;
      }
      struct Pair[A, B] {
        a: A,
        b: B,
      }
      impl Render for Pair[A, B] {
        pub fn render(self) -> string { "p" }
      }
      fn main() -> i32 { 0 }
    `,
      "generic trait impl method",
    );
  });
});
