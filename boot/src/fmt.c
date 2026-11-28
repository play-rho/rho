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
    int sdepth;          // W.R14: the depth of the statement under
                         // print — an if/match/block EXPRESSION
                         // breaks at its enclosing statement's
                         // depth, not depth 0
} F;

static void f_expr(F *f, Node *n, int parent_prec);
static void f_pat(F *f, Node *n);
static void f_ty(F *f, Ty *t);
static void f_stmt_inline(F *f, Node *n);
static void f_arm_stmt(F *f, Node *n);
static bool arm_body_is_stmt(Node *b);
static void f_stmt(F *f, Node *n, int depth);
static void f_block(F *f, Node *b, int depth);

// the 1-based line of a byte offset in the normalized text.
// The old form rescanned the text from its start on EVERY span
// lookup — O(text) per node over O(nodes) spans, the fmt
// superlinearity the ledger measured at tree scale (0.94s on
// the 321K par.rho; the standalone tail named at the 2026-11-04
// re-measure). The index: the newline offsets built once (lazily
// on the first lookup), binary-searched per span — O(n log n)
// whole, byte-identical output (the fixpoint law holds).
static u32 *nl_off;
static u32 nl_n;
static const char *nl_text;   // the index's owner (one text at a
                              // time — the fmt verb walks many
                              // files per process; a text change
                              // rebuilds whole)

static void nl_build(const char *text) {
    u32 cap = 64, n = 0;
    free(nl_off);
    nl_off = malloc(cap * sizeof(u32));
    for (u32 i = 0; text[i]; i++) {
        if (text[i] == '\n') {
            if (n == cap) {
                cap *= 2;
                nl_off = realloc(nl_off, cap * sizeof(u32));
            }
            nl_off[n++] = i;
        }
    }
    nl_n = n;
    nl_text = text;
}

