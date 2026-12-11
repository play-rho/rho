/**
 * A CodeMirror 6 editor for rho source: the editor behind the playground,
 * replacing the older textarea-over-backdrop pair. Line numbers, an active
 * line, history, bracket matching and auto-indent come with CodeMirror;
 * syntax coloring is driven by the compiler's own lexer (see `setHighlighter`
 * and `tokenSpansOf`), so the editor colors exactly what the language is.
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
} from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { closeBrackets, closeCompletion, startCompletion } from "@codemirror/autocomplete";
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
      indentOnInput(),
      indentUnit.of("  "),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightExtension,
      languageCompartment.of([]),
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

    destroy() {
      view.destroy();
    },
  };

  return editor;
}
