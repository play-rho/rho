// driver.c — verb implementations.
//
// The pipeline arrives with the waves; until its wave lands a verb
// refuses honestly with exit 1 (a usage-shaped problem would be a
// lie — the invocation is valid, the compiler is not done).
// Exception: --dump-ast is a debug verb over the parse alone and is
// green from B2.1 on.

#include <sys/stat.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>   // _NSGetExecutablePath — the A7 root law
#endif
#include "driver.h"
#include "diag.h"
#include "parse.h"
#include "mods.h"
#include "check.h"
#include "check_i.h"   // g_ck — the repr(C) boundary rows (§31 3b)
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

// W.0.4.0 §31 (3b): the repr(C) boundary typedefs — appended to
// the fixed header after a compile (check order, deterministic;
// C-enum typedefs deduped globally on first use). The C shape is
// the payload alone at natural C alignment (the CLay row's own
// law); sret marks the aggregates the platform rule passes by
// hidden pointer both directions. "" when the program declares no
// #[repr(C)] struct (the header stands as it always did)
const char *rho_abi_header_reprc(void) {
    if (!g_ck || !ALEN(g_ck->clayouts)) return "";
    char *out = arena_sprintf(g_ar, "%s",
        "\n/* #[repr(C)] boundary types (type-system.md §31) — the\n"
        " * payload alone at natural C alignment; the in-rho form\n"
        " * keeps the object ABI whole (rho_size_of answers the\n"
        " * headered size; this shape is the crossing copy). */\n");
    const char **seen_enums = NULL;
    for (usize i = 0; i < ALEN(g_ck->clayouts); i++) {
        CLayout *L = &g_ck->clayouts[i];
        for (usize e = 0; e < ALEN(L->enum_decls); e++) {
            bool seen = false;
            for (usize s = 0; s < ALEN(seen_enums); s++)
                if (strcmp(seen_enums[s], L->enum_decls[e]) == 0)
                    seen = true;
            if (!seen) {
                APUSH(seen_enums, L->enum_decls[e]);
                out = arena_sprintf(g_ar, "%s%s\n", out, L->enum_decls[e]);
            }
        }
        out = arena_sprintf(g_ar, "%stypedef struct %s { /* %u bytes, "
                            "align %u%s */\n", out,
                            sym_str(L->decl->u.struct_.name), L->size,
                            L->align, L->sret
                            ? " — passes by hidden pointer (sret)" : "");
        for (usize f = 0; f < ALEN(L->fields); f++) {
            CFld *fd = &L->fields[f];
            if (fd->row_n > 0)
                out = arena_sprintf(g_ar, "%s    %s %s[%lld]; "
                                    "/* off %u */\n", out, fd->cty,
                                    fd->name, (long long)fd->row_n,
                                    fd->off);
            else
                out = arena_sprintf(g_ar, "%s    %s %s; /* off %u */\n",
                                    out, fd->cty, fd->name, fd->off);
        }
        out = arena_sprintf(g_ar, "%s} %s;\n", out,
                            sym_str(L->decl->u.struct_.name));
    }
    return out;
}

