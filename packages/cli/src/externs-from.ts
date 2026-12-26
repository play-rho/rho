/**
 * `rho externs from <pkg>` — the TypeScript → rho declaration generator
 * The command reads a package's `.d.ts` and emits `extern "ns"
 * class …` declarations for the members the project
 * uses — functions, methods, accessors, constructors — mapping the
 * TypeScript types onto the boundary value table's kinds (spec/abi.md
 * chapter 5). The output is an ordinary `.rho` file: the project edits it,
 * commits it, and the host binding implements the doors it spells.
 *
 * The mapping is deliberately narrow: a member whose signature reaches a
 * type outside the boundary set is SKIPPED and named, never guessed at — a
 * generated declaration that fails to compile is worse than a named gap,
 * and the project can hand-write the few members the mapping cannot carry
 * (the file is ordinary rho). One class per host object; a package's
 * top-level functions and namespace members become the statics of a
 * module-object class named after the package (the JS module namespace is
 * itself an object the binding holds); a class or interface referenced as
 * a member's type but not selected is emitted as a bare `extern "ns" type
 * Name;` handle so the reference resolves. Interfaces generate member
 * surfaces only when named (`-- members`) or reached through a `declare
 * var` — an interface referenced as a PARAMETER type stays outside (the
 * shape crosses as data, not as a handle).
 *
 * Zero compiler dependencies beyond the TypeScript parser: the `.d.ts` is
 * read as text and walked with the compiler API's syntax tree alone (no
 * type checker — the declaration file carries every annotation the
 * mapping reads), and the emitted text is written in the formatter's own
 * shape so `rho fmt` round-trips it byte for byte.
 */

// Future direction: automatic rho -> JS/TS host binding. A rho module would
// import a JS/TS host explicitly (for example `import "./host.ts";`), and the
// CLI/build layer would lower that import to generated extern declarations and
// host-module wiring. The compiler core keeps consuming ordinary extern
// declarations; TypeScript-aware generation stays in tooling such as this
// declaration generator. Nothing in this file performs that lowering today.

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
// Type-space only: the parser's VALUE rides the lazy require below, so the
// module graph never loads TypeScript for the commands that never generate
// declarations (the static import made the parser the single largest item
// of every CLI invocation's bootstrap — measured ~135 ms of the ~215 ms
// `rho run` graph import, every warm run included).
import type ts from "typescript";

let typescriptModule: typeof import("typescript") | undefined;

/**
 * The TypeScript parser, required on first use and held. `rho externs
 * from` is the only reader in the CLI graph, and it reaches this file
 * through `commands/externs.js`, which every command's dispatcher imports
 * statically — so the parser's parse cost rode every `rho` invocation's
 * bootstrap. The require is synchronous (the CJS parser, the same
 * `module.exports` object the static default import answered), so every
 * function below keeps its synchronous signature and its call sites are
 * untouched: each one binds the parser's value to the file's own `ts`
 * spelling on entry, while the type-space `ts` import keeps spelling every
 * annotation exactly as before.
 */
function typescript(): typeof import("typescript") {
  return (typescriptModule ??= createRequire(import.meta.url)("typescript") as typeof import("typescript"));
}

/** The boundary typed arrays the table names, by their JS class spelling. */
const TYPED_ARRAYS: Readonly<Record<string, string>> = {
  Int32Array: "Array[i32]",
  Uint32Array: "Array[char]",
  BigInt64Array: "Array[i64]",
  Float32Array: "Array[f32]",
  Float64Array: "Array[f64]",
};

/** The buffer kind: the table's `Bytes` row (a `Uint8Array` on the JS side). */
const UINT8 = "Bytes";

/** The package.json fields a declaration entry point may name. */
const TYPES_FIELDS = ["types", "typings"] as const;

export interface ResolvedSource {
  /** The `.d.ts` file the generator reads. */
  file: string;
  /** The package's short name (the default namespace and module class). */
  pkgName: string;
}

/**
 * Resolve one `externs from` argument to its `.d.ts`: a path ending in
 * `.d.ts` is the file itself; a directory (or a package name found under
 * `node_modules/<pkg>`) resolves through its package.json's `types`/
 * `typings` entry, falling back to `index.d.ts`. Everything else refuses —
 * the cure names the three spellings the command takes.
 */
