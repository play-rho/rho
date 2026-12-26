/**
 * The lint rule table: one row per rule the W02xx warning block's lint
 * voices run, with the rule's whole disposition — the severity it reports
 * at, whether `rho lint` gates on it, whether a source site may acknowledge
 * it, and the safe quick fixes it offers. This module is the single source
 * of truth the compiler's lint pass, the CLI's lint command and the
 * language server derive their rule ids, severities, fix families and fix
 * titles from — the same rule id, the same severity, the same message law
 * and the same fix on every surface, with the parity test
 * (packages/lsp/test/lint-parity.test.ts) holding every end to the table
 * over real fixtures.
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
 * lives, not a capability gate: the ids, the severities, the messages'
 * law and the fixes are the table's, wherever the walker runs.
 *
 * The disposition law (todo item 160, now spec/internals/diagnostics.md's):
 * every surface's behavior derives from the row — no per-surface ad-hoc
 * list may override a severity, re-gate a hint, or offer a fix the row
 * does not declare. A hint row never fails `rho lint` (the run exits 0
 * while only hints stand); a language-server-voice row never gates (the
 * lint command never computes it); and no rule ships a user-authored
 * suppression file, baseline or ignore directive — a finding is fixed in
 * the source or the lint must not raise it.
 */

/**
 * The severity a rule reports at, on every surface that carries it: the
 * CLI prints and counts it at this severity, and the language server
 * publishes the matching LSP severity (error 1, warning 2, hint 4). No
 * lint row declares `"error"` today — the lint voice reports style, not
 * refusal — but the vocabulary is the registry's, so a future rule that
 * truly refuses declares it here and every surface derives it.
 */
export type LintSeverity = "error" | "warning" | "hint";

/** Where one of a rule's quick fixes applies. */
export type LintFixSurface =
  /**
   * The compiler's lint pass attaches the edits to the diagnostic:
   * `rho lint --fix` applies them in place (recompiling and reverting on
   * a refusal), and the language server offers the SAME edits as a code
   * action.
   */
  | "carried"
  /**
   * Editor-only: the language server offers the fix as a code action over
   * the open buffer; `rho lint --fix` never applies it.
   */
  | "lsp";

/** What proves a fix safe to offer. */
export type LintFixProof =
  /**
   * The diagnostic's own span proves the edit: a mechanical deletion or
   * insertion whose region the diagnostic names (the cast removal, the
   * doc skeleton, the unwrapOr rewrite's recorded match).
   */
  | "shape"
  /**
   * The range-loop conversion's whole-body proof: the checker resolves a
   * built-in indexable sequence (so `.len()` and `seq[i]` are compiler
   * operations, not overloaded user code); the body carries no call,
   * closure, deferred statement, index write or other alias escape that
   * could change the length; the counter is not written elsewhere,
   * rebound, captured or read after the loop; no `continue` targets the
   * loop (the `while` form's `continue` skips the step, the `for` form's
   * advances); and no comment sits in a rewritten region (the
   * formatter's never-lose-a-comment law). The proof is the same
   * predicate that makes the W0210 finding a finding — the conversion is
   * offered only over a diagnostic the lint actually raised, re-derived
   * against the current buffer at action time.
   */
  | "range-loop";

/** One quick fix a rule offers: the structured family, the title, and where it applies. */
export interface LintRuleFix {
  /**
   * The structured `data.fix` family the diagnostic carries (`insert-doc`).
   * Empty string for a fix that keys on the code alone (the diagnostic's
   * own span is the edit's anchor).
   */
  family: string;
  /** The code-action title the language server shows (the `fix` clause's mechanical spelling). */
  title: string;
  /** Where the fix applies (see LintFixSurface). */
  surface: LintFixSurface;
  /** What proves the fix safe to offer (see LintFixProof). */
  proof: LintFixProof;
}

/**
 * Whether one source site may acknowledge the rule. `"none"` today: no
 * rule is acknowledgable, and no acknowledgement mechanism exists — no
 * inline directive, no suppression file, no baseline. A finding is either
 * fixed in the source or the lint must not raise it; a rule the tree may
 * deliberately stand would earn a GENERAL acknowledgement policy first
 * (identical mechanics for every rule that declares it, a required
 * non-empty reason, one line, one rule, one file), and none has.
 */
export type LintAcknowledgement = "none";