// W.0.2.3g: the published ABI header (spec.md §1.6) — the C
// shapes of the object law. Deterministic text, one version
// string; the canonical install name is rho/abi.h
const char *rho_abi_header(void) {
    return
"/* rho/abi.h — the object ABI (spec.md §1.6), emitted by\n"
" * `rho build --emit-header`. The header must be the FIRST field\n"
" * of every heap block, so rho_obj* aliases any object pointer. */\n"
"#ifndef RHO_ABI_H\n"
"#define RHO_ABI_H\n"
"#include <stddef.h>\n"
"#include <stdint.h>\n"
"#define RHO_ABI_VERSION \"0.2.3\"\n"
"\n"
"typedef struct rho_obj {\n"
"    uint32_t rc, wrc;               /* exact counts, spec §1.1 */\n"
"    const struct rho_vtable *vt;    /* offsetof 8 */\n"
"} rho_obj;\n"
"\n"
"typedef struct rho_str { const uint8_t *data; size_t len; } rho_str;\n"
"\n"
"struct rho_vtable {                 /* the walker table, widened */\n"
"    void     (*release)(void *self);\n"
"    void     (*retain) (void *self);\n"
"    void     (*drop)   (void *self);   /* the drop walker */\n"
"    uint64_t (*hash)   (void *self);   /* hand impl or slotwalker */\n"
"    int      (*eq)     (void *a, void *b);\n"
"    void     (*show)   (void *self, rho_str *out);  /* 0 if none */\n"
"    size_t   (*stride) (void);          /* payload bytes */\n"
"    void     (*clone)  (void *self, void *dst); /* user-registered,\n"
"                                     0 when the type has no impl */\n"
"};\n"
"\n"
"/* the exported runtime surface (C signature; the wasm module\n"
" * exports the same shapes) */\n"
"const char *rho_abi_version(void);\n"
"void       *rho_alloc(size_t n);\n"
"void        rho_retain(void *p);\n"
"void        rho_release(void *p);\n"
"size_t      rho_size_of(const void *p);\n"
"void        rho_pin(const void *p, void *out, size_t n);\n"
"void        rho_panic(const char *msg);\n"
"\n"
"/* Borrow validity: a (ptr, len) handed across the boundary is\n"
" * valid until the next rho call that can allocate or grow —\n"
" * rho_pin for an independent copy. C never free()s a rho\n"
" * object; only rho_release. No unwinding crosses the boundary. */\n"
"\n";
}

// the include-guard tail — written AFTER the repr(C) block so the
// boundary typedefs sit inside the guard (§31 3b; with no
// #[repr(C)] struct the header renders byte-identical to the
// fixed form: header + tail == the pre-3b string whole)
const char *rho_abi_header_tail(void) {
    return "#endif /* RHO_ABI_H */\n";
}

