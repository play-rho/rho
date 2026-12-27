/**
 * The doc-comment text conventions, as pure functions over a doc string.
 *
 * A `///` doc-comment run is carried through the pipeline as one plain
 * string — the lexer and parser know nothing about it (see the run
 * convention in `packages/cli/src/doc.ts`). This module is the ONE place
 * that gives that string its shape, so every consumer renders the same
 * document instead of growing private parsers:
 *
 * - SECTIONS. A line starting with `# ` (one hash, one space, a non-empty
 *   title) opens a named section; every line after it belongs to that
 *   section until the next header or the end of the run. Sections are
 *   free-form and rendering-driven — `# Example`, `# Errors`, `# Panics`,
 *   anything a document needs; there is no closed list. Un-sectioned
 *   leading text stays the item's summary. `#tag` (no space) is not a
 *   header, and a `#` anywhere but the start of a line is not one either.
 * - FENCED CODE BLOCKS. A line starting with ```` ``` ```` opens a fenced
 *   block, optionally naming a language (```` ```rho ````; a bare ```` ``` ````
 *   means rho, the only language a rho doc comment can mean); the next
 *   line starting with ```` ``` ```` closes it, and a fence left open at the
 *   end of the run closes there. Blocks may sit in the summary or inside a
 *   section (a block crossing a section header ends at the header — a
 *   header always wins).
 * - CROSS-REFERENCES. A backtick code span whose text is shaped like a
 *   std reference — `std/<unit>`, `<unit>.<item>`, or a bare name that
 *   names the enclosing unit's item or a unit — is a `DocRef` (`docRefOf`);
 *   consumers resolve it against the real surface and render a link, and
 *   the repo-wide link-integrity test fails for any reference shape that
 *   does not resolve. Unresolved shapes are ordinary code mentions.
 * - FIELD SECTIONS. A section titled `Params`, `Returns`, `Errors` or
 *   `Panics` whose body is a `- name: text` / `- text` bullet list (a
 *   wrapped line continues the entry above) is a field list
 *   (`isDocFieldSection`, `docFieldsOf`) — the per-item contract lines
 *   consumers render as definition lists.
 *
 * The module is pure data transformation with zero imports, Node-free and
 * browser-safe, so every consumer can import it cheaply through the
 * `@play-rho/compiler/doc-text` subpath (it rides no barrel — the same
 * policy as `builtins-doc`):
 *
 * - `rho doc` renders sections as markdown headings under the item
 *   (`packages/cli/src/doc.ts`);
 * - the LSP renders summary + sections in hovers and completions
 *   (`packages/lsp/src/analysis.ts`);
 * - the website's std unit pages and API reference render sections as
 *   sub-headings and fenced blocks as highlighted code
 *   (`packages/site/prepare.mjs`);
 * - `tools/doc-examples.test.mjs` extracts the fenced rho blocks and
 *   compiles each one — a block documents a module's usage, so it must
 *   compile, exactly the law `examples/*.rho` live under.
 */

/** One named section of a doc run: the header's title and its body lines. */
export interface DocSection {
  /** The header text after `# `, trimmed. */
  title: string;
  /** The section's lines after the header, blank edges trimmed, `\n`-joined. */
  body: string;
}

/** A doc run parsed into its summary and its ordered sections. */
export interface ParsedDoc {
  /** The un-sectioned leading text, blank edges trimmed; `""` when the run opens with a header. */
  summary: string;
  /** The sections, in the order their headers appear. */
  sections: DocSection[];
}

/** One fenced code block inside a doc run. */
export interface DocCodeBlock {
  /** The fence's language word (`""` when the fence was bare — rho implied). */
  lang: string;
  /** The block's lines between the fences, `\n`-joined, fences excluded. */
  code: string;
}

/** One piece of a doc run's body: a prose run or a fenced code block. */
export type DocPart =
  | { kind: "text"; body: string }
  | { kind: "code"; lang: string; code: string };

/** Where a fenced block was found: `undefined` for the summary, else the section's title. */
export interface DocExampleBlock extends DocCodeBlock {
  section: string | undefined;
}

/** A section header: exactly `# `, then a non-empty title. `#tag`, `## x` and a mid-line `#` are body text. */
const SECTION_HEADER = /^# (\S.*)$/;

/** An opening fence: three backticks, an optional single-word language, nothing else. */
const FENCE_OPEN = /^```(\S*)\s*$/;

/** True when the line opens or closes a fenced block (any fence line closes an open block). */
function isFenceLine(line: string): boolean {
  return line.startsWith("```");
}

