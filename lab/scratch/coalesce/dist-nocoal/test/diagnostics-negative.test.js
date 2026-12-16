import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
function expectDiag(source, expected) {
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.message === expected.message);
    assert.ok(hit !== undefined, `expected diagnostic '${expected.message}' in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(hit.code, expected.code, `wrong code for '${expected.message}'`);
    if (expected.severity !== undefined) {
        assert.equal(hit.severity, expected.severity, `wrong severity for '${expected.message}'`);
    }
    if (expected.start !== undefined) {
        assert.equal(hit.start, expected.start, `wrong span start for '${expected.message}'`);
    }
    if (expected.end !== undefined) {
        assert.equal(hit.end, expected.end, `wrong span end for '${expected.message}'`);
    }
    return result.diagnostics;
}
describe("never-fired declaration diagnostics", () => {
    it("warns when a generic struct has no fields", () => {
        expectDiag("struct Box[T] {}\nfn main() -> i32 { 0 }", {
            message: "struct 'Box' has no fields",
            code: "W0200",
            severity: "warning",
        });
    });
    it("rejects a generic enum with no variants", () => {
        expectDiag("enum E[T] {}\nfn main() -> i32 { 0 }", {
            message: "enum 'E' has no variants",
            code: "E0200",
        });
    });
    it("rejects a generic whose name shadows a known type", () => {
        expectDiag("struct Option[T] {}\nfn main() -> i32 { 0 }", {
            message: "type 'Option' is already defined",
            code: "E0200",
            start: 7,
            end: 13,
        });
    });
    it("rejects a type parameter that shadows a known type name", () => {
        expectDiag("struct P[i32] {}\nfn main() -> i32 { 0 }", {
            message: "type parameter 'i32' shadows a known type name; choose another name",
            code: "E0207",
        });
    });
    it("rejects duplicate type parameters", () => {
        expectDiag("struct P[T, T] {}\nfn main() -> i32 { 0 }", {
            message: "duplicate type parameter 'T'",
            code: "E0207",
        });
    });
    it("rejects an unknown trait in a dyn field type, naming the field", () => {
        expectDiag("struct S[T] { f: dyn Nope }\nfn main() -> i32 { 0 }", {
            message: "unknown trait 'Nope' in 'dyn Nope' in field 'f' of struct 'S'",
            code: "E0206",
            start: 17,
            end: 25,
        });
    });
    it("walks tuple field types in generic declarations", () => {
        // The tuple element walk must accept a valid parameter use...
        const ok = check("struct S[T] { f: (T, i32) }\nfn main() -> i32 { let s = S[i32] { f: (1, 2) }; 0 }");
        assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
        // ...and the generic-arity check inside the same walk must fire.
        expectDiag("struct S[T] { f: Option[T, T] }\nfn main() -> i32 { 0 }", {
            message: "type 'Option' expects 1 type argument(s), found 2",
            code: "E0207",
        });
    });
    it("rejects a duplicate enum variant, spanned on the second copy", () => {
        expectDiag("enum E { A, A }\nfn main() -> i32 { 0 }", {
            message: "duplicate variant 'A' in enum 'E'",
            code: "E0200",
            start: 12,
            end: 13,
        });
    });
    it("rejects a duplicate function name and reserved rho_ names", () => {
        expectDiag("fn f() -> i32 { 1 }\nfn f() -> i32 { 2 }\nfn main() -> i32 { 0 }", {
            message: "function 'f' is already defined with the same parameter types () -> i32; an overload must differ in arity or parameter types",
            code: "E0205",
        });
        expectDiag("fn rho_x() -> i32 { 1 }\nfn main() -> i32 { 0 }", {
            message: "function name 'rho_x' is reserved",
            code: "E0200",
        });
    });
    it("rejects duplicate parameter names, spanned on the second copy", () => {
        expectDiag("fn f(a: i32, a: i32) -> i32 { a }\nfn main() -> i32 { 0 }", {
            message: "duplicate parameter name 'a'",
            code: "E0200",
            start: 13,
            end: 14,
        });
    });
    it("rejects an impl of an unknown trait, spanned on the trait name", () => {
        expectDiag("struct S { x: i32 }\nimpl Nope for S {}\nfn main() -> i32 { 0 }", {
            message: "unknown trait 'Nope'",
            code: "E0206",
            start: 25,
            end: 29,
        });
    });
    it("stops a non-converging generic type instantiation at the depth limit", () => {
        // Each level wraps the previous one in A[...], so instantiation never
        // converges; the checker must cut it off at the documented limit (64)
        // instead of hanging.
        const result = check("struct A[T] { x: A[A[T]] }\nfn main() -> i32 { let a = A[i32] { x: 1 }; 0 }");
        const hit = result.diagnostics.find((d) => d.message.startsWith("generic instantiation depth limit"));
        assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
        assert.equal(hit.code, "E0207");
        assert.ok(hit.message.startsWith("generic instantiation depth limit (64) exceeded while instantiating 'A["), hit.message.slice(0, 120));
        assert.ok(hit.message.endsWith("; a generic type or function recurses without converging"));
    });
    it("stops a runaway generic function by instance-name length", () => {
        const result = check("fn f[T](x: T) -> i32 { f((x, x)) }\nfn main() -> i32 { f(1) }");
        const hit = result.diagnostics.find((d) => d.message.startsWith("generic instantiation is runaway"));
        assert.ok(hit !== undefined, JSON.stringify(result.diagnostics.map((d) => d.message)));
        assert.equal(hit.code, "E0207");
        assert.equal(hit.message, "generic instantiation is runaway: the instance name of 'f' exceeds 4096 characters, so a generic type or function recurses without converging");
    });
});
describe("never-fired expression diagnostics", () => {
    it("rejects a dyn cast whose type does not implement the trait", () => {
        expectDiag("trait T { fn m(self) -> i32 }\nstruct S { x: i32 }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn T; d.m() }", {
            message: "cannot cast 'S' to 'dyn T': 'S' does not implement 'T'",
            code: "E0206",
            start: 97,
            end: 107,
        });
    });
    it("rejects a dyn cast of a primitive that cannot hold a vtable", () => {
        expectDiag("trait T { fn m(self) -> i32 }\nfn main() -> i32 { let d = 5 as dyn T; d.m() }", {
            message: "cannot cast 'i32' to 'dyn T': only a value whose type implements 'T' can become a trait object",
            code: "E0206",
        });
    });
    it("rejects a trait-object vtable whose impl method forwards the wrong parameter types", () => {
        // The impl is structural; the mismatch is diagnosed when the trait object
        // (and its vtable) is formed, spanned on the cast expression.
        expectDiag("trait A { fn f(self, x: i32) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self, x: i64) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn A; d.f(1); 0 }", {
            message: "method 'f' of the impl 'A for S' does not match the trait's parameter types; the trait object's vtable would forward the wrong types",
            code: "E0206",
            start: 159,
            end: 169,
        });
    });
    it("rejects a mismatched comparison with ==, spanned on the operation", () => {
        expectDiag('fn main() -> i32 { let a = 1 == "x"; if a { 1 } else { 0 } }', {
            message: "cannot compare values of type 'i32' and 'string' with '=='",
            code: "E0200",
            start: 27,
            end: 35,
        });
    });
    it("rejects a dyn method call with the wrong argument count", () => {
        expectDiag("trait Greeter { fn greet(self, who: string) -> i32 }\nstruct S { x: i32 }\nimpl Greeter for S { fn greet(self, who: string) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn Greeter; d.greet() }", {
            message: "method 'Greeter::greet' expects 1 argument(s), found 0",
            code: "E0206",
        });
    });
    it("rejects calling another trait's method through a trait object", () => {
        expectDiag("trait A { fn f(self) -> i32 }\ntrait B { fn g(self) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self) -> i32 { self.x } }\nimpl B for S { fn g(self) -> i32 { self.x } }\nfn main() -> i32 { let s = S { x: 1 }; let d = s as dyn A; d.g() }", {
            message: "trait 'A' has no method 'g'",
            code: "E0206",
        });
    });
    it("rejects a duplicate method name across two trait impls of one type", () => {
        expectDiag("trait A { fn f(self) -> i32 }\ntrait B { fn f(self) -> i32 }\nstruct S { x: i32 }\nimpl A for S { fn f(self) -> i32 { self.x } }\nimpl B for S { fn f(self) -> i32 { self.x } }\nfn main() -> i32 { 0 }", {
            message: "method 'f' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
            code: "E0206",
        });
    });
    it("rejects a match arm naming a payload variant without a binding", () => {
        expectDiag("enum E { A(i32), B }\nfn f(e: E) -> i32 { match e { A => 1, B => 2 } }\nfn main() -> i32 { 0 }", {
            message: "variant 'E::A' has a payload; use 'A(binding)'",
            code: "E0204",
        });
    });
    it("rejects a variant pattern whose enum differs from the scrutinee", () => {
        expectDiag("enum C { R }\nenum E { A }\nfn f(c: C) -> i32 { match c { E::A => 1, C::R => 2 } }\nfn main() -> i32 { 0 }", {
            message: "pattern refers to enum 'E' but scrutinee is 'C'",
            code: "E0204",
        });
    });
    it("rejects a match arm for a variant the enum does not have", () => {
        expectDiag("enum E { A }\nfn f(e: E) -> i32 { match e { E::A => 1, E::B => 2 } }\nfn main() -> i32 { 0 }", {
            message: "enum 'E' has no variant 'B'",
            code: "E0204",
            start: 54,
            end: 58,
        });
    });
    it("rejects field writes naming a missing field and non-struct receivers", () => {
        expectDiag("struct P { x: i32 }\nfn main() -> i32 { let mut p = P { x: 1 }; p.q = 3; p.x }", {
            message: "struct 'P' has no field 'q'",
            code: "E0200",
        });
        expectDiag("fn main() -> i32 { let mut x = 1; x.f = 2; 0 }", {
            message: "cannot access field 'f' on non-struct type 'i32'",
            code: "E0200",
        });
        expectDiag("fn main() -> i32 { let x = 1; let y = x.f; 0 }", {
            message: "cannot access field 'f' on non-struct type 'i32'",
            code: "E0200",
        });
    });
});
describe("never-fired builtin free-call diagnostics", () => {
    it("array builtins: arity, receiver and argument types", () => {
        expectDiag("fn main() -> i32 { let a: Array[i32] = array_new(); array_pop(a, a) }", {
            message: "array_pop expects 1 argument, found 2",
            code: "E0205",
        });
        expectDiag("fn main() -> i32 { let a: Array[i32] = array_new(); array_set(a, 0) }", {
            message: "array_set expects 3 arguments, found 2",
            code: "E0205",
        });
        expectDiag('fn main() -> i32 { let mut a: Array[i32] = array_new(); a.push(1); array_set(a, "s", 1); 0 }', {
            message: "array_set index: expected 'i32', found 'string'",
            code: "E0200",
        });
        expectDiag('fn main() -> i32 { let mut a: Array[i32] = array_new(); a.push(1); array_set(a, 0, "s"); 0 }', {
            message: "array_set value: expected 'i32', found 'string'",
            code: "E0200",
        });
        expectDiag("fn main() -> i32 { array_len(5) }", {
            message: "array_len expects Array[T], found 'i32'",
            code: "E0205",
        });
    });
    it("map builtins: arity, receiver and key types", () => {
        expectDiag("fn main() -> i32 { let m: Map[i32, i32] = map_new(); map_has(m) }", {
            message: "map_has expects 2 arguments, found 1",
            code: "E0205",
        });
        expectDiag("fn main() -> i32 { map_has(5, 1) }", {
            message: "map_has expects Map[K, V], found 'i32'",
            code: "E0205",
        });
        expectDiag('fn main() -> i32 { let m: Map[i32, i32] = map_new(); map_has(m, "s") }', {
            message: "map_has key: expected 'i32', found 'string'",
            code: "E0200",
        });
        expectDiag('fn main() -> i32 { let m: Map[i32, i32] = map_new(); map_remove(m, "s") }', {
            message: "map_remove key: expected 'i32', found 'string'",
            code: "E0200",
        });
    });
    it("set builtins: arity, receiver and value types", () => {
        expectDiag("fn main() -> i32 { let s: Set[i32] = set_new(); set_has(s) }", {
            message: "set_has expects 2 arguments, found 1",
            code: "E0205",
        });
        expectDiag('fn main() -> i32 { let s: Set[i32] = set_new(); set_has(s, "x") }', {
            message: "set_has value: expected 'i32', found 'string'",
            code: "E0200",
        });
        expectDiag('fn main() -> i32 { set_remove("s", 1) }', {
            message: "set_remove expects Set[T], found 'string'",
            code: "E0205",
        });
    });
    it("string-scan builtins: arity errors, spanned on the whole call", () => {
        expectDiag('fn main() -> i32 { str_chars("ab", 1) }', {
            message: "str_chars expects 1 argument, found 2",
            code: "E0205",
            start: 19,
            end: 37,
        });
        expectDiag('fn main() -> i32 { str_char_at("ab") }', {
            message: "str_char_at expects 2 arguments, found 1",
            code: "E0205",
        });
        expectDiag('fn main() -> i32 { str_chars_count("ab", 1) }', {
            message: "str_chars_count expects 1 argument, found 2",
            code: "E0205",
        });
    });
});
describe("never-fired parser diagnostics", () => {
    it("rejects type arguments on a dyn type", () => {
        expectDiag("trait T { fn m(self) -> i32 }\nfn f(d: dyn T[i32]) -> i32 { 0 }\nfn main() -> i32 { 0 }", {
            message: "'dyn' types take no type arguments: write 'dyn T'",
            code: "E0100",
        });
    });
    it("parses a multi-segment dyn name and fails in the checker with the joined name", () => {
        expectDiag("fn f(d: dyn A::B) -> i32 { 0 }\nfn main() -> i32 { 0 }", {
            message: "unknown trait 'A::B' in 'dyn A::B'",
            code: "E0206",
            start: 8,
            end: 16,
        });
    });
    it("rejects a non-binding element in a destructuring pattern, spanned on the token", () => {
        expectDiag("fn main() -> i32 { let (a, 5) = (1, 2); a }", {
            message: "expected a binding name or '_' in destructuring pattern, found '5'",
            code: "E0100",
            start: 27,
            end: 28,
        });
    });
    it("rejects an empty interpolation", () => {
        const src = 'fn main() -> i32 { let s = "a${}b"; 0 }';
        expectDiag(src, {
            message: "expected an expression in string interpolation",
            code: "E0100",
        });
    });
    it("caps runaway diagnostics with exactly one limit note, at the end", () => {
        const src = Array.from({ length: 200 }, (_, i) => `fn f${i}() -> i32 { true }`).join("\n");
        const result = check(src);
        const notes = result.diagnostics.filter((d) => d.code === "E0008");
        assert.equal(notes.length, 1, "exactly one limit note");
        assert.equal(notes[0].message, "too many diagnostics; stopped reporting after 100");
        assert.equal(result.diagnostics[result.diagnostics.length - 1].code, "E0008", "note comes last");
        assert.equal(result.diagnostics.length, 101);
    });
    it("refuses deeply nested parentheses with the documented limit", () => {
        const src = "fn main() -> i32 { " + "(".repeat(700) + "1" + ")".repeat(700) + " }";
        const result = check(src);
        const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
        assert.ok(hit !== undefined, "no depth diagnostic");
        assert.equal(hit.code, "E0100");
        assert.equal(hit.message, "expression is nested too deeply (over 600 nesting levels); split it into smaller parts");
        // The parser must recover, not throw.
        assert.ok(result.diagnostics.length >= 1);
    });
    it("refuses deeply nested if expressions", () => {
        const src = "fn main() -> i32 { " + "if true { ".repeat(700) + "1" + " } else { 0 }".repeat(700) + " }";
        const result = check(src);
        const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
        assert.ok(hit !== undefined, "no depth diagnostic");
        assert.equal(hit.code, "E0100");
    });
    it("refuses deeply nested match expressions", () => {
        const src = "enum E { A }\nfn f(e: E) -> i32 { match e { " +
            "A => match e { ".repeat(700) +
            "A => 1" +
            " },".repeat(700) +
            " } }\nfn main() -> i32 { 0 }";
        const result = check(src);
        const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
        assert.ok(hit !== undefined, "no depth diagnostic");
        assert.equal(hit.code, "E0100");
    });
    it("refuses a deeply folded binary-operator chain", () => {
        // The binary fold loop is iterative, so the chain is charged against the
        // nesting budget explicitly; `1 + 1 + ...` must hit the same limit as
        // the recursive constructs instead of building an arbitrarily deep AST.
        const src = "fn main() -> i32 { 0" + " + 0".repeat(700) + " }";
        const result = check(src);
        const hit = result.diagnostics.find((d) => d.message.startsWith("expression is nested too deeply"));
        assert.ok(hit !== undefined, "no depth diagnostic");
        assert.equal(hit.code, "E0100");
    });
});
describe("diagnostics from the inference and dispatch edges (2026 audit)", () => {
    it("rejects a call whose callee value is not a function", () => {
        expectDiag("fn main() -> i32 { let x = 5; x() }", {
            message: "value of type 'i32' is not callable",
            code: "E0205",
        });
    });
    it("rejects a tuple comparison whose sides have different shapes", () => {
        expectDiag("fn main() -> i32 { let _e = (1, 2) == (1, 2, 3); 0 }", {
            message: "cannot compare values of type '(i32, i32)' and '(i32, i32, i32)' with '=='",
            code: "E0200",
        });
    });
    it("rejects a variant payload count mismatch in both directions", () => {
        expectDiag("enum E { V(i32) }\nfn main() -> i32 { let _e = E::V(1, 2); 0 }", {
            message: "variant 'E::V' expects 1 payload value(s), found 2",
            code: "E0205",
        });
        expectDiag("enum E { V(i32) }\nfn main() -> i32 { let _e = E::V(); 0 }", {
            message: "variant 'E::V' expects 1 payload value(s), found 0",
            code: "E0205",
        });
    });
    it("rejects calling a method of a dyn trait that the trait never declared", () => {
        expectDiag("trait T { fn a(self) -> i32; }\nfn f(d: dyn T) -> i32 { d.b() }\nfn main() -> i32 { 0 }", { message: "trait 'T' has no method 'b'", code: "E0206" });
    });
    it("rejects a dyn method call with the wrong argument count", () => {
        expectDiag("trait T { fn a(self, x: i32) -> i32; }\nstruct S {}\nimpl T for S { fn a(self, x: i32) -> i32 { x } }\nfn f(d: dyn T) -> i32 { d.a(1, 2) }\nfn main() -> i32 { 0 }", { message: "method 'T::a' expects 1 argument(s), found 2", code: "E0206" });
    });
    it("rejects array_pop on a non-array", () => {
        expectDiag("fn main() -> i32 { array_pop(5) }", {
            message: "array_pop expects Array[T], found 'i32'",
            code: "E0205",
        });
    });
    it("rejects an inherent method and a trait impl method of the same name", () => {
        expectDiag("struct S {}\nimpl S { fn m(self) -> i32 { 1 } }\ntrait T { fn m(self) -> i32; }\nimpl T for S { fn m(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }", {
            message: "method 'm' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
            code: "E0206",
        });
        // The same message covers two trait impls colliding on one type.
        expectDiag("trait T { fn m(self) -> i32; }\ntrait U { fn m(self) -> i32; }\nstruct S {}\nimpl T for S { fn m(self) -> i32 { 1 } }\nimpl U for S { fn m(self) -> i32 { 2 } }\nfn main() -> i32 { 0 }", {
            message: "method 'm' is already defined on 'S'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type",
            code: "E0206",
        });
    });
    it("rejects a method without a self parameter at its call site", () => {
        expectDiag("struct S {}\nimpl S { fn m() -> i32 { 1 } }\nfn main() -> i32 { S{}.m() }", { message: "method 'm' must take 'self' as its first parameter", code: "E0206" });
    });
    it("rejects a non-function where a function type is declared, naming both types", () => {
        expectDiag("fn g(f: (i32) -> i32) -> i32 { f(1) }\nfn main() -> i32 { g(5) }", {
            message: "argument 1 of 'g': expected '(i32) -> i32', found 'i32'",
            code: "E0200",
        });
    });
    it("rejects a non-trait-object where a dyn type is declared, naming both types", () => {
        expectDiag("trait T { fn a(self) -> i32; }\nstruct S {}\nimpl T for S { fn a(self) -> i32 { 1 } }\nfn f(d: dyn T) -> i32 { 0 }\nfn main() -> i32 { f(5) }", { message: "argument 1 of 'f': expected 'dyn T', found 'i32'", code: "E0200" });
    });
    it("rejects a generic struct literal whose field contradicts the written type arguments", () => {
        expectDiag('struct P[T] { v: T }\nfn main() -> i32 { let _p = P[i32] { v: "s" }; 0 }', {
            message: "field 'v': expected 'i32', found 'string'",
            code: "E0200",
        });
    });
    it("rejects a bare return in a Result function", () => {
        expectDiag("fn f() -> Result[i32, string] { return; }\nfn main() -> i32 { 0 }", {
            message: "return in function 'f' must return a value of type 'Result[i32, string]'",
            code: "E0200",
        });
    });
    it("rejects a method value that would move a mutable capture into a shared cell", () => {
        expectDiag("struct S { x: i32 }\nimpl S { fn get(self) -> i32 { self.x } }\nfn outer() -> i32 {\n  let mut s = S { x: 1 };\n  let f = fn() -> i32 { s.x };\n  let g = s.get;\n  g()\n}\nfn main() -> i32 { 0 }", {
            message: "cannot move 's' into a method value: 's' is a mutable capture held in a shared cell",
            code: "E0208",
        });
    });
    it("recovers a struct literal of a generic struct whose type arguments fail to resolve", () => {
        // `P[undefined]` fails instantiation; the fields are still checked for
        // effect and the literal degrades to an error without a crash.
        const result = check('struct P[T] { v: T }\nfn main() -> i32 { let _p = P[Nope] { v: 1 }; 0 }');
        const hit = result.diagnostics.find((d) => d.message.includes("'Nope'"));
        assert.ok(hit !== undefined, "expected a diagnostic naming the unresolved type argument");
        assert.equal(hit.code, "E0200");
    });
});
//# sourceMappingURL=diagnostics-negative.test.js.map