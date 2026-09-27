// lex.c — the lexer: full rho lexical grammar (spec/syntax.md §2).

#include "lex.h"

typedef struct {
  Arena *ar;
  SrcFile *f;
  const char *s;
  size_t n, i;
  Lexed *out;
} Lx;

static char peek(Lx *lx) { return lx->i < lx->n ? lx->s[lx->i] : '\0'; }
static char peek2(Lx *lx) { return lx->i + 1 < lx->n ? lx->s[lx->i + 1] : '\0'; }

static size_t line_of(Lx *lx, size_t off) {
  size_t line = 1;
  for (size_t i = 0; i < off && i < lx->n; i++)
    if (lx->s[i] == '\n') line++;
  return line;
}

static Token *push_tok(Lx *lx, TokKind k, size_t off) {
  if (lx->out->ntoks == lx->out->cap) {
    if (!lx->out->cap) {
      lx->out->cap = 256;
      lx->out->toks = malloc(lx->out->cap * sizeof(Token));
    } else {
      lx->out->cap *= 2;
      lx->out->toks = realloc(lx->out->toks, lx->out->cap * sizeof(Token));
    }
    if (!lx->out->toks) {
      fprintf(stderr, "fatal: out of memory (tokens)\n");
      exit(70);
    }
  }
  Token *t = &lx->out->toks[lx->out->ntoks++];
  memset(t, 0, sizeof *t);
  t->kind = k;
  t->span = (Span){ .f = lx->f, .off = off };
  return t;
}

static void push_comment(Lx *lx, size_t off) {
  if (lx->out->ncomments == lx->out->ccap) {
    if (!lx->out->ccap) {
      lx->out->ccap = 64;
      lx->out->comments = malloc(lx->out->ccap * sizeof(Comment));
    } else {
      lx->out->ccap *= 2;
      lx->out->comments =
          realloc(lx->out->comments, lx->out->ccap * sizeof(Comment));
    }
    if (!lx->out->comments) {
      fprintf(stderr, "fatal: out of memory (comments)\n");
      exit(70);
    }
  }
  size_t end = off;
  while (end < lx->n && lx->s[end] != '\n') end++;
  Comment *c = &lx->out->comments[lx->out->ncomments++];
  c->off = off;
  c->line = line_of(lx, off);
  c->text = lx->s + off;
  c->len = end - off;
}

