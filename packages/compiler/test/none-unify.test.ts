import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile } from "../src/index.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
}> {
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
    `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );

  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  const liveObjects = live();
  return { value, liveObjects };
}

interface Diag {
  severity: string;
  message: string;
  code?: string;
}

function diagnosticsOf(source: string): Diag[] {
  return check(source).diagnostics;
}

function assertHasError(diags: Diag[], message: string, code: string): void {
  const hit = diags.some((d) => d.severity === "error" && d.message === message && d.code === code);
  assert.ok(
    hit,
    `expected error '${message}' (${code}) among:\n${diags.map((d) => `${d.severity}[${d.code ?? "?"}]: ${d.message}`).join("\n")}`,
  );
}

describe("bare empty-variant literals unify with sibling branches", () => {
  // The literal's own check has no expected type to read when the `let` is
  // unannotated, so it used to take the default instantiation `Option[i32]`
  // and fail the branch against a sibling already carrying `Option[string]`.
  // The sibling fixes the payload; the literal follows it.

  it("a bare None match arm takes the sibling arm's payload", async () => {
    const { value, liveObjects } = await runMain(`
      enum Json { Null, Str(string), Num(i32) }

      fn main() -> i32 {
        let v = Json::Num(7);
        let t = match v {
          Json::Str(b) => string::from_bytes(b.intoBytes()),
          _ => Option::None,
        };
        if t.isNone() { return 7; }
        return 0;
      }
    `);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("a bare None arm leading the match still follows a later arm's payload", async () => {
    // The default instantiation must not LEAD the arm join: the first
    // payload-fixing arm anchors every bare literal before it, and the match
    // carries Option[string] — the Some arm's answer proves it.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t = match 2 {
          1 => Option::None,
          _ => Option::Some("later"),
        };
        return t.unwrapOr("zzz").len();
      }
    `);
    assert.equal(value, 5);
    assert.equal(liveObjects, 0);
  });

  it("a bare None else branch takes the then branch's payload", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t = if 2 > 1 { Option::Some("then") } else { Option::None };
        return t.unwrapOr("zzz").len();
      }
    `);
    assert.equal(value, 4);
    assert.equal(liveObjects, 0);
  });

  it("a bare None then branch takes the else branch's payload", async () => {
    // The taken branch allocates the re-anchored literal; unwrapOr answers
    // the fallback only because the payload really is Option[string].
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t = if 2 > 1 { Option::None } else { Option::Some("else") };
        return t.unwrapOr("zzz").len();
      }
    `);
    assert.equal(value, 3);
    assert.equal(liveObjects, 0);
  });

  it("a bare None riding a block tail unifies like a direct arm", async () => {
    // The branch's value position can sit behind block statements; the walk
    // reads the block's tail, and both taken tails answer the fallback.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t = match 1 {
          1 => { Option::None },
          _ => { Option::Some("blk") },
        };
        let u = if 2 > 1 {
          let _ = 1;
          Option::None
        } else {
          Option::Some("b")
        };
        return t.unwrapOr("zzz").len() + u.unwrapOr("zzz").len();
      }
    `);
    // Both taken arms are the bare literals: "zzz".len() = 3 each.
    assert.equal(value, 6);
    assert.equal(liveObjects, 0);
  });

  it("the re-anchored payload stays leak-free under churn", async () => {
    // Each iteration allocates the literal under the sibling's layout; the
    // RC balance must hold for the Option[string] wrappers the None path
    // builds and drops.
    const { value, liveObjects } = await runMain(`
      enum Json { Null, Str(string) }

      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 100 {
          let v = if i % 2 == 0 { Json::Str("abc") } else { Json::Null };
          let t = match v {
            Json::Str(s) => string::from_bytes(s.intoBytes()),
            _ => Option::None,
          };
          acc += t.unwrapOr("zz").len();
          i += 1;
        }
        return acc;
      }
    `);
    // 50 iterations answer Some("abc") (3), 50 answer None and unwrap to "zz" (2).
    assert.equal(value, 250);
    assert.equal(liveObjects, 0);
  });

  it("bare Nones unify across an else-if chain", async () => {
    // The chain link joins first (its trailing None anchors onto the
    // concrete arm), then the outer join anchors the leading None onto the
    // chain's type — both directions of the law in one program.
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let a = 1 == 2;
        let b = 1 == 2;
        let t = if a { Option::None } else if b { Option::Some("mid") } else { Option::None };
        return t.unwrapOr("zzz").len();
      }
    `);
    assert.equal(value, 3);
    assert.equal(liveObjects, 0);
  });

  it("a bare None arm inside a generic body re-resolves per instantiation", async () => {
    // The sibling-arm law holds inside a generic body too: the None arm is
    // checked once against the body's own type parameter, and every
    // instantiation (i32, string, and the if-join's string) must answer with
    // ITS payload — the default Option[i32] must not leak from one
    // instantiation into another's check, and the string instantiation's
    // None path must move no payload it never had (RC stays balanced under
    // the churn).
    const { value, liveObjects } = await runMain(`
      fn pick[T](o: Option[T], fb: T) -> T {
        match o {
          Option::Some(v) => v,
          Option::None => fb,
        }
      }

      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 100 {
          acc += pick(Option::Some(i), -1);
          acc += pick(Option::None, 1);
          let s: Option[string] = Option::None;
          acc += pick(s, "ab").len();
          acc += pick(if i % 2 == 0 { Option::Some("abc") } else { Option::None }, "zz").len();
          i += 1;
        }
        acc
      }
    `);
    // Per iteration: i + 1 + 2 + (3 on even i, 2 on odd) — i + 6 or i + 5.
    assert.equal(value, 5500);
    assert.equal(liveObjects, 0);
  });

  it("an annotated site keeps taking the annotation, not a sibling default", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let t: Option[string] = if 2 > 1 { Option::None } else { Option::None };
        let u: Option[string] = match 1 {
          1 => Option::None,
          _ => None,
        };
        return t.unwrapOr("zzz").len() * 10 + u.unwrapOr("zzz").len();
      }
    `);
    assert.equal(value, 33);
    assert.equal(liveObjects, 0);
  });
});

describe("the default-payload law stands where nothing constrains the literal", () => {
  it("a standalone bare None still defaults to Option[i32]", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let n = Option::None;
        return n.unwrapOr(42);
      }
    `);
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });

  it("all-bare match arms still default to Option[i32]", async () => {
    // Both spellings of the literal ride the same default; nothing in the
    // match fixes a payload, so Option[i32] is the answer and unwrapOr(42)
    // type-checks precisely because of it.
    const { value, liveObjects } = await runMain(`
      enum Json { Null, Str(string) }

      fn main() -> i32 {
        let t = match Json::Null {
          Json::Str(_) => Option::None,
          _ => None,
        };
        return t.unwrapOr(42);
      }
    `);
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });

  it("all-bare arms against a non-Option sibling keep the disagreement diagnostic", () => {
    // No sibling fixes an Option payload, so the default leads the join and
    // the concrete arm takes the ordinary disagreement — today's message.
    assertHasError(
      diagnosticsOf(`
        enum E { A, B }
        fn main() -> i32 {
          let t = match E::A {
            E::A => Option::None,
            E::B => 42,
          };
          return 0;
        }
      `),
      "match arm types disagree: expected 'Option[i32]', found 'i32'",
      "E0204",
    );
  });

  it("all-bare if branches against a non-Option sibling keep today's diagnostic", () => {
    assertHasError(
      diagnosticsOf(`
        fn main() -> i32 {
          let t = if 2 > 1 { Option::None } else { 42 };
          return 0;
        }
      `),
      "incompatible 'if' branch types: 'Option[i32]' and 'i32'",
      "E0200",
    );
  });

  it("mixed payloads still disagree after an Option sibling fixed the type", () => {
    // Once a concrete arm anchors Option[i32], a later arm carrying
    // Option[string] is a real disagreement — the unification must not
    // silently absorb genuine payload conflicts.
    assertHasError(
      diagnosticsOf(`
        fn main() -> i32 {
          let t = match 1 {
            1 => Option::None,
            2 => Option::Some(5),
            _ => Option::Some("x"),
          };
          return 0;
        }
      `),
      "match arm types disagree: expected 'Option[i32]', found 'Option[string]'",
      "E0204",
    );
  });
});

