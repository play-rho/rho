// testruntest.c — the `rho test` battery (B8.2): the protocol law
// (spec §12) driven through the real binary — file tests (out/exit/
// set/expect/err headers, byte-exact goldens), test blocks
// (white-box, panic-judged, isolated program instances), the
// filter, name-sorted collection, honest zero-match, and the time
// caps (fuel exhaustion fails a spin honestly).

#include "selftest.h"

#include <sys/wait.h>
#include <unistd.h>

static int seq;

// Write one fixture file under a fresh dir; returns the dir.
static const char *fixture(const char *name, const char *src) {
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    (void)system(cmd);
    char path[160];
    snprintf(path, sizeof path, "%s/%s", dir, name);
    FILE *f = fopen(path, "w");
    if (!f) return dir;
    fputs(src, f);
    fclose(f);
    return dir;
}

// Run `./build/rho test <dir> [filter]`, capturing stdout + exit.
// The child runs with RHO_FUEL scrubbed: the selftest's pins ride
// the DEFAULT budget — an ambient knob (the gate exports 2^36 for
// the interpreted batteries) leaking in made the spin-fails-on-fuel
// row burn 16x past its 45s wall cap.
static int run_test(const char *dir, const char *filter,
                    char *out_buf, usize out_cap) {
    static char pcap[128], cpath[160], full[384];
    snprintf(pcap, sizeof pcap, "%s/out.txt", dir);
    snprintf(cpath, sizeof cpath, "%s/code", dir);
    if (filter)
        snprintf(full, sizeof full,
                 "env -u RHO_FUEL ./build/rho test %s '%s' >%s 2>&1; echo $? >%s",
                 dir, filter, pcap, cpath);
    else
        snprintf(full, sizeof full,
                 "env -u RHO_FUEL ./build/rho test %s >%s 2>&1; echo $? >%s",
                 dir, pcap, cpath);
    (void)system(full);
    if (out_buf && out_cap) {
        FILE *o = fopen(pcap, "rb");
        if (o) {
            usize got = fread(out_buf, 1, out_cap - 1, o);
            out_buf[got] = 0;
            fclose(o);
        } else {
            out_buf[0] = 0;
        }
    }
    int code = -1;
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    // the code side-file is scaffolding, never a record: drop it so
    // a dir-mode caller (the suites leg runs run_test("tests", …))
    // leaves no stray tests/code behind
    if (getenv("B3_DEBUG_CODE")) fprintf(stderr, "B3DEBUG rc=%d out_tail=[%.120s]\n", code, out_buf && out_cap ? (out_buf + (strlen(out_buf) > 120 ? strlen(out_buf) - 120 : 0)) : "");
    else remove(cpath);
    return code;
}

// ---- file tests ---------------------------------------------------------------------

static void file_pass(void) {
    const char *d = fixture("basic_test.rho",
        "// out: hello\n"
        "// out: 42\n"
        "// set: n=42\n"
        "const n: i32 = 0;\n"
        "fn main() -> i32 {\n"
        "    printf(\"hello\\n\");\n"
        "    printf(\"{}\\n\", n);\n"
        "    return 0;\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "ok   file:") != NULL
         && strstr(out, "1/1 passed") != NULL, "expected one ok: %s",
         out);
}

static void block_name_escapes_resolve(void) {
    // the collector decodes the block's quoted name through the
    // lexer: a name carrying escapes (\\xHH, \") used to mismatch
    // the child's parsed-value lookup — "test block '…' not
    // found" for a block the file plainly carries (the cut-5
    // polish flight's catch). The display name keeps the raw
    // spelling; the lookup rides the decoded value
    const char *d = fixture("esc_name_test.rho",
        "test \"a (the \\\\xHH law)\" {\n"
        "  assert(1 == 1);\n"
        "}\n"
        "test \"q\\\"uote name\" {\n"
        "  assert(2 == 2);\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "ok   block:") != NULL
         && strstr(out, "3/3 passed") != NULL,   // the 2 blocks + the file case
         "expected both escaped-name blocks to run: %s", out);
}

static void file_golden_byte_exact(void) {
    const char *d = fixture("golden_test.rho",
        "// out: only-line\n"
        "fn main() -> i32 {\n"
        "    printf(\"only-line\\n\");\n"
        "    printf(\"extra\\n\");\n"
        "    return 0;\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL file:") != NULL
         && strstr(out, "stdout golden mismatch") != NULL,
         "expected the golden mismatch: %s", out);
}

static void file_exit_pinned(void) {
    const char *d = fixture("exit_test.rho",
        "// exit: 7\n"
        "fn main() -> i32 { return 7; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);

    const char *d2 = fixture("exit_wrong_test.rho",
        "// exit: 3\n"
        "fn main() -> i32 { return 7; }\n");
    char out2[256];
    code = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code, 1);
    t_ok(strstr(out2, "exit 7 want 3") != NULL,
         "expected the exit mismatch: %s", out2);
}

