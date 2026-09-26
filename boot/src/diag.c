// diag.c — deterministic diagnostics.
//
// One-shot semantics: the first error is reported and the compile
// aborts (longjmp to the driver's recovery point, or exit(1) when
// none is installed). Messages carry file:line:col with 1-based
// line and column counted in bytes.

#include "rho.h"

Diag *g_diag = NULL;

static void span_line_col(Span at, size_t *line, size_t *col) {
  *line = 1;
  *col = 1;
  if (!at.f || at.off == (size_t)-1) return;
  if (at.off > at.f->len) at.off = at.f->len;
  for (size_t i = 0; i < at.off; i++) {
    if (at.f->text[i] == '\n') {
      (*line)++;
      *col = 1;
    } else {
      (*col)++;
    }
  }
}

static void report(const char *msg) {
  fprintf(stderr, "%s\n", msg);
  fflush(stderr);
}

void d_err_raw(const char *msg) {
  if (g_diag) {
    g_diag->errors++;
    report(msg);
    if (g_diag->abort) longjmp(*g_diag->abort, 1);
  }
  report(msg);
  exit(1);
}

void d_err(Span at, const char *fmt, ...) {
  if (g_diag && g_diag->quiet) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g_diag->quiet_msg, sizeof g_diag->quiet_msg, fmt, ap);
    va_end(ap);
    longjmp(g_diag->quiet_jb, 1);
  }
  Buf b;
  buf_init(&b);
  if (at.f && at.off != (size_t)-1) {
    size_t line, col;
    span_line_col(at, &line, &col);
    buf_printf(&b, "%s:%zu:%zu: error: ", at.f->path, line, col);
  } else {
    buf_puts(&b, "error: ");
  }
  va_list ap;
  va_start(ap, fmt);
  char tmp[1];
  int n = vsnprintf(tmp, 0, fmt, ap);
  va_end(ap);
  if (n > 0) {
    buf_reserve(&b, (size_t)n + 1);
    va_start(ap, fmt);
    vsnprintf(b.p + b.len, (size_t)n + 1, fmt, ap);
    va_end(ap);
    b.len += (size_t)n;
  }
  buf_putc(&b, '\n');
  fwrite(b.p, 1, b.len, stderr);
  fflush(stderr);
  buf_free(&b);
  if (g_diag) {
    g_diag->errors++;
    if (g_diag->abort) longjmp(*g_diag->abort, 1);
  }
  exit(1);
}
