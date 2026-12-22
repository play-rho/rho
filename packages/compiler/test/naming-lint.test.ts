import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject } from "../src/index.js";
import {
  RHO_BUILTIN_FUNCTIONS,
  RHO_PRIMITIVE_FUNCTIONS,
} from "../src/builtins-doc.js";

/**
 * The naming lint (W0201): the checker's warning voice for spec/style.md's
 * naming laws. Each case pins the exact message AND the code, one warning
 * per declaration. The laws under test:
 * - functions, methods, parameters and local bindings carry no underscore;
 * - `self` and the accepted bare builtins (`array_new`-family aliases) keep
 *   their spellings without a word;
 * - types, traits and enum members are PascalCase with acronyms capitalized
 *   once — `CSVParser` warns, `CsvParser` does not;
 * - every warning carries the style-guide spelling as a trailing
 *   `(write '...')` clause — the stable carrier the LSP's rename quickfix
 *   reads — omitted when the suggestion could not name a declaration;
 * - the warning cites the guide and never fails a compile, and a generic
 *   function's body (checked once per monomorphized instance) warns each
 *   binding once.
 */

function namingWarnings<T extends { severity: string; code?: string }>(diagnostics: readonly T[]): T[] {
  return diagnostics.filter((d) => d.severity === "warning" && d.code === "W0201");
}

function expectWarning(source: string, message: string): void {
  const result = check(source);
  const hit = namingWarnings(result.diagnostics).find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected warning '${message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
}

