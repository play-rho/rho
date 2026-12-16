/**
 * Multi-file project driver for rho (`import "vector.rho";`).
 *
 * The law, as implemented here:
 * - An import is `import "vector.rho";` at the top level of a file. The path
 *   resolves relative to the importing file's directory; the module's NAME is
 *   the file's stem and must be a usable identifier (not a keyword, not
 *   `Option`/`Result`, which would hijack built-in `::` paths).
 * - Every imported item is used QUALIFIED: `vector::Item` for types/enums/
 *   traits/structs, `vector::fn_name(...)` for functions. There is no flat
 *   re-export, and transitive imports are not re-exported either — each file
 *   imports what it uses.
 * - Cycles are a compile error naming the chain (`circular import: a -> b -> a`).
 * - The same file imported twice via different spellings normalizes to one
 *   module (same stem + same source text).
 * - Modules are checked as one merged program; every diagnostic carries
 *   composite-source spans plus the `file` it belongs to.
 * - The ROOT file owns `main`; a module defining `main` is a diagnostic and
 *   its `main` is dropped.
 * - Generic instantiation works across module boundaries: a generic declared
 *   in a module monomorphizes per use site exactly like a local one.
 *
 * Path dependencies (`[dependencies]` in rho.toml, resolved by the host and
 * handed in as `options.scopes`):
 * - A dependency maps a NAME to a root directory: `geom = "vendor/geom"`. An
 *   import whose first path segment names a dependency routes into it:
 *   `import "geom/vec.rho";` resolves the rest of the path under that root.
 *   The name is explicit in the import; a bare `import "vec.rho";` never
 *   reaches into a dependency.
 * - Candidates are tried in law order: the importing file's directory first,
 *   then the named dependency's root, and at each location the exact path
 *   first, then the path with `.rho` appended (for an import that does not
 *   already end in `.rho`). An import must resolve to EXACTLY ONE file —
 *   when several candidates answer, that is a compile error naming them all.
 * - The toolchain's standard library is an ordinary dependency named `std`:
 *   every host (CLI, LSP, playground host, site) registers a builtin
 *   dependency `std` whose root is the toolchain's std directory, so
 *   `import "std/json";` resolves there. A project may override it by
 *   declaring its own `[dependencies] std = …`; an explicit manifest entry
 *   wins and the builtin steps aside. The compiler itself has no opinion
 *   about the name — routing is the same first-segment law as any
 *   dependency, and a host that registers nothing sees no std route.
 * - Each project's dependency table applies only to its own files: a file
 *   inside a dependency routes imports against THAT dependency's own table
 *   (its rho.toml [dependencies], walked by the host), never the root's.
 *   The module name stays the file's stem, and all stems share the one
 *   project-wide namespace, so a collision across dependencies is the
 *   existing duplicate-module error.
 * - Dependencies live strictly inside their declaring project, so a
 *   dependency graph cannot cycle; the remaining cycles are import cycles,
 *   and the circular-import diagnosis covers those across boundaries too.
 *
 * Implementation shape: the modules are flattened into ONE `Module` AST.
 * Every top-level item of module `m` is renamed to `m::Name`; references
 * inside `m` to its own items are rewritten to the mangled form, and
 * qualified references `m::Name` written in other files already carry that
 * form once their `::` segments are joined. Because imported items exist only
 * under mangled names, an unqualified reference can never reach another
 * module's item: nothing is re-exported, implicitly or otherwise. The
 * downstream stages (checker, lower, rc, emit) see a single flat module and
 * stay unchanged apart from module-aware unqualified variant resolution.
 *
 * Pure TypeScript with zero Node-only dependencies for browser compatibility:
 * path handling is lexical string work on display names; reading files from
 * disk is the resolver callback's job (CLI / LSP provide it).
 */
