// main.c — CLI entry: verb dispatch and global flags.

#include "rho.h"

int selftest_main(void);
int cmd_build(int argc, char **argv);
int cmd_check(int argc, char **argv);
int cmd_fmt(int argc, char **argv);
int cmd_run(int argc, char **argv);
int cmd_test(int argc, char **argv);
int cmd_dump_ast(int argc, char **argv);
int cmd_debug_ftoa(int argc, char **argv);
int cmd_debug_fcells(int argc, char **argv);
int cmd_debug_fround(int argc, char **argv);
int cmd_debug_fshl(int argc, char **argv);
int cmd_debug_fdigit(int argc, char **argv);
int cmd_debug_fdmod(int argc, char **argv);
int cmd_pkg(int argc, char **argv);

static void usage(FILE *out) {
  fputs(
      "rho — the boot compiler (rho -> wasm32-wasi)\n"
      "\n"
      "usage:\n"
      "  rho build <file.rho> [-o out.wasm] [--set name=value]... [-g] [--emit-wat]\n"
      "  rho run   <file.rho> [--set name=value]...\n"
      "  rho check <file.rho> [--set name=value]...\n"
      "  rho fmt   <file.rho>...\n"
      "  rho test  <path>... [filter]\n"
      "  rho pkg   <init|add|install|lock|vendor|build> ...\n"
      "  rho dump-ast <file.rho>\n"
      "  rho --selftest\n",
      out);
}

int main(int argc, char **argv) {
  if (argc < 2) {
    usage(stderr);
    return 2;
  }
  const char *verb = argv[1];
  if (strcmp(verb, "--selftest") == 0) return selftest_main();
  if (strcmp(verb, "--help") == 0 || strcmp(verb, "-h") == 0) {
    usage(stdout);
    return 0;
  }
  int rc;
  if (strcmp(verb, "build") == 0) rc = cmd_build(argc - 2, argv + 2);
  else if (strcmp(verb, "run") == 0) rc = cmd_run(argc - 2, argv + 2);
  else if (strcmp(verb, "check") == 0) rc = cmd_check(argc - 2, argv + 2);
  else if (strcmp(verb, "fmt") == 0) rc = cmd_fmt(argc - 2, argv + 2);
  else if (strcmp(verb, "test") == 0) rc = cmd_test(argc - 2, argv + 2);
  else if (strcmp(verb, "pkg") == 0) rc = cmd_pkg(argc - 2, argv + 2);
  else if (strcmp(verb, "dump-ast") == 0) rc = cmd_dump_ast(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-ftoa") == 0) rc = cmd_debug_ftoa(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-fcells") == 0) rc = cmd_debug_fcells(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-fround") == 0) rc = cmd_debug_fround(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-fshl") == 0) rc = cmd_debug_fshl(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-fdigit") == 0) rc = cmd_debug_fdigit(argc - 2, argv + 2);
  else if (strcmp(verb, "debug-fdmod") == 0) rc = cmd_debug_fdmod(argc - 2, argv + 2);
  else {
    fprintf(stderr, "error: unknown verb '%s'\n", verb);
    usage(stderr);
    return 2;
  }
  return rc;
}
