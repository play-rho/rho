/**
 * Member (dot) completion: receiver resolution from the checker's types and
 * the locals, builtin and impl method tables, constructor sugar, qualified
 * enum/module members and the dot-repair hook.
 */

import {
  ARRAY_METHODS,
  builtinConstructorsOf,
  BYTES_METHODS,
  F32_METHODS,
  F64_METHODS,
  FIXARRAY_METHODS,
  hasConstructorSugar,
  I32_METHODS,
  RANGE_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  resolveMethodDocumentation,
  RESULT_METHODS,
  SET_METHODS,
  SLICE_METHODS,
  STRING_METHODS,
  type BuiltinMethodSpec,
} from "@play-rho/compiler/builtins-doc";
import { traitMethodSignature } from "./completion.js";
import type { BlockExpr, CheckResult, FnDecl, RhoType, TraitDecl, TypeExpr } from "./compiler-types.js";
import {
  CompletionItemKind,
  constructorCompletionItems,
  formatEnumDecl,
  formatFnSignature,
  formatRhoType,
  formatStructDecl,
  formatTypeExpr,
  formatVariantSignature,
  rhoMarkdown,
  type AnalysisDoc,
  type CompletionItem,
  type Hover,
  type LspRange,
} from "./doc.js";
import {
  constDeclSignature,
  findEnumDecl,
  findIdentBeforeOffset,
  findStructDecl,
  formatTraitDecl,
} from "./locals.js";
import {
  findAstContext,
  findEnclosingFn,
  resolveEnumDefByName,
  resolveStructDefByName,
  visibleLocalAt,
} from "./visibility-index.js";
import { importedModule, importedModuleFiles } from "./hover.js";
import { paramsOfLabel } from "./signature-help.js";

/**
 * The type the expression before a `.` resolves to, as far as completions
 * need it: a user type by name, a builtin collection shape with its concrete
 * type arguments where the checker resolved them, or one of the primitive
 * receivers that carry builtin methods (string, f64, f32).
 */
type ReceiverInfo =
  | { kind: "struct"; name: string; future?: { result: RhoType } }
  | { kind: "enum"; name: string }
  | { kind: "tuple"; type: RhoType }
  /** Mid-edit fallback: a tuple literal whose element count is visible but whose types are not (the program does not typecheck yet). */
  | { kind: "tupleShape"; count: number }
  | { kind: "string" }
  | { kind: "f64" }
  | { kind: "f32" }
  | { kind: "i64" }
  | { kind: "i32" }
  | { kind: "bytes" }
  | { kind: "array"; typeArgs?: RhoType[] }
  /** A fixed array `[T; N]`: the one-method surface (`toArray`). */
  | { kind: "fixarray"; elem: RhoType }
  /**
   * A slice view `Slice[T]`: the three-method view surface. `elem` is the
   * checker's element type; the mid-edit text path knows only the `Slice[`
   * spelling, so the generic parameter stands until the checker answers.
   */
  | { kind: "slice"; elem?: RhoType }
  | { kind: "set"; typeArgs?: RhoType[] }
  | { kind: "map"; typeArgs?: RhoType[] }
  | { kind: "option"; typeArgs?: RhoType[] }
  | { kind: "result"; typeArgs?: RhoType[] }
  /** The compiler-provided Range value struct: the four inline fields plus the walk methods. */
  | { kind: "range" };

export function receiverOfRhoType(type: RhoType): ReceiverInfo | undefined {
  switch (type.kind) {
    case "prim":
      if (type.name === "string") return { kind: "string" };
      if (type.name === "f64") return { kind: "f64" };
      if (type.name === "f32") return { kind: "f32" };
      if (type.name === "i64") return { kind: "i64" };
      if (type.name === "i32") return { kind: "i32" };
      return undefined;
    case "struct":
      if (type.def.isTuple) return { kind: "tuple", type };
      if (type.def.slice !== undefined) return { kind: "slice", elem: type.def.slice.elem };
      if (type.def.fixArray !== undefined) return { kind: "fixarray", elem: type.def.fixArray.elem };
      if (type.def.future !== undefined) return { kind: "struct", name: type.def.name, future: type.def.future };
      // The compiler-provided Range rides its own surface — the walk methods
      // are the compiler's (no impl block in the document answers them).
      if (type.def.name === "Range" && type.def.value === true) return { kind: "range" };
      return { kind: "struct", name: type.def.name };
    case "enum":
      if (type.def.genericBase === "Option") return { kind: "option", typeArgs: type.def.typeArgs ?? [] };
      if (type.def.genericBase === "Result") return { kind: "result", typeArgs: type.def.typeArgs ?? [] };
      return { kind: "enum", name: type.def.name };
    case "array":
      return { kind: "array", typeArgs: [type.elem] };
    case "bytes":
      return { kind: "bytes" };
    case "map":
      return { kind: "map", typeArgs: [type.key, type.val] };
    case "set":
      return { kind: "set", typeArgs: [type.elem] };
    default:
      return undefined;
  }
}

/**
 * The receiver's source text when the checker-typed field access's object is
 * a plain identifier (`s.` — the receiver IS `s`), undefined for any bigger
 * expression (`s.trim().`, `make().`) whose spelling a call's first argument
 * cannot reuse blind.
 */
function contextReceiverIdentText(doc: AnalysisDoc, offset: number): string | undefined {
  const ctx = findAstContext(doc.module, offset);
  return ctx?.kind === "fieldAccess" && ctx.object.kind === "IdentExpr"
    ? ctx.object.name
    : undefined;
}

/**
 * The receiver's type straight off the checker: when the cursor sits in the
 * member name of a field access, the accessed object's resolved type is the
 * receiver — whatever expression it is (`self.x`, `make().`, `a.b.`), not
 * just a local's name.
 */
function receiverFromContext(doc: AnalysisDoc, offset: number): ReceiverInfo | undefined {
  if (doc.analysis === undefined) return undefined;
  const ctx = findAstContext(doc.module, offset);
  if (ctx === undefined || ctx.kind !== "fieldAccess") return undefined;
  const type = doc.analysis.typeOf.get(ctx.object);
  return type !== undefined ? receiverOfRhoType(type) : undefined;
}

/**
 * The receiver's type from the identifier before the dot, read out of the
 * visible local's resolved type. This path works while the program is
 * mid-edit (`let a = p.` does not parse, so there is no field access whose
 * object the checker has typed) — it only needs the tokens and the scope.
 */
function receiverFromLocal(doc: AnalysisDoc, dotOffset: number): ReceiverInfo | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined) return undefined;
  const enclosingFn = findEnclosingFn(doc.module, dotOffset);
  if (enclosingFn === undefined) return undefined;
  const local = visibleLocalAt(enclosingFn, dotOffset, receiverToken.text, doc.analysis);
  if (local === undefined) return undefined;
  if (local.resolvedType !== undefined) return receiverOfRhoType(local.resolvedType);
  // The checker has not run (a broken program mid-edit): read the shape off
  // the printed type of the binding's declaration.
  const text = local.typeText;
  if (text.startsWith("Array[")) return { kind: "array" };
  if (text.startsWith("Slice[")) return { kind: "slice" };
  if (text.startsWith("Map[")) return { kind: "map" };
  if (text.startsWith("Set[")) return { kind: "set" };
  if (text.startsWith("Option[")) return { kind: "option" };
  if (text.startsWith("Result[")) return { kind: "result" };
  if (text === "Bytes") return { kind: "bytes" };
  if (text === "Range") return { kind: "range" };
  if (text === "string") return { kind: "string" };
  if (text === "f64") return { kind: "f64" };
  if (text === "f32") return { kind: "f32" };
  if (text === "i64") return { kind: "i64" };
  if (text === "i32") return { kind: "i32" };
  if (findStructDecl(doc.module, text) !== undefined) return { kind: "struct", name: text };
  if (findEnumDecl(doc.module, text) !== undefined) return { kind: "enum", name: text };
  // A tuple binding mid-edit: the shape comes straight off the initializer's
  // tuple literal, whose element count is all the field labels need.
  const count = tupleInitShape(enclosingFn, receiverToken.text, dotOffset);
  if (count !== undefined) return { kind: "tupleShape", count };
  return undefined;
}

