// driver.c — verb orchestration.
//
// For now the verbs are stubs; each phase of TODO B replaces its
// stub with the real pipeline (lex -> parse -> load -> check ->
// fold -> emit, plus fmt / interpreter / test runners).

#include "rho.h"

static int not_implemented(const char *verb) {
  fprintf(stderr, "error: '%s' is not implemented yet (boot is under "
                  "construction)\n",
          verb);
  return 70;
}

int cmd_build(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("build");
}

int cmd_check_real(int argc, char **argv);

int cmd_check(int argc, char **argv) { return cmd_check_real(argc, argv); }

int cmd_fmt(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("fmt");
}

int cmd_run(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("run");
}

int cmd_test(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("test");
}

int cmd_dump_ast_real(int argc, char **argv);
int cmd_dump_ast(int argc, char **argv) { return cmd_dump_ast_real(argc, argv); }

int cmd_pkg(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("pkg");
}

// dump-ast verb (implemented here until the driver grows its own home)
#include "parse_i.h"
char *dump_module_to_str(Arena *ar, Module *m);
int cmd_dump_ast_real(int argc, char **argv) {
  if (argc < 1) {
    fprintf(stderr, "error: dump-ast needs a file\n");
    return 2;
  }
  Arena *ar = arena_new();
  Diag diag = {.ar = ar, .errors = 0};
  g_diag = &diag;
  jmp_buf jb;
  diag.abort = &jb;
  SrcFile *f = read_file(ar, argv[0]);
  if (!f) {
    fprintf(stderr, "error: cannot open '%s'\n", argv[0]);
    return 1;
  }
  if (setjmp(jb) != 0) return 1;
  Lexed *lx = lex_file(ar, f);
  Module *m = parse_module(ar, lx);
  printf("%s", dump_module_to_str(ar, m));
  return 0;
}


// check verb: load + check the program; exit 1 on any diagnostic
#include "mods.h"
#include "sem.h"
int cmd_check_real(int argc, char **argv) {
  if (argc < 1) {
    fprintf(stderr, "error: check needs a file\n");
    return 2;
  }
  Arena *ar = arena_new();
  Diag diag = {.ar = ar, .errors = 0};
  Diag *saved = g_diag;
  g_diag = &diag;
  jmp_buf jb;
  diag.abort = &jb;
  int rc = 0;
  if (setjmp(jb) != 0) {
    rc = 1;
  } else {
    ModGraph *g = load_program(ar, argv[0]);
    check_program(ar, g);
    if (diag.errors) rc = 1;
  }
  g_diag = saved;
  return rc;
}
