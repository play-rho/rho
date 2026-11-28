// lex.c — the lexical layer implementation.

#include "lex.h"
#include "diag.h"

#include <math.h>

// ---- token names -----------------------------------------------------

static const char *const TOKEN_NAMES[] = {
    "eof",
    "int", "float", "string",
    "true", "false",
    "ident",
    "fn", "let", "mut", "const", "static", "extern", "struct", "enum",
    "trait", "impl", "for", "dyn", "test", "use", "pub", "as", "type",
    "where",
    "if", "else", "while", "loop", "match", "return", "defer",
    "become",
    "break", "continue", "panic", "make", "null", "Self", "weak",
    "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize",
    "f32", "f64", "bool", "string",
    "(", ")", "{", "}", "[", "]",
    ",", ";", ":", ".", "..", "...", "..=",
    "->", "=>",
    "+", "-", "*", "/", "%",
    "&", "|", "^", "~", "!",
    "<<", ">>",
    "<", ">", "<=", ">=", "==", "!=",
    "=",
    "+=", "-=", "*=", "/=", "%=",
    "&=", "|=", "^=", "<<=", ">>=",
    "&&", "||",
    "?",
    "#[",
    "v128",
    "label",
};

const char *tok_str(TokenKind k) {
    usize n = sizeof TOKEN_NAMES / sizeof TOKEN_NAMES[0];
    return (usize)k < n ? TOKEN_NAMES[k] : "?";
}

// ---- keywords ----------------------------------------------------------

typedef struct {
    const char *kw;
    TokenKind kind;
} KwEntry;

static const KwEntry KEYWORDS[] = {
    { "fn", T_FN }, { "let", T_LET }, { "mut", T_MUT },
    { "const", T_CONST }, { "static", T_STATIC }, { "extern", T_EXTERN },
    { "struct", T_STRUCT }, { "enum", T_ENUM }, { "trait", T_TRAIT },
    { "impl", T_IMPL }, { "for", T_FOR }, { "dyn", T_DYN },
    { "test", T_TEST }, { "use", T_USE }, { "pub", T_PUB }, { "as", T_AS },
    { "type", T_TYPE }, { "where", T_WHERE },
    { "if", T_IF }, { "else", T_ELSE }, { "while", T_WHILE },
    { "loop", T_LOOP }, { "match", T_MATCH }, { "return", T_RETURN },
    { "defer", T_DEFER }, { "become", T_BECOME },
    { "break", T_BREAK }, { "continue", T_CONTINUE },
    { "panic", T_PANIC }, { "make", T_MAKE }, { "null", T_NULL },
    { "Self", T_SELFTY }, { "weak", T_WEAK },
    { "true", T_TRUE }, { "false", T_FALSE },
    { "i8", T_I8 }, { "i16", T_I16 }, { "i32", T_I32 }, { "i64", T_I64 },
    { "u8", T_U8 }, { "u16", T_U16 }, { "u32", T_U32 }, { "u64", T_U64 },
    { "usize", T_USIZE }, { "f32", T_F32 }, { "f64", T_F64 },
    { "bool", T_BOOLTY }, { "string", T_STRINGTY },
    { "v128", T_V128TY },
};

static TokenKind kw_lookup(const char *s, usize n) {
    for (usize i = 0; i < sizeof KEYWORDS / sizeof KEYWORDS[0]; i++)
        if (strlen(KEYWORDS[i].kw) == n && memcmp(KEYWORDS[i].kw, s, n) == 0)
            return KEYWORDS[i].kind;
    return T_IDENT;
}

// ---- normalization -------------------------------------------------------

static bool utf8_valid(const char *s, usize n);

char *lex_normalize(const char *src) {
    usize n = strlen(src);
    if (!utf8_valid(src, n)) return NULL;   // diagnostic recorded inside
    char *out = arena_alloc(g_ar, n + 1, 1);
    usize o = 0;
    for (usize i = 0; i < n; i++) {
        if (src[i] == '\r' && i + 1 < n && src[i + 1] == '\n') continue;  // drop \r
        out[o++] = src[i];
    }
    out[o] = 0;
    return out;
}

