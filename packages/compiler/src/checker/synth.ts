// AST factories for the synthesized Show printers and the ToJson/FromJson impl bodies — moved verbatim from checker.ts.

import {
  ArrayLitExpr,
  AssignStmt,
  BinaryExpr,
  BinaryOp,
  BlockExpr,
  CallExpr,
  CastExpr,
  Expr,
  FieldExpr,
  FnDecl,
  ForStmt,
  IdentExpr,
  IdentPat,
  IfExpr,
  IntLitExpr,
  InterpStringExpr,
  LetStmt,
  MatchArm,
  MatchExpr,
  Param,
  PathExpr,
  Pattern,
  ReturnStmt,
  Stmt,
  StringLitExpr,
  StructLitExpr,
  TypeExpr,
  UnaryExpr,
  VariantPat,
  WhileStmt,
} from "../ast.js";
import { Span } from "../span.js";

// ----------------------------------------------------------------------
// Synthesized Show printers (see `Checker.ensureShowDefault`)
// ----------------------------------------------------------------------

/** The compiler-internal string-quoting helper's name (`$` is not an
 * identifier character in rho, so no user declaration can collide). */
export const SHOW_QUOTE_FN = "show$quote";

/** Every synthesized node shares one zero-width span: the printer has no
 * source position, and diagnostics inside one would be compiler bugs. */
export function showZeroSpan(): Span {
  return { start: 0, end: 0 };
}

/** `fn NAME(self: T) -> string { TAIL }` — the printer declaration shell. */
export function showPrinterFn(name: string, self: Param, tail: Expr): FnDecl {
  const z = showZeroSpan();
  return {
    kind: "FnDecl",
    isPub: false,
    name,
    nameSpan: z,
    params: [self],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: { kind: "BlockExpr", stmts: [], tail, span: z },
    span: z,
  };
}

/** `fn NAME(self: T) -> string { STMTS; out }` — the loop printers' shell. */
export function showPrinterWithBody(name: string, self: Param, stmts: Stmt[]): FnDecl {
  const z = showZeroSpan();
  return {
    kind: "FnDecl",
    isPub: false,
    name,
    nameSpan: z,
    params: [self],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: { kind: "BlockExpr", stmts, tail: { kind: "IdentExpr", name: "out", span: z }, span: z },
    span: z,
  };
}

/** `let mut NAME = "LITERAL";` — the accumulator the loop printers build. */
export function showLetMut(name: string, literal: string): Stmt {
  return {
    kind: "LetStmt",
    isMut: true,
    name,
    nameSpan: showZeroSpan(),
    init: { kind: "StringLitExpr", value: literal, span: showZeroSpan() },
    span: showZeroSpan(),
  };
}

/** `NAME += VALUE;` — a string append (`char` values ride the append kernel). */
export function showAppend(name: string, value: Expr | string): Stmt {
  return {
    kind: "AssignStmt",
    target: { kind: "VarTarget", name, span: showZeroSpan() },
    op: "+=",
    value: typeof value === "string" ? { kind: "StringLitExpr", value, span: showZeroSpan() } : value,
    span: showZeroSpan(),
  };
}

/** `(expr as i32)` — the byte-to-number step the hex digits build on. */
export function showByteAsI32(expr: Expr): Expr {
  return {
    kind: "CastExpr",
    expr,
    targetType: { kind: "NamedType", name: "i32", typeArgs: [], span: showZeroSpan() },
    span: showZeroSpan(),
  };
}

/**
 * `"\${PIECE}"` — the one-piece interpolation the loop printers append: a
 * bare `out += v` on a scalar element is refused (string += takes strings
 * and chars), and the interpolation is the spelling that both typechecks
 * and keeps the scalar fast path (a lone scalar piece formats through its
 * `rho_fmt_*` helper exactly like any `${n}`).
 */
export function showPieceInterp(piece: Expr): Expr {
  return { kind: "InterpStringExpr", parts: [{ kind: "expr", expr: piece }], span: showZeroSpan() };
}

/**
 * One hex digit as a character: `((c >> shift) + 48 + (((9 - c>>shift) >>
 * 31) & 39)) as byte as char` — branch-free (an if-expression would inherit
 * the append's `string` expectation and type its char tails against it).
 * `shift` is 4 for the high digit, 0 for the low.
 */
