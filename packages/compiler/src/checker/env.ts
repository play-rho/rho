// The type checker, capabilities, name/deprecation lints, scopes, locals and capture bookkeeping.

import { LetStmt, Module, StructDecl } from "../ast.js";
import { builtinMethodsOf, builtinSignatureArgCount } from "../builtins-doc.js";
import { DEFAULT_FEATURES, statedRequires, type WasiTierName, wasiSettingAllows } from "../capabilities.js";
import { isWasmFeatureName } from "../features.js";
import { Span, closestName, makeWarning, MAX_DIAGNOSTICS } from "../span.js";
import { FnSignature, RhoType, isPackedView, isSlice, typeName } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { suggestionClause } from "./names.js";
import {
  BARE_BUILTIN_NAMES,
  CYCLE_LINT_CODE,
  NAMING_LINT_CODE,
  QUALIFIED_CTOR_LINT_CODE,
  camelCaseSuggestion,
  isStylePascalCase,
  pascalCaseSuggestion,
  usableSuggestion,
} from "./naming-lints.js";
import { ClosureCapture } from "./records.js";

/**
 * The shared empty answer for `noteLocalUse`'s recorder filter when the
 * recorder stack is empty — the common shape (no closure literal is being
 * checked anywhere up the frame stack). The array is only ever read
 * (`some`, `recordInto`'s iteration), never written, so one instance serves
 * every call and the per-read `filter` allocation disappears.
 */
const NO_CAPTURE_RECORDERS: CaptureRecorder[] = [];