/** Drop trailing blank lines, then leading blank lines (an empty input stays empty). */
function trimBlankLines(lines: string[]): string[] {
  let from = 0;
  let to = lines.length;
  while (from < to && lines[from]!.trim() === "") from++;
  while (to > from && lines[to - 1]!.trim() === "") to--;
  return lines.slice(from, to);
}

/**
 * Parse a doc run into its summary and sections (see the module comment for
 * the conventions). Pure and total: any string parses; a run without
 * headers comes back as all summary, a run that opens with a header comes
 * back with an empty summary.
 */
export function parseDocSections(doc: string): ParsedDoc {
  const summaryLines: string[] = [];
  const sections: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | undefined = undefined;
  for (const line of doc.split("\n")) {
    const header = SECTION_HEADER.exec(line);
    if (header !== null) {
      current = { title: header[1]!.trim(), lines: [] };
      sections.push(current);
    } else if (current === undefined) {
      summaryLines.push(line);
    } else {
      current.lines.push(line);
    }
  }
  return {
    summary: trimBlankLines(summaryLines).join("\n"),
    sections: sections.map((section) => ({
      title: section.title,
      body: trimBlankLines(section.lines).join("\n"),
    })),
  };
}

/**
 * Split one body (the summary or a section's body) into prose runs and
 * fenced code blocks, in order. A fence left open at the end closes there;
 * the prose lines around the blocks keep their line structure.
 */
export function splitDocFences(body: string): DocPart[] {
  const parts: DocPart[] = [];
  let textLines: string[] = [];
  let open: { lang: string; lines: string[] } | undefined = undefined;
  const flushText = () => {
    const body2 = trimBlankLines(textLines).join("\n");
    textLines = [];
    if (body2 !== "") parts.push({ kind: "text", body: body2 });
  };
  for (const line of body.split("\n")) {
    if (open !== undefined) {
      if (isFenceLine(line)) {
        parts.push({ kind: "code", lang: open.lang, code: open.lines.join("\n") });
        open = undefined;
      } else {
        open.lines.push(line);
      }
    } else if (isFenceLine(line)) {
      flushText();
      open = { lang: FENCE_OPEN.exec(line)?.[1] ?? "", lines: [] };
    } else {
      textLines.push(line);
    }
  }
  if (open !== undefined) {
    parts.push({ kind: "code", lang: open.lang, code: open.lines.join("\n") });
  }
  flushText();
  return parts;
}

/**
 * Every fenced code block of a doc run, in order, each tagged with the
 * section it sits in (`undefined` for the summary). This is the extractor
 * the tested-examples law works over: a block whose language is `rho` or
 * bare (rho implied) documents a module's usage and must compile.
 */
export function docExampleBlocks(doc: string): DocExampleBlock[] {
  const parsed = parseDocSections(doc);
  const blocks: DocExampleBlock[] = [];
  const collect = (body: string, section: string | undefined) => {
    for (const part of splitDocFences(body)) {
      if (part.kind === "code") blocks.push({ section, lang: part.lang, code: part.code });
    }
  };
  collect(parsed.summary, undefined);
  for (const section of parsed.sections) collect(section.body, section.title);
  return blocks;
}

/**
 * True for a fenced block the tested-examples law applies to: the language
 * word is `rho` or absent (rho implied). Any other language (`text`, an
 * output transcript) is documentation of something else and is not
 * compiled.
 */
export function isRhoDocBlock(block: { lang: string }): boolean {
  return block.lang === "" || block.lang === "rho";
}

/**
 * Render a doc run as markdown: the summary verbatim (its blank-line
 * paragraphs and fenced blocks are already markdown), each section title as
 * a heading, each section body verbatim under its heading. `heading` spells
 * the heading line — the default `#### ` sits under `rho doc`'s `###` item
 * headings; a consumer passes its own shape (the module document's `## `,
 * a hover's bold line). Empty summary or sections render nothing.
 */
export function renderDocMarkdown(doc: string, heading: (title: string) => string = (title) => `#### ${title}`): string {
  const parsed = parseDocSections(doc);
  const out: string[] = [];
  if (parsed.summary !== "") out.push(parsed.summary);
  for (const section of parsed.sections) {
    out.push(heading(section.title));
    if (section.body !== "") out.push(section.body);
  }
  return out.join("\n\n");
}

