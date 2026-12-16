/**
 * Recursive-descent + Pratt expression parser for rho with error recovery.
 * Collects multiple diagnostics instead of aborting on the first syntax error.
 */
import { splitInterpolation, tokenize, unescapeCharLiteral, unescapeStringLiteral, unescapeStringText, } from "./lexer.js";
import { DIAGNOSTIC_LIMIT_CODE, MAX_DIAGNOSTICS, diagnosticLimitNote, makeError, makeSpan, mergeSpans, visibleText } from "./span.js";
/**
 * Binary operator precedence, loosest binds lowest. Bitwise operators sit
 * between the comparison operators and the shift operators: `|` < `^` < `&` <
 * `<< >>` < additive < multiplicative, while `||` < `&&` < equality <
 * comparison stay below all of them.
 */
const BINARY_PRECEDENCE = {
    PipePipe: { prec: 1, op: "||" },
    AmpAmp: { prec: 2, op: "&&" },
    EqEq: { prec: 3, op: "==" },
    BangEq: { prec: 3, op: "!=" },
    Lt: { prec: 4, op: "<" },
    LtEq: { prec: 4, op: "<=" },
    Gt: { prec: 4, op: ">" },
    GtEq: { prec: 4, op: ">=" },
    Pipe: { prec: 5, op: "|" },
    Caret: { prec: 6, op: "^" },
    Amp: { prec: 7, op: "&" },
    Shl: { prec: 8, op: "<<" },
    Shr: { prec: 8, op: ">>" },
    Plus: { prec: 9, op: "+" },
    Minus: { prec: 9, op: "-" },
    Star: { prec: 10, op: "*" },
    Slash: { prec: 10, op: "/" },
    Percent: { prec: 10, op: "%" },
};
const ASSIGN_OPS = {
    Eq: "=",
    PlusEq: "+=",
    MinusEq: "-=",
    StarEq: "*=",
    SlashEq: "/=",
    PercentEq: "%=",
    AmpEq: "&=",
    PipeEq: "|=",
    CaretEq: "^=",
    ShlEq: "<<=",
    ShrEq: ">>=",
};
const ITEM_START_TOKENS = new Set([
    "Fn",
    "Struct",
    "Enum",
    "Pub",
    "Import",
    "Trait",
    "Impl",
    "Extern",
]);
const STMT_START_TOKENS = new Set([
    "Let",
    "While",
    "For",
    "Return",
    "Break",
    "Continue",
]);
/**
 * Token budget for the `{`-vs-literal lookahead scan (looksLikeCollection-
 * Literal): beyond this many tokens the braces read as a block. Ordinary
 * collection literals and blocks decide within a handful of tokens; the
 * budget only bounds the cost of pathological bodies.
 */
