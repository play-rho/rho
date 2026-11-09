// lextest.c — the token battery (B1.1) and diagnostic battery (B1.2).

#include "selftest.h"
#include "lex.h"
#include "diag.h"

// Run the lexer over normalized text; returns ok flag.
static bool lexit(const char *src, Token **toks, Comment **cms) {
    char *norm = lex_normalize(src);
    T_CHECK(norm != NULL);
    if (!norm) return false;
    return lex("t.rho", norm, toks, cms);
}

// Expect the token kinds in order (T_EOF appended automatically).
static bool expect_kinds(Token *toks, const TokenKind *want, usize n) {
    if (ALEN(toks) != n + 1) {
        t_ok(false, "token count %zu, want %zu", ALEN(toks), n + 1);
        return false;
    }
    for (usize i = 0; i < n; i++) {
        if (toks[i].kind != want[i]) {
            t_ok(false, "token %zu is %s, want %s", i,
                 tok_str(toks[i].kind), tok_str(want[i]));
            return false;
        }
    }
    if (toks[n].kind != T_EOF) {
        t_ok(false, "last token is %s, want eof", tok_str(toks[n].kind));
        return false;
    }
    return true;
}

#define KINDS(...) \
    expect_kinds(toks, (TokenKind[]){__VA_ARGS__}, \
                 sizeof((TokenKind[]){__VA_ARGS__}) / sizeof(TokenKind))

static bool with_diag(const char *src, const char *want_sub) {
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    Token *toks = NULL;
    bool ok = lexit(src, &toks, NULL);
    bool hit = strstr(cap, want_sub) != NULL;
    t_ok(!ok, "expected a diagnostic for [%s], lexer said ok", src);
    t_ok(hit, "diagnostic [%s] missing substring [%s]; got:\n%s", cap,
         want_sub, cap);
    return !ok && hit;
}

// ---- B1.1: the happy battery ---------------------------------------------

static void keywords(void) {
    Token *toks = NULL;
    T_CHECK(lexit("fn let mut const static extern struct enum trait impl "
                  "for dyn test use pub as if else while loop match return "
                  "defer break continue panic make null Self weak", &toks, NULL));
    KINDS(T_FN, T_LET, T_MUT, T_CONST, T_STATIC, T_EXTERN, T_STRUCT, T_ENUM,
          T_TRAIT, T_IMPL, T_FOR, T_DYN, T_TEST, T_USE, T_PUB, T_AS,
          T_IF, T_ELSE, T_WHILE, T_LOOP, T_MATCH, T_RETURN, T_DEFER,
          T_BREAK, T_CONTINUE, T_PANIC, T_MAKE, T_NULL, T_SELFTY, T_WEAK);
}

static void type_keywords(void) {
    Token *toks = NULL;
    T_CHECK(lexit("i8 i16 i32 i64 u8 u16 u32 u64 usize f32 f64 bool string "
                  "true false", &toks, NULL));
    KINDS(T_I8, T_I16, T_I32, T_I64, T_U8, T_U16, T_U32, T_U64, T_USIZE,
          T_F32, T_F64, T_BOOLTY, T_STRINGTY, T_TRUE, T_FALSE);
}

static void idents(void) {
    Token *toks = NULL;
    T_CHECK(lexit("foo _bar x9 __prelude_thing", &toks, NULL));
    KINDS(T_IDENT, T_IDENT, T_IDENT, T_IDENT);
    t_eq_str(sym_str(toks[0].ident), "foo");
    t_eq_str(sym_str(toks[3].ident), "__prelude_thing");
}