export function resolveDeclarationFile(spec: string, cwd: string): { ok: true; source: ResolvedSource } | { ok: false; error: string } {
  const direct = resolve(cwd, spec);
  if (extname(direct) === ".d.ts" || direct.endsWith(".d.ts")) {
    if (!existsSync(direct)) {
      return { ok: false, error: `no such file: ${spec}` };
    }
    return { ok: true, source: { file: direct, pkgName: slugOf(basename(spec).replace(/\.d\.ts$/, "")) } };
  }
  // A directory or a package name: the package.json's types entry, or the
  // conventional index.d.ts beside it.
  const candidates =
    spec.startsWith(".") || spec.startsWith("/") || spec.includes("/")
      ? [resolve(cwd, spec)]
      : [join(cwd, "node_modules", spec), join(cwd, "node_modules", spec, "dist")];
  for (const dir of candidates) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
        for (const field of TYPES_FIELDS) {
          const value = parsed[field];
          if (typeof value === "string" && value.endsWith(".d.ts")) {
            const file = join(dir, value);
            if (existsSync(file)) return { ok: true, source: { file, pkgName: slugOf(basename(dir)) } };
          }
        }
      } catch {
        // A malformed package.json falls through to the index probe below.
      }
    }
    const index = join(dir, "index.d.ts");
    if (existsSync(index)) return { ok: true, source: { file: index, pkgName: slugOf(basename(dir)) } };
  }
  return {
    ok: false,
    error: `'${spec}' names no declarations — a .d.ts path, a package directory, or a package name under node_modules`,
  };
}

