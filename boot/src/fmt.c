// fmt.c — the canonical printer (B8.1): 2-space indent, one
// statement per line, trailing aggregate commas, the block-tail law
// (a tail expression on its own line without a semicolon),
// normalized spacing per spec/syntax §8. Comments replay verbatim
// from the lexer's side-table: a comment on lines above a construct
// prints before it; a comment on the construct's LAST line prints
// trailing on its final output line; the printed layout keeps the
// attachment stable across rounds (fmt ∘ fmt = fmt).

#include "parse.h"
#include "parse_i.h"
#include "diag.h"
#include "rho.h"
#include <stdio.h>
#include <string.h>
#include <stdarg.h>

typedef struct {
    char *buf;
    usize len, cap;
    Comment *comments;   // the source side-table
    u32 next_comment;    // replay cursor
    const char *text;    // normalized source (comment bytes)
    Node *pending;       // comments drained up to this node's line
} F;

static void f_expr(F *f, Node *n, int parent_prec);
static void f_pat(F *f, Node *n);
static void f_ty(F *f, Ty *t);
static void f_block_inline(F *f, Node *b);
static void f_stmt_inline(F *f, Node *n);
static void f_arm_body(F *f, Node *b, bool inline_form);
static void f_arm_stmt(F *f, Node *n);
static bool arm_body_is_stmt(Node *b);
static void f_stmt(F *f, Node *n, int depth);
static void f_block(F *f, Node *b, int depth);
static bool block_inline_ok(Node *b);

// the 1-based line of a byte offset in the normalized text
static u32 line_of(const char *text, u32 off) {
    u32 line = 1;
    for (u32 i = 0; i < off && text[i]; i++)
        if (text[i] == '\n') line++;
    return line;
}

static u32 span_line(F *f, Span sp) {
    return sp.file ? line_of(f->text, sp.off) : 0;
}

static void f_put(F *f, const char *s, usize n) {
    if (f->len + n + 1 > f->cap) {
        f->cap = (f->len + n + 1) * 2 + 64;
        f->buf = realloc(f->buf, f->cap);
    }
    memcpy(f->buf + f->len, s, n);
    f->len += n;
    f->buf[f->len] = 0;
}

static void f_str(F *f, const char *s) { f_put(f, s, strlen(s)); }

static void f_fmt(F *f, const char *fmt, ...) {
    char tmp[256];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(tmp, sizeof tmp, fmt, ap);
    va_end(ap);
    f_str(f, tmp);
}

static void f_indent(F *f, int depth) {
    for (int i = 0; i < depth; i++) f_str(f, "  ");
}

// the comment bytes from the normalized source
static void f_comment(F *f, Comment *c) {
    f_put(f, f->text + c->off, c->len);
}

// replay every comment starting on lines (prev_end, line] — the
// leading block of the construct about to print at `line`
static void f_leading(F *f, u32 line, int depth) {
    while (f->next_comment < ALEN(f->comments)
           && f->comments[f->next_comment].line <= line) {
        f_indent(f, depth);
        f_comment(f, &f->comments[f->next_comment]);
        f_str(f, "\n");
        f->next_comment++;
    }
}

// comments on EXACTLY this line drain onto the current output line
static void f_on_line(F *f, u32 line) {
    while (f->next_comment < ALEN(f->comments)
           && f->comments[f->next_comment].line == line) {
        f_str(f, " ");
        f_comment(f, &f->comments[f->next_comment]);
        f->next_comment++;
    }
}

// a construct's last line: stamped, or its start line for one-liners
static u32 node_end_line(F *f, Node *n) {
    return n->end_line ? n->end_line : span_line(f, n->span);
}

// ---- expressions ------------------------------------------------------------------------

// binary precedence for parenthesization (higher binds tighter)
static int prec_of(BinOp op) {
    switch (op) {
    case OP_OR: return 1;
    case OP_AND: return 2;
    case OP_BITOR: return 3;
    case OP_BITXOR: return 4;
    case OP_BITAND: return 5;
    case OP_EQ: case OP_NE: return 6;
    case OP_LT: case OP_LE: case OP_GT: case OP_GE: return 7;
    case OP_SHL: case OP_SHR: return 8;
    case OP_ADD: case OP_SUB: return 9;
    case OP_MUL: case OP_DIV: case OP_MOD: return 10;
    default: return 11;
    }
}

static void f_expr(F *f, Node *n, int parent_prec);

// the length of the well-formed UTF-8 sequence at s[i] (0 when
// none) — the string-literal law rides valid sequences verbatim
// and hex-escapes invalid bytes (mirrors fmt/lib.rho)
static int utf8_seq_len(const char *s, usize i, usize n) {
    unsigned char c = (unsigned char)s[i];
    int size;
    u32 cp;
    if ((c & 0xE0) == 0xC0) { size = 2; cp = c & 0x1F; }
    else if ((c & 0xF0) == 0xE0) { size = 3; cp = c & 0x0F; }
    else if ((c & 0xF8) == 0xF0) { size = 4; cp = c & 0x07; }
    else return 0;
    if (i + (usize)size > n) return 0;
    for (int k = 1; k < size; k++) {
        unsigned char cc = (unsigned char)s[i + (usize)k];
        if ((cc & 0xC0) != 0x80) return 0;
        cp = (cp << 6) | (cc & 0x3F);
    }
    bool overlong = (size == 2 && cp < 128) || (size == 3 && cp < 2048)
                    || (size == 4 && cp < 65536);
    if (overlong || cp > 1114111u || (cp >= 0xD800u && cp <= 0xDFFFu))
        return 0;
    return size;
}

static void f_string_lit(F *f, const char *s, usize len, bool triple) {
    if (triple) {
        f_str(f, "\"\"\"");
        f_put(f, s, len);
        f_str(f, "\"\"\"");
        return;
    }
    f_str(f, "\"");
    for (usize i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') f_fmt(f, "\\%c", c);
        else if (c == '\n') f_str(f, "\\n");
        else if (c == '\t') f_str(f, "\\t");
        else if (c == '\r') f_str(f, "\\r");
        else if (c == 0) f_str(f, "\\x00");
        else if (c < 128) f_fmt(f, "%c", c);
        else {
            int sz = utf8_seq_len(s, i, len);
            if (sz > 0) {
                f_put(f, s + i, (usize)sz);
                i += (usize)sz - 1;
            } else {
                f_fmt(f, "\\x%02x", c);
            }
        }
    }
    f_str(f, "\"");
}

