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

// collects --set overrides (both "--set name=value" and
// "--set=name=value"); returns the remaining args (count in *nrest,
// file first). *sets is malloc'd (caller frees).
static char **split_set_args(int argc, char **argv, SetArg **sets,
                             size_t *nsets, int *nrest) {
  char **rest = malloc((size_t)argc * sizeof(char *));
  SetArg *out = malloc((size_t)argc * sizeof(SetArg));
  int nr = 0;
  size_t nout = 0;
  for (int i = 0; i < argc; i++) {
    const char *kv = NULL;
    if (strncmp(argv[i], "--set=", 6) == 0) kv = argv[i] + 6;
    else if (strcmp(argv[i], "--set") == 0 && i + 1 < argc) kv = argv[++i];
    if (kv) {
      const char *eq = strchr(kv, '=');
      if (!eq || eq == kv) {
        fprintf(stderr, "error: --set needs name=value (got '%s')\n", kv);
        exit(2);
      }
      size_t nlen = (size_t)(eq - kv);
      char *name = malloc(nlen + 1);
      memcpy(name, kv, nlen);
      name[nlen] = 0;
      out[nout].name = sym_cstr(NULL, name);
      out[nout].text = eq + 1;
      out[nout].consumed = false;
      nout++;
      free(name);
    } else {
      rest[nr++] = argv[i];
    }
  }
  *sets = out;
  *nsets = nout;
  *nrest = nr;
  return rest;
}

static int set_refusal_rc(const char *set_err) {
  if (set_err && set_err[0]) {
    fprintf(stderr, "error: %s\n", set_err);
    return 2;
  }
  return 0;
}

int cmd_check_real(int argc, char **argv) {
  if (argc < 1) {
    fprintf(stderr, "error: check needs a file\n");
    return 2;
  }
  SetArg *sets = NULL;
  size_t nsets = 0;
  int nargs = 0;
  char **rest = split_set_args(argc, argv, &sets, &nsets, &nargs);
  if (nargs < 1) {
    fprintf(stderr, "error: check needs a file\n");
    return 2;
  }
  Arena *ar = arena_new();
  Diag diag = {.ar = ar, .errors = 0};
  Diag *saved = g_diag;
  g_diag = &diag;
  jmp_buf jb;
  diag.abort = &jb;
  char set_err[256] = {0};
  int rc = 0;
  if (setjmp(jb) != 0) {
    rc = 1;
  } else {
    ModGraph *g = load_program(ar, rest[0]);
    check_program(ar, g, sets, nsets, set_err);
    if (set_err[0]) rc = 2;
    else if (diag.errors) rc = 1;
  }
  if (rc == 2) set_refusal_rc(set_err);
  g_diag = saved;
  free(sets);
  free(rest);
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
// debug: run $w_fl_digits directly (mant, e, sig) and dump the
// cells + digit string, isolating the digits stage
extern void kernel_float_debug_digits(WModule * m, WFunc ** digits);
int cmd_debug_fcells(int argc, char **argv) {
  if (argc < 1) return 2;
  uint64_t bits = strtoull(argv[0], NULL, 16);
  int sig = argc > 1 ? atoi(argv[1]) : 17;
  uint64_t mant = bits & 0xFFFFFFFFFFFFF;
  int expb = (int)((bits >> 52) & 0x7FF);
  int e = expb ? expb - 1075 : -1074;
  if (expb) mant |= 1ULL << 52;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  WFunc *dig = NULL;
  kernel_float_debug_digits(m, &dig);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wop(t, OP_I64_CONST);
  w_leb_i64(t, (int64_t)mant);
  wop_i32(t, OP_I32_CONST, e);
  wop_i32(t, OP_I32_CONST, sig);
  wcall(t, dig);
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
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}

// debug: digits + round (no assemble); dump cells and S
extern void kernel_float_debug_digits(WModule * m, WFunc ** digits);
extern void kernel_float_debug_round(WModule * m, WFunc ** round);
int cmd_debug_fround(int argc, char **argv) {
  if (argc < 1) return 2;
  uint64_t bits = strtoull(argv[0], NULL, 16);
  int sig = argc > 1 ? atoi(argv[1]) : 17;
  uint64_t mant = bits & 0xFFFFFFFFFFFFF;
  int expb = (int)((bits >> 52) & 0x7FF);
  int e = expb ? expb - 1075 : -1074;
  if (expb) mant |= 1ULL << 52;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  WFunc *dig = NULL, *rnd = NULL;
  kernel_float_debug_digits(m, &dig);
  kernel_float_debug_round(m, &rnd);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wop(t, OP_I64_CONST);
  w_leb_i64(t, (int64_t)mant);
  wop_i32(t, OP_I32_CONST, e);
  wop_i32(t, OP_I32_CONST, sig);
  wcall(t, dig);
  // dump S right after digits (before round)
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x600);
  wop_i32(t, OP_I32_CONST, 25);
  wcall(t, k.write);
  // round(FL_S, nd-cell, sig, N-cell, sticky-cell)
  wop_i32(t, OP_I32_CONST, 0x600);
  wop_i32(t, OP_I32_CONST, 0x2A0);
  wmem(t, OP_I32_LOAD, 2, 0);
  wop_i32(t, OP_I32_CONST, sig);
  wop_i32(t, OP_I32_CONST, 0x2A8);
  wmem(t, OP_I32_LOAD, 2, 0);
  wop_i32(t, OP_I32_CONST, 0x2AC);
  wmem(t, OP_I32_LOAD, 2, 0);
  wcall(t, rnd);
  wop_i32(t, OP_I32_CONST, 0x2A0);
  wmem(t, OP_I32_STORE, 2, 0);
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
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}