export function hexDigitExpr(c: Expr, shift: number): Expr {
  const z = showZeroSpan();
  const int = (value: number): Expr => ({ kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: z });
  const bin = (op: BinaryOp, left: Expr, right: Expr): Expr => ({ kind: "BinaryExpr", op, left, right, span: z });
  const digit = shift === 0 ? bin("&", c, int(15)) : bin(">>", c, int(shift));
  const value = bin("+", bin("+", digit, int(48)), bin("&", bin(">>", bin("-", int(9), digit), int(31)), int(39)));
  const asByte: Expr = { kind: "CastExpr", expr: value, targetType: { kind: "NamedType", name: "byte", typeArgs: [], span: z }, span: z };
  return { kind: "CastExpr", expr: asByte, targetType: { kind: "NamedType", name: "char", typeArgs: [], span: z }, span: z };
}

// ----------------------------------------------------------------------
// Synthesized ToJson / FromJson impls (see `Checker.ensureToJsonDefault`
// and `Checker.ensureFromJsonDefault`)
// ----------------------------------------------------------------------

/** Small AST factories for the synthesized json-tree bodies. Each node
 * shares the printers' zero-width span: the impl has no source position,
 * and a diagnostic inside one would be a compiler bug. */
export function jIdent(name: string): Expr {
  return { kind: "IdentExpr", name, span: showZeroSpan() };
}

export function jStr(value: string): Expr {
  return { kind: "StringLitExpr", value, span: showZeroSpan() };
}

export function jInt(value: number): Expr {
  return { kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: showZeroSpan() };
}

/** `-N` as a folded literal (a narrow JSON gate's negative bound: the unary
 * minus folds into the literal before the range check, so `-128` spells). */
export function jNegInt(value: number): Expr {
  return { kind: "UnaryExpr", op: "-", operand: { kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: showZeroSpan() }, span: showZeroSpan() };
}

/** `-1` — the tree-error position law (a JErr whose pos names no document
 * byte, because a Json tree carries no source offsets). */
export function jNeg1(): Expr {
  return { kind: "UnaryExpr", op: "-", operand: jInt(1), span: showZeroSpan() };
}

export function jCall(callee: Expr, args: Expr[]): Expr {
  return { kind: "CallExpr", callee, args, span: showZeroSpan() };
}

/** A qualified value path (`json.Json.Str`) — segments as written after
 * the flattener: the head may itself be a module-qualified name. */
export function jPath(...segments: string[]): Expr {
  return { kind: "PathExpr", segments, span: showZeroSpan() };
}

export function jField(obj: Expr, field: string): Expr {
  return { kind: "FieldExpr", object: obj, field, fieldSpan: showZeroSpan(), span: showZeroSpan() };
}

/** `obj.method(args)` — the one surface synthesized json bodies use for
 * nested conversions (a user impl or a synthesized default resolves there,
 * the same law a `.show()` piece follows). */
export function jMethod(obj: Expr, method: string, args: Expr[]): Expr {
  return jCall(jField(obj, method), args);
}

export function jBin(op: BinaryOp, left: Expr, right: Expr): Expr {
  return { kind: "BinaryExpr", op, left, right, span: showZeroSpan() };
}

/** `"text ${expr} more"` — the interpolation the error messages build. */
export function jInterp(parts: (Expr | string)[]): Expr {
  return {
    kind: "InterpStringExpr",
    parts: parts.map((p) => (typeof p === "string" ? { kind: "text" as const, value: p } : { kind: "expr" as const, expr: p })),
    span: showZeroSpan(),
  };
}

export function jCast(expr: Expr, name: string): Expr {
  return { kind: "CastExpr", expr, targetType: { kind: "NamedType", name, typeArgs: [], span: showZeroSpan() }, span: showZeroSpan() };
}

export function jBlock(stmts: Stmt[], tail?: Expr): BlockExpr {
  return { kind: "BlockExpr", stmts, ...(tail !== undefined ? { tail } : {}), span: showZeroSpan() };
}

export function jStmt(expr: Expr): Stmt {
  return { kind: "ExprStmt", expr, hasSemi: true, span: showZeroSpan() };
}

export function jLet(name: string, init: Expr, typeExpr?: TypeExpr): Stmt {
  return {
    kind: "LetStmt",
    isMut: false,
    name,
    nameSpan: showZeroSpan(),
    init,
    ...(typeExpr !== undefined ? { type: typeExpr } : {}),
    span: showZeroSpan(),
  };
}

export function jLetMut(name: string, init: Expr, typeExpr?: TypeExpr): Stmt {
  return {
    kind: "LetStmt",
    isMut: true,
    name,
    nameSpan: showZeroSpan(),
    init,
    ...(typeExpr !== undefined ? { type: typeExpr } : {}),
    span: showZeroSpan(),
  };
}