static void f_gparams(F *f, GParam *gps) {
    if (!ALEN(gps)) return;
    f_str(f, "[");
    for (usize i = 0; i < ALEN(gps); i++) {
        if (i) f_str(f, ", ");
        f_str(f, sym_str(gps[i].name));
        if (ALEN(gps[i].bounds)) {
            f_str(f, ": ");
            for (usize b = 0; b < ALEN(gps[i].bounds); b++) {
                if (b) f_str(f, ", ");
                f_str(f, sym_str(gps[i].bounds[b]));
            }
        }
    }
    f_str(f, "]");
}

static void f_params(F *f, Param *ps) {
    f_str(f, "(");
    for (usize i = 0; i < ALEN(ps); i++) {
        if (i) f_str(f, ", ");
        if (ps[i].is_mut) f_str(f, "mut ");
        f_str(f, sym_str(ps[i].name));
        if (ps[i].ty) {
            f_str(f, ": ");
            f_ty(f, ps[i].ty);
        }
        if (ps[i].variadic) f_str(f, "...");
    }
    f_str(f, ")");
}

// types print from their surface tokens: the printer keeps the common
// forms; unknown shapes fall back to the diagnostic name
static void f_ty(F *f, Ty *t) {
    if (!t) {
        f_str(f, "?");
        return;
    }
    switch (t->kind) {
    case TY_BOOL: f_str(f, "bool"); return;
    case TY_STRING: f_str(f, "string"); return;
    case TY_I8: f_str(f, "i8"); return;
    case TY_I16: f_str(f, "i16"); return;
    case TY_I32: f_str(f, "i32"); return;
    case TY_I64: f_str(f, "i64"); return;
    case TY_U8: f_str(f, "u8"); return;
    case TY_U16: f_str(f, "u16"); return;
    case TY_U32: f_str(f, "u32"); return;
    case TY_U64: f_str(f, "u64"); return;
    case TY_USIZE: f_str(f, "usize"); return;
    case TY_F32: f_str(f, "f32"); return;
    case TY_F64: f_str(f, "f64"); return;
    case TY_UNIT: f_str(f, "()"); return;
    case TY_SELF: f_str(f, "Self"); return;
    case TY_SLICE:
        f_str(f, "[]");
        f_ty(f, t->u.elem);
        return;
    case TY_WEAK:
        f_str(f, "weak[");
        f_ty(f, t->u.elem);
        f_str(f, "]");
        return;
    case TY_VAR:
        f_str(f, sym_str(t->u.var));
        return;
    case TY_APP: {
        f_str(f, sym_str(t->u.app.name));
        if (ALEN(t->u.app.args)) {
            f_str(f, "[");
            for (usize i = 0; i < ALEN(t->u.app.args); i++) {
                if (i) f_str(f, ", ");
                f_ty(f, t->u.app.args[i]);
            }
            f_str(f, "]");
        }
        return;
    }
    case TY_FN: {
        f_str(f, "fn(");
        for (usize i = 0; i < ALEN(t->u.fn.params); i++) {
            if (i) f_str(f, ", ");
            f_ty(f, t->u.fn.params[i]);
        }
        // a unit-return fn type IS the arrow-less form ('()' is not
        // a type literal the parser accepts); anything else prints
        // its arrow
        if (t->u.fn.ret && t->u.fn.ret->kind != TY_UNIT) {
            f_str(f, ") -> ");
            f_ty(f, t->u.fn.ret);
        } else {
            f_str(f, ")");
        }
        return;
    }
    default:
        f_str(f, "<ty>");
        return;
    }
}

static void f_call_args(F *f, Node **args, bool *arg_mut, Sym *names) {
    f_str(f, "(");
    for (usize i = 0; i < ALEN(args); i++) {
        if (i) f_str(f, ", ");
        if (names && names[i].id) f_fmt(f, "%s: ", sym_str(names[i]));
        if (arg_mut && arg_mut[i]) f_str(f, "mut ");
        f_expr(f, args[i], 0);
    }
    f_str(f, ")");
}

// the canonical float text (the runtime law of spec §5 / corpus
// 013): 17 significant digits, correctly rounded (half-even —
// %.16e of the exact binary value), trailing zeros trimmed, fixed
// notation for decimal exponents in [-4, 21), otherwise
// scientific without '+' and without zero padding. Integral values
// keep ".0". The input is a "%.16e" string.
static void f_float_text(F *f, const char *sci) {
    char digits[32];
    usize nd = 0;
    int exp10 = 0;
    const char *p = sci;
    if (*p == '-') {
        f_str(f, "-");
        p++;
    }
    if (p[0] == 'i' || p[0] == 'n') {   // inf / nan (defensive)
        f_str(f, p);
        return;
    }
    // mantissa: one digit, '.', up to 16 more
    digits[nd++] = *p++;
    if (*p == '.') {
        p++;
        while (*p && *p != 'e') {
            if (nd < sizeof digits) digits[nd] = *p;
            nd++;
            p++;
        }
    }
    // exponent: e[+-]dd — already the decimal exponent of the
    // leading digit (keep the sign)
    if (*p == 'e') {
        bool eneg = p[1] == '-';
        p += 1 + (p[1] == '+' || p[1] == '-');
        exp10 = (int)strtol(p, NULL, 10);
        if (eneg) exp10 = -exp10;
    }
    // trim trailing zeros (never below one digit)
    while (nd > 1 && digits[nd - 1] == '0') nd--;
    if (exp10 >= -4 && exp10 <= 20) {
        if (exp10 < 0) {
            f_str(f, "0.");
            for (int i = -exp10 - 1; i > 0; i--) f_str(f, "0");
            for (usize i = 0; i < nd; i++)
                f_fmt(f, "%c", digits[i]);
        } else if (exp10 >= (int)nd - 1) {
            for (usize i = 0; i < nd; i++)
                f_fmt(f, "%c", digits[i]);
            for (int i = exp10 - (int)nd + 1; i > 0; i--)
                f_str(f, "0");
            f_str(f, ".0");
        } else {
            for (int i = 0; i <= exp10; i++)
                f_fmt(f, "%c", digits[i]);
            f_str(f, ".");
            for (usize i = (usize)exp10 + 1; i < nd; i++)
                f_fmt(f, "%c", digits[i]);
        }
        return;
    }
    f_fmt(f, "%c", digits[0]);
    if (nd > 1) {
        f_str(f, ".");
        for (usize i = 1; i < nd; i++) f_fmt(f, "%c", digits[i]);
    }
    f_str(f, "e");
    if (exp10 < 0) f_str(f, "-");
    f_fmt(f, "%d", exp10 < 0 ? -exp10 : exp10);
}

