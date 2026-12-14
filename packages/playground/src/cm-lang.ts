/**
 * CodeMirror extensions built on the playground's language services: the
 * auto-triggered completion source, the hover tooltip and the soft highlight
 * of the caret symbol's occurrences. All of them read from `LanguageService`,
 * which caches one analysis pass per source text — the same pass the page's
 * keystroke check runs — so none of these re-analyze on their own.
 */

import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  snippet,
} from "@codemirror/autocomplete";
import {
  Decoration,
  EditorView,
  hoverTooltip,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import type { LanguageService, ServiceCompletionKind } from "./lang.js";

/**
 * The service's completion kinds, as CodeMirror type names. The popup's icons
 * are styled from these (`cm-completionIcon-*`), with the same palette the
 * rest of the site's language UI uses.
 */
const CM_TYPE: Record<ServiceCompletionKind, string> = {
  keyword: "keyword",
  function: "function",
  method: "method",
  constructor: "method",
  variable: "variable",
  field: "property",
  struct: "class",
  enum: "enum",
  enumMember: "constant",
  type: "type",
  trait: "interface",
  snippet: "text",
};

/**
 * The LSP snippet tab stops (`$1`, `$2`, `$0`) as CodeMirror spellings
 * (`${1}`, …), which `snippet` parses into selectable fields.
 */
function toCmSnippetTemplate(lspSnippet: string, indent: string): string {
  return lspSnippet
    .replace(/(?<!\\)\$(\d+)/g, (_match, digits: string) => `\${${digits}}`)
    .replaceAll("\n", `\n${indent}`);
}

function toCmCompletion(item: {
  label: string;
  detail?: string;
  kind?: ServiceCompletionKind;
  apply?: string;
  snippet?: string;
  filterText?: string;
}): Completion {
  // CodeMirror matches what is typed against `label` and inserts it, so an
  // item picked by one word and spelling another (`dyn Payable`, picked by
  // typing `Payable`) carries the typed word as its label, shows the other
  // and inserts it.
  const completion: Completion = { label: item.filterText ?? item.label };
  if (item.filterText !== undefined) completion.displayLabel = item.label;
  if (item.kind !== undefined) completion.type = CM_TYPE[item.kind];
  if (item.detail !== undefined) completion.detail = item.detail;
  if (item.snippet !== undefined) {
    // A snippet template expands into a whole form with tab stops (the
    // whole-form keywords, the trait-method stubs, the struct literal). The
    // template's own indent is relative to the cursor's line, the way the
    // language server means it — so a `fn` picked inside a nested block
    // still leaves its closing brace on the block's own column. A template
    // that starts on its own line (the trait-method stubs, offered right
    // after the impl body's `{`) keeps that newline only when the caret's
    // line already has content; on a fresh line it would only add a blank.
    // And picked mid-line, its lines sit one step in from the caret's line —
    // the stub belongs to the body the `{` opens, not to the header's own
    // column.
    completion.apply = (view, completion, from, to) => {
      const lspSnippet = item.snippet!;
      const line = view.state.doc.lineAt(from);
      const before = line.text.slice(0, from - line.from);
      const freshLine = before.trim() === "";
      const startsOwnLine = lspSnippet.startsWith("\n");
      const template = startsOwnLine && freshLine ? lspSnippet.slice(1) : lspSnippet;
      const indent =
        startsOwnLine && !freshLine ? `${/^\s*/.exec(before)![0] ?? ""}  ` : (/^\s*/.exec(before)![0] ?? "");
      snippet(toCmSnippetTemplate(template, indent))(view, completion, from, to);
    };
  } else if (item.apply !== undefined) {
    completion.apply = item.apply;
  }
  return completion;
}

/** The identifier prefix ending at `pos`, or undefined when there is none. */
function wordBefore(context: CompletionContext): { from: number; text: string } | undefined {
  return context.matchBefore(/[A-Za-z0-9_$]+/) ?? undefined;
}

/**
 * The completion source. The service answers for the position — including
 * member completions after `.` and enum variants after `::` — and CodeMirror
 * filters the result against the identifier being typed. The popup is
 * auto-triggered by typing (`autocompletion`'s default behavior); this source
 * only has to answer when asked.
 */
export function rhoCompletionSource(service: LanguageService): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const state = context.state;
    const doc = state.doc;
    const line = doc.lineAt(context.pos);
    const col = context.pos - line.from + 1;
    let items: ReturnType<LanguageService["completions"]>;
    try {
      items = service.completions(doc.toString(), line.number, col);
    } catch {
      return null;
    }
    if (items.length === 0) return null;
    const word = wordBefore(context);
    const from = word?.from ?? context.pos;
    // Empty labels would confuse the popup; the service never makes them.
    const options = items
      .filter((item) => item.label !== "")
      .map(toCmCompletion);
    if (options.length === 0) return null;
    return {
      from,
      options,
      // Re-answer only while the typed text stays a plain identifier: the
      // position's completions change across `.`, `::` and string contexts.
      validFor: /^[A-Za-z0-9_$]*$/,
    };
  };
}

