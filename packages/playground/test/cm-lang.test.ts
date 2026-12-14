import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toCmCompletion } from "../src/cm-lang.js";
import type { ServiceCompletion } from "../src/lang.js";

/**
 * The mapping the completion source feeds CodeMirror. The analysis ranks a
 * completion list by context tier and the popup must show that order: the
 * boost each option carries puts the tiers above the popup's own fuzzy
 * scoring, so a builtin type stays below every in-scope local whatever the
 * typed prefix scores.
 */

/** The boost a service rank translates to (lower rank, higher boost). */
const boostOf = (item: ServiceCompletion): number | undefined =>
  toCmCompletion(item).boost;

describe("cm completion mapping", () => {
  it("the service's context tiers become popup boosts, types at zero", () => {
    assert.equal(boostOf({ label: "arr", kind: "variable", rank: 1 }), 8000);
    assert.equal(boostOf({ label: "maintain", kind: "function", rank: 2 }), 6000);
    assert.equal(boostOf({ label: "array_push", kind: "function", rank: 3 }), 4000);
    assert.equal(boostOf({ label: "make", kind: "function", rank: 3.5 }), 3000);
    assert.equal(boostOf({ label: "match", kind: "keyword", rank: 4 }), 2000);
    assert.equal(boostOf({ label: "Array", kind: "type", rank: 5 }), 0);
    // The tier law, the way the popup compares: every tier's floor (boost
    // minus the widest prefix-match penalty) sits above the next tier's
    // ceiling, so a local never falls below a builtin type or call.
    const tiers = [1, 2, 3, 3.5, 4, 5].map((rank) => boostOf({ label: "x", rank })!);
    for (let i = 1; i < tiers.length; i++) {
      assert.ok(tiers[i - 1]! - 400 > tiers[i]! + 0, `tier ${i} sorts below its lower tier`);
    }
  });

  it("a member list a `.` answered for carries no boost", () => {
    const field = toCmCompletion({ label: "n", kind: "field" });
    assert.equal(field.boost, undefined);
    assert.equal(field.type, "property");
  });

  it("an item matched by one word and spelled by another keeps both", () => {
    // `dyn Payable` is picked by typing `Payable` and inserts both words.
    const dyn = toCmCompletion({
      label: "dyn Payable",
      filterText: "Payable",
      apply: "dyn Payable",
    });
    assert.equal(dyn.label, "Payable");
    assert.equal(dyn.displayLabel, "dyn Payable");
  });

  it("a snippet item carries the expansion the editor walks", () => {
    const push = toCmCompletion({ label: "push", snippet: "push(${1:value})$0" });
    assert.equal(typeof push.apply, "function");
    const autoImport = toCmCompletion({
      label: "make",
      apply: "vec::make",
      additionalEdits: [{ start: 0, end: 0, text: 'import "vec.rho";\n' }],
    });
    assert.equal(typeof autoImport.apply, "function");
  });
});