describe("naming lint W0201: the warning fires", () => {
  it("a snake_case function warns, citing the guide", () => {
    expectWarning(
      "fn text_sub(s: string, k: i32) -> string { return s; }\nfn main() -> i32 { text_sub(\"a\", 1); return 0; }",
      "'text_sub' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'textSub')",
    );
  });

  it("a snake_case local binding warns", () => {
    expectWarning(
      "fn main() -> i32 { let inner_val = 1; return inner_val; }",
      "'inner_val' carries an underscore — locals are camelCase per spec/style.md's naming laws (write 'innerVal')",
    );
  });

  it("a snake_case parameter warns", () => {
    expectWarning(
      "fn identity(some_arg: i32) -> i32 { return some_arg; }\nfn main() -> i32 { return identity(1); }",
      "'some_arg' carries an underscore — locals are camelCase per spec/style.md's naming laws (write 'someArg')",
    );
  });

  it("a snake_case impl method warns", () => {
    expectWarning(
      "struct Bag { n: i32 }\nimpl Bag {\n  fn pick_up(self) -> i32 { return self.n; }\n}\nfn main() -> i32 { let b = Bag { n: 1 }; return b.pick_up(); }",
      "'pick_up' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'pickUp')",
    );
  });

  it("a snake_case trait method warns", () => {
    expectWarning(
      "trait Payable {\n  fn amount_due(self) -> i32;\n}\nstruct Bill { n: i32 }\nimpl Payable for Bill {\n  fn amount_due(self) -> i32 { return self.n; }\n}\nfn main() -> i32 { let b = Bill { n: 1 }; return b.amount_due(); }",
      "'amount_due' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'amountDue')",
    );
  });

  it("a snake_case for-loop binding warns", () => {
    expectWarning(
      "fn main() -> i32 {\n  let mut total = 0;\n  for odd_digit in [1, 3] {\n    total += odd_digit;\n  }\n  return total;\n}",
      "'odd_digit' carries an underscore — locals are camelCase per spec/style.md's naming laws (write 'oddDigit')",
    );
  });

  it("a shouting acronym type warns and suggests the once-capitalized spelling", () => {
    expectWarning(
      "struct CSVParser { id: i32 }\nfn main() -> i32 { let p = CSVParser { id: 1 }; return p.id; }",
      "'CSVParser' is not PascalCase — types, enums and traits capitalize per word, acronyms included, per spec/style.md's naming laws (write 'CsvParser')",
    );
  });

  it("a lower-case type warns and suggests the capitalized spelling", () => {
    expectWarning(
      "struct point { x: i32 }\nfn main() -> i32 { let p = point { x: 1 }; return p.x; }",
      "'point' is not PascalCase — types, enums and traits capitalize per word, acronyms included, per spec/style.md's naming laws (write 'Point')",
    );
  });

  it("a lower-case trait warns", () => {
    expectWarning(
      "trait described {\n  fn describe(self) -> string;\n}\nstruct Bag {}\nimpl described for Bag {\n  fn describe(self) -> string { return \"bag\"; }\n}\nfn main() -> i32 { let b = Bag {}; b.describe(); return 0; }",
      "'described' is not PascalCase — types, enums and traits capitalize per word, acronyms included, per spec/style.md's naming laws (write 'Described')",
    );
  });

  it("a shouting acronym error struct warns (`BIOErr` -> `BioErr`)", () => {
    expectWarning(
      "struct BIOErr { msg: string, pos: i32 }\nfn main() -> i32 { let e = BIOErr { msg: \"x\", pos: 1 }; return e.pos; }",
      "'BIOErr' is not PascalCase — types, enums and traits capitalize per word, acronyms included, per spec/style.md's naming laws (write 'BioErr')",
    );
  });

  it("a shouting enum member warns", () => {
    expectWarning(
      "enum Json { NULL, Int(i64) }\nfn main() -> i32 { let j = Json.NULL; match j { Json.NULL => 0, Json.Int(_) => 1 } }",
      "'NULL' is not PascalCase — enum members capitalize per word, acronyms included, per spec/style.md's naming laws (write 'Null')",
    );
  });

  it("a lower-case enum member warns", () => {
    expectWarning(
      "enum Json { null, Int(i64) }\nfn main() -> i32 { let j = Json.null; match j { Json.null => 0, Json.Int(_) => 1 } }",
      "'null' is not PascalCase — enum members capitalize per word, acronyms included, per spec/style.md's naming laws (write 'Null')",
    );
  });

  it("a warning never fails the compile: wasm is still emitted", () => {
    const result = compile("fn text_sub(s: string) -> i32 { return s.len(); }\nfn main() -> i32 { return text_sub(\"ab\"); }");
    assert.equal(result.ok, true, "a naming warning is a warning, not an error");
    assert.ok(result.wasm, "expected wasm output");
    assert.equal(namingWarnings(result.diagnostics).length, 1);
  });

  it("a generic function's body warns each binding once, not per instance", () => {
    const source = `
      fn pick_first[T](xs: Array[T]) -> T {
        let picked_idx = 0;
        return xs[picked_idx];
      }
      fn main() -> i32 {
        let a = pick_first([1, 2]);
        let s = pick_first(["x", "y"]);
        return a + s.len();
      }
    `;
    const result = check(source);
    const hits = namingWarnings(result.diagnostics).filter((d) => d.message.includes("'picked_idx'"));
    assert.equal(hits.length, 1, `expected exactly one warning, got ${JSON.stringify(hits)}`);
  });

  it("a shouting acronym function suggests the once-capitalized camelCase spelling", () => {
    expectWarning(
      "fn parse_CSV(s: string) -> string { return s; }\nfn main() -> i32 { parse_CSV(\"a\").len(); return 0; }",
      "'parse_CSV' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'parseCsv')",
    );
  });

  it("a name of only underscores warns with no write clause: nothing usable to suggest", () => {
    const result = check("fn main() -> i32 { let __ = 1; return 0; }");
    const hits = namingWarnings(result.diagnostics);
    assert.equal(hits.length, 1);
    assert.equal(
      hits[0]!.message,
      "'__' carries an underscore — locals are camelCase per spec/style.md's naming laws",
    );
  });

  it("a keyword-shaped suggestion carries no write clause (`_if` would suggest `if`)", () => {
    const result = check("fn main() -> i32 { let _if = 1; return _if; }");
    const hits = namingWarnings(result.diagnostics);
    assert.equal(hits.length, 1);
    assert.equal(
      hits[0]!.message,
      "'_if' carries an underscore — locals are camelCase per spec/style.md's naming laws",
    );
  });

  it("a `self`-shaped suggestion carries no write clause (`_self` would suggest `self`)", () => {
    const result = check("fn main() -> i32 { let _self = 1; return _self; }");
    const hits = namingWarnings(result.diagnostics);
    assert.equal(hits.length, 1);
    assert.equal(
      hits[0]!.message,
      "'_self' carries an underscore — locals are camelCase per spec/style.md's naming laws",
    );
  });

  it("a digit-leading suggestion carries no write clause (`_2fast` would suggest `2fast`)", () => {
    const result = check("fn main() -> i32 { let _2fast = 1; return _2fast; }");
    const hits = namingWarnings(result.diagnostics);
    assert.equal(hits.length, 1);
    assert.equal(
      hits[0]!.message,
      "'_2fast' carries an underscore — locals are camelCase per spec/style.md's naming laws",
    );
  });

  it("a merged project warns once per declaration and cites the bare name", () => {
    const project = compileProject(
      'import "lib";\nfn main() -> i32 { return lib.lib_total(1); }',
      {
        resolve: (path) =>
          path === "lib.rho"
            ? "fn lib_total(n: i32) -> i32 {\n  let part_sum = n;\n  return part_sum;\n}\n"
            : null,
      },
    );
    assert.equal(project.result.ok, true);
    const hits = namingWarnings(project.result.diagnostics);
    assert.deepEqual(
      hits.map((d) => d.message),
      [
        "'lib_total' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'libTotal')",
        "'part_sum' carries an underscore — locals are camelCase per spec/style.md's naming laws (write 'partSum')",
      ],
    );
    for (const hit of hits) {
      assert.equal(hit.file, "lib.rho", "the warning names the file that declares the name");
    }
  });
});

