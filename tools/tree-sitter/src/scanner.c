/**
 * External scanner for the rho tree-sitter grammar.
 *
 * Three tokens come from here because the table-driven lexer cannot express
 * them:
 *
 * - STRING_CONTENT: a run of ordinary string-literal text. It stops at the
 *   closing quote, a backslash (escape sequences are table tokens), and a
 *   `$` that begins `${` (an interpolation). A `$` whose next character is
 *   not `{` is ordinary text, exactly like the compiler's interpolation scan.
 * - BYTES_CONTENT: the same run inside a `b"..."` literal, where `$` carries
 *   no interpolation meaning and is always ordinary text.
 * - BLOCK_COMMENT: a slash-star comment with arbitrary nesting, which no
 *   single regex can express.
 *
 * The scanner is stateless: every token it emits is scanned in one call, so
 * no serialization is needed.
 */

#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <stdint.h>

enum TokenType {
  STRING_CONTENT,
  BYTES_CONTENT,
  BLOCK_COMMENT,
};

void *tree_sitter_rho_external_scanner_create(void) { return NULL; }

void tree_sitter_rho_external_scanner_destroy(void *payload) {}

void tree_sitter_rho_external_scanner_reset(void *payload) {}

unsigned tree_sitter_rho_external_scanner_serialize(void *payload, char *buffer) {
  return 0;
}

void tree_sitter_rho_external_scanner_deserialize(void *payload, const char *buffer,
                                                  unsigned length) {}

/**
 * Scan one run of string or bytes content. Returns false when the very first
 * character starts something else (a quote, an escape, or an interpolation),
 * leaving the position untouched for the table-driven lexer.
 */
static bool scan_content(TSLexer *lexer, bool bytes) {
  bool advanced = false;
  while (lexer->lookahead) {
    if (lexer->lookahead == '"') {
      break;
    }
    if (lexer->lookahead == '\\') {
      // The escape sequence (or a stray backslash) is the next token.
      break;
    }
    if (!bytes && lexer->lookahead == '$') {
      // `${` opens an interpolation: end the run before the `$`. Any other
      // `$` is ordinary text.
      lexer->mark_end(lexer);
      lexer->advance(lexer, false);
      if (lexer->lookahead == '{') {
        return advanced;
      }
      lexer->mark_end(lexer);
      advanced = true;
      continue;
    }
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    advanced = true;
  }
  return advanced;
}

bool tree_sitter_rho_external_scanner_scan(void *payload, TSLexer *lexer,
                                           const bool *valid_symbols) {
  // The two content slots never share a parser state (a plain string and a
  // bytes literal open with different tokens), so the first valid one decides.
  if (valid_symbols[STRING_CONTENT]) {
    return scan_content(lexer, false);
  }
  if (valid_symbols[BYTES_CONTENT]) {
    return scan_content(lexer, true);
  }
  if (valid_symbols[BLOCK_COMMENT] && lexer->lookahead == '/') {
    lexer->advance(lexer, false);
    if (lexer->lookahead != '*') {
      return false;
    }
    lexer->advance(lexer, false);
    unsigned depth = 1;
    while (depth > 0 && lexer->lookahead) {
      if (lexer->lookahead == '/') {
        lexer->advance(lexer, false);
        if (lexer->lookahead == '*') {
          lexer->advance(lexer, false);
          depth++;
        }
      } else if (lexer->lookahead == '*') {
        lexer->advance(lexer, false);
        if (lexer->lookahead == '/') {
          lexer->advance(lexer, false);
          depth--;
        }
      } else {
        lexer->advance(lexer, false);
      }
    }
    lexer->mark_end(lexer);
    return true;
  }
  return false;
}
