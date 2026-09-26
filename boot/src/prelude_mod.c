// prelude_mod.c — the implicit prelude module: the embedded prelude
// source parsed as a virtual file with prelude status.

#include "mods.h"
#include "parse.h"

extern const char PRELUDE_SRC[];

Module *load_prelude(Arena *ar) {
  SrcFile *f = arena_zalloc(ar, sizeof(SrcFile), 8);
  f->path = "<prelude>";
  f->text = arena_strn(ar, PRELUDE_SRC, strlen(PRELUDE_SRC));
  f->len = strlen(f->text);
  Lexed *lx = lex_file(ar, f);
  Module *m = parse_module(ar, lx);
  m->is_prelude = true;
  m->dir = "<prelude>";
  return m;
}