/** A rho identifier: ASCII letter or underscore, then letters, digits, underscores. */
function isRhoIdentifier(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/** The reserved words a name cannot spell (the lexer's keyword set). */
const KEYWORDS = new Set([
  "fn", "let", "mut", "struct", "enum", "match", "if", "else", "while", "loop",
  "return", "break", "continue", "true", "false", "pub", "import", "const",
  "trait", "impl", "for", "as", "dyn", "extern", "defer", "comptime",
  "derive", "ext", "async", "await", "self", "Self", "type", "get", "set",
  "static", "new", "class", "is", "in",
]);

function isKeyword(name: string): boolean {
  return KEYWORDS.has(name);
}

/** The slug a package name or file stem becomes: invalid characters fold to underscores. */
function slugOf(name: string): string {
  const folded = name
    .replace(/[^A-Za-z0-9_]/g, "_")
    .replace(/^_+/, "")
    .replace(/^([0-9])/, "p$1");
  return folded === "" ? "externs" : folded;
}

/** The module-object class's name: the slug, PascalCased per the naming law (types capitalize per word). */
function pascalSlug(name: string): string {
  const base = slugOf(name);
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** The rho spelling of one TS identifier: keyword or invalid names gain a `p_` prefix. */
function rhoName(name: string): string {
  return isRhoIdentifier(name) && !isKeyword(name) ? name : `p_${name.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

/** One skipped member: the door the mapping could not spell, and why. */
export interface SkippedMember {
  /** The member's path in the .d.ts (`Canvas.resize`, `demo.load`). */
  name: string;
  /** Why the member is outside the boundary set (the offending type named). */
  reason: string;
}

export interface GenerationResult {
  /** The generated file's text, in the formatter's own shape. */
  text: string;
  /** The doors the generator spelled, one row per member (display order). */
  generated: string[];
  /** The members the mapping skipped, each with its reason. */
  skipped: SkippedMember[];
}

/**
 * The declaration surface one mapped member needs from the file: the
 * classes and interfaces by name (candidate handles), the enums (their
 * references are unsupported — the variant-name union has no TS spelling
 * the boundary's tagged-object shape reads).
 */
interface FileSurface {
  /** The classes and interfaces, by their declared TS name. */
  objects: Map<string, ts.ClassDeclaration | ts.InterfaceDeclaration>;
  /** Which of those are interfaces (the var-pattern's only class source). */
  interfaces: Set<string>;
  /** The declared enums, by name (a reference refuses the member). */
  enums: Set<string>;
}

// ——— the type mapping ———

type MapOk = { ok: true; rho: string };
type MapNo = { ok: false; reason: string };

function mapOk(rho: string): MapOk {
  return { ok: true, rho };
}

function mapNo(reason: string): MapNo {
  return { ok: false, reason };
}

/** The `null`/`undefined` spellings a union strips before the mapping. */
function isNullish(t: ts.TypeNode): boolean {
  const ts = typescript();
  return (
    t.kind === ts.SyntaxKind.UndefinedKeyword ||
    t.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword)
  );
}

/**
 * Map one TypeScript type node onto the boundary table's rho spelling.
 * `surface` carries the file's object declarations (a reference to one is
 * a handle); `thisName` is the enclosing class's rho name (`this` types).
 * A union strips `null`/`undefined` and maps the rest as `Option[T]`;
 * anything the table does not name refuses with the reason the skip line
 * prints.
 */
function mapType(t: ts.TypeNode, ctx: { surface: FileSurface; thisName?: string }): MapOk | MapNo {
  const ts = typescript();
  if (t.kind >= ts.SyntaxKind.FirstKeyword && t.kind <= ts.SyntaxKind.LastKeyword) {
    switch (t.kind) {
      case ts.SyntaxKind.NumberKeyword:
        return mapOk("f64");
      case ts.SyntaxKind.StringKeyword:
        return mapOk("string");
      case ts.SyntaxKind.BooleanKeyword:
        return mapOk("bool");
      case ts.SyntaxKind.BigIntKeyword:
        return mapOk("i64");
      case ts.SyntaxKind.UndefinedKeyword:
      case ts.SyntaxKind.VoidKeyword:
        return mapOk("unit");
      default:
        return mapNo(`the keyword type '${t.getText()}' is outside the boundary set`);
    }
  }
  if (ts.isParenthesizedTypeNode(t)) return mapType(t.type, ctx);
  if (ts.isThisTypeNode(t)) {
    return ctx.thisName !== undefined ? mapOk(ctx.thisName) : mapNo("a `this` type outside a class's own members");
  }
  if (ts.isLiteralTypeNode(t)) {
    return mapNo(`the literal type '${t.getText()}' is outside the boundary set`);
  }
  if (ts.isUnionTypeNode(t)) {
    const kept = t.types.filter((u) => !isNullish(u));
    if (kept.length === 1) {
      const inner = mapType(kept[0]!, ctx);
      if (!inner.ok) return inner;
      if (inner.rho === "unit") return mapNo("a `void | null` union has no boundary spelling");
      return mapOk(`Option[${inner.rho}]`);
    }
    return mapNo(`the union '${t.getText()}' has more than one live arm`);
  }
  if (ts.isArrayTypeNode(t)) {
    const inner = mapType(t.elementType, ctx);
    if (!inner.ok) return inner;
    if (inner.rho === "unit") return mapNo("an array of unit has no boundary spelling");
    return mapOk(`Array[${inner.rho}]`);
  }
  if (ts.isTypeReferenceNode(t)) {
    const name = ts.isIdentifier(t.typeName) ? t.typeName.text : t.typeName.getText();
    if (t.typeArguments !== undefined && t.typeArguments.length > 0) {
      if (name === "Array" || name === "ReadonlyArray") {
        if (t.typeArguments.length !== 1) return mapNo(`'${name}' takes one type argument`);
        const inner = mapType(t.typeArguments[0]!, ctx);
        if (!inner.ok) return inner;
        if (inner.rho === "unit") return mapNo("an array of unit has no boundary spelling");
        return mapOk(`Array[${inner.rho}]`);
      }
      return mapNo(`the generic type '${t.getText()}' is outside the boundary set (only Array[T] crosses)`);
    }
    if (name === "Uint8Array") return mapOk(UINT8);
    const typed = TYPED_ARRAYS[name];
    if (typed !== undefined) return mapOk(typed);
    if (ctx.surface.enums.has(name)) {
      return mapNo(`the enum '${name}' has no boundary spelling (the variant-name union refuses)`);
    }
    if (ctx.surface.objects.has(name)) return mapOk(name);
    return mapNo(`the type '${name}' is outside the boundary set`);
  }
  if (ts.isFunctionTypeNode(t)) {
    const parts: string[] = [];
    for (const p of t.parameters) {
      if (p.type === undefined) return mapNo("a callback parameter without a type annotation");
      const inner = mapType(p.type, ctx);
      if (!inner.ok) return mapNo(`the callback's parameter '${p.name.getText()}' — ${inner.reason}`);
      parts.push(inner.rho);
    }
    let result = "unit";
    if (t.type !== undefined) {
      const inner = mapType(t.type, ctx);
      if (!inner.ok) return mapNo(`the callback's result — ${inner.reason}`);
      result = inner.rho;
    }
    const signature = `(${parts.join(", ")}) -> ${result}`;
    // The fn kind's own slots carry the invoke set only (spec/abi.md): a
    // composite or a collection inside a callback signature has no
    // invoke-area spelling, so the member would refuse at the checker.
    if (!invokeSetOk(signature)) {
      return mapNo(
        `the callback '${signature}' carries a member outside the invoke set (the boundary scalars, string, Bytes and Array[byte] only)`,
      );
    }
    return mapOk(signature);
  }
  if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return mapType(t.type, ctx);
  }
  if (ts.isTupleTypeNode(t)) {
    return mapNo(`the tuple '${t.getText()}' is outside the boundary set`);
  }
  return mapNo(`the type '${t.getText()}' is outside the boundary set`);
}

