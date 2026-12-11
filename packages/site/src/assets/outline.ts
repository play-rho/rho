/**
 * The playground's document outline: the declarations of the program in the
 * editor — functions, structs, enums, traits and impl blocks, with their
 * members — listed in the panel beside the editor. The entries come from
 * `documentSymbols` on the language service, so they are read off the same
 * analysis pass the page's keystroke check runs: no extra pass per keystroke.
 *
 * Clicking an entry selects the declaration's name in the editor (the
 * textarea's caret lands on its line), and the entry whose declaration
 * contains the caret is highlighted as the visitor moves through the code.
 */

import type { Editor, LanguageService, ServiceSymbol } from "@play-rho/playground";

export interface OutlineUi {
  /** Rebuild the outline from `source`, the editor's current text. */
  update(source: string): void;
}

/** Short chip shown before a symbol's name, as in the completion popup. */
const KIND_CHIPS: Record<ServiceSymbol["kind"], string> = {
  function: "fn",
  method: "mth",
  struct: "str",
  enum: "enm",
  trait: "trt",
  impl: "imp",
  field: "fld",
  enumMember: "enu",
};

/** One entry of the current outline: a symbol and the row that shows it. */
interface Entry {
  symbol: ServiceSymbol;
  el: HTMLButtonElement;
}

/**
 * Fill the outline panel (the `#outline` element under the panel's label)
 * from the editor's text. `editor` carries the click navigation, so a click
 * selects and scrolls exactly like a jump from the diagnostics list.
 */
export function attachOutlineUi(
  body: HTMLElement,
  textarea: HTMLTextAreaElement,
  service: LanguageService,
  editor: Editor,
): OutlineUi {
  /** The entries of the current outline, flat and in display order. */
  let entries: Entry[] = [];
  /** The row highlighted as the symbol under the caret, if there is one. */
  let current: HTMLButtonElement | undefined;

  /** Highlight the innermost entry whose declaration contains the caret. */
  const syncCurrent = (): void => {
    if (document.activeElement !== textarea) return;
    const caret = textarea.selectionStart;
    let found: Entry | undefined;
    for (const entry of entries) {
      const { start, end } = entry.symbol;
      if (caret < start || caret > end) continue;
      if (found === undefined || end - start < found.symbol.end - found.symbol.start) {
        found = entry;
      }
    }
    if (found?.el === current) return;
    if (current !== undefined) {
      current.classList.remove("is-current");
      current.removeAttribute("aria-current");
    }
    current = found?.el;
    if (current !== undefined) {
      current.classList.add("is-current");
      current.setAttribute("aria-current", "true");
      // Keep the highlighted row inside the panel without scrolling anything
      // else: only the panel's own scroll position moves.
      const box = body.getBoundingClientRect();
      const row = current.getBoundingClientRect();
      if (row.top < box.top) body.scrollTop -= box.top - row.top;
      else if (row.bottom > box.bottom) body.scrollTop += row.bottom - box.bottom;
    }
  };

  // The caret's moves arrive as selectionchange events; everything else
  // (typing, clicks) keeps the textarea as the active element anyway.
  document.addEventListener("selectionchange", syncCurrent);

  const buildEntry = (symbol: ServiceSymbol, list: Entry[]): HTMLLIElement => {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "outline-item";
    if (symbol.detail !== undefined) button.title = symbol.detail;
    const chip = document.createElement("span");
    chip.className = `completion-kind is-${symbol.kind}`;
    chip.textContent = KIND_CHIPS[symbol.kind];
    const name = document.createElement("span");
    name.className = "outline-name";
    name.textContent = symbol.name;
    button.append(chip, name);
    button.addEventListener("click", () => {
      editor.revealRange(symbol.nameStart, symbol.nameEnd);
    });
    row.append(button);
    list.push({ symbol, el: button });
    if (symbol.children !== undefined && symbol.children.length > 0) {
      const nested = document.createElement("ul");
      for (const child of symbol.children) nested.append(buildEntry(child, list));
      row.append(nested);
    }
    return row;
  };

  const update = (source: string): void => {
    current = undefined;
    let symbols: ServiceSymbol[];
    try {
      symbols = service.documentSymbols(source);
    } catch {
      symbols = [];
    }
    entries = [];
    if (symbols.length === 0) {
      const empty = document.createElement("p");
      empty.className = "outline-empty";
      empty.textContent = "No declarations.";
      body.replaceChildren(empty);
      return;
    }
    const root = document.createElement("ul");
    for (const symbol of symbols) root.append(buildEntry(symbol, entries));
    body.replaceChildren(root);
    syncCurrent();
  };

  return { update };
}