import { checkModule } from "./checker.js";
import { parse } from "./parser.js";
import { makeError } from "./span.js";
const MODULE_EXT = ".rho";
/** Keywords: a module stem must not be one, or `stem::item` cannot parse. */
const KEYWORD_MODULE_NAMES = new Set([
    "fn", "let", "mut", "struct", "enum", "match", "if", "else", "while",
    "return", "break", "continue", "true", "false", "pub", "import", "trait",
    "impl", "for", "as", "self",
]);
/** Module names that would hijack built-in `::` paths. */
const RESERVED_MODULE_NAMES = new Set([...KEYWORD_MODULE_NAMES, "Option", "Result"]);
function isValidModuleName(name) {
    if (name.length === 0)
        return false;
    const first = name[0];
    const startOk = (first >= "A" && first <= "Z") || (first >= "a" && first <= "z") || first === "_";
    if (!startOk)
        return false;
    for (const ch of name) {
        if (!((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_" || (ch >= "0" && ch <= "9"))) {
            return false;
        }
    }
    return true;
}
/** The module name for an import path: the file's stem. */
function stemOf(path) {
    const base = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
    return base.endsWith(MODULE_EXT) ? base.slice(0, -MODULE_EXT.length) : base;
}
/** Lexical dirname of a display path ("" when there is no directory part). */
function dirOf(path) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return cut === -1 ? "" : path.slice(0, cut);
}
/** Lexically join a directory and an import path into a display path. */
function joinDisplay(dir, path) {
    const raw = `${dir.length > 0 ? `${dir}/` : ""}${path}`;
    const absolute = raw.startsWith("/");
    const out = [];
    for (const part of raw.split("/")) {
        if (part === "" || part === ".")
            continue;
        if (part === "..") {
            if (out.length > 0 && out[out.length - 1] !== "..") {
                out.pop();
            }
            else if (!absolute) {
                out.push("..");
            }
            continue;
        }
        out.push(part);
    }
    return (absolute ? "/" : "") + out.join("/");
}
/**
 * Deep-clone a value, shifting every `{ start, end }` span by `base`.
 * AST nodes are plain data, so a structural copy is exact.
 */
function shiftSpans(value, base) {
    if (Array.isArray(value)) {
        return value.map((item) => shiftSpans(item, base));
    }
    if (value !== null && typeof value === "object") {
        const source = value;
        const out = {};
        for (const [k, v] of Object.entries(source)) {
            out[k] = shiftSpans(v, base);
        }
        if (typeof out.start === "number" && typeof out.end === "number") {
            out.start = out.start + base;
            out.end = out.end + base;
        }
        return out;
    }
    return value;
}
function shiftDiagnostic(diag, base) {
    return { ...diag, start: diag.start + base, end: diag.end + base };
}
function errorAt(diags, message, span, code = "E0210") {
    diags.push(makeError(message, span, code));
}
/**
 * Normalize a scope display path for prefix matching: forward slashes (the
 * driver's display-path separator), no trailing slash.
 */
function normalizeScopeDir(dir) {
    const slashed = dir.split("\\").join("/");
    return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
}
/**
 * The scope whose directory prefixes `displayPath` deepest — the project the
 * file belongs to, whose own `[dependencies]` table routes its imports. The
 * root scope answers anything else (the compiled sources hang off it).
 */
function scopeOfDisplay(scopes, displayPath) {
    let best;
    let bestLen = -1;
    for (const scope of scopes) {
        const dir = scope.dir;
        if (displayPath === dir || displayPath.startsWith(`${dir}/`)) {
            if (dir.length > bestLen) {
                best = scope;
                bestLen = dir.length;
            }
        }
    }
    return best ?? scopes[0];
}
/**
 * The dependency an import's first path segment names in its scope's table
 * (manifest order decides when names could repeat — they cannot: TOML keys
 * are unique). Only a path with a directory part routes: a bare
 * `import "vec.rho";` never reaches into a dependency.
 */
function dependencyForImport(scope, importPath) {
    const cut = importPath.indexOf("/");
    if (cut <= 0)
        return undefined;
    const head = importPath.slice(0, cut);
    return scope?.dependencies.find((dep) => dep.name === head);
}
function loadModules(source, options) {
    const state = {
        options,
        order: [],
        byName: new Map(),
        scopes: new Map(),
        stack: [],
        diagnostics: [],
        projectScopes: (options.scopes ?? []).map((scope) => ({
            dir: normalizeScopeDir(scope.dir),
            dependencies: scope.dependencies.map((dep) => ({
                name: dep.name,
                root: normalizeScopeDir(dep.root),
            })),
        })),
    };
    // The root file's name is its stem when the caller gave a path (so a file
    // importing the root by its stem is a cycle), but the root's items are
    // always unqualified: `prefix` below stays "" for the root.
    const rootName = options.path !== undefined ? stemOf(options.path) : "";
    loadOne(state, rootName, options.path ?? "<root>", source, undefined, 0, undefined, true);
    return state;
}
function loadOne(state, name, displayPath, source, 
/** The import declaration that pulled this file in (composite coordinates). */
viaImport, base, rootImportSpan, isRoot = false) {
    const existing = state.byName.get(name);
    if (existing !== undefined) {
        const span = viaImport?.span ?? { start: base, end: base + source.length };
        const chainIndex = state.stack.indexOf(name);
        if (chainIndex !== -1) {
            // An ancestor of the same name: a cycle through the current chain.
            const chain = [...state.stack.slice(chainIndex), name].join(" -> ");
            errorAt(state.diagnostics, `circular import: ${chain}`, span);
            return;
        }
        // Off the stack: a repeat import. Identical text normalizes to the one
        // loaded module; a different file under the same stem is ambiguous.
        if (existing.source !== source) {
            errorAt(state.diagnostics, `module '${name}' is already imported from a different file; module names come from file stems and must be unique`, span);
        }
        return;
    }
    const parsed = parse(source);
    for (const diag of parsed.diagnostics) {
        state.diagnostics.push(shiftDiagnostic(diag, base));
    }
    // Cloning shifts every span of this file into composite coordinates. The
    // root (base 0) keeps its own nodes so the returned rootModule and the
    // checker's per-node maps address the same objects for the root file.
    const ast = base === 0 ? parsed.module : shiftSpans(parsed.module, base);
    const info = { name, path: displayPath, base, source, imports: [], ast };
    if (rootImportSpan !== undefined)
        info.rootImportSpan = rootImportSpan;
    state.byName.set(name, info);
    state.order.push(info);
    state.stack.push(name);
    const scope = {
        name,
        prefix: isRoot || name === "" ? "" : `${name}::`,
        imports: new Set(),
        types: new Set(),
        fns: new Set(),
        traits: new Set(),
        allModuleNames: new Set(), // filled once the whole project is loaded
    };
    state.scopes.set(info, scope);
    // This file's own top-level names, for the reference rewriter.
    for (const item of ast.items) {
        if (item.kind === "StructDecl" || item.kind === "EnumDecl")
            scope.types.add(item.name);
        else if (item.kind === "FnDecl")
            scope.fns.add(item.name);
        else if (item.kind === "ExternDecl")
            scope.fns.add(item.name);
        else if (item.kind === "TraitDecl")
            scope.traits.add(item.name);
    }
    for (const item of ast.items) {
        if (item.kind !== "ImportDecl")
            continue;
        const decl = item;
        const importInfo = { path: decl.path, span: decl.span };
        info.imports.push(importInfo);
        state.options.onPath?.(displayPath, decl.path);
        const invalid = validateImportPath(decl.path);
        if (invalid !== undefined) {
            errorAt(state.diagnostics, invalid, decl.span);
            continue;
        }
        const moduleName = stemOf(decl.path);
        if (!isValidModuleName(moduleName)) {
            errorAt(state.diagnostics, `import '${decl.path}': module names come from the file's stem, and '${moduleName}' is not a valid identifier`, decl.span);
            continue;
        }
        if (RESERVED_MODULE_NAMES.has(moduleName)) {
            errorAt(state.diagnostics, `import '${decl.path}': module name '${moduleName}' is reserved; rename the file`, decl.span);
            continue;
        }
        // Candidate resolution. The candidates are, in law order: the importing
        // file's directory first (the unchanged law), then a dependency route
        // named by the first path segment, with the rest of the path under the
        // dependency's root; at each location the exact path answers first, then
        // the path with `.rho` appended (for an import that does not already end
        // in `.rho` — `import "std/json";` and `import "std/json.rho";` name the
        // same file). An import must resolve to exactly one file: when several
        // candidates answer, that is an ambiguity error naming them all.
        const resolve = state.options.resolve;
        const dep = dependencyForImport(scopeOfDisplay(state.projectScopes, displayPath), decl.path);
        /** One candidate: the display path it names and the source that answered. */
        const answers = [];
        for (const candidate of importCandidates(decl.path)) {
            const localDisplay = joinDisplay(dirOf(displayPath), candidate);
            if (resolve !== undefined) {
                const source = resolve(candidate, displayPath);
                if (source !== null && source !== undefined) {
                    answers.push({ display: localDisplay, source });
                }
            }
            if (dep === undefined)
                continue;
            const depDisplay = joinDisplay(dep.root, candidate.slice(dep.name.length + 1));
            // The dependency route and the local route name the same file when the
            // dependency's root IS the importing file's directory: ask once.
            if (resolve === undefined || depDisplay === localDisplay)
                continue;
            const depSource = resolve(depDisplay, displayPath);
            if (depSource !== null && depSource !== undefined) {
                answers.push({ display: depDisplay, source: depSource });
            }
        }
        if (answers.length > 1) {
            // Two answers read as the classic pair; more name every candidate that
            // answered, in law order.
            const named = answers.length === 2
                ? `both '${answers[0].display}' and '${answers[1].display}'`
                : answers.map((a) => `'${a.display}'`).join(", ");
            errorAt(state.diagnostics, `import '${decl.path}' is ambiguous: it resolves to ${named}; an import must resolve to exactly one file`, decl.span, "E0212");
            continue;
        }
        let childDisplay;
        let resolved;
        if (answers.length === 1) {
            childDisplay = answers[0].display;
            resolved = answers[0].source;
        }
        else {
            // Nothing answered: name the lookup law so the next step is obvious —
            // which spellings were tried, and where. A dependency named by the
            // path's first segment is worth mentioning by name — a missing file
            // under a declared dependency root is a common manifest-shaped mistake.
            const where = dep === undefined
                ? "imports resolve against the importing file's directory"
                : `imports resolve against the importing file's directory, then under dependency '${dep.name}' at '${dep.root}'`;
            errorAt(state.diagnostics, `cannot resolve import '${decl.path}'; tried '${importCandidates(decl.path).join("', '")}': ${where}`, decl.span, "E0211");
            continue;
        }
        loadOne(state, moduleName, childDisplay, resolved, decl, nextBase(state), rootImportSpan ?? decl.span);
        // loadOne may have rejected the child (cycle/uniqueness); record the
        // import as resolved only when a module exists under the name.
        if (state.byName.has(moduleName)) {
            scope.imports.add(moduleName);
            importInfo.module = moduleName;
        }
    }
    state.stack.pop();
}
/** The composite offset where the next loaded file's source will start. */
function nextBase(state) {
    const last = state.order[state.order.length - 1];
    return last === undefined ? 0 : last.base + last.source.length + 1;
}
/**
 * The candidate paths one import spelling names, in law order: the exact
 * path first, then the path with `.rho` appended for an import that does not
 * already end in the extension. An import without the extension (`"std/json"`,
 * `"vector"`) therefore names the `.rho` file, and an import that spells the
 * extension (`"std/json.rho"`) keeps the single exact candidate it always had.
 */
function importCandidates(path) {
    return path.endsWith(MODULE_EXT) ? [path] : [path, path + MODULE_EXT];
}
/**
 * Import-path validation shared by the driver: non-empty and relative. The
 * extension is not validated here — an import without `.rho` names the
 * `.rho` file through the candidate law above, and resolution (or the
 * cannot-resolve diagnosis) decides what a spelling answers.
 * Returns the diagnostic message, or undefined when the path is acceptable.
 */
function validateImportPath(path) {
    if (path.length === 0)
        return "import path is empty";
    if (path.startsWith("/")) {
        return `import '${path}' must be a relative path (imports resolve against the importing file's directory)`;
    }
    return undefined;
}
// ----------------------------------------------------------------------
// Rewriting: flatten module-qualified names into the merged AST
// ----------------------------------------------------------------------
/**
 * Rewrite one module's items so the merged single `Module` resolves the way
 * the per-file law requires:
 * - this module's own top-level items become `name::item` (no-op for the root);
 * - qualified references through imported modules join into that form;
 * - unqualified references to another module's items are left alone, where
 *   the flat table correctly reports them undefined — nothing is re-exported.
 */
function rewriteModule(items, scope, diagnostics) {
    const ctx = { scope, diagnostics };
    const out = [];
    for (const item of items) {
        if (item.kind === "ImportDecl")
            continue; // consumed by the loader
        if (item.kind === "FnDecl") {
            // rewriteFnDecl applies the mangled name (and skips it for methods).
            rewriteFnDecl(item, ctx, false);
            out.push(item);
        }
        else if (item.kind === "ExternDecl") {
            // An extern is a module-scope function: it gains the mangled name like
            // any fn (its calls were rewritten through scope.fns above), and the
            // wasm import's field name becomes the qualified name — two modules
            // declaring `extern "env" fn add` then bind two distinct imports
            // instead of colliding on one.
            if (scope.prefix !== "")
                item.name = scope.prefix + item.name;
            for (const param of item.params)
                rewriteTypeExpr(param.type, ctx);
            if (item.returnType !== undefined)
                rewriteTypeExpr(item.returnType, ctx);
            out.push(item);
        }
        else if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
            if (scope.prefix !== "")
                item.name = scope.prefix + item.name;
            if (item.kind === "StructDecl") {
                for (const field of item.fields)
                    rewriteTypeExpr(field.type, ctx);
            }
            else {
                for (const variant of item.variants) {
                    for (const payload of variant.payload ?? [])
                        rewriteTypeExpr(payload, ctx);
                }
            }
            out.push(item);
        }
        else if (item.kind === "TraitDecl") {
            if (scope.prefix !== "")
                item.name = scope.prefix + item.name;
            rewriteTraitDecl(item, ctx);
            out.push(item);
        }
        else if (item.kind === "ImplDecl") {
            rewriteImplDecl(item, ctx);
            out.push(item);
        }
    }
    return out;
}
function rewriteTraitDecl(decl, ctx) {
    for (const method of decl.methods) {
        for (const param of method.params)
            rewriteTypeExpr(param.type, ctx);
        if (method.returnType !== undefined)
            rewriteTypeExpr(method.returnType, ctx);
    }
}
function rewriteImplDecl(decl, ctx) {
    rewriteTypeExpr(decl.targetType, ctx);
    if (decl.traitName !== undefined) {
        if (!decl.traitName.includes("::") && ctx.scope.traits.has(decl.traitName)) {
            decl.traitName = ctx.scope.prefix + decl.traitName;
        }
    }
    for (const method of decl.methods)
        rewriteFnDecl(method, ctx, true);
}
/** Rewrite a function's signature and body. Methods keep their names. */
function rewriteFnDecl(decl, ctx, isMethod) {
    if (!isMethod && ctx.scope.prefix !== "") {
        decl.name = ctx.scope.prefix + decl.name;
    }
    // A bound names this module's traits the same way an impl header does: the
    // trait itself gains the module prefix during the merge, so an unqualified
    // bound must be prefixed too or it dangles after the merge.
    if (ctx.scope.prefix !== "" && decl.typeParamBounds !== undefined) {
        for (const bound of decl.typeParamBounds) {
            for (const trait of bound.traits) {
                if (!trait.name.includes("::") && ctx.scope.traits.has(trait.name)) {
                    trait.name = ctx.scope.prefix + trait.name;
                }
            }
        }
    }
    const shadowed = new Set();
    for (const param of decl.params) {
        rewriteTypeExpr(param.type, ctx);
        shadowed.add(param.name);
    }
    if (decl.returnType !== undefined)
        rewriteTypeExpr(decl.returnType, ctx);
    rewriteBlock(decl.body, ctx, shadowed);
}
/** Rewrite a type expression's named types to this module's mangled form. */
function rewriteTypeExpr(te, ctx) {
    if (te.kind === "NamedType") {
        // A qualified name was written against another module (`vector::Item`)
        // and already matches the registered (mangled) declaration; an
        // unqualified name is this module's own item when declared here.
        if (!te.name.includes("::") && ctx.scope.types.has(te.name) && ctx.scope.prefix !== "") {
            te.name = ctx.scope.prefix + te.name;
        }
        for (const arg of te.typeArgs)
            rewriteTypeExpr(arg, ctx);
        return;
    }
    // `dyn Trait` names a trait the same way an impl header does: an
    // unqualified name of this module's trait gains the module prefix.
    if (te.kind === "DynTypeExpr") {
        if (!te.name.includes("::") && ctx.scope.traits.has(te.name) && ctx.scope.prefix !== "") {
            te.name = ctx.scope.prefix + te.name;
        }
        return;
    }
    if (te.kind === "FnTypeExpr") {
        for (const param of te.params)
            rewriteTypeExpr(param, ctx);
        rewriteTypeExpr(te.ret, ctx);
    }
    if (te.kind === "TupleTypeExpr") {
        // A tuple's element types rewrite like any other type position: a
        // module-generic (`Pair[T]`) inside a tuple type must gain the module
        // prefix, or the checker resolves it against nothing ("unknown generic
        // type").
        for (const element of te.elems)
            rewriteTypeExpr(element, ctx);
    }
}
function rewriteBlock(block, ctx, shadowed) {
    for (const stmt of block.stmts)
        rewriteStmt(stmt, ctx, shadowed);
    if (block.tail !== undefined)
        rewriteExpr(block.tail, ctx, shadowed);
}
function rewriteStmt(stmt, ctx, shadowed) {
    switch (stmt.kind) {
        case "LetStmt": {
            // The initializer runs before the binding exists, so `let f = f(...)`
            // inside a module calls the module-level `f`.
            rewriteExpr(stmt.init, ctx, shadowed);
            if (stmt.type !== undefined)
                rewriteTypeExpr(stmt.type, ctx);
            shadowed.add(stmt.name);
            return;
        }
        case "AssignStmt": {
            if (stmt.target.kind === "FieldTarget")
                rewriteExpr(stmt.target.object, ctx, shadowed);
            // An index write `obj[i] = v` (or the compound `obj[i] += v`): the
            // indexed expression and the index are expression positions exactly
            // like the field target's object, with the same rewrite law.
            if (stmt.target.kind === "IndexTarget") {
                rewriteExpr(stmt.target.object, ctx, shadowed);
                rewriteExpr(stmt.target.index, ctx, shadowed);
            }
            rewriteExpr(stmt.value, ctx, shadowed);
            return;
        }
        case "WhileStmt":
            rewriteExpr(stmt.cond, ctx, shadowed);
            rewriteBlock(stmt.body, ctx, new Set(shadowed));
            return;
        case "ForStmt": {
            if (stmt.iterable.kind === "range") {
                rewriteExpr(stmt.iterable.start, ctx, shadowed);
                rewriteExpr(stmt.iterable.end, ctx, shadowed);
            }
            else {
                rewriteExpr(stmt.iterable.expr, ctx, shadowed);
            }
            const inner = new Set(shadowed);
            inner.add(stmt.name);
            // `for i, v in items` binds the index alongside the element: the
            // index name shadows this module's top-level fns inside the body the
            // same way the element name does, or a body reference to it is
            // rewritten to a mangled fn the loop binding hides.
            if (stmt.indexName !== undefined)
                inner.add(stmt.indexName);
            rewriteBlock(stmt.body, ctx, inner);
            return;
        }
        case "ReturnStmt":
            if (stmt.value !== undefined)
                rewriteExpr(stmt.value, ctx, shadowed);
            return;
        case "ExprStmt":
            rewriteExpr(stmt.expr, ctx, shadowed);
            return;
        default:
            return; // BreakStmt / ContinueStmt bind nothing
    }
}
/** Names a pattern binds (ident patterns, recursively into variants). */
function patternBinds(pattern, into) {
    switch (pattern.kind) {
        case "IdentPat":
            into.add(pattern.name);
            return;
        case "VariantPat":
            for (const field of pattern.fields)
                patternBinds(field, into);
            return;
        default:
            return;
    }
}
function rewriteExpr(expr, ctx, shadowed) {
    switch (expr.kind) {
        case "IdentExpr":
            // A reference to this module's own top-level function (as a callee or a
            // first-class value) — rewritten to its mangled name unless a local
            // binding shadows it.
            if (ctx.scope.prefix !== "" && !shadowed.has(expr.name) && ctx.scope.fns.has(expr.name)) {
                expr.name = ctx.scope.prefix + expr.name;
            }
            return;
        case "PathExpr":
            rewritePathExpr(expr, ctx);
            return;
        case "CallExpr":
            rewriteExpr(expr.callee, ctx, shadowed);
            for (const arg of expr.args)
                rewriteExpr(arg, ctx, shadowed);
            return;
        case "IndexExpr":
            // An index read `obj[i]` (the sugar's node): both the indexed
            // expression and the index itself are ordinary expression positions —
            // `lib::make()[0]` indexes an imported module's call result and
            // `xs[lib::pick(i)]` carries a qualified path inside the brackets —
            // so both sides must ride the same walk as every other expression,
            // or the checker sees the unrewritten `lib::make` path and reports
            // "unknown enum 'lib'".
            rewriteExpr(expr.object, ctx, shadowed);
            rewriteExpr(expr.index, ctx, shadowed);
            return;
        case "FieldExpr":
            rewriteExpr(expr.object, ctx, shadowed);
            return;
        case "UnaryExpr":
            rewriteExpr(expr.operand, ctx, shadowed);
            return;
        case "BinaryExpr":
            rewriteExpr(expr.left, ctx, shadowed);
            rewriteExpr(expr.right, ctx, shadowed);
            return;
        case "CastExpr":
            rewriteExpr(expr.expr, ctx, shadowed);
            rewriteTypeExpr(expr.targetType, ctx);
            return;
        case "TryExpr":
            rewriteExpr(expr.expr, ctx, shadowed);
            return;
        case "StructLitExpr":
            rewriteStructLit(expr, ctx);
            return;
        case "BlockExpr":
            rewriteBlock(expr, ctx, new Set(shadowed));
            return;
        case "IfExpr":
            rewriteExpr(expr.cond, ctx, shadowed);
            rewriteBlock(expr.thenBranch, ctx, new Set(shadowed));
            if (expr.elseBranch !== undefined) {
                if (expr.elseBranch.kind === "IfExpr")
                    rewriteExpr(expr.elseBranch, ctx, shadowed);
                else
                    rewriteBlock(expr.elseBranch, ctx, new Set(shadowed));
            }
            return;
        case "MatchExpr": {
            rewriteExpr(expr.scrutinee, ctx, shadowed);
            for (const arm of expr.arms) {
                rewritePattern(arm.pattern, ctx);
                const inner = new Set(shadowed);
                patternBinds(arm.pattern, inner);
                rewriteExpr(arm.body, ctx, inner);
            }
            return;
        }
        case "ClosureExpr": {
            const inner = new Set(shadowed);
            for (const param of expr.params) {
                rewriteTypeExpr(param.type, ctx);
                inner.add(param.name);
            }
            rewriteTypeExpr(expr.returnType, ctx);
            rewriteBlock(expr.body, ctx, inner);
            return;
        }
        case "InterpStringExpr":
            for (const part of expr.parts) {
                if (part.kind === "expr")
                    rewriteExpr(part.expr, ctx, shadowed);
            }
            return;
        case "TupleExpr":
            // A tuple literal's elements are ordinary expressions: a reference to
            // this module's own top-level function inside one must gain the mangled
            // name like any other call or value position, or the checker reports
            // "undefined function" for the flattened module.
            for (const element of expr.elems)
                rewriteExpr(element, ctx, shadowed);
            return;
        case "ArrayLitExpr":
        case "SetLitExpr":
            // Collection literal elements are ordinary expression positions too —
            // same law as the tuple case above.
            for (const element of expr.elems)
                rewriteExpr(element, ctx, shadowed);
            return;
        case "MapLitExpr":
            // Both sides of every entry are ordinary expression positions.
            for (const entry of expr.entries) {
                rewriteExpr(entry.key, ctx, shadowed);
                rewriteExpr(entry.value, ctx, shadowed);
            }
            return;
        default:
            return; // literals and ErrorExpr bind nothing
    }
}
function rewriteStructLit(expr, ctx) {
    if (!expr.name.includes("::") && ctx.scope.types.has(expr.name) && ctx.scope.prefix !== "") {
        expr.name = ctx.scope.prefix + expr.name;
    }
    if (expr.typeArgs !== undefined) {
        for (const te of expr.typeArgs)
            rewriteTypeExpr(te, ctx);
    }
    for (const field of expr.fields)
        rewriteExpr(field.value, ctx, new Set());
}
/** Rewrite a pattern's enum references (module-qualified or own-module). */
function rewritePattern(pattern, ctx) {
    if (pattern.kind !== "VariantPat")
        return;
    if (pattern.enumName !== undefined) {
        if (pattern.enumName.includes("::")) {
            const head = pattern.enumName.split("::")[0];
            if (ctx.scope.allModuleNames.has(head) && !ctx.scope.imports.has(head)) {
                errorAt(ctx.diagnostics, `module '${head}' is not imported here; imports are not re-exported, add import "${head}${MODULE_EXT}" to this file`, pattern.span);
                // Blank the pattern so the checker does not repeat the diagnosis.
                Object.assign(pattern, { kind: "ErrorPat" });
                return;
            }
        }
        else if (ctx.scope.types.has(pattern.enumName) && ctx.scope.prefix !== "") {
            pattern.enumName = ctx.scope.prefix + pattern.enumName;
        }
    }
    for (const field of pattern.fields)
        rewritePattern(field, ctx);
}
/**
 * Rewrite a `::` path expression. The first segment decides:
 * - an imported module name → join into the mangled item name
 *   (`vector::helper` used as a value, `vector::Color::Red` as a variant);
 * - this module's own enum name → prefix it (the ordinary `Color::Red`);
 * - any other module name that exists in the project → "not imported" (the
 *   no-re-export law); anything else is left for the checker to report, which
 *   keeps the single-file "unknown enum 'X'" message for plain typos.
 */
