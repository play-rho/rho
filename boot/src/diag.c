// diag.c — diagnostics rendering and state.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "diag.h"

#include <stdarg.h>

typedef struct {
    const char *name, *text;   // normalized (\n-only) source text
} DiagFile;

static DiagFile *files;
static int  err_count;
static bool usage_flag;

static char *sink_buf;
static usize sink_cap, sink_len;
static bool capturing;
static bool warnings_on = true;   // W.D7a: --no-warn mutes
static int hold_depth;           // W.0.2.3i2: probe suppression

static void emit_raw(const char *s, usize n) {
    if (capturing) {
        if (sink_len >= sink_cap) return;
        usize take = n;
        if (take > sink_cap - sink_len - 1) take = sink_cap - sink_len - 1;
        memcpy(sink_buf + sink_len, s, take);
        sink_len += take;
        sink_buf[sink_len] = 0;
    } else {
        fwrite(s, 1, n, stderr);
    }
}

static void emit_str(const char *s) { emit_raw(s, strlen(s)); }

static void emit_fmt(const char *fmt, va_list ap) {
    char buf[1024];
    int n = vsnprintf(buf, sizeof buf, fmt, ap);
    if (n < 0) n = 0;
    usize un = (usize)n < sizeof buf - 1 ? (usize)n : sizeof buf - 1;
    emit_raw(buf, un);
}

// Byte line/column of `off` within the registered file (1-based).
static void file_line_col(const char *file, u32 off, int *line, int *col) {
    *line = 1;
    *col = 1;
    for (usize e = 0; e < ALEN(files); e++) {
        if (strcmp(files[e].name, file) != 0) continue;
        const char *t = files[e].text;
        u32 i = 0, ln = 1, line_start = 0;
        while (t[i] && i < off) {
            if (t[i] == '\n') {
                ln++;
                line_start = i + 1;
            }
            i++;
        }
        *line = (int)ln;
        *col = (int)(off - line_start) + 1;
        return;
    }
}

void diag_register_file(const char *name, const char *text) {
    for (usize e = 0; e < ALEN(files); e++) {
        if (strcmp(files[e].name, name) == 0) {
            files[e].text = text;   // re-registration replaces (tests, replays)
            return;
        }
    }
    DiagFile f = { .name = arena_strdup(g_ar, name),
                   .text = text };
    APUSH(files, f);
}

void diag_err(Span sp, const char *fmt, ...) {
    if (hold_depth > 0) return;
    if (sp.file) {
        int line, col;
        file_line_col(sp.file, sp.off, &line, &col);
        char loc[512];
        int n = snprintf(loc, sizeof loc, "%s:%d:%d: error: ",
                         sp.file, line, col);
        emit_str(n > 0 ? loc : "error: ");
    } else {
        emit_str("rho: error: ");
    }
    va_list ap;
    va_start(ap, fmt);
    emit_fmt(fmt, ap);
    va_end(ap);
    emit_str("\n");
    err_count++;
}

int diag_errors(void) { return err_count; }

// W.D7a: the advisory channel — same rendering, zero severity.
// A warning never feeds diag_errors(), so the driver's exit codes
// and the 0.2.0 floor cannot see it.
void diag_warn(Span sp, const char *fmt, ...) {
    if (!warnings_on || hold_depth > 0) return;
    if (sp.file) {
        int line, col;
        file_line_col(sp.file, sp.off, &line, &col);
        char loc[512];
        int n = snprintf(loc, sizeof loc, "%s:%d:%d: warning: ",
                         sp.file, line, col);
        emit_str(n > 0 ? loc : "warning: ");
    } else {
        emit_str("rho: warning: ");
    }
    va_list ap;
    va_start(ap, fmt);
    emit_fmt(fmt, ap);
    va_end(ap);
    emit_str("\n");
}

void diag_set_warnings(bool on) { warnings_on = on; }

// Byte line/column of `off` within the registered file (1-based);
// 1:1 when the file is unknown (LSP + tests reuse the renderer).
void diag_line_col(const char *file, u32 off, int *line, int *col) {
    file_line_col(file, off, line, col);
}
bool diag_usage_hit(void) { return usage_flag; }

void diag_usage(const char *fmt, ...) {
    emit_str("rho: ");
    va_list ap;
    va_start(ap, fmt);
    emit_fmt(fmt, ap);
    va_end(ap);
    emit_str("\n");
    usage_flag = true;
}

void diag_say(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    emit_fmt(fmt, ap);
    va_end(ap);
    emit_str("\n");
}

void diag_set_sink(char *buf, usize cap) {
    sink_buf = buf;
    sink_cap = cap;
    sink_len = 0;
    capturing = buf != NULL;
    if (buf && cap) buf[0] = 0;
}

void diag_reset(void) {
    files = NULL;
    err_count = 0;
    usage_flag = false;
    capturing = false;
    sink_buf = NULL;
    sink_cap = sink_len = 0;
    warnings_on = true;
    hold_depth = 0;
}

void diag_forget_files(void) {
    files = NULL;
}

// W.0.2.3i2: the probe channel — see diag.h. Depth pairs must nest;
// a stray end is clamped so a checker bug cannot mute the suite.
void diag_hold_begin(void) { hold_depth++; }
void diag_hold_end(void) { if (hold_depth > 0) hold_depth--; }
