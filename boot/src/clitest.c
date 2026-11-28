// clitest.c — CLI grammar tests: refusals land with exit 2, the
// documented surface parses, and the verbs refuse honestly (exit 1)
// until their waves land.

#include "selftest.h"
#include "driver.h"
#include "diag.h"

static char cap[4096];

static int runv(const char **argv, int n) {
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    return cli_run(n, (char **)argv);
}

// RUN("run", "f.rho") — arguments after the program name
#define RUN(...) \
    runv((const char *[]){"rho", __VA_ARGS__}, \
         (int)(1 + sizeof((const char *[]){__VA_ARGS__}) / sizeof(const char *)))

static void no_args(void) {
    t_eq_i64(runv((const char *[]){"rho"}, 1), 2);
    T_CHECK(strstr(cap, "missing verb") != NULL);
}

static void unknown_verb(void) {
    t_eq_i64(RUN("teleport"), 2);
    T_CHECK(strstr(cap, "unknown verb 'teleport'") != NULL);
}

static void selftest_extra_arg(void) {
    t_eq_i64(RUN("--selftest", "x"), 2);
}

static void unknown_flag(void) {
    t_eq_i64(RUN("run", "f.rho", "--fast"), 2);
    T_CHECK(strstr(cap, "unknown flag '--fast'") != NULL);
}

static void flag_missing_value(void) {
    t_eq_i64(RUN("build", "-o"), 2);
    T_CHECK(strstr(cap, "expects a path") != NULL);
    t_eq_i64(RUN("run", "--set"), 2);
}

static void o_outside_build(void) {
    t_eq_i64(RUN("run", "f.rho", "-o", "x"), 2);
    T_CHECK(strstr(cap, "'-o' is a build/fmt flag") != NULL);
}

static void set_form(void) {
    t_eq_i64(RUN("run", "f.rho", "--set", "noeq"), 2);
    T_CHECK(strstr(cap, "--set expects name=value") != NULL);
    t_eq_i64(RUN("run", "f.rho", "--set", "=v"), 2);
}

static void arity(void) {
    t_eq_i64(RUN("check"), 2);
    T_CHECK(strstr(cap, "'check' needs an input path") != NULL);
    t_eq_i64(RUN("run", "a.rho", "b.rho"), 2);
    T_CHECK(strstr(cap, "takes exactly one input path") != NULL);
}

static void verbs_refuse_honestly(void) {
    // build/run are real from B6.3 on: a missing file is a usage
    // refusal (2), not a compile error
    t_eq_i64(RUN("build", "f.rho", "-o", "out.wasm", "--set", "k=1"), 2);
    t_eq_i64(RUN("run", "f.rho"), 2);
    // check is real from B4 on: a missing file is a usage refusal (2)
    t_eq_i64(RUN("check", "f.rho"), 2);
    t_eq_i64(RUN("fmt", "f.rho"), 1);
    t_eq_i64(RUN("test", "a.rho", "filter"), 1);
    T_CHECK(diag_errors() == 0);   // not a compile error — the verb is unfinished
}

// session 64: the trailing [filter] word narrows only when it is
// not path-shaped — a '/' inside makes it a PATH (the runner's own
// law, testrun.c). Pinned after it bit the battery-batching
// workflow: a slash-bearing block name filtered nothing, the whole
// file ran under a per-file cap, and the rows looked like hangs.
static void test_filter_word_is_path_shaped(void) {
    t_eq_i64(RUN("test", "a.rho", "i32/f32"), 1);
    T_CHECK(strstr(cap, "cannot read 'i32/f32'") != NULL);
}

static void build_flags_are_build_only(void) {
    t_eq_i64(RUN("run", "f.rho", "-g"), 2);
    T_CHECK(strstr(cap, "'-g' is a build flag") != NULL);
    t_eq_i64(RUN("check", "f.rho", "--emit-wat"), 2);
    T_CHECK(strstr(cap, "'--emit-wat' is a build flag") != NULL);
    t_eq_i64(RUN("test", "f.rho", "--set", "k=1"), 2);
    T_CHECK(strstr(cap, "'--set' is not a test flag") != NULL);
    // W.0.2.3h h4: the target profile rides the build verb only
    t_eq_i64(RUN("run", "f.rho", "--target=wasm32/wasi"), 2);
    T_CHECK(strstr(cap, "'--target=' is a build flag") != NULL);
}

