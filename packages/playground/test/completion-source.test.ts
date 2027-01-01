import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import * as api from "@play-rho/compiler";
import { createLanguageService } from "../src/lang.js";
import type { LanguageService } from "../src/lang.js";
import { rhoCompletionSource, toCmCompletion } from "../src/cm-lang.js";
import type { ServiceCompletionKind } from "../src/lang.js";

/**
 * The completion source the editor popup is fed, driven the way CodeMirror
 * drives it: a real `CompletionContext` over a real `EditorState`, answered
 * by the real `LanguageService` (the same analysis the keystroke check runs).
 * The negative edges are the point — a position inside prose, a document
 * that does not parse, a prefix nothing grounds — where the source must
 * either answer sanely or decline with null, never throw into the popup.
 */

const service = createLanguageService(api);

/** A context whose caret sits just past the first occurrence of `needle`. */
function contextAfter(doc: string, needle: string): CompletionContext {
  const state = EditorState.create({ doc });
  const offset = state.doc.toString().indexOf(needle) + needle.length;
  return new CompletionContext(state, offset, false);
}

/** The source's `validFor`, normalized to a regexp (a string answer is one too). */
function validOf(
  validFor: string | RegExp | ((text: string, from: number, to: number, state: EditorState) => boolean) | undefined,
): string | RegExp | undefined {
  return typeof validFor === "function" ? undefined : validFor;
}

/** Run the source built over `service` (and optional siblings). */
async function complete(
  doc: string,
  needle: string,
  siblings?: ReadonlyArray<{ path: string; source: string }>,
): Promise<{ from: number; labels: readonly string[]; options: readonly ReturnType<typeof toCmCompletion>[]; validFor: string | RegExp | undefined } | null> {
  const source = rhoCompletionSource(service, siblings === undefined ? undefined : () => siblings);
  const result = await source(contextAfter(doc, needle));
  if (result === null) return null;
  return {
    from: result.from,
    labels: result.options.map((option) => option.label),
    options: result.options,
    validFor: validOf(result.validFor),
  };
}

describe("rhoCompletionSource", () => {
  it("a typed word prefix is replaced from its start, not from the caret", async () => {
    const doc = "fn main() -> i32 {\n  let value = 1;\n  va\n}\n";
    const result = await complete(doc, "va");
    assert.ok(result !== null, "a prefix mid-identifier answers");
    assert.deepEqual(result.labels, ["value"]);
    assert.equal(result.from, doc.indexOf("va"), "the option replaces the whole typed word");
  });

  it("a caret with no word before it answers the full keyword list at the caret", async () => {
    const doc = "fn main() -> i32 {\n  1\n}\n";
    const result = await complete(doc, "}\n");
    assert.ok(result !== null, "a bare caret answers");
    assert.ok(result.labels.length > 20, `the keyword surface is offered: ${result.labels.length} items`);
    assert.equal(result.from, doc.length, "with nothing typed, insertion starts at the caret");
  });

  it("a caret inside a comment completes to nothing: the prose guard", async () => {
    const result = await complete("// hello wor\nfn main() -> i32 {\n  1\n}\n", "// hello wor");
    assert.equal(result, null);
  });

  it("a caret inside a string literal completes to nothing", async () => {
    const result = await complete('fn main() -> i32 {\n  let s = "hello wor";\n  s\n}\n', '"hello wor');
    assert.equal(result, null);
  });

  it("a document that does not parse still answers its keyword surface", async () => {
    const result = await complete("fn fn fn {{{\n", "fn fn fn ");
    assert.ok(result !== null, "a malformed document never throws the source");
    assert.ok(result.labels.length > 0, "keywords are offered over the broken parse");
  });

  it("a member position after `.` answers the receiver's methods with no tier boost", async () => {
    const doc = 'fn main() -> i32 {\n  let s = "hi";\n  s.len()\n}\n';
    const result = await complete(doc, "s.");
    assert.ok(result !== null, "a dot position answers");
    assert.ok(result.labels.includes("len"), `string methods are offered: ${result.labels.slice(0, 8)}`);
    for (const option of result.options) {
      assert.equal(option.boost, undefined, `a member list carries no context boost: ${option.label}`);
    }
  });

  it("a `.` position after an enum name answers its variants as constants", async () => {
    const doc = "enum Color { Red, Green }\nfn main(c: Color) -> i32 {\n  match c { Color.Red => 1, _ => 0 }\n}\n";
    const result = await complete(doc, "Color.");
    assert.ok(result !== null, "a `.` position answers");
    assert.deepEqual(result.labels, ["Red", "Green"]);
    for (const option of result.options) {
      assert.equal(option.type, "constant", `an enum variant maps to the constant icon: ${option.label}`);
    }
  });

  it("a sibling tab's pub fn joins as an auto-import: the apply carries the qualified spelling", async () => {
    const doc = "fn main() -> i32 {\n  ma\n}\n";
    const result = await complete(doc, "ma", [
      { path: "vec.rho", source: "pub fn make(n: i32) -> array[i32] {\n  []\n}\n" },
    ]);
    assert.ok(result !== null, "a sibling-backed prefix answers");
    const make = result.options.find((option) => option.label === "make");
    assert.ok(make !== undefined, `the sibling export is offered: ${result.labels}`);
    assert.equal(typeof make.apply, "function", "the pick dispatches through a function");
    assert.match(make.detail ?? "", /vec — pub fn make/, "the detail names the sibling and the signature");
  });

  it("no siblings, no auto-imports: a sibling-only name is not offered", async () => {
    const result = await complete("fn main() -> i32 {\n  ma\n}\n", "ma");
    assert.ok(result !== null);
    assert.equal(result.labels.includes("make"), false, "without siblings the tab's exports stay out");
  });

  it("the answer is only re-asked while the typed text stays a plain identifier", async () => {
    const result = await complete("fn main() -> i32 {\n  let value = 1;\n  va\n}\n", "va");
    assert.ok(result?.validFor instanceof RegExp, "validFor is the plain-identifier regexp");
    const validFor = result.validFor as RegExp;
    assert.equal(validFor.test("value_1"), true, "identifiers keep the answer");
    assert.equal(validFor.test("."), false, "a dot forces a re-answer");
    assert.equal(validFor.test(":"), false, "a colon forces a re-answer");
    assert.equal(validFor.test('"'), false, "entering a string forces a re-answer");
  });

  it("an empty sibling list behaves as no siblings at all", async () => {
    const doc = "fn main() -> i32 {\n  ma\n}\n";
    const source = rhoCompletionSource(service, () => []);
    const result = await source(contextAfter(doc, "ma"));
    assert.ok(result !== null);
    assert.equal(result.options.some((option) => option.label === "make"), false);
  });

  it("a service that throws answers null: the popup sees a decline, never a throw", async () => {
    // A future service change that throws on some shape must degrade to a
    // closed popup, not crash the completion loop.
    const hostile = {
      completions: () => {
        throw new Error("analysis exploded");
      },
    } as unknown as LanguageService;
    const source = rhoCompletionSource(hostile);
    assert.equal(await source(contextAfter("fn main() {}", "main")), null);
  });

  it("items whose labels are all empty answer null after the filter, not a popup of blanks", async () => {
    const blanks = { completions: () => [{ label: "" }] } as unknown as LanguageService;
    const source = rhoCompletionSource(blanks);
    assert.equal(await source(contextAfter("fn main() {}", "main")), null);
  });
});