static void bound_call_is_direct(void) {
    // T1 (production-plan §5.5): a [T: Eq] bound call emits a
    // direct call; the kernel's indirects (k.release/k.eq/k.hash —
    // the §9 walker channels) stand. THE D1 RE-PIN (§32.5, session
    // 154): the closure gains the (b) arm — the dyn dispatch sites
    // through the compiler-materialized vtable. The fixture carries
    // exactly ONE dyn site, so the count law pins it: exactly one
    // non-kernel indirect (never zero — the dispatch rides the
    // table; never more — an indirect beyond the dyn lane breaches)
    static char out[256];
    (void)out;
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho build testdata/static_dispatch.rho "
             "-o /tmp/t1boot.wasm --emit-wat >/dev/null 2>&1");
    (void)system(cmd);
    FILE *f = fopen("/tmp/t1boot.wasm.wat", "r");
    t_ok(f != NULL, "the wat must exist");
    if (!f) return;
    char line[512];
    bool in_kernel = false;
    int user_indirect = 0;
    bool saw_direct = false;
    while (fgets(line, sizeof line, f)) {
        if (strstr(line, "(func $")) in_kernel = strstr(line, "k.") != NULL;
        if (!in_kernel && strstr(line, "call_indirect")) user_indirect++;
        if (!in_kernel && strstr(line, "call ")) saw_direct = true;
    }
    fclose(f);
    t_eq_i64(user_indirect, 1);
    t_ok(saw_direct, "the direct call form is present");
}

static void file_exit_malformed_refuses(void) {
    // B2: a malformed // exit: pin is a VISIBLE refusal, never a
    // silent 0 — the typo'd header used to green the case
    const char *d = fixture("exit_typo_test.rho",
        "// exit: 1O1\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "malformed // exit: '1O1'") != NULL,
         "expected the malformed refusal: %s", out);

    // out-of-i32-range pins refuse too (strtol clamped; the self
    // side wrapped — a real parity break behind the same law)
    const char *d2 = fixture("exit_big_test.rho",
        "// exit: 9999999999\n"
        "fn main() -> i32 { return 0; }\n");
    char out2[256];
    code = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code, 1);
    t_ok(strstr(out2, "malformed // exit: '9999999999'") != NULL,
         "expected the range refusal: %s", out2);

    // the i32 edges stay legal: -2147483648 and 2147483647
    const char *d3 = fixture("exit_min_test.rho",
        "// exit: -2147483648\n"
        "fn main() -> i32 { return 0; }\n");
    char out3[256];
    code = run_test(d3, NULL, out3, sizeof out3);
    t_eq_i64(code, 1);   // exit 0 != the pin, but the header parsed
    t_ok(strstr(out3, "exit 0 want -2147483648") != NULL,
         "expected the edge to parse: %s", out3);
}

// ---- the concurrent protocol (W.0.2.3h h3, spec §12) --------------------------------
//
// The agreement law's own shape: every run's stdout is IDENTICAL
// (the final pins hold for each run), so the repeat count is
// observed by a SIDE EFFECT — each run appends one byte to the
// observation file; after `rho test` returns the file holds
// exactly CONC_REPEAT bytes (1 would mean no repeats, 4+ an
// over-run; boot's run count and the self runner's must agree).
static const char *CONC_SRC =
    "// concurrent: true\n"
    "// final: done\n"
    "// out: this line never appears — pinning does not apply\n"
    "use std.fs;\n"
    "fn main() -> i32 {\n"
    "  fs.append_file(\"/tmp/rho-t8b-conc-obs.txt\", \"x\");\n"
    "  printf(\"done\\n\");\n"
    "  return 0;\n"
    "}\n";

static void concurrent_repeats_finals_out_exempt(void) {
    const char *d = fixture("conc_marker_test.rho", CONC_SRC);
    remove("/tmp/rho-t8b-conc-obs.txt");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "ok   file:") != NULL,
         "expected the concurrent case to pass: %s", out);
    // the observation file proves exactly three fresh runs
    FILE *f = fopen("/tmp/rho-t8b-conc-obs.txt", "rb");
    t_ok(f != NULL, "the observation file must exist");
    if (f) {
        char obs[16] = {0};
        usize got = fread(obs, 1, sizeof obs - 1, f);
        fclose(f);
        t_eq_i64((i64)got, 3);
        t_ok(strcmp(obs, "xxx") == 0,
             "expected three appended runs, got '%s'", obs);
    }
    // and a rerun from leftover observation state repeats the same
    remove("/tmp/rho-t8b-conc-obs.txt");
    code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "ok   file:") != NULL,
         "expected the rerun to pass: %s", out);
    f = fopen("/tmp/rho-t8b-conc-obs.txt", "rb");
    if (f) {
        char obs[16] = {0};
        usize got = fread(obs, 1, sizeof obs - 1, f);
        fclose(f);
        t_eq_i64((i64)got, 3);
    }
}