// F5: the native lane's delegation — `rho build` over a native
// target (spec §7's canonical identifiers, W.R20's rename) routes
// through the SELF compiler's channel (the internal lane
// the register names; the user seat is THIS verb). The request
// rides build/selfcli.txt under the mkdir lock (the collision law
// of sessions 38/49/51), the interpreted build under the raised
// fuel, the artifact beside the source (the self lane's law),
// moved to -o when the user named one
static int delegate_native(const Cli *c) {
    const char *root_env = getenv("RHO_ROOT");
    char root[4096];
    if (root_env) {
        snprintf(root, sizeof root, "%s", root_env);
    } else {
        // W.R19 A7: the toolchain's HOME, never the CWD — the
        // request file lives in <home>/build and the interpreter
        // runs from there, so a plain project directory builds
        // (the getcwd fallback was the defect: it demanded a
        // build/ under the user's directory and broke with an
        // explicit -o from anywhere else)
        ssize_t n = readlink("/proc/self/exe", root, sizeof root - 1);
        if (n > 0) {
            root[n] = 0;
        } else {
            // no /proc on darwin: the dyld seat
            uint32_t xsz = sizeof root;
            if (_NSGetExecutablePath(root, &xsz) != 0) {
                diag_usage("native lane: cannot locate the executable");
                return 2;
            }
        }
        char real[4096];
        const char *rp = realpath(root, real) ? real : root;
        snprintf(root, sizeof root, "%s", rp);
        char *slash = strrchr(root, '/');
        if (slash && strcmp(slash + 1, "rho") == 0) *slash = 0;
        // the executable may sit at <home>/build/rho (the tree's
        // own layout) — strip that build/ too, else the request
        // lands in <home>/build/build
        slash = strrchr(root, '/');
        if (slash && strcmp(slash + 1, "build") == 0) *slash = 0;
    }
    // the source rides ABSOLUTE (A7's other half): the
    // interpreter's cwd is root, so a relative path would resolve
    // there; the artifact lands beside the source either way
    char src_abs[4096];
    if (!realpath(c->paths[0], src_abs)) {
        diag_usage("cannot read '%s': %s", c->paths[0], strerror(errno));
        return 2;
    }
    // W.runner cuts 1+2: the ONE runner law (tools/selfcli_run.sh)
    // owns the request channel and the runner switch — the C side
    // writes no build/selfcli.txt and holds no selfcli lock anymore
    // (the wasmtime default rides its own per-invocation request
    // file named by RHO_SELFCLI_REQ; interp keeps the shared file
    // under the lock, the wrapper's own branch). The dylib rows
    // ride as argv, translated by the same law rho-self's CLI rides
    // (D2e cut 3: the --dylib rows in order, the mac system-dylib
    // row after them — the by-name fallback)
    char cmd[16384];
    {
        int w = snprintf(cmd, sizeof cmd,
                         "cd '%s' && sh './tools/selfcli_run.sh' build '%s' --target='%s'",
                         root, src_abs, c->target);
        usize off = (w > 0) ? (usize)w : sizeof cmd;
        for (usize i = 0; i < ALEN(c->dylibs) && off < sizeof cmd; i++) {
            w = snprintf(cmd + off, sizeof cmd - off, " --dylib='%s'",
                         c->dylibs[i]);
            off = (w > 0) ? off + (usize)w : sizeof cmd;
        }
        for (usize i = 0; i < ALEN(c->sysdyns) && off < sizeof cmd; i++) {
            w = snprintf(cmd + off, sizeof cmd - off, " --system-dylib='%s'",
                         c->sysdyns[i]);
            off = (w > 0) ? off + (usize)w : sizeof cmd;
        }
        if (off >= sizeof cmd) {
            diag_usage("native lane: the delegation command overflows its buffer");
            return 2;
        }
    }
    int rc = system(cmd);
    if (rc != 0) {
        diag_usage("native lane: the self compiler's build failed");
        return 1;
    }
    // the artifact lands beside the (absolute) source as
    // <stem>.<arch>; move it to -o when the user named one — a
    // relative -o lands in the USER's cwd (the rename runs here,
    // before any chdir), never beside the source (A7)
    // the artifact suffix renders the canonical identifier with
    // its slash as a hyphen (spec §7's naming law): the exec
    // targets answer <stem>.darwin-arm64 / .linux-arm64 /
    // .linux-amd64 beside the source
    const char *arch = "";
    if (strcmp(c->target, "darwin/arm64") == 0) arch = "darwin-arm64";
    else if (strcmp(c->target, "linux/arm64") == 0) arch = "linux-arm64";
    else if (strcmp(c->target, "linux/amd64") == 0) arch = "linux-amd64";
    else {
        diag_usage("native lane: unknown target '%s'", c->target);
        return 2;
    }
    usize n = strlen(src_abs);
    char *base = arena_strndup(g_ar, src_abs, n);
    char *slash = strrchr(base, '/');
    char *dot = strrchr(base, '.');
    // W.dropext: the basename's last dot only — a dot in a
    // directory component must never cut the stem (the artifact
    // lands beside the source)
    if (dot && slash && dot < slash) dot = 0;
    if (dot) *dot = 0;
    const char *art = arena_sprintf(g_ar, "%s.%s", base, arch);
    if (c->out && strcmp(art, c->out) != 0) {
        if (rename(art, c->out) != 0) {
            diag_usage("native lane: built '%s' but cannot move it to "
                       "'%s'", art, c->out);
            return 1;
        }
    } else if (!c->out) {
        diag_say("rho: %s", art);
    }
    // W.R19 A6: the exec bit rides the artifact itself (the self
    // lane's io_open writes 0644, and the interpreted channel's
    // process.chmod is the designed -1 stub — the user seat's C
    // world owns the mode); the darwin signing already rides IN
    // the image (the mac writer's ad-hoc signature, the smoke's
    // codesign --verify row)
    const char *final_art = (c->out && strcmp(art, c->out) != 0)
                            ? c->out : art;
    if (chmod(final_art, 0755) != 0) {
        diag_usage("native lane: cannot chmod '%s': %s",
                   final_art, strerror(errno));
        return 1;
    }
    return 0;
}

