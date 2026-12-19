/**
 * A CodeMirror 6 editor for rho source: the editor behind the playground,
 * replacing the older textarea-over-backdrop pair. Line numbers, an active
 * line, history and bracket matching come with CodeMirror; the indentation
 * follows rho's own bracket rule (see `./indent.ts`); syntax coloring is
 * driven by the compiler's own lexer (see `setHighlighter` and
 * `tokenSpansOf`), so the editor colors exactly what the language is.
 *
 * The extensions that need the language services (completions, hover,
 * occurrence marks) are added later, when the compiler has loaded, through
 * `addExtensions` — the editor is usable from the first paint.
 *
 * All offsets are code-unit offsets into the document, the same currency the
 * rest of this package (diagnostics, completions, rename edits) speaks, so
 * no mapping is needed on either side.
 */

import {
  Decoration,
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type DecorationSet,
} from "@codemirror/view";
import {
  Compartment,
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type Transaction,
  TransactionSpec,
} from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  getIndentation,
  IndentContext,
  indentService,
  indentString,
  indentUnit,
} from "@codemirror/language";
import { closeBrackets, closeCompletion, startCompletion } from "@codemirror/autocomplete";
import { indentColumn } from "./indent.js";
import type { TokenSpan } from "./highlight.js";

/** The editor surface the playground pages program against. */
export interface Editor {
  /** Show `source` in the editor, with the caret at the top. */
  setText(source: string): void;
  getText(): string;
  /** The caret, as a half-open `[start, end)` range. */
  selection(): { start: number; end: number };
  /** Move the caret to a half-open range, bringing it into view. */
  setSelection(start: number, end: number, options?: { focus?: boolean }): void;
  /**
   * Select the half-open `[start, end)` range, scroll it to the middle and
   * focus the editor — the jump a click on a diagnostic or an outline entry
   * makes.
   */
  revealRange(start: number, end: number): void;
  /**
   * Wear a one-beat highlight over the half-open `[start, end)` range: the
   * "here" wash that follows a jump from the Problems list (a row's click,
   * or the F8 walk). The mark fades through a CSS animation and the editor
   * removes it; a second call replaces the first pulse.
   */
  pulseRange(start: number, end: number): void;
  focus(): void;
  /**
   * Insert `text` at the caret as a real user-typing transaction, so the
   * editor's own reactions (auto-indent, the completion popup) fire exactly
   * as they do for a keystroke.
   */
  type(text: string): void;
  /** Open the completion popup at the caret (the Ctrl+Space flow). */
  openCompletions(): void;
  /** Close the completion popup if it is open. */
  closeCompletions(): void;
  /** The viewport point of a document offset, or undefined when off-screen. */
  coordsAtPos(pos: number): { left: number; top: number; bottom: number } | undefined;
  /** Listen for document changes. Returns an unsubscribe function. */
  onDocChange(listener: () => void): () => void;
  /** Listen for caret moves (typing moves the caret too). Returns unsubscribe. */
  onCaretMove(listener: () => void): () => void;
  /**
   * Add extensions after construction (the language services need the
   * compiler, which loads after the editor exists). A second call replaces
   * the first batch, not the editor's own extensions.
   */
  addExtensions(extensions: Extension[]): void;
  /**
   * Switch on syntax coloring: `spans` maps a source text to the compiler's
   * token spans. Called once the compiler has loaded; called again to swap
   * (or with undefined to switch off).
   */
  setHighlighter(spans: ((source: string) => TokenSpan[]) | undefined): void;
  /**
   * Toggle soft line wrapping (long lines fold instead of scrolling
   * sideways). Off by default, the way a code editor starts; the state
   * lives in the page that owns the editor.
   */
  setWrap(wrap: boolean): void;
  /** The underlying view, for extensions built outside this module. */
  view: EditorView;
  destroy(): void;
}

export interface CodeMirrorEditorOptions {
  /** The initial document. */
  doc?: string;
  /** Accessible name of the editor's content element. */
  ariaLabel?: string;
}

/** Force the highlight field to re-derive its decorations from the getter. */
const RefreshHighlight = StateEffect.define<null>();

/** Show the pulse mark over a range (null clears it). */
const PulseRange = StateEffect.define<{ from: number; to: number } | null>();