static void concurrent_final_mismatch_fails(void) {
    const char *d = fixture("conc_final_test.rho",
        "// concurrent: true\n"
        "// final: done\n"
        "fn main() -> i32 {\n"
        "  printf(\"busy\\n\");\n"
        "  return 0;\n"
        "}\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "run 1/3: final tail mismatch") != NULL,
         "expected the final mismatch to name the run: %s", out);
}

static void concurrent_exit_checked_every_run(void) {
    const char *d = fixture("conc_exit_test.rho",
        "// concurrent: true\n"
        "fn main() -> i32 {\n"
        "  return 7;\n"
        "}\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "run 1/3: exit 7 want 0") != NULL,
         "expected the per-run exit check: %s", out);
}

static void concurrent_marker_malformed_refuses(void) {
    const char *d = fixture("conc_typo_test.rho",
        "// concurrent: yes\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "malformed // concurrent: 'yes'") != NULL
         && strstr(out, "want true") != NULL,
         "expected the malformed-marker refusal: %s", out);
}

static void concurrent_expect_conflict_refuses(void) {
    const char *d = fixture("conc_expect_test.rho",
        "// concurrent: true\n"
        "// expect: never checked\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "cannot combine with") != NULL,
         "expected the combination refusal: %s", out);
}

static void concurrent_final_must_be_line_aligned(void) {
    // the final pins ride LINE boundaries: a pin matching the
    // suffix of a longer last line ("xreruns: 3" vs "runs: 3")
    // must fail — state lines, not byte suffixes
    const char *d = fixture("conc_align_test.rho",
        "// concurrent: true\n"
        "// final: runs: 3\n"
        "fn main() -> i32 {\n"
        "  printf(\"xreruns: 3\\n\");\n"
        "  return 0;\n"
        "}\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "final tail mismatch") != NULL,
         "expected the line-alignment law: %s", out);
}

// W.weak cut 1 (§12): the heap-bump probe — the allocation-count
// witness. A probe-marked file appends the allocator's final bump
// state word to the captured stdout as one ordinary pin line; the
// value is deterministic (the allocator hands addresses in order,
// the free lists pop LIFO) and byte-identical across both roads'
// VMs on Vec-free programs
static void probe_heap_appends_pin_line(void) {
    const char *d = fixture("probe_heap_test.rho",
        "// probe: heap\n"
        "// out: hi\n"
        "// out: heap: bump=65536\n"
        "fn main() -> i32 {\n"
        "  printf(\"hi\\n\");\n"
        "  return 0;\n"
        "}\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    // the pin above is deliberately WRONG (printf's own machinery
    // allocates) — the failure line must carry the real number,
    // proving the probe line landed and compared as a golden
    t_eq_i64(code, 1);
    t_ok(strstr(out, "heap: bump=65") != NULL,
         "expected the probe line in the golden mismatch: %s", out);
}

static void probe_heap_passes_with_right_pin(void) {
    const char *d = fixture("probe_heap_ok_test.rho",
        "// probe: heap\n"
        "// out: heap: bump=65536\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "1/1 passed") != NULL,
         "expected the probe pin to hold: %s", out);
}

static void probe_heap_malformed_refuses(void) {
    const char *d = fixture("probe_typo_test.rho",
        "// probe: stack\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "malformed // probe: 'stack'") != NULL
         && strstr(out, "want heap") != NULL,
         "expected the malformed-probe refusal: %s", out);
}

static void probe_heap_conflicts_refuse(void) {
    const char *d = fixture("probe_expect_test.rho",
        "// probe: heap\n"
        "// expect: never runs\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "'// probe: heap' cannot combine with") != NULL,
         "expected the probe/expect conflict refusal: %s", out);
    const char *d2 = fixture("probe_conc_test.rho",
        "// probe: heap\n"
        "// concurrent: true\n"
        "fn main() -> i32 { return 0; }\n");
    char out2[256];
    int code2 = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code2, 1);
    t_ok(strstr(out2, "'// probe: heap' cannot combine with") != NULL,
         "expected the probe/concurrent conflict refusal: %s", out2);
}

static void file_err_golden(void) {
    // the panic line pins stderr; exit 101 pins the code
    const char *d = fixture("panic_test.rho",
        "// err: panic: kaboom\n"
        "// exit: 101\n"
        "fn main() -> i32 {\n"
        "    panic(\"kaboom\");\n"
        "    return 0;\n"
        "}\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "1/1 passed") != NULL, "expected a pass: %s",
         out);
}