export function jReturn(value?: Expr): Stmt {
  return { kind: "ReturnStmt", ...(value !== undefined ? { value } : {}), span: showZeroSpan() };
}

export function jIf(cond: Expr, thenBranch: BlockExpr, elseBranch?: BlockExpr): Expr {
  return {
    kind: "IfExpr",
    cond,
    thenBranch,
    ...(elseBranch !== undefined ? { elseBranch } : {}),
    span: showZeroSpan(),
  };
}

export function jWhile(cond: Expr, body: BlockExpr): Stmt {
  return { kind: "WhileStmt", cond, body, span: showZeroSpan() };
}

export function jMatch(scrutinee: Expr, arms: MatchArm[]): Expr {
  return { kind: "MatchExpr", scrutinee, arms, span: showZeroSpan() };
}

export function jArm(pattern: Pattern, body: Expr): MatchArm {
  return { pattern, body, span: showZeroSpan() };
}

export function jVariantPat(enumName: string, variantName: string, fields: Pattern[]): Pattern {
  return {
    kind: "VariantPat",
    enumName,
    variantName,
    fields,
    hasParens: fields.length > 0,
    span: showZeroSpan(),
  };
}

export function jIdentPat(name: string): Pattern {
  return { kind: "IdentPat", name, span: showZeroSpan() };
}

export function jWildcardPat(): Pattern {
  return { kind: "WildcardPat", span: showZeroSpan() };
}

export function jStructLit(name: string, fields: [string, Expr][]): Expr {
  return {
    kind: "StructLitExpr",
    name,
    nameSpan: showZeroSpan(),
    fields: fields.map(([fieldName, value]) => ({ name: fieldName, nameSpan: showZeroSpan(), value, span: showZeroSpan() })),
    span: showZeroSpan(),
  };
}

export function jArrayLit(elems: Expr[]): Expr {
  return { kind: "ArrayLitExpr", elems, span: showZeroSpan() };
}

/**
 * `json.JErr { msg: MSG, pos: POS }` — the positioned tree error every
 * synthesized decode arm answers. The struct name arrives from the FromJson
 * trait's own declaration (the error type the trait names), so the bodies
 * never hardcode a unit prefix.
 */
export function jErrLit(errName: string, msg: Expr, pos: Expr): Expr {
  return jStructLit(errName, [["msg", msg], ["pos", pos]]);
}

/**
 * `Member { key: "k".intoBytes(), val: V }` — one object member of the
 * synthesized tree. The member struct name arrives from the Json shape
 * enum's Obj payload (see `Checker.jsonShapeEnum`).
 */
export function jMemberLit(memberName: string, key: string, val: Expr): Expr {
  return jStructLit(memberName, [["key", jMethod(jStr(key), "intoBytes", [])], ["val", val]]);
}

/** `Json.VARIANT(args)` — the tree constructor, named through the Json
 * shape enum's own (flattened) name. */
export function jJsonCtor(jsonName: string, variant: string, args: Expr[]): Expr {
  return jCall(jPath(jsonName, variant), args);
}

/**
 * The body of `show$quote`: walk the text's UTF-8 bytes, pass every
 * printable byte through unchanged (multi-byte UTF-8 sequences included —
 * the escapes are ASCII-level, so per-byte dispatch cannot split a
 * character's meaning), spell the lexer's named escapes for the five
 * special bytes, and `\xNN` for the remaining control bytes. The quoted
 * result round-trips through the lexer: every byte it emits is a valid
 * piece of a string literal.
 */