const COLLECTION_LIT_SCAN_LIMIT = 256;
function isBlockLikeExpr(expr) {
    return (expr.kind === "BlockExpr" ||
        expr.kind === "IfExpr" ||
        expr.kind === "MatchExpr" ||
        expr.kind === "ClosureExpr");
}
function parseIntLiteralToken(tok) {
    let raw = tok.text;
    let suffix;
    for (const s of ["i32", "i64", "byte"]) {
        if (raw.endsWith(s)) {
            suffix = s;
            raw = raw.slice(0, raw.length - s.length);
            break;
        }
    }
    const cleaned = raw.replaceAll("_", "");
    let value = 0n;
    try {
        value = BigInt(cleaned);
    }
    catch {
        value = 0n;
    }
    if (suffix !== undefined) {
        return { kind: "IntLitExpr", raw: tok.text, value, suffix, span: tok.span };
    }
    return { kind: "IntLitExpr", raw: tok.text, value, span: tok.span };
}
function parseFloatLiteralToken(tok) {
    let raw = tok.text;
    let suffix;
    for (const s of ["f32", "f64"]) {
        if (raw.endsWith(s)) {
            suffix = s;
            raw = raw.slice(0, raw.length - s.length);
            break;
        }
    }
    const cleaned = raw.replaceAll("_", "");
    // A hex literal is an integer by grammar, and Number.parseFloat does not
    // know the 0x prefix (`parseFloat("0xFF")` is 0), so a suffixed hex float
    // takes its mantissa from a radix-16 parse: `0xFFf64` is 255.0.
    const value = /^0[xX]/.test(cleaned)
        ? Number.parseInt(cleaned, 16)
        : Number.parseFloat(cleaned);
    if (suffix !== undefined) {
        return {
            kind: "FloatLitExpr",
            raw: tok.text,
            value: Number.isNaN(value) ? 0 : value,
            suffix,
            span: tok.span,
        };
    }
    return {
        kind: "FloatLitExpr",
        raw: tok.text,
        value: Number.isNaN(value) ? 0 : value,
        span: tok.span,
    };
}
class Parser {
    /**
     * Nesting limit after which the parser reports a diagnostic and abandons
     * the construct instead of recursing until the JavaScript stack overflows.
     * Measured against the point where deep inputs overflow the default
     * Node.js stack in some pipeline stage: the parser itself dies around 1000
     * nested parens/blocks, the checker/lowering around 1000 else-if branches
     * or 1600 `+` operands, and the formatter's recursive walk around 900
     * nested matches. A uniform limit of 600 keeps every construct family at
     * or below ~60% of its measured limit, and since every AST this parser can
     * build is at most this deep, the downstream walkers stay inside their
     * budget too.
     */
    static MAX_NESTING_DEPTH = 600;
    tokens;
    diagnostics;
    pos = 0;
    /** Current nesting depth: guarded constructs plus accumulated operand spines. */
    depth;
    /** Set once the nesting diagnostic has been reported for this parse. */
    reportedDepthOverflow = false;
    /** Set once a diagnostic was dropped because the list hit MAX_DIAGNOSTICS. */
    truncated = false;
    constructor(tokens, initialDiagnostics, startDepth = 0) {
        this.tokens = tokens;
        this.diagnostics = [...initialDiagnostics];
        this.depth = startDepth;
    }
    peek(offset = 0) {
        const idx = this.pos + offset;
        if (idx < this.tokens.length) {
            return this.tokens[idx];
        }
        return this.tokens[this.tokens.length - 1];
    }
    prev() {
        if (this.pos > 0) {
            return this.tokens[this.pos - 1];
        }
        return this.tokens[0];
    }
    at(kind) {
        return this.peek().kind === kind;
    }
    atEof() {
        return this.peek().kind === "Eof";
    }
    advance() {
        const tok = this.peek();
        if (tok.kind !== "Eof") {
            this.pos++;
        }
        return tok;
    }
    eat(kind) {
        if (this.at(kind)) {
            return this.advance();
        }
        return undefined;
    }
    error(message, span, code = "E0100") {
        if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
            this.truncated = true;
            return;
        }
        this.diagnostics.push(makeError(message, span ?? this.peek().span, code));
    }
    expect(kind, expectedLabel) {
        if (this.at(kind)) {
            return this.advance();
        }
        const got = this.peek();
        const gotDesc = got.kind === "Eof" ? "end of file" : `'${visibleText(got.text)}'`;
        this.error(`expected ${expectedLabel}, found ${gotDesc}`, got.span);
        return undefined;
    }
    /** How a token reads inside a diagnostic: "end of file" or the quoted, printable text. */
    tokenDesc(tok) {
        return tok.kind === "Eof" ? "end of file" : `'${visibleText(tok.text)}'`;
    }
    synchronizeItem() {
        if (!this.atEof()) {
            this.advance();
        }
        while (!this.atEof() && !ITEM_START_TOKENS.has(this.peek().kind)) {
            this.advance();
        }
    }
    synchronizeStmt() {
        while (!this.atEof()) {
            const k = this.peek().kind;
            if (k === "Semi") {
                this.advance();
                return;
            }
            if (k === "RBrace" || STMT_START_TOKENS.has(k) || ITEM_START_TOKENS.has(k)) {
                return;
            }
            this.advance();
        }
    }
    /**
     * Enter a nested construct (expression, pattern, or type). Reports the
     * nesting diagnostic — once per parse — and runs error recovery when the
     * construct would nest past MAX_NESTING_DEPTH; the caller then returns its
     * error node immediately. Every caller pairs this with `leaveNesting`.
     */
    enterNesting(span) {
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(span);
            this.synchronizeDepthOverflow();
            return false;
        }
        return true;
    }
    leaveNesting() {
        this.depth--;
    }
    /**
     * Error recovery after a nesting overflow: the overflowing construct is
     * abandoned, so consume tokens up to — but not including — the closer
     * (`)`, `]`, `}`) that ends one of the enclosing constructs, or up to a
     * top-level `;`. The enclosing levels then unwind through their usual
     * `expect` paths without a cascade of secondary errors.
     */
    synchronizeDepthOverflow() {
        // Bracket depth of everything consumed so far: the opens that are still
        // unclosed belong to the enclosing constructs.
        let opens = 0;
        for (let i = 0; i < this.pos && i < this.tokens.length; i++) {
            const k = this.tokens[i].kind;
            if (k === "LParen" || k === "LBrace" || k === "LBracket") {
                opens++;
            }
            else if (k === "RParen" || k === "RBrace" || k === "RBracket") {
                opens = Math.max(0, opens - 1);
            }
        }
        // Consume up to the closer of the nearest enclosing construct: the
        // overflowing construct's own brackets balance back to `entry`, and the
        // next closer after that belongs to the enclosing level, which unwinds
        // through its usual `expect` path.
        const entry = opens;
        while (!this.atEof()) {
            const k = this.peek().kind;
            if (k === "RParen" || k === "RBrace" || k === "RBracket") {
                if (opens === entry) {
                    return; // closes an enclosing construct; leave it for the caller
                }
                opens--;
                this.advance();
                continue;
            }
            if (k === "Semi" && opens === entry) {
                return; // statement boundary; leave it for the caller
            }
            if (k === "LParen" || k === "LBrace" || k === "LBracket") {
                opens++;
            }
            this.advance();
        }
    }
    parseModule() {
        const items = [];
        const startSpan = this.peek().span;
        while (!this.atEof()) {
            const beforePos = this.pos;
            const item = this.parseItem();
            if (item !== undefined) {
                items.push(item);
            }
            else if (this.pos === beforePos) {
                this.synchronizeItem();
            }
        }
        const endSpan = this.prev().span;
        if (this.truncated && !this.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE)) {
            this.diagnostics.push(diagnosticLimitNote());
        }
        return {
            module: {
                kind: "Module",
                items,
                span: mergeSpans(startSpan, endSpan),
            },
            diagnostics: this.diagnostics,
        };
    }
    parseItem() {
        const startTok = this.peek();
        let isPub = false;
        if (this.eat("Pub")) {
            isPub = true;
        }
        const kind = this.peek().kind;
        if (kind === "Fn") {
            return this.parseFnDecl(isPub, startTok.span);
        }
        if (kind === "Struct") {
            return this.parseStructDecl(isPub, startTok.span);
        }
        if (kind === "Enum") {
            return this.parseEnumDecl(isPub, startTok.span);
        }
        if (kind === "Trait") {
            return this.parseTraitDecl(isPub, startTok.span);
        }
        if (kind === "Impl" && !isPub) {
            return this.parseImplDecl(startTok.span);
        }
        if (kind === "Import" && !isPub) {
            return this.parseImportDecl();
        }
        if (kind === "Extern") {
            // An extern is an import, never an export: `pub` has no meaning on it
            // (an import's externs are used qualified, like its functions). The
            // declaration still parses, so the one error stands without a cascade.
            if (isPub) {
                this.error("an extern cannot be 'pub' — an extern imports a host function; 'pub' exports this module's own functions", this.prev().span);
            }
            return this.parseExternDecl();
        }
        const got = this.peek();
        this.error(`expected top-level item ('fn', 'struct', 'enum', 'trait', 'impl', 'import', or 'extern'), found ${this.tokenDesc(got)}`, got.span);
        this.synchronizeItem();
        return undefined;
    }
    /**
     * `import "vector.rho";` — a module path written as a string literal. The
     * path resolves relative to the importing file's directory; the module's
     * name is the file's stem and becomes the qualifier for its items
     * (`vector::Item`). Only a string literal is accepted: dotted or `::`-joined
     * module paths have no meaning while modules are plain files.
     */
    parseImportDecl() {
        const start = this.advance().span;
        let path = "";
        const tok = this.peek();
        if (tok.kind === "StringLit") {
            this.advance();
            path = unescapeStringLiteral(tok.text);
        }
        else {
            this.error(`expected a module path string after 'import' (for example import "vector.rho"), found ${this.tokenDesc(tok)}`, tok.span);
        }
        const semi = this.expect("Semi", "';'");
        const end = semi ? semi.span : this.prev().span;
        return { kind: "ImportDecl", path, span: mergeSpans(start, end) };
    }
    /**
     * `extern "env" fn now() -> f64;` — a host function the compiled module
     * imports. The module name is a string literal (dots and any content are
     * allowed); the rest mirrors a function declaration's header, but there is
     * no body: the declaration ends at `;`. A `{` where the `;` belongs is the
     * natural grammar outcome (an extern cannot have a body) and its recovery
     * is bounded: everything up to the next top-level `;` or item keyword is
     * skipped, so the misspelling reports once.
     */
    parseExternDecl() {
        const start = this.advance().span;
        let module = "";
        const modTok = this.peek();
        if (modTok.kind === "StringLit") {
            this.advance();
            module = unescapeStringLiteral(modTok.text);
        }
        else {
            this.error(`expected the extern's module name as a string literal (for example "env"), found ${this.tokenDesc(modTok)}`, modTok.span);
        }
        this.expect("Fn", "'fn' after the extern's module name");
        const nameTok = this.expect("Ident", "function name");
        const name = nameTok?.text ?? "<error>";
        const nameSpan = nameTok?.span ?? this.peek().span;
        // Type parameters are parsed for a clean `]` recovery but always rejected
        // by the checker: monomorphization has no host function to instantiate.
        const typeParams = this.parseTypeParams();
        const params = this.parseParamList();
        let returnType;
        if (this.eat("Arrow")) {
            returnType = this.parseTypeExpr();
        }
        const semi = this.expect("Semi", "';' after extern declaration (no body)");
        if (semi === undefined) {
            // Skip a miswritten body up to the statement boundary or the next item,
            // so the one error stands instead of a cascade from the stray braces.
            while (!this.atEof() && !this.at("Semi") && !ITEM_START_TOKENS.has(this.peek().kind)) {
                this.advance();
            }
            this.eat("Semi");
        }
        const end = semi ? semi.span : this.prev().span;
        const decl = {
            kind: "ExternDecl",
            module,
            name,
            nameSpan,
            params,
            span: mergeSpans(start, end),
        };
        if (typeParams !== undefined) {
            decl.typeParams = typeParams.names;
            if (typeParams.bounds !== undefined)
                decl.typeParamBounds = typeParams.bounds;
        }
        if (returnType !== undefined)
            decl.returnType = returnType;
        return decl;
    }
    /**
     * Parse the `[T, U: Draw + Hashable]` type parameter list of a declaration.
     * Returns the bare parameter names plus, when at least one parameter carries
     * a `: Trait (+ Trait)*` bound, the bounds as written.
     */
    parseTypeParams() {
        if (!this.eat("LBracket"))
            return undefined;
        const params = [];
        let bounds;
        while (!this.at("RBracket") && !this.atEof()) {
            const tok = this.expect("Ident", "type parameter name");
            if (!tok)
                break;
            params.push(tok.text);
            if (this.eat("Colon")) {
                const traits = [];
                while (!this.at("RBracket") && !this.atEof()) {
                    const traitTok = this.expect("Ident", "trait name in bound");
                    if (traitTok)
                        traits.push({ name: traitTok.text, nameSpan: traitTok.span });
                    if (!this.eat("Plus"))
                        break;
                }
                if (traits.length > 0) {
                    bounds = bounds ?? [];
                    bounds.push({ param: tok.text, traits });
                }
            }
            if (!this.eat("Comma"))
                break;
        }
        this.expect("RBracket", "']'");
        return bounds !== undefined ? { names: params, bounds } : { names: params };
    }
    parseParamList() {
        const params = [];
        this.expect("LParen", "'('");
        while (!this.at("RParen") && !this.atEof() && !this.at("LBrace")) {
            const before = this.pos;
            const pName = this.expect("Ident", "parameter name");
            if (!pName) {
                while (!this.at("Comma") && !this.at("RParen") && !this.at("LBrace") && !this.atEof()) {
                    this.advance();
                }
                if (this.eat("Comma"))
                    continue;
                break;
            }
            if (pName.text === "self" && !this.at("Colon")) {
                params.push({
                    name: "self",
                    nameSpan: pName.span,
                    type: { kind: "NamedType", name: "Self", typeArgs: [], span: pName.span },
                    isSelf: true,
                    span: pName.span,
                });
            }
            else {
                this.expect("Colon", "':' after parameter name");
                const pType = this.parseTypeExpr();
                params.push({
                    name: pName.text,
                    nameSpan: pName.span,
                    type: pType,
                    span: mergeSpans(pName.span, pType.span),
                });
            }
            if (!this.eat("Comma")) {
                break;
            }
            if (this.pos === before)
                break;
        }
        this.expect("RParen", "')'");
        return params;
    }
    parseTraitDecl(isPub, startSpan) {
        this.expect("Trait", "'trait'");
        const nameTok = this.expect("Ident", "trait name");
        const name = nameTok?.text ?? "<error>";
        const nameSpan = nameTok?.span ?? this.peek().span;
        this.expect("LBrace", "'{'");
        const methods = [];
        while (!this.at("RBrace") && !this.atEof()) {
            const before = this.pos;
            const fnTok = this.expect("Fn", "'fn' in trait declaration");
            if (!fnTok) {
                this.advance();
                continue;
            }
            const mNameTok = this.expect("Ident", "method name");
            const mName = mNameTok?.text ?? "<error>";
            const mNameSpan = mNameTok?.span ?? this.peek().span;
            const params = this.parseParamList();
            let returnType;
            if (this.eat("Arrow")) {
                returnType = this.parseTypeExpr();
            }
            const semi = this.eat("Semi");
            const endSpan = semi?.span ?? returnType?.span ?? this.prev().span;
            const sig = returnType !== undefined
                ? { name: mName, nameSpan: mNameSpan, params, returnType, span: mergeSpans(fnTok.span, endSpan) }
                : { name: mName, nameSpan: mNameSpan, params, span: mergeSpans(fnTok.span, endSpan) };
            methods.push(sig);
            if (this.pos === before)
                this.advance();
        }
        const rbrace = this.expect("RBrace", "'}'");
        const endSpan = rbrace ? rbrace.span : this.prev().span;
        return {
            kind: "TraitDecl",
            isPub,
            name,
            nameSpan,
            methods,
            span: mergeSpans(startSpan, endSpan),
        };
    }
    parseImplDecl(startSpan) {
        this.expect("Impl", "'impl'");
        const firstType = this.parseTypeExpr();
        let traitName;
        let traitNameSpan;
        let targetType;
        if (this.eat("For")) {
            if (firstType.kind === "NamedType") {
                traitName = firstType.name;
                traitNameSpan = firstType.span;
            }
            else {
                this.error("expected trait name before 'for'", firstType.span);
            }
            targetType = this.parseTypeExpr();
        }
        else {
            targetType = firstType;
        }
        this.expect("LBrace", "'{'");
        const methods = [];
        while (!this.at("RBrace") && !this.atEof()) {
            const before = this.pos;
            const mStart = this.peek().span;
            const isPub = this.eat("Pub") !== undefined;
            if (this.at("Fn")) {
                methods.push(this.parseFnDecl(isPub, mStart));
            }
            else {
                this.error(`expected 'fn' in impl block, found ${this.tokenDesc(this.peek())}`, this.peek().span);
                this.advance();
            }
            if (this.pos === before)
                this.advance();
        }
        const rbrace = this.expect("RBrace", "'}'");
        const endSpan = rbrace ? rbrace.span : this.prev().span;
        const decl = {
            kind: "ImplDecl",
            targetType,
            methods,
            span: mergeSpans(startSpan, endSpan),
        };
        if (traitName !== undefined) {
            decl.traitName = traitName;
            if (traitNameSpan !== undefined)
                decl.traitNameSpan = traitNameSpan;
        }
        return decl;
    }
    parseFnDecl(isPub, startSpan) {
        this.expect("Fn", "'fn'");
        const nameTok = this.expect("Ident", "function name");
        const name = nameTok?.text ?? "<error>";
        const nameSpan = nameTok?.span ?? this.peek().span;
        const typeParams = this.parseTypeParams();
        const params = this.parseParamList();
        let returnType;
        if (this.eat("Arrow")) {
            returnType = this.parseTypeExpr();
        }
        const body = this.parseBlockExpr();
        const span = mergeSpans(startSpan, body.span);
        const fn = { kind: "FnDecl", isPub, name, nameSpan, params, body, span };
        if (typeParams !== undefined) {
            fn.typeParams = typeParams.names;
            if (typeParams.bounds !== undefined)
                fn.typeParamBounds = typeParams.bounds;
        }
        if (returnType !== undefined)
            fn.returnType = returnType;
        return fn;
    }
    parseStructDecl(isPub, startSpan) {
        this.expect("Struct", "'struct'");
        const nameTok = this.expect("Ident", "struct name");
        const name = nameTok?.text ?? "<error>";
        const nameSpan = nameTok?.span ?? this.peek().span;
        const typeParams = this.parseTypeParams();
        this.expect("LBrace", "'{'");
        const fields = [];
        while (!this.at("RBrace") && !this.atEof()) {
            const before = this.pos;
            const fName = this.expect("Ident", "field name");
            if (!fName) {
                while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
                    this.advance();
                }
                this.eat("Comma");
                if (this.pos === before)
                    this.advance();
                continue;
            }
            this.expect("Colon", "':' after field name");
            const fType = this.parseTypeExpr();
            fields.push({
                name: fName.text,
                nameSpan: fName.span,
                type: fType,
                span: mergeSpans(fName.span, fType.span),
            });
            if (!this.eat("Comma")) {
                if (!this.at("RBrace")) {
                    this.expect("Comma", "',' or '}'");
                }
                break;
            }
            if (this.pos === before)
                break;
        }
        const rbrace = this.expect("RBrace", "'}'");
        const endSpan = rbrace ? rbrace.span : this.prev().span;
        const decl = {
            kind: "StructDecl",
            isPub,
            name,
            nameSpan,
            fields,
            span: mergeSpans(startSpan, endSpan),
        };
        if (typeParams !== undefined) {
            decl.typeParams = typeParams.names;
            if (typeParams.bounds !== undefined)
                decl.typeParamBounds = typeParams.bounds;
        }
        return decl;
    }
    parseEnumDecl(isPub, startSpan) {
        this.expect("Enum", "'enum'");
        const nameTok = this.expect("Ident", "enum name");
        const name = nameTok?.text ?? "<error>";
        const nameSpan = nameTok?.span ?? this.peek().span;
        const typeParams = this.parseTypeParams();
        this.expect("LBrace", "'{'");
        const variants = [];
        while (!this.at("RBrace") && !this.atEof()) {
            const before = this.pos;
            const vName = this.expect("Ident", "variant name");
            if (!vName) {
                while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
                    this.advance();
                }
                this.eat("Comma");
                if (this.pos === before)
                    this.advance();
                continue;
            }
            let payload;
            let vEnd = vName.span;
            if (this.eat("LParen")) {
                payload = [];
                while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
                    payload.push(this.parseTypeExpr());
                    if (!this.eat("Comma"))
                        break;
                }
                const rparen = this.expect("RParen", "')'");
                vEnd = rparen ? rparen.span : this.prev().span;
            }
            const variant = payload !== undefined
                ? {
                    name: vName.text,
                    nameSpan: vName.span,
                    payload,
                    span: mergeSpans(vName.span, vEnd),
                }
                : {
                    name: vName.text,
                    nameSpan: vName.span,
                    span: mergeSpans(vName.span, vEnd),
                };
            variants.push(variant);
            if (!this.eat("Comma")) {
                if (!this.at("RBrace")) {
                    this.expect("Comma", "',' or '}'");
                }
                break;
            }
            if (this.pos === before)
                break;
        }
        const rbrace = this.expect("RBrace", "'}'");
        const endSpan = rbrace ? rbrace.span : this.prev().span;
        const decl = {
            kind: "EnumDecl",
            isPub,
            name,
            nameSpan,
            variants,
            span: mergeSpans(startSpan, endSpan),
        };
        if (typeParams !== undefined) {
            decl.typeParams = typeParams.names;
            if (typeParams.bounds !== undefined)
                decl.typeParamBounds = typeParams.bounds;
        }
        return decl;
    }
    /**
     * A type expression: a named type (possibly with `[...]` type arguments),
     * the unit type `()`, a tuple type `(T1, T2, ...)`, or a function type
     * `(T1, T2) -> R`. The parenthesized forms share one grammar: `()` alone is
     * unit, `() -> R` is a function type with no parameters, a single type in
     * parentheses without `->` is just that type (`(i32)` means i32), two or
     * more without `->` form a tuple type, and an arrow turns the list into a
     * function type.
     */
    parseTypeExpr() {
        // Type expressions nest by direct recursion (`A[A[i32]]`, `() -> (i32)`),
        // so the entry is guarded like the expression entry points.
        if (!this.enterNesting(this.peek().span)) {
            return { kind: "ErrorType", span: this.peek().span };
        }
        try {
            // `dyn Trait` — a trait object type. The trait name may be
            // module-qualified (`draw::Shape`) but carries no type arguments.
            if (this.at("Dyn")) {
                const start = this.advance().span;
                const nameTok = this.expect("Ident", "trait name after 'dyn'");
                let name = nameTok?.text ?? "<error>";
                let endSpan = nameTok?.span ?? start;
                if (this.at("ColonColon")) {
                    const segments = [name];
                    while (this.eat("ColonColon")) {
                        const seg = this.expect("Ident", "identifier after '::'");
                        if (!seg)
                            break;
                        segments.push(seg.text);
                        endSpan = seg.span;
                    }
                    name = segments.join("::");
                }
                if (this.at("LBracket")) {
                    this.error("'dyn' types take no type arguments: write 'dyn " + name + "'", this.peek().span);
                    // Consume the bracketed list so parsing can continue.
                    this.advance();
                    while (!this.at("RBracket") && !this.atEof())
                        this.advance();
                    this.eat("RBracket");
                }
                return { kind: "DynTypeExpr", name, span: mergeSpans(start, endSpan) };
            }
            if (this.at("LParen")) {
                const start = this.advance().span;
                if (this.eat("RParen")) {
                    const afterEmpty = this.peek();
                    if (afterEmpty.kind === "Arrow") {
                        this.advance();
                        const ret = this.parseTypeExpr();
                        return { kind: "FnTypeExpr", params: [], ret, span: mergeSpans(start, ret.span) };
                    }
                    return { kind: "UnitType", span: mergeSpans(start, this.prev().span) };
                }
                const params = [this.parseTypeExpr()];
                while (this.eat("Comma")) {
                    params.push(this.parseTypeExpr());
                }
                const rparen = this.expect("RParen", "')' in type");
                const endSoFar = rparen?.span ?? this.prev().span;
                if (this.at("Arrow")) {
                    this.advance();
                    const ret = this.parseTypeExpr();
                    return { kind: "FnTypeExpr", params, ret, span: mergeSpans(start, ret.span) };
                }
                if (params.length === 1) {
                    return params[0];
                }
                const tuple = {
                    kind: "TupleTypeExpr",
                    elems: params,
                    span: mergeSpans(start, endSoFar),
                };
                return tuple;
            }
            if (this.at("Ident")) {
                const nameTok = this.advance();
                const typeArgs = [];
                let endSpan = nameTok.span;
                // A `::` chain names an item through an imported module
                // (`vector::Item`, `vector::Pair`); the segments join into one name the
                // checker resolves through the module table.
                let name = nameTok.text;
                if (this.at("ColonColon")) {
                    const segments = [nameTok.text];
                    while (this.eat("ColonColon")) {
                        const seg = this.expect("Ident", "identifier after '::'");
                        if (!seg)
                            break;
                        segments.push(seg.text);
                        endSpan = seg.span;
                    }
                    name = segments.join("::");
                }
                if (this.eat("LBracket")) {
                    while (!this.at("RBracket") && !this.atEof()) {
                        typeArgs.push(this.parseTypeExpr());
                        if (!this.eat("Comma"))
                            break;
                    }
                    const rb = this.expect("RBracket", "']'");
                    endSpan = rb ? rb.span : this.prev().span;
                }
                return {
                    kind: "NamedType",
                    name,
                    typeArgs,
                    span: mergeSpans(nameTok.span, endSpan),
                };
            }
            const bad = this.peek();
            this.error(`expected type, found ${this.tokenDesc(bad)}`, bad.span);
            return { kind: "ErrorType", span: bad.span };
        }
        finally {
            this.leaveNesting();
        }
    }
    parseBlockExpr() {
        // Blocks nest through the expression cycle (`{ { 1 } }`); guarding the
        // entry keeps the per-level cost uniform with the other constructs.
        if (!this.enterNesting(this.peek().span)) {
            return { kind: "BlockExpr", stmts: [], span: this.peek().span };
        }
        try {
            return this.parseBlockExprInner();
        }
        finally {
            this.leaveNesting();
        }
    }
    parseBlockExprInner() {
        const lbrace = this.expect("LBrace", "'{'");
        const startSpan = lbrace?.span ?? this.peek().span;
        if (!lbrace) {
            return { kind: "BlockExpr", stmts: [], span: startSpan };
        }
        const stmts = [];
        let tail;
        while (!this.at("RBrace") && !this.atEof()) {
            const beforePos = this.pos;
            // Stop if we hit a top-level item keyword (recover from missing '}').
            // `fn` directly followed by `(` starts a closure expression, not an item.
            if (ITEM_START_TOKENS.has(this.peek().kind) && !this.atClosureStart()) {
                break;
            }
            if (this.at("Let")) {
                stmts.push(this.parseLetStmt());
                continue;
            }
            // A loop label in front of the keyword: `outer: while ...` or
            // `outer: for ...`. The label is a plain identifier plus `:` — rho has
            // no lifetime quotes, so no sigil is needed and `break outer;` names it.
            if (this.at("Ident") && this.peek(1).kind === "Colon") {
                const afterColon = this.peek(2).kind;
                if (afterColon === "While" || afterColon === "For") {
                    const labelTok = this.advance();
                    this.advance(); // ':'
                    const label = { name: labelTok.text, nameSpan: labelTok.span };
                    stmts.push(afterColon === "While" ? this.parseWhileStmt(label) : this.parseForStmt(label));
                    continue;
                }
                // `x:` followed by anything else is not a label; report the label rule
                // rather than a bare unexpected-token error.
                this.error("a label must be followed by 'while' or 'for'; labels name loops for 'break' and 'continue'", this.peek(1).span);
                // Recover by dropping the `ident :` pair and continuing.
                this.advance();
                this.advance();
                continue;
            }
            if (this.at("While")) {
                stmts.push(this.parseWhileStmt());
                continue;
            }
            if (this.at("For")) {
                stmts.push(this.parseForStmt());
                continue;
            }
            if (this.at("Return")) {
                stmts.push(this.parseReturnStmt());
                continue;
            }
            if (this.at("Break")) {
                stmts.push(this.parseBreakStmt());
                continue;
            }
            if (this.at("Continue")) {
                stmts.push(this.parseContinueStmt());
                continue;
            }
            // Skip stray semicolons
            if (this.eat("Semi")) {
                continue;
            }
            // Expression statement, assignment statement, or tail expression.
            // Brace literals are off at statement start: a leading '{' keeps its
            // block meaning (scoped statements, labels, a tail expression); a map
            // or set literal must ride through a `let`, an argument, a return, or
            // another nested position.
            const expr = this.parseExpr(true, 1, false);
            // Check for assignment operator (=, +=, -=)
            const assignOp = ASSIGN_OPS[this.peek().kind];
            if (assignOp !== undefined) {
                this.advance();
                const value = this.parseExpr(true);
                const semi = this.expect("Semi", "';' after assignment");
                const target = this.exprToAssignTarget(expr);
                const endSpan = semi?.span ?? value.span;
                if (target !== undefined) {
                    const assignStmt = {
                        kind: "AssignStmt",
                        target,
                        op: assignOp,
                        value,
                        span: mergeSpans(expr.span, endSpan),
                    };
                    stmts.push(assignStmt);
                }
                continue;
            }
            if (this.eat("Semi")) {
                stmts.push({
                    kind: "ExprStmt",
                    expr,
                    hasSemi: true,
                    span: mergeSpans(expr.span, this.prev().span),
                });
                continue;
            }
            // No semicolon: either tail expression before '}', or block-like expr stmt, or missing ';'
            if (this.at("RBrace")) {
                tail = expr;
                break;
            }
            if (isBlockLikeExpr(expr)) {
                stmts.push({
                    kind: "ExprStmt",
                    expr,
                    hasSemi: false,
                    span: expr.span,
                });
                continue;
            }
            // Missing semicolon between statements: report error and recover
            if (expr.kind !== "ErrorExpr") {
                this.error(`expected ';' or '}' after expression, found ${this.tokenDesc(this.peek())}`, this.peek().span);
            }
            stmts.push({
                kind: "ExprStmt",
                expr,
                hasSemi: false,
                span: expr.span,
            });
            if (this.pos === beforePos) {
                this.synchronizeStmt();
            }
        }
        const rbrace = this.expect("RBrace", "'}'");
        const endSpan = rbrace?.span ?? this.prev().span;
        const span = mergeSpans(startSpan, endSpan);
        if (tail !== undefined) {
            return { kind: "BlockExpr", stmts, tail, span };
        }
        return { kind: "BlockExpr", stmts, span };
    }
    /** True when the upcoming `fn` token starts a closure expression: `fn (`. */
    atClosureStart() {
        return this.peek().kind === "Fn" && this.peek(1).kind === "LParen";
    }
    /**
     * A closure expression: `fn(x: i32) -> i32 { ... }`. Parameter types and the
     * return type are both required, matching top-level function declarations.
     */
    parseClosureExpr(fnTok) {
        const params = this.parseParamList();
        const arrow = this.eat("Arrow");
        if (arrow === undefined) {
            this.error("a closure must declare a return type: 'fn(params) -> T { ... }'", this.peek().span);
            const body = this.at("LBrace") ? this.parseBlockExpr() : { kind: "BlockExpr", stmts: [], span: this.peek().span };
            return {
                kind: "ClosureExpr",
                params,
                returnType: { kind: "ErrorType", span: this.prev().span },
                body,
                span: mergeSpans(fnTok.span, body.span),
            };
        }
        const returnType = this.parseTypeExpr();
        const body = this.parseBlockExpr();
        return {
            kind: "ClosureExpr",
            params,
            returnType,
            body,
            span: mergeSpans(fnTok.span, body.span),
        };
    }
    exprToAssignTarget(expr) {
        if (expr.kind === "IdentExpr") {
            return { kind: "VarTarget", name: expr.name, span: expr.span };
        }
        if (expr.kind === "FieldExpr") {
            return {
                kind: "FieldTarget",
                object: expr.object,
                field: expr.field,
                fieldSpan: expr.fieldSpan,
                span: expr.span,
            };
        }
        if (expr.kind === "IndexExpr") {
            return { kind: "IndexTarget", object: expr.object, index: expr.index, span: expr.span };
        }
        this.error("invalid assignment target", expr.span);
        return undefined;
    }
    parseLetStmt() {
        const letTok = this.advance();
        const isMut = this.eat("Mut") !== undefined;
        // Tuple destructuring: `let (a, b) = t;`. Plain `let` only — a `mut`
        // destructure has no meaning (tuple fields are immutable) and is rejected.
        let destructure;
        if (this.at("LParen")) {
            if (isMut) {
                this.error("tuple destructuring binds immutable names; drop 'mut'", this.peek().span);
            }
            destructure = this.parseDestructureNames();
        }
        const nameTok = destructure !== undefined ? undefined : this.expect("Ident", "variable name");
        const name = nameTok?.text ?? "_";
        const nameSpan = nameTok?.span ?? this.peek().span;
        let type;
        if (this.eat("Colon")) {
            type = this.parseTypeExpr();
        }
        // Deferred initialization: `let x: T;` — no initializer. The first plain
        // assignment initializes the binding; see the checker's definite-
        // assignment rules. A destructuring pattern cannot defer, and the type
        // annotation is required (there is nothing to infer a type from).
        if (this.at("Semi")) {
            if (destructure !== undefined) {
                this.error("a destructuring 'let' must have an initializer; deferred initialization binds a single name: write 'let x: T;' and assign it later", destructure.span);
                // Recover as an initialized let over an error expression so the rest
                // of the block still checks.
                const semiTok = this.advance();
                const stmt = {
                    kind: "LetStmt",
                    isMut,
                    name,
                    nameSpan,
                    destructure,
                    init: { kind: "ErrorExpr", span: semiTok?.span ?? nameSpan },
                    span: mergeSpans(letTok.span, semiTok?.span ?? nameSpan),
                };
                if (type !== undefined)
                    stmt.type = type;
                return stmt;
            }
            if (type === undefined) {
                this.error(`a deferred 'let' needs a type annotation: write 'let ${name}: T;' — there is no initializer to infer the type from`, nameSpan);
                type = { kind: "ErrorType", span: nameSpan };
            }
            const semiTok = this.expect("Semi", "';' after let statement");
            return {
                kind: "LetStmt",
                isMut,
                name,
                nameSpan,
                type,
                deferred: true,
                // The required-`init` placeholder: a zero-width unit literal at the
                // semicolon. Every consumer reads `deferred` first; the placeholder
                // carries no value, type or effect.
                init: { kind: "UnitLitExpr", span: semiTok?.span ?? nameSpan },
                span: mergeSpans(letTok.span, semiTok?.span ?? this.prev().span),
            };
        }
        this.expect("Eq", "'=' in let binding");
        const init = this.parseExpr(true);
        const semi = this.expect("Semi", "';' after let statement");
        if (!semi) {
            // Do not double-consume next statement; just let loop continue cleanly
        }
        const endSpan = semi?.span ?? init.span;
        const span = mergeSpans(letTok.span, endSpan);
        const stmt = { kind: "LetStmt", isMut, name, nameSpan, init, span };
        if (destructure !== undefined)
            stmt.destructure = destructure;
        if (type !== undefined)
            stmt.type = type;
        return stmt;
    }
    /**
     * The `(a, b, (c, _))` element list of a destructuring `let`/`for`. Every
     * element is an identifier, the wildcard `_`, or a nested parenthesized
     * pattern; at least two are required, because `(x)` would be a parenthesized
     * `x` and not a pattern.
     */
    parseDestructureNames() {
        const start = this.expect("LParen", "'('").span;
        const elems = [];
        while (!this.at("RParen") && !this.atEof()) {
            const tok = this.peek();
            if (tok.kind === "Ident" && tok.text === "_") {
                this.advance();
                elems.push({ kind: "name", name: "_", nameSpan: tok.span, wildcard: true });
            }
            else if (tok.kind === "Ident") {
                this.advance();
                elems.push({ kind: "name", name: tok.text, nameSpan: tok.span, wildcard: false });
            }
            else if (tok.kind === "LParen") {
                const nested = this.parseDestructureNames();
                elems.push({ kind: "nested", pattern: nested, span: nested.span });
            }
            else {
                this.error(`expected a binding name or '_' in destructuring pattern, found ${this.tokenDesc(tok)}`, tok.span);
                // Recover: skip to the next comma or the closing paren.
                while (!this.at("Comma") && !this.at("RParen") && !this.atEof())
                    this.advance();
            }
            if (!this.eat("Comma"))
                break;
        }
        const rparen = this.expect("RParen", "')'");
        const span = mergeSpans(start, rparen?.span ?? this.prev().span);
        if (elems.length === 1) {
            this.error("a one-element destructuring pattern is not supported; write 'let x = ...' without the parentheses", span);
        }
        else if (elems.length === 0) {
            this.error("destructuring pattern must bind at least one name", span);
        }
        return { kind: "DestructurePattern", elems, span };
    }
    parseWhileStmt(label) {
        const start = this.advance().span;
        const cond = this.parseExpr(false);
        const body = this.parseBlockExpr();
        const stmt = {
            kind: "WhileStmt",
            cond,
            body,
            span: mergeSpans(start, body.span),
        };
        if (label !== undefined) {
            stmt.label = label.name;
            stmt.labelSpan = label.nameSpan;
        }
        return stmt;
    }
    /**
     * `for NAME in ITERABLE { BODY }` — or with the element's index bound
     * alongside it, `for I, NAME in ITERABLE { BODY }` (collection iterables
     * only; the checker rejects the index form on ranges). ITERABLE is either a
     * range (`a..b` exclusive or `a..=b` inclusive, allowed only here in the
     * header) or an expression evaluating to an Array[T], Set[T], Map[K, V],
     * string or Bytes. Ranges are not general expressions, so they never appear
     * in the AST below a ForStmt header.
     */
    parseForStmt(label) {
        const start = this.advance().span; // 'for'
        // The element binds as a single name (`for v in ...`), a destructured
        // pair (`for (k, v) in m { ... }`), or — with the element's index bound
        // before it — `for i, v in items` and `for i, (k, v) in pairs`. In the
        // index form the FIRST name is the index (an immutable i32 the checker
        // rejects on ranges); the name after the comma is the element.
        let destructure;
        let nameTok;
        let indexName;
        let indexNameSpan;
        if (this.at("LParen")) {
            destructure = this.parseDestructureNames();
        }
        else if (this.at("Ident")) {
            const first = this.advance();
            if (this.at("Comma")) {
                const comma = this.advance();
                indexName = first.text;
                indexNameSpan = first.span;
                if (this.at("LParen")) {
                    destructure = this.parseDestructureNames();
                }
                else {
                    nameTok = this.expect("Ident", "element name after ', i' in the for header");
                }
            }
            else {
                nameTok = first;
            }
        }
        else {
            nameTok = this.expect("Ident", "loop variable name");
        }
        const name = nameTok?.text ?? "_";
        const nameSpan = nameTok?.span ?? this.peek().span;
        const inTok = this.peek();
        if (inTok.kind === "Ident" && inTok.text === "in") {
            this.advance();
        }
        else {
            this.error(`expected 'in' after 'for ${name}', found ${this.tokenDesc(inTok)}`, inTok.span);
        }
        let iterable;
        if (this.at("LBrace")) {
            // Recover from a missing iterable without swallowing the body block.
            const brace = this.peek();
            this.error(`expected an iterable after 'in', found ${this.tokenDesc(brace)}`, brace.span);
            iterable = { kind: "expr", expr: { kind: "ErrorExpr", span: brace.span } };
        }
        else {
            // Struct-literal syntax is off in the header, so `for x in items { }`
            // reads `items` as the iterable and `{ }` as the body.
            const first = this.parseExpr(false);
            if (this.at("DotDot") || this.at("DotDotEq")) {
                const opTok = this.advance();
                const end = this.parseExpr(false);
                iterable = { kind: "range", start: first, end, inclusive: opTok.kind === "DotDotEq" };
            }
            else {
                iterable = { kind: "expr", expr: first };
            }
        }
        const body = this.parseBlockExpr();
        const stmt = {
            kind: "ForStmt",
            name,
            nameSpan,
            iterable,
            body,
            span: mergeSpans(start, body.span),
        };
        if (destructure !== undefined)
            stmt.destructure = destructure;
        if (indexName !== undefined && indexNameSpan !== undefined) {
            stmt.indexName = indexName;
            stmt.indexNameSpan = indexNameSpan;
        }
        if (label !== undefined) {
            stmt.label = label.name;
            stmt.labelSpan = label.nameSpan;
        }
        return stmt;
    }
    parseReturnStmt() {
        const start = this.advance().span;
        if (this.eat("Semi")) {
            return { kind: "ReturnStmt", span: mergeSpans(start, this.prev().span) };
        }
        if (this.at("RBrace") || this.atEof()) {
            this.expect("Semi", "';' after return");
            return { kind: "ReturnStmt", span: start };
        }
        const value = this.parseExpr(true);
        const semi = this.expect("Semi", "';' after return value");
        return {
            kind: "ReturnStmt",
            value,
            span: mergeSpans(start, semi?.span ?? value.span),
        };
    }
    parseBreakStmt() {
        const start = this.advance().span;
        // `break` alone exits the innermost loop; `break outer;` exits the loop
        // labeled `outer` (an identifier, not an expression — rho has no
        // `break value` form).
        let label;
        let labelSpan;
        if (this.at("Ident")) {
            const labelTok = this.advance();
            label = labelTok.text;
            labelSpan = labelTok.span;
        }
        const semi = this.expect("Semi", "';' after break");
        const stmt = { kind: "BreakStmt", span: mergeSpans(start, semi?.span ?? start) };
        if (label !== undefined && labelSpan !== undefined) {
            stmt.label = label;
            stmt.labelSpan = labelSpan;
        }
        return stmt;
    }
    parseContinueStmt() {
        const start = this.advance().span;
        // Same shape as break: an optional loop label, then the semicolon.
        let label;
        let labelSpan;
        if (this.at("Ident")) {
            const labelTok = this.advance();
            label = labelTok.text;
            labelSpan = labelTok.span;
        }
        const semi = this.expect("Semi", "';' after continue");
        const stmt = { kind: "ContinueStmt", span: mergeSpans(start, semi?.span ?? start) };
        if (label !== undefined && labelSpan !== undefined) {
            stmt.label = label;
            stmt.labelSpan = labelSpan;
        }
        return stmt;
    }
    parseExpr(allowStructLit, minPrec = 1, allowBraceLit = allowStructLit) {
        if (!this.enterNesting(this.peek().span)) {
            return { kind: "ErrorExpr", span: this.peek().span };
        }
        try {
            let left = this.parsePrefixExpr(allowStructLit, allowBraceLit);
            // Every fold grows the left operand's tree one level, so the chain is
            // charged against the nesting budget even though this loop is iterative
            // (`1 + 1 + ... + 1` would otherwise build an arbitrarily deep AST and
            // overflow the checker's and lowering's recursive walks downstream).
            let folds = 0;
            while (true) {
                const info = BINARY_PRECEDENCE[this.peek().kind];
                if (!info || info.prec < minPrec) {
                    break;
                }
                this.advance();
                this.depth++;
                folds++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(this.prev().span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                const right = this.parseExpr(allowStructLit, info.prec + 1, allowBraceLit);
                left = {
                    kind: "BinaryExpr",
                    op: info.op,
                    left,
                    right,
                    span: mergeSpans(left.span, right.span),
                };
            }
            this.depth -= folds;
            return left;
        }
        finally {
            this.leaveNesting();
        }
    }
    /** Reports the nesting diagnostic once, at the construct that overflowed. */
    reportDepthOverflow(span) {
        if (this.reportedDepthOverflow) {
            return;
        }
        this.reportedDepthOverflow = true;
        this.error(`expression is nested too deeply (over ${Parser.MAX_NESTING_DEPTH} nesting levels); split it into smaller parts`, span);
    }
    parsePrefixExpr(allowStructLit, allowBraceLit) {
        if (this.at("Minus") || this.at("Bang")) {
            // Unary operators chain by direct recursion (`- - - x`), so each level
            // is guarded like any other nesting construct.
            if (!this.enterNesting(this.peek().span)) {
                return { kind: "ErrorExpr", span: this.peek().span };
            }
            try {
                const opTok = this.advance();
                const op = opTok.kind === "Minus" ? "-" : "!";
                const operand = this.parsePrefixExpr(allowStructLit, allowBraceLit);
                return {
                    kind: "UnaryExpr",
                    op,
                    operand,
                    span: mergeSpans(opTok.span, operand.span),
                };
            }
            finally {
                this.leaveNesting();
            }
        }
        return this.parsePostfixExpr(allowStructLit, allowBraceLit);
    }
    parsePostfixExpr(allowStructLit, allowBraceLit) {
        let expr = this.parsePrimaryExpr(allowStructLit, allowBraceLit);
        // Like binary folds, postfix steps (`f()`, `.x`, `?`, `as T`) deepen the
        // expression tree once per iteration without recursion, so they are
        // charged against the nesting budget too.
        let steps = 0;
        while (true) {
            // Indexing: `a[i]` — sugar over the receiver's `get` element read
            // (checker and lowering own that mapping). This postfix binds like the
            // other postfix forms, so `a[i][j]`, `a[i].field` and `m.get(k)[0]`
            // all chain.
            if (this.at("LBracket")) {
                this.advance();
                const index = this.parseExpr(true);
                // A comma inside the brackets is one thing only: a leftover explicit
                // type-argument list (`map_new[i32, i32](k, v)`). Indexing takes a
                // single index, so say what to write instead and skip the rest.
                if (this.at("Comma")) {
                    this.error("expected ']' after the index; if these are meant as explicit type arguments: rho has none — type arguments are inferred from the call arguments, so call the function without '[...]'", this.peek().span);
                    let depth = 1;
                    while (depth > 0 && !this.atEof()) {
                        const kind = this.advance().kind;
                        if (kind === "LBracket")
                            depth++;
                        if (kind === "RBracket")
                            depth--;
                    }
                    expr = { kind: "ErrorExpr", span: this.prev().span };
                    continue;
                }
                const rBracket = this.expect("RBracket", "']' after the index");
                expr = {
                    kind: "IndexExpr",
                    object: expr,
                    index,
                    span: mergeSpans(expr.span, rBracket?.span ?? this.prev().span),
                };
                steps++;
                this.depth++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(expr.span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                continue;
            }
            if (this.eat("LParen")) {
                const args = [];
                while (!this.at("RParen") && !this.atEof()) {
                    args.push(this.parseExpr(true));
                    if (!this.eat("Comma"))
                        break;
                }
                const rparen = this.expect("RParen", "')'");
                expr = {
                    kind: "CallExpr",
                    callee: expr,
                    args,
                    span: mergeSpans(expr.span, rparen?.span ?? this.prev().span),
                };
                steps++;
                this.depth++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(expr.span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                continue;
            }
            if (this.eat("Dot")) {
                // Named field access: struct fields and method values (`p.x`, `h.op`).
                if (this.at("Ident")) {
                    const fieldTok = this.advance();
                    expr = {
                        kind: "FieldExpr",
                        object: expr,
                        field: fieldTok.text,
                        fieldSpan: fieldTok.span,
                        span: mergeSpans(expr.span, fieldTok.span),
                    };
                    steps++;
                    this.depth++;
                    if (this.depth > Parser.MAX_NESTING_DEPTH) {
                        this.reportDepthOverflow(expr.span);
                        this.synchronizeDepthOverflow();
                        break;
                    }
                    continue;
                }
                // Integer-literal field access: tuple element selection (`t.0`, `t.1`).
                // Only a bare numeral counts; `t.0i64` and friends stay errors.
                const numTok = this.peek();
                if (numTok.kind === "IntLit" && /^\d+$/.test(numTok.text)) {
                    this.advance();
                    expr = {
                        kind: "FieldExpr",
                        object: expr,
                        field: numTok.text,
                        fieldSpan: numTok.span,
                        span: mergeSpans(expr.span, numTok.span),
                    };
                    steps++;
                    this.depth++;
                    if (this.depth > Parser.MAX_NESTING_DEPTH) {
                        this.reportDepthOverflow(expr.span);
                        this.synchronizeDepthOverflow();
                        break;
                    }
                    continue;
                }
                // A dotted float token in field position splits into one tuple field
                // access per numeral: `t.1.5` lexes as Dot + FloatLit("1.5") because
                // the lexer joins `1.5` into one token, and the chain means `t.1.5`
                // — field 1 of t, then field 5 of that. Only digits-and-dots split;
                // suffixed or exponent spellings stay errors.
                if (numTok.kind === "FloatLit" && /^\d+(\.\d+)+$/.test(numTok.text)) {
                    this.advance();
                    let consumed = numTok.span.start;
                    for (const part of numTok.text.split(".")) {
                        const fieldSpan = makeSpan(consumed, consumed + part.length);
                        consumed += part.length + 1;
                        expr = {
                            kind: "FieldExpr",
                            object: expr,
                            field: part,
                            fieldSpan,
                            span: mergeSpans(expr.span, fieldSpan),
                        };
                        steps++;
                        this.depth++;
                        if (this.depth > Parser.MAX_NESTING_DEPTH) {
                            this.reportDepthOverflow(expr.span);
                            this.synchronizeDepthOverflow();
                            break;
                        }
                    }
                    continue;
                }
                const fieldTok = this.expect("Ident", "field name");
                const field = fieldTok?.text ?? "<error>";
                const fieldSpan = fieldTok?.span ?? this.prev().span;
                expr = {
                    kind: "FieldExpr",
                    object: expr,
                    field,
                    fieldSpan,
                    span: mergeSpans(expr.span, fieldSpan),
                };
                steps++;
                this.depth++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(expr.span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                continue;
            }
            const qTok = this.eat("Question");
            if (qTok) {
                expr = {
                    kind: "TryExpr",
                    expr,
                    span: mergeSpans(expr.span, qTok.span),
                };
                steps++;
                this.depth++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(expr.span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                continue;
            }
            // Postfix cast: `expr as Target`. It binds tighter than every binary
            // operator, so `x as i64 + 1` parses as `(x as i64) + 1`, and casts
            // chain: `v as i64 as f64`.
            if (this.at("As")) {
                this.advance();
                const targetType = this.parseTypeExpr();
                expr = {
                    kind: "CastExpr",
                    expr,
                    targetType,
                    span: mergeSpans(expr.span, targetType.span),
                };
                steps++;
                this.depth++;
                if (this.depth > Parser.MAX_NESTING_DEPTH) {
                    this.reportDepthOverflow(expr.span);
                    this.synchronizeDepthOverflow();
                    break;
                }
                continue;
            }
            break;
        }
        this.depth -= steps;
        return expr;
    }
    looksLikeStructLiteral() {
        if (!this.at("LBrace"))
            return false;
        const t1 = this.peek(1).kind;
        if (t1 === "RBrace")
            return true;
        const t2 = this.peek(2).kind;
        return t1 === "Ident" && t2 === "Colon";
    }
    /**
     * Parse an explicit type-argument list `[T, U]` in expression position,
     * after the caller has seen the opening `[`. Returns undefined (with any
     * diagnostics from the attempt retracted) when the contents do not parse as
     * type arguments, so the caller can rewind and report a better error.
     */
    tryParseExplicitTypeArgs() {
        if (!this.eat("LBracket"))
            return undefined;
        const args = [];
        const beforeDiagnostics = this.diagnostics.length;
        while (!this.at("RBracket") && !this.atEof()) {
            const arg = this.parseTypeExpr();
            if (arg.kind === "ErrorType") {
                this.diagnostics.length = beforeDiagnostics;
                return undefined;
            }
            args.push(arg);
            if (!this.eat("Comma"))
                break;
        }
        const rb = this.expect("RBracket", "']'");
        if (rb === undefined || args.length === 0) {
            this.diagnostics.length = beforeDiagnostics;
            return undefined;
        }
        return args;
    }
    parsePrimaryExpr(allowStructLit, allowBraceLit) {
        const tok = this.peek();
        switch (tok.kind) {
            case "IntLit":
                this.advance();
                return parseIntLiteralToken(tok);
            case "FloatLit":
                this.advance();
                return parseFloatLiteralToken(tok);
            case "True":
                this.advance();
                return { kind: "BoolLitExpr", value: true, span: tok.span };
            case "False":
                this.advance();
                return { kind: "BoolLitExpr", value: false, span: tok.span };
            case "CharLit":
                this.advance();
                return {
                    kind: "CharLitExpr",
                    value: unescapeCharLiteral(tok.text),
                    span: tok.span,
                };
            case "StringLit": {
                this.advance();
                const pieces = splitInterpolation(tok.text);
                if (!pieces.some((piece) => piece.kind === "expr")) {
                    return {
                        kind: "StringLitExpr",
                        value: unescapeStringLiteral(tok.text),
                        span: tok.span,
                    };
                }
                const parts = [];
                for (const piece of pieces) {
                    if (piece.kind === "text") {
                        if (piece.text.length > 0) {
                            parts.push({ kind: "text", value: unescapeStringText(piece.text) });
                        }
                    }
                    else {
                        const offset = tok.span.start + piece.start;
                        parts.push({ kind: "expr", expr: this.parseInterpolation(piece.text, offset) });
                    }
                }
                return { kind: "InterpStringExpr", parts, span: tok.span };
            }
            case "Ident": {
                this.advance();
                // Path expression: Enum::Variant, or module-qualified access such as
                // vector::Item / vector::helper / vector::Color::Red.
                if (this.at("ColonColon")) {
                    const segments = [tok.text];
                    let endSpan = tok.span;
                    while (this.eat("ColonColon")) {
                        const seg = this.expect("Ident", "identifier after '::'");
                        if (seg) {
                            segments.push(seg.text);
                            endSpan = seg.span;
                        }
                        else {
                            break;
                        }
                    }
                    const qualifiedName = segments.join("::");
                    // Struct literal through a module: vector::Point { x: 1, y: 2 }.
                    if (allowStructLit && this.looksLikeStructLiteral()) {
                        return this.parseStructLitExpr(tok, qualifiedName, mergeSpans(tok.span, endSpan));
                    }
                    // Generic struct literal through a module with explicit type
                    // arguments: vector::Pair[i32] { a: 1, b: 2 } — the same
                    // try-and-restore dance as the plain-ident branch below, so a `[`
                    // that is not followed by a struct literal stays a turbofish-style
                    // index for the postfix handler's targeted message.
                    if (allowStructLit && this.at("LBracket")) {
                        const save = this.pos;
                        const args = this.tryParseExplicitTypeArgs();
                        if (args !== undefined && this.looksLikeStructLiteral()) {
                            const lit = this.parseStructLitExpr(tok, qualifiedName, mergeSpans(tok.span, endSpan));
                            lit.typeArgs = args;
                            return lit;
                        }
                        this.pos = save;
                    }
                    return {
                        kind: "PathExpr",
                        segments,
                        span: mergeSpans(tok.span, endSpan),
                    };
                }
                // Struct literal: Point { x: 1, y: 2 }
                if (allowStructLit && this.looksLikeStructLiteral()) {
                    return this.parseStructLitExpr(tok);
                }
                // Generic struct literal with explicit type arguments: Pair[i32] { ... }.
                // A '[' after an identifier is only consumed when a struct literal
                // follows it; every other use (a turbofish call like `id[i32](5)`) is
                // left for the postfix handler, which reports it with a targeted message.
                if (allowStructLit && this.at("LBracket")) {
                    const save = this.pos;
                    const args = this.tryParseExplicitTypeArgs();
                    if (args !== undefined && this.looksLikeStructLiteral()) {
                        const lit = this.parseStructLitExpr(tok);
                        lit.typeArgs = args;
                        return lit;
                    }
                    this.pos = save;
                }
                return { kind: "IdentExpr", name: tok.text, span: tok.span };
            }
            case "LParen": {
                const start = this.advance().span;
                if (this.eat("RParen")) {
                    return {
                        kind: "UnitLitExpr",
                        span: mergeSpans(start, this.prev().span),
                    };
                }
                const inner = this.parseExpr(true);
                // A comma turns the parenthesized expression into a tuple. There are
                // no single-element tuples: `(x)` is just `x`, and `(x,)` is rejected
                // with a note rather than silently becoming `x`.
                if (this.at("Comma")) {
                    const commaTok = this.advance();
                    if (this.at("RParen")) {
                        this.error("single-element tuples are not supported; '(x)' is just 'x'", commaTok.span);
                        const rparen = this.expect("RParen", "')'");
                        return inner;
                    }
                    const elems = [inner];
                    while (true) {
                        elems.push(this.parseExpr(true));
                        if (!this.eat("Comma"))
                            break;
                        if (this.at("RParen"))
                            break; // tolerate a trailing comma in a >=2 tuple
                    }
                    const rparen = this.expect("RParen", "')'");
                    const tuple = {
                        kind: "TupleExpr",
                        elems,
                        span: mergeSpans(start, rparen?.span ?? this.prev().span),
                    };
                    return tuple;
                }
                this.expect("RParen", "')'");
                return inner;
            }
            // An array literal `[a, b, ...]`. A LEADING '[' cannot start any other
            // expression (indexing is postfix, type arguments ride types), so this
            // form is unambiguous in every expression position — including the
            // header contexts (`if`, `while`, `for`) where brace literals are off.
            case "LBracket":
                return this.parseArrayLitExpr();
            case "LBrace":
                // A brace in expression position: a map/set literal when the contents
                // read as elements (see looksLikeCollectionLiteral), and a block
                // expression otherwise. Statement-leading braces keep the block: the
                // statement loop reaches this handler with allowBraceLit=false.
                if (allowBraceLit && this.looksLikeCollectionLiteral()) {
                    return this.parseCollectionLiteral();
                }
                return this.parseBlockExpr();
            case "If":
                return this.parseIfExpr();
            case "Match":
                return this.parseMatchExpr();
            case "Fn":
                // In expression position `fn` only starts a closure: `fn(x: i32) -> i32 { ... }`.
                if (this.atClosureStart()) {
                    this.advance();
                    return this.parseClosureExpr(tok);
                }
                this.error("expected '(' after 'fn' in a closure expression; closures are written 'fn(params) -> T { ... }'", this.peek().span);
                this.advance();
                return { kind: "ErrorExpr", span: tok.span };
            default: {
                this.error(`expected expression, found ${this.tokenDesc(tok)}`, tok.span);
                if (!this.atEof() &&
                    tok.kind !== "RBrace" &&
                    tok.kind !== "RParen" &&
                    tok.kind !== "Semi" &&
                    tok.kind !== "Comma" &&
                    !ITEM_START_TOKENS.has(tok.kind)) {
                    this.advance();
                }
                return { kind: "ErrorExpr", span: tok.span };
            }
        }
    }
    parseStructLitExpr(nameTok, qualifiedName, qualifiedSpan) {
        this.expect("LBrace", "'{'");
        const fields = [];
        while (!this.at("RBrace") && !this.atEof()) {
            const fName = this.expect("Ident", "field name");
            if (!fName) {
                while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
                    this.advance();
                }
                this.eat("Comma");
                continue;
            }
            this.expect("Colon", "':' after field name");
            const value = this.parseExpr(true);
            fields.push({
                name: fName.text,
                nameSpan: fName.span,
                value,
                span: mergeSpans(fName.span, value.span),
            });
            if (!this.eat("Comma")) {
                break;
            }
        }
        const rbrace = this.expect("RBrace", "'}'");
        // The name is the bare identifier, or a `::`-qualified path
        // (`vector::Point`) whose span covers every segment.
        const name = qualifiedName ?? nameTok.text;
        const nameSpan = qualifiedSpan ?? nameTok.span;
        return {
            kind: "StructLitExpr",
            name,
            nameSpan,
            fields,
            span: mergeSpans(nameTok.span, rbrace?.span ?? this.prev().span),
        };
    }
    /** Parse an array literal `[a, b, ...]` — the `[` is already current. */
    parseArrayLitExpr() {
        const start = this.advance().span; // '['
        const elems = [];
        while (!this.at("RBracket") && !this.atEof()) {
            elems.push(this.parseExpr(true));
            if (!this.eat("Comma"))
                break;
        }
        const rBracket = this.expect("RBracket", "']' after the array literal");
        return {
            kind: "ArrayLitExpr",
            elems,
            span: mergeSpans(start, rBracket?.span ?? this.prev().span),
        };
    }
    /**
     * Whether the current `{` opens a map or set literal rather than a block
     * expression. One bounded token scan decides: the first depth-0 terminator
     * inside the braces names the form —
     *
     * - `}` immediately: the empty map (the empty set is `Set.new()`).
     * - `,` before any `:`: a set literal (`{a, b}`; a lone trailing comma
     *   `{a,}` keeps one-element sets writable).
     * - `:` before any `,`: a map literal (`{k: v, ...}`). The loop-label
     *   spelling is exempt: `x: while ...` inside the braces is a labeled
     *   statement, so a `:` whose previous token is an identifier and whose
     *   next token is `while` or `for` keeps the block.
     * - `;` or a statement keyword (`let`, `return`, `if`, `match`, a closure
     *   `fn(`, ...): statements — a block expression.
     * - a complete expression followed straight by `}` (no comma): a block
     *   whose tail is that expression, exactly as before this feature.
     *
     * The scan tracks (), [], {} nesting so an element's own commas and braces
     * (`{[1, 2], {3}}`) never read as top-level separators, and it bails to
     * "block" past a token budget so pathological bodies stay cheap.
     */
    looksLikeCollectionLiteral() {
        if (!this.at("LBrace"))
            return false;
        if (this.peek(1).kind === "RBrace")
            return true;
        let depth = 0;
        const limit = Math.min(this.pos + COLLECTION_LIT_SCAN_LIMIT, this.tokens.length);
        for (let i = this.pos + 1; i < limit; i++) {
            const kind = this.tokens[i].kind;
            if (kind === "LParen" || kind === "LBracket" || kind === "LBrace") {
                depth++;
                continue;
            }
            if (kind === "RParen" || kind === "RBracket") {
                if (depth > 0)
                    depth--;
                continue;
            }
            if (kind === "RBrace") {
                if (depth > 0) {
                    depth--;
                    continue;
                }
                return false; // complete expression, no separator: block with a tail
            }
            if (depth > 0)
                continue;
            if (kind === "Comma")
                return true;
            if (kind === "Semi")
                return false;
            if (kind === "Colon") {
                const prev = this.tokens[i - 1].kind;
                const next = this.tokens[i + 1]?.kind;
                if (prev === "Ident" && (next === "While" || next === "For"))
                    return false;
                return true;
            }
            if (kind === "Let" ||
                kind === "Return" ||
                kind === "Break" ||
                kind === "Continue" ||
                kind === "While" ||
                kind === "For" ||
                kind === "If" ||
                kind === "Match" ||
                (kind === "Fn" && this.tokens[i + 1]?.kind === "LParen")) {
                return false;
            }
        }
        return false;
    }
    /**
     * Parse a map literal `{k: v, ...}` or a set literal `{a, b, ...}` — the
     * form was already decided by looksLikeCollectionLiteral. Entries parse
     * like struct-literal fields (expression, `:`-or-comma separated), and a
     * trailing comma is tolerated in both forms.
     */
    parseCollectionLiteral() {
        const start = this.advance().span; // '{'
        if (this.at("RBrace")) {
            const rbrace = this.advance();
            const empty = {
                kind: "MapLitExpr",
                entries: [],
                span: mergeSpans(start, rbrace.span),
            };
            return empty;
        }
        // The scan promised a `,` or `:` at depth 0 before any statement token;
        // re-decide here from the first element so the error surfaces once.
        const savePos = this.pos;
        const saveDiags = this.diagnostics.length;
        const first = this.parseExpr(true);
        const kind = this.peek().kind;
        if (kind === "Colon") {
            // Map literal. (A struct-literal-like `x: v` after a bare expression is
            // intentionally not recoverable here: map keys are expressions.)
            const colon = this.advance();
            const firstValue = this.parseExpr(true);
            const entries = [
                { key: first, value: firstValue, span: mergeSpans(first.span, firstValue.span) },
            ];
            while (this.eat("Comma")) {
                if (this.at("RBrace"))
                    break; // tolerate a trailing comma
                const key = this.parseExpr(true);
                this.expect("Colon", "':' after the key in a map literal");
                const value = this.parseExpr(true);
                entries.push({ key, value, span: mergeSpans(key.span, value.span) });
            }
            const rbrace = this.expect("RBrace", "'}' after the map literal");
            return {
                kind: "MapLitExpr",
                entries,
                span: mergeSpans(start, rbrace?.span ?? this.prev().span),
            };
        }
        if (kind === "Comma" || kind === "RBrace") {
            // Set literal: `{a, b, ...}`. `{a}` (single element, no comma) stays a
            // block with a tail — the scan only promises a set when a comma came
            // first, but `{a,}` and `{a}` share this parser once the first comma
            // was seen; a bare `{a}` never reaches this method.
            if (kind === "RBrace") {
                // Unreachable from looksLikeCollectionLiteral (an empty scan says
                // map); kept defensive so the element is not silently dropped.
                this.pos = savePos;
                this.diagnostics.length = saveDiags;
                const rbrace2 = this.advance();
                const empty = {
                    kind: "MapLitExpr",
                    entries: [],
                    span: mergeSpans(start, rbrace2.span),
                };
                return empty;
            }
            const elems = [first];
            while (this.eat("Comma")) {
                if (this.at("RBrace"))
                    break; // tolerate a trailing comma
                elems.push(this.parseExpr(true));
            }
            const rbrace = this.expect("RBrace", "'}' after the set literal");
            return {
                kind: "SetLitExpr",
                elems,
                span: mergeSpans(start, rbrace?.span ?? this.prev().span),
            };
        }
        // The scan said literal but the first element is followed by something
        // else (`{a b}`): rewind and let the block parser produce its usual
        // diagnostics for the statement shape.
        this.pos = savePos;
        this.diagnostics.length = saveDiags;
        return this.parseBlockExpr();
    }
    /**
     * Parse the expression inside `${...}`. Its text is lexed on its own, so
     * every span is moved by `offset` to address the whole file.
     */
    parseInterpolation(text, offset) {
        const whole = makeSpan(offset, offset + text.length);
        if (text.trim().length === 0) {
            this.error("expected an expression in string interpolation", whole);
            return { kind: "ErrorExpr", span: whole };
        }
        const lexed = tokenize(text);
        for (const token of lexed.tokens) {
            token.span = makeSpan(token.span.start + offset, token.span.end + offset);
        }
        for (const diag of lexed.diagnostics) {
            diag.start += offset;
            diag.end += offset;
        }
        // The sub-parser lexes on its own, but it runs on the same JavaScript
        // stack, so it inherits the outer nesting budget.
        const sub = new Parser(lexed.tokens, [], this.depth);
        const expr = sub.parseExpr(true);
        const after = sub.peek();
        if (after.kind !== "Eof") {
            sub.error(`unexpected '${after.text}' in string interpolation`, after.span);
        }
        this.diagnostics.push(...lexed.diagnostics, ...sub.diagnostics);
        if (sub.truncated || this.diagnostics.length > MAX_DIAGNOSTICS)
            this.truncated = true;
        return expr;
    }
    parseIfExpr() {
        // `else if` chains recurse directly (parseIfExpr -> parseIfExpr), so the
        // entry is guarded like the expression entry points.
        if (!this.enterNesting(this.peek().span)) {
            const at = this.peek().span;
            return {
                kind: "IfExpr",
                cond: { kind: "ErrorExpr", span: at },
                thenBranch: { kind: "BlockExpr", stmts: [], span: at },
                span: at,
            };
        }
        try {
            const start = this.advance().span;
            const cond = this.parseExpr(false);
            const thenBranch = this.parseBlockExpr();
            let elseBranch;
            if (this.eat("Else")) {
                if (this.at("If")) {
                    elseBranch = this.parseIfExpr();
                }
                else {
                    elseBranch = this.parseBlockExpr();
                }
            }
            const endSpan = elseBranch ? elseBranch.span : thenBranch.span;
            const span = mergeSpans(start, endSpan);
            if (elseBranch !== undefined) {
                return { kind: "IfExpr", cond, thenBranch, elseBranch, span };
            }
            return { kind: "IfExpr", cond, thenBranch, span };
        }
        finally {
            this.leaveNesting();
        }
    }
    parseMatchExpr() {
        // Matches nest through the expression cycle (`match x { _ => match ... }`);
        // guarding the entry keeps the per-level cost uniform with the other
        // constructs, and the formatter walks these trees recursively too.
        if (!this.enterNesting(this.peek().span)) {
            const at = this.peek().span;
            return { kind: "MatchExpr", scrutinee: { kind: "ErrorExpr", span: at }, arms: [], span: at };
        }
        try {
            const start = this.advance().span;
            const scrutinee = this.parseExpr(false);
            this.expect("LBrace", "'{'");
            const arms = [];
            while (!this.at("RBrace") && !this.atEof()) {
                const before = this.pos;
                const pattern = this.parsePattern();
                // Optional guard: `pat if cond => body`. The condition expression stops
                // at `'=>'` because the arrow is not an operator.
                let guard;
                if (this.eat("If")) {
                    guard = this.parseExpr(false);
                }
                this.expect("FatArrow", "'=>'");
                // A body starting with '{' is a block arm; parsing it through the
                // binary-expression loop would glue a following `- literal` arm pattern
                // onto it as a binary minus.
                const body = this.at("LBrace") ? this.parseBlockExpr() : this.parseExpr(true);
                const arm = {
                    pattern,
                    body,
                    span: mergeSpans(pattern.span, body.span),
                };
                if (guard !== undefined) {
                    arm.guard = guard;
                }
                arms.push(arm);
                if (!this.eat("Comma")) {
                    // Comma is optional after block-bodied match arms or before '}'
                    if (!this.at("RBrace") && !isBlockLikeExpr(body)) {
                        this.expect("Comma", "',' or '}' after match arm");
                    }
                }
                if (this.pos === before) {
                    this.advance();
                }
            }
            const rbrace = this.expect("RBrace", "'}'");
            return {
                kind: "MatchExpr",
                scrutinee,
                arms,
                span: mergeSpans(start, rbrace?.span ?? this.prev().span),
            };
        }
        finally {
            this.leaveNesting();
        }
    }
    /**
     * Parse a pattern, including or-pattern alternatives (`A(x) | B(x)`).
     * Alternatives are tried left to right by the checker/lowerer.
     */
    parsePattern() {
        // Variant patterns nest by direct recursion (`S(S(_))`), so the entry is
        // guarded like the expression entry points.
        if (!this.enterNesting(this.peek().span)) {
            return { kind: "ErrorPat", span: this.peek().span };
        }
        try {
            return this.parsePatternInner();
        }
        finally {
            this.leaveNesting();
        }
    }
    parsePatternInner() {
        const first = this.parsePatternPrimary();
        if (!this.at("Pipe"))
            return first;
        const alts = [first];
        while (this.eat("Pipe")) {
            alts.push(this.parsePatternPrimary());
        }
        const span = mergeSpans(first.span, alts[alts.length - 1].span);
        const or = { kind: "OrPat", alts, span };
        return or;
    }
    /** Parse one alternative of a pattern (no leading `|`). */
    parsePatternPrimary() {
        const tok = this.peek();
        if (tok.kind === "Ident" && tok.text === "_") {
            this.advance();
            return { kind: "WildcardPat", span: tok.span };
        }
        if (tok.kind === "True" || tok.kind === "False") {
            this.advance();
            return this.maybeRangePattern({
                kind: "LitPat",
                value: {
                    kind: "BoolLitExpr",
                    value: tok.kind === "True",
                    span: tok.span,
                },
                span: tok.span,
            });
        }
        if (tok.kind === "IntLit") {
            this.advance();
            const lit = parseIntLiteralToken(tok);
            return this.maybeRangePattern({ kind: "LitPat", value: lit, span: tok.span });
        }
        if (tok.kind === "FloatLit") {
            this.advance();
            const lit = parseFloatLiteralToken(tok);
            return this.maybeRangePattern({ kind: "LitPat", value: lit, span: tok.span });
        }
        if (tok.kind === "Minus" && (this.peek(1).kind === "IntLit" || this.peek(1).kind === "FloatLit")) {
            const minus = this.advance();
            const numTok = this.advance();
            if (numTok.kind === "FloatLit") {
                const lit = parseFloatLiteralToken(numTok);
                const negLit = {
                    kind: "FloatLitExpr",
                    raw: `-${lit.raw}`,
                    value: -lit.value,
                    ...(lit.suffix !== undefined ? { suffix: lit.suffix } : {}),
                    span: mergeSpans(minus.span, numTok.span),
                };
                return this.maybeRangePattern({ kind: "LitPat", value: negLit, span: negLit.span });
            }
            const lit = parseIntLiteralToken(numTok);
            const negLit = lit.suffix !== undefined
                ? {
                    kind: "IntLitExpr",
                    raw: `-${lit.raw}`,
                    value: -lit.value,
                    suffix: lit.suffix,
                    span: mergeSpans(minus.span, numTok.span),
                }
                : {
                    kind: "IntLitExpr",
                    raw: `-${lit.raw}`,
                    value: -lit.value,
                    span: mergeSpans(minus.span, numTok.span),
                };
            return this.maybeRangePattern({ kind: "LitPat", value: negLit, span: negLit.span });
        }
        if (tok.kind === "CharLit") {
            this.advance();
            return this.maybeRangePattern({
                kind: "LitPat",
                value: {
                    kind: "CharLitExpr",
                    value: unescapeCharLiteral(tok.text),
                    span: tok.span,
                },
                span: tok.span,
            });
        }
        if (tok.kind === "StringLit") {
            this.advance();
            return this.maybeRangePattern({
                kind: "LitPat",
                value: {
                    kind: "StringLitExpr",
                    value: unescapeStringLiteral(tok.text),
                    span: tok.span,
                },
                span: tok.span,
            });
        }
        if (tok.kind === "Ident") {
            this.advance();
            // Qualified enum variant pattern: EnumName::Variant,
            // Module::EnumName::Variant, or with payload fields
            // (EnumName::Variant(p1, p2)). The segments before the last join into
            // the enum's (possibly module-qualified) name.
            if (this.eat("ColonColon")) {
                const segments = [tok.text];
                let variantTok = this.expect("Ident", "variant name after '::'");
                while (variantTok !== undefined && this.at("ColonColon")) {
                    segments.push(variantTok.text);
                    this.advance();
                    variantTok = this.expect("Ident", "variant name after '::'");
                    if (variantTok === undefined)
                        break;
                }
                const variantName = variantTok?.text ?? "<error>";
                const enumName = segments.join("::");
                const fields = [];
                let endSpan = variantTok?.span ?? this.prev().span;
                let hasParens = false;
                if (this.eat("LParen")) {
                    hasParens = true;
                    while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
                        fields.push(this.parsePattern());
                        if (!this.eat("Comma"))
                            break;
                    }
                    const rparen = this.expect("RParen", "')'");
                    endSpan = rparen?.span ?? this.prev().span;
                }
                return {
                    kind: "VariantPat",
                    enumName,
                    variantName,
                    fields,
                    // The bare qualified spelling and the empty-paren spelling parse to
                    // the same fields list; the flag carries the difference so the
                    // formatter prints back the shape that was written instead of
                    // churning `Opt::None` into `Opt::None()` (or vice versa).
                    hasParens,
                    span: mergeSpans(tok.span, endSpan),
                };
            }
            // Unqualified variant pattern with payload: Some(x). The branch only
            // runs when the paren list is present — the bare `Some` parses as an
            // IdentPat — so hasParens is unconditionally true here and the empty
            // `Some()` prints its parens back.
            if (this.eat("LParen")) {
                const fields = [];
                while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
                    fields.push(this.parsePattern());
                    if (!this.eat("Comma"))
                        break;
                }
                const rparen = this.expect("RParen", "')'");
                return {
                    kind: "VariantPat",
                    variantName: tok.text,
                    fields,
                    hasParens: true,
                    span: mergeSpans(tok.span, rparen?.span ?? this.prev().span),
                };
            }
            // Struct pattern: Point { x, y: py }
            if (this.at("LBrace")) {
                return this.parseStructPatternRest(tok);
            }
            return { kind: "IdentPat", name: tok.text, span: tok.span };
        }
        // Tuple pattern: `(a, b)`, `(a, (b, c))`, `(x, _)`. At least two elements
        // are required (a parenthesized single pattern is not a tuple), and `()`
        // is the unit expression rather than a pattern.
        if (tok.kind === "LParen") {
            const start = this.advance().span;
            const elems = [];
            while (!this.at("RParen") && !this.atEof()) {
                elems.push(this.parsePattern());
                if (!this.eat("Comma"))
                    break;
            }
            const rparen = this.expect("RParen", "')' in pattern");
            const span = mergeSpans(start, rparen?.span ?? this.prev().span);
            if (elems.length < 2) {
                this.error("a one-element pattern in parentheses is just that pattern; tuples need at least two elements", span);
                return elems.length === 1 ? elems[0] : { kind: "WildcardPat", span };
            }
            return { kind: "TuplePat", elems, span };
        }
        this.error(`expected pattern, found ${this.tokenDesc(tok)}`, tok.span);
        if (!this.atEof() && tok.kind !== "FatArrow" && tok.kind !== "RBrace") {
            this.advance();
        }
        return { kind: "ErrorPat", span: makeSpan(tok.span.start, tok.span.end) };
    }
    /**
     * After a literal pattern, check for a range operator and build a
     * `RangePat` (`1..=5` inclusive, `1..5` exclusive). Integer, char and float
     * endpoints produce a range for the checker to type-check; string and bool
     * endpoints are rejected here (ranges never apply to them).
     */
    maybeRangePattern(startPat) {
        if (!this.at("DotDot") && !this.at("DotDotEq"))
            return startPat;
        if (startPat.kind !== "LitPat")
            return startPat;
        const inclTok = this.eat("DotDotEq");
        const inclusive = inclTok !== undefined;
        if (!inclusive)
            this.eat("DotDot");
        const fail = (why, span) => {
            this.error(why, span);
            return { kind: "ErrorPat", span: makeSpan(startPat.span.start, this.prev().span.end) };
        };
        const start = startPat.value;
        if (start.kind !== "IntLitExpr" && start.kind !== "CharLitExpr" && start.kind !== "FloatLitExpr") {
            return fail("range pattern endpoints must be integer or char literals", startPat.span);
        }
        const endTok = this.peek();
        let end;
        if (endTok.kind === "IntLit") {
            this.advance();
            end = parseIntLiteralToken(endTok);
        }
        else if (endTok.kind === "FloatLit") {
            this.advance();
            end = parseFloatLiteralToken(endTok);
        }
        else if (endTok.kind === "CharLit") {
            this.advance();
            end = {
                kind: "CharLitExpr",
                value: unescapeCharLiteral(endTok.text),
                span: endTok.span,
            };
        }
        else {
            return fail(`expected a literal after '${inclusive ? "..=" : ".."}' in range pattern`, endTok.span);
        }
        return {
            kind: "RangePat",
            start,
            end,
            inclusive,
            span: mergeSpans(startPat.span, endTok.span),
        };
    }
    /**
     * Parse `{ field, name: pattern, .. }` after the struct name was consumed.
     *
     * Rest law: `..` may appear at most once, in any position (leading, middle
     * or trailing — position carries no meaning since fields bind by name). The
     * rest absorbs the unlisted fields without binding them, so `.. name`
     * (binding the remainder as a value) is rejected here: only `,` or `}` may
     * follow the `..` token.
     */
    parseStructPatternRest(nameTok) {
        this.expect("LBrace", "'{'");
        const fields = [];
        let rest;
        while (!this.at("RBrace") && !this.atEof()) {
            if (this.at("DotDot") || this.at("DotDotEq")) {
                const restTok = this.advance();
                if (rest !== undefined) {
                    this.error("'..' may appear at most once in a struct pattern", restTok.span);
                }
                else {
                    rest = { before: fields.length, span: restTok.span };
                    // Anything but ',' or '}' after `..` reads as an attempt to bind the
                    // remainder (`.. rest`); rest patterns cannot bind.
                    if (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
                        this.error("'..' rest patterns cannot bind; write '..' alone", this.peek().span);
                    }
                }
                // Skip the rest of this entry up to the next comma or the closing brace.
                while (!this.at("Comma") && !this.at("RBrace") && !this.atEof())
                    this.advance();
                if (this.eat("Comma"))
                    continue;
                break;
            }
            const fieldTok = this.expect("Ident", "field name in struct pattern");
            if (fieldTok === undefined) {
                this.advance();
                continue;
            }
            let sub = { kind: "IdentPat", name: fieldTok.text, span: fieldTok.span };
            let endSpan = fieldTok.span;
            if (this.eat("Colon")) {
                sub = this.parsePattern();
                endSpan = sub.span;
            }
            fields.push({
                name: fieldTok.text,
                nameSpan: fieldTok.span,
                pattern: sub,
                span: mergeSpans(fieldTok.span, endSpan),
            });
            if (!this.eat("Comma"))
                break;
        }
        const rbrace = this.expect("RBrace", "'}'");
        const structPat = {
            kind: "StructPat",
            name: nameTok.text,
            fields,
            span: mergeSpans(nameTok.span, rbrace?.span ?? this.prev().span),
        };
        if (rest !== undefined)
            structPat.rest = rest;
        return structPat;
    }
}
/**
 * Lex and parse rho source code into an AST Module plus all collected diagnostics.
 */
export function parse(source) {
    const lex = tokenize(source);
    const parser = new Parser(lex.tokens, lex.diagnostics);
    return parser.parseModule();
}
//# sourceMappingURL=parser.js.map