// Validate UTF-8 (overlongs, surrogates, >U+10FFFF rejected); record
// the diagnostic at the first bad byte.
static bool utf8_valid(const char *s, usize n) {
    usize i = 0;
    while (i < n) {
        u8 c = (u8)s[i];
        if (c < 0x80) { i++; continue; }
        usize len; u32 cp;
        if ((c & 0xE0) == 0xC0) { len = 2; cp = c & 0x1F; }
        else if ((c & 0xF0) == 0xE0) { len = 3; cp = c & 0x0F; }
        else if ((c & 0xF8) == 0xF0) { len = 4; cp = c & 0x07; }
        else goto bad;
        if (i + len > n) goto bad;
        for (usize k = 1; k < len; k++) {
            u8 cc = (u8)s[i + k];
            if ((cc & 0xC0) != 0x80) goto bad;
            cp = (cp << 6) | (cc & 0x3F);
        }
        bool overlong = (len == 2 && cp < 0x80) || (len == 3 && cp < 0x800)
                        || (len == 4 && cp < 0x10000);
        if (overlong || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) goto bad;
        i += len;
        continue;
    bad:
        diag_err((Span){ .file = NULL, .off = 0, .len = 0 },
                 "source is not valid UTF-8 (byte offset %zu)", i);
        return false;
    }
    return true;
}

// ---- the lexer -------------------------------------------------------------

typedef struct {
    const char *src;
    usize pos, n;
    const char *fname;
    u32 line;
    Token *toks;
    Comment *comments;
    bool ok;
} Lx;

static char peek(Lx *lx, usize k) {
    return lx->pos + k < lx->n ? lx->src[lx->pos + k] : '\0';
}

static char adv(Lx *lx) {
    char c = lx->src[lx->pos++];
    if (c == '\n') lx->line++;
    return c;
}

static Span span_of(Lx *lx, usize start) {
    Span sp = { .file = lx->fname, .off = (u32)start,
                .len = (u32)(lx->pos - start) };
    return sp;
}

static void push_tok(Lx *lx, TokenKind kind, usize start) {
    Token t;
    memset(&t, 0, sizeof t);
    t.kind = kind;
    t.span = span_of(lx, start);
    APUSH(lx->toks, t);
}

