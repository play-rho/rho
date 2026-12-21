/**
 * @play-rho/prettier-plugin-rho — rho formatting through prettier.
 *
 * A thin client, never a second formatter. The plugin is one parser/printer
 * pair around the compiler's canonical formatter: the parser runs
 * `@play-rho/compiler`'s `formatResult` and attaches the canonical text to a
 * single document node, and the printer emits exactly that text. There is no
 * rho AST for prettier to walk, no rho layout decision of its own, and no
 * option to bend — every byte the plugin answers is `rho fmt`'s output, byte
 * for byte (the parity contract, pinned by this package's tests over the
 * examples and the std), and formatting it again changes nothing (the
 * fixpoint contract, the same test corpus).
 *
 * The unplacedComments law holds at this boundary as it does for `rho fmt`:
 * when the program does not parse, or holds a comment the printer cannot
 * place without moving it, `formatResult` returns the source untouched and
 * the plugin answers exactly that text — the file comes back as it arrived,
 * and no comment is ever dropped. Prettier sees an unchanged file, the same
 * verdict `rho fmt --check` prints.
 *
 * Install it next to prettier and prettier picks the plugin up for `.rho`
 * files — by name in a config:
 *
 *   // .prettierrc
 *   { "plugins": ["@play-rho/prettier-plugin-rho"] }
 *
 * or through the plugin object itself:
 *
 *   import rho from "@play-rho/prettier-plugin-rho";
 *   await prettier.format(source, { parser: "rho", plugins: [rho] });
 *
 * The canonical layout is the whole truth for a `.rho` file: prettier's
 * presentation options (`printWidth`, `tabWidth`, `semi`, ...) get no vote,
 * because the formatter's own width (100 columns) and shape are fixed. The
 * plugin declares the `rho` language id, so a prettier-based editor setup
 * formats `.rho` files — and answers the same bytes the rho VS Code
 * extension's formatter answers (both call the same `formatResult`).
 */

import { formatResult } from "@play-rho/compiler";
import type { AstPath, Parser, Plugin, Printer, SupportLanguage } from "prettier";

/**
 * The one node the parser produces: the whole module, with its text —
 * canonical or, when the formatter refuses, exactly the input — attached.
 * `start`/`end` span the document so prettier's cursor and range plumbing
 * has real positions to work with.
 */
interface RhoDocument {
  type: "rho-document";
  text: string;
  start: number;
  end: number;
}

/** The languages prettier learns when the plugin loads. */
const languages: SupportLanguage[] = [
  {
    name: "rho",
    parsers: ["rho"],
    extensions: [".rho"],
    vscodeLanguageIds: ["rho"],
  },
];

/**
 * The parser: `formatResult` is the whole implementation. On a parse error
 * or an unplaceable comment it refuses by returning the input untouched —
 * the plugin restates the law at its own boundary (`refused` hands back
 * `text`, not `result.text`) so no drift upstream can ever widen into a
 * dropped comment here.
 */
function parse(text: string): RhoDocument {
  const result = formatResult(text);
  const refused = result.diagnostics.length > 0 || result.unplacedComments > 0;
  const output = refused ? text : result.text;
  return { type: "rho-document", text: output, start: 0, end: text.length };
}

/** The node's own span: the whole document, for prettier's offset mapping. */
function locStart(node: RhoDocument): number {
  return node.start;
}

function locEnd(node: RhoDocument): number {
  return node.end;
}

const parsers = {
  rho: {
    astFormat: "rho",
    parse,
    locStart,
    locEnd,
  } satisfies Parser<RhoDocument>,
};

/** The printer: emit the text the parser attached. Nothing else to say. */
function print(path: AstPath<RhoDocument>): string {
  const node = path.node;
  if (node.type !== "rho-document") {
    throw new Error(`the rho printer prints whole documents, got ${node.type}`);
  }
  return node.text;
}

const printers = {
  rho: {
    print,
  } satisfies Printer<RhoDocument>,
};

/** The plugin object: what `plugins` accepts, in every spelling prettier has. */
const rhoPrettierPlugin: Plugin<RhoDocument> = { languages, parsers, printers };

export default rhoPrettierPlugin;
export { rhoPrettierPlugin };