export function WithEnv<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ---------------------------------------------------------------------------
  // Capabilities — the stated #[requires] contracts and the cfg'd-out names
  // ---------------------------------------------------------------------------

  /** The build's enabled feature set (E0318's gate; absent = the default surface). */
  enabledFeatureSet(): readonly string[] {
    return this.features ?? DEFAULT_FEATURES;
  }

  /**
   * The stated `#[requires(...)]` tiers of the function `name` resolves to:
   * the signature's own rows (externs carry no AST node) unioned with the
   * declaration's attribute run (every body-carrying function's node rides
   * `fnDecls`, generic instances' clones included).
   */
  statedRequiresOf(name: string, sig?: FnSignature): string[] {
    const out = new Set<string>(sig?.requires ?? []);
    for (const tier of statedRequires(this.fnDecls.get(name)?.attributes)) out.add(tier);
    return [...out];
  }

  /**
   * E0318 at a use of `written` whose function states a `#[requires(...)]`
   * contract this build does not meet. The message names the capability and
   * the flag — the `[build].features` list is what provides one. The item
   * stays defined under every build (a library states contracts); a build
   * whose features lack the capability refuses the use.
   */
  requireCapabilities(
    resolvedName: string,
    written: string,
    span: Span,
    sig?: FnSignature,
    useWord = "call",
  ): void {
    this.requireStatedTiers(this.statedRequiresOf(resolvedName, sig), written, span, useWord);
  }

  /**
   * E0318 over an explicit stated-tier list: the tiers the build's features
   * lack refuse the use, naming each capability and the flag.
   */
  requireStatedTiers(required: readonly string[], written: string, span: Span, useWord = "call"): void {
    const unmet = required.filter((tier) => !this.enabledFeatureSet().includes(tier));
    if (unmet.length === 0) return;
    const list = unmet.map((tier) => `'${tier}'`).join(", ");
    const attr = unmet.length === 1 ? `#[requires(${unmet[0]})]` : `#[requires(${unmet.join(" ")})]`;
    const flags = unmet.map((tier) => `"${tier}"`).join(", ");
    this.error(
      `${useWord} '${written}' states ${attr} and this build does not provide ${list} — add ${flags} to the build's [build].features list, or drop the ${useWord}`,
      span,
      "E0318",
      {
        help: `the [build].features list lives in rho.toml ([build] features = [${flags}]), a profile's features key, or the host's EmitOptions — the item itself stays defined under every build, so library consumers pick their tier at the build`,
      },
    );
  }

  /**
   * Whether the build's `[host] wasi` setting offers `tier` — the E0320
   * host-surface gate's one question. `hostWasi` defaults to `full`, so a
   * build that spells nothing (no manifest key, no compiler option) offers
   * every tier and the gate never fires.
   */
  wasiAllows(tier: WasiTierName): boolean {
    return wasiSettingAllows(this.hostWasi, tier);
  }

  /**
   * The E0320 host-surface refusal: a need whose WASI seam tier the build's
   * `[host] wasi` setting withholds. `subject` names the refused thing as
   * the source wrote it (`print`, `readLine`, `extern 'path_open'`),
   * `fn` the preview1 function that carries the need, `dropClause` the
   * full remove-it fix ("drop the call"). The message names the setting
   * verbatim — the acceptance law — and the raise-to clause spells the
   * smallest keys that would provide the tier.
   */
  refuseWasiNeed(tier: WasiTierName, fn: string, subject: string, span: Span, dropClause = "drop the use"): void {
    if (this.wasiAllows(tier)) return;
    const tierLabel = tier === "wasi-streams" ? "streams" : tier === "wasi-poll" ? "poll" : "fs";
    const raise =
      tier === "wasi-streams" ? "'streams', 'fs' or 'full'" : tier === "wasi-poll" ? "'full'" : "'fs' or 'full'";
    this.error(
      `${subject} needs the WASI ${tierLabel} tier ('${fn}') and this build's [host] wasi = "${this.hostWasi}" setting does not offer it — raise the key to ${raise}, or ${dropClause}`,
      span,
      "E0320",
      {
        help: `the [host] wasi key lives in rho.toml ([host] wasi = "none" | "streams" | "fs" | "full"; the default "full" offers every tier) or the host's EmitOptions ({ host: { wasi } }) — preview1 is declared in exactly std/stream (fd 0/1/2), std/fs (the file functions) and std/clock (the blocking wait)`,
      },
    );
  }

  /**
   * The variant clause a use of a cfg'd-out name earns: the ordinary
   * undefined-name message keeps its shape and code, and this clause names
   * the variant the source declares and the flag that would select it. Empty
   * for a name nothing dropped (the plain wording stands — a typo never
   * earns a false suggestion).
   */
  cfgClause(name: string): string {
    const dropped = this.cfgDropped;
    if (dropped === undefined) return "";
    let variant = dropped.get(name);
    if (variant === undefined) {
      const cut = name.indexOf(".");
      if (cut > 0) variant = dropped.get(name.slice(0, cut));
    }
    if (variant === undefined) return "";
    let flag: string | undefined;
    if (variant.startsWith("#![requires(")) flag = variant.slice("#![requires(".length, -2);
    else if (variant.startsWith("cfg(not(")) flag = variant.slice("cfg(not(".length, -2);
    else if (variant.startsWith("cfg(")) flag = variant.slice("cfg(".length, -1);
    // The flag note names the build knob the arm reads: a feature variant
    // points at the list that owns the name — a wasm tier at the
    // [build].features list, a project feature at the manifest's [features]
    // table (the CLI's --features spells the same set) — and a target
    // variant at the [host].target that names this build's target.
    const isTargetVariant = variant.includes("target(");
    const isProjectFeature = flag !== undefined && !isTargetVariant && !isWasmFeatureName(flag);
    const flagNote = flag !== undefined
      ? isTargetVariant
        ? ` (the build's target is '${flag}', the manifest's [host].target names it)`
        : isProjectFeature
          ? ` (a [features] name this build does not enable; --features '${flag}' turns it on)`
          : ` (the build's [build].features list omits '${flag}')`
      : "";
    const attr = variant.startsWith("#!") ? variant : `#[${variant}]`;
    return ` — the name is declared only under ${attr}, which this build does not select${flagNote}`;
  }

  /**
   * The naming lint (W0002, see NAMING_LINT_CODE above): one warning per
   * declaration that breaks spec/style.md's naming laws. `kind` picks the
   * law — "function"/"local" outlaw underscores in the name, "type"/"member"
   * demand shout-free PascalCase. Every warning carries the style-guide
   * spelling as a trailing `(write '...')` clause — the camelCase mirror of
   * pascalCaseSuggestion when the law broken is the camelCase one — so tooling
   * (the LSP's rename quickfix) can read the suggested spelling straight out
   * of the message. The clause is omitted when the suggestion could not name a
   * declaration at all (a keyword, `self`, a digit-leading shape, or a name of
   * nothing but underscores). Merged projects prefix declaration names with
   * their module (`vector.Color`), so the module qualifier is stripped before
   * the law applies: the lint judges the name as written.
   */
  lintName(
    name: string,
    nameSpan: Span,
    kind: "function" | "local" | "type" | "member",
  ): void {
    const bare = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    // The cheap character predicate first: the overwhelming majority of
    // names violate nothing, so the dedupe key string (a fresh template
    // plus its hash) is built only when a violation is possible at all.
    // The set is written only inside the violation branch below, so a name
    // the predicate clears can never be a dedupe hit — ordering the tests
    // changes nothing observable.
    const suspect =
      kind === "type" || kind === "member"
        ? !isStylePascalCase(bare)
        : bare.includes("_") && bare !== "self" && bare !== "_" && !BARE_BUILTIN_NAMES.has(bare);
    if (!suspect) return;
    const key = `${nameSpan.start}:${name}`;
    if (this.namingWarned.has(key)) return;
    let violation: string | undefined;
    let suggested: string | undefined;
    if (kind === "type" || kind === "member") {
      if (!isStylePascalCase(bare)) {
        const what = kind === "type" ? "types, enums and traits" : "enum members";
        suggested = pascalCaseSuggestion(bare);
        violation = `'${bare}' is not PascalCase — ${what} capitalize per word, acronyms included, per spec/style.md's naming laws (write '${suggested}')`;
      }
    } else if (bare.includes("_") && bare !== "self" && bare !== "_" && !BARE_BUILTIN_NAMES.has(bare)) {
      const what = kind === "function" ? "functions and methods" : "locals";
      const suggestion = camelCaseSuggestion(bare);
      if (usableSuggestion(suggestion)) {
        suggested = suggestion;
        violation = `'${bare}' carries an underscore — ${what} are camelCase per spec/style.md's naming laws (write '${suggestion}')`;
      } else {
        violation = `'${bare}' carries an underscore — ${what} are camelCase per spec/style.md's naming laws`;
      }
    }
    if (violation !== undefined) {
      this.namingWarned.add(key);
      // The rename-to-the-suggested-spelling fix travels as data beside the
      // `(write '...')` clause, so the quick fix never parses message text.
      this.warning(
        violation,
        nameSpan,
        NAMING_LINT_CODE,
        suggested !== undefined && suggested !== bare
          ? { data: { fix: "rename-style", name: bare, suggested } }
          : undefined,
      );
    }
  }

  /**
   * The qualified-builtin-constructor style lint (W0008, see
   * QUALIFIED_CTOR_LINT_CODE above): one warning per site that spells a
   * built-in Option/Result constructor qualified where the bare form provably
   * resolves to the same constructor. The proof is this checker's own bare
   * resolution law, so the gate re-reads it directly: the bare spelling
   * resolves by the site's expected type (a pattern, by the scrutinee's)
   * exactly when no user function and no user enum variant of the same name
   * shadows it. The lint stays quiet on every load-bearing qualification —
   * explicit type arguments (a different resolution branch), a shadowing
   * name, a constructor used as a first-class value (the bare name has no
   * value spelling), and the compiler's synthesized bodies (a degenerate span
   * carries no text any fix could rewrite). `span` covers exactly the
   * qualified path's text, so the quick fix rewrites the path only; the fix
   * rides as data beside the message. One warning per span (keyed like the
   * naming lint above), because a generic body checks once per
   * monomorphized instance and each instance would re-report the same text.
   */
  lintQualifiedCtor(base: "Option" | "Result", variant: string, span: Span): void {
    if (span.end <= span.start) return; // synthesized: no text, no fix, no warning
    const key = `${span.start}:${span.end}`;
    if (this.qualifiedCtorWarned.has(key)) return;
    if (this.functions.has(variant) || this.hasUserVariantNamed(variant)) return;
    this.qualifiedCtorWarned.add(key);
    const diagnostic = makeWarning(
      `'${base}.${variant}' resolves to the same constructor as the bare form — write '${variant}' ` +
        `(bare constructor spellings resolve by the expected type per spec/style.md's constructor law; ` +
        `the qualified spelling is for explicit type arguments or disambiguation)`,
      span,
      QUALIFIED_CTOR_LINT_CODE,
    );
    // The mechanical edit deletes the `Base.` head and leaves the bare
    // variant name (and everything around it) untouched — a path rewrite
    // only. The region is an identifier run, so the never-lose-a-comment law
    // cannot bite, and `rho lint --fix`'s recompile-and-revert guard holds
    // the rewrite to its proof.
    diagnostic.fix = { edits: [{ start: span.start, end: span.start + base.length + 1, text: "" }] };
    diagnostic.data = { fix: "bare-ctor", base, variant };
    this.diagnostics.push(diagnostic);
  }

  /**
   * The struct-reference-cycle lint (W0003, see CYCLE_LINT_CODE above): the
   * struct field-type graph's SCC check. The graph's nodes are the program's
   * concrete struct declarations (a merged project contributes every file's,
   * module-qualified names included); S has a strong edge to T when one of
   * S's resolved fields is a strong reference to the heap struct T — the
   * resolved layout already carries `heap`/`weak` per field, so the edge law
   * is `heap && !weak && target is a declared struct`. Enum payload slots are
   * deliberately out of the graph (they are the data shape — the standard
   * `List` enum references itself through its cons payload), and every other
   * exemption falls out of the same field law: weak fields are the fix,
   * tuples/fixed arrays/value structs are not user struct declarations, and a
   * generic instantiation's fields have no declaration to walk. Components of
   * size > 1 whose every edge is strong warn once, naming the back edge (the
   * first-declared member's first field into the component) with the
   * `Weak[T]` spelling that breaks the cycle; a struct whose field is its own
   * type is a size-1 component and stays silent (see CYCLE_LINT_CODE).
   * Runs after every body check (the resolved layouts are final) and costs
   * one pass over the declarations plus Tarjan's SCC — nothing a program
   * scales against.
   */
  lintStructReferenceCycles(module: Module): void {
    // One node per concrete declared struct, in declaration order; a name
    // whose registration failed (a duplicate refused earlier) has no type to
    // read and contributes nothing.
    const decls: StructDecl[] = [];
    for (const item of module.items) {
      if (item.kind === "StructDecl" && !this.isGenericDecl(item.typeParams) && item.isValue !== true) {
        const t = this.ctx.lookup(item.name);
        if (t !== undefined && t.kind === "struct") decls.push(item);
      }
    }
    if (decls.length === 0) return;
    const nodeOf = new Map<string, number>();
    decls.forEach((decl, i) => nodeOf.set(decl.name, i));
    const resolved = decls.map((decl) => {
      const t = this.ctx.lookup(decl.name)!;
      return t.kind === "struct" ? t.def : undefined;
    });
    // Edges: only strong fields naming another (or the same) declared struct.
    const edges: number[][] = decls.map(() => []);
    // Per node, its strong fields into declared structs, in declaration
    // order — the back-edge picker reads them so the message names the field
    // the source actually wrote.
    const strongFields: { field: string; target: number }[][] = decls.map(() => []);
    for (let i = 0; i < decls.length; i++) {
      const def = resolved[i]!;
      for (const f of def.fields) {
        if (!f.heap || f.weak === true) continue;
        if (f.type.kind !== "struct") continue;
        const target = f.type.def;
        if (target.isTuple || target.fixArray !== undefined || target.value === true) continue;
        const j = nodeOf.get(target.name);
        if (j === undefined) continue;
        edges[i]!.push(j);
        strongFields[i]!.push({ field: f.name, target: j });
      }
    }

    // Tarjan's SCC over the (tiny) declaration graph.
    const index = new Array<number>(decls.length).fill(-1);
    const low = new Array<number>(decls.length).fill(0);
    const onStack = new Array<boolean>(decls.length).fill(false);
    const stack: number[] = [];
    let next = 0;
    const components: number[][] = [];
    const strongconnect = (v: number): void => {
      const work: { v: number; ei: number }[] = [{ v, ei: 0 }];
      index[v] = low[v] = next++;
      stack.push(v);
      onStack[v] = true;
      while (work.length > 0) {
        const frame = work[work.length - 1]!;
        if (frame.ei < edges[frame.v]!.length) {
          const w = edges[frame.v]![frame.ei]!;
          frame.ei++;
          if (index[w] === -1) {
            index[w] = low[w] = next++;
            stack.push(w);
            onStack[w] = true;
            work.push({ v: w, ei: 0 });
          } else if (onStack[w]) {
            low[frame.v] = Math.min(low[frame.v]!, index[w]!);
          }
        } else {
          work.pop();
          if (work.length > 0) {
            const parent = work[work.length - 1]!;
            low[parent.v] = Math.min(low[parent.v]!, low[frame.v]!);
          }
          if (low[frame.v] === index[frame.v]) {
            const comp: number[] = [];
            for (;;) {
              const w = stack.pop()!;
              onStack[w] = false;
              comp.push(w);
              if (w === frame.v) break;
            }
            components.push(comp);
          }
        }
      }
    };
    for (let v = 0; v < decls.length; v++) {
      if (index[v] === -1) strongconnect(v);
    }

    // One warning per size->1 all-strong component, naming the back edge.
    for (const comp of components) {
      if (comp.length < 2) continue;
      const inComp = new Set(comp);
      const ordered = [...comp].sort((a, b) => a - b);
      const source = ordered[0]!;
      const edge = strongFields[source]!.find((f) => inComp.has(f.target));
      if (edge === undefined) continue;
      const names = ordered.map((n) => decls[n]!.name);
      const joined =
        names.length === 2
          ? `'${names[0]}' and '${names[1]}'`
          : `${names.slice(0, -1).map((n) => `'${n}'`).join(", ")} and '${names[names.length - 1]}'`;
      const targetName = decls[edge.target]!.name;
      // The field's own declaration span, from the AST the layout came from.
      const fieldDecl = decls[source]!.fields.find((f) => f.name === edge.field);
      this.warning(
        `structs ${joined} reference each other through strong fields — a reference cycle reference counting cannot free; make one direction weak: declare '${edge.field}' as 'Weak[${targetName}]' in struct '${decls[source]!.name}' (store it with 'Weak.new', read it back with '.upgrade()')`,
        fieldDecl?.span ?? decls[source]!.nameSpan,
        CYCLE_LINT_CODE,
      );
    }
  }

  pushScope(): void {
    this.scope.push(new Map());
    this.frozenUndo.push([]);
  }

  popScope(): void {
    this.scope.pop();
    const undo = this.frozenUndo.pop();
    if (undo !== undefined) {
      for (let i = undo.length - 1; i >= 0; i--) undo[i]!();
    }
  }

  declareLocal(
    name: string,
    type: RhoType,
    mutable: boolean,
    span: Span,
    letStmt?: LetStmt,
    deferred = false,
    isParameter = false,
  ): void {
    this.lintName(name, span, "local");
    this.scope[this.scope.length - 1]!.set(name, {
      type,
      mutable,
      span,
      scopeIndex: this.scope.length - 1,
      id: this.nextBindingId++,
      moved: false,
      boxed: false,
      deferred,
      // The written name, kept past the scope's pop: the diagnostics that
      // name a root owner after its block ended (the slice-value escape law
      // fires at the if/match/block join, where the arm's scopes have
      // already been popped) still speak the binding's spelling.
      name,
      ...(isParameter ? { isParameter: true } : {}),
      letStmt,
      // A slice binding starts with the whole function as its owner scope:
      // parameters read "the caller's owner outlives the call by
      // construction" (scope 0 is the outermost answer the law can compare
      // against), and every view-creating `let` overwrites this with the
      // initializer's inherited owner scope right after the declaration.
      ...(isSlice(type) ? { sliceOwnerScope: 0 } : {}),
    });
    // A slice PARAMETER is its own root owner — the slice-return law
    // reads the chain's root through this seat (a re-slice of a slice
    // parameter is returnable; a re-slice of a local slice is not).
    if (isParameter && isSlice(type)) {
      const created = this.scope[this.scope.length - 1]!.get(name);
      if (created !== undefined) created.sliceRootOwners = [created];
    }
    // A deferred declaration starts unassigned — the one state its
    // declaration position can ever answer with.
    if (deferred) this.flow.record(span.start, false);
  }

  lookupLocal(name: string): LocalVar | undefined {
    for (let i = this.scope.length - 1; i >= 0; i--) {
      const found = this.scope[i]!.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * The identifiers a mistyped name in this scope most plausibly meant: every
   * local binding in scope, the top-level constants, and the function names
   * (a bare function name is a first-class value here, so a typo'd call reads
   * as an undefined variable when it is used as a value). Error-path only —
   * the walk touches every scope frame and both name tables, so nothing on
   * the check's hot path consults it. The `did-you-mean` clause a caller
   * appends from this is the same voice every suggestion in the compiler
   * speaks: `— did you mean 'count'?`. Budget gate: a tape already at the cap
   * drops whatever this name's raise would record, so the walk is pure waste
   * there — the callers raise through `error` immediately after, which
   * applies the same condition, and nothing between the two moves the tape.
   * The iterables go in directly in the same order the concatenated list had.
   */
  suggestIdentifiers(name: string): string | undefined {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) return undefined;
    return closestName(
      name,
      ...this.scope.map((frame) => frame.keys()),
      this.consts.keys(),
      this.functions.keys(),
      this.genericFns.keys(),
    );
  }

  /** The `— did you mean 'x'?` clause, or the empty string when nothing fires. */
  didYouMean(name: string, candidates: Iterable<string>): string {
    return suggestionClause(name, candidates);
  }

  /** The clause over the whole identifier pool (`suggestIdentifiers`). */
  suggestClause(name: string): string {
    const suggestion = this.suggestIdentifiers(name);
    return suggestion !== undefined ? ` — did you mean '${suggestion}'?` : "";
  }

  /**
   * The method names a receiver's type carries: the user impl surface keyed
   * under its spelled name, plus the built-in table's surface for the
   * receiver's kind (the same tables `rho doc --builtins` renders). The pool
   * behind a has-no-method did-you-mean — a typo'd method name sits one
   * transposition from a real one (`sortWithh` -> `sortWith`) more often
   * than from anything else. Error-path only.
   */
  suggestMethodName(recvType: RhoType, tName: string, methodName: string): string {
    const candidates: string[] = [];
    const user = this.methods.get(tName);
    if (user !== undefined) candidates.push(...user.keys());
    const builtinKey = this.builtinMethodSurfaceKey(recvType);
    if (builtinKey !== undefined) {
      const surface = builtinMethodsOf(builtinKey);
      if (surface !== undefined) candidates.push(...surface.methods.map((m) => m.name));
    }
    return this.didYouMean(methodName, candidates);
  }

  /**
   * The `enum 'E' has no variant 'V'` message with the did-you-mean clause
   * over the enum's variants — every spelling site of that refusal speaks it,
   * so a typo'd variant gets the same hint whichever path resolved the enum.
   */
  noVariantMessage(
    enumName: string,
    variantName: string,
    variants: readonly { name: string }[],
  ): string {
    return `enum '${enumName}' has no variant '${variantName}'${this.didYouMean(variantName, variants.map((v) => v.name))}`;
  }

  /** The built-in method table's key for a receiver kind, or undefined when it has no surface. */
  builtinMethodSurfaceKey(recvType: RhoType): string | undefined {
    switch (recvType.kind) {
      case "prim":
        return recvType.name === "string" ||
          recvType.name === "i32" ||
          recvType.name === "i64" ||
          recvType.name === "f32" ||
          recvType.name === "f64"
          ? recvType.name
          : undefined;
      case "bytes":
        return "Bytes";
      case "array":
        return "Array[T]";
      case "map":
        return "Map[K, V]";
      case "set":
        return "Set[T]";
      case "weak":
        return "Weak[T]";
      case "struct":
        if (recvType.def.fixArray !== undefined) return "[T; N]";
        if ((recvType.def as { slice?: unknown }).slice !== undefined) return "Slice[T]";
        return undefined;
      case "enum": {
        if (recvType.def.genericBase === "Option") return "Option[T]";
        if (recvType.def.genericBase === "Result") return "Result[T, E]";
        return undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * The refusal for a method call whose name the receiver's builtin surface
   * carries with a different argument count: `method 'Array[i32].push'
   * expects 1 argument(s), found 2` — the arity family's own voice, so a
   * miscounted call never reads as the no-method line (the method exists;
   * the count is what refuses). Undefined when the name is not on the
   * surface (the generic no-method answer with its did-you-mean stands) or
   * when the count matches (the call belongs to the surface dispatch). The
   * expected count is `builtins-doc`'s signature — the arity truth the docs
   * render — so a surface change that moves a method's arity moves this
   * refusal with it.
   */
  builtinArityRefusal(recvType: RhoType, tName: string, methodName: string, found: number): string | undefined {
    const surfaceKey = this.builtinMethodSurfaceKey(recvType);
    if (surfaceKey === undefined) return undefined;
    const spec = builtinMethodsOf(surfaceKey)?.methods.find((m) => m.name === methodName);
    if (spec === undefined) return undefined;
    return `method '${tName}.${methodName}' expects ${builtinSignatureArgCount(spec.signature)} argument(s), found ${found}`;
  }

  isAggregateType(type: RhoType): boolean {
    return type.kind === "struct" || type.kind === "enum";
  }

  /**
   * Account for a reference to a local binding: record captures into every
   * enclosing closure the reference crosses, and enforce the capture rules.
   *
   * Capture discipline (documented for 0.1):
   * - Value-typed captures (i32, i64, f32, f64, byte, bool, char) are copied
   *   into the closure object at creation.
   * - Reference-sharing heap types (string, array, map, set, bytes, weak,
   *   closures) are captured with a reference-count bump: the original stays
   *   usable afterwards.
   * - Struct and enum captures MOVE the value into the closure object. The
   *   original variable is invalidated; any later use is a "moved into a
   *   closure" error. A struct/enum declared outside a loop body cannot be
   *   moved into a closure created inside that loop (the next iteration would
   *   read a moved-out variable); per-iteration bindings are fine.
   * - Capturing a `let mut` variable BOXES it: the variable's value moves into
   *   a heap cell at the declaration, the enclosing function reads and writes
   *   through the cell, and every capturing closure holds a strong reference
   *   to the same cell. Writes through the capture are allowed, and all parties
   *   observe each other's writes. The cell dies with the last reference
   *   (function frame or escaping closure environment).
   * - When an enclosing closure already captured the binding, an inner
   *   closure's capture sources from that environment (a fresh reference), so
   *   it never consumes the original and never errors on reuse.
   */
  noteLocalUse(binding: LocalVar, name: string, span: Span): void {
    // Definite assignment: a deferred binding read before its initializing
    // assignment is an error on EVERY path shape the flow state knows about
    // (straight-line, branch joins, loops — see checkBlock and the branch
    // checkers). The message names the rule, not the machinery: reads of an
    // unassigned binding are what this is for.
    if (binding.deferred) {
      const assigned = this.assignedFlow.has(binding.id);
      // The read's exact state is answerable for later (hover).
      this.flow.record(span.start, assigned);
      if (!assigned) {
        this.error(
          `cannot use '${name}': it is not assigned yet — a 'let ${name}: ...' binding starts unassigned and reads only after its first assignment`,
          span,
          "E0215",
        );
        return;
      }
    }
    // The recorder stack is push/pop-scoped (one recorder per enclosing
    // closure literal being checked), so an empty stack is exactly "no
    // closure anywhere up the frame stack can capture this binding" — the
    // filter below would answer empty. Hand the existing no-active branch a
    // shared empty array instead of allocating a fresh one per local read.
    const recorders = this.captureRecorders;
    const active =
      recorders.length === 0
        ? NO_CAPTURE_RECORDERS
        : recorders.filter((r) => r.baseDepth > binding.scopeIndex);
    if (active.length === 0) {
      if (binding.moved) {
        if (binding.movedKind === "slice") {
          // An observing read under the guard (`s.len()`, `s[i]`, `s.get(i)`):
          // the binding keeps its owned reference until scope end, so a read
          // of the header or one element observes the region the view
          // borrows without extending the view or touching the reference —
          // allowed. Every non-read use (push, set, reassignment, a second
          // root view, a move into a call) still refuses below.
          if (this.sliceOwnerReadDepth === 0) {
            this.error(
              `cannot use '${name}': it was moved into a slice view and no longer accepts mutating or moving uses here — one binding yields one root view, and only reads ('${name}.len()', '${name}[i]') observe it; re-slice the view ('s[a..b]') instead`,
              span,
              "E0208",
            );
          }
        } else if (binding.movedKind === "await") {
          // The async single-delivery law: the first await consumed the
          // future (the delivery needs one awaiter — a second would silently
          // drop the first). The refusal names the await as the mover.
          this.error(
            `cannot use '${name}': an await already consumed this future — one delivery per future, and a second await would silently drop the first awaiter; bind the second completion through a new call`,
            span,
            "E0230",
          );
        } else {
          this.error(
            `cannot use '${name}': it was moved into a closure and is no longer usable here`,
            span,
            "E0230",
          );
        }
      }
      return;
    }

    // A mut method's `self` is the borrowed receiver: struct captures MOVE
    // their value into the closure object, and the borrowed slot is never
    // consumed — handing it to a closure would strand the caller's object.
    // Copy what the closure needs before creating it (`let snap = self.n;`).
    if (binding.isMutSelfRecv === true) {
      this.error(
        `cannot capture 'self' in a closure inside a mut method: 'self' is the borrowed receiver and a struct capture moves its value into the closure — copy the fields the closure needs first (e.g. 'let snapshot = self.n;') and capture that`,
        span,
        "E0217",
      );
      return;
    }

    // A `let mut` variable referenced by any closure becomes a shared mutable
    // cell. The capture's env slot holds the cell pointer; recording it is
    // idempotent per binding, so later references (reads, writes, or captures
    // by further closures) all see the same boxed law.
    // An INLINE GROUP capture (a value struct, an inline enum, or a SIMD
    // vector value — the 16-byte capture word) rides the env object too: the
    // group-capture layout packs the member words into the
    // capture span (`layoutClosureCaptures` is group-aware — one slot per
    // member under the same alignment rule struct fields keep, a vector
    // member at its 16-byte alignment), the creation
    // stores them member-wise, and every read copies them back out — no heap
    // object, no RC word per capture. The aggregate law below moves the
    // value (a `let mut` one boxes into a cell whose field is the group).
    if (isSlice(binding.type)) {
      // The dispatch answered for slices (E0222, refused — never moved:
      // a slice is a pure three-word value, and the env object may outlive
      // the owner's frame entirely). The inline groups outside its cover
      // cover fall through to the capture law above.
      this.refuseSlicePlacement(binding.type, span, "closure capture");
      return;
    }
    if (isPackedView(binding.type)) {
      // A packed-struct view captures NOWHERE (E0222): its two words are a
      // borrowed address — the region pointer plus the view offset — and a
      // closure object may outlive the bytes binding's frame entirely, so
      // the copy would read and write a dropped region. The fields are the
      // surface: copy them out first ('let x = v.field;') and capture the
      // copies.
      this.error(
        `cannot capture a view '${typeName(binding.type)}' in a closure: the view's words are a borrowed address over the Bytes it was created from, and the closure may outlive that binding's frame — copy the fields out first ('let x = v.field;') and capture the copies, or pass the fields as closure parameters`,
        span,
        "E0222",
      );
      return;
    }
    // A mutable binding with no `let` statement (a `mut` parameter, a `for
    // mut` element, a `let mut` destructure) captures as a plain value here
    // — reads through the capture see the moved value, exactly the
    // struct-capture law. The WRITE through such a capture is the refused
    // shape: `boxBinding` has no lowerer key without the declaring let, so
    // the write path (placeMutabilityError) refuses it instead of silently
    // losing it.
    this.boxBinding(binding);

    const capture = this.captureOf(binding, name);

    const chainHas = active.some((r) => r.has.has(binding.id));
    if (chainHas) {
      // An enclosing closure already holds the value; inner captures take a
      // fresh reference from that environment.
      this.recordInto(active, binding, capture);
      return;
    }

    if (binding.moved && !(binding.movedBy !== undefined && binding.movedBy === this.closureBodyChecking)) {
      if (binding.movedKind === "slice") {
        this.error(
          `cannot use '${name}': it was moved into a slice view and is no longer usable here — one binding yields one root view; re-slice the view ('s[a..b]') instead`,
          span,
          "E0208",
        );
      } else if (binding.movedKind === "await") {
        this.error(
          `cannot use '${name}': an await already consumed this future — one delivery per future, and a second await would silently drop the first awaiter; bind the second completion through a new call`,
          span,
          "E0230",
        );
      } else {
        this.error(
          `cannot use '${name}': it was moved into a closure and is no longer usable here`,
          span,
          "E0230",
        );
      }
      return;
    }

    this.recordInto(active, binding, capture);

    if (binding.boxed) {
      // Boxed captures never move and are never loop-restricted: the cell (not
      // the value) is what crosses into the closure, and per-iteration cells
      // are freshly allocated at the declaration.
      return;
    }

    if (this.isAggregateType(binding.type)) {
      binding.moved = true;
      if (this.closureBodyChecking !== undefined) binding.movedBy = this.closureBodyChecking;
      if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
        this.error(
          `cannot move '${name}' into a closure inside a loop; '${name}' is declared outside the loop body and would be read again after being moved`,
          span,
          "E0230",
        );
      }
    }
  }

  /** Add `capture` to every recorder in `active` that does not have the binding yet. */
  recordInto(active: CaptureRecorder[], binding: LocalVar, capture: ClosureCapture): void {
    for (const r of active) {
      if (!r.has.has(binding.id)) {
        r.has.add(binding.id);
        r.captures.push(capture);
      }
    }
  }

  /** The env-slot record a capture of `binding` takes (value or cell). */
  captureOf(binding: LocalVar, name: string): ClosureCapture {
    if (binding.boxed) {
      const cell = this.ctx.cellDef(binding.type);
      return {
        name,
        type: { kind: "struct", def: cell },
        boxed: true,
        valueType: binding.type,
      };
    }
    return { name, type: binding.type };
  }

  /**
   * Whether a binding lives outside every closure body being checked, i.e.
   * assigning to it from the current position would write through a capture.
   * Based on scope position, not on whether the capture was recorded yet, so
   * an assignment that is the FIRST reference inside the body is diagnosed as
   * a captured write too.
   */
  capturedByActiveChain(binding: LocalVar): boolean {
    return this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
  }

  /**
   * Box a `let mut` binding into a shared heap cell (the mutable-capture
   * representation). Immutable bindings and parameters are never boxed.
   * Idempotent; records the cell layout for the lowerer.
   */
  boxBinding(binding: LocalVar): void {
    if (!binding.mutable || binding.boxed || binding.letStmt === undefined) return;
    binding.boxed = true;
    this.boxedLocals.set(binding.letStmt, this.ctx.cellDef(binding.type));
  }

  /**
   * Whether a WRITE through `binding` from inside a capturing closure is
   * REFUSED with the error already on the tape: a mutable binding with no
   * `let` statement — a `let mut` destructured element, a `mut` parameter, a
   * `for mut` destructure — has no lowerer key to box with (`boxedLocals`
   * hangs off the declaring statement), so the closure would write its own
   * copy and the mutation would be silently lost. Read-only captures stay
   * legal: the value capture moves the value into the env like any struct
   * capture, and the graphics unit passes `mut` receivers through closures
   * that way.
   */
  refuseUnboxableMutableCapture(binding: LocalVar, name: string, span: Span): boolean {
    if (!binding.mutable || binding.letStmt !== undefined) return false;
    if (binding.captureRefused === true) return true;
    binding.captureRefused = true;
    this.error(
      `cannot write through captured variable '${name}': the binding is mutable but no single cell can carry the mutation (only a 'let mut x' declaration boxes into one) — each closure would write its own copy and the mutation would be silently lost; bind the value to a plain 'let mut' first ('let mut v = ${name};')`,
      span,
      "E0217",
    );
    return true;
  }

};
}