static void ints(void) {
    Token *toks = NULL;
    T_CHECK(lexit("0 42 1_000 0x1F 0xff 0b1010 18446744073709551615", &toks, NULL));
    KINDS(T_INT, T_INT, T_INT, T_INT, T_INT, T_INT, T_INT);
    t_eq_i64((i64)toks[0].ival, 0);
    t_eq_i64((i64)toks[1].ival, 42);
    t_eq_i64((i64)toks[2].ival, 1000);
    t_eq_i64((i64)toks[3].ival, 0x1F);
    t_eq_i64((i64)toks[4].ival, 255);
    t_eq_i64((i64)toks[5].ival, 10);
    t_eq_i64((i64)toks[6].ival, (i64)-1);   // u64 max as i64
    toks = NULL;
    // 0X/0B ride with 0x/0b (W.FMT-BASE: fmt canonicalizes the
    // prefix case, so both spellings must lex — the self lexer
    // always took the pair; this closes boot's parity gap)
    T_CHECK(lexit("0X1F 0B101 0Xffu8 0B1_0i16", &toks, NULL));
    KINDS(T_INT, T_INT, T_INT, T_INT);
    t_eq_i64((i64)toks[0].ival, 0x1F);
    t_eq_i64((i64)toks[1].ival, 5);
    t_eq_i64((i64)toks[2].ival, 255);
    t_eq_str(sym_str(toks[2].ident), "u8");
    t_eq_i64((i64)toks[3].ival, 0b10);
    t_eq_str(sym_str(toks[3].ident), "i16");
}

static void floats(void) {
    Token *toks = NULL;
    T_CHECK(lexit("1.5 0.0 1e5 2E+8 1.5e-3 1_0.5 3.0e0", &toks, NULL));
    KINDS(T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT);
    t_ok(toks[0].fval == 1.5, "1.5");
    t_ok(toks[2].fval == 100000.0, "1e5");
    t_ok(toks[3].fval == 2e8, "2E+8");
    t_ok(toks[4].fval == 1.5e-3, "1.5e-3");
    t_ok(toks[5].fval == 10.5, "1_0.5");
    toks = NULL;
    // a zero MANTISSA never underflows: exponent digits must not
    // feed the range check (spec §2 — "from a nonzero literal");
    // "0e1" is the literal 0.0
    T_CHECK(lexit("0e1 0.0e5 0e0 0e-1 0.000e999", &toks, NULL));
    KINDS(T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT, T_FLOAT);
    for (usize i = 0; i < ALEN(toks); i++)
        t_ok(toks[i].fval == 0.0, "zero literal %u", (unsigned)i);
}

// strtod is the value law; pin the rounded BITS, not == against
// itself (a double literal on both sides would be tautological)
static u64 fbits(double d) {
    u64 b;
    memcpy(&b, &d, 8);
    return b;
}

static void float_rounding_anchors(void) {
    struct { const char *lit; u64 bits; } anchors[] = {
        { "0.1", 0x3FB999999999999AULL },
        { "2.675", 0x4005666666666666ULL },
        { "1e-3", 0x3F50624DD2F1A9FCULL },
        // the min subnormal window: ties round to even (down)
        { "2.5e-324", 0x0000000000000001ULL },
        { "5e-324", 0x0000000000000001ULL },
        { "2.6e-324", 0x0000000000000001ULL },
        // the subnormal/normal boundary, one ulp apart
        { "2.2250738585072011e-308", 0x000FFFFFFFFFFFFFULL },
        { "2.2250738585072013e-308", 0x0010000000000000ULL },
        { "2.2250738585072014e-308", 0x0010000000000000ULL },
        { "1.7976931348623157e308", 0x7FEFFFFFFFFFFFFFULL },
        { "8.98846567431158e307", 0x7FE0000000000000ULL },
        // 2^53+1 rounds to 2^53: the integer-exactness boundary
        { "9007199254740993.0", 0x4340000000000000ULL },
        // an exact half-way tie at the last bit, round-half-even
        { "0.500000000000000166533453693773481063544750213623046875",
          0x3FE0000000000002ULL },
    };
    for (usize i = 0; i < sizeof anchors / sizeof anchors[0]; i++) {
        Token *toks = NULL;
        T_CHECK(lexit(anchors[i].lit, &toks, NULL));
        if (!toks) continue;
        KINDS(T_FLOAT);
        t_eq_i64((i64)fbits(toks[0].fval), (i64)anchors[i].bits);
    }
}

