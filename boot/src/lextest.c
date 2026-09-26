// lextest.c — lexer unit tests (positive surface + diagnostics).

#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#include <fcntl.h>

#include "lex.h"
#include "selftest.h"

// Lexes text as a virtual file; errors longjmp here and fail the test.
static Lexed *lex_text(Arena *a, const char *text) {
  jmp_buf jb;
  Diag diag = {.ar = a, .errors = 0, .abort = &jb};
  Diag *saved = g_diag;
  g_diag = &diag;
  SrcFile *f = arena_zalloc(a, sizeof(SrcFile), 8);
  f->path = "<test>";
  f->text = arena_strn(a, text, strlen(text));
  f->len = strlen(text);
  Lexed *result = NULL;
  if (setjmp(jb) == 0) {
    result = lex_file(a, f);
  } else {
    g_diag = saved; // error already counted by the caller's check
  }
  g_diag = saved;
  return result;
}

static size_t n_of(const char *text) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, text);
  size_t n = l ? l->ntoks - 1 : SIZE_MAX; // minus EOF
  return n;
}

static void test_lex_basic_tokens(void) {
  CHECK_I64((long long)n_of("fn let mut struct"), 4);
  CHECK_I64((long long)n_of(""), 0);
  CHECK_I64((long long)n_of("   \n\t\r\n  "), 0);
  CHECK_I64((long long)n_of("a b  c"), 3);
}

static void test_lex_keywords(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "fn let mut const static extern struct enum trait impl "
                         "for dyn test use pub as if else while loop match "
                         "return defer break continue new true false Self "
                         "i8 i16 i32 i64 u8 u16 u32 u64 usize f32 f64 bool string");
  CHECK(l != NULL);
  if (!l) return;
  TokKind want[] = {T_FN, T_LET, T_MUT, T_CONST, T_STATIC, T_EXTERN, T_STRUCT,
                    T_ENUM, T_TRAIT, T_IMPL, T_FOR, T_DYN, T_TEST, T_USE, T_PUB,
                    T_AS, T_IF, T_ELSE, T_WHILE, T_LOOP, T_MATCH, T_RETURN,
                    T_DEFER, T_BREAK, T_CONTINUE, T_NEW, T_TRUE, T_FALSE,
                    T_SELF, T_I8, T_I16, T_I32, T_I64, T_U8, T_U16, T_U32,
                    T_U64, T_USIZE, T_F32, T_F64, T_BOOL, T_STRING_KW};
  CHECK_I64((long long)l->ntoks - 1, (long long)(sizeof want / sizeof want[0]));
  for (size_t i = 0; i < sizeof want / sizeof want[0]; i++)
    CHECK(l->toks[i].kind == want[i]);
  // 'Fn' and 'stringy' are identifiers, not keywords
  Lexed *l2 = lex_text(a, "Fn stringy Selfish");
  CHECK(l2 && l2->toks[0].kind == T_IDENT && l2->toks[1].kind == T_IDENT &&
        l2->toks[2].kind == T_IDENT);
  CHECK_STR(l2->toks[0].sval, "Fn");
}

static void test_lex_int_literals(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "0 42 1_000 0x1F 0xff 0b1010_0001 2147483647 "
                         "18446744073709551615 99999999999999999999999");
  CHECK(l != NULL);
  if (!l) return;
  CHECK(l->toks[0].kind == T_INT && l->toks[0].ival == 0);
  CHECK(l->toks[1].kind == T_INT && l->toks[1].ival == 42);
  CHECK(l->toks[2].kind == T_INT && l->toks[2].ival == 1000);
  CHECK(l->toks[3].kind == T_INT && l->toks[3].ival == 31);
  CHECK(l->toks[4].kind == T_INT && l->toks[4].ival == 255);
  CHECK(l->toks[5].kind == T_INT && l->toks[5].ival == 161);
  CHECK(l->toks[6].kind == T_INT && l->toks[6].ival == 2147483647);
  CHECK(l->toks[7].kind == T_INT && l->toks[7].ival == 18446744073709551615ULL &&
        !l->toks[7].oom);
  CHECK(l->toks[8].oom); // beyond u64: flagged, never wrapped
}

