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

int cmd_check(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("check");
}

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

int cmd_dump_ast(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("dump-ast");
}

int cmd_pkg(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("pkg");
}