/**
 * The element count of the tuple literal a `let` binding was initialized
 * from, found in the enclosing function before `before`. This is the
 * mid-edit path: the program does not typecheck, so there is no resolved
 * type to read — only the literal's shape.
 */
function tupleInitShape(fn: FnDecl, name: string, before: number): number | undefined {
  const visitBlock = (block: BlockExpr): number | undefined => {
    for (const stmt of block.stmts) {
      if (stmt.span.start > before) return undefined;
      if (stmt.kind === "LetStmt") {
        if (
          stmt.name === name &&
          stmt.destructure === undefined &&
          stmt.init.kind === "TupleExpr" &&
          stmt.init.span.end <= before
        ) {
          return stmt.init.elems.length;
        }
      } else if (stmt.kind === "WhileStmt") {
        const inBody = visitBlock(stmt.body);
        if (inBody !== undefined) return inBody;
      } else if (stmt.kind === "ForStmt") {
        const inBody = visitBlock(stmt.body);
        if (inBody !== undefined) return inBody;
      }
    }
    return undefined;
  };
  return visitBlock(fn.body);
}

/** Replace the receiver type's parameter names with their concrete types. */
function substituteTypeNames(
  signature: string,
  names: readonly string[],
  args: RhoType[] | undefined,
): string {
  if (args === undefined) return signature;
  let result = signature;
  for (let i = 0; i < names.length && i < args.length; i++) {
    result = result.replace(new RegExp(`\\b${names[i]}\\b`, "g"), formatRhoType(args[i]!));
  }
  return result;
}

/**
 * The hover of a builtin primitive method (`x.sqrt()`, `x.checked_add(y)`):
 * the signature spelled with the receiver's own type, the same text the
 * after-dot completions show. Null when the receiver is not an f64/f32/i64/
 * i32 or the name is not one of the checker's builtin methods for it.
 */
export function hoverForFloatMethod(
  objType: RhoType | undefined,
  methodName: string,
  range: LspRange,
): Hover | null {
  if (objType?.kind !== "prim") return null;
  const methods =
    objType.name === "f64"
      ? F64_METHODS
      : objType.name === "f32"
        ? F32_METHODS
        : objType.name === "i64"
          ? I64_METHODS
          : objType.name === "i32"
            ? I32_METHODS
            : undefined;
  if (methods === undefined) return null;
  const spec = methods.find((candidate) => candidate.name === methodName);
  if (spec === undefined) return null;
  return { contents: rhoMarkdown(spec.signature, resolveMethodDocumentation(spec)), range };
}

/** The builtin methods of a string/Array/Bytes/Map/Set/f32/f64 receiver. */
function builtinMethodCompletions(receiver: ReceiverInfo): CompletionItem[] {
  let methods: readonly BuiltinMethodSpec[];
  let typeParamNames: readonly string[] = [];
  let typeArgs: RhoType[] | undefined;
  switch (receiver.kind) {
    case "string":
      methods = STRING_METHODS;
      break;
    case "array":
      methods = ARRAY_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "fixarray":
      methods = FIXARRAY_METHODS;
      typeParamNames = ["T"];
      typeArgs = [receiver.elem];
      break;
    case "slice":
      methods = SLICE_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.elem !== undefined ? [receiver.elem] : undefined;
      break;
    case "bytes":
      methods = BYTES_METHODS;
      break;
    case "map":
      methods = MAP_METHODS;
      typeParamNames = ["K", "V"];
      typeArgs = receiver.typeArgs;
      break;
    case "set":
      methods = SET_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "option":
      methods = OPTION_METHODS;
      typeParamNames = ["T"];
      typeArgs = receiver.typeArgs;
      break;
    case "result":
      methods = RESULT_METHODS;
      typeParamNames = ["T", "E"];
      typeArgs = receiver.typeArgs;
      break;
    case "range":
      methods = RANGE_METHODS;
      break;
    case "f64":
      methods = F64_METHODS;
      break;
    case "f32":
      methods = F32_METHODS;
      break;
    case "i64":
      methods = I64_METHODS;
      break;
    case "i32":
      methods = I32_METHODS;
      break;
    default:
      return [];
  }
  return methods.map((spec) => {
    const item: CompletionItem = {
      label: spec.name,
      kind: CompletionItemKind.Method,
      detail: substituteTypeNames(spec.signature, typeParamNames, typeArgs),
      ...methodCallFields(spec.signature),
      // The same resolution law hover and `rho doc --builtins` follow: a
      // linked entry (`charAt`, `getOr`) completes with the linked builtin's
      // contract, so the picker never ships a bare detail line.
      documentation: resolveMethodDocumentation(spec),
    };
    return item;
  });
}

/**
 * The insert fields a method's completion carries: the call shape as an LSP
 * snippet, one named tab stop per parameter (`get(${1:index})$0`) and the
 * final cursor after the closing paren — picking `push` writes the whole
 * call, not just the name. The names come from the shown signature (`fn
 * get(index: i32) -> T`), so a snippet the checker typed concrete arguments
 * into (`fn set(key: string, value: i32)`) still reads like its own
 * parameter list. Both callers spell the label `fn name(...)`; a signature
 * without the paren pair inserts nothing.
 */
function methodCallFields(signature: string): Pick<CompletionItem, "insertText" | "insertTextFormat"> {
  const open = signature.indexOf("(");
  if (open === -1) return { insertTextFormat: 2, insertText: "" };
  const stops = (paramsOfLabel(signature) ?? []).map((span, index) => {
    // `${1:name}` — one tab stop per parameter, spelled from pieces so the
    // template syntax never reads as the TypeScript interpolation around it.
    const placeholder = signature.slice(span[0], span[1]).split(":")[0]!.trim();
    return "${" + (index + 1) + ":" + placeholder + "}";
  });
  return {
    insertTextFormat: 2,
    insertText: `${signature.slice(3, open).trim()}(${stops.join(", ")})$0`,
  };
}

/**
 * The methods the document's impl blocks provide for `typeName` (a struct or
 * an enum): every method of an `impl TypeName` or `impl Trait for TypeName`
 * block, with `self` left out of the shown arguments. An inherent and a
 * trait method of the same name appear once, inherent first.
 *
 * `typeName` may be the checker's monomorphized spelling (`Pair[i32]`) while
 * the impl blocks are authored over the generic type (`impl Pair[T]`), so the
 * match is on the base name and the impl's parameter names are substituted
 * with the receiver's concrete arguments in the shown signatures.
 */