// W.0.2.3h h4 (D19): the target profile is a build-time fact.
// Boot seats the two wasm profiles; anything else refuses by name
// (never probed, never silently defaulted)
static void target_flag_law(void) {
    t_eq_i64(RUN("build", "f.rho", "--target=amiga"), 2);
    T_CHECK(strstr(cap, "unknown target 'amiga'") != NULL);
    T_CHECK(strstr(cap, "(wasm32/wasi|wasm32/wasi-threads|"
                 "darwin/arm64|linux/arm64|"
                 "linux/amd64)") != NULL);
    // the empty value refuses (the '=' typo shape)
    t_eq_i64(RUN("build", "f.rho", "--target="), 2);
    T_CHECK(strstr(cap, "unknown target ''") != NULL);
    // every real profile parses (the build then fails on the
    // missing file — the flag itself is accepted; F5: the native
    // names parse, their delegation never runs on a missing file)
    t_eq_i64(RUN("build", "f.rho", "--target=wasm32/wasi"), 2);
    T_CHECK(strstr(cap, "unknown target") == NULL);
    t_eq_i64(RUN("build", "f.rho", "--target=wasm32/wasi-threads"), 2);
    T_CHECK(strstr(cap, "unknown target") == NULL);
    // the canonical native spellings parse too (W.R20's rename:
    // spec §7's closed table is the whole grammar; the delegation
    // never runs on a missing file)
    t_eq_i64(RUN("build", "f.rho", "--target=darwin/arm64"), 2);
    T_CHECK(strstr(cap, "unknown target") == NULL);
    t_eq_i64(RUN("build", "f.rho", "--target=linux/amd64"), 2);
    T_CHECK(strstr(cap, "unknown target") == NULL);
    // the retired spellings refuse by name (no aliases, no
    // inferred <os>/<arch> template)
    t_eq_i64(RUN("build", "f.rho", "--target=native-mac-arm64"), 2);
    T_CHECK(strstr(cap, "unknown target 'native-mac-arm64'") != NULL);
    t_eq_i64(RUN("build", "f.rho", "--target=aarch64"), 2);
    T_CHECK(strstr(cap, "unknown target 'aarch64'") != NULL);
}

// W.TV4: --timing is a test-only flag — the per-case wall time rides
// each ok line when set
static void timing_flag(void) {
    t_eq_i64(RUN("build", "f.rho", "-o", "o.wasm", "--timing"), 2);
    T_CHECK(strstr(cap, "'--timing' is a test flag") != NULL);
    t_eq_i64(RUN("run", "f.rho", "--timing"), 2);
    T_CHECK(strstr(cap, "'--timing' is a test flag") != NULL);
    // on the test verb it parses: the failure is the missing file (1),
    // the same refusal as without the flag
    t_eq_i64(RUN("test", "f.rho", "--timing"), 1);
}

static void bare_dash_is_a_path(void) {
    // "-" alone is a positional (a file named '-'), not a flag: it is
    // a missing file, so a usage refusal (2)
    t_eq_i64(RUN("run", "-"), 2);
}

// W.R10 tail: --import-memory / --import-module CLI laws
static void import_memory_flags(void) {
    // build-only, like the other R10 flags
    t_eq_i64(RUN("run", "f.rho", "--import-memory"), 2);
    T_CHECK(strstr(cap, "'--import-memory' is a build flag") != NULL);
    t_eq_i64(RUN("check", "f.rho", "--import-module", "env"), 2);
    T_CHECK(strstr(cap, "'--import-module' is a build flag") != NULL);
    // a value is required and non-empty
    t_eq_i64(RUN("build", "f.rho", "-o", "o.wasm", "--import-module"), 2);
    T_CHECK(strstr(cap, "expects a name") != NULL);
    t_eq_i64(RUN("build", "f.rho", "-o", "o.wasm", "--import-module", ""), 2);
    T_CHECK(strstr(cap, "non-empty name") != NULL);
    // the module flag names the imported memory — alone it names
    // nothing, and the pairing is refused rather than silently inert
    t_eq_i64(RUN("build", "f.rho", "-o", "o.wasm", "--import-module", "env"), 2);
    T_CHECK(strstr(cap, "rides with --import-memory") != NULL);
}

