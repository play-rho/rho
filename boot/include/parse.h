// parse.h — the parser's public face (B2.1/B2.2/B2.3).
//
// parse_file lexes + parses one normalized module source into a
// ParsedFile: the declaration list (AST), the comment side-table,
// and the per-construct end_line stamps fmt replays from. Returns
// false when diagnostics were recorded; the tree holds everything
// that did parse (recovery skips to statement/declaration seams).

#ifndef PARSE_H
#define PARSE_H

#include "ast.h"
#include "lex.h"

typedef struct {
    const char *fname;
    Node **decls;
    Comment *comments;   // fmt's side-table (syntax §1)
    bool ok;
} ParsedFile;

ParsedFile *parse_file(const char *fname, const char *norm_text);

// The deterministic --dump-ast text for a parsed file (dump.c).
const char *dump_file(ParsedFile *pf);
// The --dump-tokens token stream (H0.1): one token per line over
// normalized text. NULL when the lexer refused.
const char *dump_tokens(const char *fname, const char *norm);

// Expression entry points exposed for tests and the checker.
Node *parse_expr_string(const char *fname, const char *norm_text, bool *ok);

#endif // PARSE_H

// fmt.c — the canonical printer (B8.1). Returns arena-free malloc'd
// bytes (caller frees); NULL only on internal overflow paths.
char *fmt_parsed_file(ParsedFile *pf, const char *norm_text);