static void test_lex_float_literals(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "1.5 0.25 1e10 1.5e-3 2E+8 3.0 1_0.5");
  CHECK(l != NULL);
  if (!l) return;
  CHECK(l->toks[0].kind == T_FLOAT && l->toks[0].fval == 1.5);
  CHECK(l->toks[1].kind == T_FLOAT && l->toks[1].fval == 0.25);
  CHECK(l->toks[2].kind == T_FLOAT && l->toks[2].fval == 1e10);
  CHECK(l->toks[3].kind == T_FLOAT && l->toks[3].fval == 1.5e-3);
  CHECK(l->toks[4].kind == T_FLOAT && l->toks[4].fval == 2e8);
  CHECK(l->toks[5].kind == T_FLOAT && l->toks[5].fval == 3.0);
  CHECK(l->toks[6].kind == T_FLOAT && l->toks[6].fval == 10.5);
  // `1.` is an integer followed by a dot; `.5` is dot then int
  Lexed *l2 = lex_text(a, "1. .5 x.y");
  CHECK(l2 && l2->toks[0].kind == T_INT && l2->toks[1].kind == T_DOT);
  CHECK(l2->toks[2].kind == T_DOT && l2->toks[3].kind == T_INT);
  CHECK(l2->toks[4].kind == T_IDENT && l2->toks[5].kind == T_DOT &&
        l2->toks[6].kind == T_IDENT);
  // `1e` without digits stays int + ident
  Lexed *l3 = lex_text(a, "1e");
  CHECK(l3 && l3->toks[0].kind == T_INT && l3->toks[1].kind == T_IDENT);
}

static void test_lex_strings(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "\"\" \"a\\nb\" \"\\x41\\x20\" \"\\u{1F600}\" "
                         "\"tab\\there\" \"q\\\"q\" \"\\\\\" \"\\0\"");
  CHECK(l != NULL);
  if (!l) return;
  CHECK(l->toks[0].kind == T_STRING && l->toks[0].slen == 0);
  CHECK(l->toks[1].kind == T_STRING && l->toks[1].slen == 3 &&
        memcmp(l->toks[1].sval, "a\nb", 3) == 0);
  CHECK(l->toks[2].slen == 2 && memcmp(l->toks[2].sval, "A ", 2) == 0);
  CHECK(l->toks[3].slen == 4 && (unsigned char)l->toks[3].sval[0] == 0xF0);
  CHECK(l->toks[4].slen == 8 && memcmp(l->toks[4].sval, "tab\there", 8) == 0);
  CHECK(l->toks[5].slen == 3 && memcmp(l->toks[5].sval, "q\"q", 3) == 0);
  CHECK(l->toks[6].slen == 1 && l->toks[6].sval[0] == '\\');
  CHECK(l->toks[7].slen == 1 && l->toks[7].sval[0] == '\0');
}

static void test_lex_verbatim_strings(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "\"\"\"\"\"\" \"\"\"a\\nb\"\"\" \"\"\"\nline2\n\"\"\" "
                         "\"\"\"x\"\"y\"\"\" \"\"\" \"\"\"");
  CHECK(l != NULL);
  if (!l) return;
  // `""""""` = empty verbatim string
  CHECK(l->toks[0].kind == T_STRING && l->toks[0].raw && l->toks[0].slen == 0);
  // escapes stay verbatim
  CHECK(l->toks[1].raw && l->toks[1].slen == 4 &&
        memcmp(l->toks[1].sval, "a\\nb", 4) == 0);
  // leading newline + inner newline kept
  CHECK(l->toks[2].raw && l->toks[2].slen == 7 &&
        memcmp(l->toks[2].sval, "\nline2\n", 7) == 0);
  // "" pairs inside are literal text
  CHECK(l->toks[3].raw && l->toks[3].slen == 4 &&
        memcmp(l->toks[3].sval, "x\"\"y", 4) == 0);
  // content may include a lone quote and spaces
  CHECK(l->toks[4].raw && l->toks[4].slen == 1 && l->toks[4].sval[0] == ' ');
}

static void test_lex_operators(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "+ - * / % & | ^ ~ << >> < > <= >= == != && || ! = "
                         "+= -= *= /= %= &= |= ^= <<= >>= -> => .. ... ? : ; , "
                         ". ( ) { } [ ]");
  CHECK(l != NULL);
  if (!l) return;
  TokKind want[] = {T_PLUS, T_MINUS, T_STAR, T_SLASH, T_PERCENT, T_AMP, T_PIPE,
                    T_CARET, T_TILDE, T_SHL, T_SHR, T_LT, T_GT, T_LE, T_GE,
                    T_EQEQ, T_NE, T_ANDAND, T_OROR, T_NOT, T_ASSIGN, T_PLUSEQ,
                    T_MINUSEQ, T_STAREQ, T_SLASHEQ, T_PCTEQ, T_AMPEQ, T_PIPEEQ,
                    T_CARETEQ, T_SHLEQ, T_SHREQ, T_ARROW, T_FATARROW, T_DOTDOT,
                    T_ELLIPSIS, T_QUESTION, T_COLON, T_SEMI, T_COMMA, T_DOT,
                    T_LPAREN, T_RPAREN, T_LBRACE, T_RBRACE, T_LBRACK, T_RBRACK};
  CHECK_I64((long long)l->ntoks - 1, (long long)(sizeof want / sizeof want[0]));
  for (size_t i = 0; i < sizeof want / sizeof want[0]; i++) {
    if (l->toks[i].kind != want[i]) {
      st_fail(__FILE__, __LINE__, "operator %zu: got %s", i,
              tok_spell(l->toks[i].kind));
      return;
    }
  }
}

