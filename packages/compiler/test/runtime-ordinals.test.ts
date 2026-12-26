import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ordinals from "../src/wasm/emit/ordinals.js";
import { buildRuntimeDefs, RUNTIME_DEPS, BUMP_PATH_ORDS } from "../src/wasm/emit/runtimedefs.js";

/**
 * The FN_* ordinal constants' drift guard. `runtimeDefs` is positional —
 * a row's index IS its ordinal — and the emitter's bodies call through the
 * FN_* constants (`rt(FN_...)`), so an insertion that shifts a row would
 * silently re-point every later call. The law pinned here: every exported
 * FN_* constant's value is the index of exactly the row whose runtime name
 * the constant spells, and nothing else exports under the FN_ prefix (each
 * remaining constant appears in EXPECTED once; a constant added without a
 * pin, or an entry left stale after a removal, fails the set-equality
 * check). Rows without a constant are intentional — the statistics getters
 * at 89..94, the panic hook's pair at 96/97, the handle drop at 103 and the
 * component face at 104..110 are reached by name (their callers resolve
 * through `indexOf`/lazy maps), and new rows append at the end — so this
 * test goes quiet on every sanctioned append and loud on any interior
 * shift. The tables that ride the same positions (`RUNTIME_DEPS`,
 * `BUMP_PATH_ORDS`) are held to the same length and range.
 */

/** Each remaining FN_* constant and the runtimeDefs row name it must select. */
const EXPECTED: Readonly<Record<string, string>> = {
  FN_RHO_ALLOC: "rho_alloc",
  FN_RHO_DUP: "rho_dup",
  FN_RHO_DROP: "rho_drop",
  FN_RHO_ALLOC_STRING: "rho_alloc_string",
  FN_RHO_RAW_ALLOC: "rho_raw_alloc",
  FN_RHO_WEAK_DUP: "rho_weak_dup",
  FN_RHO_WEAK_DROP: "rho_weak_drop",
  FN_RHO_STR_EQ_BORROW: "rho_str_eq_borrow",
  FN_RHO_ARRAY_NEW: "rho_array_new",
  FN_RHO_ARRAY_PUSH: "rho_array_push",
  FN_RHO_BYTES_NEW: "rho_bytes_new",
  FN_RHO_BYTES_PUSH: "rho_bytes_push",
  FN_RHO_HASH: "rho_hash",
  FN_RHO_DROP_PUSH: "__rho_drop_push",
  FN_RHO_DROP_CHILD: "__rho_drop_child",
  FN_RHO_BYTES_EQ_BORROW: "rho_bytes_eq_borrow",
  FN_RHO_TRAP: "__rho_trap",
  FN_RHO_CLASS_SIZE: "__rho_class_size",
  FN_RHO_CLASS_INDEX: "__rho_class_index",
  FN_RHO_TRACE_PUSH: "__rho_trace_push",
  FN_RHO_ALLOCLOG_PUT: "__rho_alloclog_put",
  FN_RHO_ALLOCLOG_REMOVE: "__rho_alloclog_remove",
  FN_RHO_GC_PUSH: "__rho_gc_push",
  FN_RHO_GC_POP: "__rho_gc_pop",
  FN_RHO_GC_TRAILER: "__rho_gc_trailer",
  FN_RHO_GC_WALK: "__rho_gc_walk",
  FN_RHO_GC_DISPOSE_ONE: "__rho_gc_dispose_one",
  FN_RHO_GC_CHILD: "__rho_gc_child",
  FN_RHO_TRAP_LEAKED: "__rho_trap_leaked",
  FN_RHO_STATS_ALLOC: "__rho_stats_alloc",
  FN_RHO_STATS_FREE: "__rho_stats_free",
  FN_RHO_ABI_TRAP_READ: "rho_trap",
  FN_CLOSURE_REGISTER: "__rho_closure_register",
};

describe("runtime ordinals", () => {
  it("every exported FN_* constant is pinned and equals its runtimeDefs row", () => {
    const defs = buildRuntimeDefs();
    const exported = Object.entries(ordinals).filter(([name]) => name.startsWith("FN_"));
    const exportedNames = exported.map(([name]) => name).sort();
    const pinnedNames = Object.keys(EXPECTED).sort();
    assert.deepEqual(
      exportedNames,
      pinnedNames,
      "the exported FN_* set and the pin table must name exactly each other",
    );
    for (const [name, value] of exported) {
      assert.ok(
        Number.isInteger(value) && value >= 0 && value < defs.length,
        `${name} = ${value} is outside runtimeDefs (0..${defs.length - 1})`,
      );
      const row = defs[value]!;
      assert.equal(
        row[0],
        EXPECTED[name]!,
        `${name} = ${value} selects row ${value} ('${row[0]}'), expected '${EXPECTED[name]}'`,
      );
    }
  });

  it("runtimeDefs names are unique (indexOf reaches exactly one row)", () => {
    const defs = buildRuntimeDefs();
    const seen = new Set<string>();
    for (const [name] of defs) {
      assert.ok(!seen.has(name), `duplicate runtimeDefs name: ${name}`);
      seen.add(name);
    }
  });

  it("RUNTIME_DEPS rides the same positions as runtimeDefs", () => {
    const defs = buildRuntimeDefs();
    assert.equal(RUNTIME_DEPS.length, defs.length);
    for (let at = 0; at < RUNTIME_DEPS.length; at++) {
      for (const dep of RUNTIME_DEPS[at]!) {
        assert.ok(dep >= 0 && dep < defs.length, `RUNTIME_DEPS[${at}] names ${dep} out of range`);
      }
    }
    for (const bump of BUMP_PATH_ORDS) {
      assert.ok(bump >= 0 && bump < defs.length, `BUMP_PATH_ORDS names ${bump} out of range`);
    }
  });
});
