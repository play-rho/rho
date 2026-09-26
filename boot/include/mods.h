// mods.h — the module graph loader (spec/module-system.md).

#ifndef MODS_H
#define MODS_H

#include "ast.h"

typedef struct ModGraph {
  Arena *ar;
  Module *root;      // entry module
  Module *prelude;   // the implicit prelude module
  const char *entry_dir;
  Module **loaded;   // BFS order (root first)
  size_t nloaded;
  Map by_path;       // path string -> Module*
  Map by_pkg_dir;    // package dir  -> Package*
} ModGraph;

// The embedded prelude as a module (path "<prelude>", prelude status).
Module *load_prelude(Arena *ar);

// Parses the entry file and transitively loads every `use`d module.
// Refusals are diagnostics (exit-1 semantics via the diag law).
ModGraph *load_program(Arena *ar, const char *entry_path);

// The reserved std/ root: <exe-dir>/../std (compile-time override
// via RHO_STD_PATH). Never an environment variable at run time.
const char *std_root(Arena *ar);

#endif // MODS_H