static void file_compile_fail_reports_diag(void) {
    const char *d = fixture("broken_test.rho",
        "fn main() -> i32 { let x: i32 = \"str\"; return 0; }\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL file:") != NULL
         && strstr(out, "error:") != NULL,
         "expected the compile failure surfaced: %s", out);
}

// ---- must-fail fixtures --------------------------------------------------------------

static void expect_ok(void) {
    const char *d = fixture("mf_test.rho",
        "// expect: is annotated 'i32' but the initializer\n"
        "fn main() -> i32 { let x: i32 = \"str\"; return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "1/1 passed") != NULL,
         "must-fail fixture should pass: %s", out);
}

static void expect_compiles_fails(void) {
    const char *d = fixture("mf2_test.rho",
        "// expect: never appears\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "compiled but `// expect:`") != NULL,
         "expected the compiled-but-must-fail report: %s", out);
}

static void expect_missing_substring(void) {
    const char *d = fixture("mf3_test.rho",
        "// expect: is annotated 'i32' but the initializer\n"
        "// expect: a substring that never renders\n"
        "fn main() -> i32 { let x: i32 = \"str\"; return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "expected substring missing") != NULL,
         "expected the missing-substring report: %s", out);
}

// ---- test blocks --------------------------------------------------------------------

static void blocks_pass_and_whitebox(void) {
    // helper is module-private: the block sees it (white-box)
    const char *d = fixture("blocks.rho",
        "fn helper() -> i32 { return 7; }\n"
        "\n"
        "test \"uses helper\" {\n"
        "    let x = helper();\n"
        "    if x != 7 { panic(\"bad helper\"); }\n"
        "}\n"
        "\n"
        "test \"arith\" {\n"
        "    let mut s = 0;\n"
        "    let mut i = 0;\n"
        "    while i < 10 { i = i + 1; s = s + i; }\n"
        "    if s != 55 { panic(\"bad sum\"); }\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "2/2 passed") != NULL, "expected both ok: %s",
         out);
}

static void block_panic_fails(void) {
    const char *d = fixture("panics.rho",
        "test \"diverges\" {\n"
        "    panic(\"boom\");\n"
        "}\n"
        "\n"
        "test \"clean\" {\n"
        "    let x = 1;\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL block:") != NULL
         && strstr(out, "panic: boom") != NULL
         && strstr(out, "1/2 passed") != NULL,
         "expected the panic verdict: %s", out);
}

static void block_isolation(void) {
    // each block runs in its own program instance: statics reset
    const char *d = fixture("isolation.rho",
        "static mut count: i32 = 0;\n"
        "\n"
        "fn bump() -> i32 { count = count + 1; return count; }\n"
        "\n"
        "test \"first bumps\" {\n"
        "    if bump() != 1 { panic(\"first call must see 0\"); }\n"
        "}\n"
        "\n"
        "test \"second sees fresh\" {\n"
        "    if bump() != 1 { panic(\"static leaked across tests\"); }\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "2/2 passed") != NULL, "expected isolation: %s",
         out);
}

static void block_checked_in_every_mode(void) {
    // a broken test block fails rho check too (spec §12)
    const char *d = fixture("brokenblock.rho",
        "fn main() -> i32 { return 0; }\n"
        "\n"
        "test \"bad\" {\n"
        "    let x: i32 = \"str\";\n"
        "}\n");
    static char pcap[128], full[320];
    snprintf(pcap, sizeof pcap, "%s/out.txt", d);
    snprintf(full, sizeof full,
             "./build/rho check %s/brokenblock.rho >%s 2>&1; "
             "echo $? >%s/code", d, pcap, d);
    (void)system(full);
    char out[512] = "";
    FILE *o = fopen(pcap, "rb");
    if (o) {
        usize got = fread(out, 1, sizeof out - 1, o);
        out[got] = 0;
        fclose(o);
    }
    int code = -1;
    char cpath[160];
    snprintf(cpath, sizeof cpath, "%s/code", d);
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64(code, 1);
    t_ok(strstr(out, "error:") != NULL,
         "check must refuse the broken block: %s", out);
}

// ---- collection, filter, zero-match ---------------------------------------------------

static void sorted_and_filter(void) {
    const char *d = fixture("zblocks.rho",
        "test \"alpha\" { let a = 1; }\n"
        "test \"beta\" { let b = 2; }\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    const char *a = strstr(out, "alpha");
    const char *b = strstr(out, "beta");
    t_ok(a && b && a < b, "expected name-sorted order: %s", out);

    char out2[512];
    code = run_test(d, "beta", out2, sizeof out2);
    t_eq_i64(code, 0);
    t_ok(strstr(out2, "beta") != NULL && strstr(out2, "alpha") == NULL,
         "filter must narrow to beta: %s", out2);
}

static void zero_match_is_honest(void) {
    const char *d = fixture("zblocks.rho",
        "test \"alpha\" { let a = 1; }\n");
    char out[512];
    int code = run_test(d, "nomatch", out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "no tests matched") != NULL,
         "expected the honest zero-match: %s", out);
}