static void f_expr(F *f, Node *n, int parent_prec) {
    if (!n) return;
    switch (n->kind) {
    case ND_INT:
        f_fmt(f, "%llu", (unsigned long long)n->u.lit.ival);
        return;
    case ND_FLOAT: {
        char tmp[64];
        snprintf(tmp, sizeof tmp, "%.16e", n->u.lit.fval);
        f_float_text(f, tmp);
        return;
    }
    case ND_BOOL:
        f_str(f, n->u.lit.bval ? "true" : "false");
        return;
    case ND_STRING:
        f_string_lit(f, n->u.lit.sval, n->u.lit.slen, n->u.lit.triple);
        return;
    case ND_PATH:
        for (usize i = 0; i < ALEN(n->u.path.segs); i++) {
            if (i) f_str(f, ".");
            f_str(f, sym_str(n->u.path.segs[i]));
        }
        return;
    case ND_CALL:
        f_expr(f, n->u.call.callee, 12);
        f_call_args(f, n->u.call.args, n->u.call.arg_mut,
                    n->u.call.arg_names);
        return;
    case ND_METHOD:
        f_expr(f, n->u.method.recv, 12);
        f_fmt(f, ".%s", sym_str(n->u.method.name));
        f_call_args(f, n->u.method.args, n->u.method.arg_mut,
                    n->u.method.arg_names);
        return;
    case ND_FIELD:
        f_expr(f, n->u.field.recv, 12);
        f_fmt(f, ".%s", sym_str(n->u.field.name));
        return;
    case ND_INDEX:
        f_expr(f, n->u.index.recv, 12);
        f_str(f, "[");
        f_expr(f, n->u.index.idx, 0);
        f_str(f, "]");
        return;
    case ND_SLICE:
        f_expr(f, n->u.range.recv, 12);
        f_str(f, "[");
        if (n->u.range.lo) f_expr(f, n->u.range.lo, 0);
        f_str(f, "..");
        if (n->u.range.hi) f_expr(f, n->u.range.hi, 0);
        f_str(f, "]");
        return;
    case ND_STRUCT_LIT: case ND_VARIANT: {
        // inside any operator (or a condition slot — callers pass 1),
        // braces need their parentheses: `if P { … } == …` would
        // re-parse as a label
        bool wrap = parent_prec > 0;
        if (wrap) f_str(f, "(");
        for (usize i = 0; i < ALEN(n->u.agg.segs); i++) {
            if (i) f_str(f, ".");
            f_str(f, sym_str(n->u.agg.segs[i]));
        }
        if (ALEN(n->u.agg.targs)) {
            f_str(f, "[");
            for (usize i = 0; i < ALEN(n->u.agg.targs); i++) {
                if (i) f_str(f, ", ");
                f_ty(f, n->u.agg.targs[i]);
            }
            f_str(f, "]");
        }
        f_str(f, " { ");
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++) {
            if (i) f_str(f, ", ");
            if (n->u.agg.fnames && n->u.agg.fnames[i].id)
                f_fmt(f, "%s: ", sym_str(n->u.agg.fnames[i]));
            f_expr(f, n->u.agg.fvals[i], 0);
        }
        if (ALEN(n->u.agg.fvals)) f_str(f, " ");
        f_str(f, "}");
        if (wrap) f_str(f, ")");
        return;
    }
    case ND_MAKE:
        f_str(f, "make([]");
        f_ty(f, n->u.make.elem);
        f_str(f, ", ");
        f_expr(f, n->u.make.count, 0);
        if (n->u.make.fill) {
            f_str(f, ", ");
            f_expr(f, n->u.make.fill, 0);
        }
        f_str(f, ")");
        return;
    case ND_SLICE_LIT:
        f_str(f, "[");
        for (usize i = 0; i < ALEN(n->u.elems); i++) {
            if (i) f_str(f, ", ");
            f_expr(f, n->u.elems[i], 0);
        }
        f_str(f, "]");
        return;
    case ND_WEAK_FROM:
        f_str(f, "weak.from(");
        f_expr(f, n->u.expr1, 0);
        f_str(f, ")");
        return;
    case ND_UNARY:
        if (n->u.unary.op == UN_NEG) f_str(f, "-");
        else if (n->u.unary.op == UN_NOT) f_str(f, "!");
        else f_str(f, "~");
        f_expr(f, n->u.unary.opnd, 11);
        return;
    case ND_BINARY: {
        int p = prec_of(n->u.binary.op);
        bool paren = p < parent_prec;
        if (paren) f_str(f, "(");
        f_expr(f, n->u.binary.l, p);
        f_fmt(f, " %s ", binop_str(n->u.binary.op));
        f_expr(f, n->u.binary.r, p + 1);
        if (paren) f_str(f, ")");
        return;
    }
    case ND_CLOSURE: {
        f_str(f, "fn");
        f_params(f, n->u.fn.params);
        if (n->u.fn.ret) {
            f_str(f, " -> ");
            f_ty(f, n->u.fn.ret);
        }
        Node *b = n->u.fn.body;
        if (block_inline_ok(b)) {
            // a closure body prints inline (a block expression)
            f_str(f, " { ");
            f_block_inline(f, b);
            f_str(f, " }");
            return;
        }
        // a body carrying multi-line statements (while/loop/if/
        // match) prints in the statement shape — blocks are
        // expressions, the form re-parses in any expression
        // position (the if law)
        f_str(f, " {\n");
        for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
            Node *st = b->u.block.stmts[i];
            f_leading(f, span_line(f, st->span), 1);
            f_indent(f, 1);
            f_stmt(f, st, 1);
            f_on_line(f, node_end_line(f, st));
            f_str(f, "\n");
        }
        if (b->u.block.tail) {
            Node *t = b->u.block.tail;
            f_leading(f, span_line(f, t->span), 1);
            f_indent(f, 1);
            if (t->kind == ND_MATCH || t->kind == ND_IF
                || t->kind == ND_WHILE || t->kind == ND_LOOP)
                f_stmt(f, t, 1);
            else
                f_expr(f, t, 0);
            f_on_line(f, node_end_line(f, t));
            f_str(f, "\n");
        }
        f_str(f, "}");
        return;
    }
    case ND_Q:
        f_expr(f, n->u.expr1, 12);
        f_str(f, "?");
        return;
    case ND_AS: {
        // `as` sits between mul (10) and unary (11): a postfix
        // receiver (callers pass 12) or a parent at 11 must see
        // parens or the postfix would bind to the TYPE instead
        // (`x as i32.hash()` does not re-parse)
        bool paren = parent_prec >= 11;
        if (paren) f_str(f, "(");
        f_expr(f, n->u.as_.expr, 11);
        f_str(f, " as ");
        f_ty(f, n->u.as_.to);
        if (paren) f_str(f, ")");
        return;
    }
    case ND_PANIC:
        f_str(f, "panic(");
        f_expr(f, n->u.expr1, 0);
        f_str(f, ")");
        return;
    case ND_IF: {
        // an if EXPRESSION. Arms that CAN sit on one line print
        // inline; arms carrying multi-line statements (while, match,
        // nested statement-ifs) print in the statement form — blocks
        // are expressions, so the multi-line shape re-parses in any
        // expression position and the fixpoint holds either way
        if (!block_inline_ok(n->u.if_.then_blk)
            || (n->u.if_.else_blk
                && n->u.if_.else_blk->kind != ND_IF
                && !block_inline_ok(n->u.if_.else_blk))) {
            f_stmt(f, n, 0);
            return;
        }
        f_str(f, "if ");
        f_expr(f, n->u.if_.cond, 0);
        f_str(f, " { ");
        f_block_inline(f, n->u.if_.then_blk);
        f_str(f, " }");
        if (n->u.if_.else_blk) {
            f_str(f, " else ");
            if (n->u.if_.else_blk->kind == ND_IF) {
                f_expr(f, n->u.if_.else_blk, 0);
            } else {
                f_str(f, "{ ");
                f_block_inline(f, n->u.if_.else_blk);
                f_str(f, " }");
            }
        }
        return;
    }
    case ND_BLOCK: {
        if (!block_inline_ok(n)) {
            // an unfoldable block EXPRESSION prints the brace-own-
            // lines shape WITHOUT the terminating ';' (the enclosing
            // statement supplies it — f_stmt's `};` form here would
            // double it and the output would not re-parse)
            f_str(f, "{");
            f_on_line(f, span_line(f, n->span));
            f_str(f, "\n");
            f_block(f, n, 0);
            f_indent(f, 0);
            f_str(f, "}");
            return;
        }
        f_str(f, "{ ");
        f_block_inline(f, n);
        f_str(f, " }");
        return;
    }
    case ND_MATCH: {
        // an arm block carrying multi-line statements forces the
        // statement shape (the closure/if law)
        bool arms_inline = true;
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *ab = n->u.match_.arms[i]->u.arm.body;
            if (ab->kind == ND_BLOCK && !block_inline_ok(ab))
                arms_inline = false;
        }
        if (!arms_inline) {
            f_stmt(f, n, 0);
            return;
        }
        f_str(f, "match ");
        f_expr(f, n->u.match_.scrutinee, 0);
        f_str(f, " { ");
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            if (i) f_str(f, " ");
            f_pat(f, n->u.match_.arms[i]->u.arm.pat);
            if (n->u.match_.arms[i]->u.arm.guard) {
                f_str(f, " if ");
                f_expr(f, n->u.match_.arms[i]->u.arm.guard, 0);
            }
            f_str(f, " => ");
            f_arm_body(f, n->u.match_.arms[i]->u.arm.body, true);
            f_str(f, ",");
        }
        f_str(f, " }");
        return;
    }
    default:
        f_str(f, "<expr>");
        return;
    }
}