/**
 * The pulse's decoration set: at most one marked range, carrying the
 * `rho-pulse` class a stylesheet animates. Kept in a field so the mark
 * survives the ordinary transactions (a caret move) until its effect
 * clears it.
 */
const pulseField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(PulseRange)) {
        const range = effect.value;
        next =
          range === null || range.to <= range.from
            ? Decoration.none
            : Decoration.set([
                Decoration.mark({ class: "rho-pulse" }).range(range.from, range.to),
              ]);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** A cursor between two brackets that close each other, as after typing the opening one. */
const BRACKET_PAIR = /\(\)|\[\]|\{\}/;

/**
 * The indentation of the line at `pos`, by rho's bracket rule. CodeMirror asks
 * for it when Enter is pressed, when a line is re-indented and from
 * `indentOnCloser` below; the calls differ only in where the simulated line
 * break — the cursor of the key press — sits on the line, if at all.
 */
function rhoIndent(context: IndentContext, pos: number): number {
  const doc = context.state.doc;
  const line = doc.lineAt(pos);
  const breakAt = context.simulatedBreak;
  // Enter between a just-opened bracket pair gives the closing bracket a
  // line of its own; the indentation wanted is the one between them, so the
  // closing bracket after the cursor is not looked at.
  const splitting =
    breakAt !== null &&
    breakAt > line.from &&
    BRACKET_PAIR.test(doc.sliceString(breakAt - 1, breakAt + 1));
  const before = breakAt === null ? "" : line.text.slice(0, breakAt - line.from);
  const after = splitting ? "" : line.text.slice((breakAt ?? line.from) - line.from);
  const above: string[] = [];
  const aboveIndented: number[] = [];
  for (let number = 1; number < line.number; number++) {
    const entry = doc.line(number);
    above.push(entry.text);
    // The column the editor reports for the line, which differs from the
    // text's while a block is being re-indented top down.
    aboveIndented.push(context.lineIndent(entry.from));
  }
  return indentColumn({
    above,
    aboveIndented,
    before,
    after,
    unit: context.unit,
    tabSize: context.state.tabSize,
  });
}

/**
 * Re-indent a line when a closing bracket typed at its start completes it:
 * the bracket lines up with the line that opened it, whatever indentation
 * Enter had left on the line before. CodeMirror's own `indentOnInput` does
 * this from a language's data, and the playground has no `Language` to
 * provide any.
 */
function indentOnCloser(): Extension {
  return EditorState.transactionFilter.of((tr: Transaction): TransactionSpec | readonly TransactionSpec[] => {
    if (!tr.isUserEvent("input.type") && !tr.isUserEvent("input.complete")) return tr;
    const { state } = tr;
    const { doc } = state;
    const { head } = state.selection.main;
    const line = doc.lineAt(head);
    // Only a bracket that is the first thing on its line moves it.
    if (!/^\s*[\])}]$/.test(doc.sliceString(line.from, head))) return tr;
    const indent = getIndentation(state, line.from);
    if (indent === null) return tr;
    const current = /^\s*/.exec(line.text)![0];
    const wanted = indentString(state, indent);
    if (current === wanted) return tr;
    return [
      tr,
      {
        changes: { from: line.from, to: line.from + current.length, insert: wanted },
        sequential: true,
      },
    ];
  });
}
/**
 * Build the extension that colors the document from the compiler's token
 * spans. The getter lives in the closure and is filled in later; until then
 * the editor shows plain text.
 */
function lexerHighlightExtension(
  getSpans: () => ((source: string) => TokenSpan[]) | undefined,
): Extension {
  const decorationsOf = (state: EditorState): DecorationSet => {
    const spanner = getSpans();
    if (spanner === undefined) return Decoration.none;
    const spans = spanner(state.doc.toString());
    const doc = state.doc;
    const builder = new RangeSetBuilder<Decoration>();
    for (const span of spans) {
      if (span.cls === undefined) continue;
      const from = Math.min(span.start, doc.length);
      const to = Math.min(Math.max(span.end, from), doc.length);
      if (to > from) builder.add(from, to, Decoration.mark({ class: `tok-${span.cls}` }));
    }
    return builder.finish();
  };

  const field = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      if (tr.effects.some((effect) => effect.is(RefreshHighlight))) return decorationsOf(tr.state);
      if (tr.docChanged) return decorationsOf(tr.state);
      return value.map(tr.changes);
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  return field;
}