// W.R20/I6: the batch fmt walk's CLI laws — usage refusals, the
// empty-list false-green refusal, the walked count, the --check
// drift audit, and the mode difference (a drifting file is mode-A
// green and --check red)
static void fmtbatch_verb(void) {
    // the fixtures: one formatted file, one drifting file (a tab
    // the formatter replaces), one parse-refusing file, two lists
    const char *dir = "/tmp/rho-clitest-fmtbatch";
    static char path[256];
    snprintf(path, sizeof path, "mkdir -p %s", dir);
    system(path);
    FILE *f;
    f = fopen("/tmp/rho-clitest-fmtbatch/good.rho", "w");
    fputs("fn main() -> i32 {\n  return 0;\n}\n", f);
    fclose(f);
    f = fopen("/tmp/rho-clitest-fmtbatch/drift.rho", "w");
    fputs("fn main() -> i32 {\n\treturn 0;\n}\n", f);
    fclose(f);
    f = fopen("/tmp/rho-clitest-fmtbatch/bad.rho", "w");
    fputs("fn main( -> i32 {\n", f);
    fclose(f);
#define WB_LIST(name, body)                       \
    do {                                          \
        f = fopen("/tmp/rho-clitest-fmtbatch/" name, "w"); \
        fputs(body, f);                           \
        fclose(f);                                \
    } while (0)
    WB_LIST("good.txt", "/tmp/rho-clitest-fmtbatch/good.rho\n");
    // a blank line rides the list: the walk skips it, the count
    // names the real paths only
    WB_LIST("blank.txt",
            "/tmp/rho-clitest-fmtbatch/good.rho\n\n"
            "/tmp/rho-clitest-fmtbatch/good.rho\n");
    WB_LIST("drift.txt", "/tmp/rho-clitest-fmtbatch/drift.rho\n");
    WB_LIST("bad.txt", "/tmp/rho-clitest-fmtbatch/bad.rho\n");
    f = fopen("/tmp/rho-clitest-fmtbatch/empty.txt", "w");
    fclose(f);
    // usage: no list, two lists
    t_eq_i64(RUN("--fmtbatch"), 2);
    T_CHECK(strstr(cap, "needs a list path") != NULL);
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/good.txt",
                 "/tmp/rho-clitest-fmtbatch/good.txt"), 2);
    T_CHECK(strstr(cap, "takes one list path") != NULL);
    // a missing list refuses; an EMPTY list refuses (the 0/0
    // false-green law — a splitter naming drift must never read
    // as a green walk)
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/nope.txt"), 2);
    T_CHECK(strstr(cap, "cannot read list") != NULL);
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/empty.txt"), 2);
    T_CHECK(strstr(cap, "is empty") != NULL);
    // the green walk names its count whole; blank lines are not
    // walks
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/good.txt"), 0);
    T_CHECK(strstr(cap, "fmtbatch: walked 1") != NULL);
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/blank.txt"), 0);
    T_CHECK(strstr(cap, "fmtbatch: walked 2") != NULL);
    // the mode difference: a drifting file formats (mode A green),
    // and --check names it (the drift audit red)
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/drift.txt"), 0);
    T_CHECK(strstr(cap, "fmtbatch: walked 1") != NULL);
    t_eq_i64(RUN("--fmtbatch", "--check",
                 "/tmp/rho-clitest-fmtbatch/drift.txt"), 1);
    T_CHECK(strstr(cap, "is not formatted") != NULL);
    T_CHECK(strstr(cap, "fmtbatch: failed: "
                        "/tmp/rho-clitest-fmtbatch/drift.rho") != NULL);
    // a parse-refusing file fails the walk and names its path
    t_eq_i64(RUN("--fmtbatch", "/tmp/rho-clitest-fmtbatch/bad.txt"), 1);
    T_CHECK(strstr(cap, "fmtbatch: failed: "
                        "/tmp/rho-clitest-fmtbatch/bad.rho") != NULL);
    T_CHECK(strstr(cap, "fmtbatch: walked 1") != NULL);
    system("rm -rf /tmp/rho-clitest-fmtbatch");
#undef WB_LIST
}

static Test tests[] = {
    { "no_args", no_args },
    { "unknown_verb", unknown_verb },
    { "selftest_extra_arg", selftest_extra_arg },
    { "unknown_flag", unknown_flag },
    { "flag_missing_value", flag_missing_value },
    { "o_outside_build", o_outside_build },
    { "set_form", set_form },
    { "arity", arity },
    { "verbs_refuse_honestly", verbs_refuse_honestly },
    { "test_filter_word_is_path_shaped", test_filter_word_is_path_shaped },
    { "build_flags_are_build_only", build_flags_are_build_only },
    { "target_flag_law (h4)", target_flag_law },
    { "timing_flag", timing_flag },
    { "bare_dash_is_a_path", bare_dash_is_a_path },
    { "import_memory_flags", import_memory_flags },
    { "fmtbatch_verb (W.R20/I6)", fmtbatch_verb },
    { 0, 0 },
};

Suite cli_suite(void) {
    Suite s = { "cli", tests };
    return s;
}