static void dir_pickup_rules(void) {
    // nested dirs: *_test.rho files and block-carrying files;
    // a plain program with neither matches nothing
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "mkdir -p %s/lang %s/deep", dir, dir);
    (void)system(cmd);

    FILE *f;
    char p[256];

    snprintf(p, sizeof p, "%s/lang/plain_test.rho", dir);
    f = fopen(p, "w");
    if (f) { fputs("// out: plain\nfn main() -> i32 { printf(\"plain\\n\"); return 0; }\n", f); fclose(f); }

    snprintf(p, sizeof p, "%s/deep/carry.rho", dir);
    f = fopen(p, "w");
    if (f) { fputs("test \"deep block\" { let q = 3; }\n", f); fclose(f); }

    snprintf(p, sizeof p, "%s/plain_prog.rho", dir);
    f = fopen(p, "w");
    if (f) { fputs("fn main() -> i32 { return 0; }\n", f); fclose(f); }

    char out[512];
    int code = run_test(dir, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "file:") != NULL
         && strstr(out, "plain_test.rho") != NULL
         && strstr(out, "block:") != NULL
         && strstr(out, "deep block") != NULL
         && strstr(out, "2/2 passed") != NULL,
         "expected the nested pickup: %s", out);
}

// ---- the caps ------------------------------------------------------------------------

static void spin_fails_on_fuel(void) {
    // an honest nonterminating test fails via the fuel budget (the
    // wall-clock watchdog backs it up)
    const char *d = fixture("spin.rho",
        "test \"spins\" {\n"
        "    let mut i = 0;\n"
        "    while true { i = i + 1; }\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL block:") != NULL
         && strstr(out, "instruction budget exhausted") != NULL,
         "expected the fuel verdict: %s", out);
}

// 2026-11-04 (§12): `// fuel:` declares the file's own per-case
// instruction budget. B2: a malformed pin refuses VISIBLY — file
// case and block file alike (block cases take the fuel-only
// pre-scan, never parse_headers).
static void fuel_header_malformed_refuses(void) {
    const char *d = fixture("fuel_typo_test.rho",
        "// fuel: 1O1\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "malformed // fuel: '1O1'") != NULL,
         "expected the malformed refusal: %s", out);

    // the block files' fuel-only pre-scan refuses the same way:
    // every block case fails on the bad pin, never runs
    const char *d2 = fixture("fuel_typo_block.rho",
        "// fuel: plenty\n"
        "test \"t\" { let y = 2; }\n");
    char out2[256];
    code = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code, 1);
    t_ok(strstr(out2, "FAIL block:") != NULL
         && strstr(out2, "malformed // fuel: 'plenty'") != NULL,
         "expected the pre-scan refusal: %s", out2);
}

// 2026-11-04 (§12): the declared budget MEANS its number —
// `// fuel: 1` fails even a trivial block on the fuel verdict
// (fast + deterministic, the same diagnostic path as the spin
// row), proving the header reached the block case's run. The
// precedence law the same row pins: a set-and-valid RHO_FUEL
// WINS over the declared pin — under an ambient 2^31 the very
// same file runs green.
static void fuel_header_sets_block_budget(void) {
    const char *d = fixture("fuelone.rho",
        "// fuel: 1\n"
        "test \"tiny\" {\n"
        "    let x = 1;\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL block:") != NULL
         && strstr(out, "instruction budget exhausted") != NULL,
         "expected the declared-budget verdict: %s", out);

    // the knob beats the pin (run_test scrubs RHO_FUEL, so this
    // one rides a direct child with the knob set)
    static char full[512];
    snprintf(full, sizeof full,
             "RHO_FUEL=2147483648 ./build/rho test %s >%s/out2.txt "
             "2>&1; echo $? >%s/code2", d, d, d);
    (void)system(full);
    char cpath[192];
    snprintf(cpath, sizeof cpath, "%s/code2", d);
    int code2 = -1;
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code2) != 1) code2 = -1;
        fclose(cf);
    }
    t_eq_i64(code2, 0);
    char out2[512] = "";
    snprintf(cpath, sizeof cpath, "%s/out2.txt", d);
    FILE *o = fopen(cpath, "rb");
    if (o) {
        usize got = fread(out2, 1, sizeof out2 - 1, o);
        out2[got] = 0;
        fclose(o);
    }
    t_ok(strstr(out2, "1/1 passed") != NULL,
         "expected the knob to win over the pin: %s", out2);
}

