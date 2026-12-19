/**
 * The /bench page's build-time validators and the entity decoder they share
 * with the rest of the generated markup, split out of prepare.mjs so the
 * test suite can fire the refusal arms against constructed records: a
 * drifted or incomplete lab/results/baseline.json must fail the build, and
 * these are the arms — exercised here directly instead of only trusting the
 * committed file to pass. prepare.mjs imports everything in here and the
 * tests import the very same functions — one law, two callers.
 */

import { BENCH_COPY } from "./src/assets/bench-copy.ts";

/** Decode the five entities the pages' inline sources may use. */
export function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** The `stale` error every record refusal arm rides, phrased the load-bearing way. */
export function staleResults(what) {
  return new Error(
    `lab/results/baseline.json is ${what}; run \`pnpm bench\` ` +
      `to record the kernel measurements the site renders`,
  );
}

/**
 * The record's shape law, over an already-parsed baseline: every field the
 * pages render must be present and usable, and the record must describe
 * exactly the lab's kernel registry — so an incomplete or stale record
 * fails the build instead of quietly rendering "undefined" cells. The
 * checks, in order:
 *
 * - the date (YYYY-MM-DD), the machine record, the method record and the
 *   run's load note (rendered verbatim next to the method — the load
 *   caveat is the record's, not the copy layer's);
 * - the kernel table's key set must EQUAL the lab registry's — a kernel
 *   the registry gained and the file lacks fails here, and so does a
 *   kernel the file carries that the registry does not know (it would
 *   otherwise be silently dropped from the rendered tables);
 * - per kernel: the three in-process languages' times and both ratios and
 *   the bytes must be finite numbers; the wasmtime column may be null
 *   (the CLI is optional on the measuring machine) but must then be
 *   exactly null, never a string or a missing field; the memory growth,
 *   the startup triple and the two correctness checksums must be usable;
 *   and the rho column's own churn guard ({min, reMin, ok, max}) must
 *   back the page's churn sentence;
 * - the global churn-guard table must carry one usable entry per kernel
 *   per column kind (wasmtime entries only when the wasmtime columns are
 *   present) — the page's churn verdict derives from these.
 *
 * `labKernels` is the lab registry's KERNELS array (each member carries a
 * `name`); passing it keeps the module free of the lab's own imports.
 * Returns the validated baseline untouched.
 */
