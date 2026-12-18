/**
 * The doc cross-reference machinery the generated reference pages render
 * with, one table-driven resolver shared by every consumer:
 *
 * - `buildDocLinkTable` turns `rho doc`'s per-unit API documents into the
 *   symbol table the links resolve against (unit -> item -> fn/type — the
 *   same names the pages anchor with `#fn-<name>` / `#type-<name>`);
 * - `resolveDocRefHref` resolves one `docRefOf` shape to the href it links
 *   to, `undefined` for a shape the table cannot ground (the site leaves
 *   such spans as plain code — the repo-wide link-integrity test is what
 *   makes a dangling reference a build failure, not a runtime error);
 * - `docInlineHtml` renders one doc run's prose exactly the way the old
 *   inline renderer did (escaped, code spans, whitespace collapsed) with
 *   one addition: a span whose reference resolves renders as an anchor
 *   around its code;
 * - `docFieldsHtml` renders a `docFieldsOf` list as a definition list —
 *   the `# Params` / `# Returns` / `# Errors` / `# Panics` entries of an
 *   item's doc, named fields as dt/dd pairs, nameless sentences as plain
 *   dd lines.
 *
 * Pure functions over data, no framework and no DOM, so the site's build
 * (prepare.mjs) and its tests can both drive the exact renderer the pages
 * ship.
 */

import { docRefOf, type DocField, type DocRef } from "@play-rho/compiler/doc-text";

/** The anchor vocabulary a unit page carries for its pub items. */
type ItemKind = "fn" | "type";

/** One unit's documented surface: the names the links may resolve to. */
export type DocLinkTable = Map<string, Map<string, ItemKind>>;

/** The slice of `rho doc`'s API document the table builder needs. */
interface LinkableDoc {
  functions: readonly { name: string }[];
  structs: readonly { name: string }[];
  enums: readonly { name: string }[];
  traits: readonly { name: string }[];
}

/**
 * The link table over every documented unit: each unit's pub fns under
 * `fn`, its structs, enums and traits under `type` — the item names the
 * unit pages anchor (`#fn-<name>`, `#type-<name>`). Impl blocks are left
 * out: their page ids are deduplicated positionally, not nameable, so no
 * cross-reference can promise one.
 */
export function buildDocLinkTable(docs: Iterable<readonly [string, LinkableDoc]>): DocLinkTable {
  const table: DocLinkTable = new Map();
  for (const [unit, doc] of docs) {
    const items: Map<string, ItemKind> = new Map();
    for (const fn of doc.functions) items.set(fn.name, "fn");
    for (const type of [...doc.structs, ...doc.enums, ...doc.traits]) items.set(type.name, "type");
    table.set(unit, items);
  }
  return table;
}

/**
 * Resolve one reference shape to its href: a unit reference to the unit
 * page, a qualified one to the item's anchor on that page, a bare one to
 * the enclosing unit's item first and a unit page second. `unitBase`
 * spells a unit page's URL relative to the linking page (the site's
 * relative-URL law); `fromUnit` is the unit whose docs the span sits in
 * (`undefined` away from the unit pages). `undefined` — no link — for a
 * shape the table cannot ground.
 */
export function resolveDocRefHref(
  ref: DocRef,
  table: DocLinkTable,
  fromUnit: string | undefined,
  unitBase: (unit: string) => string,
): string | undefined {
  if (ref.kind === "unit") {
    return table.has(ref.unit) ? unitBase(ref.unit) : undefined;
  }
  if (ref.kind === "qualified") {
    const item = table.get(ref.unit)?.get(ref.item);
    return item !== undefined ? `${unitBase(ref.unit)}#${item}-${ref.item}` : undefined;
  }
  // Bare: the enclosing unit's own item wins; then a std unit of that name.
  if (fromUnit !== undefined) {
    const item = table.get(fromUnit)?.get(ref.name);
    if (item !== undefined) return `#${item}-${ref.name}`;
  }
  return table.has(ref.name) ? unitBase(ref.name) : undefined;
}

/**
 * One doc run's prose as inline HTML: escaped text with its backtick code
 * spans as `<code>` elements (the convention the std sources follow), a
 * resolved cross-reference wrapped in an `<a class="api-doc-link">`, and
 * whitespace runs collapsed the way the reference pages have always set
 * them. `esc` is the caller's entity escaper; `hrefOf` resolves one span's
 * text (build `resolveDocRefHref` + `docRefOf` into a closure).
 */
export function docInlineHtml(
  text: string,
  esc: (s: string) => string,
  hrefOf: (span: string) => string | undefined,
): string {
  return esc(text)
    .replace(/`([^`]+)`/g, (whole, span: string) => {
      const href = hrefOf(span);
      const code = `<code>${span}</code>`;
      return href !== undefined ? `<a class="api-doc-link" href="${href}">${code}</a>` : code;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A field list (`docFieldsOf`'s output) as a definition list: a named
 * entry is a dt/dd pair with the name in `<code>` (a parameter under
 * `# Params`), a nameless entry a bare dd line (a sentence under
 * `# Returns` / `# Errors` / `# Panics`). The list carries no heading —
 * the section's own title renders above it, exactly as any other section's
 * would.
 */
export function docFieldsHtml(fields: DocField[], esc: (s: string) => string): string {
  const rows = fields.map((field) =>
    field.name !== undefined
      ? `<div class="api-field"><dt><code>${esc(field.name)}</code></dt><dd>${esc(field.text)}</dd></div>`
      : `<div class="api-field"><dd class="api-field-anon">${esc(field.text)}</dd></div>`,
  );
  return `<dl class="api-fields">\n${rows.map((row) => `  ${row}`).join("\n")}\n</dl>`;
}
