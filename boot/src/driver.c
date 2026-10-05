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
#include "emit.h"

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

// The shared pipeline: load, check (with --set), emit.
static WModule *compile_path(const Cli *c) {
    const char *path = c->paths[0];
    ModGraph *g = mods_load(path);
    if (!g->ok) return NULL;
    const char **names = NULL, **values = NULL;
    for (usize i = 0; i < ALEN(c->sets); i++) {
        const char *n = c->sets[i].key;
        const char *v = c->sets[i].val;
        APUSH(names, n);
        APUSH(values, v);
    }
    if (!check_graph_set(g, names, values, ALEN(c->sets))) return NULL;
    WModule *m = emit_program(g);
    if (!m) return NULL;
    // W.R10: --export f — export the named pub top-level fn by its
    // emitted symbol (the name section keeps pub names on lib
    // artifacts; without -g the export still rides the index)
    // W.R10: --initial-memory floors the memory floor (the kernel
    // keeps its own minimum); --no-entry drops the _start export
    if (c->initial_memory > 0
        && (u32)c->initial_memory > m->mem_min)
        m->mem_min = (u32)c->initial_memory;
    // W.R10: --import-memory rides the memory as an import under
    // --import-module (default "env"); the flag pair is wasm-only
    // and names nothing else — one-segment externs stay inert
    // (the without-memory pairing refuses at parse time in main.c)
    if (c->import_memory) {
        m->import_memory = true;
        m->import_module = c->import_module ? c->import_module : "env";
    }
    if (c->no_entry) {
        WExport *kept = NULL;
        for (usize xi = 0; xi < ALEN(m->exports); xi++) {
            if (strcmp(m->exports[xi].name, "_start") == 0) continue;
            WExport ke = m->exports[xi];
            APUSH(kept, ke);
        }
        m->exports = kept;
    }
    for (usize ei = 0; ei < ALEN(c->exports); ei++) {
        const char *want = c->exports[ei];
        bool hit = false;
        for (usize fi = 0; fi < ALEN(m->funcs); fi++) {
            if (m->funcs[fi].name && strcmp(m->funcs[fi].name, want) == 0) {
                WExport ex = { .kind = EXP_FUNC, .name = want,
                               .idx = (u32)(ALEN(m->imports) + fi) };
                APUSH(m->exports, ex);
                hit = true;
                break;
            }
        }
        if (!hit) {
            diag_say("rho: --export: '%s' is not an emitted fn", want);
            return NULL;
        }
    }
    return m;
}

int drv_build(const Cli *c) {
    g_emit_debug_names = c->flag_g;
    WModule *m = compile_path(c);
    if (!m) return diag_usage_hit() ? 2 : 1;
    WBuf *bin = wasm_write(m);
    const char *out = c->out ? c->out
        : arena_sprintf(g_ar, "%s", c->paths[0]);
    // default: beside the source with .wasm
    if (!c->out) {
        usize n = strlen(c->paths[0]);
        char *base = arena_strndup(g_ar, c->paths[0], n);
        char *dot = strrchr(base, '.');
        if (dot) *dot = 0;
        out = arena_sprintf(g_ar, "%s.wasm", base);
    }
    FILE *f = fopen(out, "wb");
    if (!f) {
        diag_usage("cannot write '%s'", out);
        return 2;
    }
    fwrite(bin->buf, 1, bin->len, f);
    fclose(f);
    // the debug dump: write the WAT beside the output (temp + rename)
    if (c->flag_wat) {
        char *wat_path = arena_sprintf(g_ar, "%s.wat", out);
        char *tmp = arena_sprintf(g_ar, "%s.tmp", wat_path);
        FILE *w = fopen(tmp, "w");
        if (w) {
            fputs(wasm_wat(m), w);
            fclose(w);
            rename(tmp, wat_path);
        }
    }
    return 0;
}

// The harness fuel knob: the default outer budget stays 2^32
// (spec-silent — a test-safety cap, not a language law); the
// differential runner raises it for the self leg, where the
// rho-implemented interpreter's per-instruction overhead rides
// the same budget (H2.1). Unset or unparsable = the default.
static u64 run_fuel(void) {
    const char *env = getenv("RHO_FUEL");
    if (!env) return (u64)1 << 32;
    char *end = NULL;
    unsigned long long v = strtoull(env, &end, 10);
    if (end == env || *end != '\0' || v == 0) return (u64)1 << 32;
    return (u64)v;
}

int drv_run(const Cli *c) {
    WModule *m = compile_path(c);
    if (!m) return diag_usage_hit() ? 2 : 1;
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    if (!ld) return 1;
    WRun run;
    if (!wasm_run(ld, "_start", NULL, 0, run_fuel(), &run)) return 1;
    if (run.exit_code >= 0) return run.exit_code;
    return 0;
}

int drv_check(const Cli *c) {
    if (c->flag_tokens) {
        const char *path = c->paths[0];
        char *raw = load_source(path);
        if (!raw) return 2;
        char *norm = lex_normalize(raw);
        if (!norm) return 2;
        diag_register_file(path, norm);
        const char *dump = dump_tokens(path, norm);
        if (!dump) return 1;
        fputs(dump, stdout);
        return diag_errors() == 0 ? 0 : 1;
    }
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
    if (c->flag_types) {
        const char *dump = dump_types(g);
        fputs(dump, stdout);
    }
    return 0;
}

int drv_fmt(const Cli *c) {
    const char *path = c->paths[0];
    char *raw = load_source(path);
    if (!raw) return 1;
    char *norm = lex_normalize(raw);
    if (!norm) return 2;
    diag_register_file(path, norm);
    ParsedFile *pf = parse_file(path, norm);
    if (!pf->ok) return 2;
    char *out = fmt_parsed_file(pf, norm);
    if (!out) return 1;
    // the fixpoint law: fmt(fmt(x)) == fmt(x) — verify once here so
    // a violation is a hard error, never a shipped format
    ParsedFile *pf2 = parse_file(path, out);
    diag_reset();
    if (!pf2->ok) {
        diag_say("rho: fmt output does not re-parse for '%s'", path);
        free(out);
        return 1;
    }
    char *out2 = fmt_parsed_file(pf2, out);
    if (out2 && strcmp(out, out2) != 0) {
        diag_say("rho: fmt is not at a fixed point for '%s'", path);
        free(out2);
        free(out);
        return 1;
    }
    free(out2);
    FILE *to = stdout;
    if (c->out) {
        to = fopen(c->out, "w");
        if (!to) {
            diag_say("rho: cannot write '%s'", c->out);
            free(out);
            return 1;
        }
    }
    fputs(out, to);
    if (to != stdout) fclose(to);
    free(out);
    return 0;
}
int drv_test(const Cli *c);   // testrun.c (B8.2)