static u32 line_of(const char *text, u32 off) {
    if (text != nl_text) nl_build(text);
    // line = 1 + the count of newlines strictly before off
    u32 lo = 0, hi = nl_n;
    while (lo < hi) {
        u32 mid = lo + (hi - lo) / 2;
        if (nl_off[mid] < off) lo = mid + 1;
        else hi = mid;
    }
    return 1 + lo;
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
        else if (c < 32 || c == 0x7f)
            // a control byte never rides verbatim (the cut-5
            // fixpoint pass put a raw 0x7f into battery_elf_dyn)
            // — \xHH keeps the source printable; self's
            // f_string_lit twin, byte for byte
            f_fmt(f, "\\x%02x", c);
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
    case TY_V128: f_str(f, "v128"); return;
    case TY_VARIAD: f_str(f, "..."); return;   // D2-LNX cut 5
    case TY_UNIT: f_str(f, "()"); return;
    case TY_SELF: f_str(f, "Self"); return;
    case TY_PAREN:
        // W.R19 B2: the authored grouping prints back (§8)
        f_str(f, "(");
        f_ty(f, t->u.elem);
        f_str(f, ")");
        return;
    case TY_SLICE:
        f_str(f, "[]");
        f_ty(f, t->u.elem);
        return;
    case TY_TUPLE: {
        // W.0.2.3b: the 1-tuple keeps its trailing comma (the only
        // distinguishing syntax — formatting §5.1b)
        f_str(f, "(");
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            if (i) f_str(f, ", ");
            f_ty(f, t->u.tuple.elems[i]);
        }
        if (ALEN(t->u.tuple.elems) == 1) f_str(f, ",");
        f_str(f, ")");
        return;
    }
    case TY_ARRAY:
        // W.0.2.3c: '[T; N]' with '; ' (formatting §5.1c)
        f_str(f, "[");
        f_ty(f, t->u.array.elem);
        f_fmt(f, "; %u]", t->u.array.n);
        return;
    case TY_WEAK:
        f_str(f, "weak[");
        f_ty(f, t->u.elem);
        f_str(f, "]");
        return;
    case TY_PTR:
        f_str(f, "ptr[");
        f_ty(f, t->u.elem);
        f_str(f, "]");
        return;
    case TY_SHARED:
        f_str(f, "Shared[");
        f_ty(f, t->u.elem);
        f_str(f, "]");
        return;
    case TY_ATOMIC:
        f_str(f, "Atomic[");
        f_ty(f, t->u.elem);
        f_str(f, "]");
        return;
        return;
    case TY_VAR:
        f_str(f, sym_str(t->u.var));
        return;
    case TY_PROJ:   // §30.3: the projection prints by its spelling
        f_str(f, sym_str(t->u.proj.base));
        f_str(f, ".");
        f_str(f, sym_str(t->u.proj.seat));
        return;
    case TY_DYN:   // §32.1: the dyn prints by its spelling — the
        // named-argument list is the only one in the language
        f_str(f, "dyn ");
        f_str(f, sym_str(t->u.dyn_.trait_));
        if (ALEN(t->u.dyn_.pins)) {
            f_str(f, "[");
            for (usize i = 0; i < ALEN(t->u.dyn_.pins); i++) {
                if (i) f_str(f, ", ");
                f_str(f, sym_str(t->u.dyn_.pins[i].name));
                f_str(f, " = ");
                f_ty(f, t->u.dyn_.pins[i].ty);
            }
            f_str(f, "]");
        }
        return;
    case TY_APP: {
        if (t->opt_q && ALEN(t->u.app.args) == 1) {
            // W.R19 B2: the authored postfix sugar prints back (§8)
            f_ty(f, t->u.app.args[0]);
            f_str(f, "?");
            return;
        }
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

static bool fmt_is_dec(char c) { return c >= '0' && c <= '9'; }

static void f_expr(F *f, Node *n, int parent_prec) {
    if (!n) return;
    switch (n->kind) {
    case ND_INT: {
        // CUT 11c law 6 + §4's principle: the BASE and the '_'
        // separators ride — only the prefix case and the hex-digit
        // case canonicalize (0Xdead_beef prints 0xDEAD_BEEF, 0xFFu8
        // round-trips). The spelling is the literal's own source
        // slice; a synthetic node (no span) falls back to the value
        // + suffix print.
        usize srclen = strlen(f->text);
        if (n->span.off + n->span.len <= srclen && n->span.len) {
            const char *sp = f->text + n->span.off;
            usize len = n->span.len;
            bool hex = len > 2 && sp[0] == '0'
                       && (sp[1] == 'x' || sp[1] == 'X');
            bool bin = len > 2 && sp[0] == '0'
                       && (sp[1] == 'b' || sp[1] == 'B');
            if (hex || bin || fmt_is_dec(sp[0])) {
                for (usize i = 0; i < len; i++) {
                    char c = sp[i];
                    if (i == 1 && (hex || bin)) {
                        f_fmt(f, "%c", hex ? 'x' : 'b');
                    } else if (hex && c >= 'a' && c <= 'f') {
                        f_fmt(f, "%c", c - 'a' + 'A');
                    } else {
                        f_fmt(f, "%c", c);
                    }
                }
                return;
            }
        }
        f_fmt(f, "%llu", (unsigned long long)n->u.lit.ival);
        if (n->u.lit.isuff.id) f_str(f, sym_str(n->u.lit.isuff));
        return;
    }
    case ND_FLOAT: {
        // W.0.2.4b: the user's spelling replays verbatim (1.5e3
        // stays 1.5e3); f_float_text remains the canonical VALUE
        // text for runtime/print, not for source rendering
        if (n->u.lit.ftext) {
            f_str(f, n->u.lit.ftext);
            return;
        }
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
        // A9/B1: the authored form — the closed bit prints `..=`
        // (the parse's textual +1 desugar used to leak `1 + 1usize`
        // into formatted source)
        f_str(f, n->u.range.closed ? "..=" : "..");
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
        // W.R19 B4: the record update's base prints authored first
        if (n->u.agg.base) {
            f_str(f, "..");
            f_expr(f, n->u.agg.base, 0);
            if (ALEN(n->u.agg.fvals)) f_str(f, ", ");
        }
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++) {
            if (i) f_str(f, ", ");
            if (n->u.agg.fnames && n->u.agg.fnames[i].id) {
                // A4: the shorthand prints exactly when the value is
                // a bare path of the field's own spelling (the
                // authored shorthand and the explicit same-named
                // form are one shape after the parse desugar)
                Node *fv = n->u.agg.fvals[i];
                if (fv && fv->kind == ND_PATH
                    && ALEN(fv->u.path.segs) == 1
                    && sym_eq(fv->u.path.segs[0], n->u.agg.fnames[i])) {
                    f_str(f, sym_str(n->u.agg.fnames[i]));
                    continue;
                }
                f_fmt(f, "%s: ", sym_str(n->u.agg.fnames[i]));
            }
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
    case ND_TUPLE: {
        // W.0.2.3b: one line, ", " separators; the 1-tuple keeps
        // its trailing comma (formatting §5.1b)
        f_str(f, "(");
        for (usize i = 0; i < ALEN(n->u.elems); i++) {
            if (i) f_str(f, ", ");
            f_expr(f, n->u.elems[i], 0);
        }
        if (ALEN(n->u.elems) == 1) f_str(f, ",");
        f_str(f, ")");
        return;
    }
    case ND_ARRAY_REP:
        // W.0.2.3c: the semicolon shape keeps itself (§5.1c)
        f_str(f, "[");
        f_expr(f, n->u.arep.val, 0);
        f_fmt(f, "; %u]", n->u.arep.n);
        return;
    case ND_TUP_IX: {
        // W.0.2.3b: chained projections parenthesize — the lexer
        // reads `0.1` as one float, so `(t.0).1` is the only form
        if (n->u.tup_ix.recv
            && n->u.tup_ix.recv->kind == ND_TUP_IX) {
            f_str(f, "(");
            f_expr(f, n->u.tup_ix.recv, 0);
            f_str(f, ")");
        } else {
            f_expr(f, n->u.tup_ix.recv, 12);
        }
        f_fmt(f, ".%u", n->u.tup_ix.idx);
        return;
    }
    case ND_WEAK_FROM:
        f_str(f, "weak.from(");
        f_expr(f, n->u.expr1, 0);
        f_str(f, ")");
        return;
    case ND_WEAK_NONE:
        f_str(f, "weak.none");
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
        // A7: the short form prints back — `|x, y| e` (bare params
        // and a single-tail body; the marker rides the node — a
        // long `fn(..) { e }` keeps its own shape)
        if (n->u.fn.short_closure) {
            f_str(f, "|");
            for (usize i = 0; i < ALEN(n->u.fn.params); i++) {
                if (i) f_str(f, ", ");
                if (n->u.fn.params[i].is_mut) f_str(f, "mut ");
                f_str(f, sym_str(n->u.fn.params[i].name));
            }
            f_str(f, "| ");
            if (n->u.fn.body && n->u.fn.body->u.block.tail)
                f_expr(f, n->u.fn.body->u.block.tail, 0);
            else {
                Node *eb2 = n->u.fn.body;
                if (eb2 && ALEN(eb2->u.block.stmts) == 0
                    && !eb2->u.block.tail) f_str(f, "()");
            }
            return;
        }
        f_str(f, "fn");
        f_params(f, n->u.fn.params);
        if (n->u.fn.ret) {
            f_str(f, " -> ");
            f_ty(f, n->u.fn.ret);
        }
        Node *b = n->u.fn.body;
        // W.R15 (spec/formatting.md §3.1): the closure body IS a
        // block — it breaks like every other block, at the
        // carrying statement's depth (sdepth); the form re-parses
        // in any expression position (blocks are expressions)
        f_str(f, " {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        int d = f->sdepth;
        f_block(f, b, d);
        f_indent(f, d);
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
        // an if EXPRESSION — W.R14 §3.1: the branches are blocks,
        // their braces own their lines; the statement shape
        // re-parses in any expression position (blocks are
        // expressions), and the fixpoint holds either way
        f_stmt(f, n, f->sdepth);
        return;
    }
    case ND_BLOCK: {
        // a bare block EXPRESSION — W.R14 §3.1: it breaks, printed
        // WITHOUT the terminating ';' (the enclosing statement
        // supplies it — f_stmt's `};` form here would double it
        // and the output would not re-parse)
        f_str(f, "{");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        // the closing aligns with the statement that carries the
        // block — the body's own printing moves sdepth, so the
        // entry depth rides a local
        int d = f->sdepth;
        f_block(f, n, d);
        f_indent(f, d);
        f_str(f, "}");
        return;
    }
    case ND_MATCH: {
        // a match EXPRESSION — W.R14 §5.2: one arm per line; the
        // statement shape carries it (braceless arm bodies stay
        // inline per §3.5)
        f_stmt(f, n, f->sdepth);
        return;
    }
    case ND_LOOP: {
        // B3 (W.R19): a loop EXPRESSION — the statement shape
        // carries it (braces own their lines; a sigil'd label rides
        // the form), and the shape re-parses in expression position
        f_stmt(f, n, f->sdepth);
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
    case ND_PAT_TUPLE: {
        // W.0.2.3b: the mut binder (let position only) prints inside
        f_str(f, "(");
        for (usize i = 0; i < ALEN(n->u.elems); i++) {
            if (i) f_str(f, ", ");
            if (n->u.elems[i]->kind == ND_PAT_BIND
                && n->u.elems[i]->pmut)
                f_str(f, "mut ");
            f_pat(f, n->u.elems[i]);
        }
        if (ALEN(n->u.elems) == 1) f_str(f, ",");
        f_str(f, ")");
        return;
    }
    default:
        f_str(f, "<pat>");
        return;
    }
}

// ---- statements ------------------------------------------------------------------------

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
        if (n->u.br.label.id)
            f_fmt(f, " %s%s", n->u.br.sigil ? "'" : "", sym_str(n->u.br.label));
        if (n->kind == ND_BREAK && n->u.br.expr) {
            f_str(f, " ");
            f_expr(f, n->u.br.expr, 0);
        }
        return;
    default:
        return;
    }
}

static bool arm_body_is_stmt(Node *b) {
    return b->kind == ND_RETURN || b->kind == ND_DEFER
           || b->kind == ND_BREAK || b->kind == ND_CONTINUE;
}



static void f_stmt_inline(F *f, Node *n) {
    switch (n->kind) {
    case ND_LET:
        f_str(f, "let ");
        if (n->u.let_.pat) {
            // W.0.2.3b: the destructuring head (mut lives inside)
            f_pat(f, n->u.let_.pat);
        } else {
            if (n->u.let_.is_mut) f_str(f, "mut ");
            f_fmt(f, "%s", sym_str(n->u.let_.name));
        }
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
        if (n->is_become) {
            f_str(f, "become ");
            f_expr(f, n->u.expr1, 0);
            f_str(f, ";");
            return;
        }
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
        if (n->u.br.label.id) f_fmt(f, " %s%s", n->u.br.sigil ? "'" : "", sym_str(n->u.br.label));
        if (n->u.br.expr) {
            f_str(f, " ");
            f_expr(f, n->u.br.expr, 0);
        }
        f_str(f, ";");
        return;
    case ND_CONTINUE:
        f_str(f, "continue");
        if (n->u.br.label.id) f_fmt(f, " %s%s", n->u.br.sigil ? "'" : "", sym_str(n->u.br.label));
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
// B1: the match is a let-else's splice shape (the miss arm is the
// synthesized refuted arm; §17's divergence law marks it)
static bool let_else_arm(Node *m) {
    return m->kind == ND_MATCH && ALEN(m->u.match_.arms) == 2
           && m->u.match_.arms[1]->u.arm.let_else;
}

// B1 (§8): the let-else's authored form — `let P = E else { B };`
// followed by the hit arm's folded continuation. The splice moved
// the statements AFTER the let INSIDE the match (both shapes: the
// statement fold and the tail fold), so this helper owns the whole
// emission: the let line at `depth`, then the continuation's
// statements (and its tail) as the enclosing block's own
static void f_let_else_stmt(F *f, Node *m, int depth) {
    f_str(f, "let ");
    f_pat(f, m->u.match_.arms[0]->u.arm.pat);
    f_str(f, " = ");
    f_expr(f, m->u.match_.scrutinee, 1);
    f_str(f, " else {");
    f_on_line(f, span_line(f, m->span));
    f_str(f, "\n");
    f_block(f, m->u.match_.arms[1]->u.arm.body, depth);
    f_indent(f, depth);
    f_str(f, "};");
    f_str(f, "\n");
    Node *cont = m->u.match_.arms[0]->u.arm.body;
    for (usize i = 0; i < ALEN(cont->u.block.stmts); i++) {
        Node *st = cont->u.block.stmts[i];
        f_leading(f, span_line(f, st->span), depth);
        f_indent(f, depth);
        bool le = let_else_arm(st);
        f_stmt(f, st, depth);
        if (!le) f_str(f, "\n");
    }
    if (cont->u.block.tail) {
        Node *ct = cont->u.block.tail;
        f_leading(f, span_line(f, ct->span), depth);
        f_indent(f, depth);
        f->sdepth = depth;
        if (let_else_arm(ct)) {
            f_stmt(f, ct, depth);
        } else if (ct->kind == ND_MATCH || ct->kind == ND_IF
            || ct->kind == ND_WHILE || ct->kind == ND_LOOP) {
            f_stmt(f, ct, depth);
            f_str(f, "\n");
        } else {
            f_expr(f, ct, 0);
            f_str(f, "\n");
        }
    }
}

// B1 (§8): the authored if-let prints back from its parse-time
// desugar (`match E { P => A, _ => B }`): the hit arm is the then
// block, the miss arm the else; an else-if chain nests bare (a
// plain ND_IF or the nested if-let's own desugared match) and
// prints `} else if …` through f_stmt; an ABSENT else is the empty
// miss block and prints nothing (an authored empty else normalizes
// away — it re-parses to the same AST either way)
static void f_if_let(F *f, Node *m, int depth) {
    Node *hit = m->u.match_.arms[0];
    Node *miss = m->u.match_.arms[1];
    f_str(f, "if let ");
    f_pat(f, hit->u.arm.pat);
    f_str(f, " = ");
    f_expr(f, m->u.match_.scrutinee, 1);
    f_str(f, " {");
    f_on_line(f, span_line(f, m->span));
    f_str(f, "\n");
    f_block(f, hit->u.arm.body, depth);
    f_indent(f, depth);
    f_str(f, "}");
    Node *mb = miss->u.arm.body;
    if (mb->kind == ND_BLOCK && !ALEN(mb->u.block.stmts)
        && !mb->u.block.tail)
        return;
    if (mb->kind != ND_BLOCK) {
        f_str(f, " else ");
        f_stmt(f, mb, depth);
        return;
    }
    f_str(f, " else {");
    f_on_line(f, span_line(f, mb->span));
    f_str(f, "\n");
    f_block(f, mb, depth);
    f_indent(f, depth);
    f_str(f, "}");
}

static void f_block(F *f, Node *b, int depth) {
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
        Node *st = b->u.block.stmts[i];
        f_leading(f, span_line(f, st->span), depth + 1);
        f_indent(f, depth + 1);
        bool le = st->kind == ND_MATCH && ALEN(st->u.match_.arms) == 2
                  && st->u.match_.arms[1]->u.arm.let_else;
        f_stmt(f, st, depth + 1);
        // W.R14: no trailing drain for statements — a comment on a
        // continuation line of a multi-line source statement leads
        // the NEXT statement (the canonical law; a trailing form
        // would move on the re-parse and break the fixpoint).
        // B1: the let-else's emission is multi-line whole (the let
        // line plus its folded continuation) and ends with its own
        // newline — the drain would add a blank line
        if (!le) f_str(f, "\n");
    }
    if (b->u.block.tail) {
        Node *t = b->u.block.tail;
        f_leading(f, span_line(f, t->span), depth + 1);
        f_indent(f, depth + 1);
        // the tail prints at this block's statement depth, so a
        // control/block EXPRESSION tail breaks where it sits
        f->sdepth = depth + 1;
        if (t->kind == ND_MATCH && ALEN(t->u.match_.arms) == 2
            && t->u.match_.arms[1]->u.arm.let_else) {
            // B1: the tail fold — the splice made this match the
            // block's tail; the helper emits the let line and the
            // folded continuation whole, trailing newline included
            f_let_else_stmt(f, t, depth + 1);
        } else {
            if (t->kind == ND_MATCH || t->kind == ND_IF
                || t->kind == ND_WHILE || t->kind == ND_LOOP)
                f_stmt(f, t, depth + 1);
            else
                f_expr(f, t, 0);
            f_str(f, "\n");
        }
    }
}

static void f_stmt(F *f, Node *n, int depth) {
    f->sdepth = depth;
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
        // W.R14 (spec/formatting.md §3): the braces own their
        // lines — no width ever decides a fold; else-if chains
        // share the closing line (§3.4)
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
        if (n->u.loop_.label.id)
            f_fmt(f, "%s%s: ", n->u.loop_.sigil ? "'" : "", sym_str(n->u.loop_.label));
        if (n->u.loop_.syn_while_let) {
            // B1 (§8): `while let P = E { A }` prints back from its
            // `loop { match E { P => A, _ => break } }` desugar —
            // the hit arm holds the authored body
            Node *mm = n->u.loop_.body->u.block.stmts[0];
            Node *hit = mm->u.match_.arms[0];
            f_str(f, "while let ");
            f_pat(f, hit->u.arm.pat);
            f_str(f, " = ");
            f_expr(f, mm->u.match_.scrutinee, 1);
            f_str(f, " {");
            f_on_line(f, span_line(f, n->span));
            f_str(f, "\n");
            f_block(f, hit->u.arm.body, depth);
            f_indent(f, depth);
            f_str(f, "}");
            return;
        }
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
        // checker's desugared while. W.R14: braces always break.
        if (n->u.for_.label.id)
            f_fmt(f, "%s%s: ", n->u.for_.sigil ? "'" : "",
                  sym_str(n->u.for_.label));
        if (n->u.for_.pat) {   // A3: the head pattern prints back
            f_str(f, "for ");
            f_pat(f, n->u.for_.pat);
            f_str(f, " in ");
        } else {
            f_fmt(f, "for %s in ", sym_str(n->u.for_.var));
        }
        f_expr(f, n->u.for_.iter, 1);
        if (n->u.for_.hi) {
            /* W.R19 A1: the closed head keeps its `..=` — the
             * silent rewrite to `..` dropped the final iteration
             * and re-parsed as a different program */
            f_str(f, n->u.for_.closed ? "..=" : "..");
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
    case ND_UNSAFE: {
        // W.R11: the window prints like the block it carries — the
        // braces own their lines (W.R14's law)
        f_str(f, "unsafe {");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n->u.expr1, depth);
        f_indent(f, depth);
        f_str(f, "}");
        return;
    }
    case ND_BLOCK: {
        // W.R14 (spec/formatting.md §3.1): a bare block expression
        // breaks — the braces own their lines; the trailing `;`
        // terminates the statement (the parser cannot know the
        // block ends without it)
        f_str(f, "{");
        f_on_line(f, span_line(f, n->span));
        f_str(f, "\n");
        f_block(f, n, depth);
        f_indent(f, depth);
        f_str(f, "};");
        return;
    }
    case ND_MATCH: {
        // B1 (§8): the authored sugar forms print back — the if-let
        // bit rides the desugared match; a let-else match reached
        // here outside f_block's walk prints its authored line and
        // its folded continuation whole (the splice moved the
        // following statements inside the hit arm)
        if (n->u.match_.syn_if_let) {
            f_if_let(f, n, depth);
            return;
        }
        if (ALEN(n->u.match_.arms) == 2
            && n->u.match_.arms[1]->u.arm.let_else) {
            f_let_else_stmt(f, n, depth);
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
            if (a->u.arm.rng_lo) {
                // B1 (§8): the authored range pattern prints back —
                // the binder and the desugar's guard are machinery;
                // a pure range head prints no `if` at all, an
                // authored `if` rides in the AND's right arm
                f_expr(f, a->u.arm.rng_lo, 0);
                f_str(f, "..=");
                f_expr(f, a->u.arm.rng_hi, 0);
                if (!a->u.arm.rng_pure) {
                    f_str(f, " if ");
                    f_expr(f, a->u.arm.guard->u.binary.r, 0);
                }
            } else {
                f_pat(f, a->u.arm.pat);
                if (a->u.arm.guard) {
                    f_str(f, " if ");
                    f_expr(f, a->u.arm.guard, 0);
                }
            }
            f_str(f, " => ");
            if (a->u.arm.body->kind == ND_BLOCK) {
                // W.R14 §3.1/§3.6: a braced arm body breaks — the
                // braces own their lines; an EMPTY one is `{}`
                if (!ALEN(a->u.arm.body->u.block.stmts)
                    && !a->u.arm.body->u.block.tail) {
                    f_str(f, "{},");
                } else {
                    f_str(f, "{\n");
                    f_block(f, a->u.arm.body, depth + 1);
                    f_indent(f, depth + 1);
                    f_str(f, "},");
                }
            } else if (arm_body_is_stmt(a->u.arm.body)) {
                f_arm_stmt(f, a->u.arm.body);
                f_str(f, ",");
            } else {
                f_expr(f, a->u.arm.body, 0);
                f_str(f, ",");
            }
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

// A1: the where clause prints back in its authored seat (after the
// return type, before the body) — same item/bound style as the
// bracket (the fixpoint re-parses both forms)
static void f_wheres(F *f, GParam *wh) {
    if (!ALEN(wh)) return;
    f_str(f, " where ");
    for (usize i = 0; i < ALEN(wh); i++) {
        if (i) f_str(f, ", ");
        f_str(f, sym_str(wh[i].name));
        f_str(f, ": ");
        for (usize b = 0; b < ALEN(wh[i].bounds); b++) {
            if (b) f_str(f, ", ");
            f_str(f, sym_str(wh[i].bounds[b]));
        }
    }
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
    f_wheres(f, n->u.fn.wheres);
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
            u32 head_line = span_line(&f, d->span);
            // §31: the attribute renders on its own line before the
            // struct (the canonical form; the fixpoint re-parses it)
            if (d->repr_c) {
                f_indent(&f, 0);
                f_str(&f, "#[repr(C)]");
                f_on_line(&f, head_line);
                f_str(&f, "\n");
                head_line++;
            }
            u32 field_line = head_line + 1;
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "struct ");
            f_str(&f, sym_str(d->u.struct_.name));
            f_gparams(&f, d->u.struct_.gparams);
            f_str(&f, " {");
            f_on_line(&f, head_line);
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
                if (fd->is_pub) f_str(&f, "pub ");   // §29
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
                        if (v->fields[t].is_pub) f_str(&f, "pub ");   // §29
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
            f_gparams(&f, d->u.trait_.gparams);
            if (ALEN(d->u.trait_.supers)) {   // A1: the supertrait set
                f_str(&f, ": ");
                for (usize s = 0; s < ALEN(d->u.trait_.supers); s++) {
                    if (s) f_str(&f, ", ");
                    f_str(&f, sym_str(d->u.trait_.supers[s]));
                }
            }
            f_str(&f, " {\n");
            for (usize k = 0; k < ALEN(d->u.trait_.members); k++) {
                Node *m = d->u.trait_.members[k];
                f_leading(&f, span_line(&f, m->span), 1);
                f_indent(&f, 1);
                if (m->kind == ND_TYPE_SEAT) {   // 2a: `type Item,`
                    f_str(&f, "type ");
                    f_str(&f, sym_str(m->u.fn.name));
                    f_str(&f, ",\n");
                    continue;
                }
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
        case ND_TYPE_SEAT: {
            // A6: the module-level alias — one line, the authored
            // form back (the fixpoint re-parses it)
            f_leading(&f, span_line(&f, d->span), 0);
            f_indent(&f, 0);
            if (d->pub) f_str(&f, "pub ");
            f_str(&f, "type ");
            f_str(&f, sym_str(d->u.fn.name));
            f_str(&f, " = ");
            f_ty(&f, d->u.fn.ret);
            f_str(&f, ";\n");
            break;
        }
        case ND_IMPL: {
            if (d->u.impl_.derived) {
                // §25: the derived impl prints as its one-line
                // derive (the desugar is one trait per node)
                f_indent(&f, 0);
                f_str(&f, "derive ");
                for (usize k = 0; k < ALEN(d->u.impl_.trait_path->u.path.segs); k++) {
                    if (k) f_str(&f, ".");
                    f_str(&f, sym_str(d->u.impl_.trait_path->u.path.segs[k]));
                }
                f_str(&f, " for ");
                f_str(&f, sym_str(d->u.impl_.target));
                f_str(&f, ";\n");
                break;
            }
            f_indent(&f, 0);
            f_str(&f, "impl");
            f_gparams(&f, d->u.impl_.gparams);
            f_str(&f, " ");
            for (usize k = 0; k < ALEN(d->u.impl_.trait_path->u.path.segs); k++) {
                if (k) f_str(&f, ".");
                f_str(&f, sym_str(d->u.impl_.trait_path->u.path.segs[k]));
            }
            // W.0.2.3i: the trait's own type args
            if (ALEN(d->u.impl_.trait_targs)) {
                f_str(&f, "[");
                for (usize k = 0; k < ALEN(d->u.impl_.trait_targs); k++) {
                    if (k) f_str(&f, ", ");
                    f_ty(&f, d->u.impl_.trait_targs[k]);
                }
                f_str(&f, "]");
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
            // A8: the where clause on impls (the fn seat's own
            // rendering — two bounded parameters cannot share one
            // bracket)
            f_wheres(&f, d->u.impl_.wheres);
            f_str(&f, " {\n");
            for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                Node *m = d->u.impl_.methods[k];
                if (m->kind == ND_TYPE_SEAT) {   // 2a: `type Item = i32;`
                    f_leading(&f, span_line(&f, m->span), 1);
                    f_indent(&f, 1);
                    f_str(&f, "type ");
                    f_str(&f, sym_str(m->u.fn.name));
                    f_str(&f, " = ");
                    f_ty(&f, m->u.fn.ret);
                    f_str(&f, ";\n");
                    continue;
                }
                f_fn_decl_bare(&f, m, 1, true);
            }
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
            f_str(&f, "test ");
            // the name rides the escaped literal (a raw print broke
            // the output's reparse for any name carrying a quote,
            // a backslash, or a control byte — self's TestDecl
            // twin, byte for byte, triple replay included)
            f_string_lit(&f, d->u.test_.name, d->u.test_.len,
                         d->u.test_.triple);
            f_str(&f, " {\n");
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