/** One lint rule of the W02xx block, with its declared disposition. */
export interface LintRule {
  /** The rule id — the registry's code (`W0208`). */
  code: string;
  /** The stable short name (kebab-case), the registry row's `name`. */
  name: string;
  /** The surface whose walker computes the diagnostic (see the header). */
  voice: "compiler" | "language-server";
  /**
   * The declared severity, on every surface: the CLI's printed and counted
   * severity, and the severity the language server publishes (mapped to
   * the LSP's number). A hint row reports and never fails `rho lint`.
   */
  severity: LintSeverity;
  /**
   * Whether a standing finding fails `rho lint` (the exit status). Only a
   * compiler-voice warning (or error) may gate: a hint never fails the
   * run by declaration, and a language-server-voice rule never gates
   * because the lint command never computes it.
   */
  gates: boolean;
  /** Whether one source site may acknowledge the rule (see LintAcknowledgement). */
  acknowledgement: LintAcknowledgement;
  /** The safe quick fixes the rule offers, in offer order (empty: none). */
  fixes: readonly LintRuleFix[];
}

export const LINT_RULES: readonly LintRule[] = [
  {
    code: "W0203",
    name: "redundant-widening-cast",
    voice: "compiler",
    severity: "warning",
    gates: true,
    acknowledgement: "none",
    fixes: [
      { family: "", title: "Remove the redundant cast", surface: "carried", proof: "shape" },
    ],
  },
  {
    code: "W0208",
    name: "missing-doc",
    voice: "compiler",
    severity: "warning",
    gates: true,
    acknowledgement: "none",
    fixes: [
      {
        family: "insert-doc",
        title: "Add the /// doc paragraph",
        surface: "carried",
        proof: "shape",
      },
    ],
  },
  {
    code: "W0209",
    name: "missing-module-example",
    voice: "compiler",
    severity: "warning",
    gates: true,
    acknowledgement: "none",
    fixes: [],
  },
  {
    code: "W0210",
    name: "manual-index-loop",
    voice: "compiler",
    severity: "hint",
    gates: false,
    acknowledgement: "none",
    fixes: [
      {
        family: "range-loop",
        title: "Convert the walk into the range loop",
        surface: "lsp",
        proof: "range-loop",
      },
    ],
  },
  {
    code: "W0211",
    name: "manual-unwrap-or",
    voice: "compiler",
    severity: "warning",
    gates: true,
    acknowledgement: "none",
    fixes: [
      { family: "", title: "Rewrite the match as unwrapOr", surface: "carried", proof: "shape" },
    ],
  },
  {
    code: "W0212",
    name: "camelcase-law",
    voice: "language-server",
    severity: "warning",
    gates: false,
    acknowledgement: "none",
    fixes: [
      {
        family: "rename-style",
        title: "Rename to the style-guide spelling",
        surface: "lsp",
        proof: "shape",
      },
    ],
  },
  {
    code: "W0213",
    name: "discarded-result",
    voice: "language-server",
    severity: "warning",
    gates: false,
    acknowledgement: "none",
    fixes: [],
  },
  {
    code: "W0214",
    name: "float-equality",
    voice: "language-server",
    severity: "warning",
    gates: false,
    acknowledgement: "none",
    fixes: [],
  },
  {
    code: "W0215",
    name: "reference-cycle",
    voice: "language-server",
    severity: "warning",
    gates: false,
    acknowledgement: "none",
    fixes: [],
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

/**
 * The declared severity of a rule id: the severity every surface reports
 * the finding at. A code outside the table has no lint rule; callers that
 * reach here only through the table's own ids always resolve.
 */
export function lintSeverity(code: string): LintSeverity {
  const rule = lintRuleFor(code);
  if (rule === undefined) throw new Error(`no lint rule with code '${code}'`);
  return rule.severity;
}

/**
 * The rule's carried fix, when one applies outside the editor: the fix
 * whose edits ride the diagnostic and that `rho lint --fix` applies.
 * Editor-only fixes (W0210's range-loop conversion, W0212's rename) are
 * not carried — the lint command never applies them.
 */
export function lintCarriedFix(code: string): LintRuleFix | undefined {
  return lintRuleFor(code)?.fixes.find((fix) => fix.surface === "carried");
}

/**
 * Whether a standing finding of this rule fails `rho lint`: the row's
 * declared gate. A code outside the table has no declared hint disposition,
 * so the conservative answer is the gate (true) — a finding the table does
 * not describe never silently passes a CI.
 */
export function lintGates(code: string): boolean {
  const rule = lintRuleFor(code);
  if (rule === undefined) return true;
  return rule.gates;
}

/** The structured quick-fix family of a rule's first fix, or undefined when the rule does not fix. */
export function lintFixFamily(code: string): string | undefined {
  return lintRuleFor(code)?.fixes[0]?.family;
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