static bool is_ident_start(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
}
static bool is_ident_cont(char c) { return is_ident_start(c) || (c >= '0' && c <= '9'); }
static bool is_digit(char c) { return c >= '0' && c <= '9'; }
static bool is_hex_digit(char c) {
  return is_digit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

typedef struct {
  const char *word;
  TokKind kind;
} KwPair;

static const KwPair k_keywords[] = {
    {"fn", T_FN},         {"let", T_LET},       {"mut", T_MUT},
    {"const", T_CONST},   {"static", T_STATIC}, {"extern", T_EXTERN},
    {"struct", T_STRUCT}, {"enum", T_ENUM},     {"trait", T_TRAIT},
    {"impl", T_IMPL},     {"for", T_FOR},       {"dyn", T_DYN},
    {"weak", T_WEAK},
    {"test", T_TEST},     {"use", T_USE},       {"pub", T_PUB},
    {"as", T_AS},         {"if", T_IF},         {"else", T_ELSE},
    {"while", T_WHILE},   {"loop", T_LOOP},     {"match", T_MATCH},
    {"return", T_RETURN}, {"defer", T_DEFER},   {"break", T_BREAK},
    {"continue", T_CONTINUE}, {"new", T_NEW},   {"null", T_NULL},
    {"true", T_TRUE},     {"false", T_FALSE},   {"Self", T_SELF},
    {"i8", T_I8},         {"i16", T_I16},       {"i32", T_I32},
    {"i64", T_I64},       {"u8", T_U8},         {"u16", T_U16},
    {"u32", T_U32},       {"u64", T_U64},       {"usize", T_USIZE},
    {"f32", T_F32},       {"f64", T_F64},       {"bool", T_BOOL},
    {"string", T_STRING_KW},
    {NULL, T_EOF},
};

static TokKind keyword_kind(const char *s, size_t n) {
  for (const KwPair *k = k_keywords; k->word; k++) {
    if (strlen(k->word) == n && memcmp(k->word, s, n) == 0) return k->kind;
  }
  return T_EOF; // not a keyword
}

// ------------------------------------------------------------ strings

static void utf8_encode(Buf *b, uint32_t cp, Span at) {
  if (cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF))
    d_err(at, "invalid code point in \\u{...} escape");
  if (cp < 0x80) {
    buf_putc(b, (char)cp);
  } else if (cp < 0x800) {
    buf_putc(b, (char)(0xC0 | (cp >> 6)));
    buf_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else if (cp < 0x10000) {
    buf_putc(b, (char)(0xE0 | (cp >> 12)));
    buf_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    buf_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else {
    buf_putc(b, (char)(0xF0 | (cp >> 18)));
    buf_putc(b, (char)(0x80 | ((cp >> 12) & 0x3F)));
    buf_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    buf_putc(b, (char)(0x80 | (cp & 0x3F)));
  }
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Lexes a single-line string starting at the opening quote (already
// consumed by the caller: lx->i points just past it).
static void lex_string_line(Lx *lx, size_t off) {
  Buf b;
  buf_init(&b);
  for (;;) {
    if (lx->i >= lx->n) d_err((Span){.f = lx->f, .off = off}, "unterminated string literal");
    char c = lx->s[lx->i];
    if (c == '\n')
      d_err((Span){.f = lx->f, .off = lx->i}, "raw newline in single-line string");
    if (c == '"') {
      lx->i++;
      break;
    }
    if (c == '\\') {
      size_t esc_off = lx->i;
      lx->i++;
      char e = peek(lx);
      switch (e) {
        case 'n': buf_putc(&b, '\n'); lx->i++; break;
        case 'r': buf_putc(&b, '\r'); lx->i++; break;
        case 't': buf_putc(&b, '\t'); lx->i++; break;
        case '\\': buf_putc(&b, '\\'); lx->i++; break;
        case '0': buf_putc(&b, '\0'); lx->i++; break;
        case '"': buf_putc(&b, '"'); lx->i++; break;
        case 'x': {
          lx->i++;
          char h1 = peek(lx), h2 = peek2(lx);
          int v1 = hex_val(h1), v2 = hex_val(h2);
          if (v1 < 0 || v2 < 0)
            d_err((Span){.f = lx->f, .off = esc_off},
                  "\\x escape needs exactly two hex digits");
          buf_putc(&b, (char)((v1 << 4) | v2));
          lx->i += 2;
          break;
        }
        case 'u': {
          lx->i++;
          if (peek(lx) != '{')
            d_err((Span){.f = lx->f, .off = esc_off}, "\\u escape needs '{'");
          lx->i++;
          uint32_t cp = 0;
          bool any = false;
          for (;;) {
            char h = peek(lx);
            if (h == '}') {
              lx->i++;
              break;
            }
            int v = hex_val(h);
            if (v < 0)
              d_err((Span){.f = lx->f, .off = lx->i < lx->n ? lx->i : esc_off},
                    "invalid hex digit in \\u{...} escape");
            if (cp > 0x10FFFF)
              d_err((Span){.f = lx->f, .off = esc_off}, "invalid code point in \\u{...} escape");
            cp = cp * 16 + (uint32_t)v;
            any = true;
            lx->i++;
          }
          if (!any)
            d_err((Span){.f = lx->f, .off = esc_off}, "empty \\u{...} escape");
          utf8_encode(&b, cp, (Span){.f = lx->f, .off = esc_off});
          break;
        }
        default:
          d_err((Span){.f = lx->f, .off = esc_off}, "unknown escape sequence '\\%c'", e ? e : ' ');
      }
      continue;
    }
    buf_putc(&b, c);
    lx->i++;
  }
  Token *t = push_tok(lx, T_STRING, off);
  size_t len = b.len; // embedded NULs are legal; strlen would lie
  t->sval = buf_finish(&b, lx->ar);
  t->slen = len;
  t->raw = false;
}

// Lexes a triple-quoted string; lx->i points just past the opening """.
static void lex_string_raw(Lx *lx, size_t off) {
  size_t start = lx->i;
  size_t end = start;
  for (;;) {
    if (end + 3 > lx->n)
      d_err((Span){.f = lx->f, .off = off}, "unterminated triple-quoted string");
    if (lx->s[end] == '"' && lx->s[end + 1] == '"' && lx->s[end + 2] == '"')
      break;
    end++;
  }
  Token *t = push_tok(lx, T_STRING, off);
  t->sval = arena_strn(lx->ar, lx->s + start, end - start);
  t->slen = end - start;
  t->raw = true;
  lx->i = end + 3;
}

// ------------------------------------------------------------ numbers

static void lex_number(Lx *lx) {
  size_t off = lx->i;
  const char *s = lx->s;
  size_t n = lx->n, i = lx->i;

  bool is_float = false;
  size_t num_end = i;
  // hex / bin
  if (s[i] == '0' && i + 1 < n && (s[i + 1] == 'x' || s[i + 1] == 'b')) {
    char base = s[i + 1];
    int radix = base == 'x' ? 16 : 2;
    i += 2;
    size_t digits_start = i;
    uint64_t v = 0;
    bool oom = false;
    while (i < n && (is_hex_digit(s[i]) || s[i] == '_')) {
      if (s[i] != '_') {
        int d = hex_val(s[i]);
        if (radix == 2 && d > 1)
          d_err((Span){.f = lx->f, .off = i}, "invalid digit '%c' in binary literal", s[i]);
        uint64_t next = v * (uint64_t)radix + (uint64_t)d;
        if (v > (UINT64_MAX - (uint64_t)d) / (uint64_t)radix) oom = true;
        v = next;
      }
      i++;
    }
    if (i == digits_start)
      d_err((Span){.f = lx->f, .off = off}, "malformed %s literal",
            base == 'x' ? "hexadecimal" : "binary");
    if (i < n && (is_ident_cont(s[i]) || s[i] == '.'))
      d_err((Span){.f = lx->f, .off = i}, "invalid character '%c' after number literal", s[i]);
    Token *t = push_tok(lx, T_INT, off);
    t->ival = v;
    t->oom = oom;
    lx->i = i;
    return;
  }

  // decimal integer part
  while (i < n && (is_digit(s[i]) || s[i] == '_')) i++;
  num_end = i;

  // fraction: '.' followed by a digit begins a float
  if (i < n && s[i] == '.' && i + 1 < n && is_digit(s[i + 1])) {
    is_float = true;
    i++;
    while (i < n && (is_digit(s[i]) || s[i] == '_')) i++;
    num_end = i;
  }
  // exponent: e/E [+-] digits (a bare trailing e/E is not an error —
  // `1e` is the integer 1 followed by the identifier `e`)
  if (i < n && (s[i] == 'e' || s[i] == 'E')) {
    size_t j = i + 1;
    if (j < n && (s[j] == '+' || s[j] == '-')) j++;
    if (j < n && is_digit(s[j])) {
      is_float = true;
      i = j;
      while (i < n && (is_digit(s[i]) || s[i] == '_')) i++;
      num_end = i;
    }
  }
  if (i < n && is_ident_start(s[i]) && s[i] != 'e' && s[i] != 'E')
    d_err((Span){.f = lx->f, .off = i}, "invalid character '%c' after number literal", s[i]);

  if (is_float) {
    char *text = arena_strn(lx->ar, s + off, num_end - off);
    // strip underscores for strtod
    Buf clean;
    buf_init(&clean);
    for (char *p = text; *p; p++)
      if (*p != '_') buf_putc(&clean, *p);
    char *cs = buf_finish(&clean, lx->ar);
    double d = strtod(cs, NULL);
    Token *t = push_tok(lx, T_FLOAT, off);
    t->fval = d;
    lx->i = num_end;
    return;
  }

  uint64_t v = 0;
  bool oom = false;
  for (size_t k = off; k < num_end; k++) {
    if (s[k] == '_') continue;
    uint64_t d = (uint64_t)(s[k] - '0');
    uint64_t next = v * 10 + d;
    if (v > (UINT64_MAX - d) / 10) oom = true;
    v = next;
  }
  Token *t = push_tok(lx, T_INT, off);
  t->ival = v;
  t->oom = oom;
  lx->i = num_end;
}

// ------------------------------------------------------------ driver

Lexed *lex_file(Arena *ar, SrcFile *file) {
  Lx lx = {.ar = ar, .f = file, .s = file->text, .n = file->len, .i = 0};
  lx.out = arena_zalloc(ar, sizeof(Lexed), 8);
  lx.out->ar = ar;
  lx.out->file = file;

  for (;;) {
    // skip whitespace
    while (lx.i < lx.n && (lx.s[lx.i] == ' ' || lx.s[lx.i] == '\t' ||
                           lx.s[lx.i] == '\n' || lx.s[lx.i] == '\r'))
      lx.i++;
    if (lx.i >= lx.n) break;
    char c = lx.s[lx.i];
    size_t off = lx.i;

    if (c == '/') {
      if (peek2(&lx) == '/') {
        push_comment(&lx, lx.i);
        while (lx.i < lx.n && lx.s[lx.i] != '\n') lx.i++;
        continue;
      }
      if (peek2(&lx) == '=') {
        push_tok(&lx, T_SLASHEQ, off);
        lx.i += 2;
        continue;
      }
      push_tok(&lx, T_SLASH, off);
      lx.i++;
      continue;
    }

    if (c == '"') {
      if (peek2(&lx) == '"' && lx.i + 2 < lx.n && lx.s[lx.i + 2] == '"') {
        lx.i += 3;
        lex_string_raw(&lx, off);
      } else {
        lx.i++;
        lex_string_line(&lx, off);
      }
      continue;
    }

    if (is_digit(c)) {
      lex_number(&lx);
      continue;
    }

    if (is_ident_start(c)) {
      size_t j = lx.i;
      while (j < lx.n && is_ident_cont(lx.s[j])) j++;
      size_t len = j - lx.i;
      TokKind kw = keyword_kind(lx.s + lx.i, len);
      Token *t = push_tok(&lx, kw == T_EOF ? T_IDENT : kw, off);
      if (kw == T_EOF) t->sval = sym_intern(ar, lx.s + lx.i, len);
      else if (kw == T_NULL)
        d_err((Span){.f = file, .off = off},
              "'null' does not exist in rho (pointers are non-null; absence is ?T)");
      lx.i = j;
      continue;
    }

    // punctuation and operators
    char c2 = peek2(&lx);
    switch (c) {
      case '(': push_tok(&lx, T_LPAREN, off); lx.i++; break;
      case ')': push_tok(&lx, T_RPAREN, off); lx.i++; break;
      case '{': push_tok(&lx, T_LBRACE, off); lx.i++; break;
      case '}': push_tok(&lx, T_RBRACE, off); lx.i++; break;
      case '[': push_tok(&lx, T_LBRACK, off); lx.i++; break;
      case ']': push_tok(&lx, T_RBRACK, off); lx.i++; break;
      case ',': push_tok(&lx, T_COMMA, off); lx.i++; break;
      case ';': push_tok(&lx, T_SEMI, off); lx.i++; break;
      case ':': push_tok(&lx, T_COLON, off); lx.i++; break;
      case '.':
        if (c2 == '.') {
          if (lx.i + 2 < lx.n && lx.s[lx.i + 2] == '.') {
            push_tok(&lx, T_ELLIPSIS, off);
            lx.i += 3;
          } else {
            push_tok(&lx, T_DOTDOT, off);
            lx.i += 2;
          }
        } else {
          push_tok(&lx, T_DOT, off);
          lx.i++;
        }
        break;
      case '-':
        if (c2 == '>') { push_tok(&lx, T_ARROW, off); lx.i += 2; }
        else if (c2 == '=') { push_tok(&lx, T_MINUSEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_MINUS, off); lx.i++; }
        break;
      case '=':
        if (c2 == '=') { push_tok(&lx, T_EQEQ, off); lx.i += 2; }
        else if (c2 == '>') { push_tok(&lx, T_FATARROW, off); lx.i += 2; }
        else { push_tok(&lx, T_ASSIGN, off); lx.i++; }
        break;
      case '+':
        if (c2 == '=') { push_tok(&lx, T_PLUSEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_PLUS, off); lx.i++; }
        break;
      case '*':
        if (c2 == '=') { push_tok(&lx, T_STAREQ, off); lx.i += 2; }
        else { push_tok(&lx, T_STAR, off); lx.i++; }
        break;
      case '%':
        if (c2 == '=') { push_tok(&lx, T_PCTEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_PERCENT, off); lx.i++; }
        break;
      case '&':
        if (c2 == '&') { push_tok(&lx, T_ANDAND, off); lx.i += 2; }
        else if (c2 == '=') { push_tok(&lx, T_AMPEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_AMP, off); lx.i++; }
        break;
      case '|':
        if (c2 == '|') { push_tok(&lx, T_OROR, off); lx.i += 2; }
        else if (c2 == '=') { push_tok(&lx, T_PIPEEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_PIPE, off); lx.i++; }
        break;
      case '^':
        if (c2 == '=') { push_tok(&lx, T_CARETEQ, off); lx.i += 2; }
        else { push_tok(&lx, T_CARET, off); lx.i++; }
        break;
      case '~': push_tok(&lx, T_TILDE, off); lx.i++; break;
      case '<':
        if (c2 == '<') {
          if (lx.i + 2 < lx.n && lx.s[lx.i + 2] == '=') { push_tok(&lx, T_SHLEQ, off); lx.i += 3; }
          else { push_tok(&lx, T_SHL, off); lx.i += 2; }
        } else if (c2 == '=') { push_tok(&lx, T_LE, off); lx.i += 2; }
        else { push_tok(&lx, T_LT, off); lx.i++; }
        break;
      case '>':
        if (c2 == '>') {
          if (lx.i + 2 < lx.n && lx.s[lx.i + 2] == '=') { push_tok(&lx, T_SHREQ, off); lx.i += 3; }
          else { push_tok(&lx, T_SHR, off); lx.i += 2; }
        } else if (c2 == '=') { push_tok(&lx, T_GE, off); lx.i += 2; }
        else { push_tok(&lx, T_GT, off); lx.i++; }
        break;
      case '!':
        if (c2 == '=') { push_tok(&lx, T_NE, off); lx.i += 2; }
        else { push_tok(&lx, T_NOT, off); lx.i++; }
        break;
      case '?': push_tok(&lx, T_QUESTION, off); lx.i++; break;
      default: {
        unsigned char uc = (unsigned char)c;
        d_err((Span){.f = file, .off = off}, "unexpected character %s",
              (uc >= 0x20 && uc < 0x7F)
                  ? sym_fmt(ar, "'%c' (0x%02x)", c, uc)
                  : sym_fmt(ar, "byte 0x%02x", uc));
      }
    }
  }
  push_tok(&lx, T_EOF, lx.n);
  return lx.out;
}

const char *tok_spell(TokKind k) {
  switch (k) {
    case T_EOF: return "end of file";
    case T_INT: return "integer literal";
    case T_FLOAT: return "float literal";
    case T_STRING: return "string literal";
    case T_IDENT: return "identifier";
    case T_FN: return "'fn'";
    case T_LET: return "'let'";
    case T_MUT: return "'mut'";
    case T_CONST: return "'const'";
    case T_STATIC: return "'static'";
    case T_EXTERN: return "'extern'";
    case T_STRUCT: return "'struct'";
    case T_ENUM: return "'enum'";
    case T_TRAIT: return "'trait'";
    case T_IMPL: return "'impl'";
    case T_FOR: return "'for'";
    case T_DYN: return "'dyn'";
    case T_WEAK: return "'weak'";
    case T_TEST: return "'test'";
    case T_USE: return "'use'";
    case T_PUB: return "'pub'";
    case T_AS: return "'as'";
    case T_IF: return "'if'";
    case T_ELSE: return "'else'";
    case T_WHILE: return "'while'";
    case T_LOOP: return "'loop'";
    case T_MATCH: return "'match'";
    case T_RETURN: return "'return'";
    case T_DEFER: return "'defer'";
    case T_BREAK: return "'break'";
    case T_CONTINUE: return "'continue'";
    case T_NEW: return "'new'";
    case T_NULL: return "'null'";
    case T_TRUE: return "'true'";
    case T_FALSE: return "'false'";
    case T_SELF: return "'Self'";
    case T_LPAREN: return "'('";
    case T_RPAREN: return "')'";
    case T_LBRACE: return "'{'";
    case T_RBRACE: return "'}'";
    case T_LBRACK: return "'['";
    case T_RBRACK: return "']'";
    case T_COMMA: return "','";
    case T_SEMI: return "';'";
    case T_COLON: return "':'";
    case T_DOT: return "'.'";
    case T_DOTDOT: return "'..'";
    case T_ELLIPSIS: return "'...'";
    case T_ARROW: return "'->'";
    case T_FATARROW: return "'=>'";
    case T_PLUS: return "'+'";
    case T_MINUS: return "'-'";
    case T_STAR: return "'*'";
    case T_SLASH: return "'/'";
    case T_PERCENT: return "'%'";
    case T_AMP: return "'&'";
    case T_PIPE: return "'|'";
    case T_CARET: return "'^'";
    case T_TILDE: return "'~'";
    case T_SHL: return "'<<'";
    case T_SHR: return "'>>'";
    case T_LT: return "'<'";
    case T_GT: return "'>'";
    case T_LE: return "'<='";
    case T_GE: return "'>='";
    case T_EQEQ: return "'=='";
    case T_NE: return "'!='";
    case T_ANDAND: return "'&&'";
    case T_OROR: return "'||'";
    case T_NOT: return "'!'";
    case T_ASSIGN: return "'='";
    case T_PLUSEQ: return "'+='";
    case T_MINUSEQ: return "'-='";
    case T_STAREQ: return "'*='";
    case T_SLASHEQ: return "'/='";
    case T_PCTEQ: return "'%='";
    case T_AMPEQ: return "'&='";
    case T_PIPEEQ: return "'|='";
    case T_CARETEQ: return "'^='";
    case T_SHLEQ: return "'<<='";
    case T_SHREQ: return "'>>='";
    case T_QUESTION: return "'?'";
    default: return "builtin type";
  }
}