function implMethodCompletions(doc: AnalysisDoc, typeName: string): CompletionItem[] {
  const targetName = baseTypeName(typeName);
  const receiverArgs = typeArgsText(typeName);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const pushMethod = (method: { name: string; params: { name: string; type: TypeExpr; isSelf?: boolean }[]; returnType?: TypeExpr; typeParams?: string[] }, paramNames: string[]): void => {
    if (method.name === "<error>" || seen.has(method.name)) return;
    // The value receiver resolves only the receiver members: a receiverless
    // member (`fn zero() -> Self`) answers through the type parameter alone
    // (`T.zero()`), never on a value, so it stays out of this list.
    if (method.params[0]?.isSelf !== true) return;
    seen.add(method.name);
    // `self` is the receiver: the shown signature starts at the first argument.
    const selfFirst = method.params[0]?.name === "self" ? 1 : 0;
    const params = method.params
      .slice(selfFirst)
      .map((p) => `${p.name}: ${formatTypeExpr(p.type)}`)
      .join(", ");
    const ret = method.returnType !== undefined ? formatTypeExpr(method.returnType) : "unit";
    // A method with type parameters of its own spells the list — the call
    // may pin it (`xs.map[string](...)`), so the detail shows the form.
    const own = method.typeParams !== undefined && method.typeParams.length > 0 ? `[${method.typeParams.join(", ")}]` : "";
    const detail = substituteTypeTexts(`fn ${method.name}${own}(${params}) -> ${ret}`, paramNames, receiverArgs);
    items.push({
      label: method.name,
      kind: CompletionItemKind.Method,
      detail,
      ...methodCallFields(detail),
    });
  };
  for (const item of doc.module.items) {
    if (item.kind === "ExtDecl") {
      // An ext block's methods join the target type's surface: listed beside
      // the type's own, found by the same lookup at the call site.
      if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
        continue;
      }
      for (const method of item.methods) pushMethod(method, []);
      continue;
    }
    if (item.kind !== "ImplDecl") continue;
    if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
      continue;
    }
    // The candidate gate's editor mirror: a block that bounds the type's
    // parameters lists its methods only where the receiver's type argument
    // carries the bounds — the same truth the checker resolves at the call,
    // where a dropped block's member refuses with the missing bound named.
    if (
      item.typeParams !== undefined &&
      item.typeParams.length > 0 &&
      item.typeParamBounds !== undefined &&
      item.typeParamBounds.length > 0
    ) {
      const carries = item.typeParamBounds.every((bound) => {
        const pos = item.typeParams!.indexOf(bound.param);
        const arg = receiverArgs?.[pos];
        if (arg === undefined) return false;
        return bound.traits.every((t) => srcBoundHoldsFor(doc, t.name, arg));
      });
      if (!carries) continue;
    }
    // The impl's own parameter names (`impl Pair[T]` -> `["T"]`): authored on
    // the target type's argument list, one plain name per parameter.
    const paramNames = item.targetType.typeArgs
      .filter((arg) => arg.kind === "NamedType" && arg.typeArgs.length === 0)
      .map((arg) => (arg as { name: string }).name);
    for (const method of item.methods) pushMethod(method, paramNames);
  }
  return items;
}

/**
 * The traits whose primitive answer the compiler itself provides: a bound
 * naming one of these holds for a primitive argument no source impl spells
 * (the operator and structural families).
 */
const SRC_BUILTIN_TRAIT_BASES = new Set([
  "Eq", "Cmp", "Show", "Clone", "Add", "Sub", "Mul", "Div", "Rem", "Neg",
  "BitAnd", "BitOr", "BitXor", "Shl", "Shr",
]);

const SRC_PRIMITIVES = new Set([
  "i32", "i64", "u32", "u64", "i8", "i16", "u16", "byte", "f32", "f64", "bool", "char", "string",
]);

/**
 * Whether the receiver's concrete argument carries a bound trait — the
 * source-level mirror of the checker's hasTraitImpl: an impl of the trait
 * targeting the argument (an exact concrete header, or the type's own
 * all-bare template form) answers yes. The compiler's per-instantiation
 * answer is the truth; this gate only hides what no visible impl could
 * satisfy, so the compiler-provided families keep their primitives listed.
 */
function srcBoundHoldsFor(doc: AnalysisDoc, traitName: string, argText: string): boolean {
  if (SRC_PRIMITIVES.has(argText) && SRC_BUILTIN_TRAIT_BASES.has(baseTypeName(traitName))) return true;
  for (const item of doc.module.items) {
    if (item.kind !== "ImplDecl" || item.traitName === undefined) continue;
    if (item.traitName !== traitName) continue;
    if (item.targetType.kind !== "NamedType") continue;
    if (baseTypeName(item.targetType.name) !== baseTypeName(argText)) continue;
    const args = item.targetType.typeArgs.map((a) => (a.kind === "NamedType" ? (a as { name: string }).name : ""));
    const blockParams = item.typeParams ?? [];
    const isTemplate = args.length > 0 && args.every((a, i) => a === blockParams[i]);
    if (isTemplate || item.targetType.name === argText) return true;
  }
  return false;
}

/**
 * The `showDefaults` key for a receiver whose Show impl is the
 * compiler-provided default printer: the same `typeName` spelling the
 * checker keys its method table by. Undefined for the receivers Show
 * cannot render through a default (`weak`, slices, fixed arrays, the
 * scalars).
 */