// patterns
static void f_pat(F *f, Node *n) {
    if (!n) return;
    switch (n->kind) {
    case ND_PAT_WILD:
        f_str(f, "_");
        return;
    case ND_PAT_BIND:
        f_str(f, sym_str(n->u.name));
        return;
    case ND_PAT_LIT:
        f_expr(f, n->u.expr1, 0);
        return;
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(n->u.elems); i++) {
            if (i) f_str(f, " | ");
            f_pat(f, n->u.elems[i]);
        }
        return;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(n->u.pat_var.segs); i++) {
            if (i) f_str(f, ".");
            f_str(f, sym_str(n->u.pat_var.segs[i]));
        }
        if (n->u.pat_var.form == 1) {
            f_str(f, "(");
            for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++) {
                if (i) f_str(f, ", ");
                f_pat(f, n->u.pat_var.pats[i]);
            }
            f_str(f, ")");
        } else if (n->u.pat_var.form == 2) {
            // the binder shorthand: bare PatBind names ride pats
            // (fnames/fpats are empty here — printing from either
            // would emit `S.V {  }` and drop every binding)
            f_str(f, " { ");
            for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++) {
                if (i) f_str(f, ", ");
                f_str(f, sym_str(n->u.pat_var.pats[i]->u.name));
            }
            f_str(f, " }");
        }
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(n->u.pat_struct.segs); i++) {
            if (i) f_str(f, ".");
            f_str(f, sym_str(n->u.pat_struct.segs[i]));
        }
        f_str(f, " { ");
        for (usize i = 0; i < ALEN(n->u.pat_struct.fpats); i++) {
            if (i) f_str(f, ", ");
            f_fmt(f, "%s: ", sym_str(n->u.pat_struct.fnames[i]));
            f_pat(f, n->u.pat_struct.fpats[i]);
        }
        f_str(f, " }");
        return;
    default:
        f_str(f, "<pat>");
        return;
    }
}

// ---- statements ------------------------------------------------------------------------

static bool block_inline_ok(Node *b);

