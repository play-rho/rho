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
   * `helper.triple(n)`), since an import alone leaves the name unreachable.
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

/** One shown diagnostic a page may hand in beside the analysis' own. */
export interface ShownDiagnostic {
  /** Offsets of the whole diagnostic over the same source text. */
  start: number;
  end: number;
  message: string;
}

/**
 * The fixes whose diagnostics the `[start, end)` range covers, plus — when
 * the range sits over a trait impl with unimplemented methods — the
 * implement-the-missing-methods action. `siblings` are the project's other
 * files: an unknown name that exactly one of them pub-exports gets the
 * import fix, the playground's side of the server's disk walk. `stdUnits`,
 * when given, are the builtin std unit stems the page ships: a module name
 * that fails to resolve (an unknown `json.` qualifier, an unresolved
 * `import "json";`) gets the `import "std/json";` fix — the server's std
 * tier, playground edition. `shown` carries the diagnostics the page is
 * displaying when they come from the project check the run path uses (an
 * unresolved import only ever appears there): they join the analysis' own
 * so a fix exists for every shown line.
 */
export function quickFixesOf(
  api: CompilerApi,
  doc: AnalysisDoc,
  start: number,
  end: number,
  siblings: readonly SiblingSource[] = [],
  stdUnits: readonly string[] = [],
  shown: readonly ShownDiagnostic[] = [],
): ServiceQuickFix[] {
  const range = {
    start: offsetToLsp(doc.text, Math.min(start, end)),
    end: offsetToLsp(doc.text, Math.max(start, end)),
  };

  // The diagnostics the range intersects, in the server's coordinates.
  const collected: LspDiagnostic[] = [];
  const seen = new Set<string>();
  const consider = (lsp: LspDiagnostic): void => {
    if (lsp.range.start.line > range.end.line || lsp.range.end.line < range.start.line) return;
    const key = `${lsp.range.start.line}:${lsp.range.start.character}:${lsp.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(lsp);
  };
  for (const diagnostic of doc.diagnostics) {
    consider(diagnosticToLsp(doc.text, diagnostic));
  }
  for (const diagnostic of shown) {
    consider({
      range: {
        start: offsetToLsp(doc.text, Math.min(diagnostic.start, diagnostic.end)),
        end: offsetToLsp(doc.text, Math.max(diagnostic.start, diagnostic.end)),
      },
      severity: 1,
      message: diagnostic.message,
    });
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
    const moduleFix = moduleImportFix(doc, diagnostic, siblings, stdUnits);
    if (moduleFix !== null) fixes.push(moduleFix);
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
    (sibling) =>
      !alreadyImported.has(modulePathOf(sibling.path)) && exportsName(api, sibling.source, name),
  );
  if (exporters.length !== 1) return null;
  const path = modulePathOf(exporters[0]!.path);
  const module = stemOfPath(path);
  return {
    title: `Import "${path}"`,
    edits: [
      offsetsOf(doc, importInsertionEdit(doc, path)),
      // The use site spelled the way rho resolves imports: through the module.
      { start: token.span.start, end: token.span.end, text: `${module}.${token.text}` },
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

/**
 * The module-shaped import fixes, the playground's side of the server's std
 * tier: an unknown `json.` qualifier (the checker's "unknown enum 'json'" or
 * its pointed forgotten-import form "unknown name 'json' — std/json exists
 * but is not imported", with `.` right after the name) and an unresolved
 * `import "json";` path whose stem names a std unit. A sibling tab whose stem
 * is the name answers first (a project file beats the toolchain's units); the
 * use site of the qualifier shape is already module-qualified, so no
 * qualification edit rides along. A name the document already binds — a
 * declared enum, an import whose stem matches — refuses: there the
 * diagnostic is about the member, and no import repairs it.
 */
function moduleImportFix(
  doc: AnalysisDoc,
  diagnostic: LspDiagnostic,
  siblings: readonly SiblingSource[],
  stdUnits: readonly string[],
): ServiceQuickFix | null {
  if (stdUnits.length === 0 && siblings.length === 0) return null;

  // The unresolved import path: re-spell it `std/<stem>` when the stem names
  // a unit (or a sibling tab's stem) and the path is not already std-routed.
  const unresolved = /^cannot resolve import '([^']+)';/.exec(diagnostic.message);
  if (unresolved !== null) {
    const path = unresolved[1]!;
    if (path.startsWith("std/") || path === "std") return null;
    const stem = stemOfPath(path);
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(stem)) return null;
    if (!stdUnits.includes(stem)) return null;
    const start = positionToOffset(doc.text, diagnostic.range.start);
    const end = positionToOffset(doc.text, diagnostic.range.end);
    const literal = doc.tokens.find(
      (token) =>
        token.kind === "StringLit" && token.span.start >= start && token.span.end <= end,
    );
    if (literal === undefined) return null;
    return {
      title: `Import "std/${stem}"`,
      edits: [
        {
          start: literal.span.start + 1,
          end: literal.span.end - 1,
          text: `std/${stem}`,
        },
      ],
      diagnostic: offsetsOfDiagnostic(doc, diagnostic),
    };
  }

  // The unknown module qualifier: `json.parse` with no import of `json` —
  // the checker's blind "unknown enum 'json'" or its forgotten-import form
  // ("unknown name 'json' — std/json exists but is not imported; ..."), whose
  // tail names the import the fix below applies.
  const unknownEnum = /^unknown (?:enum|name) '([^']+)'(?: — .*)?$/.exec(diagnostic.message);
  if (unknownEnum === null) return null;
  const name = unknownEnum[1]!;
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = doc.tokens.find(
    (candidate) =>
      candidate.kind === "Ident" && candidate.span.start <= start && start <= candidate.span.end,
  );
  if (token === undefined || token.text !== name) return null;
  const after = doc.tokens.find((candidate) => candidate.span.start === token.span.end);
  if (after === undefined || after.kind !== "Dot") return null;
  if (doc.module.items.some((item) => item.kind === "EnumDecl" && item.name === name)) return null;
  if (doc.module.items.some((item) => item.kind === "ImportDecl" && stemOfPath((item as { path: string }).path) === name)) {
    return null;
  }

  // A sibling tab whose stem is the name wins over the toolchain's units.
  const sibling = siblings.find(
    (candidate) =>
      !alreadyImportsPath(doc, modulePathOf(candidate.path)) && stemOfPath(candidate.path) === name,
  );
  if (sibling !== undefined) {
    const path = modulePathOf(sibling.path);
    return {
      title: `Import "${path}"`,
      edits: [offsetsOf(doc, importInsertionEdit(doc, path))],
      diagnostic: offsetsOfDiagnostic(doc, diagnostic),
    };
  }
  if (!stdUnits.includes(name)) return null;
  return {
    title: `Import "std/${name}"`,
    edits: [offsetsOf(doc, importInsertionEdit(doc, `std/${name}`))],
    diagnostic: offsetsOfDiagnostic(doc, diagnostic),
  };
}

/** An import path's module stem: `std/json`, `json.rho`, `lib/vec.rho` -> their last segment, `.rho` stripped. */
function stemOfPath(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
}

/**
 * A tab name's import path: the name with the extension stripped — an
 * import names a module, never a file, so the fix spells the module path
 * (`vec.rho` imports as `vec`) and nothing else.
 */
function modulePathOf(path: string): string {
  return path.endsWith(".rho") ? path.slice(0, -".rho".length) : path;
}

/** Whether the document already imports `path` exactly as written. */
function alreadyImportsPath(doc: AnalysisDoc, path: string): boolean {
  return doc.module.items.some(
    (item) => item.kind === "ImportDecl" && (item as { path: string }).path === path,
  );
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