static bool is_ident_start(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; }
static bool is_ident_char(char c)  { return is_ident_start(c) || (c >= '0' && c <= '9'); }
static bool is_dec(char c)   { return c >= '0' && c <= '9'; }
static bool is_hex(char c)   { return is_dec(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }

// Underscores are legal strictly BETWEEN same-base digits.
// `base` classifies digits; returns the digit value or -1.
static int digit_of(char c, int base) {
    int v = -1;
    if (c >= '0' && c <= '9') v = c - '0';
    else if (c >= 'a' && c <= 'f') v = c - 'a' + 10;
    else if (c >= 'A' && c <= 'F') v = c - 'A' + 10;
    if (v >= base) return -1;
    return v;
}

#define LEX_ERR(lx, start, ...)                                              \
    do {                                                                     \
        (lx)->ok = false;                                                    \
        diag_err((Span){ .file = (lx)->fname, .off = (u32)(start),           \
                         .len = (u32)((lx)->pos - (start)) },                \
                 __VA_ARGS__);                                               \
    } while (0)

// Consume digits of `base` enforcing the underscore rule; accumulates
// the u64 value with overflow tracking. Requires ≥1 digit.
static bool consume_digits(Lx *lx, int base, u64 *val, bool *overflow,
                           usize start) {
    u64 v = 0;
    bool any = false;
    *overflow = false;
    for (;;) {
        char c = peek(lx, 0);
        if (c == '_') {
            // legal only between two digits of this base
            if (!any || digit_of(peek(lx, 1), base) < 0) {
                adv(lx);
                LEX_ERR(lx, start, "misplaced '_' in number literal");
                if (digit_of(peek(lx, 0), base) >= 0) adv(lx);
                continue;
            }
            adv(lx);
            continue;
        }
        int d = digit_of(c, base);
        if (d < 0) break;
        any = true;
        if (v > (UINT64_MAX - (u64)d) / (u64)base) *overflow = true;
        v = v * (u64)base + (u64)d;
        adv(lx);
    }
    *val = v;
    return any;
}

// CUT 11c: an optional width suffix on an integer literal (`0usize`,
// `0x1Fi64`, `0b101u8`) — the run after the digits must be empty or
// exactly one of the nine width names; anything else keeps the same
// malformed-number refusal as before. The suffix rides *suff (an INT
// token carries it in t->ident, which it has no other use for;
// SYM_NONE = unsuffixed). The float tail calls with suff == NULL —
// floats take no suffix (`1.5f64` stays malformed).
static const char *const INT_SUFFIXES[] = {
    "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize",
};

static void finish_number(Lx *lx, usize start, Sym *suff) {
    if (suff) *suff = SYM_NONE;
    // a number immediately followed by an identifier character is
    // malformed unless the whole run is a width suffix
    char nx = peek(lx, 0);
    if (!is_ident_char(nx)) return;
    usize rstart = lx->pos;
    while (is_ident_char(peek(lx, 0))) adv(lx);
    usize rlen = lx->pos - rstart;
    if (suff) {
        for (usize i = 0;
             i < sizeof INT_SUFFIXES / sizeof *INT_SUFFIXES; i++) {
            if (rlen == strlen(INT_SUFFIXES[i])
                && strncmp(lx->src + rstart, INT_SUFFIXES[i], rlen) == 0) {
                *suff = intern(INT_SUFFIXES[i]);
                return;
            }
        }
        // CUT 11c law 8: the run names a suffix that does not exist
        LEX_ERR(lx, start, "unknown integer suffix '%.*s'",
                (int)rlen, lx->src + rstart);
        return;
    }
    LEX_ERR(lx, start, "malformed number literal");
}

static void lex_number(Lx *lx) {
    usize start = lx->pos;
    u64 v = 0;
    bool overflow = false;

    // 0x/0X and 0b/0B both open the prefixed bases (self's lexer
    // always took the case pair; boot refused the uppercase forms —
    // a standing parity gap closed with 11c's base-preservation law)
    if (peek(lx, 0) == '0' && (peek(lx, 1) == 'x' || peek(lx, 1) == 'X'
                                || peek(lx, 1) == 'b' || peek(lx, 1) == 'B')) {
        int base = (peek(lx, 1) == 'x' || peek(lx, 1) == 'X') ? 16 : 2;
        adv(lx); adv(lx);
        if (!consume_digits(lx, base, &v, &overflow, start)) {
            LEX_ERR(lx, start, base == 16 ? "malformed hex literal"
                                         : "malformed binary literal");
            return;
        }
        Sym suff = SYM_NONE;
        finish_number(lx, start, &suff);
        if (overflow) {
            LEX_ERR(lx, start, "integer literal out of range");
            return;
        }
        Token t;
        memset(&t, 0, sizeof t);
        t.kind = T_INT;
        t.span = span_of(lx, start);
        t.ival = v;
        t.ident = suff;   // CUT 11c: the width suffix, SYM_NONE if bare
        APUSH(lx->toks, t);
        return;
    }

    consume_digits(lx, 10, &v, &overflow, start);

    // float?  digits '.' digit  |  digits exponent
    bool is_float = false;
    if (peek(lx, 0) == '.' && is_dec(peek(lx, 1))) {
        is_float = true;
        adv(lx);   // '.'
        consume_digits(lx, 10, &v, &overflow, start);   // value irrelevant; reuse
    }
    if (!is_float && (peek(lx, 0) == 'e' || peek(lx, 0) == 'E')) {
        char c1 = peek(lx, 1);
        if (is_dec(c1) || ((c1 == '+' || c1 == '-') && is_dec(peek(lx, 2)))) {
            is_float = true;
        }
    }

    if (!is_float) {
        Sym suff = SYM_NONE;
        finish_number(lx, start, &suff);
        if (overflow) {
            LEX_ERR(lx, start, "integer literal out of range");
            return;
        }
        Token t;
        memset(&t, 0, sizeof t);
        t.kind = T_INT;
        t.span = span_of(lx, start);
        t.ival = v;
        t.ident = suff;   // CUT 11c: the width suffix, SYM_NONE if bare
        APUSH(lx->toks, t);
        return;
    }

    // exponent part (the mantissa ends here: the underflow check
    // below must not count exponent digits — "0e1" is a zero
    // literal, not an underflow, per spec §2)
    usize mant_end = lx->pos;
    if (peek(lx, 0) == 'e' || peek(lx, 0) == 'E') {
        adv(lx);
        if (peek(lx, 0) == '+' || peek(lx, 0) == '-') adv(lx);
        if (!consume_digits(lx, 10, &v, &overflow, start)) {
            LEX_ERR(lx, start, "malformed exponent");
            return;
        }
    }
    finish_number(lx, start, NULL);

    // value: strip underscores, strtod. A literal longer than the
    // buffer is a named refusal, never a silently truncated value.
    char buf[128];
    usize bl = 0;
    for (usize i = start; i < lx->pos; i++) {
        if (lx->src[i] == '_') continue;
        if (bl + 1 >= sizeof buf) {
            LEX_ERR(lx, start, "float literal too long");
            return;
        }
        buf[bl++] = lx->src[i];
    }
    buf[bl] = 0;
    double val = strtod(buf, NULL);

    bool mantissa_nonzero = false;
    for (usize i = start; i < mant_end; i++)
        if (is_dec(lx->src[i]) && lx->src[i] != '0') mantissa_nonzero = true;

    if (!isfinite(val) || (val == 0.0 && mantissa_nonzero)) {
        LEX_ERR(lx, start, "float literal out of range");
        return;
    }
    Token t;
    memset(&t, 0, sizeof t);
    t.kind = T_FLOAT;
    t.span = span_of(lx, start);
    t.fval = val;
    APUSH(lx->toks, t);
}

// ---- strings -----------------------------------------------------------

static void emit_string(Lx *lx, usize start, u8 *bytes, bool triple) {
    Token t;
    memset(&t, 0, sizeof t);
    t.kind = T_STRING;
    t.span = span_of(lx, start);
    // defect 103: the decoded bytes NUL-terminate — sval crosses
    // into C-string contexts (extern module names, the import
    // table) and strlen ran into the arena's uninitialized tail
    // (zero pages stand alone, recycled malloc chunks under load
    // carry string-literal garbage — the fork-load flake since
    // v0.2.2)
    u8 z = 0;
    APUSH(bytes, z);
    t.slen = ALEN(bytes) - 1;
    t.sval = t.slen ? (const char *)bytes : "";
    t.triple = triple;
    APUSH(lx->toks, t);
}

static void encode_utf8(u8 **out, u32 cp) {
    if (cp < 0x80) {
        u8 b = (u8)cp; APUSH(*out, b);
    } else if (cp < 0x800) {
        u8 b1 = (u8)(0xC0 | (cp >> 6)); APUSH(*out, b1);
        u8 b2 = (u8)(0x80 | (cp & 0x3F)); APUSH(*out, b2);
    } else if (cp < 0x10000) {
        u8 b1 = (u8)(0xE0 | (cp >> 12)); APUSH(*out, b1);
        u8 b2 = (u8)(0x80 | ((cp >> 6) & 0x3F)); APUSH(*out, b2);
        u8 b3 = (u8)(0x80 | (cp & 0x3F)); APUSH(*out, b3);
    } else {
        u8 b1 = (u8)(0xF0 | (cp >> 18)); APUSH(*out, b1);
        u8 b2 = (u8)(0x80 | ((cp >> 12) & 0x3F)); APUSH(*out, b2);
        u8 b3 = (u8)(0x80 | ((cp >> 6) & 0x3F)); APUSH(*out, b3);
        u8 b4 = (u8)(0x80 | (cp & 0x3F)); APUSH(*out, b4);
    }
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static void lex_string(Lx *lx) {
    usize start = lx->pos;

    // triple-quoted: verbatim to the first subsequent """
    if (peek(lx, 1) == '"' && peek(lx, 2) == '"') {
        adv(lx); adv(lx); adv(lx);
        usize content = lx->pos;
        for (;;) {
            if (lx->pos >= lx->n) {
                lx->pos = lx->n;
                LEX_ERR(lx, start, "unterminated triple-quoted string literal");
                return;
            }
            if (peek(lx, 0) == '"' && peek(lx, 1) == '"' && peek(lx, 2) == '"') {
                u8 *bytes = NULL;
                for (usize i = content; i < lx->pos; i++) {
                    u8 b = (u8)lx->src[i];
                    APUSH(bytes, b);
                }
                adv(lx); adv(lx); adv(lx);
                emit_string(lx, start, bytes, true);
                return;
            }
            adv(lx);
        }
    }

    adv(lx);   // opening quote
    u8 *bytes = NULL;
    for (;;) {
        char c = peek(lx, 0);
        if (c == '"') {
            adv(lx);
            emit_string(lx, start, bytes, false);
            return;
        }
        if (c == '\n' || c == '\0') {
            if (c == '\n') {
                LEX_ERR(lx, start, "raw newline in single-line string literal");
            } else {
                LEX_ERR(lx, start, "unterminated string literal");
            }
            return;   // recovery: re-lex from the next line
        }
        if (c == '\\') {
            usize esc_start = lx->pos;
            adv(lx);
            char e = adv(lx);
            switch (e) {
            case 'n': { u8 b = '\n'; APUSH(bytes, b); break; }
            case 'r': { u8 b = '\r'; APUSH(bytes, b); break; }
            case 't': { u8 b = '\t'; APUSH(bytes, b); break; }
            case '\\': { u8 b = '\\'; APUSH(bytes, b); break; }
            case '0': { u8 b = 0; APUSH(bytes, b); break; }
            case '"': { u8 b = '"'; APUSH(bytes, b); break; }
            case 'x': {
                int h1 = hex_val(peek(lx, 0)), h2 = hex_val(peek(lx, 1));
                if (h1 < 0 || h2 < 0) {
                    if (is_hex(peek(lx, 0))) adv(lx);
                    if (is_hex(peek(lx, 0))) adv(lx);
                    LEX_ERR(lx, esc_start, "malformed \\x escape");
                } else {
                    adv(lx); adv(lx);
                    u8 b = (u8)(h1 * 16 + h2);
                    APUSH(bytes, b);
                }
                break;
            }
            case 'u': {
                if (peek(lx, 0) != '{') {
                    LEX_ERR(lx, esc_start, "malformed \\u escape");
                    break;
                }
                adv(lx);   // '{'
                u32 cp = 0;
                bool any = false, bad = false;
                while (is_hex(peek(lx, 0))) {
                    any = true;
                    if (cp <= 0x10FFFF) cp = cp * 16 + (u32)hex_val(adv(lx));
                    else { bad = true; adv(lx); }
                }
                if (peek(lx, 0) != '}' || !any) bad = true;
                else adv(lx);
                if (bad || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
                    LEX_ERR(lx, esc_start,
                             any ? "invalid code point in \\u escape"
                                 : "malformed \\u escape");
                    break;
                }
                encode_utf8(&bytes, cp);
                break;
            }
            default: {
                char msg[64];
                if (e >= 0x20 && e < 0x7f)
                    snprintf(msg, sizeof msg, "unknown escape '\\%c' in string literal", e);
                else
                    snprintf(msg, sizeof msg, "unknown escape (byte 0x%02X) in string literal", (u8)e);
                lx->ok = false;
                diag_err(span_of(lx, esc_start), "%s", msg);
                break;
            }
            }
            continue;
        }
        u8 b = (u8)adv(lx);
        APUSH(bytes, b);
    }
}

// ---- operators -------------------------------------------------------------

static const char *const OPS3[] = { "<<=", ">>=", "...", "..=" };
static const char *const OPS2[] = {
    "..", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "->", "=>",
};

static bool lex_op(Lx *lx) {
    // W.0.4.0 §31: the attribute opener lexes as ONE two-byte
    // token — '#[' (T_ATTR); a '#' not followed by '[' is not an
    // attribute and falls through to the stray-character refusal
    // below (the seat is closed: repr(C) is the only 0.4.0
    // attribute, and the parser names the surface on any miss)
    if (peek(lx, 0) == '#' && peek(lx, 1) == '[') {
        usize start = lx->pos;
        adv(lx); adv(lx);
        push_tok(lx, T_ATTR, start);
        return true;
    }
    for (usize i = 0; i < sizeof OPS3 / sizeof OPS3[0]; i++) {
        if (memcmp(lx->src + lx->pos, OPS3[i], 3) == 0) {
            usize start = lx->pos;
            adv(lx); adv(lx); adv(lx);
            TokenKind k = i == 0 ? T_SHLEQ : i == 1 ? T_SHREQ
                           : i == 2 ? T_ELLIPSIS : T_DOTDOTEQ;
            push_tok(lx, k, start);
            return true;
        }
    }
    for (usize i = 0; i < sizeof OPS2 / sizeof OPS2[0]; i++) {
        if (memcmp(lx->src + lx->pos, OPS2[i], 2) == 0) {
            usize start = lx->pos;
            adv(lx); adv(lx);
            TokenKind k;
            switch (OPS2[i][0]) {
            case '.': k = T_DOTDOT; break;
            case '<': k = OPS2[i][1] == '<' ? T_SHL : T_LE; break;
            case '>': k = OPS2[i][1] == '>' ? T_SHR : T_GE; break;
            case '=': k = OPS2[i][1] == '>' ? T_FATARROW : T_EQEQ; break;
            case '!': k = T_NE; break;
            case '&': k = OPS2[i][1] == '&' ? T_AMPAMP : (OPS2[i][1] == '=' ? T_ANDEQ : T_AMP); break;
            case '|': k = OPS2[i][1] == '|' ? T_PIPEPIPE : (OPS2[i][1] == '=' ? T_OREQ : T_PIPE); break;
            case '+': k = T_PLUSEQ; break;
            case '-': k = OPS2[i][1] == '=' ? T_MINUSEQ : T_ARROW; break;
            case '*': k = T_STAREQ; break;
            case '/': k = T_SLASHEQ; break;
            case '%': k = T_MODEQ; break;
            case '^': k = T_XOREQ; break;
            default: k = T_EOF; break;
            }
            push_tok(lx, k, start);
            return true;
        }
    }
    char c = peek(lx, 0);
    TokenKind k;
    switch (c) {
    case '(': k = T_LP; break;     case ')': k = T_RP; break;
    case '{': k = T_LBRACE; break; case '}': k = T_RBRACE; break;
    case '[': k = T_LBRACK; break; case ']': k = T_RBRACK; break;
    case ',': k = T_COMMA; break;  case ';': k = T_SEMI; break;
    case ':': k = T_COLON; break;  case '.': k = T_DOT; break;
    case '+': k = T_PLUS; break;   case '-': k = T_MINUS; break;
    case '*': k = T_STAR; break;   case '/': k = T_SLASH; break;
    case '%': k = T_PERCENT; break;
    case '&': k = T_AMP; break;    case '|': k = T_PIPE; break;
    case '^': k = T_CARET; break;  case '~': k = T_TILDE; break;
    case '!': k = T_BANG; break;
    case '<': k = T_LT; break;     case '>': k = T_GT; break;
    case '=': k = T_EQ; break;
    case '?': k = T_QUESTION; break;
    default: return false;
    }
    usize start = lx->pos;
    adv(lx);
    push_tok(lx, k, start);
    return true;
}

// ---- driver -------------------------------------------------------------------

bool lex(const char *fname, const char *text, Token **toks,
         Comment **comments) {
    Lx lx;
    memset(&lx, 0, sizeof lx);
    lx.src = text;
    lx.n = strlen(text);
    lx.fname = fname;
    lx.line = 1;
    lx.ok = true;
    *toks = NULL;
    if (comments) *comments = NULL;

    for (;;) {
        // whitespace
        char c = peek(&lx, 0);
        if (c == ' ' || c == '\t' || c == '\n') {
            adv(&lx);
            continue;
        }
        if (c == '\0') {
            push_tok(&lx, T_EOF, lx.pos);
            break;
        }
        // comments — side-table, never tokens
        if (c == '/' && peek(&lx, 1) == '/') {
            usize off = lx.pos;
            u32 line = lx.line;
            adv(&lx); adv(&lx);
            while (peek(&lx, 0) != '\n' && peek(&lx, 0) != '\0') adv(&lx);
            if (comments) {
                Comment cm = { .line = line, .off = (u32)off,
                               .len = (u32)(lx.pos - off) };
                APUSH(*comments, cm);
            }
            continue;
        }
        // W.R8: block comments — nested, side-table like line
        // comments; '/' followed by '*' is impossible as a token
        // sequence today (a slash never begins a token), so the
        // addition is A1-clean
        if (c == '/' && peek(&lx, 1) == '*') {
            usize off = lx.pos;
            u32 line = lx.line;
            adv(&lx); adv(&lx);
            int depth = 1;
            while (depth > 0) {
                char d = peek(&lx, 0);
                if (d == '\0') {
                    lx.ok = false;
                    diag_err(span_of(&lx, off),
                             "unterminated block comment");
                    push_tok(&lx, T_EOF, lx.pos);
                    break;
                }
                if (d == '/' && peek(&lx, 1) == '*') {
                    depth++;
                    adv(&lx); adv(&lx);
                } else if (d == '*' && peek(&lx, 1) == '/') {
                    depth--;
                    adv(&lx); adv(&lx);
                } else {
                    adv(&lx);
                }
            }
            if (comments) {
                Comment cm = { .line = line, .off = (u32)off,
                               .len = (u32)(lx.pos - off) };
                APUSH(*comments, cm);
            }
            continue;
        }
        usize start = lx.pos;
        if (is_ident_start(c)) {
            while (is_ident_char(peek(&lx, 0))) adv(&lx);
            usize len = lx.pos - start;
            TokenKind kind = kw_lookup(lx.src + start, len);
            Token t;
            memset(&t, 0, sizeof t);
            t.kind = kind;
            t.span = span_of(&lx, start);
            if (kind == T_IDENT) t.ident = intern_n(lx.src + start, len);
            APUSH(lx.toks, t);
            continue;
        }
        if (is_dec(c)) {
            lex_number(&lx);
            continue;
        }
        if (c == '"') {
            lex_string(&lx);
            continue;
        }
        // B3 (W.R19): the label sigil — an apostrophe followed by an
        // identifier is a loop label ('outer:). rho has no character
        // literal (syntax §5), so the apostrophe owns the label
        // namespace; anything else after it is the stray refusal.
        if (c == '\'') {
            usize lstart = lx.pos + 1;
            adv(&lx);
            if (!is_ident_start(peek(&lx, 0))) {
                lx.ok = false;
                diag_err(span_of(&lx, start),
                         "an apostrophe begins a loop label ('outer:)");
                continue;
            }
            while (is_ident_char(peek(&lx, 0))) adv(&lx);
            Token t;
            memset(&t, 0, sizeof t);
            t.kind = T_LABEL;
            t.span = span_of(&lx, start);
            t.ident = intern_n(lx.src + lstart, lx.pos - lstart);
            APUSH(lx.toks, t);
            continue;
        }
        if (lex_op(&lx)) continue;

        // stray character
        lx.ok = false;
        adv(&lx);
        if ((u8)c >= 0x80) {
            usize len = 1;
            while (((u8)peek(&lx, 0) & 0xC0) == 0x80) { adv(&lx); len++; }
            diag_err(span_of(&lx, start), "stray character '%.*s'",
                     (int)len, lx.src + start);
        } else if (c >= ' ' && c < 0x7f) {
            diag_err(span_of(&lx, start), "stray character '%c'", c);
        } else {
            diag_err(span_of(&lx, start), "stray character (byte 0x%02X)", (u8)c);
        }
    }
    *toks = lx.toks;
    return lx.ok;
}