// can this control expression print on one line inside a block
// tail? while/loop have no inline shape at all; if/match fold
// exactly when their arm blocks do (mirrors the f_expr inline
// paths, so a one-line context never embeds a multi-line shape).
static bool ctrl_inline_ok(Node *n) {
    if (!n) return true;
    switch (n->kind) {
    case ND_WHILE:
    case ND_LOOP:
        return false;
    case ND_IF:
        if (!block_inline_ok(n->u.if_.then_blk)) return false;
        if (n->u.if_.else_blk) {
            if (n->u.if_.else_blk->kind == ND_IF)
                return ctrl_inline_ok(n->u.if_.else_blk);
            return block_inline_ok(n->u.if_.else_blk);
        }
        return true;
    case ND_MATCH:
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *ab = n->u.match_.arms[i]->u.arm.body;
            if (ab->kind == ND_BLOCK) {
                if (!block_inline_ok(ab)) return false;
            } else if (!ctrl_inline_ok(ab)) {
                return false;
            }
        }
        return true;
    default:
        return true;
    }
}

// can this block print on one line? The inline statement forms are
// let/assign/expr-stmt/return/defer/break/continue; the multi-line
// control statements (while/loop/if/match) have no inline shape.
// The TAIL is checked too: a trailing control statement parses as
// the block's unit-typed tail expression (blocks are expressions),
// and printing it through the inline path would emit `<expr>`.
static bool block_inline_ok(Node *b) {
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
        NodeKind k = b->u.block.stmts[i]->kind;
        if (k == ND_WHILE || k == ND_LOOP || k == ND_IF || k == ND_MATCH
            || k == ND_FOR)
            return false;
    }
    if (!ctrl_inline_ok(b->u.block.tail)) return false;
    return true;
}

static void f_block_inline(F *f, Node *b) {
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
        if (i) f_str(f, " ");
        f_stmt_inline(f, b->u.block.stmts[i]);
    }
    if (b->u.block.tail) {
        if (ALEN(b->u.block.stmts)) f_str(f, " ");
        f_expr(f, b->u.block.tail, 0);
    }
}

// ---- W.R2: the short-block single-line law --------------------------------------------
//
// A statement-position if/while/loop/match whose block holds
// EXACTLY ONE simple statement (no nested block, no control
// statement, no tail) prints on one line when the whole line
// (indent included) fits 60 columns; two statements always
// expand. Mirrors fmt/lib.rho's short_block_ok family exactly —
// the plugin leg byte-compares the two formatters.

static bool short_block_ok(Node *b) {
    if (ALEN(b->u.block.stmts) != 1 || b->u.block.tail) return false;
    NodeKind k = b->u.block.stmts[0]->kind;
    return k == ND_LET || k == ND_ASSIGN || k == ND_EXPR_STMT
           || k == ND_RETURN || k == ND_DEFER || k == ND_BREAK
           || k == ND_CONTINUE;
}

static bool short_if_ok(Node *n) {
    if (!short_block_ok(n->u.if_.then_blk)) return false;
    if (n->u.if_.else_blk) {
        if (n->u.if_.else_blk->kind == ND_IF)
            return short_if_ok(n->u.if_.else_blk);
        return short_block_ok(n->u.if_.else_blk);
    }
    return true;
}

static bool short_match_ok(Node *n) {
    for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
        Node *ab = n->u.match_.arms[i]->u.arm.body;
        if (ab->kind == ND_BLOCK && !short_block_ok(ab)) return false;
    }
    return true;
}

static void f_if_oneline(F *f, Node *n) {
    f_str(f, "if ");
    f_expr(f, n->u.if_.cond, 1);
    f_str(f, " { ");
    f_block_inline(f, n->u.if_.then_blk);
    f_str(f, " }");
    if (n->u.if_.else_blk) {
        f_str(f, " else ");
        if (n->u.if_.else_blk->kind == ND_IF) {
            f_if_oneline(f, n->u.if_.else_blk);
        } else {
            f_str(f, "{ ");
            f_block_inline(f, n->u.if_.else_blk);
            f_str(f, " }");
        }
    }
}

static void f_loop_oneline(F *f, Node *n) {
    if (n->u.loop_.label.id)
        f_fmt(f, "%s: ", sym_str(n->u.loop_.label));
    if (n->kind == ND_WHILE) {
        f_str(f, "while ");
        f_expr(f, n->u.loop_.cond, 1);
    } else {
        f_str(f, "loop");
    }
    f_str(f, " { ");
    f_block_inline(f, n->u.loop_.body);
    f_str(f, " }");
}

static void f_for_oneline(F *f, Node *n) {
    if (n->u.for_.label.id)
        f_fmt(f, "%s: ", sym_str(n->u.for_.label));
    f_fmt(f, "for %s in ", sym_str(n->u.for_.var));
    f_expr(f, n->u.for_.iter, 1);
    if (n->u.for_.hi) {
        f_str(f, "..");
        f_expr(f, n->u.for_.hi, 1);
    }
    f_str(f, " { ");
    f_block_inline(f, n->u.for_.body);
    f_str(f, " }");
}

// W.R7: a statement-led arm body renders WITHOUT its ';' — the
// arm's comma is the terminator (one delimiter law)
static void f_arm_stmt(F *f, Node *n) {
    switch (n->kind) {
    case ND_RETURN:
        f_str(f, "return");
        if (n->u.expr1) {
            f_str(f, " ");
            f_expr(f, n->u.expr1, 0);
        }
        return;
    case ND_DEFER:
        f_str(f, "defer ");
        f_expr(f, n->u.expr1, 0);
        return;
    case ND_BREAK:
    case ND_CONTINUE:
        f_str(f, n->kind == ND_BREAK ? "break" : "continue");
        if (n->u.label.id)
            f_fmt(f, " %s", sym_str(n->u.label));
        return;
    default:
        return;
    }
}

static bool arm_body_is_stmt(Node *b) {
    return b->kind == ND_RETURN || b->kind == ND_DEFER
           || b->kind == ND_BREAK || b->kind == ND_CONTINUE;
}