static void not_floats(void) {
    // "1." and ".5" are not float literals
    Token *toks = NULL;
    T_CHECK(lexit("1.", &toks, NULL));
    KINDS(T_INT, T_DOT);
    toks = NULL;
    T_CHECK(lexit(".5", &toks, NULL));
    KINDS(T_DOT, T_INT);
    toks = NULL;
    T_CHECK(lexit("1..5", &toks, NULL));
    KINDS(T_INT, T_DOTDOT, T_INT);
}

static void strings(void) {
    Token *toks = NULL;
    T_CHECK(lexit("\"\" \"a\\nb\" \"\\t\\r\\\\\\0\\\"\" \"\\x41\\x00\" \"\\u{41}\\u{1F600}\"",
                  &toks, NULL));
    KINDS(T_STRING, T_STRING, T_STRING, T_STRING, T_STRING);
    t_eq_i64((i64)toks[0].slen, 0);
    T_CHECK(toks[1].slen == 3 && toks[1].sval[0] == 'a' && toks[1].sval[1] == '\n');
    T_CHECK(toks[2].slen == 5 && memcmp(toks[2].sval, "\t\r\\\0\"", 5) == 0);
    T_CHECK(toks[3].slen == 2 && toks[3].sval[0] == 'A' && toks[3].sval[1] == 0);
    // A + U+1F600 (4 bytes)
    T_CHECK(toks[4].slen == 5 && toks[4].sval[0] == 'A'
            && (u8)toks[4].sval[1] == 0xF0 && (u8)toks[4].sval[2] == 0x9F
            && (u8)toks[4].sval[3] == 0x98 && (u8)toks[4].sval[4] == 0x80);
}

static void triple_strings(void) {
    Token *toks = NULL;
    // newline after opening included; content verbatim; closes mid-line
    T_CHECK(lexit("\"\"\"\nline1\t\"x\" \"\"\nline2 \"\"\" + tail", &toks, NULL));
    KINDS(T_STRING, T_PLUS, T_IDENT);
    T_CHECK(toks[0].triple);
    T_CHECK(toks[0].slen == 20);
    T_CHECK(memcmp(toks[0].sval, "\nline1\t\"x\" \"\"\nline2 ", 20) == 0);
    // fully empty triple string
    toks = NULL;
    T_CHECK(lexit("\"\"\"\"\"\"", &toks, NULL));   // """ then "" then """
    // "first subsequent" rule: content is empty here, closing is the last 3
    T_CHECK(ALEN(toks) == 2 && toks[0].kind == T_STRING && toks[0].slen == 0);
}

static void operators(void) {
    Token *toks = NULL;
    T_CHECK(lexit("( ) { } [ ] , ; : . .. ... -> => + - * / % & | ^ ~ "
                  "< > ! << >> < <= > >= == != = "
                  "+= -= *= /= %= &= |= ^= <<= >>= && || ?", &toks, NULL));
    KINDS(T_LP, T_RP, T_LBRACE, T_RBRACE, T_LBRACK, T_RBRACK,
          T_COMMA, T_SEMI, T_COLON, T_DOT, T_DOTDOT, T_ELLIPSIS,
          T_ARROW, T_FATARROW,
          T_PLUS, T_MINUS, T_STAR, T_SLASH, T_PERCENT,
          T_AMP, T_PIPE, T_CARET, T_TILDE,
          T_LT, T_GT, T_BANG, T_SHL, T_SHR, T_LT, T_LE, T_GT, T_GE, T_EQEQ,
          T_NE, T_EQ,
          T_PLUSEQ, T_MINUSEQ, T_STAREQ, T_SLASHEQ, T_MODEQ,
          T_ANDEQ, T_OREQ, T_XOREQ, T_SHLEQ, T_SHREQ,
          T_AMPAMP, T_PIPEPIPE, T_QUESTION);
}