static void test_lex_comments(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "// leading\nfn main // trailing\n{} // tail");
  CHECK(l != NULL);
  if (!l) return;
  CHECK_I64((long long)l->ncomments, 3);
  CHECK_I64((long long)l->comments[0].line, 1);
  CHECK_I64((long long)l->comments[1].line, 2);
  CHECK_I64((long long)l->comments[2].line, 3);
  CHECK(strncmp(l->comments[0].text, "// leading", 10) == 0);
  CHECK(strncmp(l->comments[2].text, "// tail", 7) == 0);
  CHECK_I64((long long)l->ntoks, 5); // fn main { } EOF — comments never tokens
}

static void test_lex_spans(void) {
  Arena *a = arena_new();
  Lexed *l = lex_text(a, "fn main() { }");
  CHECK(l != NULL);
  if (!l) return;
  CHECK(l->toks[0].span.off == 0);
  CHECK(l->toks[1].span.off == 3);
  CHECK(l->toks[2].span.off == 7);
  CHECK(l->toks[6].kind == T_EOF);
  CHECK(l->toks[6].span.off == 13);
}

// ---------------------------------------------------------- diagnostics

static bool lex_fails_with(const char *text, const char *needle) {
  Arena *a = arena_new();
  jmp_buf jb;
  Diag diag = {.ar = a, .errors = 0, .abort = &jb};
  Diag *saved = g_diag;
  // capture stderr
  fflush(stderr);
  int efd = dup(fileno(stderr));
  char tmpl[] = "/tmp/rholexXXXXXX";
  int tfd = mkstemp(tmpl);
  if (tfd < 0) return false;
  dup2(tfd, fileno(stderr));
  g_diag = &diag;
  SrcFile *f = arena_zalloc(a, sizeof(SrcFile), 8);
  f->path = "<err>";
  f->text = arena_strn(a, text, strlen(text));
  f->len = strlen(text);
  bool failed = setjmp(jb) != 0;
  if (!failed) lex_file(a, f);
  g_diag = saved;
  fflush(stderr);
  dup2(efd, fileno(stderr));
  close(efd);
  off_t sz = lseek(tfd, 0, SEEK_END);
  char *buf = malloc((size_t)sz + 1);
  if (sz > 0) pread(tfd, buf, (size_t)sz, 0);
  buf[sz > 0 ? sz : 0] = 0;
  close(tfd);
  unlink(tmpl);
  bool hit = failed && strstr(buf, needle) != NULL;
  if (!hit) fprintf(stdout, "\n  [diag mismatch] want '%s' in:\n%s\n", needle, buf);
  free(buf);
  return hit;
}

static void test_lex_diag_errors(void) {
  CHECK(lex_fails_with("\"abc", "unterminated string"));
  CHECK(lex_fails_with("\"a\nb\"", "raw newline in single-line string"));
  CHECK(lex_fails_with("\"\\q\"", "unknown escape"));
  CHECK(lex_fails_with("\"\\xZZ\"", "two hex digits"));
  CHECK(lex_fails_with("\"\\x1\"", "two hex digits"));
  CHECK(lex_fails_with("\"\\u{}\"", "empty"));
  CHECK(lex_fails_with("\"\\uD800\"", "needs '{'"));
  CHECK(lex_fails_with("\"\\u{D800}\"", "invalid code point"));
  CHECK(lex_fails_with("\"\\u{110000}\"", "invalid code point"));
  CHECK(lex_fails_with("\"\"\"open", "unterminated triple-quoted"));
  CHECK(lex_fails_with("null", "does not exist"));
  CHECK(lex_fails_with("123abc", "after number literal"));
  CHECK(lex_fails_with("0x", "malformed hexadecimal"));
  CHECK(lex_fails_with("0b2", "invalid digit"));
  CHECK(lex_fails_with("0x1g", "after number literal"));
  CHECK(lex_fails_with("#", "unexpected character"));
  CHECK(lex_fails_with("@", "unexpected character"));
}

REGISTER_TEST(test_lex_basic_tokens)
REGISTER_TEST(test_lex_keywords)
REGISTER_TEST(test_lex_int_literals)
REGISTER_TEST(test_lex_float_literals)
REGISTER_TEST(test_lex_strings)
REGISTER_TEST(test_lex_verbatim_strings)
REGISTER_TEST(test_lex_operators)
REGISTER_TEST(test_lex_comments)
REGISTER_TEST(test_lex_spans)
REGISTER_TEST(test_lex_diag_errors)
