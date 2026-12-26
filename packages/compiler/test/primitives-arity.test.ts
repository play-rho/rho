/**
 * The primitive/intrinsic arity sweep. The checker's "~name expects N
 * arguments, found M" family (E0205) was pinned only spot-wise — a handful
 * of hand-written rows in checker.test.ts. This file enumerates the
 * registries themselves and holds every fixed-arity entry to its exact
 * one-over and one-under refusal: the message names the primitive and its
 * expected count, the code is E0205, and the span is the whole call. A new
 * registry entry that this file has not classified fails the coverage leg,
 * so the family cannot grow a member no test speaks for.
 *
 * The registries (packages/compiler/src/checker/naming-lints.ts):
 * - RAW_PRIMITIVES — the snake_case runtime primitives, resolved only
 *   through the reserved `core/raw` intrinsic module. The bare names refuse
 *   at every USER site with the twin-carrier voice, so the entries' own
 *   contracts are exercised through the intrinsic-module compile the
 *   project driver runs (checkModule with the driver's rawRanges table —
 *   the same harness gaps-negative.test.ts established).
 * - ATOMIC_PRIMITIVES — public core builtins whose one gate is the build's
 *   `threads` feature (E0213 fires before the arity law on a threads-off
 *   build), so the sweep runs them on a threads-on build.
 * - MEMORY_STATS_PRIMITIVES — public core builtins, no gate.
 * plus the fixed-arity public builtins tryCheckBuiltinFn handles beside the
 * registries (readLine, externBound, cancelled, setPanicHook, the assert
 * family).
 *
 * The variadic entries, skipped by the sweep's law: `print`, `println`,
 * `eprint` and `eprintln` take operands of any arity (their refusal family
 * is the operand-type law, not an arity). No other registry entry is
 * variadic. Zero-arity entries have no one-under call; the sweep counts the
 * skips so the law cannot silently stop skipping.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import { checkModule } from "../src/checker.js";
import { parse } from "../src/parser.js";
import type { Diagnostic } from "../src/span.js";
import {
  ATOMIC_PRIMITIVES,
  MEMORY_STATS_PRIMITIVES,
  RAW_PRIMITIVES,
} from "../src/checker/naming-lints.js";

/** One swept primitive: its fixed arity and the harness the gate law needs. */
interface Row {
  /** The registry key the call spells. */
  name: string;
  arity: number;
  /** "intrinsic": the reserved module's own compile (the RAW gate's route). */
  harness: "intrinsic" | "public";
  /** Run the public harness on a threads-on build (the atomics' gate). */
  threads?: boolean;
  /**
   * The name the arity message carries. Most entries name themselves; the
   * string decoders speak the camelCase user surface their diagnostics
   * address (`string.fromBytes`, `string.fromBytesLossy`,
   * `string.intoBytes`).
   */
  display?: string;
  /** The one arity message the default grammar cannot spell. */
  message?: (found: number) => string;
}

const RAW_ARITY: readonly [string, number, Omit<Row, "name" | "arity" | "harness">?][] = [
  ["str_len", 1],
  ["str_chars", 1],
  ["str_char_at", 2],
  ["str_chars_count", 1],
  ["str_from_bytes", 1, { display: "string.fromBytes" }],
  ["str_from_bytes_lossy", 1, { display: "string.fromBytesLossy" }],
  ["str_into_bytes", 1, { display: "string.intoBytes" }],
  ["array_push", 2],
  ["array_pop", 1],
  ["array_get", 2],
  ["array_set", 3],
  ["array_len", 1],
  ["bytes_push", 2],
  ["bytes_get", 2],
  ["bytes_set", 3],
  ["bytes_len", 1],
  ["map_set", 3],
  ["map_get", 2],
  ["map_get_or", 3],
  ["map_has", 2],
  ["map_len", 1],
  ["map_remove", 2],
  ["map_keys", 1],
  ["map_values", 1],
  ["set_add", 2],
  ["set_has", 2],
  ["set_len", 1],
  ["set_remove", 2],
  ["weak_new", 1],
  ["weak_upgrade", 1],
  ["f64_from_bits", 1],
  ["f32_from_bits", 1],
  ["raw_load32", 1],
  ["raw_load64", 1],
  ["raw_load8", 1],
  ["raw_store32", 2],
  ["raw_store64", 2],
  ["raw_store8", 2],
  ["raw_mem_size", 0],
  ["raw_mem_grow", 1],
  ["raw_bytes_ptr", 1],
  ["raw_trap", 4],
  ["raw_string_from", 2],
  ["raw_call_hook", 2],
  ["rho_alloc", 2],
  ["rho_raw_alloc", 1],
  ["rho_dup", 1],
  ["rho_drop", 1],
];

const ATOMIC_ARITY: readonly [string, number][] = [
  ["atomic_region_base", 0],
  ["atomic_load_i8", 1],
  ["atomic_load_i16", 1],
  ["atomic_load_i32", 1],
  ["atomic_load_i64", 1],
  ["atomic_store_i8", 2],
  ["atomic_store_i16", 2],
  ["atomic_store_i32", 2],
  ["atomic_store_i64", 2],
  ["atomic_add_i32", 2],
  ["atomic_add_i64", 2],
  ["atomic_sub_i32", 2],
  ["atomic_sub_i64", 2],
  ["atomic_and_i32", 2],
  ["atomic_and_i64", 2],
  ["atomic_or_i32", 2],
  ["atomic_or_i64", 2],
  ["atomic_xor_i32", 2],
  ["atomic_xor_i64", 2],
  ["atomic_xchg_i32", 2],
  ["atomic_xchg_i64", 2],
  ["atomic_cas_i32", 3],
  ["atomic_cas_i64", 3],
  ["atomic_poll_i32", 2],
  ["atomic_poll_i64", 2],
  ["atomic_notify_i32", 2],
];