// 2026-11-13 (§12): `// cap:` declares the file's own per-case
// wall seconds. B2: a malformed pin refuses VISIBLY — file case
// and block file alike (block cases take the budget pre-scan
// beside // fuel:, never parse_headers).
static void cap_header_malformed_refuses(void) {
    const char *d = fixture("cap_typo_test.rho",
        "// cap: 1O1\n"
        "fn main() -> i32 { return 0; }\n");
    char out[256];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "malformed // cap: '1O1'") != NULL,
         "expected the malformed refusal: %s", out);

    // the block files' budget pre-scan refuses the same way: every
    // block case fails on the bad pin, never runs
    const char *d2 = fixture("cap_typo_block.rho",
        "// cap: plenty\n"
        "test \"t\" { let y = 2; }\n");
    char out2[256];
    code = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code, 1);
    t_ok(strstr(out2, "FAIL block:") != NULL
         && strstr(out2, "malformed // cap: 'plenty'") != NULL,
         "expected the pre-scan refusal: %s", out2);

    // the day bound is part of the law: a number past 86400 is a
    // typo, not a promise
    const char *d3 = fixture("cap_day_bound_test.rho",
        "// cap: 90000\n"
        "fn main() -> i32 { return 0; }\n");
    char out3[256];
    code = run_test(d3, NULL, out3, sizeof out3);
    t_eq_i64(code, 1);
    t_ok(strstr(out3, "malformed // cap: '90000'") != NULL,
         "expected the day-bound refusal: %s", out3);
}

// 2026-11-13 (§12): the declared wall cap MEANS its number —
// `// cap: 1` under a huge declared fuel budget kills a spin on
// the WALL verdict (the fuel budget would run for minutes, so
// the 1s cap is the only armed clock), and a generous cap never
// breaks an honest fast case green.
static void cap_header_means_its_number(void) {
    const char *d = fixture("capone.rho",
        "// fuel: 68719476736\n"
        "// cap: 1\n"
        "test \"spins\" {\n"
        "    let mut i = 0;\n"
        "    while true { i = i + 1; }\n"
        "}\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL block:") != NULL
         && strstr(out, "time cap exceeded (1s)") != NULL,
         "expected the declared-wall verdict: %s", out);

    // a generous declared cap leaves an honest case green: the pin
    // widens the guard, it never replaces the verdict
    const char *d2 = fixture("capwide.rho",
        "// cap: 60\n"
        "test \"tiny\" {\n"
        "    let x = 1;\n"
        "}\n");
    char out2[256];
    code = run_test(d2, NULL, out2, sizeof out2);
    t_eq_i64(code, 0);
    t_ok(strstr(out2, "1/1 passed") != NULL,
         "expected the wide cap to stay green: %s", out2);
}

static void set_flag_refused_under_test(void) {
    // --set is not a test flag: the headers own the parameters
    static char dir[64], full[320];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    (void)system(cmd);
    snprintf(full, sizeof full,
             "./build/rho test %s --set k=v >%s/out.txt 2>&1; "
             "echo $? >%s/code", dir, dir, dir);
    (void)system(full);
    int code = -1;
    char cpath[160];
    snprintf(cpath, sizeof cpath, "%s/code", dir);
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64(code, 2);
}

static void blocks_not_run_under_run(void) {
    // test blocks are checked in every mode but emitted only under
    // the verb: `rho run` runs main alone; the failing block sleeps
    static char dir[64], full[320];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    (void)system(cmd);
    char p[160];
    snprintf(p, sizeof p, "%s/prog.rho", dir);
    FILE *f = fopen(p, "w");
    if (f) {
        fputs("fn main() -> i32 { return 5; }\n"
              "\n"
              "test \"would panic\" {\n"
              "    panic(\"never under run\");\n"
              "}\n", f);
        fclose(f);
    }
    snprintf(full, sizeof full,
             "./build/rho run %s/prog.rho >%s/out.txt 2>&1; "
             "echo $? >%s/code", dir, dir, dir);
    (void)system(full);
    int code = -1;
    char cpath[160];
    snprintf(cpath, sizeof cpath, "%s/code", dir);
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64(code, 5);   // main's own exit; the block never ran

    // under the verb the same block fails honestly
    char out[512];
    code = run_test(dir, NULL, out, sizeof out);
    t_eq_i64(code, 1);
    t_ok(strstr(out, "FAIL block:") != NULL
         && strstr(out, "panic: never under run") != NULL,
         "expected the block verdict under the verb: %s", out);
}

