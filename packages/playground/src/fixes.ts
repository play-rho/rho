/**
 * Quick fixes for the playground: the mechanical repairs the language server
 * offers as code actions — the turbofish removal, the close-name rename
 * suggestion, the missing-import insertion (sibling tabs instead of the
 * server's disk walk), and the implement-the-missing-trait-methods action —
 * surfaced as buttons a page can put under a diagnostic, and applied to an
 * editor as one replacement.
 *
 * Framework-free: the DOM here is a plain element tree with no framework
 * assumptions, and the fix computation reads the same analysis the LSP does
 * (through `@play-rho/lsp/analysis`, already a dependency of the language
 * services). The compiler is passed in, like everywhere in this package, so
 * bundling this module pulls none of it along.
 */

import {
  diagnosticToLsp,
  implementMissingMethodsFix,
  importInsertionEdit,
  positionToOffset,
  quickFixesFor,
  type AnalysisDoc,
  type LspDiagnostic,
} from "@play-rho/lsp/analysis";
import type { Editor } from "./cm-editor.js";
import type { CompilerApi } from "./api.js";

/** One replacement over half-open `[start, end)` offsets of the source. */
export interface ServiceFixEdit {
  start: number;
  end: number;
  text: string;
}

/** One applicable fix: a title, its edits over source offsets, its diagnostic. */
export interface ServiceQuickFix {
  title: string;
  /**
   * The replacements, in source order. Most fixes carry one; the
   * missing-import fix carries two — the import line's insertion plus the
   * unknown name spelled through its module (`triple(n)` ->
   * `helper::triple(n)`), since an import alone leaves the name unreachable.
   */
  edits: ServiceFixEdit[];
  /** The diagnostic the fix repairs, at the same offsets (empty for the impl action). */
  diagnostic: { start: number; end: number; message: string };
}

/** A sibling tab the missing-import search may propose: its name and source. */
export interface SiblingSource {
  /** The import path exactly as a tab name spells it (`vec.rho`). */
  path: string;
  source: string;
}

/**
 * The fixes whose diagnostics the `[start, end)` range covers, plus — when
 * the range sits over a trait impl with unimplemented methods — the
 * implement-the-missing-methods action. `siblings` are the project's other
 * files: an unknown name that exactly one of them pub-exports gets the
 * import fix, the playground's side of the server's disk walk.
 */
