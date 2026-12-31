// The type checker, method-call sugar over imported units: a receiver a surface
// cannot answer resolves to an imported unit's free function taking the receiver
// first, selected over replay-safe receivers and rewritten into the qualified call.

import { CallExpr, Expr, FieldExpr, FnDecl } from "../ast.js";
import { FnSignature, RhoType, typesEqual } from "../types.js";
import { typeExprMentionsAny } from "./mono-helpers.js";
import { modulePrefixOf, SugarCandidate, sugarCandidateSpelling, sugarCandidatesOnSurface } from "./overload-types.js";
import type { CheckerCtor } from "./core.js";

export function WithUnitMethodSugar<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Method-call sugar over imported units: a call `recv.name(args)` the
   * receiver's own surface cannot answer resolves to an imported unit's free
   * function `name` whose first parameter takes the receiver —
   * `import "std/text"; s.contains(needle)` calls `text.contains(s,
   * needle)`. std is an ordinary dependency (`import "std/text";` routes
   * like any import), so every imported unit participates — there is no
   * `std/*` special case — and a root-file free fn never does (its bare name
   * is not reachable qualified, and a same-named root fn must never give a
   * receiver's dot-call a surprise meaning).
   *
   * Selection over the candidates:
   * - exactly one candidate takes the receiver plus the written arguments
   *   (its first parameter accepts the receiver under the same
   *   argument-acceptance law the overload machinery uses — equality, or a
   *   literal form that re-infers under the parameter): the call site is
   *   rewritten into the plain qualified call — the callee becomes the unit
   *   fn's mangled name and the receiver joins the argument list as argument
   *   1 — and the ordinary call machinery checks it. Plain, overload-set and
   *   generic calls all resolve through their existing paths, so literal
   *   adaptation, light-closure inference and per-instantiation bound
   *   re-checking are the qualified call's own; the sugar never forks that
   *   machinery. Only the module's surface names resolve (the import
   *   visibility law — see sugarCandidatesOnSurface).
   * - several candidates take the receiver: E0225 naming every candidate's
   *   signature — the qualified spelling is the disambiguator. The name
   *   existing on some unit but nothing taking the receiver keeps the
   *   no-method wording with the qualified-call hint; no unit offering the
   *   name answers undefined, the caller's own diagnostic standing. The
   *   call's type comes back when the site resolved (or an error type after
   *   a sugar diagnostic); undefined sends the caller to its own.
   */
  tryImportedUnitMethodSugar(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    tName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    const methodName = callee.field;
    // Imported-unit free functions of the name. A module's top-level names
    // reach the checker mangled (`unit.name`); the root file's stay bare,
    // so the `.` gate is the imported-unit law. The tables' other keys
    // never collide with it: generic instances (`unit.map__i32__...`),
    // impl methods (`Type__name`) and From bridges spell a `__`-suffixed
    // form, and any type spelling after a later `.` ends in brackets —
    // neither can equal a bare method name.
    const candidates: SugarCandidate[] = [];
    for (const [key, sig] of this.functions) {
      // An overload set's FIRST member keeps the set's plain name in this
      // table; the set entry below is that name's one candidate (member
      // choice is the set resolution's own law), so the plain arm skips it.
      if (
        !this.overloadSets.has(key) &&
        key.includes(".") &&
        key.slice(key.lastIndexOf(".") + 1) === methodName
      ) {
        candidates.push({ spelling: key, plain: sig });
      }
    }
    for (const [key, decl] of this.genericFns) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, generic: decl });
      }
    }
    for (const [key, set] of this.overloadSets) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, set });
      }
    }
    if (candidates.length === 0) return undefined;
    // Mint-alias collapse: one module resolved through two install roots
    // registers its functions under two mint names (the loader's `$N`
    // law keeps the two resolutions distinct); the search must read them
    // as ONE candidate — the canonical (first) registration the
    // representative — or a build whose graph reaches one package twice
    // refuses a call the qualified spelling resolves unambiguously. The
    // loader attests the class: it mints `$N` only on a stem collision, and
    // it recorded an alias only where the two entries' bytes are equal. Two
    // genuinely different modules sharing a stem never alias, and their
    // ambiguity refusal names them exactly as before.
    if (candidates.length > 1 && this.mintAliases !== undefined) {
      const seen = new Set<string>();
      const deduped: SugarCandidate[] = [];
      for (const c of candidates) {
        const prefix = modulePrefixOf(c.spelling);
        const canonical = this.mintAliases.get(prefix) ?? prefix;
        const key = `${canonical}#${c.spelling.slice(prefix.length)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(prefix === canonical ? c : { ...c, spelling: canonical + c.spelling.slice(prefix.length) });
      }
      candidates.length = 0;
      candidates.push(...deduped);
    }
    // The import boundary (E0205): only the module's surface names resolve —
    // the declaring module's own code exempt (its files read every name, the
    // same clause the qualified head's refusal carries).
    const surface = sugarCandidatesOnSurface(candidates, this.fnCtx?.modulePrefix ?? "");
    if (surface === undefined) return undefined;
    candidates.length = 0;
    candidates.push(...surface);

    // Participation. The receiver was checked once above; the delegated
    // call checks it again as argument 1, which must replay it exactly —
    // the replay-safe shapes only (the winner's first parameter is the type
    // the first check concluded, so every expectation-driven choice replays
    // identically; the per-node records are identity-keyed and idempotent).
    const arity = expr.args.length + 1;
    const sigAccepts = (sig: FnSignature): boolean =>
      sig.params.length === arity && this.overloadArgAccepts(callee.object, recvType, sig.params[0]!.type);
    const participating = this.replaySafeReceiver(callee.object)
      ? candidates.filter((c) =>
          c.plain !== undefined
            ? sigAccepts(c.plain)
            : c.set !== undefined
              ? c.set.members.some((m) => sigAccepts(m.sig))
              : this.genericFirstParamMayAccept(c.generic!, recvType, arity),
        )
      : [];

    if (participating.length === 1) {
      const win = participating[0]!;
      // The rewrite is the whole story downstream: the IR, the RC pass and
      // the emitter see the plain qualified call every hand-written one is.
      expr.callee = { kind: "IdentExpr", name: win.spelling, span: callee.fieldSpan };
      expr.args = [callee.object, ...expr.args];
      return this.checkCallExpr(expr, expected);
    }

    if (participating.length > 1) {
      const spellings = participating.map((c) => sugarCandidateSpelling(c)).join(" and ");
      this.error(
        `call to '${methodName}' is ambiguous between ${spellings}; the receiver's type has no method of the name and several imported units provide it — call one qualified: '${participating[0]!.spelling}(...)'`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // The name lives on an imported unit but nothing took the receiver.
    // The no-method error keeps its wording and gains the qualified-call
    // hint — the fix the boundary implies (the qualified call reports the
    // real argument mismatch itself when one exists).
    const list = candidates.map((c) => `'${c.spelling}'`).join(", ");
    const recvSpelling = this.fieldPathSpelling(callee.object);
    const first = candidates[0]!.spelling;
    this.error(
      `type '${tName}' has no method '${methodName}' — ${list} ${
        candidates.length === 1 ? "is a free function of an imported unit" : "are free functions of imported units"
      }; call it qualified with the receiver first: '${first}(${recvSpelling}, ...)'`,
      callee.fieldSpan,
      "E0231",
      // The singular hint is the quick fix's shape: the rewrite reads the
      // qualified callee from `data` instead of parsing the message (the
      // plural hint stays data-free — an ambiguity is not a mechanical edit).
      candidates.length === 1
        ? { data: { fix: "qualified-call", callee: first, receiver: recvSpelling, method: methodName } }
        : undefined,
    );
    for (const a of expr.args) this.checkExpr(a, undefined);
    return { kind: "error" };
  }

  /**
   * Whether a generic unit fn can take the receiver as its first argument:
   * the arity must fit, and the first parameter must accept the type. The
   * acceptance probe runs the machinery's own binding rule — one
   * `inferFromArg` descent into a fresh bindings map — with any mismatch
   * report withdrawn: selection decides, it does not diagnose. The
   * delegated call re-runs the same descent with reporting, so the probe
   * cannot accept what the call would refuse. A first parameter the probe
   * cannot settle against the receiver (a fn-of-the-parameters shape, say)
   * leaves the candidate in, and the call's own inference — or its E0226 —
   * answers honestly.
   */
  genericFirstParamMayAccept(decl: FnDecl, recvType: RhoType, arity: number): boolean {
    if (decl.params.length !== arity) return false;
    const te = decl.params[0]!.type;
    if (te === undefined) return false;
    const names = decl.typeParams ?? [];
    if (!typeExprMentionsAny(te, names)) {
      const concrete = this.resolveTypeExpr(te);
      return concrete.kind !== "error" && typesEqual(concrete, recvType);
    }
    const before = this.diagnostics.length;
    const bindings = new Map<string, RhoType | undefined>(names.map((p) => [p, undefined]));
    this.inferFromArg(te, recvType, bindings, te.span, `receiver of '${decl.name}'`);
    const clean = this.diagnostics.length === before;
    this.diagnostics.length = before;
    return clean;
  }

  /**
   * Whether checking `recv` a second time replays it exactly: the shapes a
   * sugar receiver may take. Sugar resolution checks the receiver once for
   * selection (in `checkMethodCallExpr`) and the delegated call checks it
   * again as argument 1; the machinery's per-node records are identity-keyed
   * and idempotent on replay (`typeOf`, the call maps, capture recording —
   * `recordInto` dedups by binding), and the winner's first parameter is the
   * type the first check concluded, so every expectation-driven choice
   * replays identically. The replay hazards are the nodes whose check
   * MUTATES state it then reports against: a slice view's creation moves its
   * source binding (a replay would report the move against the sugar call's
   * own receiver), a method-value field read moves its receiver, `?` carries
   * early-return state, and the statement-shaped nodes (blocks, if/match,
   * struct literals) keep their effects out of the sugar by the same
   * conservatism. A call RESULT still sugars — its replay is the argument
   * checks' own idempotent replay — including when an argument is a closure
   * literal whose own check added no error (the closure's replay re-records
   * its captures; see the `ClosureExpr` case) — while a slice creation does
   * not (spell the qualified call; the hint names it).
   */
  replaySafeReceiver(recv: Expr): boolean {
    switch (recv.kind) {
      case "IdentExpr":
      case "PathExpr":
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
      case "UnitLitExpr":
        return true;
      case "FieldExpr":
        // A field read is pure; a METHOD VALUE read moved its receiver at
        // the first check and would report the move on the replay.
        return !this.methodValues.has(recv) && this.replaySafeReceiver(recv.object);
      case "IndexExpr":
        return this.replaySafeReceiver(recv.object) && recv.indices.every((idx) => this.replaySafeReceiver(idx));
      case "UnaryExpr":
        return this.replaySafeReceiver(recv.operand);
      case "BinaryExpr":
        return this.replaySafeReceiver(recv.left) && this.replaySafeReceiver(recv.right);
      case "CastExpr":
        return this.replaySafeReceiver(recv.expr);
      case "ClosureExpr":
        // A closure argument (light or typed) re-checks idempotently when its
        // own check added no ERROR — errors push unconditionally and a replay
        // would fire any of them a second time. Warnings never block the
        // replay: every warning a body can emit is one-per-site (the naming
        // and deprecation lints keyed their sites all along; the
        // discarded-if-value and unreachable-arm lints key theirs the same
        // way), so a body whose only mark is a style lint replays silently.
        // The other replay hazard, a capture MOVE of an outer binding, is
        // attributed to the closure itself (`LocalVar.movedBy`), so the
        // replayed capture takes the same-check path: no second error, and
        // the capture re-records into the replay's environment instead of
        // wiping the site's capture list. A dirty check keeps the qualified
        // spelling; the hint names it.
        {
          const site = this.closureSites.get(recv);
          return site !== undefined && site.errorDelta === 0;
        }
      case "InterpStringExpr":
        return recv.parts.every((p) => p.kind !== "expr" || this.replaySafeReceiver(p.expr));
      case "TupleExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "ArrayLitExpr":
      case "SetLitExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "MapLitExpr":
        return recv.entries.every(
          (e) => this.replaySafeReceiver(e.key) && this.replaySafeReceiver(e.value),
        );
      case "CallExpr":
        return this.replaySafeReceiver(recv.callee) && recv.args.every((a) => this.replaySafeReceiver(a));
      default:
        // SliceExpr, TryExpr, BlockExpr, IfExpr, MatchExpr,
        // StructLitExpr, ErrorExpr.
        return false;
    }
  }

};
}