int drv_build(const Cli *c) {
    // F5: the ONE dispatch — the native targets delegate before
    // any wasm work
    // the canonical native predicate: every target the wasm32/
    // prefix does not name (W.R20's rename)
    if (c->target && strncmp(c->target, "wasm32/", 7) != 0)
        return delegate_native(c);
    g_emit_debug_names = c->flag_g;
    // W.0.2.3h h4: the target profile reaches the emitter (D19's
    // build-time law — the default wasm32/wasi refuses atomics)
    g_emit_threads = c->target
                     && strcmp(c->target, "wasm32/wasi-threads") == 0;
    WModule *m = compile_path(c);
    if (!m) return diag_usage_hit() ? 2 : 1;
    // W.0.2.3h h4: the threads profile's memory law — the module
    // becomes a SHARED memory (max REQUIRED; the wasm32 ceiling
    // 65536 pages is the law, the same ceiling the interpreters'
    // MEM_PAGES_MAX already enforces, so the kernel's demand-grown
    // heap keeps growing under the profile; engines reserve the
    // max as address space, they do not commit it). Nothing else
    // moves: the default target's bytes are unchanged (the
    // pair-gate law)
    if (c->target && strcmp(c->target, "wasm32/wasi-threads") == 0) {
        m->mem_shared = true;
        m->mem_max = 64 * 1024;
    }
    WBuf *bin = wasm_write(m);
    const char *out = c->out ? c->out
        : arena_sprintf(g_ar, "%s", c->paths[0]);
    // default: beside the source with .wasm
    if (!c->out) {
        usize n = strlen(c->paths[0]);
        char *base = arena_strndup(g_ar, c->paths[0], n);
        char *slash = strrchr(base, '/');
        char *dot = strrchr(base, '.');
        // W.dropext: the basename's last dot only — a dot in a
        // directory component must never cut the stem (the
        // artifact lands beside the source)
        if (dot && slash && dot < slash) dot = 0;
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
    // F5 (G1's registered lever): the pinned wasm-opt -O stage —
    // version AND flags fixed (plan §0.1's A4 class: the output is
    // as deterministic as the pipeline it joins). A mismatched or
    // missing wasm-opt refuses BY NAME (never a silent difference
    // in bytes); the stage rewrites the output in place
    if (c->flag_o) {
        static const char PINNED[] = "wasm-opt version 125";
        // --enable-nontrapping-float-to-int: the kernel's float-text
        // fast path truncates through i64.trunc_sat_f64_s (the only
        // trap-free cast the op table carries); without the feature
        // the stage's validator refuses every float-printing artifact
        static const char *const OFLAGS[] = {
            "-O3", "--enable-multivalue",
            "--enable-nontrapping-float-to-int" };
        char vbuf[128] = { 0 };
        FILE *vf = popen("wasm-opt --version 2>/dev/null", "r");
        if (!vf || !fgets(vbuf, sizeof vbuf, vf)) {
            if (vf) pclose(vf);
            diag_usage("-O needs wasm-opt on PATH (the pinned stage: "
                       "%s)", PINNED);
            return 2;
        }
        pclose(vf);
        vbuf[strcspn(vbuf, "\n")] = 0;
        if (strncmp(vbuf, PINNED, sizeof PINNED - 1) != 0) {
            diag_usage("-O pins '%s' exactly; this host answers '%s' "
                       "(determinism never rides a drifting tool)",
                       PINNED, vbuf);
            return 2;
        }
        char *tmp = arena_sprintf(g_ar, "%s.optmp", out);
        char *cmd = arena_sprintf(g_ar, "wasm-opt '%s' -o '%s'", out, tmp);
        for (usize i = 0; i < sizeof OFLAGS / sizeof OFLAGS[0]; i++)
            cmd = arena_sprintf(g_ar, "%s %s", cmd, OFLAGS[i]);
        int rc = system(cmd);
        if (rc != 0) {
            remove(tmp);
            diag_usage("-O: the pinned wasm-opt stage failed");
            return 2;
        }
        if (rename(tmp, out) != 0) {
            diag_usage("-O: cannot land the optimized output at '%s'", out);
            return 2;
        }
    }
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
    // W.0.2.3g: the ABI header beside the artifact (spec.md §1.6;
    // the canonical install name is rho/abi.h — a packaging step
    // renames, the bytes are the contract)
    if (c->flag_header) {
        char *hpath = arena_sprintf(g_ar, "%s", out);
        char *wam = strstr(hpath, ".wasm");
        if (wam) {
            *wam = 0;
            hpath = arena_sprintf(g_ar, "%s.abi.h", hpath);
        }
        char *tmp = arena_sprintf(g_ar, "%s.tmp", hpath);
        FILE *w = fopen(tmp, "w");
        if (w) {
            fputs(rho_abi_header(), w);
            // W.0.4.0 §31 (3b): the repr(C) boundary typedefs beside
            // rho_obj (the CLay table's own rendering), inside the
            // include guard
            fputs(rho_abi_header_reprc(), w);
            fputs(rho_abi_header_tail(), w);
            fclose(w);
            rename(tmp, hpath);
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

// F5: the interpreter's host-args channel — `rho run x.rho -- a
// b c` installs [program, a, b, c] as the interpreted program's
// argv (argv[0] the program's own path, the external runtimes'
// convention). NULL/0 keeps the deterministic empty shim (the
// never-pin law: interpreted goldens stay machine-independent;
// the USER pins these args explicitly, so determinism holds)
const char **g_host_argv;
u32 g_host_argc;

int drv_run(const Cli *c) {
    WModule *m = compile_path(c);
    if (!m) return diag_usage_hit() ? 2 : 1;
    WBuf *bin = wasm_write(m);
    WModule *ld = wasm_load(bin->buf, bin->len);
    if (!ld) return 1;
    // install the pinned argv: argv[0] the program's own path
    static const char *argv_buf[4096];
    usize na = 0;
    if (c->nrun_args) {
        argv_buf[na++] = c->paths[0];
        for (usize i = 0; i < c->nrun_args && na < 4096; i++)
            argv_buf[na++] = c->run_args[i];
        g_host_argv = argv_buf;
        g_host_argc = (u32)na;
    }
    WRun run;
    if (!wasm_run(ld, "_start", NULL, 0, run_fuel(), &run)) return 1;
    g_host_argv = NULL;
    g_host_argc = 0;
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

// The fmt verdict's shared core (the single-file verb and the
// batch walk judge through one body — the two-consumer law for
// the walk): load, normalize, parse, format, and the fixpoint
// law fmt(fmt(x)) == fmt(x) — a violation is a hard error, never
// a shipped format. Under `check` the byte-drift audit joins:
// the file must sit AT its fixpoint. Returns 0 and hands the
// formatted text and the raw source through the out params (the
// caller frees both); non-zero is the verb's exit code, every
// failure named on the diag channel.
static int fmt_core(const char *path, bool check, char **out_out,
                    char **raw_out) {
    char *raw = load_source(path);
    if (!raw) return 1;
    char *norm = lex_normalize(raw);
    if (!norm) return 2;
    diag_register_file(path, norm);
    ParsedFile *pf = parse_file(path, norm);
    if (!pf->ok) return 2;
    char *out = fmt_parsed_file(pf, norm);
    if (!out) return 1;
    ParsedFile *pf2 = parse_file(path, out);
    // the registry drops between files; the channel (sink,
    // warnings, hold) stays — a batched verb never kills the
    // capture its caller is reading
    diag_forget_files();
    if (!pf2->ok) {
        diag_say("rho: fmt output does not re-parse for '%s'", path);
        free(out);
        return 1;
    }
    char *out2 = fmt_parsed_file(pf2, out);
    int rc = 0;
    if (out2 && strcmp(out, out2) != 0) {
        diag_say("rho: fmt is not at a fixed point for '%s'", path);
        rc = 1;
    }
    free(out2);
    if (rc == 0 && check && strcmp(raw, out) != 0) {
        diag_say("rho: '%s' is not formatted (rho fmt -w %s)", path, path);
        rc = 1;
    }
    if (rc != 0) {
        free(out);
        return rc;
    }
    *out_out = out;
    *raw_out = raw;
    return 0;
}

int drv_fmt(const Cli *c) {
    const char *path = c->paths[0];
    char *out = NULL, *raw = NULL;
    int rc = fmt_core(path, c->fmt_check, &out, &raw);
    if (rc != 0) return rc;
    // F5: --check is the CI seat — no write (the drift case already
    // returned 1 from the core); the stdout form stays the default;
    // -o names another file; -w writes in place
    if (!c->fmt_check) {
        FILE *to = stdout;
        if (c->fmt_write) {
            to = fopen(path, "w");
            if (!to) {
                diag_say("rho: cannot write '%s'", path);
                free(out);
                return 1;
            }
        } else if (c->out) {
            to = fopen(c->out, "w");
            if (!to) {
                diag_say("rho: cannot write '%s'", c->out);
                free(out);
                return 1;
            }
        }
        fputs(out, to);
        if (to != stdout) fclose(to);
    }
    free(out);
    return 0;
}

// The batch fmt walk (W.R20/I6 — the gate's leg-4 seat): ONE
// process for N files, the per-file verdict unchanged (fmt_core's
// own law). The list is one path per line, blank lines skipped;
// an EMPTY list refuses (the 0/0 false-green law — a splitter
// naming drift must never read as a green walk), and the walk is
// counted and printed whole so the caller can demand it back.
// Every failure names its path. Exit 0 all green, 1 any failure,
// 2 usage/list trouble.
int drv_fmtbatch(int argc, char **argv) {
    bool check = false;
    const char *list = NULL;
    for (int i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--check") == 0) {
            check = true;
        } else if (!list) {
            list = argv[i];
        } else {
            diag_say("rho: --fmtbatch takes one list path");
            return 2;
        }
    }
    if (!list) {
        diag_say("rho: --fmtbatch needs a list path "
                 "(one source path per line)");
        return 2;
    }
    FILE *f = fopen(list, "r");
    if (!f) {
        diag_say("rho: --fmtbatch cannot read list '%s'", list);
        return 2;
    }
    char **paths = NULL;
    char line[1024];
    while (fgets(line, sizeof line, f)) {
        usize n = strlen(line);
        while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r'))
            line[--n] = 0;
        if (n == 0) continue;
        char *p = arena_strndup(g_ar, line, n);
        APUSH(paths, p);
    }
    fclose(f);
    if (ALEN(paths) == 0) {
        diag_say("rho: --fmtbatch list '%s' is empty", list);
        return 2;
    }
    int bad = 0;
    for (usize i = 0; i < ALEN(paths); i++) {
        char *out = NULL, *raw = NULL;
        int rc = fmt_core(paths[i], check, &out, &raw);
        free(out);
        if (rc != 0) {
            bad = 1;
            diag_say("fmtbatch: failed: %s", paths[i]);
        }
    }
    diag_say("fmtbatch: walked %zu", ALEN(paths));
    return bad;
}
int drv_test(const Cli *c);   // testrun.c (B8.2)