export function quickFixesOf(
  api: CompilerApi,
  doc: AnalysisDoc,
  start: number,
  end: number,
  siblings: readonly SiblingSource[] = [],
): ServiceQuickFix[] {
  const range = {
    start: offsetToLsp(doc.text, Math.min(start, end)),
    end: offsetToLsp(doc.text, Math.max(start, end)),
  };

  // The diagnostics the range intersects, in the server's coordinates.
  const collected: LspDiagnostic[] = [];
  const seen = new Set<string>();
  for (const diagnostic of doc.diagnostics) {
    const lsp = diagnosticToLsp(doc.text, diagnostic);
    if (lsp.range.start.line > range.end.line || lsp.range.end.line < range.start.line) continue;
    const key = `${lsp.range.start.line}:${lsp.range.start.character}:${lsp.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    collected.push(lsp);
  }

  const fixes: ServiceQuickFix[] = [];
  const implFix = implementMissingMethodsFix(doc, range);
  if (implFix !== null) {
    fixes.push({
      title: `Implement the ${implFix.methods.length} missing ${implFix.traitName} method${implFix.methods.length === 1 ? "" : "s"}`,
      edits: [offsetsOf(doc, implFix.edit)],
      diagnostic: { start: 0, end: 0, message: "" },
    });
  }
  for (const fix of quickFixesFor(doc, collected)) {
    fixes.push({
      title: fix.title,
      edits: [offsetsOf(doc, fix.edit), ...(fix.extraEdits ?? []).map((edit) => offsetsOf(doc, edit))],
      diagnostic: offsetsOfDiagnostic(doc, fix.diagnostic),
    });
  }
  for (const diagnostic of collected) {
    const fix = siblingImportFix(api, doc, diagnostic, siblings);
    if (fix !== null) fixes.push(fix);
  }
  return fixes;
}

/** Apply a fix to the editor as one transaction (the strip's buttons do). */
export function applyQuickFix(editor: Editor, fix: ServiceQuickFix): void {
  const view = editor.view;
  const length = view.state.doc.length;
  const clamp = (value: number): number => Math.max(0, Math.min(value, length));
  view.dispatch({
    changes: fix.edits.map((edit) => ({
      from: clamp(edit.start),
      to: clamp(edit.end),
      insert: edit.text,
    })),
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * The toggle button's label. A page may hand its own wording through
 * `strings`; the default is the compact count form the strip shows —
 * `Fix · 2` — so the fix count is on the button whatever the caller does.
 */
export function fixToggleLabel(
  count: number,
  strings?: { toggle: (count: number) => string },
): string {
  return strings !== undefined ? strings.toggle(count) : `Fix · ${count}`;
}

/**
 * The fixes strip under one diagnostic: a toggle button naming how many
 * fixes exist, expanding into one button per fix that applies it to the
 * editor. Applying a fix removes the strip — the page's diagnostics re-render
 * from the editor change that follows. The buttons come in `fixes` order —
 * `quickFixesOf` puts the implement-the-missing-methods action first.
 */
export function attachFixStrip(
  host: HTMLElement,
  editor: Editor,
  fixes: readonly ServiceQuickFix[],
  strings?: { toggle: (count: number) => string },
): void {
  if (fixes.length === 0) return;
  const box = document.createElement("div");
  box.className = "rho-fixes";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "rho-fixes-toggle";
  toggle.textContent = fixToggleLabel(fixes.length, strings);
  toggle.setAttribute("aria-expanded", "false");
  box.append(toggle);
  toggle.addEventListener("click", () => {
    const open = box.querySelector(".rho-fixes-list");
    if (open !== null) {
      open.remove();
      toggle.setAttribute("aria-expanded", "false");
      return;
    }
    const list = document.createElement("div");
    list.className = "rho-fixes-list";
    for (const fix of fixes) {
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "rho-fix-apply";
      apply.title = fix.title;
      apply.textContent = fix.title;
      apply.addEventListener("click", () => {
        applyQuickFix(editor, fix);
        box.remove();
      });
      list.append(apply);
    }
    box.append(list);
    toggle.setAttribute("aria-expanded", "true");
  });
  host.append(box);
}

/** The import insertion for an unknown name exactly one sibling pub-exports. */
function siblingImportFix(
  api: CompilerApi,
  doc: AnalysisDoc,
  diagnostic: LspDiagnostic,
  siblings: readonly SiblingSource[],
): ServiceQuickFix | null {
  const match = /^undefined (?:variable|function) '([^']+)'$/.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = doc.tokens.find(
    (candidate) => candidate.kind === "Ident" && candidate.span.start <= start && start <= candidate.span.end,
  );
  if (token === undefined || token.text !== name) return null;
  const alreadyImported = new Set(
    doc.module.items
      .filter((item) => item.kind === "ImportDecl")
      .map((item) => (item as { path: string }).path),
  );
  const exporters = siblings.filter(
    (sibling) => !alreadyImported.has(sibling.path) && exportsName(api, sibling.source, name),
  );
  if (exporters.length !== 1) return null;
  const path = exporters[0]!.path;
  const stem = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const module = stem.endsWith(".rho") ? stem.slice(0, -".rho".length) : stem;
  return {
    title: `Import "${path}"`,
    edits: [
      offsetsOf(doc, importInsertionEdit(doc, path)),
      // The use site spelled the way rho resolves imports: through the module.
      { start: token.span.start, end: token.span.end, text: `${module}::${token.text}` },
    ],
    diagnostic: offsetsOfDiagnostic(doc, diagnostic),
  };
}

/** Whether `source` pub-declares `name` (a fn, struct, enum or trait). */
function exportsName(api: CompilerApi, source: string, name: string): boolean {
  try {
    const module = api.parse(source).module;
    for (const item of module.items) {
      if (
        (item.kind === "FnDecl" ||
          item.kind === "StructDecl" ||
          item.kind === "EnumDecl" ||
          item.kind === "TraitDecl") &&
        item.isPub &&
        item.name === name
      ) {
        return true;
      }
    }
  } catch {
    // An unparseable sibling exports nothing.
  }
  return false;
}

/** An LSP text edit over spans, as source offsets for the editor. */
function offsetsOf(
  doc: AnalysisDoc,
  edit: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string },
): { start: number; end: number; text: string } {
  return {
    start: positionToOffset(doc.text, edit.range.start),
    end: positionToOffset(doc.text, edit.range.end),
    text: edit.newText,
  };
}

/** An LSP diagnostic's range, as source offsets. */
function offsetsOfDiagnostic(
  doc: AnalysisDoc,
  diagnostic: LspDiagnostic,
): { start: number; end: number; message: string } {
  return {
    start: positionToOffset(doc.text, diagnostic.range.start),
    end: positionToOffset(doc.text, diagnostic.range.end),
    message: diagnostic.message,
  };
}

/** The LSP position at a source offset. */
function offsetToLsp(text: string, offset: number): { line: number; character: number } {
  const line = text.slice(0, offset).split("\n").length - 1;
  const character = offset - (text.lastIndexOf("\n", offset - 1) + 1);
  return { line, character };
}