/* ------------------------------------------------------------------ */
/* The attached doc run: the `///` block above one declaration          */
/* ------------------------------------------------------------------ */

/** True for a doc-comment line's text: exactly three slashes open it (a `////` rule is a plain comment, not documentation). */
export function isDocCommentLine(text: string): boolean {
  return text.startsWith("///") && text.charAt(3) !== "/";
}

/** A doc-comment line's text: the token text minus `///` and one space. */
export function docCommentLineText(text: string): string {
  return text.slice(3).replace(/^ /, "");
}

/**
 * True when only whitespace and exactly one line break sit between two
 * offsets — the shape of "the next line" in this source. The lexer ends each
 * line comment's span at its newline, so the gap between a comment and the
 * declaration under it is the newline plus the declaration's indentation.
 */
function isNextLine(source: string, from: number, to: number): boolean {
  return /^[ \t\r]*\n[ \t\r]*$/.test(source.slice(from, to));
}

/**
 * The contiguous `///` doc-comment run ending on the line directly above
 * `anchor` (the declaration's start offset), as its line texts, or
 * `undefined` when no run attaches: walking backwards from the last comment
 * that ends before the anchor, a non-doc comment, a blank line or any code
 * ends the run. This is THE run convention every consumer shares — the
 * pipeline's doc attach pass, the lint checker and the module documents read
 * the same shape, so a run the `.d.ts` carries is the run `rho doc` renders
 * and the lints judge.
 */