static void main_and_blocks_coexist(void) {
    // a *_test.rho file with both fn main and blocks: one file case
    // plus one block case, each its own program instance
    const char *d = fixture("both_test.rho",
        "// out: from main\n"
        "fn main() -> i32 { printf(\"from main\\n\"); return 0; }\n"
        "\n"
        "test \"block\" { let z = 9; }\n");
    char out[512];
    int code = run_test(d, NULL, out, sizeof out);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "file:") != NULL && strstr(out, "both_test.rho") != NULL
         && strstr(out, "block:") != NULL && strstr(out, "2/2 passed") != NULL,
         "expected file+block cases: %s", out);
}

static void entry_wasm_validates(void) {
    // the entry emission (emit_program_with_entry) has no build
    // verb: dump it via RHO_TEST_DUMP_WASM and wasm-validate the
    // binary (best-effort leg — the dev dep may be absent)
    static char dir[64], full[512];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "mkdir -p %s/wasm", dir);
    (void)system(cmd);
    char p[160];
    snprintf(p, sizeof p, "%s/carry.rho", dir);
    FILE *f = fopen(p, "w");
    if (f) {
        fputs("fn helper() -> i32 { return 3; }\n"
              "static mut st: i32 = 0;\n"
              "test \"validated\" {\n"
              "    let mut g = fn (x: i32) -> i32 { return x * helper(); };\n"
              "    st = g(4);\n"
              "    if st != 12 { panic(\"bad\"); }\n"
              "}\n", f);
        fclose(f);
    }
    if (system("command -v wasm-validate >/dev/null 2>&1") != 0)
        return;
    snprintf(full, sizeof full,
             "RHO_TEST_DUMP_WASM=%s/wasm ./build/rho test %s/carry.rho "
             ">%s/out.txt 2>&1",
             dir, dir, dir);
    (void)system(full);
    snprintf(full, sizeof full, "wasm-validate %s/wasm/*.wasm 2>/dev/null",
             dir);
    int bad = system(full);
    t_eq_i64((i64)bad, 0);
}