/**
 * The hover tooltip: the signature (and, when the analysis has one, the short
 * description) of the symbol under the mouse, above the symbol and styled by
 * the site's `.cm-tooltip` rules.
 */
export function rhoHoverTooltip(service: LanguageService): Extension {
  return hoverTooltip(
    (view, pos) => {
      const doc = view.state.doc;
      const line = doc.lineAt(pos);
      let hover: ReturnType<LanguageService["hover"]>;
      try {
        hover = service.hover(doc.toString(), line.number, pos - line.from + 1);
      } catch {
        return null;
      }
      if (hover === undefined) return null;
      const contents = hover.contents;
      const firstBreak = contents.indexOf("\n");
      const signature = firstBreak === -1 ? contents : contents.slice(0, firstBreak);
      const docText = firstBreak === -1 ? "" : contents.slice(firstBreak + 1).trim();
      return {
        pos: hover.range?.start ?? pos,
        end: hover.range?.end ?? pos,
        above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "rho-hover";
          const sig = document.createElement("code");
          sig.className = "rho-hover-sig";
          sig.textContent = signature;
          dom.append(sig);
          if (docText !== "") {
            const more = document.createElement("span");
            more.className = "rho-hover-doc";
            more.textContent = docText;
            dom.append(more);
          }
          return { dom };
        },
      };
    },
    { hoverTime: 250 },
  );
}

/** How long after a caret move the occurrence marks are recomputed. */
const OCCURRENCE_DELAY_MS = 180;

/**
 * Soft background marks on every occurrence of the symbol under the caret,
 * the way VS Code highlights a variable. A caret on whitespace, a keyword or
 * a string resolves to nothing and leaves the document unmarked. Marks are
 * only shown while the editor holds the focus, like the service-based
 * outline's current entry.
 */
export function rhoOccurrences(service: LanguageService, delayMs = OCCURRENCE_DELAY_MS): Extension {
  const SetMarks = StateEffect.define<DecorationSet>();

  const marksField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(SetMarks)) return effect.value;
      }
      return value.map(tr.changes);
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  const computeMarks = (state: EditorState): DecorationSet => {
    const doc = state.doc;
    const caret = state.selection.main.head;
    const line = doc.lineAt(caret);
    let highlights: ReturnType<LanguageService["documentHighlights"]>;
    try {
      highlights = service.documentHighlights(doc.toString(), line.number, caret - line.from + 1);
    } catch {
      return Decoration.none;
    }
    const builder = new RangeSetBuilder<Decoration>();
    for (const highlight of highlights) {
      const from = Math.min(highlight.start, doc.length);
      const to = Math.min(Math.max(highlight.end, from), doc.length);
      if (to > from) builder.add(from, to, Decoration.mark({ class: "rho-occ" }));
    }
    return builder.finish();
  };

  const scheduler = ViewPlugin.fromClass(
    class {
      timer: number | undefined;

      constructor(private readonly view: EditorView) {
        this.schedule();
      }

      update(update: ViewUpdate) {
        if (update.selectionSet || update.docChanged) this.schedule();
      }

      schedule(): void {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
          if (!this.view.hasFocus) return;
          this.view.dispatch({ effects: SetMarks.of(computeMarks(this.view.state)) });
        }, delayMs);
      }

      destroy(): void {
        window.clearTimeout(this.timer);
      }
    },
  );

  return [marksField, scheduler];
}
