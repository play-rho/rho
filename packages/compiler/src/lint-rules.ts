/**
 * The lint rule table: one row per rule the W02xx warning block's lint
 * voices run, with the quick fix each carries. This module is the single
 * source of truth the compiler's lint pass, the CLI's lint command and the
 * language server derive their rule ids, fix families and fix titles from —
 * the same rule id, the same message law and the same fix on every surface,
 * with the parity test (packages/lsp/test/lint-parity.test.ts) holding the
 * two ends to the table over real fixtures.
 *
 * The module is pure data with zero imports — browser-safe like the rest
 * of the compiler, importable from the language server's analysis (the
 * same boundary `builtins-doc` crosses). The code strings reference the
 * diagnostic registry's rows (spec/internals/diagnostics.md is the
 * allocation law; docs/errors.md the generated page), and the parity test
 * pins every code here against a live registry row.
 *
 * A rule's `voice` names the surface that COMPUTES the diagnostic: a
 * compiler-voice rule runs in every tool through the shared lint pass
 * (`rho lint`, the language server's publish); a language-server-voice
 * rule rides the open document's own analysis (naming stays convention in
 * 0.1.x — the checker's error surface stays fixed for the tools that
 * enumerate it). The voice is documentation of where the computation
 * lives, not a capability gate: the ids, the messages' law and the fixes
 * are the table's, wherever the walker runs.
 */

/** One quick fix a rule carries: the structured family and the title. */
export interface LintRuleFix {
  /**
   * The structured `data.fix` family the diagnostic carries (`insert-doc`).
   * Empty string for a fix that keys on the code alone (the diagnostic's
   * own span is the edit's anchor).
   */
  family: string;
  /** The code-action title the language server shows (the `fix` clause's mechanical spelling). */
  title: string;
}

/** One lint rule of the W02xx block, with the quick fix it carries. */
export interface LintRule {
  /** The rule id — the registry's code (`W0208`). */
  code: string;
  /** The stable short name (kebab-case), the registry row's `name`. */
  name: string;
  /** The surface whose walker computes the diagnostic (see the header). */
  voice: "compiler" | "language-server";
  /**
   * The rule's quick fix, when one exists. A compiler-voice fix's edits
   * ride the diagnostic (`Diagnostic.fix`) and `rho lint --fix` applies
   * them; the language server builds the same edit for its code action and
   * titles it with the table's `title`. Absent: the rule reports and does
   * not fix.
   */
  fix?: LintRuleFix;
}

export const LINT_RULES: readonly LintRule[] = [
  {
    code: "W0203",
    name: "redundant-widening-cast",
    voice: "compiler",
    fix: { family: "", title: "Remove the redundant cast" },
  },
  {
    code: "W0208",
    name: "missing-doc",
    voice: "compiler",
    fix: { family: "insert-doc", title: "Add the /// doc paragraph" },
  },
  {
    code: "W0209",
    name: "missing-module-example",
    voice: "compiler",
  },
  {
    code: "W0210",
    name: "manual-index-loop",
    voice: "compiler",
    fix: { family: "", title: "Rewrite the loop as a for-in" },
  },
  {
    code: "W0211",
    name: "manual-unwrap-or",
    voice: "compiler",
    fix: { family: "", title: "Rewrite the match as unwrapOr" },
  },
  {
    code: "W0212",
    name: "camelcase-law",
    voice: "language-server",
    fix: { family: "rename-style", title: "Rename to the style-guide spelling" },
  },
  {
    code: "W0213",
    name: "discarded-result",
    voice: "language-server",
  },
  {
    code: "W0214",
    name: "float-equality",
    voice: "language-server",
  },
  {
    code: "W0215",
    name: "reference-cycle",
    voice: "language-server",
  },
];

/** The rule for `code`, or undefined when the code carries no lint rule. */
export function lintRuleFor(code: string): LintRule | undefined {
  return LINT_RULES.find((rule) => rule.code === code);
}

/** The rule for the stable name (`missing-doc`), or undefined. */
export function lintRuleByName(name: string): LintRule | undefined {
  return LINT_RULES.find((rule) => rule.name === name);
}

/** The rule id for a stable name — the lookup the emit sites derive their constants from. */
export function lintCode(name: string): string {
  const rule = lintRuleByName(name);
  if (rule === undefined) throw new Error(`no lint rule named '${name}'`);
  return rule.code;
}

/** The quick-fix family for a rule id, or undefined when the rule does not fix. */
export function lintFixFamily(code: string): string | undefined {
  return lintRuleFor(code)?.fix?.family;
}

/**
 * The missing-doc skeleton the fix inserts: one `///` paragraph naming the
 * item, indented to the declaration. The compiler's lint pass and the
 * language server's code action insert the SAME text — the table's fix is
 * one edit, wherever it is applied.
 */
export function missingDocSkeleton(kind: string, name: string, indent: string): string {
  return `${indent}/// Describe ${kind} \`${name}\`.\n${indent}`;
}