/**
 * The invoke-set check over a spelled fn signature: the flat kinds only.
 * The same law the checker enforces on a declared callback (the invoke
 * set), applied here so a generated file compiles first time.
 */
function invokeSetOk(signature: string): boolean {
  // Strip the arrow: parameters, then the result. The parameter side's
  // parentheses come off before the split (the spelled shape is "(a, b)").
  const arrow = signature.indexOf("->");
  const rawParams = signature.slice(0, arrow).trim().replace(/^\(/, "").replace(/\)$/, "");
  const sides = [rawParams, signature.slice(arrow + 2)];
  for (const side of sides) {
    for (const part of side.split(",")) {
      const one = part.trim();
      if (one === "" || one === "unit") continue;
      if (one === "f64" || one === "i64" || one === "bool" || one === "string" || one === "Bytes" || one === "Array[byte]" || one === "f32" || one === "i32") {
        continue;
      }
      return false;
    }
  }
  return true;
}

// ——— the member walk ———

interface MemberPlan {
  /** The rho parameter list or result spelling the member line carries. */
  line: string;
  /** The referenced object types (handles the file must declare). */
  refs: Set<string>;
}

function emptyPlan(): MemberPlan {
  return { line: "", refs: new Set() };
}

function addRefs(target: Set<string>, source: Set<string>): void {
  for (const ref of source) target.add(ref);
}

/** The object-typed references one type node reaches (handles to declare). */
function objectRefs(t: ts.TypeNode, ctx: { surface: FileSurface }): Set<string> {
  const ts = typescript();
  const refs = new Set<string>();
  const walk = (node: ts.TypeNode): void => {
    if (ts.isParenthesizedTypeNode(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)) {
      walk(node.type);
      return;
    }
    if (ts.isArrayTypeNode(node)) {
      walk(node.elementType);
      return;
    }
    if (ts.isUnionTypeNode(node)) {
      for (const u of node.types) if (!isNullish(u)) walk(u);
      return;
    }
    if (ts.isFunctionTypeNode(node)) {
      for (const p of node.parameters) if (p.type !== undefined) walk(p.type);
      if (node.type !== undefined) walk(node.type);
      return;
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      if (ctx.surface.objects.has(name)) refs.add(name);
    }
  };
  walk(t);
  return refs;
}

/** `x?: T` maps as Option[T] (an absent parameter is None; unit stays unit). */
function wrapOptional(rho: string, optional: boolean): string {
  if (!optional || rho === "unit") return rho;
  return `Option[${rho}]`;
}

/**
 * Map one parameter list onto the rho spelling. Names ride through (the
 * binding author reads them); a keyword or invalid spelling gains a `p_`
 * prefix so the file stays ordinary rho.
 */
function mapParams(
  params: readonly ts.ParameterDeclaration[],
  ctx: { surface: FileSurface; thisName?: string },
  path: string,
): { ok: true; plan: MemberPlan } | { ok: false; reason: string } {
  const plan = emptyPlan();
  const spells: string[] = [];
  for (const p of params) {
    const raw = p.name.getText();
    if (raw === "self") {
      return { ok: false, reason: "a parameter named 'self' collides with the receiver door" };
    }
    if (p.type === undefined) {
      return { ok: false, reason: `the parameter '${raw}' has no type annotation` };
    }
    const mapped = mapType(p.type, ctx);
    if (!mapped.ok) return { ok: false, reason: `the parameter '${raw}' — ${mapped.reason}` };
    addRefs(plan.refs, objectRefs(p.type, ctx));
    spells.push(`${rhoName(raw)}: ${wrapOptional(mapped.rho, p.questionToken !== undefined)}`);
  }
  plan.line = spells.join(", ");
  return { ok: true, plan };
}

/**
 * Map one member's result type. `void`/omitted rides as no arrow (unit);
 * anything else spells `-> T`.
 */
function mapReturn(
  type: ts.TypeNode | undefined,
  ctx: { surface: FileSurface; thisName?: string },
  path: string,
): { ok: true; plan: MemberPlan } | { ok: false; reason: string } {
  const ts = typescript();
  const plan = emptyPlan();
  if (type === undefined) return { ok: true, plan };
  // A `T | null` result has no door: Option crosses as a PARAMETER only
  // (the extern result set is the flat set, the constructor's handle
  // aside) — the member skips, naming the law.
  if (ts.isUnionTypeNode(type) && type.types.some(isNullish)) {
    return {
      ok: false,
      reason: `the result '${type.getText()}' — an Option result is parameter-side only (the extern result set is the flat kinds; a null answer has no door)`,
    };
  }
  const mapped = mapType(type, ctx);
  if (!mapped.ok) return { ok: false, reason: `the result — ${mapped.reason}` };
  if (mapped.rho === "unit") return { ok: true, plan };
  addRefs(plan.refs, objectRefs(type, ctx));
  plan.line = ` -> ${mapped.rho}`;
  return { ok: true, plan };
}