static void qmark_postfix_and_labels(void) {
    Token *toks = NULL;
    T_CHECK(lexit("?i32 outer: loop", &toks, NULL));
    KINDS(T_QUESTION, T_I32, T_IDENT, T_COLON, T_LOOP);
}

// W.0.4.0 §31: the attribute opener lexes as ONE two-byte token;
// a '#' alone is not an attribute (the stray-character refusal)
static void attr_opener(void) {
    Token *toks = NULL;
    T_CHECK(lexit("#[repr", &toks, NULL));
    KINDS(T_ATTR, T_IDENT);
    t_ok(toks[0].span.len == 2, "attr span %u, want 2", toks[0].span.len);
    t_ok(strcmp(tok_str(toks[0].kind), "#[") == 0, "attr name");
}

static void comments_side_table(void) {
    Token *toks = NULL;
    Comment *cms = NULL;
    T_CHECK(lexit("x // first\ny // second one\n\nz", &toks, &cms));
    KINDS(T_IDENT, T_IDENT, T_IDENT);   // comments never form tokens
    t_eq_i64((i64)ALEN(cms), 2);
    t_eq_i64((i64)cms[0].line, 1);
    t_eq_i64((i64)cms[1].line, 2);
    t_ok(cms[0].len == 8, "comment 0 len %u, want 8", cms[0].len);
}

static void block_comments_side_table(void) {
    // W.R8: nested block comments — one side-table entry, spanning
    // lines, stamped at its starting line; the tokens around it are
    // unaffected and the internal newlines count toward later lines
    Token *toks = NULL;
    Comment *cms = NULL;
    T_CHECK(lexit("a /* one /* two */ one */ b\n// x\nc", &toks, &cms));
    KINDS(T_IDENT, T_IDENT, T_IDENT);
    t_eq_i64((i64)ALEN(cms), 2);
    t_eq_i64((i64)cms[0].line, 1);
    // "/* one /* two */ one */" is 23 bytes
    t_ok(cms[0].len == 23, "block len %u, want 23", cms[0].len);
    t_eq_i64((i64)cms[1].line, 2);
    toks = NULL;
    cms = NULL;
    T_CHECK(lexit("a /* span\nspan\n*/ b", &toks, &cms));
    KINDS(T_IDENT, T_IDENT);
    t_eq_i64((i64)ALEN(cms), 1);
    t_eq_i64((i64)cms[0].line, 1);
    t_ok(cms[0].len == 15, "multi-line len %u, want 15", cms[0].len);
    // unterminated refuses
    toks = NULL;
    cms = NULL;
    T_CHECK(!lexit("a /* open\n", &toks, &cms));
}

static void spans_are_bytes(void) {
    Token *toks = NULL;
    T_CHECK(lexit("let x", &toks, NULL));
    t_eq_i64((i64)toks[0].span.off, 0);
    t_eq_i64((i64)toks[0].span.len, 3);
    t_eq_i64((i64)toks[1].span.off, 4);
    t_eq_i64((i64)toks[1].span.len, 1);
    T_CHECK(toks[0].span.file != NULL && strcmp(toks[0].span.file, "t.rho") == 0);
}

static void crlf_normalized(void) {
    Token *toks = NULL;
    Comment *cms = NULL;
    T_CHECK(lexit("a\r\nbb\r\n// c\r\n", &toks, &cms));
    KINDS(T_IDENT, T_IDENT);
    t_eq_i64((i64)ALEN(cms), 1);
    t_eq_i64((i64)cms[0].line, 3);
    // diag rendering over normalized text: line 2 col 2
    diag_reset();
    char *norm = lex_normalize("ab\r\ncd");
    diag_register_file("t.rho", norm);
    static char cap[256];
    diag_set_sink(cap, sizeof cap);
    Span sp = { .file = "t.rho", .off = 4, .len = 1 };
    diag_err(sp, "x");
    T_CHECK(strstr(cap, "t.rho:2:2: error: x") != NULL);
}

// ---- B1.2: the diagnostic battery ----------------------------------------