const MEM_STATS_ARITY: readonly [string, number][] = [
  ["mem_stats_live_objects", 0],
  ["mem_stats_allocs", 0],
  ["mem_stats_frees", 0],
  ["mem_stats_live_bytes", 0],
  ["mem_stats_high_water", 0],
  ["mem_stats_pages", 0],
  ["mem_stats_hist", 1],
];

/** The fixed-arity public builtins the builtin switch handles beside the registries. */
const PUBLIC_ARITY: readonly [string, number, Omit<Row, "name" | "arity" | "harness">?][] = [
  ["readLine", 0],
  ["externBound", 2],
  ["cancelled", 1, { message: (found) => `cancelled expects 1 argument (a future), found ${found}` }],
  ["assert", 2],
  ["debug_assert", 2],
  ["unreachable", 1],
];

const setPanicHook: Row = { name: "setPanicHook", arity: 1, harness: "intrinsic" };

const ROWS: Row[] = [
  ...RAW_ARITY.map(([name, arity, extra]) => ({ name, arity, harness: "intrinsic" as const, ...extra })),
  ...ATOMIC_ARITY.map(([name, arity]) => ({ name, arity, harness: "public" as const, threads: true })),
  ...MEM_STATS_ARITY.map(([name, arity]) => ({ name, arity, harness: "public" as const })),
  ...PUBLIC_ARITY.map(([name, arity, extra]) => ({ name, arity, harness: "public" as const, ...extra })),
  setPanicHook,
];

/** The intrinsic-module compile the project driver runs (the RAW gate's own route). */
function checkIntrinsic(source: string): readonly Diagnostic[] {
  const parsed = parse(source);
  const result = checkModule(parsed.module, parsed.diagnostics, {
    rawRanges: [{ start: 0, end: source.length }],
  });
  return result.diagnostics;
}

/** The public compile; `threads` turns the atomics' feature gate on. */
function checkPublic(source: string, threads: boolean): readonly Diagnostic[] {
  return check(source, threads ? { build: { features: ["threads"] } } : undefined).diagnostics;
}

const arityMessage = (row: Row, found: number): string =>
  row.message !== undefined
    ? row.message(found)
    : `${row.display ?? row.name} expects ${row.arity} ${row.arity === 1 ? "argument" : "arguments"}, found ${found}`;

/** One wrong-arity call's assertion: the exact message, E0205, the call's span, alone. */
function assertArityRefusal(row: Row, args: number): void {
  const call = `${row.name}(${Array.from({ length: args }, () => "0").join(", ")})`;
  const src = `fn main() -> i32 {\n  ${call};\n  0\n}\n`;
  const diagnostics = row.harness === "intrinsic" ? checkIntrinsic(src) : checkPublic(src, row.threads === true);
  const message = arityMessage(row, args);
  const hit = diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.equal(hit.code, "E0205", `wrong code for '${message}'`);
  const callStart = src.indexOf(call);
  assert.equal(hit.start, callStart, `wrong span start for '${message}'`);
  assert.equal(hit.end, callStart + call.length, `wrong span end for '${message}'`);
  assert.equal(
    diagnostics.length,
    1,
    `the arity refusal is the whole report for '${message}': ${JSON.stringify(diagnostics.map((d) => d.message))}`,
  );
}

describe("the primitive arity sweep: every registry entry classified", () => {
  it("classifies every RAW_PRIMITIVES entry as fixed-arity or documented-variadic", () => {
    const known = new Set(RAW_ARITY.map(([name]) => name));
    const unknown = [...RAW_PRIMITIVES.keys()].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `RAW_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });

  it("classifies every ATOMIC_PRIMITIVES entry", () => {
    const known = new Set(ATOMIC_ARITY.map(([name]) => name));
    const unknown = [...ATOMIC_PRIMITIVES].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `ATOMIC_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });

  it("classifies every MEMORY_STATS_PRIMITIVES entry", () => {
    const known = new Set(MEM_STATS_ARITY.map(([name]) => name));
    const unknown = [...MEMORY_STATS_PRIMITIVES].filter((name) => !known.has(name));
    assert.deepEqual(
      unknown,
      [],
      `MEMORY_STATS_PRIMITIVES grew entries this sweep does not speak for: ${JSON.stringify(unknown)}`,
    );
  });
});

describe("the primitive arity sweep: one over and one under refuse with the exact message", () => {
  let zeroAritySkips = 0;

  for (const row of ROWS) {
    it(`${row.name} (${row.harness}${row.threads ? ", threads" : ""}): ${row.arity} argument(s)`, () => {
      assertArityRefusal(row, row.arity + 1);
      if (row.arity === 0) {
        // No call below zero arguments exists: the one-over refusal above is
        // the entry's whole arity surface.
        zeroAritySkips++;
        return;
      }
      assertArityRefusal(row, row.arity - 1);
    });
  }

  it("the zero-arity entries skipped the one-under leg by the law, not by accident", () => {
    const zeroArity = ROWS.filter((row) => row.arity === 0).length;
    assert.equal(zeroAritySkips, zeroArity, "every zero-arity row must account for its missing one-under leg");
  });
});