// debug: mant at FL_BIG (zeroed inline), shl(FL_BIG, 39, e), dump
extern void kernel_float_debug_shl(WModule * m, WFunc ** shl, WFunc ** slide);
int cmd_debug_fshl(int argc, char **argv) {
  if (argc < 1) return 2;
  uint64_t bits = strtoull(argv[0], NULL, 16);
  uint64_t mant = bits & 0xFFFFFFFFFFFFF;
  int expb = (int)((bits >> 52) & 0x7FF);
  int e = expb ? expb - 1075 : -1074;
  if (expb) mant |= 1ULL << 52;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  WFunc *shl = NULL, *slide = NULL;
  kernel_float_debug_shl(m, &shl, &slide);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wlocal(t, VT_I32); // 0: i
  // zero 40 words
  wop_i32(t, OP_I32_CONST, 0);
  wset_local(t, 0);
  wloop(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 2);
  wop(t, OP_I32_SHL);
  wop(t, OP_I32_ADD);
  wop_i32(t, OP_I32_CONST, 0);
  wmem(t, OP_I32_STORE, 2, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_I32_ADD);
  wset_local(t, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 40);
  wop(t, OP_I32_LT_U);
  wbr_if(t, 0);
  wend(t);
  // mant words
  wop_i32(t, OP_I32_CONST, 0x200);
  wop(t, OP_I64_CONST);
  w_leb_i64(t, (int64_t)mant);
  wmem(t, OP_I64_STORE, 3, 0);
  // shl(FL_BIG, 39, e)
  wop_i32(t, OP_I32_CONST, 0x200);
  wop_i32(t, OP_I32_CONST, 39);
  wop_i32(t, OP_I32_CONST, e);
  wcall(t, shl);
  // dump
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop_i32(t, OP_I32_CONST, 160);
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
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}

// debug: seed F at FL_BIG, pull N digits, dump words + digits
extern void kernel_float_debug_digit(WModule * m, WFunc ** digit);
int cmd_debug_fdigit(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: debug-fdigit <mant-hex> <fbits> <npulls>\n");
    return 2;
  }
  uint64_t mantv = strtoull(argv[0], NULL, 16);
  int fbits = atoi(argv[1]);
  int pulls = atoi(argv[2]);
  int words = (fbits >> 5) + 1;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  WFunc *dig = NULL;
  kernel_float_debug_digit(m, &dig);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wlocal(t, VT_I32); // 0: i
  wlocal(t, VT_I32); // 1: digit accumulator (4 digits per byte-ish)
  // zero words+2
  wop_i32(t, OP_I32_CONST, 0);
  wset_local(t, 0);
  wloop(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 2);
  wop(t, OP_I32_SHL);
  wop(t, OP_I32_ADD);
  wop_i32(t, OP_I32_CONST, 0);
  wmem(t, OP_I32_STORE, 2, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_I32_ADD);
  wset_local(t, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, words + 2);
  wop(t, OP_I32_LT_U);
  wbr_if(t, 0);
  wend(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop(t, OP_I64_CONST);
  w_leb_i64(t, (int64_t)mantv);
  wmem(t, OP_I64_STORE, 3, 0);
  // pull `pulls` digits; write each as a byte at 0x500+i
  wop_i32(t, OP_I32_CONST, 0);
  wset_local(t, 0);
  wloop(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop_i32(t, OP_I32_CONST, words);
  wop_i32(t, OP_I32_CONST, fbits);
  wcall(t, dig);
  wset_local(t, 1);
  wop_i32(t, OP_I32_CONST, 0x500);
  wget_local(t, 0);
  wop(t, OP_I32_ADD);
  wget_local(t, 1);
  wop_i32(t, OP_I32_CONST, 48);
  wop(t, OP_I32_ADD);
  wmem(t, OP_I32_STORE8, 0, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_I32_ADD);
  wset_local(t, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, pulls);
  wop(t, OP_I32_LT_U);
  wbr_if(t, 0);
  wend(t);
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x500);
  wop_i32(t, OP_I32_CONST, pulls);
  wcall(t, k.write);
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop_i32(t, OP_I32_CONST, (words + 2) * 4);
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
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}