describe("other empty spellings keep their own laws", () => {
  it("a bare Result::Err still demands its payload argument", () => {
    // `Result::Err` is a payload-carrying constructor spelled without its
    // argument — an incomplete value, not an empty variant. The sibling
    // fixing Result[string, X] does not speak for it; the constructor
    // refusal stands.
    const diags = diagnosticsOf(`
      fn main() -> i32 {
        let r = match 1 {
          1 => Result::Err,
          _ => Result::Err("no"),
        };
        return 0;
      }
    `);
    assertHasError(
      diags,
      "variant 'Result::Err' has a payload; call it like a function",
      "E0205",
    );
  });

  it("a user-generic zero-payload variant still demands type arguments", () => {
    // User-generic enums have no default instantiation — the annotation is
    // the only way the type arguments can arrive, so the cannot-infer voice
    // is unchanged for the bare `Tree::Leaf`.
    const diags = diagnosticsOf(`
      enum Tree[T] { Leaf, Node(T) }

      fn main() -> i32 {
        let t = match 1 {
          1 => Tree::Leaf,
          _ => Tree::Node("x"),
        };
        return 0;
      }
    `);
    assertHasError(
      diags,
      "cannot infer the type arguments of generic enum 'Tree' for 'Tree::Leaf'; add a type annotation mentioning 'Tree[...]'",
      "E0207",
    );
  });
});
