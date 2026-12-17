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
