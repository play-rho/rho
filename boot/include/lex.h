// lex.h — tokens and the lexer surface.

#ifndef LEX_H
#define LEX_H

#include "rho.h"

typedef enum {
  T_EOF = 0,
  // literals and names
  T_INT,
  T_FLOAT,
  T_STRING,   // decoded bytes in sval/slen
  T_IDENT,    // name in sval
  // keywords
  T_FN, T_LET, T_MUT, T_CONST, T_STATIC, T_EXTERN, T_STRUCT, T_ENUM,
  T_TRAIT, T_IMPL, T_FOR, T_DYN, T_WEAK, T_TEST, T_USE, T_PUB, T_AS, T_IF, T_ELSE,
  T_WHILE, T_LOOP, T_MATCH, T_RETURN, T_DEFER, T_BREAK, T_CONTINUE, T_NEW,
  T_NULL, T_TRUE, T_FALSE, T_SELF,
  // builtin type words
  T_I8, T_I16, T_I32, T_I64, T_U8, T_U16, T_U32, T_U64, T_USIZE, T_F32,
  T_F64, T_BOOL, T_STRING_KW,
  // punctuation and operators
  T_LPAREN, T_RPAREN, T_LBRACE, T_RBRACE, T_LBRACK, T_RBRACK,
  T_COMMA, T_SEMI, T_COLON, T_DOT, T_DOTDOT, T_ELLIPSIS, T_ARROW, T_FATARROW,
  T_PLUS, T_MINUS, T_STAR, T_SLASH, T_PERCENT,
  T_AMP, T_PIPE, T_CARET, T_TILDE,
  T_SHL, T_SHR,
  T_LT, T_GT, T_LE, T_GE, T_EQEQ, T_NE,
  T_ANDAND, T_OROR, T_NOT,
  T_ASSIGN, T_PLUSEQ, T_MINUSEQ, T_STAREQ, T_SLASHEQ, T_PCTEQ,
  T_AMPEQ, T_PIPEEQ, T_CARETEQ, T_SHLEQ, T_SHREQ,
  T_QUESTION,
} TokKind;

const char *tok_spell(TokKind k); // human name for diagnostics

typedef struct {
  TokKind kind;
  Span span;    // start offset in the file
  uint64_t ival;  // T_INT mathematical value (low 64 bits)
  bool oom;       // T_INT does not fit u64 (never fits any consumer)
  double fval;    // T_FLOAT value as f64
  Sym sval;       // T_IDENT name / T_STRING bytes (NUL-terminated)
  size_t slen;    // T_STRING byte length
  bool raw;       // T_STRING came from a triple-quoted literal
} Token;

// Comment side-table (never tokens; fmt replays them verbatim).
typedef struct {
  size_t off;       // byte offset of '//'
  size_t line;      // 1-based line
  const char *text; // verbatim, including '//', without the newline
  size_t len;
} Comment;

typedef struct {
  Arena *ar;
  SrcFile *file;
  Token *toks;
  size_t ntoks, cap;
  Comment *comments;
  size_t ncomments, ccap;
} Lexed;

// Lexes the whole file; on error reports and longjmps/exits (diag law).
Lexed *lex_file(Arena *ar, SrcFile *file);

#endif // LEX_H