// ——— the declaration walk ———

interface ClassPlan {
  /** The rho class name (the TS name, or the var/namespace slug). */
  name: string;
  /** The member lines, in the class body's order. */
  members: string[];
  /** Handles the members reference (emitted as bare types when not classes here). */
  refs: Set<string>;
}

/**
 * Collect one object declaration's (class or interface) member lines.
 * Each unsupported member lands in `skipped` with its path spelled; the
 * rest emit in declaration order — the constructor first when present,
 * then the members as written. Overloads of one name fold to the first
 * signature per arity (the language's overload law: distinct arities only).
 */
function collectObjectMembers(
  decl: ts.ClassDeclaration | ts.InterfaceDeclaration,
  ctx: { surface: FileSurface; skipped: SkippedMember[] },
  className: string,
): ClassPlan {
  const ts = typescript();
  const plan: ClassPlan = { name: className, members: [], refs: new Set() };
  const memberCtx = { surface: ctx.surface, thisName: className };
  const ctorArities = new Set<number>();
  const methodArities = new Map<string, Set<number>>();
  for (const m of decl.members) {
    const mpath = `${className}.${m.name && "text" in m.name && typeof m.name.text === "string" ? m.name.text : "<unnamed>"}`;
    if (ts.isConstructorDeclaration(m)) {
      const arity = m.parameters.length;
      if (ctorArities.has(arity)) continue; // an overload at a spelled arity: first wins
      const params = mapParams(m.parameters, { surface: ctx.surface }, mpath);
      if (!params.ok) {
        ctx.skipped.push({ name: mpath, reason: params.reason });
        continue;
      }
      ctorArities.add(arity);
      addRefs(plan.refs, params.plan.refs);
      plan.members.push(`new(${params.plan.line});`);
      continue;
    }
    if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) {
      const rawName = m.name && ts.isIdentifier(m.name) ? m.name.text : undefined;
      if (rawName === undefined) {
        ctx.skipped.push({ name: mpath, reason: "the name is computed, not a plain identifier" });
        continue;
      }
      if (!isRhoIdentifier(rawName)) {
        ctx.skipped.push({ name: mpath, reason: `the name '${rawName}' is not a rho identifier` });
        continue;
      }
      if (rawName === "new") {
        ctx.skipped.push({ name: mpath, reason: "'new' is the constructor door's name; rename the member in the .d.ts" });
        continue;
      }
      const staticMember = decl.kind !== ts.SyntaxKind.InterfaceDeclaration && (m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) === true);
      const arities = methodArities.get(rawName) ?? new Set<number>();
      if (arities.has(m.parameters.length)) continue; // folded: one door per shape
      const params = mapParams(m.parameters, memberCtx, mpath);
      if (!params.ok) {
        ctx.skipped.push({ name: mpath, reason: params.reason });
        continue;
      }
      const ret = mapReturn(m.type, memberCtx, mpath);
      if (!ret.ok) {
        ctx.skipped.push({ name: mpath, reason: ret.reason });
        continue;
      }
      arities.add(m.parameters.length);
      methodArities.set(rawName, arities);
      addRefs(plan.refs, params.plan.refs);
      addRefs(plan.refs, ret.plan.refs);
      const head = staticMember ? "static fn" : "fn";
      const receiver = staticMember ? "" : "self";
      const args = params.plan.line === "" ? receiver : receiver === "" ? params.plan.line : `${receiver}, ${params.plan.line}`;
      plan.members.push(`${head} ${rawName}(${args})${ret.plan.line};`);
      continue;
    }
    if (ts.isGetAccessorDeclaration(m)) {
      const rawName = m.name && ts.isIdentifier(m.name) ? m.name.text : undefined;
      if (rawName === undefined || !isRhoIdentifier(rawName)) {
        ctx.skipped.push({ name: mpath, reason: "the name is not a plain rho identifier" });
        continue;
      }
      if (m.parameters.length > 0) {
        ctx.skipped.push({ name: mpath, reason: "a getter with parameters has no door (the read carries the receiver only)" });
        continue;
      }
      const ret = mapReturn(m.type, memberCtx, mpath);
      if (!ret.ok) {
        ctx.skipped.push({ name: mpath, reason: ret.reason });
        continue;
      }
      if (ret.plan.line === "") {
        ctx.skipped.push({ name: mpath, reason: "the getter carries no result type annotation" });
        continue;
      }
      addRefs(plan.refs, ret.plan.refs);
      plan.members.push(`get ${rawName}()${ret.plan.line};`);
      continue;
    }
    if (ts.isSetAccessorDeclaration(m)) {
      const rawName = m.name && ts.isIdentifier(m.name) ? m.name.text : undefined;
      if (rawName === undefined || !isRhoIdentifier(rawName)) {
        ctx.skipped.push({ name: mpath, reason: "the name is not a plain rho identifier" });
        continue;
      }
      const setterParams = (m as ts.SetAccessorDeclaration).parameters;
      if (setterParams.length !== 1 || setterParams[0]!.type === undefined) {
        ctx.skipped.push({ name: mpath, reason: "a setter takes exactly one typed parameter" });
        continue;
      }
      if (ts.isFunctionTypeNode(setterParams[0]!.type!)) {
        ctx.skipped.push({ name: mpath, reason: "a setter carrying an fn value has no crossing (the write door carries its value as one word); spell it a method" });
        continue;
      }
      const params = mapParams(setterParams, memberCtx, mpath);
      if (!params.ok) {
        ctx.skipped.push({ name: mpath, reason: params.reason });
        continue;
      }
      addRefs(plan.refs, params.plan.refs);
      plan.members.push(`set ${rawName}(${params.plan.line});`);
      continue;
    }
    if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) {
      const rawName = m.name && ts.isIdentifier(m.name) ? m.name.text : undefined;
      if (rawName === undefined || !isRhoIdentifier(rawName)) {
        ctx.skipped.push({ name: mpath, reason: "the name is not a plain rho identifier" });
        continue;
      }
      if (m.type === undefined) {
        ctx.skipped.push({ name: mpath, reason: "the property carries no type annotation" });
        continue;
      }
      // A function-typed property has no door: the fn kind rides a
      // PARAMETER only (the getter's result cannot carry it), and the
      // property's door would read the value, not call it. A data
      // property maps as the accessor pair (the getter/setter doors).
      if (ts.isFunctionTypeNode(m.type)) {
        ctx.skipped.push({ name: mpath, reason: "a function-typed property has no door (an fn value rides a parameter only); spell it a method" });
        continue;
      }
      const ret = mapReturn(m.type, memberCtx, mpath);
      if (!ret.ok) {
        ctx.skipped.push({ name: mpath, reason: ret.reason });
        continue;
      }
      const optional = (m as ts.PropertyDeclaration | ts.PropertySignature).questionToken !== undefined;
      const rho = ret.plan.line === "" ? "" : ` -> ${wrapOptional(ret.plan.line.replace(" -> ", ""), optional)}`;
      addRefs(plan.refs, ret.plan.refs);
      plan.members.push(`get ${rawName}()${rho};`);
      const readOnly = m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword) === true;
      if (!readOnly && ret.plan.line !== "") {
        plan.members.push(`set ${rawName}(${rhoName(rawName)}: ${wrapOptional(ret.plan.line.replace(" -> ", ""), optional)});`);
      }
      continue;
    }
    ctx.skipped.push({ name: mpath, reason: "the member kind has no door (index signatures, computed names, static blocks)" });
  }
  return plan;
}

