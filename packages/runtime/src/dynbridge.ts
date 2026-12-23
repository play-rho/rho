/**
 * The dynamic doors' shared semantics (the `dynamic` kind's rho_abi row):
 * the pure JavaScript halves the generated glue's DYNAMIC_BRIDGE calls —
 * written once here, the same way the composite walk and the import codec
 * live once. The glue emits the door table (its per-module rows, its
 * descriptors); this module answers the three questions every door asks
 * about a host value:
 *
 * - `dynamicJsonOf` — the JSON form the Show printer prints and the
 *   `dynamic.json()` door stores. The law is JSON.stringify's own face,
 *   with two pinned edges: a value stringify DECLINES (a function, a
 *   symbol, `undefined` at the top — it answers `undefined` instead of a
 *   string) spells as its typeof in parentheses — `"((function))"`-shaped,
 *   bounded, no source text and no host detail beyond the word — and a
 *   value stringify REFUSES (a cycle, a BigInt) raises the host's own
 *   TypeError uncaptured: the door has no Err arm to build and the module
 *   call ends the way `dynamic.call`'s missing-method refusal ends.
 *
 * - `dynamicIteratorOf` — the iterator-protocol entry `for x in d` rides:
 *   the value's own `[Symbol.iterator]`, `null` when the value carries
 *   none (the glue turns the miss into its named TypeError).
 *
 * - `dynamicNextOf` — one protocol step: the iterator's `next()` answer
 *   returned as the { value, done } pair the glue wraps as a fresh
 *   dynamic (the loop ends on `done` truthy — the protocol's own
 *   ToBoolean law, so a `done: 1` or `done: "x"` step ends the walk the
 *   same way it ends a JS for-of).
 *
 * Every function is total over its input domain: no allocation policy, no
 * view handling, no memory — the glue owns the crossing halves.
 */

/**
 * The JSON form of one host value, the `dynamic.json()` door's law.
 * `JSON.stringify`'s own face: nested objects and arrays spell their JSON
 * tree, strings spell quoted with the standard escapes, `-0` collapses to
 * `0` and `NaN`/`Infinity` to `null` (JSON's number law). The pinned edges:
 * the DECLINED values (stringify answers `undefined`) spell `(<typeof>)`,
 * and the REFUSED values (stringify throws — a cycle, a BigInt) propagate
 * the host's own TypeError.
 */
export function dynamicJsonOf(value: unknown): string {
  const text = JSON.stringify(value);
  if (text !== undefined) return text;
  return `(${typeof value})`;
}

/**
 * The iterator a `for x in d` loop walks: the value's own
 * `[Symbol.iterator]` bound answer, or `null` when the value carries none —
 * a plain object, a number, a function. The glue names the miss (the same
 * TypeError voice `dynamic.call`'s missing method carries); this module
 * only answers what the protocol hands over, per what IS.
 */
export function dynamicIteratorOf(value: unknown): Iterator<unknown> | null {
  if (value === null || value === undefined) return null;
  const it = (value as { [Symbol.iterator]?: () => Iterator<unknown> })[Symbol.iterator];
  if (typeof it !== "function") return null;
  return it.call(value);
}

/**
 * One protocol step: the iterator's `next()` answer as the { value, done }
 * pair, `done` under the protocol's own ToBoolean law (a `done: 1` or
 * `done: "x"` step ends the walk the same way it ends a JS for-of; the
 * common `done: undefined` step continues). A non-object answer is the
 * protocol's own TypeError shape (a `next` that returns 42 is a broken
 * iterator — the JS for-of raises the same way), so this module refuses it
 * with the named voice instead of guessing a shape.
 */
export function dynamicNextOf(iterator: Iterator<unknown>): { value: unknown; done: boolean } {
  const step = iterator.next() as unknown;
  if (step === null || (typeof step !== "object" && typeof step !== "undefined")) {
    throw new TypeError(
      `dynamic.next: the iterator's step answered ${String(step)} (typeof ${typeof step}) — the iterator protocol answers the { value, done } object`,
    );
  }
  const rec = (step ?? {}) as { value?: unknown; done?: unknown };
  return { value: rec.value, done: Boolean(rec.done) };
}
