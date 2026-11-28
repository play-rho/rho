// main.c — entry point: install the arena, dispatch the CLI.

#include "driver.h"
#include "diag.h"
#include "lsp.h"
#include "pkg.h"
#include "selftest.h"

static const char *const VERBS[] = { "build", "run", "check", "fmt", "test",
                                     "pkg", "lsp" };

// F5 (W.0.4.0f): the version every face prints — the register's
// own line (0.4.0-dev until the tag cuts, the tag's own commit
// flips it)
static const char RHO_VERSION[] = "0.4.0";

// set when the entry came through `rho pkg build`: the build runs the
// lock discipline check before compiling (Phase P)
static bool pkg_build_mode;

static bool known_verb(const char *v) {
    for (usize i = 0; i < sizeof VERBS / sizeof VERBS[0]; i++)
        if (strcmp(VERBS[i], v) == 0) return true;
    return false;
}

static void usage_line(void) {
    diag_say("usage:");
    diag_say("  rho build <file.rho> -o out.wasm [--set k=v] [-g] [--emit-wat] [--emit-header]");
    diag_say("          --target=T [--dylib=lib.so]... [--export=f]...");
    diag_say("          # T: wasm32/wasi | wasm32/wasi-threads | darwin/arm64");
    diag_say("          #    | linux/arm64 | linux/amd64 (spec §7's closed table)");
    diag_say("          # no -o: the artifact lands beside the source as <stem>.wasm");
    diag_say("  rho run   <file.rho> [--set k=v]");
    diag_say("  rho check <file.rho> [--set k=v] [--dump-ast] [--dump-tokens] [--dump-types]");
    diag_say("  rho fmt   <file.rho>");
    diag_say("  rho test  <path>... [filter]");
    diag_say("  rho pkg   init|add|install|lock|vendor|build ...");
    diag_say("  rho lsp   (stdio JSON-RPC — editor integration)");
    diag_say("  rho --fmtbatch [--check] <list-file>  # the batch fmt walk (one path per line)");
    diag_say("  rho --selftest");
    diag_say("  rho --help | --version");
    diag_say("faces: rho | rho-pkg (the pkg alias) | rho-self (the internal channel)");
}

static int refuse0(const char *msg) {
    diag_usage("%s", msg);
    usage_line();
    return 2;
}

static int refuse1(const char *fmt, const char *a) {
    diag_usage(fmt, a);
    usage_line();
    return 2;
}