/** One selectable top-level declaration. */
interface TopEntry {
  kind: "class" | "interface" | "function" | "var" | "namespace";
  /** The TS name (the selection key). */
  name: string;
  /** The declaration (a class/interface), the function, the var, or the namespace's inner members. */
  decl: ts.Node;
  /** For a namespace: the members that flatten into its class. */
  inner?: ts.Node[];
}

/**
 * Generate the `.rho` text for one resolved `.d.ts`. `members` selects the
 * declarations by their TS names (empty: every exported class, function,
 * var and namespace — interfaces only through `-- members` or a `declare
 * var`); an unknown selection name is a refusal, not a skip. The result
 * carries the file text (formatter-shaped), the generated member paths,
 * and the skips.
 */
export function generateExternDeclarations(
  file: string,
  options: { ns: string; members?: string[] | undefined; pkgName: string },
): { ok: true; result: GenerationResult } | { ok: false; refusal?: boolean; error: string } {
  const ts = typescript();
  const { ns, members, pkgName } = options;
  if (!isRhoIdentifier(ns)) {
    // A bad flag value: the caller classes it a usage refusal.
    return { ok: false, refusal: true, error: `the namespace '${ns}' is not a rho identifier (--ns <name>)` };
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return { ok: false, error: `cannot read '${file}': ${e instanceof Error ? e.message : String(e)}` };
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // First pass: the file's object and enum declarations, by name, and the
  // selectable top-level entries.
  const surface: FileSurface = { objects: new Map(), interfaces: new Set(), enums: new Set() };
  const topLevel: TopEntry[] = [];
  const visitNamespaceBody = (nsName: string, block: ts.ModuleBlock): TopEntry | undefined => {
    const inner: ts.Node[] = [];
    const objects: TopEntry[] = [];
    for (const st of block.statements) {
      if (ts.isFunctionDeclaration(st) && st.name !== undefined) inner.push(st);
      else if (ts.isClassDeclaration(st) && st.name !== undefined) {
        surface.objects.set(st.name.text, st);
        objects.push({ kind: "class", name: st.name.text, decl: st });
      } else if (ts.isInterfaceDeclaration(st) && st.name !== undefined) {
        surface.objects.set(st.name.text, st);
        surface.interfaces.add(st.name.text);
        objects.push({ kind: "interface", name: st.name.text, decl: st });
      } else if (ts.isVariableStatement(st)) inner.push(st);
    }
    if (inner.length === 0 && objects.length === 0) return undefined;
    return { kind: "namespace", name: nsName, decl: block, inner, ...(objects.length > 0 ? {} : {}) };
  };
  for (const st of source.statements) {
    const modifiers: readonly ts.Modifier[] | undefined = (st as { modifiers?: readonly ts.Modifier[] }).modifiers;
    const exported = modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword || mod.kind === ts.SyntaxKind.DeclareKeyword) ?? true;
    if (!exported) continue;
    if (ts.isClassDeclaration(st) && st.name !== undefined) {
      surface.objects.set(st.name.text, st);
      topLevel.push({ kind: "class", name: st.name.text, decl: st });
    } else if (ts.isInterfaceDeclaration(st) && st.name !== undefined) {
      surface.objects.set(st.name.text, st);
      surface.interfaces.add(st.name.text);
      topLevel.push({ kind: "interface", name: st.name.text, decl: st });
    } else if (ts.isEnumDeclaration(st) && st.name !== undefined) {
      surface.enums.add(st.name.text);
    } else if (ts.isFunctionDeclaration(st) && st.name !== undefined) {
      topLevel.push({ kind: "function", name: st.name.text, decl: st });
    } else if (ts.isVariableStatement(st)) {
      for (const v of st.declarationList.declarations) {
        if (ts.isIdentifier(v.name) && v.type !== undefined) topLevel.push({ kind: "var", name: v.name.text, decl: v });
      }
    } else if (ts.isModuleDeclaration(st) && st.name !== undefined && ts.isIdentifier(st.name) && st.body !== undefined && ts.isModuleBlock(st.body)) {
      const entry = visitNamespaceBody(st.name.text, st.body);
      if (entry !== undefined) topLevel.push(entry);
    }
  }
  // The selection: every exported class/function/var/namespace, or the
  // named ones (interfaces included — an explicitly named interface IS a
  // host object in the making).
  const selected = new Set<string>(
    members && members.length > 0 ? members : topLevel.filter((t) => t.kind !== "interface").map((t) => t.name),
  );
  if (members !== undefined && members.length > 0) {
    for (const want of members) {
      if (!topLevel.some((t) => t.name === want)) {
        // A selection that names nothing: the caller classes it a usage
        // refusal too.
        return {
          ok: false,
          refusal: true,
          error: `'${want}' names no exported class, interface, function, var or namespace in '${basename(file)}'`,
        };
      }
    }
  }
  const skipped: SkippedMember[] = [];
  const generated: string[] = [];
  const classes: ClassPlan[] = [];
  const bareHandles = new Set<string>();
  const moduleClassName = (() => {
    const base = pascalSlug(pkgName);
    return topLevel.some((t) => t.kind !== "function" && t.name === base) ? `${base}Module` : base;
  })();
  const moduleFns: { path: string; decl: ts.FunctionDeclaration }[] = [];
  const pushClass = (plan: ClassPlan): void => {
    if (plan.members.length === 0) {
      // An object with nothing mapped still names the handle: the project
      // can hold it and pass it through its selected siblings' doors.
      bareHandles.add(plan.name);
      generated.push(plan.name);
      return;
    }
    classes.push(plan);
    for (const m of plan.members) generated.push(`${plan.name}.${m}`);
  };
  for (const entry of topLevel) {
    if (!selected.has(entry.name)) continue;
    if (entry.kind === "class" || entry.kind === "interface") {
      pushClass(collectObjectMembers(entry.decl as ts.ClassDeclaration | ts.InterfaceDeclaration, { surface, skipped }, entry.name));
      continue;
    }
    if (entry.kind === "function") {
      moduleFns.push({ path: `${moduleClassName}.${entry.name}`, decl: entry.decl as ts.FunctionDeclaration });
      continue;
    }
    if (entry.kind === "var") {
      // `declare var x: SomeShape` — the global-object pattern: the var's
      // type names the object whose members the class carries.
      const typeNode = (entry.decl as ts.VariableDeclaration).type!;
      let target: ts.ClassDeclaration | ts.InterfaceDeclaration | undefined;
      if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
        target = surface.objects.get(typeNode.typeName.text);
      }
      if (target === undefined) {
        skipped.push({
          name: entry.name,
          reason: "the var's type is outside the boundary set (only a class or interface reference generates a host object)",
        });
        continue;
      }
      pushClass(collectObjectMembers(target, { surface, skipped }, entry.name));
      continue;
    }
    if (entry.kind === "namespace") {
      const plan: ClassPlan = { name: entry.name, members: [], refs: new Set() };
      for (const node of (entry.inner ?? []) as ts.Node[]) {
        if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
          const fnPath = `${entry.name}.${node.name.text}`;
          const params = mapParams(node.parameters, { surface }, fnPath);
          if (!params.ok) {
            skipped.push({ name: fnPath, reason: params.reason });
            continue;
          }
          const ret = mapReturn(node.type, { surface }, fnPath);
          if (!ret.ok) {
            skipped.push({ name: fnPath, reason: ret.reason });
            continue;
          }
          addRefs(plan.refs, params.plan.refs);
          addRefs(plan.refs, ret.plan.refs);
          plan.members.push(`static fn ${node.name.text}(${params.plan.line})${ret.plan.line};`);
        } else if (ts.isVariableStatement(node)) {
          for (const v of node.declarationList.declarations) {
            if (!ts.isIdentifier(v.name) || v.type === undefined) continue;
            const propPath = `${entry.name}.${v.name.text}`;
            const target = ts.isTypeReferenceNode(v.type) && ts.isIdentifier(v.type.typeName) ? surface.objects.get(v.type.typeName.text) : undefined;
            if (target === undefined) {
              skipped.push({ name: propPath, reason: "the var's type is outside the boundary set" });
              continue;
            }
            pushClass(collectObjectMembers(target, { surface, skipped }, v.name.text));
          }
        }
      }
      pushClass(plan);
    }
  }
  // The module-object class: the top-level functions' statics.
  if (moduleFns.length > 0) {
    const plan: ClassPlan = { name: moduleClassName, members: [], refs: new Set() };
    for (const fn of moduleFns) {
      const params = mapParams(fn.decl.parameters, { surface }, fn.path);
      if (!params.ok) {
        skipped.push({ name: fn.path, reason: params.reason });
        continue;
      }
      const ret = mapReturn(fn.decl.type, { surface }, fn.path);
      if (!ret.ok) {
        skipped.push({ name: fn.path, reason: ret.reason });
        continue;
      }
      addRefs(plan.refs, params.plan.refs);
      addRefs(plan.refs, ret.plan.refs);
      plan.members.push(`static fn ${fn.decl.name!.text}(${params.plan.line})${ret.plan.line};`);
    }
    pushClass(plan);
  }
  // The bare handles: referenced-but-unselected objects (and objects whose
  // members all skipped), so every spelled type resolves in the file.
  for (const plan of classes) {
    for (const ref of plan.refs) {
      if (!classes.some((c) => c.name === ref) && !bareHandles.has(ref)) bareHandles.add(ref);
    }
  }
  if (classes.length === 0 && bareHandles.size === 0) {
    const named =
      skipped.length > 0
        ? ` — every member was skipped:\n${skipped.map((s) => `  ${s.name}: ${s.reason}`).join("\n")}`
        : " — no exported declarations to generate";
    return { ok: false, error: `no declarations generated for '${basename(file)}'${named}` };
  }
  // The emitted text, in the formatter's own shape (two-space indent, one
  // blank line between top-level items, a header comment the project edits
  // in place).
  const lines: string[] = [];
  lines.push(`// Extern declarations for ${pkgName} — generated by \`rho externs from\`;`);
  lines.push("// ordinary rho: edit and commit. Each class is one host object; the");
  lines.push("// members map the .d.ts's surface onto the boundary value table's kinds.");
  for (const handle of [...bareHandles].sort()) {
    lines.push("");
    lines.push(`extern "${ns}" type ${handle};`);
  }
  for (const plan of classes) {
    lines.push("");
    lines.push(`extern "${ns}" class ${plan.name} {`);
    for (const m of plan.members) lines.push(`  ${m}`);
    lines.push("}");
  }
  return { ok: true, result: { text: `${lines.join("\n")}\n`, generated, skipped } };
}
