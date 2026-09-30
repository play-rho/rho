// main.c — entry point: install the arena, dispatch the CLI.

#include "driver.h"
#include "diag.h"
#include "selftest.h"

static const char *const VERBS[] = { "build", "run", "check", "fmt", "test" };

static bool known_verb(const char *v) {
    for (usize i = 0; i < sizeof VERBS / sizeof VERBS[0]; i++)
        if (strcmp(VERBS[i], v) == 0) return true;
    return false;
}

static void usage_line(void) {
    diag_say("usage:");
    diag_say("  rho build <file.rho> -o out.wasm [--set k=v] [-g] [--emit-wat]");
    diag_say("  rho run   <file.rho> [--set k=v]");
    diag_say("  rho check <file.rho> [--set k=v] [--dump-ast] [--dump-tokens] [--dump-types]");
    diag_say("  rho fmt   <file.rho>");
    diag_say("  rho test  <path>... [filter]");
    diag_say("  rho --selftest");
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

    const char *verb = argv[1];
    if (!known_verb(verb)) return refuse1("unknown verb '%s'", verb);

    Cli c;
    memset(&c, 0, sizeof c);
    c.verb = verb;

    for (int i = 2; i < argc; i++) {
        const char *a = argv[i];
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
        } else if (strcmp(a, "--dump-ast") == 0) {
            c.flag_ast = true;
        } else if (strcmp(a, "--dump-tokens") == 0) {
            c.flag_tokens = true;
        } else if (strcmp(a, "--dump-types") == 0) {
            c.flag_types = true;
        } else if (a[0] == '-' && a[1] != '\0') {
            return refuse1("unknown flag '%s'", a);
        } else {
            const char *p = a;   // APUSH needs an lvalue
            APUSH(c.paths, p);
        }
    }

    if (diag_usage_hit()) {
        usage_line();
        return 2;
    }
    if (ALEN(c.paths) == 0) return refuse1("'%s' needs an input path", verb);
    if (strcmp(verb, "test") != 0 && ALEN(c.paths) > 1)
        return refuse1("'%s' takes exactly one input path", verb);

    if (strcmp(verb, "build") == 0) return drv_build(&c);
    if (strcmp(verb, "run") == 0) return drv_run(&c);
    if (strcmp(verb, "check") == 0) return drv_check(&c);
    if (strcmp(verb, "fmt") == 0) return drv_fmt(&c);
    return drv_test(&c);
}

int main(int argc, char **argv) {
    g_ar = arena_new();
    return cli_run(argc, argv);
}