// debug: value at FL_BIG, divmod pulls, dump digits + words
extern void kernel_float_debug_divmod(WModule * m, WFunc ** dm, WFunc ** iz);
int cmd_debug_fdmod(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: debug-fdmod <value-hex> <npulls> [words]\n");
    return 2;
  }
  uint64_t value = strtoull(argv[0], NULL, 16);
  int pulls = atoi(argv[1]);
  int words = argc > 2 ? atoi(argv[2]) : 39;
  Arena *ar = arena_new();
  WModule *m = wmod_new(ar);
  Kfns k;
  kernel_emit(m, &k);
  extern void em_finalize_drop_dispatch(Kfns * kf);
  em_finalize_drop_dispatch(&k);
  WFunc *dm = NULL, *iz = NULL;
  kernel_float_debug_divmod(m, &dm, &iz);
  static ValType no_params[1];
  WFunc *t = wfunc_new(m, "$t", no_params, 0, NULL, 0);
  wlocal(t, VT_I32); // 0: i
  wlocal(t, VT_I32); // 1: digit temp
  wop_i32(t, OP_I32_CONST, 0);
  wset_local(t, 0);
  wloop(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 2);
  wop(t, OP_I32_SHL);
  wop(t, OP_I32_ADD);
  wop_i32(t, OP_I32_CONST, 0);
  wmem(t, OP_I32_STORE, 2, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_I32_ADD);
  wset_local(t, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 40);
  wop(t, OP_I32_LT_U);
  wbr_if(t, 0);
  wend(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop(t, OP_I64_CONST);
  w_leb_i64(t, (int64_t)value);
  wmem(t, OP_I64_STORE, 3, 0);
  wop_i32(t, OP_I32_CONST, 0);
  wset_local(t, 0);
  wloop(t);
  wop_i32(t, OP_I32_CONST, 0x200);
  wop_i32(t, OP_I32_CONST, words);
  wcall(t, dm);
  wset_local(t, 1);
  wop_i32(t, OP_I32_CONST, 0x500);
  wget_local(t, 0);
  wop(t, OP_I32_ADD);
  wget_local(t, 1);
  wop_i32(t, OP_I32_CONST, 48);
  wop(t, OP_I32_ADD);
  wmem(t, OP_I32_STORE8, 0, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, 1);
  wop(t, OP_I32_ADD);
  wset_local(t, 0);
  wget_local(t, 0);
  wop_i32(t, OP_I32_CONST, pulls);
  wop(t, OP_I32_LT_U);
  wbr_if(t, 0);
  wend(t);
  wop_i32(t, OP_I32_CONST, 1);
  wop_i32(t, OP_I32_CONST, 0x500);
  wop_i32(t, OP_I32_CONST, pulls);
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
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}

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
                             int *rc, SetArg *sets, size_t nsets,
                             char *set_err) {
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
    check_program(ar, g, sets, nsets, set_err);
    if (set_err[0]) {
      *rc = 2;
      g_diag = saved;
      return NULL;
    }
    img = emit_program(ar, g, out_len);
    *rc = diag.errors ? 1 : 0;
  }
  g_diag = saved;
  return img;
}

int cmd_build_real(int argc, char **argv) {
  SetArg *sets = NULL;
  size_t nsets = 0;
  int nargs = 0;
  char **rest = split_set_args(argc, argv, &sets, &nsets, &nargs);
  const char *file = NULL, *out = NULL;
  for (int i = 0; i < nargs; i++) {
    if (strncmp(rest[i], "-o", 2) == 0 && rest[i][2] == '=')
      out = rest[i] + 3;
    else if (i + 1 < nargs && strcmp(rest[i], "-o") == 0)
      out = rest[++i];
    else if (!file)
      file = rest[i];
  }
  if (!file) {
    fprintf(stderr, "error: build needs an entry file\n");
    return 2;
  }
  if (!out) out = "a.wasm";
  Arena *ar = arena_new();
  size_t len = 0;
  int rc = 0;
  char set_err[256] = {0};
  uint8_t *img = compile_file(ar, file, &len, &rc, sets, nsets, set_err);
  if (rc == 2) set_refusal_rc(set_err);
  free(sets);
  free(rest);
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
  SetArg *sets = NULL;
  size_t nsets = 0;
  int nargs = 0;
  char **rest = split_set_args(argc, argv, &sets, &nsets, &nargs);
  if (nargs < 1) {
    fprintf(stderr, "error: run needs an entry file\n");
    return 2;
  }
  Arena *ar = arena_new();
  size_t len = 0;
  int rc = 0;
  char set_err[256] = {0};
  uint8_t *img = compile_file(ar, rest[0], &len, &rc, sets, nsets, set_err);
  if (rc == 2) set_refusal_rc(set_err);
  free(sets);
  free(rest);
  if (rc || !img) return rc;
  FILE *dbg = fopen("/tmp/dbg.wasm", "wb");
  if (dbg) { fwrite(img, 1, len, dbg); fclose(dbg); }
  return interp_run(img, len);
}