describe("naming lint W0201: clean code stays silent", () => {
  it("camelCase functions, locals, types and members produce no naming warning", () => {
    const source = `
      struct CsvParser { id: i32 }
      enum JsonState { Null, Int(i64) }
      trait Payable {
        fn cost(self) -> i32;
      }
      impl Payable for CsvParser {
        fn cost(self) -> i32 { return self.id; }
      }
      fn classifyToken(tok: string) -> i32 {
        let tokenLen = tok.len();
        return tokenLen;
      }
      fn main() -> i32 {
        let okLocal = 1;
        let mut total = 0;
        for digitValue in [1, 2] {
          total += digitValue;
        }
        let parser = CsvParser { id: okLocal + total };
        let j = JsonState.Int(parser.cost());
        match j {
          JsonState.Null => 0,
          JsonState.Int(v) => v,
        };
        return classifyToken("x") + parser.cost();
      }
    `;
    const result = check(source);
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("`self` never warns", () => {
    const result = check(
      "struct Bag { n: i32 }\nimpl Bag {\n  fn take(self) -> i32 { return self.n; }\n}\nfn main() -> i32 { let b = Bag { n: 1 }; return b.take(); }",
    );
    assert.deepEqual(namingWarnings(result.diagnostics), []);
  });

  it("the discard wildcard `let _` never warns", () => {
    const result = check(
      'fn probe(n: i32) -> i32 { return n; }\nfn main() -> i32 {\n  let _ = probe(1);\n  return 0;\n}',
    );
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("the five renamed camelCase methods never warn and answer", () => {
    const source = `
      fn main() -> i32 {
        let s = "héllo";
        let mut total = 0;
        match s.charAt(1) {
          Some(c) => { total += c as i32; }
          None => { total += 0; }
        }
        total += s.charsCount();
        let b = s.intoBytes();
        total += b.len();
        let nan = 0.0 / 0.0;
        let inf = 1.0 / 0.0;
        if nan.isNaN() { total += 1; }
        if inf.isInfinite() { total += 10; }
        return total;
      }
    `;
    const result = check(source);
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
    assert.deepEqual(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
      [],
      "the renamed surface compiles clean",
    );
  });

  it("the renamed classification methods and stdin builtin never warn and resolve", () => {
    const source = `
      fn main() -> i32 {
        let nan = 0.0 / 0.0;
        let one = 1.0;
        let mut total = 0;
        if nan.isFinite() { total += 1; }
        if one.isNormal() { total += 10; }
        let line = readLine();
        total += (match line { Option.Some(s) => s.len(), Option.None => 0 });
        return total;
      }
    `;
    const result = check(source);
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
    assert.deepEqual(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
      [],
      "the renamed surface compiles clean",
    );
  });

  it("the legacy spellings of the three renamed names warn like any underscore name", () => {
    // The rename is complete: is_finite, is_normal and read_line no longer
    // answer, and a declaration with one of those spellings is just an
    // underscore name — W0201, like spec/style.md says for every one.
    expectWarning(
      "fn is_finite(x: f64) -> bool { return true; }\nfn main() -> i32 { if is_finite(1.0) { 1 } else { 0 } }",
      "'is_finite' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'isFinite')",
    );
    expectWarning(
      "fn read_line() -> string { return \"\"; }\nfn main() -> i32 { return read_line().len(); }",
      "'read_line' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'readLine')",
    );
    expectWarning(
      "fn probe(is_normal: f64) -> i32 { return 0; }\nfn main() -> i32 { return probe(1.0); }",
      "'is_normal' carries an underscore — locals are camelCase per spec/style.md's naming laws (write 'isNormal')",
    );
  });

  it("a program shadowing an accepted bare builtin keeps its spelling", () => {
    // `str_len` is still a builtin's own name — the exemption covers it.
    // The removed constructors left the exemption with the builtins they
    // were: `array_new` is now an ordinary underscore name and warns, the
    // renamed-names law right below.
    const source = `
      fn str_len(x: i32) -> i32 { return x; }
      fn main() -> i32 {
        return str_len(3) + "ab".len();
      }
    `;
    const result = check(source);
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("a snake_case METHOD CALL shape does not exist to warn on: bare builtin calls stay accepted", () => {
    // The bare builtins remain accepted aliases (spec/style.md): calling
    // them is not a declaration, so the naming lint has nothing to say.
    const result = check(
      'fn main() -> i32 {\n  let s = "ab";\n  return s.len() + s.charsCount();\n}',
    );
    assert.deepEqual(namingWarnings(result.diagnostics), []);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  });

  it("a single-letter acronym type capitalizes once and never warns (`JErr`, `WFrame`)", () => {
    const result = check(
      'struct JErr { msg: string }\nstruct WFrame { n: i32 }\nfn main() -> i32 { let j = JErr { msg: "x" }; let w = WFrame { n: 1 }; return j.msg.len() + w.n; }',
    );
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("a trailing single capital is its own word and never warns (`BitR`)", () => {
    const result = check(
      "struct BitR { lo: i32 }\nstruct BitW { hi: i32 }\nfn main() -> i32 { let r = BitR { lo: 1 }; let w = BitW { hi: 2 }; return r.lo + w.hi; }",
    );
    assert.deepEqual(namingWarnings(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("every documented bare builtin with an underscore is exempt (the tables cannot drift)", () => {
    for (const fn of [...RHO_BUILTIN_FUNCTIONS, ...RHO_PRIMITIVE_FUNCTIONS]) {
      if (!fn.name.includes("_")) continue;
      const result = check(`fn ${fn.name}() -> i32 { 0 }`);
      assert.deepEqual(
        namingWarnings(result.diagnostics),
        [],
        `the accepted builtin '${fn.name}' must not warn (is it missing from the checker's BARE_BUILTIN_NAMES?)`,
      );
    }
  });
});