function rewritePathExpr(expr, ctx) {
    const segments = expr.segments;
    const head = segments[0];
    if (segments.length < 2)
        return;
    if (ctx.scope.imports.has(head)) {
        if (segments.length === 2) {
            // `vector::helper` used as a value: an IdentExpr with the mangled name.
            // Rewritten in place (the node's parents hold it by identity); the
            // leftover `segments` field is emptied and dropped.
            const record = expr;
            record.kind = "IdentExpr";
            record.name = segments.join("::");
            delete record.segments;
            return;
        }
        if (segments.length === 3) {
            // `vector::Color::Red` — collapse the module into the enum name.
            segments[0] = `${head}::${segments[1]}`;
            segments.splice(1, 1);
            return;
        }
        errorAt(ctx.diagnostics, `path '${segments.join("::")}' has too many segments; at most module::Type::Variant is supported`, expr.span);
        return;
    }
    if (ctx.scope.types.has(head)) {
        if (segments.length === 2) {
            if (ctx.scope.prefix !== "")
                segments[0] = ctx.scope.prefix + head;
            return;
        }
        errorAt(ctx.diagnostics, `path '${segments.join("::")}' has too many segments; at most module::Type::Variant is supported`, expr.span);
        return;
    }
    if (ctx.scope.allModuleNames.has(head)) {
        errorAt(ctx.diagnostics, `module '${head}' is not imported here; imports are not re-exported, add import "${head}${MODULE_EXT}" to this file`, expr.span);
        // The checker has nothing to add here; blank the reference so the
        // "unknown enum" fallback does not repeat the diagnosis.
        const record = expr;
        record.kind = "ErrorExpr";
        delete record.segments;
    }
}
// ----------------------------------------------------------------------
// Merging: one flat AST, the root owns main
// ----------------------------------------------------------------------
function mergeModules(state) {
    const allModuleNames = new Set();
    for (const info of state.order) {
        if (info.name !== "")
            allModuleNames.add(info.name);
    }
    for (const scope of state.scopes.values()) {
        scope.allModuleNames = allModuleNames;
    }
    const rootInfo = state.order[0];
    const mergedItems = [];
    for (const info of state.order) {
        const scope = state.scopes.get(info);
        const kept = [];
        for (const item of info.ast.items) {
            // The root file owns the entry point; a module's main is a diagnostic
            // and is dropped so the root's main stays the program's main.
            if (info !== rootInfo && item.kind === "FnDecl" && item.name === "main") {
                errorAt(state.diagnostics, "main is only valid in the program's root file", item.nameSpan);
                continue;
            }
            kept.push(item);
        }
        mergedItems.push(...rewriteModule(kept, scope, state.diagnostics));
    }
    const rootAst = rootInfo.ast;
    return {
        module: { kind: "Module", items: mergedItems, span: rootAst.span },
        rootModule: rootAst,
    };
}
/** Which loaded module contains a composite offset (for diagnostic files). */
export function moduleAtOffset(modules, offset) {
    let found = modules[0];
    for (const info of modules) {
        if (offset >= info.base)
            found = info;
        else
            break;
    }
    return found;
}
/**
 * The module a diagnostic belongs to, and the diagnostic rewritten into that
 * file's own coordinates (root-file diagnostics keep their offsets, since the
 * root sits at composite offset 0). Callers format with
 * `formatDiagnostic(module.source, local, module.path)` to get true per-file
 * line/column numbers and snippets.
 */