int cli_run(int argc, char **argv) {
    if (argc < 2) return refuse0("missing verb");
    if (strcmp(argv[1], "--selftest") == 0) {
        if (argc != 2) return refuse0("--selftest takes no arguments");
        return selftest_main();
    }
    // W.R20/I6: the batch fmt walk — the gate's leg-4 seat (one
    // process for N files, the per-file verdict unchanged). A tool
    // face like --selftest: answered before the verb dispatch,
    // never a verb of its own.
    if (strcmp(argv[1], "--fmtbatch") == 0) {
        return drv_fmtbatch(argc - 2, argv + 2);
    }
    // F5: --help/--version answer on EVERY face (the verb table
    // above IS the help; --version the register's own line)
    if (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0) {
        if (argc != 2) return refuse0("--help takes no arguments");
        usage_line();
        return 0;
    }
    if (strcmp(argv[1], "--version") == 0 || strcmp(argv[1], "-V") == 0) {
        if (argc != 2) return refuse0("--version takes no arguments");
        diag_say("rho %s", RHO_VERSION);
        return 0;
    }

    const char *verb = argv[1];
    if (!known_verb(verb)) return refuse1("unknown verb '%s'", verb);

    // rho pkg: sub-verb dispatch. `pkg build` re-enters the normal
    // build parse below under the lock discipline flag.
    if (strcmp(verb, "pkg") == 0) {
        // F5: the face flags answer at the pkg seat too
        if (argc >= 3 && (strcmp(argv[2], "--help") == 0
                          || strcmp(argv[2], "-h") == 0)) {
            if (argc != 3) return refuse0("--help takes no arguments");
            usage_line();
            return 0;
        }
        if (argc >= 3 && (strcmp(argv[2], "--version") == 0
                          || strcmp(argv[2], "-V") == 0)) {
            if (argc != 3) return refuse0("--version takes no arguments");
            diag_say("rho %s", RHO_VERSION);
            return 0;
        }
        if (argc < 3) return refuse0("pkg needs a sub-verb: init | add | install | lock | vendor | build");
        if (strcmp(argv[2], "build") != 0) return pkg_cli(argv[2], argc - 3, argv + 3);
        pkg_build_mode = true;
        verb = "build";
        argv += 1;   // the new argv[1] IS "build"; the parse loop
        argc -= 1;   // then reads the entry path and flags normally
    }

    Cli c;
    memset(&c, 0, sizeof c);
    c.verb = verb;

    // F5: `rho run x.rho -- args...` — everything past the bare
    // `--` is the INTERPRETED program's argv (never interpreter
    // flags; the same law the external runtimes ride)
    for (int i = 2; i < argc; i++) {
        const char *a = argv[i];
        if (strcmp(a, "--") == 0) {
            if (strcmp(verb, "run") != 0)
                return refuse1("'--' separates a run's program arguments, "
                               "not a '%s' flag", verb);
            c.run_args = (const char **)(argv + i + 1);
            c.nrun_args = (usize)(argc - i - 1);
            break;
        }
        if (strcmp(a, "-o") == 0) {
            if (i + 1 >= argc) return refuse0("flag '-o' expects a path");
            if (strcmp(verb, "build") != 0 && strcmp(verb, "fmt") != 0)
                return refuse1("'-o' is a build/fmt flag, not a '%s' flag",
                               verb);
            c.out = argv[++i];
        } else if (strcmp(a, "--set") == 0) {
            if (i + 1 >= argc) return refuse0("flag '--set' expects name=value");
            if (strcmp(verb, "test") == 0)
                return refuse0("'--set' is not a test flag "
                               "(file-test headers carry their own // set:)");
            const char *v = argv[++i];
            const char *eq = strchr(v, '=');
            if (!eq || eq == v)
                return refuse1("--set expects name=value, got '%s'", v);
            SetArg sa;
            sa.key = arena_strndup(g_ar, v, (usize)(eq - v));
            sa.val = eq + 1;
            APUSH(c.sets, sa);
        } else if (strcmp(a, "-g") == 0) {
            if (strcmp(verb, "build") != 0)
                return refuse1("'-g' is a build flag, not a '%s' flag", verb);
            c.flag_g = true;
        } else if (strcmp(a, "--emit-wat") == 0) {
            if (strcmp(verb, "build") != 0)
                return refuse1("'--emit-wat' is a build flag, not a '%s' flag",
                               verb);
            c.flag_wat = true;
        } else if (strcmp(a, "--emit-header") == 0) {
            if (strcmp(verb, "build") != 0)
                return refuse1("'--emit-header' is a build flag, not a '%s' "
                               "flag", verb);
            c.flag_header = true;
        } else if (strcmp(a, "--dump-ast") == 0) {
            c.flag_ast = true;
        } else if (strcmp(a, "--dump-tokens") == 0) {
            c.flag_tokens = true;
        } else if (strcmp(a, "--dump-types") == 0) {
            c.flag_types = true;
        } else if (strcmp(a, "--timing") == 0) {
            if (strcmp(verb, "test") != 0)
                return refuse1("'--timing' is a test flag, not a '%s' flag",
                               verb);
            c.flag_timing = true;
        } else if (strcmp(a, "--no-entry") == 0) {
            if (strcmp(verb, "build") != 0)
                return refuse1("'--no-entry' is a build flag, not a '%s' flag",
                               verb);
            c.no_entry = true;
        } else if (strcmp(a, "--initial-memory") == 0) {
            if (i + 1 >= argc)
                return refuse0("flag '--initial-memory' expects pages");
            if (strcmp(verb, "build") != 0)
                return refuse1("'--initial-memory' is a build flag, not a '%s' flag",
                               verb);
            c.initial_memory = strtol(argv[++i], NULL, 10);
            if (c.initial_memory < 2 || c.initial_memory > 65536)
                return refuse0("--initial-memory wants pages in 2..65536");
        } else if (strcmp(a, "--export") == 0) {
            if (i + 1 >= argc) return refuse0("flag '--export' expects a name");
            if (strcmp(verb, "build") != 0)
                return refuse1("'--export' is a build flag, not a '%s' flag",
                               verb);
            const char *e = argv[++i];
            APUSH(c.exports, e);
        } else if (strncmp(a, "--dylib=", 8) == 0) {
            // D2e cut 3: the native lane's shared-library dep rows —
            // repeatable, flag order (the FIRST library exporting a
            // symbol owns it, the selfcli law). Refused on the wasm
            // road by name below (the native-lane law)
            if (strcmp(verb, "build") != 0)
                return refuse1("'--dylib=' is a build flag, not a '%s' flag",
                               verb);
            const char *p = a + 8;
            if (!*p) return refuse0("--dylib= wants a library path");
            const char *row = p;   // APUSH needs an lvalue
            APUSH(c.dylibs, row);
        } else if (strncmp(a, "--system-dylib=", 15) == 0) {
            // the mac system-dylib row: the by-name fallback for a
            // cache-only system library (no file to read — the
            // trie-reading --dylib row cannot apply); mac lane alone
            if (strcmp(verb, "build") != 0)
                return refuse1("'--system-dylib=' is a build flag, not a '%s' flag",
                               verb);
            const char *p2 = a + 15;
            if (!*p2) return refuse0("--system-dylib= wants a library load path");
            const char *row2 = p2;   // APUSH needs an lvalue
            APUSH(c.sysdyns, row2);
        } else if (strncmp(a, "--target=", 9) == 0) {
            // W.0.2.3h h4 (D19) + F5: the target profile is a
            // BUILD-TIME fact, never probed — boot seats the wasm
            // profiles; the native targets DELEGATE to the self
            // compiler's lane (the ONE dispatch: rho-self stays the
            // internal channel)
            if (strcmp(verb, "build") != 0)
                return refuse1("'--target=' is a build flag, not a '%s' flag",
                               verb);
            const char *t = a + 9;
            // W.R20's rename: the closed table (spec §7) is the
            // whole grammar — canonical spellings only, no aliases,
            // no inferred <os>/<arch> template
            if (strcmp(t, "wasm32/wasi") != 0
                && strcmp(t, "wasm32/wasi-threads") != 0
                && strcmp(t, "darwin/arm64") != 0
                && strcmp(t, "linux/arm64") != 0
                && strcmp(t, "linux/amd64") != 0)
                return refuse1("unknown target '%s' "
                               "(wasm32/wasi|wasm32/wasi-threads|"
                               "darwin/arm64|linux/arm64|"
                               "linux/amd64)", t);
            c.target = t;
        } else if (strcmp(a, "-O") == 0) {
            // F5: the pinned wasm-opt stage (G1's registered
            // lever — version and flags fixed, a mismatch refuses)
            if (strcmp(verb, "build") != 0)
                return refuse1("'-O' is a build flag, not a '%s' flag",
                               verb);
            c.flag_o = true;
        } else if (strcmp(a, "-w") == 0) {
            // F5: fmt writes the file in place (its own fixpoint
            // verified first — the check rides the same path)
            if (strcmp(verb, "fmt") != 0)
                return refuse1("'-w' is a fmt flag, not a '%s' flag", verb);
            c.fmt_write = true;
        } else if (strcmp(a, "--check") == 0) {
            // F5: fmt's CI seat — no write, exit 1 when the file is
            // not at its fixed point, the diff named by path
            if (strcmp(verb, "fmt") != 0)
                return refuse1("'--check' is a fmt flag, not a '%s' flag",
                               verb);
            c.fmt_check = true;
        } else if (strcmp(a, "--no-warn") == 0) {
            // W.D7a: mute the advisory channel (any verb)
            diag_set_warnings(false);
        } else if (strcmp(a, "--import-memory") == 0) {
            if (strcmp(verb, "build") != 0)
                return refuse1("'--import-memory' is a build flag, not a '%s' flag",
                               verb);
            c.import_memory = true;
        } else if (strcmp(a, "--import-module") == 0) {
            if (i + 1 >= argc)
                return refuse0("flag '--import-module' expects a name");
            if (strcmp(verb, "build") != 0)
                return refuse1("'--import-module' is a build flag, not a '%s' flag",
                               verb);
            const char *nm = argv[++i];
            if (!*nm)
                return refuse0("--import-module wants a non-empty name");
            c.import_module = nm;
        } else if (a[0] == '-' && a[1] != '\0') {
            return refuse1("unknown flag '%s'", a);
        } else {
            const char *p = a;   // APUSH needs an lvalue
            APUSH(c.paths, p);
        }
    }

    // W.R10: --import-module names the imported memory and nothing
    // else — without --import-memory it is refused, never inert
    if (c.import_module && !c.import_memory)
        return refuse0("--import-module rides with --import-memory");

    // D2e cut 3: --dylib rows ride the native lane only — the wasm
    // road refuses them by name (never inert). The canonical
    // native predicate: every target the wasm32/ prefix does not
    // name (spec §7's closed table; W.R20's rename)
    if (ALEN(c.dylibs) > 0
        && (!c.target || strncmp(c.target, "wasm32/", 7) == 0))
        return refuse0("--dylib= rides a native target "
                       "(--target=darwin/arm64|linux/arm64|linux/amd64; "
                       "the wasm road has no shared-library lane)");

    // the system-dylib row rides the MAC lane alone (the ELF roads
    // bind against their libraries' export tables)
    if (ALEN(c.sysdyns) > 0
        && (!c.target || (strcmp(c.target, "darwin/arm64") != 0
                          && strcmp(c.target, "darwin/arm64-dylib") != 0)))
        return refuse0("--system-dylib= rides the darwin lane "
                       "(--target=darwin/arm64|darwin/arm64-dylib)");

    if (diag_usage_hit()) {
        usage_line();
        return 2;
    }
    if (strcmp(verb, "lsp") == 0) return lsp_main(argc, argv);
    if (ALEN(c.paths) == 0) return refuse1("'%s' needs an input path", verb);
    if (strcmp(verb, "test") != 0 && ALEN(c.paths) > 1)
        return refuse1("'%s' takes exactly one input path", verb);

    if (strcmp(verb, "build") == 0) {
        if (pkg_build_mode) {
            // D2e cut 3: the manifest's [native] rows derive this
            // build's --dylib rows (the pc row's soname names the
            // library); the locked [[native]] rows' hermetic check
            // rides the same call, before any compilation
            bool native_target = c.target && strncmp(c.target, "wasm32/", 7) != 0;
            const char **rows = NULL;
            usize nrows = 0;
            char *e = pkg_build_native_rows(c.paths[0], native_target,
                                            c.dylibs, ALEN(c.dylibs),
                                            &rows, &nrows);
            if (e) return refuse1("rho pkg: %s", e);
            for (usize i = 0; i < nrows; i++) {
                const char *row = rows[i];   // APUSH needs an lvalue
                APUSH(c.dylibs, row);
            }
            char *e2 = pkg_build_check(c.paths[0]);
            if (e2) return refuse1("rho pkg: %s", e2);
        }
        return drv_build(&c);
    }
    if (strcmp(verb, "run") == 0) return drv_run(&c);
    if (strcmp(verb, "check") == 0) return drv_check(&c);
    if (strcmp(verb, "fmt") == 0) return drv_fmt(&c);
    return drv_test(&c);
}

int main(int argc, char **argv) {
    g_ar = arena_new();
    // the rho-pkg binary alias: rho-pkg <sub-verb> == rho pkg <sub-verb>
    const char *me0 = strrchr(argv[0], '/');
    const char *me = me0 ? me0 + 1 : argv[0];
    // F5: --help/--version answer on every face BEFORE the alias
    // rewrite routes them as pkg sub-verbs
    if (strcmp(me, "rho-pkg") == 0 && argc >= 2
        && strcmp(argv[1], "--selftest") != 0
        && strcmp(argv[1], "--help") != 0
        && strcmp(argv[1], "-h") != 0
        && strcmp(argv[1], "--version") != 0
        && strcmp(argv[1], "-V") != 0) {
        char **nargv = malloc(sizeof(char *) * (usize)(argc + 1));
        if (!nargv) return 2;
        nargv[0] = argv[0];
        nargv[1] = (char *)"pkg";
        for (int i = 1; i < argc; i++) nargv[i + 1] = argv[i];
        argv = nargv;
        argc++;
    }
    return cli_run(argc, argv);
}