export function validateBenchBaseline(baseline, labKernels) {
  const stale = staleResults;
  if (typeof baseline.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(baseline.date)) {
    throw stale("missing its measurement date");
  }
  if (baseline.machine === null || typeof baseline.machine !== "object") {
    throw stale("missing its machine record");
  }
  if (typeof baseline.method !== "string" || baseline.method.length < 40) {
    throw stale("missing its method record");
  }
  if (typeof baseline.load_note !== "string" || baseline.load_note.length < 20) {
    throw stale("missing its load note");
  }
  if (baseline.kernels === null || typeof baseline.kernels !== "object") {
    throw stale("missing its kernel table");
  }
  const recorded = Object.keys(baseline.kernels).sort().join(",");
  const registry = labKernels.map((kernel) => kernel.name).sort().join(",");
  if (recorded !== registry) {
    throw stale(
      `out of step with the lab's kernel registry (file records: ${recorded}; registry: ${registry})`,
    );
  }
  for (const kernel of labKernels) {
    const entry = baseline.kernels[kernel.name];
    if (entry === null || typeof entry !== "object") {
      throw stale(`missing a measurement for '${kernel.name}'`);
    }
    for (const field of ["rho_ms", "rust_ms", "js_ms", "ratio_rust", "ratio_js", "bytes"]) {
      if (typeof entry[field] !== "number" || !Number.isFinite(entry[field])) {
        throw stale(`missing a usable '${field}' for '${kernel.name}'`);
      }
    }
    if (entry.wasmtime_ms !== null && (typeof entry.wasmtime_ms !== "number" || !Number.isFinite(entry.wasmtime_ms))) {
      throw stale(`missing a usable 'wasmtime_ms' for '${kernel.name}'`);
    }
    if (typeof entry.memory_growth_pages !== "number" || !Number.isFinite(entry.memory_growth_pages)) {
      throw stale(`missing a usable 'memory_growth_pages' for '${kernel.name}'`);
    }
    for (const field of ["compile_ms", "instantiate_ms", "first_call_ms"]) {
      if (typeof entry.startup?.[field] !== "number" || !Number.isFinite(entry.startup[field])) {
        throw stale(`missing a usable 'startup.${field}' for '${kernel.name}'`);
      }
    }
    // The live bench's correctness gate pins these (the checksum every
    // implementation must reproduce at each size), so a record without them
    // is as unusable as one without times.
    for (const field of [["checksums", "default"], ["checksums", "small"]]) {
      const value = entry[field[0]]?.[field[1]];
      if (typeof value !== "string" || !/^-?\d+$/.test(value)) {
        throw stale(`missing a usable '${field[0]}.${field[1]}' checksum for '${kernel.name}'`);
      }
    }
    const guard = entry.churn_guard;
    if (
      guard === null ||
      typeof guard !== "object" ||
      ![guard.min, guard.reMin, guard.max].every((v) => typeof v === "number" && Number.isFinite(v)) ||
      typeof guard.ok !== "boolean"
    ) {
      throw stale(`missing a usable 'churn_guard' for '${kernel.name}'`);
    }
  }
  if (baseline.churn_guard === null || typeof baseline.churn_guard !== "object") {
    throw stale("missing its churn-guard record");
  }
  for (const kernel of labKernels) {
    const kinds = ["rho", "rust", "js"];
    if (baseline.kernels[kernel.name].wasmtime_ms !== null) kinds.push("wasmtime");
    for (const kind of kinds) {
      const guard = baseline.churn_guard[`${kernel.name}:${kind}`];
      if (
        guard === null ||
        typeof guard !== "object" ||
        typeof guard.ok !== "boolean" ||
        ![guard.min, guard.reMin, guard.max].every((v) => typeof v === "number" && Number.isFinite(v))
      ) {
        throw stale(`missing a usable churn guard for '${kernel.name}:${kind}'`);
      }
    }
  }
  return baseline;
}

/**
 * Every translatable element's prerendered English must BE the copy layer's
 * English — the same strings the route registers, so the language switch
 * and the prerendered fallback agree by construction, and a hand-edit to
 * one side (a stale method sentence, a Best-of-5 that survived a min-of-9
 * re-measure) fails the build instead of shipping. `copyEn` is the merged
 * lookup the page's route registers ({ ...SHARED_COPY.en, ...<page>.en }).
 * Whitespace is the one allowed difference (the fragment's source lines
 * wrap; the dictionary strings do not).
 */
export function assertBenchCopyAgreement(body, copyEn) {
  const normCopy = (text) => text.replace(/\s+/g, " ").trim();
  for (const [, key] of body.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)) {
    const expected = copyEn[key];
    if (typeof expected !== "string") {
      throw new Error(`the bench page references copy key '${key}', which the page's copy lacks`);
    }
    const element = new RegExp(`<([a-z0-9]+)[^>]*data-i18n(?:-html)?="${key}"[^>]*>([\\s\\S]*?)</\\1>`).exec(body);
    if (element === null) {
      throw new Error(`the bench page's element for copy key '${key}' cannot be checked against the copy layer`);
    }
    const inline = decodeEntities(element[2]).replace(/\s+/g, " ").trim();
    if (inline !== normCopy(expected)) {
      throw new Error(
        `the bench page's prerendered English for '${key}' drifted from the copy layer:\n` +
          `  fragment: ${inline}\n` +
          `  copy:     ${normCopy(expected)}`,
      );
    }
  }
}

/** The copy layer every /bench page body must agree with (the route's merged lookup). */
export function benchCopyLookup(sharedCopyEn) {
  return { ...sharedCopyEn, ...BENCH_COPY.en };
}