static void f_arm_body(F *f, Node *b, bool inline_form) {
    if (b->kind == ND_BLOCK) {
        if (inline_form) {
            f_str(f, "{ ");
            f_block_inline(f, b);
            f_str(f, " }");
        } else {
            f_expr(f, b, 0);
        }
    } else if (arm_body_is_stmt(b)) {
        f_arm_stmt(f, b);
    } else {
        f_expr(f, b, 0);
    }
}

static void f_match_oneline(F *f, Node *n) {
    f_str(f, "match ");
    f_expr(f, n->u.match_.scrutinee, 1);
    f_str(f, " { ");
    for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
        if (i) f_str(f, " ");
        Node *a = n->u.match_.arms[i];
        f_pat(f, a->u.arm.pat);
        if (a->u.arm.guard) {
            f_str(f, " if ");
            f_expr(f, a->u.arm.guard, 0);
        }
        f_str(f, " => ");
        f_arm_body(f, a->u.arm.body, true);
        f_str(f, ",");
    }
    f_str(f, " }");
}

#define SHORT_LINE_COLS 60

// render the one-line candidate into a scratch builder and count
// its bytes — the 60-column law measures before committing
static usize stmt_oneline_len(Node *n, F *f) {
    F s = { NULL, 0, 0, f->comments, 0, f->text, NULL };
    if (n->kind == ND_IF) f_if_oneline(&s, n);
    else if (n->kind == ND_WHILE || n->kind == ND_LOOP)
        f_loop_oneline(&s, n);
    else if (n->kind == ND_FOR) f_for_oneline(&s, n);
    else f_match_oneline(&s, n);
    usize n_bytes = s.len;
    free(s.buf);
    return n_bytes;
}

static bool stmt_folds_oneline(Node *n, F *f, int depth) {
    bool ok;
    switch (n->kind) {
    case ND_IF: ok = short_if_ok(n); break;
    case ND_WHILE:
    case ND_LOOP: ok = short_block_ok(n->u.loop_.body); break;
    case ND_FOR: ok = short_block_ok(n->u.for_.body); break;
    case ND_MATCH: ok = short_match_ok(n); break;
    default: return false;
    }
    if (!ok) return false;
    return stmt_oneline_len(n, f) + (usize)(depth * 2)
               <= (usize)SHORT_LINE_COLS;
}


static void f_stmt_inline(F *f, Node *n) {
    switch (n->kind) {
    case ND_LET:
        f_str(f, "let ");
        if (n->u.let_.is_mut) f_str(f, "mut ");
        f_fmt(f, "%s", sym_str(n->u.let_.name));
        if (n->u.let_.ty) {
            f_str(f, ": ");
            f_ty(f, n->u.let_.ty);
        }
        f_str(f, " = ");
        f_expr(f, n->u.let_.init, 0);
        f_str(f, ";");
        return;
    case ND_ASSIGN: {
        f_expr(f, n->u.assign.lhs, 11);
        if (n->u.assign.plain) f_str(f, " = ");
        else f_fmt(f, " %s= ", binop_str(n->u.assign.op));
        f_expr(f, n->u.assign.rhs, 0);
        f_str(f, ";");
        return;
    }
    case ND_EXPR_STMT:
        f_expr(f, n->u.expr1, 0);
        f_str(f, ";");
        return;
    case ND_RETURN:
        if (n->u.expr1) {
            f_str(f, "return ");
            f_expr(f, n->u.expr1, 0);
        } else {
            f_str(f, "return");
        }
        f_str(f, ";");
        return;
    case ND_DEFER:
        f_str(f, "defer ");
        f_stmt_inline(f, n->u.expr1);
        return;
    case ND_BREAK:
        f_str(f, "break");
        if (n->u.label.id) f_fmt(f, " %s", sym_str(n->u.label));
        f_str(f, ";");
        return;
    case ND_CONTINUE:
        f_str(f, "continue");
        if (n->u.label.id) f_fmt(f, " %s", sym_str(n->u.label));
        f_str(f, ";");
        return;
    default:
        f_expr(f, n, 0);
        f_str(f, ";");
        return;
    }
}

// a multi-line block: statements one per line, the tail on its own
// line without a semicolon
static void f_block(F *f, Node *b, int depth) {
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
        Node *st = b->u.block.stmts[i];
        f_leading(f, span_line(f, st->span), depth + 1);
        f_indent(f, depth + 1);
        f_stmt(f, st, depth + 1);
        f_on_line(f, node_end_line(f, st));
        f_str(f, "\n");
    }
    if (b->u.block.tail) {
        Node *t = b->u.block.tail;
        f_leading(f, span_line(f, t->span), depth + 1);
        f_indent(f, depth + 1);
        if (t->kind == ND_MATCH || t->kind == ND_IF
            || t->kind == ND_WHILE || t->kind == ND_LOOP)
            f_stmt(f, t, depth + 1);
        else
            f_expr(f, t, 0);
        f_on_line(f, node_end_line(f, t));
        f_str(f, "\n");
    }
}