export function locateDiagnostic(diag, modules) {
    const module = moduleAtOffset(modules, diag.start);
    const local = module.base === 0
        ? diag
        : { ...diag, start: diag.start - module.base, end: diag.end - module.base };
    return { module, local };
}
// ----------------------------------------------------------------------
// Entry point: load, merge, check
// ----------------------------------------------------------------------
/**
 * Build a multi-file project: resolve every import, flatten the modules into
 * one AST and run the checker over it. Diagnostics (parse, driver, and check)
 * come back in composite-source coordinates with `file` set per module.
 */
export function buildProject(source, options = {}) {
    const state = loadModules(source, options);
    // Composite source: the root file first (spans unshifted), then each
    // imported file after a newline, so per-file line/column numbers stay the
    // real ones.
    let composite = "";
    for (const info of state.order) {
        composite += (composite.length > 0 ? "\n" : "") + info.source;
    }
    const { module, rootModule } = mergeModules(state);
    const checked = checkModule(module, state.diagnostics);
    const diagnostics = checked.diagnostics;
    for (const diag of diagnostics) {
        diag.file = moduleAtOffset(state.order, diag.start).path;
    }
    return {
        ok: !diagnostics.some((d) => d.severity === "error"),
        diagnostics,
        module,
        rootModule,
        composite,
        modules: state.order,
        check: checked,
    };
}
//# sourceMappingURL=project.js.map