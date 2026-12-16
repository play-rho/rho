import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";
/**
 * Deferred initialization: `let x: T;` declares a binding without a value;
 * the first plain assignment initializes it. The definite-assignment rules
 * are the standard conservative ones — a branch join keeps the binding
 * assigned only when BOTH branches assigned it, a loop body's assignment is
 * never definite at the loop's exit, and every read of an unassigned
 * binding is a compile error (so a null slot never flows into an RC path;
 * scope-exit release handles the null soundly — rc.ts's ownership model
 * treats a valueless declare as "uninit" and `rho_drop(0)` is a no-op).
 */
async function runMain(source, expected) {
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.wasm, "expected wasm output");
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const instance = await instantiateRho(result.wasm.slice());
    const main = instance.exports["main"];
    const live = instance.exports["__rho_live_objects"];
    const value = main();
    if (typeof expected === "bigint" || typeof value === "bigint") {
        assert.equal(BigInt(value), BigInt(expected));
    }
    else {
        assert.equal(value, expected);
    }
    assert.equal(live(), 0, "program must end with zero live objects");
}
function reject(source, messagePart) {
    const result = check(source);
    assert.equal(result.ok, false, `expected the program to be rejected: ${source}`);
    const diag = result.diagnostics.find((d) => d.message.includes(messagePart));
    assert.ok(diag, `wanted a diagnostic containing '${messagePart}': ${JSON.stringify(result.diagnostics)}`);
    return diag;
}
describe("deferred init: straight-line paths", () => {
    it("initializes with the first assignment and reads after", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        x = 41;
        return x + 1;
      }`, 42);
    });
    it("lets a heap-typed binding defer through every aggregate shape", async () => {
        // One function per heap kind the mission names: the binding stays null
        // between declare and assign, so each run also proves the release paths.
        await runMain(`fn main() -> i32 {
        let a: Array[i32];
        a = [1, 2];
        let m: Map[string, i32];
        m = {"k": 3};
        let s: Set[string];
        s = {"e",};
        let b: Bytes;
        b = Bytes.new(8);
        let t: (i32, i32);
        t = (5, 6);
        let o: Option[i32];
        o = Some(7);
        let r: Result[i32, string];
        r = Ok(8);
        let mut total = a.len() + m.len() + s.len() + b.len() + t.0 + t.1;
        match o {
          Some(v) => { total += v; }
          None => { total += 100; }
        }
        match r {
          Ok(v) => { total += v; }
          Err(_) => { total += 100; }
        }
        return total;
      }`, 2 + 1 + 1 + 0 + 11 + 7 + 8);
    });
    it("defers a dyn Trait binding and a user struct binding", async () => {
        await runMain(`trait Shape {
        fn area(self) -> i32
      }
      struct Sq {
        s: i32
      }
      impl Shape for Sq {
        fn area(self) -> i32 {
          return self.s * self.s;
        }
      }
      fn main() -> i32 {
        let sh: dyn Shape;
        sh = Sq { s: 4 };
        let p: Sq;
        p = Sq { s: 2 };
        return sh.area() + p.s;
      }`, 18);
    });
    it("allows exactly one assignment on a non-mut binding", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        x = 1;
        return x;
      }`, 1);
    });
    it("allows many assignments on a let mut binding", async () => {
        await runMain(`fn main() -> i32 {
        let mut x: i32;
        x = 1;
        x = 2;
        x += 3;
        return x;
      }`, 5);
    });
    it("keeps the release sound when the branch that assigned exits first", async () => {
        // The then-branch assigns, uses, and returns; the join never sees it.
        await runMain(`fn main() -> i32 {
        let a: Array[i32];
        if 2 > 1 {
          a = [1, 2, 3];
          return a.len();
        }
        a = [4];
        return a.len();
      }`, 3);
    });
});
describe("deferred init: the definite-assignment matrix", () => {
    it("if/else with both branches assigning: assigned at the join", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        if 1 < 2 {
          x = 10;
        } else {
          x = 20;
        }
        return x;
      }`, 10);
    });
    it("if without else assigning: unassigned at the join", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        if 1 < 2 {
          x = 10;
        }
        return x;
      }`, "not assigned yet");
    });
    it("one branch assigning, the other returning: assigned at the join", async () => {
        // The only path reaching the use is the branch that assigned; the
        // returning branch contributes vacuous truth to the join.
        await runMain(`fn main() -> i32 {
        let x: i32;
        if 1 < 2 {
          x = 10;
        } else {
          return 0;
        }
        return x;
      }`, 10);
    });
    it("else-if chains join like nested if/else", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        if 1 > 2 {
          x = 1;
        } else if 2 > 3 {
          x = 2;
        } else {
          x = 3;
        }
        return x;
      }`, 3);
    });
    it("a while body's assignment never survives the loop", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        while 1 < 2 {
          x = 1;
        }
        return x;
      }`, "not assigned yet");
    });
    it("a for body's assignment never survives the loop", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        for i in 0..3 {
          x = i;
        }
        return x;
      }`, "not assigned yet");
    });
    it("an assignment after the loop is the initialization", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        let mut n = 0;
        while n < 2 {
          n += 1;
        }
        x = n;
        return x;
      }`, 2);
    });
    it("a use inside the loop body before its assignment is an error", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        let mut n = 0;
        while n < 2 {
          n += x;
          x = 1;
        }
        return n;
      }`, "not assigned yet");
    });
    it("early return on the other path: assigned after the if", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        if 2 > 1 {
          return 9;
        }
        x = 3;
        return x;
      }`, 9);
    });
    it("all paths leaving (both branches return) never reach the join", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        if 2 > 1 {
          x = 1;
          return x;
        } else {
          x = 2;
          return x;
        }
      }`, 1);
    });
    it("a break out of the loop is not an initialization either", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        let mut n = 0;
        while n < 3 {
          x = 1;
          break;
        }
        return x;
      }`, "not assigned yet");
    });
    it("match arms join like branches", async () => {
        await runMain(`fn main() -> i32 {
        let x: i32;
        match 1 {
          1 => { x = 10; }
          _ => { x = 20; }
        }
        return x;
      }`, 10);
    });
    it("a match arm without the assignment leaves the binding unassigned", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        match 1 {
          1 => { x = 10; }
          _ => {}
        }
        return x;
      }`, "not assigned yet");
    });
    it("compound assignment is a read, not an initialization", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        x += 1;
        return x;
      }`, "not assigned yet");
    });
    it("index and field writes through an unassigned binding are reads", () => {
        reject(`struct P {
        a: Array[i32]
      }
      fn main() -> i32 {
        let p: P;
        p.a = array_new();
        return 0;
      }`, "not assigned yet");
        reject(`fn main() -> i32 {
        let a: Array[i32];
        a[0] = 1;
        return 0;
      }`, "not assigned yet");
    });
    it("double initialization on a non-mut binding is the ordinary immutable error", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        x = 1;
        x = 2;
        return x;
      }`, "immutable variable 'x'");
    });
    it("capturing an unassigned binding is the use error at the capture", () => {
        reject(`fn main() -> i32 {
        let x: i32;
        let f = fn() -> i32 {
          x
        };
        x = 1;
        return f();
      }`, "not assigned yet");
    });
});
describe("deferred init: pointed diagnostics for unsupported shapes", () => {
    it("rejects a destructuring deferral", () => {
        reject(`fn main() -> i32 {
        let (a, b): (i32, i32);
        return 0;
      }`, "deferred initialization binds a single name");
    });
    it("rejects an annotation-less deferral", () => {
        const diag = reject(`fn main() -> i32 {
        let x;
        return 0;
      }`, "needs a type annotation");
        assert.ok(diag.message.includes("let x: T;"), diag.message);
    });
});
describe("deferred init: formatter", () => {
    it("prints the deferred form and stays idempotent", () => {
        const src = "fn main() -> i32 {\n  let x : i32 ;\n  x = 1;\n  x\n}\n";
        const result = formatResult(src);
        assert.deepEqual(result.diagnostics, []);
        assert.equal(result.unplacedComments, 0);
        assert.equal(result.text, "fn main() -> i32 {\n  let x: i32;\n  x = 1;\n  x\n}\n");
        const again = formatResult(result.text);
        assert.equal(again.text, result.text, "formatting must be idempotent");
    });
    it("prints the deferred mut form", () => {
        const src = "fn main() -> i32 {\n  let mut n : i32 ;\n  n = 0;\n  n\n}\n";
        const result = formatResult(src);
        assert.deepEqual(result.diagnostics, []);
        assert.equal(result.text, "fn main() -> i32 {\n  let mut n: i32;\n  n = 0;\n  n\n}\n");
    });
});
describe("deferred init: the exported flow query", () => {
    // Locates the first occurrence of `needle` in `source` — the offset the
    // flow query is asked at. The needle's leading whitespace is trimmed so a
    // test can indent for readability and still land on the token itself.
    const at = (source, needle) => {
        const index = source.indexOf(needle);
        assert.ok(index >= 0, `needle '${needle}' must appear in the source`);
        return index;
    };
    it("answers the declaration unassigned, the initializing target assigned, later reads assigned", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  x = 41;",
            "  return x + 1;",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        const flow = result.flow;
        assert.equal(flow.stateAt(at(src, "x: i32;")), false, "the declaration's name starts unassigned");
        assert.equal(flow.stateAt(at(src, "x = 41")), true, "the initializing target is assigned");
        assert.equal(flow.stateAt(at(src, "x + 1")), true, "a read after the assignment is assigned");
        assert.equal(flow.stateAt(at(src, "41")), undefined, "nothing is decided at a non-binding position");
    });
    it("a read before its assignment answers false and matches the error", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  return x;",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, false, "the early read is a compile error");
        const read = at(src, "x;");
        assert.equal(result.flow.stateAt(read), false);
        const error = result.diagnostics.find((d) => d.message.includes("not assigned yet"));
        assert.ok(error !== undefined);
        assert.equal(error.start, read, "the false answer sits exactly on the rejected read");
    });
    it("a one-sided if-join answers false at the join, both-arms answers true", () => {
        const oneSided = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  if true { x = 5; }",
            "  return x;",
            "}",
        ].join("\n");
        const oneSidedResult = check(oneSided);
        assert.equal(oneSidedResult.ok, false);
        assert.equal(oneSidedResult.flow.stateAt(at(oneSided, "x;")), false, "unassigned at a one-sided join");
        assert.equal(oneSidedResult.flow.stateAt(at(oneSided, "x = 5")), true, "assigned inside the arm");
        const bothArms = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  if true { x = 5; } else { x = 6; }",
            "  return x;",
            "}",
        ].join("\n");
        const bothResult = check(bothArms);
        assert.equal(bothResult.ok, true, JSON.stringify(bothResult.diagnostics));
        assert.equal(bothResult.flow.stateAt(at(bothArms, "x;")), true, "both arms assigned: the join is assigned");
    });
    it("a loop body's assignment never survives the loop, but reads inside the body after it are assigned", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  while false { x = 5; }",
            "  return x;",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, false);
        assert.equal(result.flow.stateAt(at(src, "x;")), false, "the loop exit stays unassigned");
        assert.equal(result.flow.stateAt(at(src, "x = 5")), true, "the body's target is assigned");
        const inBody = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  while false { x = 5; return x; }",
            "  return 0;",
            "}",
        ].join("\n");
        const inBodyResult = check(inBody);
        assert.equal(inBodyResult.ok, true, JSON.stringify(inBodyResult.diagnostics));
        assert.equal(inBodyResult.flow.stateAt(at(inBody, "x; }")), true, "assigned after the assignment inside the body");
    });
    it("a closure's capture of an unassigned deferred binding answers false at the capture", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  let f = fn() -> i32 { x };",
            "  return 0;",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, false, "capturing an unassigned deferred binding is an error");
        const capture = at(src, "x };");
        assert.equal(result.flow.stateAt(capture), false, "the closure-body read answers false");
    });
    it("an assigned deferred binding captured by a closure answers true", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  x = 7;",
            "  let f = fn() -> i32 { x };",
            "  return f();",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        assert.equal(result.flow.stateAt(at(src, "x };")), true);
    });
    it("non-deferred bindings record nothing", () => {
        const src = [
            "fn main() -> i32 {",
            "  let y = 3;",
            "  return y;",
            "}",
        ].join("\n");
        const result = check(src);
        assert.equal(result.ok, true);
        assert.equal(result.flow.stateAt(at(src, "let y")), undefined);
        assert.equal(result.flow.stateAt(at(src, "return y;")), undefined);
    });
    it("recordedOffsets lists every decided position in source order", () => {
        const src = [
            "fn main() -> i32 {",
            "  let x: i32;",
            "  x = 41;",
            "  return x + 1;",
            "}",
        ].join("\n");
        const result = check(src);
        const offsets = result.flow.recordedOffsets();
        assert.ok(offsets.includes(at(src, "x: i32;")));
        assert.ok(offsets.includes(at(src, "x = 41")));
        assert.ok(offsets.includes(at(src, "x + 1")));
        for (let i = 1; i < offsets.length; i++) {
            assert.ok(offsets[i - 1] < offsets[i], "recordedOffsets is sorted");
        }
    });
});
//# sourceMappingURL=deferred-init.test.js.map