static void f_stmt(F *f, Node *n, int depth) {
    switch (n->kind) {
    case ND_LET:
    case ND_ASSIGN:
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
    case ND_BREAK:
    case ND_CONTINUE:
        f_stmt_inline(f, n);
        return;
    case ND_IF: {
        // W.R2: a short then/else folds onto one line when it fits
        if (stmt_folds_oneline(n, f, depth)) {
            f_if_oneline(f, n);
            return;
        }
        // statement-if: multi-line arms; else-if chains fold
        f_str(f, "if ");
        f_expr(f, n->u.if_.cond, 1);
        f_str(f, " {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n->u.if_.then_blk, depth);
        f_indent(f, depth);
        if (n->u.if_.else_blk) {
            if (n->u.if_.else_blk->kind == ND_IF) {
                f_str(f, "} else ");
                f_stmt(f, n->u.if_.else_blk, depth);
                return;
            }
            f_str(f, "} else {");
            f_on_line(f, span_line(f, n->u.if_.else_blk->span));
            f_str(f, "\n");
            f_block(f, n->u.if_.else_blk, depth);
            f_indent(f, depth);
        }
        f_str(f, "}");
        return;
    }
    case ND_WHILE:
    case ND_LOOP: {
        if (stmt_folds_oneline(n, f, depth)) {
            f_loop_oneline(f, n);
            return;
        }
        if (n->u.loop_.label.id)
            f_fmt(f, "%s: ", sym_str(n->u.loop_.label));
        if (n->kind == ND_WHILE) {
            f_str(f, "while ");
            f_expr(f, n->u.loop_.cond, 1);
        } else {
            f_str(f, "loop");
        }
        f_str(f, " {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n->u.loop_.body, depth);
        f_indent(f, depth);
        f_str(f, "}");
        return;
    }
    case ND_FOR: {
        // W.R6: the surface keeps `for`; emission only ever sees the
        // checker's desugared while
        if (stmt_folds_oneline(n, f, depth)) {
            f_for_oneline(f, n);
            return;
        }
        if (n->u.for_.label.id)
            f_fmt(f, "%s: ", sym_str(n->u.for_.label));
        f_fmt(f, "for %s in ", sym_str(n->u.for_.var));
        f_expr(f, n->u.for_.iter, 1);
        if (n->u.for_.hi) {
            f_str(f, "..");
            f_expr(f, n->u.for_.hi, 1);
        }
        f_str(f, " {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n->u.for_.body, depth);
        f_indent(f, depth);
        f_str(f, "}");
        return;
    }
    case ND_BLOCK: {
        // W.R2: a short bare block folds with its terminator
        // (the +3 budget covers the `};` versus the control `}`)
        if (short_block_ok(n)) {
            F s = { NULL, 0, 0, f->comments, 0, f->text, NULL };
            f_block_inline(&s, n);
            bool fits = s.len + (usize)(depth * 2)
                            <= (usize)(SHORT_LINE_COLS + 3);
            free(s.buf);
            if (fits) {
                f_str(f, "{ ");
                f_block_inline(f, n);
                f_str(f, " };");
                return;
            }
        }
        // a statement-position bare block that cannot fold onto one
        // line: the braces own their lines exactly like a loop body
        // (f_stmt has no other shape for it, and f_expr would bounce
        // straight back here through its own not-inline path). The
        // trailing `;` terminates the statement — the parser cannot
        // know the block ends without it.
        f_str(f, "{");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n, depth);
        f_indent(f, depth);
        f_str(f, "};");
        return;
    }
    case ND_MATCH: {
        if (stmt_folds_oneline(n, f, depth)) {
            f_match_oneline(f, n);
            return;
        }
        f_str(f, "match ");
        f_expr(f, n->u.match_.scrutinee, 1);
        f_str(f, " {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *a = n->u.match_.arms[i];
            f_leading(f, span_line(f, a->span), depth + 1);
            f_indent(f, depth + 1);
            f_pat(f, a->u.arm.pat);
            if (a->u.arm.guard) {
                f_str(f, " if ");
                f_expr(f, a->u.arm.guard, 0);
            }
            f_str(f, " => ");
            if (a->u.arm.body->kind == ND_BLOCK
                && (ALEN(a->u.arm.body->u.block.stmts) > 1
                    || a->u.arm.body->u.block.tail)) {
                f_str(f, "{\n");
                f_block(f, a->u.arm.body, depth + 1);
                f_indent(f, depth + 1);
                f_str(f, "},");
            } else if (a->u.arm.body->kind == ND_BLOCK) {
                // a single-statement arm keeps braces inline
                f_str(f, "{ ");
                f_block_inline(f, a->u.arm.body);
                f_str(f, " },");
            } else if (arm_body_is_stmt(a->u.arm.body)) {
                f_arm_stmt(f, a->u.arm.body);
                f_str(f, ",");
            } else {
                f_expr(f, a->u.arm.body, 0);
                f_str(f, ",");
            }
            f_on_line(f, node_end_line(f, a));
            f_str(f, "\n");
        }
        f_indent(f, depth);
        f_str(f, "}");
        return;
    }
    default:
        f_expr(f, n, 0);
        f_str(f, ";");
        return;
    }
}

// ---- declarations ----------------------------------------------------------------------

// `bare`: inside an impl — the member prints without the owner
// prefix (the impl carries the target; `fn T.m` there would
// re-parse as a struct method and change the meaning)
static void f_fn_decl_bare(F *f, Node *n, int depth, bool bare);

static void f_fn_decl(F *f, Node *n, int depth) {
    f_fn_decl_bare(f, n, depth, false);
}

static void f_fn_decl_bare(F *f, Node *n, int depth, bool bare) {
    f_indent(f, depth);
    if (n->pub) f_str(f, "pub ");
    f_str(f, "fn ");
    if (n->u.fn.owner.id && !bare)
        f_fmt(f, "%s.", sym_str(n->u.fn.owner));
    f_str(f, sym_str(n->u.fn.name));
    f_gparams(f, n->u.fn.gparams);
    f_params(f, n->u.fn.params);
    if (n->u.fn.ret) {
        f_str(f, " -> ");
        f_ty(f, n->u.fn.ret);
    }
    f_str(f, " {");
    f_on_line(f, span_line(f, n->span));
    f_str(f, "\n");
    f_block(f, n->u.fn.body, depth);
    f_indent(f, depth);
    f_str(f, "}");
    f_on_line(f, node_end_line(f, n));
    f_str(f, "\n");
}

char *fmt_parsed_file(ParsedFile *pf, const char *norm_text) {
    F f;
    memset(&f, 0, sizeof f);
    f.comments = pf->comments;
    f.text = norm_text;
    u32 prev_end = 0;
    for (usize i = 0; i < ALEN(pf->decls); i++) {
        Node *d = pf->decls[i];
        f_leading(&f, span_line(&f, d->span) > 0 ? span_line(&f, d->span) - 1 : 0, 0);
        (void)prev_end;
        switch (d->kind) {
        case ND_FN:
            f_fn_decl(&f, d, 0);
            break;
        case ND_STRUCT: {
            u32 field_line = span_line(&f, d->span) + 1;
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "struct ");
            f_str(&f, sym_str(d->u.struct_.name));
            f_gparams(&f, d->u.struct_.gparams);
            f_str(&f, " {");
            f_on_line(&f, span_line(&f, d->span));
            f_str(&f, "\n");
            u32 last_field_line = d->end_line
                                   ? d->end_line - 1
                                   : field_line;
            for (usize k = 0; k < ALEN(d->u.struct_.fields); k++) {
                Field *fd = &d->u.struct_.fields[k];
                u32 fl = field_line;
                // a stamped field carries its real source line —
                // comments (and blank lines) between fields hold
                // their places; unstamped fields (synthesized by
                // the checker) keep the consecutive-line model
                if (fd->span.off || fd->span.len)
                    fl = span_line(&f, fd->span);
                if (fl > last_field_line) fl = 0;   // never claim past
                f_leading(&f, fl, 1);
                f_indent(&f, 1);
                f_fmt(&f, "%s: ", sym_str(fd->name));
                f_ty(&f, fd->ty);
                f_str(&f, ",");
                // fields carry no nodes: comments on the field's own
                // line ride it; a one-line struct claims none
                f_on_line(&f, fl);
                f_str(&f, "\n");
                field_line++;
            }
            f_str(&f, "}");
            f_on_line(&f, d->end_line);
            f_str(&f, "\n");
            break;
        }
        case ND_ENUM: {
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "enum ");
            f_str(&f, sym_str(d->u.enum_.name));
            f_gparams(&f, d->u.enum_.gparams);
            f_str(&f, " {\n");
            u32 variant_line = span_line(&f, d->span) + 1;
            for (usize k = 0; k < ALEN(d->u.enum_.variants); k++) {
                VariantDef *v = &d->u.enum_.variants[k];
                u32 vl = variant_line;
                if (v->span.off || v->span.len)
                    vl = span_line(&f, v->span);
                f_leading(&f, vl, 1);
                variant_line = vl + 1;
                f_indent(&f, 1);
                f_str(&f, sym_str(v->name));
                if (v->form == 1) {
                    f_str(&f, "(");
                    for (usize t = 0; t < ALEN(v->tuple_tys); t++) {
                        if (t) f_str(&f, ", ");
                        f_ty(&f, v->tuple_tys[t]);
                    }
                    f_str(&f, ")");
                } else if (v->form == 2) {
                    f_str(&f, " { ");
                    for (usize t = 0; t < ALEN(v->fields); t++) {
                        if (t) f_str(&f, ", ");
                        f_fmt(&f, "%s: ", sym_str(v->fields[t].name));
                        f_ty(&f, v->fields[t].ty);
                    }
                    f_str(&f, " }");
                }
                f_str(&f, ",\n");
            }
            f_str(&f, "}\n");
            break;
        }
        case ND_TRAIT: {
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "trait ");
            f_str(&f, sym_str(d->u.trait_.name));
            f_str(&f, " {\n");
            for (usize k = 0; k < ALEN(d->u.trait_.members); k++) {
                Node *m = d->u.trait_.members[k];
                f_leading(&f, span_line(&f, m->span), 1);
                f_indent(&f, 1);
                f_str(&f, "fn ");
                f_str(&f, sym_str(m->u.fn.name));
                f_params(&f, m->u.fn.params);
                if (m->u.fn.ret) {
                    f_str(&f, " -> ");
                    f_ty(&f, m->u.fn.ret);
                }
                if (m->u.fn.body) {
                    f_str(&f, " ");
                    f_expr(&f, m->u.fn.body, 0);
                }
                f_str(&f, ",\n");
            }
            f_str(&f, "}\n");
            break;
        }
        case ND_IMPL: {
            f_indent(&f, 0);
            f_str(&f, "impl");
            f_gparams(&f, d->u.impl_.gparams);
            f_str(&f, " ");
            for (usize k = 0; k < ALEN(d->u.impl_.trait_path->u.path.segs); k++) {
                if (k) f_str(&f, ".");
                f_str(&f, sym_str(d->u.impl_.trait_path->u.path.segs[k]));
            }
            f_str(&f, " for ");
            f_str(&f, sym_str(d->u.impl_.target));
            if (ALEN(d->u.impl_.targs)) {
                f_str(&f, "[");
                for (usize k = 0; k < ALEN(d->u.impl_.targs); k++) {
                    if (k) f_str(&f, ", ");
                    f_str(&f, sym_str(d->u.impl_.targs[k]));
                }
                f_str(&f, "]");
            }
            f_str(&f, " {\n");
            for (usize k = 0; k < ALEN(d->u.impl_.methods); k++)
                f_fn_decl_bare(&f, d->u.impl_.methods[k], 1, true);
            f_str(&f, "}\n");
            break;
        }
        case ND_CONST:
        case ND_STATIC:
        case ND_EXTERN: {
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            if (d->kind == ND_CONST) f_str(&f, "const ");
            else if (d->kind == ND_STATIC) f_str(&f, "static mut ");
            else f_str(&f, "extern ");
            if (d->u.konst.ext_mod) {
                // W.R10: the two-segment form keeps its strings raw
                f_fmt(&f, "\"%s\" \"", d->u.konst.ext_mod);
                f_str(&f, sym_str(d->u.konst.name));
                f_str(&f, "\" ");
            } else {
                f_str(&f, sym_str(d->u.konst.name));
            }
            if (d->u.konst.ty) {
                f_str(&f, ": ");
                f_ty(&f, d->u.konst.ty);
            }
            if (d->u.konst.init) {
                f_str(&f, " = ");
                f_expr(&f, d->u.konst.init, 0);
            }
            f_str(&f, ";\n");
            break;
        }
        case ND_USE: {
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "use ");
            for (usize k = 0; k < ALEN(d->u.use_.segs); k++) {
                if (k) f_str(&f, ".");
                f_str(&f, sym_str(d->u.use_.segs[k]));
            }
            if (d->u.use_.star) f_str(&f, ".*");
            if (d->u.use_.as.id) f_fmt(&f, " as %s", sym_str(d->u.use_.as));
            f_str(&f, ";\n");
            break;
        }
        case ND_TEST: {
            f_indent(&f, 0);
            f_fmt(&f, "test \"%.*s\" {\n", (int)d->u.test_.len,
                  d->u.test_.name);
            f_block(&f, d->u.test_.body, 0);
            f_str(&f, "}\n");
            break;
        }
        default:
            break;
        }
        prev_end = d->end_line;
    }
    // any comments past the last decl
    while (f.next_comment < ALEN(f.comments)) {
        f_comment(&f, &f.comments[f.next_comment]);
        f_str(&f, "\n");
        f.next_comment++;
    }
    return f.buf;
}
