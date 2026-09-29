// driver.c — verb implementations.
//
// The pipeline arrives with the waves; until its wave lands a verb
// refuses honestly with exit 1 (a usage-shaped problem would be a
// lie — the invocation is valid, the compiler is not done).
// Exception: --dump-ast is a debug verb over the parse alone and is
// green from B2.1 on.

#include "driver.h"
#include "diag.h"
#include "parse.h"
#include "mods.h"
#include "check.h"

#include <errno.h>

// Read a source file: raw bytes, NUL-free (a NUL in source is a
// named diagnostic, not a silent truncation).
static char *load_source(const char *path) {
    FILE *f = fopen(path, "rb");
    if (!f) {
        diag_usage("cannot read '%s': %s", path, strerror(errno));
        return NULL;
    }
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n < 0) {
        fclose(f);
        diag_usage("cannot read '%s'", path);
        return NULL;
    }
    char *buf = arena_alloc(g_ar, (usize)n + 1, 1);
    usize got = fread(buf, 1, (usize)n, f);
    fclose(f);
    buf[got] = 0;
    if (strlen(buf) != got) {
        diag_err(SPAN_NONE, "source file '%s' contains a NUL byte", path);
        return NULL;
    }
    return buf;
}

static ParsedFile *parse_path(const Cli *c) {
    const char *path = c->paths[0];
    char *raw = load_source(path);
    if (!raw) return NULL;
    char *norm = lex_normalize(raw);
    if (!norm) return NULL;
    diag_register_file(path, norm);
    ParsedFile *pf = parse_file(path, norm);
    return pf;
}

static int not_yet(const char *verb, const char *wave) {
    diag_say("rho: %s is not implemented yet (%s)", verb, wave);
    return 1;
}

int drv_build(const Cli *c) { (void)c; return not_yet("build", "the pipeline lands with B6.3"); }
int drv_run(const Cli *c)   { (void)c; return not_yet("run",   "the pipeline lands with B6.3"); }

int drv_check(const Cli *c) {
    if (c->flag_ast) {
        ParsedFile *pf = parse_path(c);
        if (!pf) return diag_usage_hit() ? 2 : 1;
        const char *dump = dump_file(pf);
        fputs(dump, stdout);
        return pf->ok && diag_errors() == 0 ? 0 : 1;
    }
    // the full check: load the module graph and run the checker
    const char *path = c->paths[0];
    char *raw = load_source(path);
    if (!raw) return 2;
    (void)raw;
    ModGraph *g = mods_load(path);
    if (!g->ok) return diag_usage_hit() ? 2 : 1;
    const char **names = NULL, **values = NULL;
    for (usize i = 0; i < ALEN(c->sets); i++) {
        const char *n = c->sets[i].key;
        const char *v = c->sets[i].val;
        APUSH(names, n);
        APUSH(values, v);
    }
    if (!check_graph_set(g, names, values, ALEN(c->sets))) {
        return diag_usage_hit() ? 2 : 1;
    }
    return 0;
}

int drv_fmt(const Cli *c)   { (void)c; return not_yet("fmt",   "the printer lands with B8.1"); }
int drv_test(const Cli *c)  { (void)c; return not_yet("test",  "the runner lands with B8.2"); }