// W.0.2.3h h4: the threads target's E2E — a real program built
// with --target=wasm32/wasi-threads carries the shared memory
// section (flags 0x03, max = the wasm32 ceiling LEB 80 80 04),
// refuses PLAIN validation (D19 from the consumer's side), and
// validates + runs under the threads-enabled toolchain
static void threads_target_build_e2e(void) {
    static char dir[64], full[640], mk[128];
    snprintf(dir, sizeof dir, "/tmp/rho-t8b-%d-%d", (int)getpid(), ++seq);
    snprintf(mk, sizeof mk, "mkdir -p %s", dir);
    (void)system(mk);
    char p[160];
    snprintf(p, sizeof p, "%s/hello.rho", dir);
    FILE *f = fopen(p, "w");
    if (f) {
        fputs("fn main() -> i32 {\n"
              "    printf(\"threads hello\");\n"
              "    return 0;\n"
              "}\n", f);
        fclose(f);
    }
    snprintf(full, sizeof full,
             "./build/rho build %s/hello.rho --target=wasm32/wasi-threads "
             "-o %s/h.wasm >%s/out.txt 2>&1; echo $? >%s/code",
             dir, dir, dir, dir);
    (void)system(full);
    int code = -1;
    FILE *cf = fopen("/dev/null", "r");
    (void)cf;
    char codep[192];
    snprintf(codep, sizeof codep, "%s/code", dir);
    cf = fopen(codep, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64((i64)code, 0);
    if (code != 0) return;
    // the memory section: 05 .. 01 03 <min-leb> 80 80 04 — the
    // flags byte 0x03 with the ceiling max
    snprintf(full, sizeof full,
             "xxd -p %s/h.wasm | tr -d '\\n' | "
             "grep -q '0103.*808004' ; echo $? >%s/code",
             dir, dir);
    (void)system(full);
    code = -1;
    cf = fopen(codep, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64((i64)code, 0);
    if (system("command -v wasm-validate >/dev/null 2>&1") != 0)
        return;
    // plain validation REFUSES a shared memory (the D19 law, the
    // consumer's own wording); threads-enabled validation accepts
    snprintf(full, sizeof full,
             "wasm-validate %s/h.wasm >/dev/null 2>&1; "
             "plain=$?; wasm-validate --enable-threads %s/h.wasm "
             ">/dev/null 2>&1; thr=$?; "
             "if [ \"$plain\" != 0 ] && [ \"$thr\" = 0 ]; then "
             "echo 0 >%s/code; else echo 1 >%s/code; fi",
             dir, dir, dir, dir);
    (void)system(full);
    code = -1;
    cf = fopen(codep, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    t_eq_i64((i64)code, 0);
    remove(codep);
}

// B9.1/B9.2: every suite (corpus, lang, modsys, eq, print,
// params, strops, multiline, diag, robust) green under the verb;
// every PARSEABLE fixture fmt-fixpoint-clean (the verb enforces
// the fixpoint; malformed diag sources cannot round-trip fmt);
// the §11 conformance map carries no empty rows. The count is
// DISCOVERED from the report's own total (production-plan §9 leg
// 2 edit: a hardcoded total forced a gate edit per added file).
static void suites_green_fmt_clean_map_full(void) {
    static char out[262144];  // the suites + their stderr grew past 64k
    int code = run_test("tests", NULL, out, sizeof out);
    t_eq_i64((i64)code, 0);
    // the report's own last NON-EMPTY line is "N/M passed":
    // N == M > 0 (a trailing newline must not read as an empty one)
    char *last = out;
    for (char *p = out; *p; p++)
        if (*p == '\n' && p[1] && p[1] != '\n') last = p + 1;
    char *endp = NULL;
    long n = strtol(last, &endp, 10);
    long m = (endp && *endp == '/') ? strtol(endp + 1, NULL, 10) : -1;
    t_ok(n > 0 && n == m,
         "the suites must be failure-free (got %ld/%ld): %.200s", n, m,
         last);

    static char cmd[768];
    snprintf(cmd, sizeof cmd,
             "bad=0; for f in tests/corpus/*_test.rho "
             "tests/lang/*_test.rho tests/modsys/*_test.rho "
             "tests/eq/*_test.rho tests/print/*_test.rho "
             "tests/params/*_test.rho tests/std/*_test.rho "
             "std/*/lib.rho tests/strops/*_test.rho "
             "tests/multiline/*_test.rho tests/robust/*_test.rho; do "
             "./build/rho fmt \"$f\" -o /dev/null >/dev/null 2>&1 "
             "|| bad=1; done; exit $bad");
    t_eq_i64((i64)system(cmd), 0);

    snprintf(cmd, sizeof cmd,
             "python3 tools/conformance.py >/dev/null 2>&1");
    t_eq_i64((i64)system(cmd), 0);
}

static Test tests[] = {
    { "file pass with out/set", file_pass },
    { "block name escapes resolve", block_name_escapes_resolve },
    { "file golden byte-exact", file_golden_byte_exact },
    { "file exit pinned", file_exit_pinned },
    { "file exit malformed refuses (B2)", file_exit_malformed_refuses },
    { "concurrent repeats, finals, out exempt (h3)", concurrent_repeats_finals_out_exempt },
    { "concurrent final mismatch fails (h3)", concurrent_final_mismatch_fails },
    { "concurrent exit checked every run (h3)", concurrent_exit_checked_every_run },
    { "concurrent marker malformed refuses (h3)", concurrent_marker_malformed_refuses },
    { "concurrent + expect conflict refuses (h3)", concurrent_expect_conflict_refuses },
    { "concurrent final line-aligned (h3)", concurrent_final_must_be_line_aligned },
    { "probe heap appends the pin line (W.weak)", probe_heap_appends_pin_line },
    { "probe heap holds with the right pin (W.weak)", probe_heap_passes_with_right_pin },
    { "probe heap malformed refuses (W.weak)", probe_heap_malformed_refuses },
    { "probe heap conflicts refuse (W.weak)", probe_heap_conflicts_refuse },
    { "bound call is direct (T1)", bound_call_is_direct },
    { "file err golden (panic)", file_err_golden },
    { "file compile fail reports diag", file_compile_fail_reports_diag },
    { "expect fixture passes", expect_ok },
    { "expect-but-compiles fails", expect_compiles_fails },
    { "expect missing substring", expect_missing_substring },
    { "blocks pass, white-box", blocks_pass_and_whitebox },
    { "block panic fails", block_panic_fails },
    { "block isolation (statics reset)", block_isolation },
    { "blocks checked in every mode", block_checked_in_every_mode },
    { "name-sorted + filter", sorted_and_filter },
    { "zero match is honest", zero_match_is_honest },
    { "directory pickup rules", dir_pickup_rules },
    { "spin fails on fuel", spin_fails_on_fuel },
    { "fuel header malformed refuses (B2)", fuel_header_malformed_refuses },
    { "fuel header sets the block budget", fuel_header_sets_block_budget },
    { "cap header malformed refuses (B2)", cap_header_malformed_refuses },
    { "cap header means its number", cap_header_means_its_number },
    { "--set refused under test", set_flag_refused_under_test },
    { "blocks not run under run", blocks_not_run_under_run },
    { "main and blocks coexist", main_and_blocks_coexist },
    { "entry wasm validates", entry_wasm_validates },
    { "threads target build e2e (h4)", threads_target_build_e2e },
    { "suites green, fmt-clean, map full", suites_green_fmt_clean_map_full },
    { NULL, NULL },
};

Suite testrun_suite(void) {
    Suite su = { "testrun", tests };
    return su;
}