describe("toCmCompletion: the apply-carrying shapes", () => {
  it("a snippet wins over an apply string and additional edits", () => {
    const completion = toCmCompletion({
      label: "push",
      apply: "push",
      snippet: "push(${1:value})$0",
      additionalEdits: [{ start: 0, end: 0, text: 'import "vec";\n' }],
    });
    assert.equal(typeof completion.apply, "function", "the snippet expansion is the apply");
    // The snippet path's apply is the expansion closure, not the plain string.
    assert.notEqual(completion.apply, "push");
  });

  it("additional edits win over a plain apply string", () => {
    const completion = toCmCompletion({
      label: "make",
      apply: "vec.make",
      additionalEdits: [{ start: 0, end: 0, text: 'import "vec";\n' }],
    });
    assert.equal(typeof completion.apply, "function", "the import-riding pick is a function");
  });

  it("a plain apply string is handed to CodeMirror untouched", () => {
    const completion = toCmCompletion({ label: "Payable", apply: "dyn Payable" });
    assert.equal(completion.apply, "dyn Payable");
  });

  it("a kindless, rankless item maps to a bare label with no type and no boost", () => {
    const completion = toCmCompletion({ label: "bare" });
    assert.deepEqual(completion, { label: "bare" });
  });

  it("every service kind maps into the popup's icon vocabulary", () => {
    const kinds: ServiceCompletionKind[] = [
      "keyword",
      "function",
      "method",
      "constructor",
      "variable",
      "field",
      "struct",
      "enum",
      "enumMember",
      "type",
      "trait",
      "snippet",
    ];
    const expected = new Map<ServiceCompletionKind, string>([
      ["keyword", "keyword"],
      ["function", "function"],
      ["method", "method"],
      ["constructor", "method"],
      ["variable", "variable"],
      ["field", "property"],
      ["struct", "class"],
      ["enum", "enum"],
      ["enumMember", "constant"],
      ["type", "type"],
      ["trait", "interface"],
      ["snippet", "text"],
    ]);
    for (const kind of kinds) {
      const completion = toCmCompletion({ label: "x", kind });
      assert.equal(completion.type, expected.get(kind), `kind ${kind} maps to the popup's own name`);
    }
  });
});