export function attachCodeMirrorEditor(
  host: HTMLElement,
  options: CodeMirrorEditorOptions = {},
): Editor {
  // The lexer highlighter is wired in later, via `setHighlighter`.
  let spanner: ((source: string) => TokenSpan[]) | undefined;
  const highlightExtension = lexerHighlightExtension(() => spanner);

  // Extensions that arrive after construction (completions, hover, …) go
  // through this compartment; `addExtensions` reconfigures it.
  const languageCompartment = new Compartment();
  // The soft-wrap toggle rides its own compartment, so flipping the page's
  // wrap setting never touches the language services.
  const wrapCompartment = new Compartment();

  const docChangeListeners = new Set<() => void>();
  const caretMoveListeners = new Set<() => void>();

  const view = new EditorView({
    doc: options.doc ?? "",
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentService.of(rhoIndent),
      indentOnCloser(),
      indentUnit.of("  "),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightExtension,
      pulseField,
      languageCompartment.of([]),
      wrapCompartment.of([]),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.contentAttributes.of({
        "aria-label": options.ariaLabel ?? "Code editor",
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          for (const listener of docChangeListeners) listener();
        }
        if (update.selectionSet || update.docChanged) {
          for (const listener of caretMoveListeners) listener();
        }
      }),
    ],
    parent: host,
  });

  const clamp = (value: number): number => Math.max(0, Math.min(value, view.state.doc.length));

  /** The pending pulse-clear timer, so a second pulse replaces the first. */
  let pulseTimer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  const editor: Editor = {
    view,

    setText(source) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: source },
        selection: { anchor: 0 },
      });
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
    },

    getText() {
      return view.state.doc.toString();
    },

    selection() {
      const main = view.state.selection.main;
      return { start: main.from, end: main.to };
    },

    setSelection(start, end, options = {}) {
      const from = clamp(Math.min(start, end));
      const to = clamp(Math.max(start, end));
      // Focus first: listeners of the selection change below may need to know
      // the editor has the focus (the occurrence marks and the outline do).
      if (options.focus !== false) view.focus();
      view.dispatch({ selection: EditorSelection.range(from, to), scrollIntoView: true });
    },

    revealRange(start, end) {
      const from = clamp(Math.min(start, end));
      const to = clamp(Math.max(start, end));
      view.focus();
      view.dispatch({
        selection: EditorSelection.range(from, to),
        effects: EditorView.scrollIntoView(EditorSelection.range(from, to), { y: "center" }),
      });
    },

    pulseRange(start, end) {
      const from = clamp(Math.min(start, end));
      const to = clamp(Math.max(start, end));
      if (pulseTimer !== undefined) clearTimeout(pulseTimer);
      view.dispatch({ effects: PulseRange.of({ from, to }) });
      // The stylesheet fades the wash over ~0.9s; the mark then goes (a
      // decoration is never removed mid-animation, so nothing flickers).
      pulseTimer = setTimeout(() => {
        pulseTimer = undefined;
        if (!destroyed) view.dispatch({ effects: PulseRange.of(null) });
      }, 1000);
    },

    focus() {
      view.focus();
    },

    type(text) {
      const main = view.state.selection.main;
      view.dispatch({
        changes: { from: main.from, to: main.to, insert: text },
        selection: { anchor: main.from + text.length },
        userEvent: "input.type",
        scrollIntoView: true,
      });
    },

    openCompletions() {
      startCompletion(view);
    },

    closeCompletions() {
      closeCompletion(view);
    },

    coordsAtPos(pos) {
      return view.coordsAtPos(clamp(pos)) ?? undefined;
    },

    onDocChange(listener) {
      docChangeListeners.add(listener);
      return () => docChangeListeners.delete(listener);
    },

    onCaretMove(listener) {
      caretMoveListeners.add(listener);
      return () => caretMoveListeners.delete(listener);
    },

    addExtensions(extensions) {
      view.dispatch({ effects: languageCompartment.reconfigure(extensions) });
    },

    setHighlighter(next) {
      spanner = next;
      view.dispatch({ effects: RefreshHighlight.of(null) });
    },

    setWrap(wrap) {
      view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) });
    },

    destroy() {
      destroyed = true;
      if (pulseTimer !== undefined) clearTimeout(pulseTimer);
      view.destroy();
    },
  };

  return editor;
}
