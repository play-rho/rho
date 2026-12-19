import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import { registryEntry } from "../src/diagnostics.js";

/**
 * The struct-reference-cycle lint (W0207): the struct field-type graph's
 * SCC check, run over the program's concrete struct declarations. Edges are
 * strong fields whose declared type is a heap struct; the pinned laws:
 * - a two-struct cycle warns once, naming both structs and the `weak[T]`
 *   back-edge fix at the field's own span;
 * - the exempt shapes stay silent: a `weak[T]` back edge, the enum payload
 *   spine (a self-referential enum, Option fields included), a struct whose
 *   field is its own type (size-1 component; the write-site lint W0206 owns
 *   the actual self-store), collection fields, and non-struct graphs;
 * - a three-struct cycle warns once per component;
 * - the warning never refuses the program (a lint, not an error), and the
 *   registry row carries a reproducer the census compiles.
 */
function warningsFor(source: string): { count: number; messages: string[]; spans: { start: number; end: number }[] } {
  const result = check(source);
  assert.equal(
    result.ok,
    true,
    `the lint never refuses: ${JSON.stringify(result.diagnostics.filter((d) => d.severity === "error"))}`,
  );
  const warns = result.diagnostics.filter((d) => d.code === "W0207");
  return {
    count: warns.length,
    messages: warns.map((d) => d.message),
    spans: warns.map((d) => ({ start: d.start, end: d.end })),
  };
}

describe("cycle lint W0207: struct field-type graph SCCs", () => {
  it("a two-struct cycle warns once, naming both structs and the weak fix", () => {
    const { count, messages } = warningsFor(
      "struct A { b: B }\nstruct B { a: A }\nfn main() -> i32 { 0 }",
    );
    assert.equal(count, 1);
    const message = messages[0]!;
    assert.ok(message.includes("'A' and 'B'"), message);
    assert.ok(message.includes("reference cycle"), message);
    assert.ok(message.includes("'b' as 'weak[B]'"), message);
    assert.ok(message.includes("struct 'A'"), message);
    assert.ok(message.includes("weak_new"), message);
    assert.ok(message.includes("weak_upgrade"), message);
  });

  it("the warning points at the back edge's field declaration", () => {
    const source = "struct A { b: B }\nstruct B { a: A }\nfn main() -> i32 { 0 }";
    const { spans } = warningsFor(source);
    assert.equal(spans.length, 1);
    // `b: B` on line 1: the field's span names exactly that text.
    assert.equal(source.slice(spans[0]!.start, spans[0]!.end), "b: B");
  });

  it("a weak back edge stays silent", () => {
    assert.equal(warningsFor("struct A { b: weak[B] }\nstruct B { a: A }\nfn main() -> i32 { 0 }").count, 0);
  });

  it("the enum payload spine stays silent (the List enum self-references)", () => {
    assert.equal(warningsFor("enum List { Cons(i32, List), Nil }\nfn main() -> i32 { 0 }").count, 0);
    // An enum-typed field is not a struct edge either: the enum payload is
    // the data shape, even when it closes a loop back through a struct.
    assert.equal(
      warningsFor("struct Node { rest: NodeList }\nenum NodeList { Cons(Node), Nil }\nfn main() -> i32 { 0 }")
        .count,
      0,
    );
    assert.equal(warningsFor("struct Node { next: Option[Node] }\nfn main() -> i32 { 0 }").count, 0);
  });

  it("a struct whose field is its own type stays silent (size-1 component)", () => {
    assert.equal(warningsFor("struct Node { next: Node }\nfn main() -> i32 { 0 }").count, 0);
    // It stays silent even beside a real cycle: the component of {A, B}
    // warns, the self-referential C does not.
    const { count, messages } = warningsFor(
      "struct A { b: B }\nstruct B { a: A }\nstruct C { c: C }\nfn main() -> i32 { 0 }",
    );
    assert.equal(count, 1);
    assert.ok(messages[0]!.includes("'A' and 'B'"));
    assert.ok(!messages[0]!.includes("'C'"));
  });

  it("a three-struct cycle warns once, naming the component and a real back edge", () => {
    const source = "struct A { b: B }\nstruct B { c: C }\nstruct C { a: A }\nfn main() -> i32 { 0 }";
    const { count, messages, spans } = warningsFor(source);
    assert.equal(count, 1);
    assert.ok(messages[0]!.includes("'A', 'B' and 'C'"), messages[0]);
    // The named back edge is one of the component's own strong fields.
    assert.ok(/declare '[abc]' as 'weak\[[ABC]\]'/.test(messages[0]!), messages[0]);
    assert.ok(source.slice(spans[0]!.start, spans[0]!.end).length > 0);
  });

  it("collection and scalar fields are not graph edges", () => {
    // An Array of the struct itself is a normal shape (a tree's children).
    assert.equal(warningsFor("struct A { kids: Array[A] }\nfn main() -> i32 { 0 }").count, 0);
    // Two structs linked only through arrays never warn.
    assert.equal(
      warningsFor("struct A { bs: Array[B] }\nstruct B { back: Array[A] }\nfn main() -> i32 { 0 }").count,
      0,
    );
  });

  it("the registry row exists with a reproducer the census compiles", () => {
    const row = registryEntry("W0207");
    assert.notEqual(row, undefined);
    assert.equal(row!.name, "struct-reference-cycle");
    assert.ok(row!.repro !== undefined, "a checker row carries its reproducer");
    const result = check(row!.repro!.source);
    assert.equal(result.ok, true);
    assert.ok(
      result.diagnostics.some((d) => d.code === "W0207"),
      "the reproducer raises W0207",
    );
  });
});
