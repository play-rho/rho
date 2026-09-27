// driver.c — verb orchestration.
//
// For now the verbs are stubs; each phase of TODO B replaces its
// stub with the real pipeline (lex -> parse -> load -> check ->
// fold -> emit, plus fmt / interpreter / test runners).

#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#include "rho.h"

static int not_implemented(const char *verb) {
  fprintf(stderr, "error: '%s' is not implemented yet (boot is under "
                  "construction)\n",
          verb);
  return 70;
}

int cmd_build_real(int argc, char **argv);
int cmd_build(int argc, char **argv) { return cmd_build_real(argc, argv); }

int cmd_check_real(int argc, char **argv);

int cmd_check(int argc, char **argv) { return cmd_check_real(argc, argv); }

int cmd_fmt(int argc, char **argv) {
  (void)argc;
  (void)argv;
  return not_implemented("fmt");
}

int cmd_run_real(int argc, char **argv);
int cmd_run(int argc, char **argv) { return cmd_run_real(argc, argv); }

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


// build/run verbs: the full pipeline — load, check, emit, serialize;
// run executes the image in the in-process interpreter.
#include "mods.h"
#include "sem.h"
#include "emit.h"
#include "interp.h"
// debug verb: run $w_ftoa over an f64 given as 16 hex digits; dumps
// the result plus the digits cells and string for debugging
#include "wasm.h"
#include "kernel.h"
int cmd_debug_ftoa(int argc, char **argv) {
  if (argc < 1) {
    fprintf(stderr, "usage: debug-ftoa <16-hex-bits> [sig]\n");
    return 2;
  }
  uint64_t bits = strtoull(argv[0], NULL, 16);
  int sig = argc > 1 ? atoi(argv[1]) : 17;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_F64_CONST);
  uint8_t fb[8];
  memcpy(fb, &bits, 8);
  for (int i = 0; i < 8; i++) buf_putc(&t->body, (char)fb[i]);
  wop_i32(t, OP_I32_CONST, sig);
  wcall(t, k.ftoa);
  uint32_t p = (uint32_t)(t->nparams + t->nlocals);
  wlocal(t, VT_I64);
  wset_local(t, p);
  wop_i32(t, OP_I32_CONST, 1);
  wget_local(t, p);
  wop_i64(t, OP_I64_CONST, 32);
  wop(t, OP_I64_SHR_U);
  wop(t, OP_I32_WRAP_I64);
  wget_local(t, p);
  wop(t, OP_I32_WRAP_I64);
  wcall(t, k.write);
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x2A0);
  wop_i32(t, OP_I32_CONST, 16);
  wcall(t, k.write);
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x600);
  wop_i32(t, OP_I32_CONST, 25);
  wcall(t, k.write);
  wop_i32(t, OP_I32_CONST, 0);
  wcall(t, k.exit);
  wunreachable(t);
  wend(t);
  wmod_set_start(m, t);
  Buf out;
  buf_init(&out);
  size_t len = wmod_serialize(m, &out);
  uint8_t *img = malloc(len ? len : 1);
  if (len) memcpy(img, out.p, len);
  buf_free(&out);
  FILE *dbg = fopen("/tmp/ftoa.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}


static uint8_t *compile_file(Arena *ar, const char *path, size_t *out_len,
                             int *rc) {
  Diag diag = {.ar = ar, .errors = 0};
  Diag *saved = g_diag;
  g_diag = &diag;
  jmp_buf jb;
  diag.abort = &jb;
  uint8_t *img = NULL;
  if (setjmp(jb) != 0) {
    *rc = 1;
  } else {
    ModGraph *g = load_program(ar, path);
    check_program(ar, g);
    img = emit_program(ar, g, out_len);
    *rc = diag.errors ? 1 : 0;
  }
  g_diag = saved;
  return img;
}

int cmd_build_real(int argc, char **argv) {
  const char *file = NULL, *out = NULL;
  for (int i = 0; i < argc; i++) {
    if (strncmp(argv[i], "-o", 2) == 0 && argv[i][2] == '=')
      out = argv[i] + 3;
    else if (i + 1 < argc && strcmp(argv[i], "-o") == 0)
      out = argv[++i];
    else if (!file)
      file = argv[i];
  }
  if (!file) {
    fprintf(stderr, "error: build needs an entry file\n");
    return 2;
  }
  if (!out) out = "a.wasm";
  Arena *ar = arena_new();
  size_t len = 0;
  int rc = 0;
  uint8_t *img = compile_file(ar, file, &len, &rc);
  if (rc || !img) return rc;
  // executable outputs go through a temp file and rename
  char tmp[512];
  snprintf(tmp, sizeof tmp, "%s.tmp%d", out, (int)getpid());
  FILE *f = fopen(tmp, "wb");
  if (!f) {
    fprintf(stderr, "error: cannot write '%s'\n", out);
    return 1;
  }
  fwrite(img, 1, len, f);
  fclose(f);
  if (rename(tmp, out) != 0) {
    fprintf(stderr, "error: cannot move '%s' into place\n", out);
    unlink(tmp);
    return 1;
  }
  return 0;
}

int cmd_run_real(int argc, char **argv) {
  if (argc < 1) {
    fprintf(stderr, "error: run needs an entry file\n");
    return 2;
  }
  Arena *ar = arena_new();
  size_t len = 0;
  int rc = 0;
  uint8_t *img = compile_file(ar, argv[0], &len, &rc);
  if (rc || !img) return rc;
  return interp_run(img, len);
}
