import { escapeHtml } from "./highlight.js";

export interface Editor {
  /** Show `source` in the editor. */
  setText(source: string): void;
  getText(): string;
  /** Select the half-open `[start, end)` range and bring it into view. */
  revealRange(start: number, end: number): void;
  /** Switch coloring on once the compiler, and with it the lexer, has loaded. */
  setHighlighter(highlighter: (source: string) => string): void;
}

/**
 * Turn a transparent `<textarea>` laid over a `<pre><code>` pair into a small
 * syntax-highlighted editor. The textarea owns the text, the caret and the
 * keyboard; the element behind it shows the same text, colored. Both must
 * share font metrics and padding, which is the stylesheet's job (`.editor`).
 */
export function attachEditor(textarea: HTMLTextAreaElement, backdrop: HTMLElement): Editor {
  const code = backdrop.querySelector("code");
  if (code === null) {
    throw new Error("attachEditor: the backdrop must contain a <code> element");
  }

  let highlighter = (source: string) => escapeHtml(source);

  const syncScroll = (): void => {
    backdrop.scrollTop = textarea.scrollTop;
    backdrop.scrollLeft = textarea.scrollLeft;
  };

  const render = (): void => {
    // The trailing newline gives an empty last line its height, as in the textarea.
    code.innerHTML = `${highlighter(textarea.value)}\n`;
    syncScroll();
  };

  const replaceSelection = (text: string): void => {
    textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, "end");
    textarea.dispatchEvent(new Event("input"));
  };

  textarea.addEventListener("input", render);
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      replaceSelection("  ");
    } else if (event.key === "Enter") {
      // New line with the current line's indentation, one level deeper after `{`.
      event.preventDefault();
      const lineStart = textarea.value.lastIndexOf("\n", textarea.selectionStart - 1) + 1;
      const before = textarea.value.slice(lineStart, textarea.selectionStart);
      const indent = /^[ \t]*/.exec(before)?.[0] ?? "";
      const deeper = /[{[]\s*$/.test(before) ? "  " : "";
      replaceSelection(`\n${indent}${deeper}`);
    }
  });

  render();

  return {
    setText(source) {
      textarea.value = source;
      textarea.scrollTop = 0;
      textarea.scrollLeft = 0;
      render();
    },
    getText() {
      return textarea.value;
    },
    revealRange(start, end) {
      textarea.focus();
      textarea.setSelectionRange(start, end);
      const style = getComputedStyle(textarea);
      const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
      const line = textarea.value.slice(0, start).split("\n").length - 1;
      textarea.scrollTop = Math.max(0, line * lineHeight - textarea.clientHeight / 2);
      syncScroll();
    },
    setHighlighter(next) {
      highlighter = next;
      render();
    },
  };
}