static void diag_unknown_escape(void) {
    with_diag("\"a\\qb\"", "unknown escape '\\q' in string literal");
}

static void diag_unterminated(void) {
    with_diag("\"abc", "unterminated string literal");
    with_diag("\"\"\"abc", "unterminated triple-quoted string literal");
}

static void diag_raw_newline(void) {
    with_diag("\"ab\ncd\"", "raw newline in single-line string literal");
}

static void diag_bad_x_u(void) {
    with_diag("\"\\x4\"", "malformed \\x escape");
    with_diag("\"\\xZZ\"", "malformed \\x escape");
    with_diag("\"\\u41\"", "malformed \\u escape");
    with_diag("\"\\u{}\"", "malformed \\u escape");
    with_diag("\"\\u{110000}\"", "invalid code point in \\u escape");
    with_diag("\"\\u{D800}\"", "invalid code point in \\u escape");
}

static void diag_stray(void) {
    with_diag("$", "stray character '$'");
    with_diag("@", "stray character '@'");
    with_diag("a\rb", "stray character");   // lone CR survived normalization
    with_diag("é", "stray character 'é'");
    with_diag("# nope", "stray character '#'");   // §31: not an opener
}

static void diag_numbers(void) {
    with_diag("1_", "misplaced '_' in number literal");
    with_diag("1__2", "misplaced '_' in number literal");
    with_diag("0x_1", "misplaced '_' in number literal");
    with_diag("0x", "malformed hex literal");
    with_diag("0b", "malformed binary literal");
    with_diag("0b2", "malformed binary literal");
    with_diag("12abc", "unknown integer suffix 'abc'");
    with_diag("0xFFg", "unknown integer suffix 'g'");
    with_diag("99999999999999999999999", "integer literal out of range");
    with_diag("1e999", "float literal out of range");
    with_diag("1e-9999", "float literal out of range");
    // exactly half the min subnormal: a nonzero literal rounding
    // to zero (half-even takes the even neighbor, 0)
    with_diag("2.47e-324", "float literal out of range");
    // exactly half the min subnormal: a nonzero literal rounding
    // to zero (half-even takes the even neighbor, 0)
    with_diag("2.47e-324", "float literal out of range");
    // a literal past the strtod buffer is refused, never truncated
    with_diag("0.11111111111111111111111111111111111111111111111111"
              "11111111111111111111111111111111111111111111111111"
              "111111111111111111111111111111111111111111111111111",
              "float literal too long");
}

static void diag_utf8(void) {
    diag_reset();
    static char cap[512];
    diag_set_sink(cap, sizeof cap);
    T_CHECK(lex_normalize("ab\xFF\xFE") == NULL);
    T_CHECK(strstr(cap, "source is not valid UTF-8") != NULL);
}

static Test tests[] = {
    { "keywords", keywords },
    { "type_keywords", type_keywords },
    { "idents", idents },
    { "ints", ints },
    { "floats", floats },
    { "float rounding anchors", float_rounding_anchors },
    { "not_floats", not_floats },
    { "strings", strings },
    { "triple_strings", triple_strings },
    { "operators", operators },
    { "qmark_postfix_and_labels", qmark_postfix_and_labels },
    { "attr_opener (W.0.4.0 §31)", attr_opener },
    { "comments_side_table", comments_side_table },
    { "block_comments_side_table (W.R8)", block_comments_side_table },
    { "spans_are_bytes", spans_are_bytes },
    { "crlf_normalized", crlf_normalized },
    { "diag_unknown_escape", diag_unknown_escape },
    { "diag_unterminated", diag_unterminated },
    { "diag_raw_newline", diag_raw_newline },
    { "diag_bad_x_u", diag_bad_x_u },
    { "diag_stray", diag_stray },
    { "diag_numbers", diag_numbers },
    { "diag_utf8", diag_utf8 },
    { 0, 0 },
};

Suite lex_suite(void) {
    Suite s = { "lex", tests };
    return s;
}