function showDefaultKey(receiver: ReceiverInfo): string | undefined {
  switch (receiver.kind) {
    case "struct":
    case "enum":
      return receiver.name;
    case "bytes":
      return "Bytes";
    case "tuple":
      return formatRhoType(receiver.type);
    case "array":
      return receiver.typeArgs === undefined ? undefined : `Array[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "map":
      return receiver.typeArgs === undefined ? undefined : `Map[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "set":
      return receiver.typeArgs === undefined ? undefined : `Set[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "option":
      return receiver.typeArgs === undefined ? undefined : `Option[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "result":
      return receiver.typeArgs === undefined ? undefined : `Result[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    default:
      return undefined;
  }
}

/**
 * The `show` completion for a receiver whose Show impl is the
 * compiler-provided default printer (no source `impl Show` block): the
 * checker's `showDefaults` set — the types a printer was materialized for
 * — is the truth, keyed by the same `typeName` spelling the checker keys
 * its method table by. Undefined when the receiver's type carries no
 * default (or never printed anywhere, which is the same set).
 */
function showDefaultCompletion(doc: AnalysisDoc, receiver: ReceiverInfo): CompletionItem | undefined {
  const defaults = doc.analysis?.showDefaults;
  if (defaults === undefined) return undefined;
  const key = showDefaultKey(receiver);
  if (key === undefined || !defaults.has(key)) return undefined;
  const detail = "fn show() -> string";
  return {
    label: "show",
    kind: CompletionItemKind.Method,
    detail,
    ...methodCallFields(detail),
  };
}

/**
 * The `show` hover for a receiver whose Show impl is the compiler-provided
 * default printer: the same `showDefaults` truth the completion reads, so
 * a call site on a default-printed type (`p.show()`, `[1].show()`) hovers
 * the trait's law signature even though no source impl block names it. A
 * source impl always wins — `methodHoverOf` consults this only after its
 * impl walk missed. Null when the type carries no materialized default.
 */
export function showDefaultHover(doc: AnalysisDoc, receiver: ReceiverInfo, range: LspRange): Hover | null {
  const defaults = doc.analysis?.showDefaults;
  if (defaults === undefined) return null;
  const key = showDefaultKey(receiver);
  if (key === undefined || !defaults.has(key)) return null;
  return {
    contents: rhoMarkdown(
      "fn show() -> string",
      "The compiler-provided Show printer for this type: `println` and `${...}` render through it. A user `impl Show for T { fn show(self) -> string }` replaces it.",
    ),
    range,
  };
}

/** The `show` completion, unless the source impls already offer one. */
function showCompletionUnlessListed(doc: AnalysisDoc, receiver: ReceiverInfo, items: CompletionItem[]): CompletionItem[] {
  if (items.some((item) => item.label === "show")) return items;
  const item = showDefaultCompletion(doc, receiver);
  return item === undefined ? items : [...items, item];
}

/**
 * The `eqDefaults`/`cmpDefaults` key for a receiver whose `Eq`/`Cmp` impl is
 * the compiler-provided structural walk: the same `typeName` spelling the
 * checker keys its method table by. Undefined for the receivers the walks
 * never synthesize over (the builtin collections, the scalars — their
 * operators are the language's own).
 */
function eqCmpDefaultKey(receiver: ReceiverInfo): string | undefined {
  switch (receiver.kind) {
    case "struct":
    case "enum":
      return receiver.name;
    case "tuple":
      return receiver.type.kind === "struct" ? formatRhoType(receiver.type) : undefined;
    case "option":
      return receiver.typeArgs === undefined ? undefined : `Option[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "result":
      return receiver.typeArgs === undefined ? undefined : `Result[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    default:
      return undefined;
  }
}

/**
 * The `eq`/`cmp` completions for a receiver whose impl is the compiler-
 * provided structural walk (no source impl block): the checker's
 * `eqDefaults`/`cmpDefaults` sets — the types a walk was materialized for —
 * are the truth, keyed like `showDefaults`. Both entries land only when a
 * compare site synthesized them, so an untouched type lists nothing.
 */
function eqCmpDefaultsUnlessListed(doc: AnalysisDoc, receiver: ReceiverInfo, items: CompletionItem[]): CompletionItem[] {
  const key = eqCmpDefaultKey(receiver);
  if (key === undefined) return items;
  const out = [...items];
  const labels = new Set(items.map((item) => item.label));
  if (!labels.has("eq") && doc.analysis?.eqDefaults?.has(key)) {
    const detail = `fn eq(other: ${key}) -> bool`;
    out.push({ label: "eq", kind: CompletionItemKind.Method, detail, ...methodCallFields(detail) });
  }
  if (!labels.has("cmp") && doc.analysis?.cmpDefaults?.has(key)) {
    const detail = `fn cmp(other: ${key}) -> i32`;
    out.push({ label: "cmp", kind: CompletionItemKind.Method, detail, ...methodCallFields(detail) });
  }
  return out;
}

/** The synthesized-walk completions beside the `show` fallback. */
function defaultImplCompletions(doc: AnalysisDoc, receiver: ReceiverInfo, items: CompletionItem[]): CompletionItem[] {
  return cloneDefaultsUnlessListed(
    doc,
    receiver,
    eqCmpDefaultsUnlessListed(doc, receiver, showCompletionUnlessListed(doc, receiver, items)),
  );
}

/**
 * The `cloneDefaults` key for a receiver whose `Clone` impl is the
 * compiler-provided deep copy: the same `typeName` spelling the checker
 * keys its method table by. Undefined for the receivers the copy never
 * synthesizes over (`Weak`, function values, trait objects, slices — the
 * types the deep-copy law refuses outright).
 */
function cloneDefaultKey(receiver: ReceiverInfo): string | undefined {
  switch (receiver.kind) {
    case "struct":
    case "enum":
      return receiver.name;
    case "bytes":
      return "Bytes";
    case "tuple":
      return receiver.type.kind === "struct" ? formatRhoType(receiver.type) : undefined;
    case "array":
      return receiver.typeArgs === undefined ? undefined : `Array[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "map":
      return receiver.typeArgs === undefined ? undefined : `Map[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "set":
      return receiver.typeArgs === undefined ? undefined : `Set[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "option":
      return receiver.typeArgs === undefined ? undefined : `Option[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    case "result":
      return receiver.typeArgs === undefined ? undefined : `Result[${receiver.typeArgs.map(formatRhoType).join(", ")}]`;
    default:
      return undefined;
  }
}

/**
 * The `clone` completion for a receiver whose impl is the compiler-provided
 * deep copy (no source impl block): the checker's `cloneDefaults` set — the
 * types a copy was materialized for — is the truth, keyed like
 * `showDefaults`. The entry lands only when a clone site synthesized it, so
 * an untouched type lists nothing.
 */
function cloneDefaultsUnlessListed(doc: AnalysisDoc, receiver: ReceiverInfo, items: CompletionItem[]): CompletionItem[] {
  const key = cloneDefaultKey(receiver);
  if (key === undefined || items.some((item) => item.label === "clone")) return items;
  if (!doc.analysis?.cloneDefaults?.has(key)) return items;
  const detail = `fn clone() -> ${key}`;
  return [...items, { label: "clone", kind: CompletionItemKind.Method, detail, ...methodCallFields(detail) }];
}

/**
 * The `clone` hover for a receiver whose impl is the compiler-provided deep
 * copy: the same `cloneDefaults` truth the completion reads. Answers only
 * for that method name — a source impl always wins (the caller consults
 * this after its impl walk missed). Null when the type carries no
 * materialized copy.
 */
export function cloneDefaultHover(doc: AnalysisDoc, receiver: ReceiverInfo, methodName: string, range: LspRange): Hover | null {
  if (methodName !== "clone") return null;
  const key = cloneDefaultKey(receiver);
  if (key === undefined) return null;
  if (!doc.analysis?.cloneDefaults?.has(key)) return null;
  return {
    contents: rhoMarkdown(
      `fn clone() -> ${key}`,
      "The compiler-provided deep copy for this type: the answer shares no heap object with the receiver (strings retain, collections clone their elements, value structs copy flat). A user `impl Clone for T` replaces it.",
    ),
    range,
  };
}

/**
 * The `eq`/`cmp` hover for a receiver whose impl is the compiler-provided
 * structural walk: the same `eqDefaults`/`cmpDefaults` truth the completions
 * read. Answers only for those two method names — a source impl always wins
 * (the caller consults this after its impl walk missed). Null when the name
 * is neither or the type carries no materialized walk.
 */
export function eqCmpDefaultHover(
  doc: AnalysisDoc,
  receiver: ReceiverInfo,
  methodName: string,
  range: LspRange,
): Hover | null {
  const key = eqCmpDefaultKey(receiver);
  if (key === undefined) return null;
  if (methodName === "eq" && doc.analysis?.eqDefaults?.has(key)) {
    return {
      contents: rhoMarkdown(
        `fn eq(other: ${key}) -> bool`,
        "The compiler-provided structural `Eq` walk for this type: member-wise `==` in declaration order (`==`/`!=` dispatch through it). A user `impl Eq for T` replaces it.",
      ),
      range,
    };
  }
  if (methodName === "cmp" && doc.analysis?.cmpDefaults?.has(key)) {
    return {
      contents: rhoMarkdown(
        `fn cmp(other: ${key}) -> i32`,
        "The compiler-provided structural `Cmp` walk for this type: lexicographic in declaration order, enums by tag then payload (the ordering operators compare its sign against zero). A user `impl Cmp for T` replaces it.",
      ),
      range,
    };
  }
  return null;
}

/** The type name without its generic arguments (`Pair[i32]` -> `Pair`). */
export function baseTypeName(name: string): string {
  const open = name.indexOf("[");
  return open === -1 ? name : name.slice(0, open);
}

/**
 * The concrete type arguments of a checker-resolved type name, as display
 * text (`Pair[i32]` -> `["i32"]`, `Map[i32, string]` -> `["i32", "string"]`).
 * Undefined when the name carries no argument list.
 */
function typeArgsText(name: string): string[] | undefined {
  const open = name.indexOf("[");
  if (open === -1 || !name.endsWith("]")) return undefined;
  const inner = name.slice(open + 1, name.length - 1);
  // Split on top-level commas: an argument may itself be generic
  // (`Pair[Array[i32]]` has one argument, not two).
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
    } else if (ch === "," && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return args;
}

/**
 * Replace the impl's parameter names with the receiver's concrete argument
 * types (`fn swap() -> Pair[T]` over receiver `Pair[i32]` -> `-> Pair[i32]`).
 * Without a resolved argument list the authored parameter names stay, which
 * is honest about what the impl block declares.
 */
function substituteTypeTexts(
  signature: string,
  names: readonly string[],
  args: readonly string[] | undefined,
): string {
  if (args === undefined) return signature;
  let result = signature;
  for (let i = 0; i < names.length && i < args.length; i++) {
    result = result.replace(new RegExp(`\\b${names[i]}\\b`, "g"), args[i]!);
  }
  return result;
}

/** The fields of the struct `structName`, checker layout when available. */
function fieldCompletionsOf(doc: AnalysisDoc, structName: string): CompletionItem[] {
  // A monomorphized receiver names its type with concrete arguments
  // (`pqueue.Heap[i32]`); the declaration is authored over the base name.
  const base = baseTypeName(structName);
  const structDecl = findStructDecl(doc.module, structName) ?? findStructDecl(doc.module, base);
  const structDef = resolveStructDefByName(doc, structName) ?? resolveStructDefByName(doc, base);
  if (structDef !== undefined && structDef.fields.length > 0) {
    return structDef.fields.map((f) => ({
      label: f.name,
      kind: CompletionItemKind.Field,
      detail: formatRhoType(f.type),
    }));
  }
  if (structDecl !== undefined) {
    return structDecl.fields.map((f) => ({
      label: f.name,
      kind: CompletionItemKind.Field,
      detail: formatTypeExpr(f.type),
    }));
  }
  return [];
}

/**
 * The receiverless members a bounded type parameter's bounds provide: the
 * ident before the dot names the enclosing generic declaration's type
 * parameter, and its bound traits — their supertraits included, read off
 * the source module's own declarations — list the members that take no
 * receiver. The call through the parameter (`T.zero()`, `T.load(buf, i)`)
 * is the one spelling a receiverless member resolves, so the after-dot
 * list is exactly that member set. Undefined when the ident names no
 * bounded parameter of the enclosing declaration.
 */
function boundParamMemberCompletions(doc: AnalysisDoc, dotOffset: number): CompletionItem[] | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined) return undefined;
  const enclosingFn = findEnclosingFn(doc.module, dotOffset);
  if (enclosingFn === undefined) return undefined;
  const params = enclosingFn.typeParams ?? [];
  if (!params.includes(receiverToken.text)) return undefined;
  const bound = (enclosingFn.typeParamBounds ?? []).find((b) => b.param === receiverToken.text);
  if (bound === undefined) return undefined;
  // The bound traits and their transitive supertraits, in bound order, read
  // off the module's own declarations — the same closure the checker's
  // bound-backed resolutions walk.
  const declared = new Map<string, TraitDecl>();
  for (const item of doc.module.items) {
    if (item.kind === "TraitDecl" && item.name !== "<error>") declared.set(item.name, item);
  }
  const ordered: TraitDecl[] = [];
  const entered = new Set<string>();
  const walk = (name: string): void => {
    if (entered.has(name)) return;
    entered.add(name);
    const decl = declared.get(baseTypeName(name));
    if (decl === undefined) return;
    ordered.push(decl);
    for (const sup of writtenSupertraits(decl)) walk(sup);
  };
  for (const t of bound.traits) walk(t.name);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const trait of ordered) {
    for (const method of trait.methods) {
      // A receiverless member is the set: `self` spelled nowhere. A
      // receiver member resolves on a value of the type, never through the
      // parameter, so it stays out of this list.
      if (method.params[0]?.isSelf === true) continue;
      if (method.name === "<error>" || seen.has(method.name)) continue;
      seen.add(method.name);
      const detail = traitMethodSignature(method);
      items.push({
        label: method.name,
        kind: CompletionItemKind.Method,
        detail,
        ...methodCallFields(detail),
      });
    }
  }
  return items.length > 0 ? items : undefined;
}

/** The written supertrait names of a source trait declaration. */
function writtenSupertraits(trait: TraitDecl): string[] {
  return (trait.supertraits ?? []).map((te) => (te as { name: string }).name);
}

/**
 * The error-recovery guess for a dot position whose receiver the analysis
 * cannot type: the identifier before the dot matches exactly ONE declared
 * type's name, case-insensitively — offer that type's member surface (the
 * one "did you mean this type" guess worth making). One match only: a
 * second candidate makes the guess a coin toss, and zero matches mean the
 * receiver names nothing the document declares. Undefined when the shape is
 * not an identifier or the match is not unique — the caller keeps its
 * previous answer for those.
 */
function membersOfCaseInsensitiveTypeMatch(
  doc: AnalysisDoc,
  dotOffset: number,
): CompletionItem[] | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined) return undefined;
  const typed = receiverToken.text.toLowerCase();
  let match: { kind: "struct" | "enum"; name: string } | undefined;
  for (const item of doc.module.items) {
    if (item.kind !== "StructDecl" && item.kind !== "EnumDecl") continue;
    if (item.name === "<error>" || item.name.toLowerCase() !== typed) continue;
    if (match !== undefined) return undefined;
    match = { kind: item.kind === "StructDecl" ? "struct" : "enum", name: item.name };
  }
  if (match === undefined) return undefined;
  return match.kind === "struct"
    ? [...fieldCompletionsOf(doc, match.name), ...implMethodCompletions(doc, match.name)]
    : implMethodCompletions(doc, match.name);
}

/**
 * The completions for a `.` at `dotOffset` with the caret at `cursorOffset`:
 * the receiver type's fields and methods, or undefined when the receiver's
 * type is unknown (the caller then offers the general completions). A struct
 * receiver lists its fields and then its impl blocks' methods; an enum
 * receiver lists its impl blocks' methods; builtin collections and the
 * f64/f32 primitives list their methods with concrete type arguments where
 * the checker resolved them — and a receiver that names a builtin collection
 * TYPE (`Map.`) offers the `Type.new()` constructor sugar, its arity forms
 * ranked as separate items.
 */
export function dotCompletions(
  doc: AnalysisDoc,
  dotOffset: number,
  cursorOffset: number,
  dotRepair?: DotRepairHook,
): CompletionItem[] | undefined {
  const fromContext = receiverFromContext(doc, cursorOffset);
  const receiver = fromContext ?? receiverFromLocal(doc, dotOffset);
  // The receiver's source text, when the expression before the dot IS a
  // plain name: the callable module completions pre-fill it as the call's
  // first argument. From the checker-typed path the name is the field
  // access's own object (`s.` recovers mid-edit, `s.trim().` is a bigger
  // expression whose last ident is a method name, not the receiver); from
  // the token path the ident before the dot is the receiver itself.
  const receiverIdentText =
    fromContext !== undefined
      ? contextReceiverIdentText(doc, cursorOffset)
      : findIdentBeforeOffset(doc.tokens, dotOffset)?.text;
  if (receiver === undefined) {
    // The fixed resolution order: a name that resolves to no VALUE may still
    // be a TYPE — an in-document enum's exact name answers its VARIANTS (the
    // qualifier surface the caller tries next), not the member machinery.
    // Declining here hands the dot to that branch; a case-insensitive
    // near-miss keeps the "did you mean this type" guess below.
    const head = findIdentBeforeOffset(doc.tokens, dotOffset)?.text;
    if (head !== undefined && findEnumDecl(doc.module, head) !== undefined) {
      return undefined;
    }
    // A receiver that names a builtin collection TYPE offers the `Type.new()`
    // sugar arities — ahead of the recovery guess, so `Array.` keeps its
    // constructor forms when no local shadows the name.
    const sugar = constructorCompletionsOnTypeName(doc, dotOffset);
    if (sugar !== undefined) return sugar;
    // A bounded type parameter's head (`T.` inside the generic body): the
    // bounds' receiverless members — supertraits included — are the member
    // set the call through the parameter resolves.
    const boundMembers = boundParamMemberCompletions(doc, dotOffset);
    if (boundMembers !== undefined) return boundMembers;
    // Error recovery — the receiver could not be typed. An identifier that
    // is one declared type's name, case-insensitively, completes that type's
    // members: the one "did you mean this type" guess worth making. Anything
    // else hands the question to the repair re-check (below) when the server
    // supplies one, and keeps the general answer when it declines.
    const recovered = membersOfCaseInsensitiveTypeMatch(doc, dotOffset);
    if (recovered !== undefined) return recovered;
    return repairedDotCompletions(doc, dotOffset, cursorOffset, dotRepair);
  }
  return dotCompletionsForReceiver(doc, receiver, dotOffset, receiverIdentText);
}

/**
 * The dot answer for a resolved receiver, shared by the direct paths and the
 * repair re-check: a struct's fields and impl methods, an enum's impl
 * methods, a tuple's positional elements, a builtin receiver's method table —
 * every list closed by the imported units' callable fns (the method-sugar
 * discovery surface) and the `show` fallback. Undefined keeps the caller's
 * fallback (the general list).
 */
function dotCompletionsForReceiver(
  doc: AnalysisDoc,
  receiver: ReceiverInfo,
  dotOffset: number,
  receiverIdentText: string | undefined,
): CompletionItem[] | undefined {
  if (receiver.kind === "range") {
    // The compiler-provided Range: the four inline fields and the walk
    // methods, no impl block in the document answering any of it.
    const fields: CompletionItem[] = [
      { label: "start", kind: CompletionItemKind.Field, detail: ".start: i32" },
      { label: "end", kind: CompletionItemKind.Field, detail: ".end: i32" },
      { label: "step", kind: CompletionItemKind.Field, detail: ".step: i32" },
      { label: "flags", kind: CompletionItemKind.Field, detail: ".flags: i32" },
    ];
    return defaultImplCompletions(
      doc,
      receiver,
      withCallableModuleFns(
        doc,
        receiver,
        [...fields, ...builtinMethodCompletions(receiver)],
        dotOffset,
        receiverIdentText,
      ),
    );
  }
  if (receiver.kind === "struct") {
    // A future's frame fields are the state machine's own (the checker
    // refuses field access), and the type carries no impls: the member
    // list is empty — the async surface is `await f` and `cancelled(f)`,
    // neither a member of the value.
    if (receiver.future !== undefined) return [];
    const items = [
      ...fieldCompletionsOf(doc, receiver.name),
      ...implMethodCompletions(doc, receiver.name),
    ];
    return defaultImplCompletions(
      doc,
      receiver,
      withCallableModuleFns(doc, receiver, items, dotOffset, receiverIdentText),
    );
  }
  if (receiver.kind === "enum") {
    return defaultImplCompletions(
      doc,
      receiver,
      withCallableModuleFns(doc, receiver, implMethodCompletions(doc, receiver.name), dotOffset, receiverIdentText),
    );
  }
  if (receiver.kind === "tuple") {
    // Tuple element access: positional fields `0..n-1` with the checker's
    // element types. Tuples have no methods, so this is the whole list.
    const tupleType = receiver.type;
    if (tupleType.kind !== "struct") return undefined;
    return tupleType.def.fields.map((field) => ({
      label: field.name,
      kind: CompletionItemKind.Field,
      detail: `.${field.name}: ${formatRhoType(field.type)}`,
    }));
  }
  if (receiver.kind === "tupleShape") {
    // Mid-edit: the labels are known, the element types are not yet.
    const items: CompletionItem[] = [];
    for (let i = 0; i < receiver.count; i++) {
      items.push({
        label: String(i),
        kind: CompletionItemKind.Field,
        detail: `.${i}: <unknown>`,
      });
    }
    return items;
  }
  return defaultImplCompletions(
    doc,
    receiver,
    withCallableModuleFns(doc, receiver, builtinMethodCompletions(receiver), dotOffset, receiverIdentText),
  );
}

/**
 * The hook the server supplies for the dot-completion repair: a re-check of a
 * patched source text with the document's own import resolution. The pure
 * analysis stays Node-free — the closure carries the disk resolver, the
 * manifest scopes and the dependency units; the playground passes none and
 * keeps the plain answer for the shapes only the repair can reach.
 */
export interface DotRepairHook {
  /** Re-check patched source; undefined when the check cannot run at all. */
  check: (patchedText: string) => CheckResult | undefined;
}

/** The member name the repair inserts after the dot. Anything but a keyword. */
const DOT_REPAIR_MEMBER = "rhoDotMember";

/**
 * The last-resort dot answer: the parser DROPPED the statement the dot lives
 * in (a dot followed by `,` or `)` inside an argument list recovers nothing —
 * `text.contains(s.trim()., "x")` mid-edit has no field access to read), so
 * no direct path can type the receiver. The repair re-checks a patched copy:
 * a placeholder member right after the dot, the partial member text dropped —
 * the repaired statement parses, the checker types the receiver expression,
 * and the SAME receiver machinery answers. Every span at or before the dot is
 * untouched by the patch, and the receiver's type comes from the checker's
 * own tables — the repair adds no acceptance law of its own. Undefined (keep
 * the general list) when no hook was supplied, the dot-to-cursor gap is not a
 * plain partial member name, the patched text still does not parse, or the
 * receiver's type cannot be read.
 */
function repairedDotCompletions(
  doc: AnalysisDoc,
  dotOffset: number,
  cursorOffset: number,
  repair?: DotRepairHook,
): CompletionItem[] | undefined {
  if (repair === undefined) return undefined;
  // The gap between the dot and the cursor must be a short member-name
  // prefix: no newline, string quote or comment opener — a bigger gap is a
  // stale dot, not a member being typed.
  for (let i = dotOffset + 1; i < cursorOffset; i++) {
    const ch = doc.text.charCodeAt(i);
    if (ch === 10 || ch === 13 || ch === 34 || ch === 47 || ch === 42) return undefined;
  }
  const patched = `${doc.text.slice(0, dotOffset + 1)}${DOT_REPAIR_MEMBER}${doc.text.slice(cursorOffset)}`;
  const analysis = repair.check(patched);
  if (analysis === undefined) return undefined;
  // The placeholder's own offset starts one past the dot; the field-access
  // context there carries the receiver expression as its object.
  const ctx = findAstContext(analysis.module, dotOffset + 1);
  if (ctx === undefined || ctx.kind !== "fieldAccess") return undefined;
  const type = analysis.typeOf.get(ctx.object);
  if (type === undefined) return undefined;
  const receiver = receiverOfRhoType(type);
  if (receiver === undefined) return undefined;
  const receiverIdentText = ctx.object.kind === "IdentExpr" ? ctx.object.name : undefined;
  return dotCompletionsForReceiver(doc, receiver, dotOffset, receiverIdentText);
}

/**
 * The receiver's type as a type-expression spelling (`string`,
 * `Array[string]`, `vec.Point`), the text the first-parameter acceptance
 * check compares against. Undefined for the receivers no free function can
 * take as a first parameter (a tuple shape mid-edit, a fixed array whose
 * length a parameter cannot spell).
 */
function receiverTypeText(receiver: ReceiverInfo): string | undefined {
  const generic = (head: string, args: readonly RhoType[] | undefined): string =>
    args !== undefined && args.length > 0
      ? `${head}[${args.map(formatRhoType).join(", ")}]`
      : head;
  switch (receiver.kind) {
    case "string":
      return "string";
    case "f64":
      return "f64";
    case "f32":
      return "f32";
    case "i64":
      return "i64";
    case "i32":
      return "i32";
    case "bytes":
      return "Bytes";
    case "array":
      return generic("Array", receiver.typeArgs);
    case "slice":
      return receiver.elem !== undefined ? `Slice[${formatRhoType(receiver.elem)}]` : "Slice";
    case "map":
      return generic("Map", receiver.typeArgs);
    case "set":
      return generic("Set", receiver.typeArgs);
    case "option":
      return generic("Option", receiver.typeArgs);
    case "result":
      return generic("Result", receiver.typeArgs);
    case "struct":
    case "enum":
      return receiver.name;
    case "tuple":
      return formatRhoType(receiver.type);
    case "tupleShape":
    case "fixarray":
      return undefined;
  }
}

/**
 * Whether a first parameter spelled `paramText` accepts a receiver spelled
 * `receiverText` — the law a method-style call rests on: the receiver goes
 * into the first parameter, so its type must fit. A bare declared type
 * parameter accepts anything; every other parameter argument must either be
 * a declared type parameter (accepts whatever argument the receiver carries)
 * or spell the receiver's own argument exactly. `Slice[T]` accepts
 * `Slice[i32]` and a bare `Slice` mid-edit; `Array[string]` refuses an
 * `Array[i32]` receiver.
 */
function firstParamAccepts(
  paramText: string,
  typeParams: readonly string[],
  receiverText: string,
): boolean {
  if (typeParams.includes(paramText)) return true;
  if (baseTypeName(paramText) !== baseTypeName(receiverText)) return false;
  const paramArgs = typeArgsText(paramText);
  if (paramArgs === undefined) return typeArgsText(receiverText) === undefined;
  const receiverArgs = typeArgsText(receiverText);
  if (receiverArgs === undefined) return paramArgs.every((arg) => typeParams.includes(arg));
  if (paramArgs.length !== receiverArgs.length) return false;
  return paramArgs.every((arg, i) => typeParams.includes(arg) || arg === receiverArgs[i]);
}

/**
 * The snippet that writes the callable form of a module fn after a dot: the
 * full qualified call with the receiver spelled as the first argument (its
 * source text when the receiver is a plain name, a placeholder otherwise)
 * and one tab stop per remaining parameter — picking `text.split` after
 * `parts.` writes `text.split(parts, sep)` with the separator selected.
 */
function callableModuleFnInsert(
  fn: FnDecl,
  receiverText: string | undefined,
): Pick<CompletionItem, "insertText" | "insertTextFormat"> {
  const parts: string[] = [];
  let stop = 1;
  if (receiverText !== undefined) {
    parts.push(receiverText);
  } else {
    parts.push(`\${${stop++}:${fn.params[0]!.name}}`);
  }
  for (const param of fn.params.slice(1)) {
    parts.push(`\${${stop++}:${param.name}}`);
  }
  return { insertTextFormat: 2, insertText: `${fn.name}(${parts.join(", ")})$0` };
}

/**
 * The imported modules' free functions whose first parameter accepts the
 * receiver, appended below the receiver's own methods: `parts.` after an
 * `import "std/text";` offers `text.split` beside `len`, spelling the
 * callable form the site compiles to. The discovery surface for the
 * method-style call law — the item shows the fn's own signature (the
 * receiver visible as the first parameter, the receiver's concrete type
 * arguments substituted in), inserts the whole call, and ranks after every
 * real method so the receiver's own surface stays first. Root-file functions
 * are the author's own and stay out; an unimported module is not nameable
 * and stays out; a name the receiver's methods already offer stays out.
 */
function withCallableModuleFns(
  doc: AnalysisDoc,
  receiver: ReceiverInfo,
  items: CompletionItem[],
  dotOffset: number,
  receiverIdentText: string | undefined,
): CompletionItem[] {
  const project = doc.project;
  if (project === undefined) return items;
  const root = project.modules[0];
  if (root === undefined) return items;
  const receiverText = receiverTypeText(receiver);
  if (receiverText === undefined) return items;
  const out = [...items];
  const listed = new Set(items.map((item) => item.label));
  const seenBare = new Set<string>();
  for (const module of project.modules) {
    // The root file's own fns (composite base 0) are not module surface, and
    // only an import makes a module's fns nameable here.
    if (module.base === 0) continue;
    if (!root.imports.some((imp) => imp.module === module.name)) continue;
    for (const item of module.ast.items) {
      if (item.kind !== "FnDecl" || !item.isPub || item.name === "<error>") continue;
      const bare = item.name.slice(module.name.length + 1);
      if (listed.has(bare) || listed.has(item.name) || seenBare.has(bare)) continue;
      const first = item.params[0];
      if (first === undefined || first.name === "self") continue;
      const typeParams = item.typeParams ?? [];
      if (!firstParamAccepts(formatTypeExpr(first.type), typeParams, receiverText)) continue;
      seenBare.add(bare);
      const params = item.params
        .map((p) => `${p.name}: ${formatTypeExpr(p.type)}`)
        .join(", ");
      const ret = item.returnType !== undefined ? formatTypeExpr(item.returnType) : "unit";
      const detail = substituteTypeTexts(
        `fn ${item.name}(${params}) -> ${ret}`,
        typeParams,
        typeArgsText(receiverText),
      );
      out.push({
        label: item.name,
        filterText: bare,
        kind: CompletionItemKind.Function,
        detail,
        // Sorts after every plain-labeled method item: the receiver's own
        // surface first, the call-style suggestions beneath it.
        sortText: `~${bare.toLowerCase()}`,
        ...callableModuleFnInsert(item, receiverIdentText),
      });
    }
  }
  return out;
}

/**
 * The constructor-sugar completions for a receiver that names a builtin
 * collection type (`Map.` with the caret after the dot): the `Type.new()`
 * forms, one item per arity. Undefined when the identifier before the dot is
 * not a sugar-bearing type name — or when a local binding of the same name is
 * visible there, because a local keeps its meaning (the checker's own shadow
 * law: `let Map = ...; Map.` is that value's field access, not the sugar).
 * Works on the tokens alone, so it answers mid-edit while the program does
 * not parse — the same contract the local-receiver path has.
 */
function constructorCompletionsOnTypeName(
  doc: AnalysisDoc,
  dotOffset: number,
): CompletionItem[] | undefined {
  const receiverToken = findIdentBeforeOffset(doc.tokens, dotOffset);
  if (receiverToken === undefined || !hasConstructorSugar(receiverToken.text)) {
    return undefined;
  }
  const enclosingFn = findEnclosingFn(doc.module, dotOffset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, dotOffset, receiverToken.text, doc.analysis) !== undefined
  ) {
    return undefined;
  }
  return constructorCompletionItems(builtinConstructorsOf(receiverToken.text));
}

/**
 * The hover of the constructor sugar itself — the `new` of `Map.new()`: the
 * full spelling with its signature and the bare builtin's documentation. Null
 * when the word is not `new` after a sugar-bearing type name, or when a local
 * binding shadows the type name (then `Map.new` is that value's own field
 * access and says nothing here).
 */
export function hoverForConstructorSugar(
  doc: AnalysisDoc,
  objectName: string,
  word: string,
  offset: number,
  range: LspRange,
): Hover | null {
  if (!hasConstructorSugar(objectName)) return null;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, offset, objectName, doc.analysis) !== undefined
  ) {
    return null;
  }
  const specs = builtinConstructorsOf(objectName);
  // A member past the sugar head (`fromBits`, `fromBytes`, …): the static's
  // own hover, rendered from the registry entry the spec resolves to — the
  // same signature-plus-documentation shape every builtin function's hover
  // shows.
  if (word !== "new") {
    const spec = specs.find((candidate) => candidate.label.split("(")[0] === word);
    if (spec === undefined) return null;
    return { contents: rhoMarkdown(spec.builtinDetail, spec.documentation), range };
  }
  const newSpecs = specs.filter((spec) => spec.label.startsWith("new"));
  if (newSpecs.length === 0) return null;
  const lines = newSpecs.map((spec) => spec.detail);
  const note = `Resolves to \`${newSpecs[0]!.builtinDetail}\`.`;
  return { contents: rhoMarkdown(lines.join("\n"), note), range };
}

export function qualifiedDotCompletions(
  doc: AnalysisDoc,
  colonOffset: number,
  moduleSurface?: (moduleName: string) => CompletionItem[] | undefined,
): CompletionItem[] | undefined {
  const qualifierToken = findIdentBeforeOffset(doc.tokens, colonOffset);
  if (qualifierToken === undefined) {
    return undefined;
  }
  const qualifier = qualifierToken.text;

  // A qualified variant position (`vec.Color.`): the qualifier is the enum,
  // the text before it names its module. Answered through the module's own
  // (mangled) AST, like the qualified hover.
  if (qualifierToken.span.start >= 1) {
    const before = doc.text.slice(qualifierToken.span.start - 1, qualifierToken.span.start);
    if (before === ".") {
      const moduleToken = findIdentBeforeOffset(doc.tokens, qualifierToken.span.start - 1);
      if (moduleToken !== undefined) {
        const qualifiedEnum = qualifiedEnumVariants(doc, moduleToken.text, qualifier);
        if (qualifiedEnum !== undefined) return qualifiedEnum;
      }
    }
  }

  // The qualifier names an enum of this document: its variants.
  const enumDecl = findEnumDecl(doc.module, qualifier);
  if (enumDecl !== undefined) {
    const enumDef = resolveEnumDefByName(doc, enumDecl.name);
    return enumDecl.variants.map((variant) => ({
      label: variant.name,
      kind: CompletionItemKind.EnumMember,
      detail: formatVariantSignature(enumDecl.name, variant, enumDef),
    }));
  }

  // The builtin Option/Result qualifiers: their constructors are the
  // checker's, not any source enum's, and the bare constructor is the
  // spelling an arm or a value writes (the qualified head is only the
  // fallback) — the generic letters stand where the instantiation's types
  // go, and the detail spells the bare canonical form.
  if (qualifier === "Option" || qualifier === "Result") {
    const variants =
      qualifier === "Option"
        ? ([["Some", ["T"]], ["None", []]] as const)
        : ([["Ok", ["T"]], ["Err", ["E"]]] as const);
    return variants.map(([name, payloads]) => ({
      label: name,
      kind: CompletionItemKind.EnumMember,
      detail:
        payloads.length > 0
          ? `${name}(${payloads.join(", ")})`
          : name,
    }));
  }

  // The qualifier names an imported module (or an imported std unit, which
  // the project check loads as one): its pub surface.
  const projectItems = projectModuleCompletions(doc, qualifier);
  if (projectItems !== undefined) return projectItems;

  // The hook — the server's std-unit surfaces — answers last, for the module
  // names the document's own tables do not carry (an unimported unit).
  if (moduleSurface !== undefined) {
    const hooked = moduleSurface(qualifier);
    if (hooked !== undefined && hooked.length > 0) return hooked;
  }
  return undefined;
}

/**
 * The variants of an imported module's enum (`vec.Color.`), each with its
 * payload signature. Undefined when `moduleName.enumName` is not an enum an
 * imported module declares — the caller tries the plain-enum and module
 * shapes next.
 */
function qualifiedEnumVariants(
  doc: AnalysisDoc,
  moduleName: string,
  enumName: string,
): CompletionItem[] | undefined {
  const project = doc.project;
  if (project === undefined) return undefined;
  const module = importedModule(doc, moduleName);
  if (module === undefined) return undefined;
  // The merged AST keys the enum under the module's internal name; the
  // signatures spell the name the document writes (alias included).
  const qualified = `${module.name}.${enumName}`;
  const display = `${moduleName}.${enumName}`;
  const enumDecl = module.ast.items.find(
    (item) => item.kind === "EnumDecl" && item.name === qualified,
  );
  if (enumDecl === undefined || enumDecl.kind !== "EnumDecl") return undefined;
  const enumDef = resolveEnumDefByName(doc, qualified);
  return enumDecl.variants.map((variant) => ({
    label: variant.name,
    kind: CompletionItemKind.EnumMember,
    detail: formatVariantSignature(display, variant, enumDef),
  }));
}

/**
 * The pub surface of an imported module (`vec.` with the caret after the
 * colons): its pub functions with their signatures — the overload sets the
 * merged tables carry one line each — structs with their fields, enums and
 * traits, all read from the module's own (mangled) AST with the details the
 * merged project tables give. Only an import makes a module nameable, so an
 * unimported project module answers undefined. Undefined too when the
 * qualifier names no imported module at all, so the caller can hand the
 * question to the std-unit hook.
 */
export function projectModuleCompletions(
  doc: AnalysisDoc,
  moduleName: string,
): CompletionItem[] | undefined {
  const project = doc.project;
  if (project === undefined) return undefined;
  // A directory module compiles to one entry per file — the surface scans
  // every entry the import loads, each carrying its own file's items.
  const modules = importedModuleFiles(doc, moduleName);
  if (modules.length === 0) return undefined;
  const prefix = `${modules[0]!.name}.`;
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const module of modules) {
    for (const item of module.ast.items) {
      if (
        item.kind !== "FnDecl" &&
        item.kind !== "StructDecl" &&
        item.kind !== "EnumDecl" &&
        item.kind !== "ConstDecl" &&
        item.kind !== "TraitDecl"
      ) {
        continue;
      }
      if (!item.isPub || item.name === "<error>" || !item.name.startsWith(prefix)) continue;
    const label = item.name.slice(prefix.length);
    if (seen.has(label)) continue;
    seen.add(label);
    let completion: CompletionItem;
    if (item.kind === "FnDecl") {
      const set = project.overloads.get(item.name);
      const sig = project.functions.get(item.name);
      const lines =
        set !== undefined && set.length > 0
          ? set.map(
              (member) =>
                `fn ${item.name}(${member.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(member.returnType)}`,
            )
          : [
              sig !== undefined
                ? `fn ${item.name}(${sig.params.map((p) => `${p.name}: ${formatRhoType(p.type)}`).join(", ")}) -> ${formatRhoType(sig.returnType)}`
                : formatFnSignature(item),
            ];
      completion = { label, kind: CompletionItemKind.Function, detail: lines.join("\n") };
    } else if (item.kind === "StructDecl") {
      const type = project.ctx.lookup(item.name);
      const fields =
        type?.kind === "struct"
          ? type.def.fields.map((f) => `${f.name}: ${formatRhoType(f.type)}`).join(", ")
          : undefined;
      completion = {
        label,
        kind: CompletionItemKind.Struct,
        detail:
          fields !== undefined
            ? `struct ${item.name} { ${fields} }`
            : formatStructDecl(item),
      };
    } else if (item.kind === "EnumDecl") {
      completion = {
        label,
        kind: CompletionItemKind.Enum,
        detail: formatEnumDecl(item),
      };
    } else if (item.kind === "ConstDecl") {
      // The declaration lives in the MODULE's file: its spans are composite
      // coordinates, so the initializer slices from the module's own source
      // minus its base (the same mapping the qualified hover applies).
      completion = {
        label,
        kind: CompletionItemKind.Constant,
        detail: constDeclSignature(item, module.source, module.base),
      };
      } else {
        completion = {
          label,
          kind: CompletionItemKind.Interface,
          detail: formatTraitDecl(item),
        };
      }
      items.push(completion);
    }
  }
  return items.length > 0 ? items : undefined;
}