export function buildQuoteFnDecl(): FnDecl {
  const z = showZeroSpan();
  const ident = (name: string): Expr => ({ kind: "IdentExpr", name, span: z });
  const int = (value: number): Expr => ({ kind: "IntLitExpr", raw: String(value), value: BigInt(value), span: z });
  const str = (value: string): Expr => ({ kind: "StringLitExpr", value, span: z });
  const bin = (op: BinaryOp, left: Expr, right: Expr): Expr => ({ kind: "BinaryExpr", op, left, right, span: z });
  const cast = (expr: Expr, name: string): Expr => ({
    kind: "CastExpr",
    expr,
    targetType: { kind: "NamedType", name, typeArgs: [], span: z },
    span: z,
  });
  const append = (value: Expr): Stmt => ({
    kind: "AssignStmt",
    target: { kind: "VarTarget", name: "out", span: z },
    op: "+=",
    value,
    span: z,
  });
  // One hex digit as its character, branch-free: for d in 0..15 the ASCII
  // value is `d + 48` (0-9) or `d + 87` (a-f), and `(9 - d) >> 31` is the
  // all-ones word exactly when d > 9, so `& 39` adds the 87-48 difference.
  // Branch-free because an if-expression would inherit the append's
  // `string` expectation and type its char tails against it.
  const hexDigit = (n: Expr): Expr =>
    cast(
      cast(
        bin("+", bin("+", n, int(48)), bin("&", bin(">>", bin("-", int(9), n), int(31)), int(39))),
        "byte",
      ),
      "char",
    );

  const isControl = bin("||", bin("<", ident("c"), int(32)), bin("==", ident("c"), int(127)));
  const controlBranch: BlockExpr = {
    kind: "BlockExpr",
    stmts: [
      append(str("\\x")),
      append(hexDigit(bin(">>", ident("c"), int(4)))),
      append(hexDigit(bin("&", ident("c"), int(15)))),
    ],
    span: z,
  };
  const elseBranch: BlockExpr = {
    kind: "BlockExpr",
    stmts: [
      {
        kind: "ExprStmt",
        expr: {
          kind: "IfExpr",
          cond: isControl,
          thenBranch: controlBranch,
          elseBranch: { kind: "BlockExpr", stmts: [append(cast(ident("b"), "char"))], span: z },
          span: z,
        },
        hasSemi: false,
        span: z,
      },
    ],
    span: z,
  };

  const loop: ForStmt = {
    kind: "ForStmt",
    name: "b",
    nameSpan: z,
    iterable: { kind: "expr", expr: ident("bytes") },
    body: {
      kind: "BlockExpr",
      stmts: [
        { kind: "LetStmt", isMut: false, name: "c", nameSpan: z, init: cast(ident("b"), "i32"), span: z },
        {
          kind: "ExprStmt",
          expr: {
            kind: "IfExpr",
            cond: bin("==", ident("c"), int(34)),
            thenBranch: { kind: "BlockExpr", stmts: [append(str("\\\""))], span: z },
            elseBranch: {
              kind: "IfExpr",
              cond: bin("==", ident("c"), int(92)),
              thenBranch: { kind: "BlockExpr", stmts: [append(str("\\\\"))], span: z },
              elseBranch: {
                kind: "IfExpr",
                cond: bin("==", ident("c"), int(10)),
                thenBranch: { kind: "BlockExpr", stmts: [append(str("\\n"))], span: z },
                elseBranch: {
                  kind: "IfExpr",
                  cond: bin("==", ident("c"), int(13)),
                  thenBranch: { kind: "BlockExpr", stmts: [append(str("\\r"))], span: z },
                  elseBranch: {
                    kind: "IfExpr",
                    cond: bin("==", ident("c"), int(9)),
                    thenBranch: { kind: "BlockExpr", stmts: [append(str("\\t"))], span: z },
                    elseBranch: {
                      kind: "IfExpr",
                      cond: bin("==", ident("c"), int(0)),
                      thenBranch: { kind: "BlockExpr", stmts: [append(str("\\0"))], span: z },
                      elseBranch,
                      span: z,
                    },
                    span: z,
                  },
                  span: z,
                },
                span: z,
              },
              span: z,
            },
            span: z,
          },
          hasSemi: false,
          span: z,
        },
      ],
      span: z,
    },
    span: z,
  };

  const bytes = ident("s");
  const intoBytes: Expr = {
    kind: "CallExpr",
    callee: { kind: "FieldExpr", object: bytes, field: "intoBytes", fieldSpan: z, span: z },
    args: [],
    span: z,
  };

  return {
    kind: "FnDecl",
    isPub: false,
    name: SHOW_QUOTE_FN,
    nameSpan: z,
    params: [{ name: "s", nameSpan: z, type: { kind: "NamedType", name: "string", typeArgs: [], span: z }, span: z }],
    returnType: { kind: "NamedType", name: "string", typeArgs: [], span: z },
    body: {
      kind: "BlockExpr",
      stmts: [
        { kind: "LetStmt", isMut: true, name: "out", nameSpan: z, init: str("\""), span: z },
        { kind: "LetStmt", isMut: false, name: "bytes", nameSpan: z, init: intoBytes, span: z },
        loop,
        append(str("\"")),
      ],
      tail: { kind: "IdentExpr", name: "out", span: z },
      span: z,
    },
    span: z,
  };
}