export function attachedDocRun(
  source: string,
  comments: readonly { text: string; start: number; end: number }[],
  anchor: number,
): string[] | undefined {
  // The last comment that ends before the anchor; comments arrive in
  // source order, so a reverse scan lands on it first.
  let i = comments.length - 1;
  while (i >= 0 && comments[i]!.end > anchor) i--;
  const last = comments[i];
  if (last === undefined || !isDocCommentLine(last.text)) return undefined;
  if (!isNextLine(source, last.end, anchor)) return undefined;
  const lines = [docCommentLineText(last.text)];
  for (i--; i >= 0; i--) {
    const comment = comments[i]!;
    if (!isDocCommentLine(comment.text) || !isNextLine(source, comment.end, comments[i + 1]!.start)) {
      break;
    }
    lines.unshift(docCommentLineText(comment.text));
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Cross-references: the code spans that name real std items           */
/* ------------------------------------------------------------------ */

/**
 * A code span that is SHAPED like a cross-reference to the standard
 * library. Three spellings, all written the way docs already write them:
 *
 * - `std/<unit>` (an optional `.rho` suffix tolerated) names a std unit
 *   and resolves to the unit's reference page;
 * - `<unit>.<item>` names a unit's pub fn or type — `sort.lowerBound`,
 *   `fmt.fixed`, `json.Json` — and resolves to that item's anchor on the
 *   unit's page; an empty-argument call suffix (`sort.slice()`) reads
 *   naturally and is tolerated;
 * - a bare identifier (`lowerBound` inside std/sort's own docs, `set()`
 *   inside std/bitset's) resolves first to the ENCLOSING unit's pub item,
 *   then to a std unit of that name.
 *
 * Anything else — `Option.Some` (the head is not a unit-name shape),
 * `Json.Int` (an enum constructor mention, not a unit path), a signature
 * fragment, a word with spaces — is not a reference shape: it stays a
 * plain code span everywhere and no link law applies to it. The grammar is
 * deliberately small: resolution (does the named unit/item exist?) is the
 * consumer's job — the site renders a resolved span as an anchor, and the
 * repo-wide link-integrity test fails for any reference shape that does
 * not resolve, so a broken link is a test failure, never a runtime one.
 */
export type DocRef =
  | { kind: "unit"; unit: string }
  | { kind: "qualified"; unit: string; item: string }
  | { kind: "bare"; name: string };

/** A `std/<unit>` span (with an optional `.rho` suffix): a unit page reference.
 * The suffix is part of the affordance, not an import-path tolerance — the
 * docs' own prose spells both shapes (`std/json` beside `std/json.rho` in
 * spec/ and the unit pages), and every spelling cross-references the same
 * unit page through the link-integrity test. */
const UNIT_REF = /^std\/([a-z][a-z0-9_]*?)(?:\.rho)?$/;

/** A `<unit>.<item>` span, empty-argument call suffix tolerated. The head
 * takes two or more characters so an English abbreviation in backticks
 * (`e.g.`, `i.e.`) never classifies as a unit-qualified reference. */
const QUALIFIED_REF = /^([a-z][a-z0-9_]{1,})\.([A-Za-z_][A-Za-z0-9_]*)(?:\(\))?$/;

/** A bare identifier span, empty-argument call suffix tolerated. */
const BARE_REF = /^([A-Za-z_][A-Za-z0-9_]*)(?:\(\))?$/;

/**
 * Classify one code span's text as a cross-reference shape (`DocRef`), or
 * `undefined` when the span is an ordinary code mention no link law
 * applies to. Pure grammar: nothing here knows which units or items
 * exist — the consumer resolves the shape against its own table.
 */
export function docRefOf(span: string): DocRef | undefined {
  let match = UNIT_REF.exec(span);
  if (match !== null) return { kind: "unit", unit: match[1]! };
  match = QUALIFIED_REF.exec(span);
  if (match !== null) return { kind: "qualified", unit: match[1]!, item: match[2]! };
  match = BARE_REF.exec(span);
  if (match !== null) return { kind: "bare", name: match[1]! };
  return undefined;
}

/**
 * Every backtick code span of a doc run's PROSE, in order, duplicates
 * included (fenced blocks are code, not spans, and never contribute).
 * This is the extractor the link-integrity test walks: every span it
 * returns is either an ordinary mention or a reference the consumer
 * resolves with `docRefOf`.
 */
export function docInlineCodeSpans(doc: string): string[] {
  const spans: string[] = [];
  const collect = (body: string): void => {
    for (const part of splitDocFences(body)) {
      if (part.kind !== "text") continue;
      for (const match of part.body.matchAll(/`([^`]+)`/g)) spans.push(match[1]!);
    }
  };
  const parsed = parseDocSections(doc);
  collect(parsed.summary);
  for (const section of parsed.sections) collect(section.body);
  return spans;
}

/* ------------------------------------------------------------------ */
/* Field sections: the per-item Params / Returns / Errors / Panics     */
/* ------------------------------------------------------------------ */

/** One entry of a field section: an optional name (the parameter's) and its text. */
export interface DocField {
  /** The entry's name (`s` in `- s: the input string`), when it names one. */
  name?: string;
  /** The entry's text after the dash (and `name:`, when one is spelled). */
  text: string;
}

/**
 * The section titles whose bodies are field lists by convention: the
 * per-item contract lines a fn's doc spells under `# Params`, `# Returns`,
 * `# Errors` and `# Panics`. The list is closed on purpose — these four are
 * the titles every consumer renders the same way (the site as definition
 * lists, `rho doc` and the LSP as the bullets they already render); any
 * other section stays free-form.
 */
export const DOC_FIELD_SECTIONS: readonly string[] = ["Params", "Returns", "Errors", "Panics"];

/** True for a section title the field-list convention names. */
export function isDocFieldSection(title: string): boolean {
  return DOC_FIELD_SECTIONS.includes(title);
}

/** One field line: `- `, then either `name: text` or plain `text`. */
const FIELD_LINE = /^- (.+)$/;

/** The `name:` prefix of a field line's text, when it spells one. */
const FIELD_NAME = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.+)$/;

/**
 * Parse a section body as a field list: every non-blank line is a `- `
 * entry, each either `- name: text` (a named entry — a parameter under
 * `# Params`) or `- text` (a nameless one — a sentence under `# Returns`),
 * and a non-blank line outside that shape continues the entry above it (a
 * wrapped entry keeps the doc run's column discipline); text before the
 * first entry is not a field list. The list comes back in order with blank
 * lines dropped; `undefined` when the body is not a field list, so the
 * consumer can fall back to rendering the body as ordinary prose. A body
 * with no entries at all parses as the empty list, not `undefined`.
 */
export function docFieldsOf(body: string): DocField[] | undefined {
  const fields: DocField[] = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "") continue;
    const entry = FIELD_LINE.exec(line);
    if (entry === null) {
      if (fields.length === 0) return undefined;
      const last = fields[fields.length - 1]!;
      last.text = `${last.text} ${line.trim()}`;
      continue;
    }
    const named = FIELD_NAME.exec(entry[1]!.trim());
    if (named !== null) {
      fields.push({ name: named[1]!, text: named[2]!.trim() });
    } else {
      fields.push({ text: entry[1]!.trim() });
    }
  }
  return fields;
}
