// testrun.c — the test runner (B8.2, spec §12): file tests and test
// blocks under one verb.
//
//   file test  — a *_test.rho file is a program: fn main runs, exit
//                0 passes; `// out:` lines pin stdout byte-for-byte,
//                `// err:` lines pin stderr, `// exit:` pins the
//                exit code, `// set:` feeds build parameters, and
//                `// expect:` substrings make it a must-fail fixture
//                (the compile fails and every substring renders).
//   block test — a top-level `test "name" { … }`: its synthesized
//                unit fn (the checker's wrapper) is the program's
//                entry, judged by panic versus clean return.
//
// Every case runs in its own forked child (per-test isolation: a
// fresh compile, fresh program instance, nothing leaks into the
// process streams) under a hard wall-clock cap — the parent kills
// the child on overrun. Collection is name-sorted; the trailing
// [filter] word narrows by substring; zero matches exit 1 honestly.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "driver.h"
#include "lex.h"
#include "diag.h"
#include "rho.h"
#include "wasm.h"
#include "mods.h"
#include "check.h"
#include "emit.h"

#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <errno.h>
#include <signal.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

// wall-clock seconds per case. 45 (session 52): the selfrun
// battery rows build whole modules through the interpreted self
// compiler, and the gate runs the battery files in PARALLEL —
// under that load a 20s wall tripped rows that pass unloaded
// (the same accommodation law as the smoke's RHO_FUEL raise)
#define CASE_CAP_S   45
// session 60: the per-case fuel rides the RHO_FUEL knob with the
// 2^31 default (battery_native's pair-cell row builds native75
// through the in-wasm self compiler twice — one block over 2^31;
// the harness fuel family's own accommodation law, drv_run's
// RHO_FUEL the precedent — unset or unparsable keeps the default,
// so the selftest's spin-fails-on-fuel pin is unmoved). *pinned
// reports whether the knob is set AND valid — the operator's
// manual lever, which always wins over the file's declared
// budget (case_fuel below).
static u64 run_fuel_case(bool *pinned) {
    const char *env = getenv("RHO_FUEL");
    if (env) {
        char *end = NULL;
        unsigned long long v = strtoull(env, &end, 10);
        if (end != env && *end == '\0' && v != 0) {
            if (pinned) *pinned = true;
            return (u64)v;
        }
    }
    if (pinned) *pinned = false;
    return (u64)1 << 31;
}
#define SINK_CAP     (256 * 1024)
#define REASON_CAP   512
// the concurrent protocol's repeat count (W.0.2.3h h3, spec §12:
// "the program runs N times"): the runner fixes N = 3 — enough
// runs that an interleaving-dependent tail has three chances to
// disagree, cheap enough that a concurrent case stays inside the
// wall cap's spirit (each run under the same CASE_CAP_S)
#define CONC_REPEAT  3

typedef struct {
    char *path;          // the file under test
    char *name;          // display "file:<path>" / "block:<path>:<test>"
    char *test_name;     // block cases: the raw quoted test name
    char **sets;         // // set: pairs, flat key,value,key,value
    usize nsets;
    char **out_lines;    // // out: goldens (stdout, byte-for-byte)
    usize nout;
    char **err_lines;    // // err: goldens (stderr, byte-for-byte)
    usize nerr;
    char **expects;      // // expect: substrings (must-fail fixture)
    usize nexpect;
    char **final_lines;  // // final: pins (concurrent: stdout tail)
    usize nfinal;
    long exit_code;      // // exit: (default 0)
    u64 fuel;            // // fuel: the file's declared per-case
    bool fuel_set;       // instruction budget (§12; block cases
                         // inherit it through the budget
                         // pre-scan — never parse_headers)
    long wall_s;         // // cap: the file's declared per-case
    bool wall_set;       // wall-clock seconds (§12; block cases
                         // inherit it the same way; 0 = the
                         // CASE_CAP_S default)
    char *bad;           // malformed header pin (B2): fail visibly
    bool concurrent;     // // concurrent: true (§12: out/err pins
    bool conc_wasi;    // // concurrent: wasi — the run rides
                       // the EXTERNAL engine only (§27-8: the
                       // spawn surface; this runner builds +
                       // validates, never interprets)
                         // do not apply; repeats + final agreement)
    // W.weak cut 1 (§12): // probe: heap — after a clean run the
    // runner appends the allocator's final bump state word to the
    // captured stdout as one pin line ("heap: bump=<n>"), the
    // allocation-count witness (a leaked block never returns to
    // the free list; a reclaimed one is reused and the bump
    // stays flat)
    bool probe_heap;
    bool is_block;
    // block cases: the parent's loaded+checked graph, inherited
    // through fork (NULL = this case loads and checks itself)
    ModGraph *shared_g;
} TCase;

// the effective per-case budget (2026-11-04, spec §12): `// fuel:`
// lets a file declare its own instruction budget. The precedence
// is TOTAL, not blended: a set-and-valid RHO_FUEL (the operator's
// lever, the gate's ambient export) WINS over the declared pin;
// the declared pin replaces the 2^31 default when the knob is
// absent or broken. A max() blend would let the default mask a
// typo'd small pin — a declared budget must MEAN its number (the
// B2 law's shape) — and would let one file silently spend past
// the gate's declared ambient. The founding case: the floor
// battery's self-hosted enumstr2 canary grew past the 2^31
// default — make test green under the gate's ambient 2^36, red
// standalone; the battery now declares 2^36 beside its rows.
static u64 case_fuel(const TCase *tc) {
    bool env_wins = false;
    u64 v = run_fuel_case(&env_wins);
    if (!env_wins && tc->fuel_set) v = tc->fuel;
    return v;
}

// ---- small helpers ----------------------------------------------------------------

static char *dupn(const char *s, usize n) {
    char *c = malloc(n + 1);
    memcpy(c, s, n);
    c[n] = 0;
    return c;
}

// Decode a test block's quoted name through the lexer itself:
// the collector sees the raw SOURCE spelling, the child compares
// the PARSED value — a name carrying any escape (\\xHH, \", ...)
// never matched raw-for-parsed ("not found" for a block the file
// plainly carries). One seat of the escape law, no mirror: the
// literal is lexed, its decoded value returned. On refusal (a
// malformed escape — the load pass reports it properly) the raw
// span rides verbatim so the row still runs and fails visibly.
static char *decode_test_name(const char *nm, usize tl) {
    char *probe = malloc(tl + 3);   // the quoted literal + a newline
    probe[0] = '"';
    memcpy(probe + 1, nm, tl);
    probe[tl + 1] = '"';
    probe[tl + 2] = '\n';
    // the normalized text, the tokens, and the decoded value are
    // all arena-owned — no frees here, the probe alone is ours
    char *norm = lex_normalize(probe);
    free(probe);
    if (norm) {
        diag_reset();
        Token *toks = NULL;
        Comment *cs = NULL;
        if (lex("t.rho", norm, &toks, &cs) && toks
            && toks[0].kind == T_STRING)
            return dupn(toks[0].sval, toks[0].slen);
    }
    return dupn(nm, tl);
}

static char *read_file(const char *path) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n < 0) {
        fclose(f);
        return NULL;
    }
    char *buf = malloc((usize)n + 1);
    usize got = fread(buf, 1, (usize)n, f);
    fclose(f);
    buf[got] = 0;
    return buf;
}

static void push_str(char ***arr, usize *n, const char *s, usize len) {
    char *copy = dupn(s, len);
    APUSH(*arr, copy);
    (*n)++;
}

// The golden laws: `// out:` and `// err:` lines each end with a
// newline in the real stream, so the goldens compare as the
// concatenation of lines + '\n' each, byte-for-byte.
static bool lines_match(const char *stream, char **lines, usize n) {
    const char *p = stream;
    for (usize i = 0; i < n; i++) {
        usize want = strlen(lines[i]);
        if (strncmp(p, lines[i], want) != 0) return false;
        p += want;
        if (*p != '\n') return false;
        p++;
    }
    return *p == 0;
}

static void first_diag_line(const char *sink, char *out, usize cap) {
    out[0] = 0;
    if (!sink || !sink[0]) return;
    snprintf(out, cap, "%s", sink);
    char *nl = strchr(out, '\n');
    if (nl) *nl = 0;
}

// The concurrent protocol's final law (W.0.2.3h h3, spec §12):
// `// final:` pins the TAIL of stdout — the last lines, state not
// schedule. The pins must sit at a line boundary and end the
// stream (same line+newline shape as the golden law, anchored at
// the tail instead of the head). No pins vacuously agree.
static bool tail_lines_match(const char *stream, char **lines, usize n) {
    if (n == 0) return true;
    usize want = 0;
    for (usize i = 0; i < n; i++) want += strlen(lines[i]) + 1;
    usize slen = strlen(stream);
    if (slen < want) return false;
    usize off = slen - want;
    if (off > 0 && stream[off - 1] != '\n') return false;
    const char *p = stream + off;
    for (usize i = 0; i < n; i++) {
        usize l = strlen(lines[i]);
        if (strncmp(p, lines[i], l) != 0) return false;
        p += l;
        if (*p != '\n') return false;
        p++;
    }
    return true;
}

// ---- header parsing -----------------------------------------------------------------
//
// Headers are recognized on any line: `// out:`, `// exit:`,
// `// set:`, `// expect:`, `// err:`, `// final:`, and
// `// concurrent:`; one optional space after the colon is stripped
// (so `// out:` alone pins an empty line).

// the // concurrent: marker law (W.0.2.3h h3): the value is
// exactly `true` — anything else is a VISIBLE refusal (the B2
// law's shape: a typo must never silently read as unmarked).
static char *pin_concurrent(const char *body, usize blen, bool *wasi) {
    if (blen == 4 && memcmp(body, "true", 4) == 0) return NULL;
    // W.0.2.3h h4 (§27-8): the wasi value — the file spawns: the
    // in-process runner cannot host threads (the import does not
    // exist there); the build + validate still prove the module,
    // the RUN rides the external engine (tools/wasmtime_leg.py's
    // threads leg, both roads)
    if (blen == 4 && memcmp(body, "wasi", 4) == 0) {
        *wasi = true;
        return NULL;
    }
    char *msg = malloc(28 + blen + 20);
    snprintf(msg, 28 + blen + 20,
             "malformed // concurrent: '%.*s' — want true or wasi",
             (int)blen, body);
    return msg;
}

// the // exit: pin law (B2): [+-]?digits fitting i32 — anything
// else is a VISIBLE refusal, never a silent 0. Same law + wording
// as the self runner's pin_i32. Returns NULL + *out on success,
// the refusal message otherwise.
static char *pin_exit(const char *body, usize blen, long *out) {
    usize at = 0;
    if (blen > 0 && (body[0] == '-' || body[0] == '+')) at = 1;
    if (at >= blen) goto bad;
    long long v = 0;
    for (usize i = at; i < blen; i++) {
        if (body[i] < '0' || body[i] > '9') goto bad;
        v = v * 10 + (body[i] - '0');
        if (v > 2147483648LL) goto bad;
    }
    if (body[0] == '-') v = -v;
    if (v > 2147483647LL || v < -2147483648LL) goto bad;
    *out = (long)v;
    return NULL;
bad:;
    char *msg = malloc(22 + blen + 36);
    snprintf(msg, 22 + blen + 36,
             "malformed // exit: '%.*s' — want [+-]?digits in i32 range",
             (int)blen, body);
    return msg;
}

// the // fuel: pin law (B2, §12, 2026-11-04): plain decimal
// digits fitting u64, 1..2^64-1 — anything else is a VISIBLE
// refusal, never a silent default. Same law + wording shape as
// pin_exit above. Zero refuses too: a zero budget is a typo, not
// a trick (a run that cannot take one step proves nothing).
static char *pin_fuel(const char *body, usize blen, u64 *out) {
    if (blen == 0) goto bad;
    u64 v = 0;
    for (usize i = 0; i < blen; i++) {
        if (body[i] < '0' || body[i] > '9') goto bad;
        u64 d = (u64)(body[i] - '0');
        if (v > (UINT64_MAX - d) / 10) goto bad;
        v = v * 10 + d;
    }
    if (v == 0) goto bad;
    *out = v;
    return NULL;
bad:;
    char *msg = malloc(22 + blen + 34);
    snprintf(msg, 22 + blen + 34,
             "malformed // fuel: '%.*s' — want digits, 1..2^64-1",
             (int)blen, body);
    return msg;
}

// the // cap: pin law (§12, 2026-11-13): the wall-clock twin of
// pin_fuel — plain decimal seconds, 1..86400 (a day; nothing the
// gate runs comes near, so a bigger number is a typo). No
// environment knob exists BY LAW (spec §12: a wall cap is a
// promise about the slowest honest case, not an operator's
// ambient). Zero refuses, the B2 shape.
static char *pin_cap(const char *body, usize blen, long *out) {
    if (blen == 0) goto bad;
    u64 v = 0;
    for (usize i = 0; i < blen; i++) {
        if (body[i] < '0' || body[i] > '9') goto bad;
        u64 d = (u64)(body[i] - '0');
        if (v > (UINT64_MAX - d) / 10) goto bad;
        v = v * 10 + d;
    }
    if (v == 0 || v > 86400) goto bad;
    *out = (long)v;
    return NULL;
bad:;
    char *msg = malloc(21 + blen + 30);
    snprintf(msg, 21 + blen + 30,
             "malformed // cap: '%.*s' — want digits, 1..86400",
             (int)blen, body);
    return msg;
}

static void parse_headers(const char *src, TCase *tc) {
    const char *p = src;
    while (*p) {
        const char *eol = strchr(p, '\n');
        if (!eol) eol = p + strlen(p);
        usize len = (usize)(eol - p);
        const char *body = NULL;
        usize blen = 0;
        static const struct {
            const char *tag;
            char which;
        } tags[] = {
            { "// out:",        'o' },
            { "// exit:",       'x' },
            { "// set:",        's' },
            { "// expect:",     'e' },
            { "// err:",        'r' },
            { "// final:",      'f' },
            { "// concurrent:", 'c' },
            { "// probe:",      'p' },
            { "// fuel:",       'F' },
            { "// cap:",        'W' },
        };
        for (usize t = 0;
             t < (usize)(sizeof tags / sizeof tags[0]) && !body; t++) {
            usize tl = strlen(tags[t].tag);
            if (len >= tl && memcmp(p, tags[t].tag, tl) == 0) {
                body = p + tl;
                blen = len - tl;
                if (blen > 0 && body[0] == ' ') {
                    body++;
                    blen--;
                }
                // tolerate a trailing \r (normalized sources are \n)
                while (blen > 0 && body[blen - 1] == '\r') blen--;
                if (tags[t].which == 'x') {
                    long v = 0;
                    char *pin = pin_exit(body, blen, &v);
                    if (pin) {
                        if (!tc->bad) tc->bad = pin;
                    } else {
                        tc->exit_code = v;
                    }
                } else if (tags[t].which == 's') {
                    const char *eq = memchr(body, '=', blen);
                    if (eq) {
                        char *k = dupn(body, (usize)(eq - body));
                        char *v = dupn(eq + 1,
                                       blen - (usize)(eq - body) - 1);
                        APUSH(tc->sets, k);
                        APUSH(tc->sets, v);
                        tc->nsets++;   // pairs, not strings
                    }
                } else if (tags[t].which == 'e') {
                    push_str(&tc->expects, &tc->nexpect, body, blen);
                } else if (tags[t].which == 'c') {
                    bool wasi_v = false;
                    char *pin = pin_concurrent(body, blen, &wasi_v);
                    if (!pin && wasi_v) tc->conc_wasi = true;
                    if (pin) {
                        if (!tc->bad) tc->bad = pin;
                    } else {
                        tc->concurrent = true;
                    }
                } else if (tags[t].which == 'p') {
                    // the probe law (§12, W.weak cut 1): the only
                    // probe is the heap — the value is exactly
                    // `heap`, anything else a VISIBLE refusal (the
                    // B2 pin law's shape)
                    if (blen == 4 && memcmp(body, "heap", 4) == 0) {
                        tc->probe_heap = true;
                    } else if (!tc->bad) {
                        char *msg = malloc(24 + blen + 18);
                        snprintf(msg, 24 + blen + 18,
                                 "malformed // probe: '%.*s' — want heap",
                                 (int)blen, body);
                        tc->bad = msg;
                    }
                } else if (tags[t].which == 'F') {
                    // the fuel law (§12, 2026-11-04): the file's
                    // declared per-case budget, pin_fuel the B2
                    // refusal shape; the last valid pin wins (the
                    // // exit: overwriting law)
                    u64 v = 0;
                    char *pin = pin_fuel(body, blen, &v);
                    if (pin) {
                        if (!tc->bad) tc->bad = pin;
                    } else {
                        tc->fuel = v;
                        tc->fuel_set = true;
                    }
                } else if (tags[t].which == 'W') {
                    // the cap law (§12, 2026-11-13): the file's
                    // declared per-case wall seconds, pin_cap the
                    // B2 refusal shape; the last valid pin wins
                    long v = 0;
                    char *pin = pin_cap(body, blen, &v);
                    if (pin) {
                        if (!tc->bad) tc->bad = pin;
                    } else {
                        tc->wall_s = v;
                        tc->wall_set = true;
                    }
                }
                // 'o' / 'r' / 'f' handled below (need the line kept)
                if (tags[t].which == 'o') {
                    push_str(&tc->out_lines, &tc->nout, body, blen);
                } else if (tags[t].which == 'r') {
                    push_str(&tc->err_lines, &tc->nerr, body, blen);
                } else if (tags[t].which == 'f') {
                    push_str(&tc->final_lines, &tc->nfinal, body, blen);
                }
            }
        }
        (void)body; (void)blen;
        if (!*eol) break;
        p = eol + 1;
    }
    // the combination law (§12): a must-fail fixture never runs,
    // so the concurrent run protocol has nothing to say about it —
    // combining the two is refused visibly, not silently resolved
    if (tc->concurrent && tc->nexpect > 0 && !tc->bad) {
        tc->bad = strdup("'// concurrent: true' cannot combine with "
                         "`// expect:` — a must-fail fixture never runs");
    }
    // the probe laws (§12, W.weak cut 1): the heap probe reads one
    // defined run's final state — a must-fail fixture never runs,
    // and the repeat protocol has no single heap state to pin
    if (tc->probe_heap && tc->nexpect > 0 && !tc->bad) {
        tc->bad = strdup("'// probe: heap' cannot combine with "
                         "`// expect:` — a must-fail fixture never runs");
    }
    if (tc->probe_heap && (tc->concurrent || tc->conc_wasi)
        && !tc->bad) {
        tc->bad = strdup("'// probe: heap' cannot combine with "
                         "`// concurrent:` — the probe reads one "
                         "defined run");
    }
}

// ---- collection ---------------------------------------------------------------------

// A cheap textual pre-scan for block tests; the parser is the
// authority in the child (an unknown name fails honestly).
static bool has_test_blocks(const char *src) {
    const char *p = src;
    while ((p = strstr(p, "test \"")) != NULL) {
        bool boundary = p == src || p[-1] == '\n' || p[-1] == ' '
                        || p[-1] == '\t';
        if (boundary) return true;
        p += 6;
    }
    return false;
}

// The block files' BUDGET header pre-scan (2026-11-04, §12; the
// wall twin 2026-11-13): block cases never run parse_headers —
// their pins are the block bodies — yet the file-level `// fuel:`
// and `// cap:` budgets must reach them (the battery files are
// block files). Exactly the two budget headers are wired through,
// and nothing else: giving block cases more headers would change
// what existing battery files mean. The malformed refusal lands
// in *bad and fails every block case visibly (run_case_child's
// block arm), the B2 law's shape.
static void scan_budget_headers(const char *src, u64 *fuel, bool *set,
                                long *wall, bool *wall_set, char **bad) {
    const char *p = src;
    while (*p) {
        const char *eol = strchr(p, '\n');
        if (!eol) eol = p + strlen(p);
        usize len = (usize)(eol - p);
        bool is_fuel = len >= 8 && memcmp(p, "// fuel:", 8) == 0;
        bool is_cap = len >= 7 && memcmp(p, "// cap:", 7) == 0;
        if (is_fuel || is_cap) {
            const char *body = p + (is_fuel ? 8 : 7);
            usize blen = len - (is_fuel ? 8 : 7);
            if (blen > 0 && body[0] == ' ') {
                body++;
                blen--;
            }
            // tolerate a trailing \r (normalized sources are \n)
            while (blen > 0 && body[blen - 1] == '\r') blen--;
            if (is_fuel) {
                u64 v = 0;
                char *pin = pin_fuel(body, blen, &v);
                if (pin) {
                    if (!*bad) *bad = pin;
                } else {
                    *fuel = v;
                    *set = true;
                }
            } else {
                long v = 0;
                char *pin = pin_cap(body, blen, &v);
                if (pin) {
                    if (!*bad) *bad = pin;
                } else {
                    *wall = v;
                    *wall_set = true;
                }
            }
        }
        if (!*eol) break;
        p = eol + 1;
    }
}

static void collect_file(const char *path, TCase **cases, usize *n,
                         const char *filter) {
    char *src = read_file(path);
    if (!src) return;
    const char *base = strrchr(path, '/');
    base = base ? base + 1 : path;
    usize bl = strlen(base);

    bool is_test_file = bl > 9
                        && memcmp(base + bl - 9, "_test.rho", 9) == 0;
    if (is_test_file) {
        TCase tc;
        memset(&tc, 0, sizeof tc);
        tc.path = strdup(path);
        tc.exit_code = 0;
        tc.name = malloc(6 + strlen(path) + 1);
        sprintf(tc.name, "file:%s", path);
        parse_headers(src, &tc);
        if (!filter || strstr(tc.name, filter)) {
            APUSH(*cases, tc);
            (*n)++;
        }
    }

    if (has_test_blocks(src)) {
        // the budget pre-scan (2026-11-04 fuel; 2026-11-13 the
        // wall twin): every block case in this file inherits the
        // file's declared budgets
        u64 file_fuel = 0;
        bool file_fuel_set = false;
        long file_wall = 0;
        bool file_wall_set = false;
        char *fuel_bad = NULL;
        scan_budget_headers(src, &file_fuel, &file_fuel_set,
                            &file_wall, &file_wall_set, &fuel_bad);
        const char *p = src;
        while ((p = strstr(p, "test \"")) != NULL) {
            bool boundary = p == src || p[-1] == '\n' || p[-1] == ' '
                            || p[-1] == '\t';
            if (!boundary) {
                p += 6;
                continue;
            }
            const char *nm = p + 6;
            // the end-quote walk honors escapes: a name containing
            // \" keeps its quote (the strchr walk truncated there)
            const char *end = nm;
            while (*end && *end != '"') {
                if (*end == '\\' && end[1]) { end += 2; continue; }
                end++;
            }
            if (!*end) break;
            usize tl = (usize)(end - nm);
            TCase tc;
            memset(&tc, 0, sizeof tc);
            tc.path = strdup(path);
            tc.is_block = true;
            tc.exit_code = 0;
            tc.fuel = file_fuel;
            tc.fuel_set = file_fuel_set;
            tc.wall_s = file_wall;
            tc.wall_set = file_wall_set;
            tc.bad = fuel_bad ? strdup(fuel_bad) : NULL;
            // the LOOKUP name is the parsed value (the child
            // compares the decoded literal — a raw-text name with
            // escapes never matched, "not found" for a block the
            // file plainly carries); the DISPLAY name keeps the
            // raw spelling (it names the source row)
            tc.test_name = decode_test_name(nm, tl);
            tc.name = malloc(7 + strlen(path) + 1 + tl + 2);
            sprintf(tc.name, "block:%s:%.*s", path, (int)tl, nm);
            if (!filter || strstr(tc.name, filter)) {
                APUSH(*cases, tc);
                (*n)++;
            }
            p = end;
        }
    }
    free(src);
}

static void collect_path(const char *path, TCase **cases, usize *n,
                         const char *filter) {
    struct stat st;
    if (lstat(path, &st) != 0) {
        diag_say("rho test: cannot read '%s': %s", path,
                 strerror(errno));
        return;
    }
    if (S_ISDIR(st.st_mode)) {
        DIR *d = opendir(path);
        if (!d) return;
        struct dirent *e;
        while ((e = readdir(d)) != NULL) {
            if (e->d_name[0] == '.') continue;
            usize plen = strlen(path) + strlen(e->d_name) + 2;
            char *sub = malloc(plen);
            snprintf(sub, plen, "%s/%s", path, e->d_name);
            collect_path(sub, cases, n, filter);
            free(sub);
        }
        closedir(d);
        return;
    }
    if (!S_ISREG(st.st_mode)) return;
    usize l = strlen(path);
    if (l > 4 && memcmp(path + l - 4, ".rho", 4) == 0)
        collect_file(path, cases, n, filter);
}

static int case_cmp(const void *a, const void *b) {
    const TCase *x = a, *y = b;
    return strcmp(x->name, y->name);
}

// ---- case execution (the child side) -------------------------------------------------

// Verdict wire: one line "OK" or "NO <reason>" to the pipe.
static void verdict_write(int fd, bool ok, const char *reason) {
    char line[REASON_CAP + 8];
    int n;
    if (ok) {
        n = snprintf(line, sizeof line, "OK\n");
    } else {
        // the verdict stays one line: newlines render as \n
        char flat[REASON_CAP];
        usize w = 0;
        const char *r = reason ? reason : "failed";
        for (; *r && w + 2 < sizeof flat; r++) {
            if (*r == '\n') {
                flat[w++] = '\\';
                flat[w++] = 'n';
            } else if (*r == '\r') {
                continue;
            } else {
                flat[w++] = *r;
            }
        }
        flat[w] = 0;
        n = snprintf(line, sizeof line, "NO %s\n", flat);
    }
    (void)write(fd, line, (usize)n);
}

// The compile shared by every case kind. `sink` captures the
// rendered diagnostics (the must-fail substrings anchor on them).
static WModule *compile_case(const char *path, char **sets, usize nsets,
                             char *sink) {
    diag_reset();
    diag_set_sink(sink, SINK_CAP);
    ModGraph *g = mods_load(path);
    if (!g->ok) return NULL;
    const char **names = NULL, **values = NULL;
    for (usize i = 0; i < nsets; i++) {
        const char *kv[2];
        kv[0] = sets[i * 2];
        kv[1] = sets[i * 2 + 1];
        APUSH(names, kv[0]);
        APUSH(values, kv[1]);
    }
    if (!check_graph_set(g, names, values, nsets)) return NULL;
    return emit_program(g);
}

static void run_case_child(const TCase *tc, int vfd) {
    char *sink = malloc(SINK_CAP);
    sink[0] = 0;

    // must-fail fixtures: the compile fails and every substring
    // renders. Nothing runs. A malformed pin (the concurrent
    // conflict law included) refuses FIRST — a broken header is
    // never silently resolved by the fixture's own protocol
    if (tc->nexpect > 0) {
        if (tc->bad) {
            verdict_write(vfd, false, tc->bad);
            _exit(1);
        }
        WModule *m = compile_case(tc->path, tc->sets, tc->nsets, sink);
        if (m) {
            verdict_write(vfd, false, "compiled but `// expect:` "
                                    "marks a must-fail fixture");
            _exit(1);
        }
        for (usize i = 0; i < tc->nexpect; i++) {
            if (!strstr(sink, tc->expects[i])) {
                char why[REASON_CAP];
                snprintf(why, sizeof why,
                         "expected substring missing: '%s'",
                         tc->expects[i]);
                verdict_write(vfd, false, why);
                _exit(1);
            }
        }
        verdict_write(vfd, true, NULL);
        _exit(0);
    }

    // block cases: the test's wrapper fn is the program entry
    if (tc->is_block) {
        // the fuel pre-scan's malformed refusal (B2): visible, per
        // case, exactly like the file cases' own bad-pin report
        if (tc->bad) {
            verdict_write(vfd, false, tc->bad);
            _exit(1);
        }
        // a shared graph keeps the parent's registered diag files
        // (emit-time diagnostics render with their source lines);
        // a self-loaded case resets and re-registers via its load
        if (!tc->shared_g) diag_reset();
        diag_set_sink(sink, SINK_CAP);
        ModGraph *g = tc->shared_g;
        if (!g) g = mods_load(tc->path);
        Node *test_decl = NULL;
        if (g && g->ok) {
            for (usize di = 0; di < ALEN(g->root->pf->decls); di++) {
                Node *d = g->root->pf->decls[di];
                if (d->kind != ND_TEST) continue;
                if (d->u.test_.len == strlen(tc->test_name)
                    && memcmp(d->u.test_.name, tc->test_name,
                              d->u.test_.len) == 0)
                    test_decl = d;
            }
        }
        if (!test_decl) {
            char why[REASON_CAP];
            snprintf(why, sizeof why,
                     "test block '%s' not found", tc->test_name);
            verdict_write(vfd, false, why);
            _exit(1);
        }
        // a shared graph already checked clean in the parent; a
        // self-loaded one checks here exactly as before
        if (!tc->shared_g && !check_graph_set(g, NULL, NULL, 0)) {
            char why[REASON_CAP];
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "check failed");
            _exit(1);
        }
        Node *wrap = ck_test_fn_of(test_decl);
        if (!wrap) {
            verdict_write(vfd, false, "no wrapper for the test block");
            _exit(1);
        }
        WModule *m = emit_program_with_entry(g, wrap);
        if (!m) {
            char why[REASON_CAP];
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "emit failed");
            _exit(1);
        }
        WBuf *bin = wasm_write(m);
        // debug leg: RHO_TEST_DUMP_WASM=<dir> writes the entry
        // program's binary (the battery's wasm-validate run needs
        // it — this emission path has no build verb)
        const char *dumpd = getenv("RHO_TEST_DUMP_WASM");
        if (dumpd) {
            char dp[512];
            snprintf(dp, sizeof dp, "%s/%d.wasm", dumpd,
                     (int)getpid());
            FILE *df = fopen(dp, "wb");
            if (df) {
                fwrite(bin->buf, 1, bin->len, df);
                fclose(df);
            }
            // the named text form beside the binary (wasm2wat's
            // anonymous view cannot name the slots this debug leg
            // exists to read)
            snprintf(dp, sizeof dp, "%s/%d.wat", dumpd,
                     (int)getpid());
            FILE *wf = fopen(dp, "wb");
            if (wf) {
                fputs(wasm_wat(m), wf);
                fclose(wf);
            }
        }
        WModule *ld = wasm_load(bin->buf, bin->len);
        if (!ld) {
            char why[REASON_CAP];
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "module reload failed");
            _exit(1);
        }
        char *o1, *o2;
        usize l1, l2;
        int code;
        bool ok = wasm_run_capture(ld, "_start", case_fuel(tc), &o1, &l1,
                                   &o2, &l2, &code, NULL);
        if (!ok) {
            // a trap never reaches a defined stop (fuel cap,
            // unreachable): the trap diag renders into the sink
            char why[REASON_CAP];
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "trapped (no defined stop)");
            _exit(1);
        }
        if (code != 0) {
            char why[REASON_CAP];
            first_diag_line(o2, why, sizeof why);
            if (!why[0])
                snprintf(why, sizeof why,
                         "panicked (exit %d)", code);
            verdict_write(vfd, false, why);
            _exit(1);
        }
        verdict_write(vfd, true, NULL);
        _exit(0);
    }

    // file cases: compile, run, judge exit + goldens
    {
        if (tc->bad) {
            verdict_write(vfd, false, tc->bad);
            _exit(1);
        }
        {
            extern bool g_emit_threads;
            g_emit_threads = tc->concurrent;
        }
        WModule *m = compile_case(tc->path, tc->sets, tc->nsets, sink);
        {
            extern bool g_emit_threads;
            g_emit_threads = false;
        }
        if (!m) {
            char why[REASON_CAP];
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "compile failed");
            _exit(1);
        }
        WBuf *bin = wasm_write(m);
        WModule *ld = wasm_load(bin->buf, bin->len);
        if (!ld) {
            verdict_write(vfd, false, "module reload failed");
            _exit(1);
        }
        // the concurrent protocol (W.0.2.3h h3, spec §12 + §8):
        // interleaving is nondeterministic, so stdout/stderr byte
        // pins do not apply — the runner verifies repeat-run
        // invariants instead: CONC_REPEAT fresh instances, every
        // run reaching the defined exit, every run's stdout TAIL
        // agreeing with the // final: pins (state, not schedule).
        // wasm_run builds a fresh instance per call (memory +
        // globals + data segments re-seeded), so the repeats share
        // only the loaded, immutable module
        // W.0.2.3h h4 (§27-8): a `// concurrent: wasi` file spawns:
        // this runner cannot host threads (the wasi import has no
        // in-process seat) — the build under the threads profile
        // and the wasm_load VALIDATION above are this runner's
        // share; the RUN rides the external engine
        // (tools/wasmtime_leg.py's threads leg, both roads)
        if (tc->conc_wasi) {
            verdict_write(vfd, true, NULL);
            _exit(0);
        }
        if (tc->concurrent) {
            for (usize r = 0; r < CONC_REPEAT; r++) {
                char *o1 = NULL, *o2 = NULL;
                usize l1 = 0, l2 = 0;
                int code = -1;
                bool ok = wasm_run_capture(ld, "_start",
                                           case_fuel(tc),
                                           &o1, &l1, &o2, &l2, &code, NULL);
                char why[REASON_CAP];
                if (!ok) {
                    first_diag_line(sink, why, sizeof why);
                    char pre[64];
                    snprintf(pre, sizeof pre, "run %zu/%zu: ",
                             r + 1, (usize)CONC_REPEAT);
                    strncat(pre, why[0] ? why : "trapped (no defined stop)",
                            sizeof pre - strlen(pre) - 1);
                    verdict_write(vfd, false, pre);
                    _exit(1);
                }
                if (code != tc->exit_code) {
                    snprintf(why, sizeof why,
                             "run %zu/%zu: exit %d want %ld", r + 1,
                             (usize)CONC_REPEAT, code, tc->exit_code);
                    verdict_write(vfd, false, why);
                    _exit(1);
                }
                if (!tail_lines_match(o1, tc->final_lines, tc->nfinal)) {
                    snprintf(why, sizeof why,
                             "run %zu/%zu: final tail mismatch: got "
                             "'%.*s'", r + 1, (usize)CONC_REPEAT,
                             (int)(l1 > 120 ? 120 : l1), o1);
                    verdict_write(vfd, false, why);
                    _exit(1);
                }
            }
            verdict_write(vfd, true, NULL);
            _exit(0);
        }
        char *o1 = NULL, *o2 = NULL;
        usize l1 = 0, l2 = 0;
        int code = -1;
        u32 heap_bump = 0;
        bool ok = wasm_run_capture(ld, "_start", case_fuel(tc), &o1, &l1,
                                   &o2, &l2, &code, &heap_bump);
        char why[REASON_CAP];
        if (!ok) {
            first_diag_line(sink, why, sizeof why);
            verdict_write(vfd, false,
                          why[0] ? why : "trapped (no defined stop)");
            _exit(1);
        }
        if (code != tc->exit_code) {
            snprintf(why, sizeof why, "exit %d want %ld", code,
                     tc->exit_code);
            verdict_write(vfd, false, why);
            _exit(1);
        }
        // the heap probe (§12, W.weak cut 1): one pin line, the
        // allocator's final bump word, appended to the captured
        // stdout BEFORE the golden compare — the allocation-count
        // witness rides the ordinary // out: pins
        if (tc->probe_heap) {
            char line[40];
            // RHO_BUMP_DBG=1: the measured floor on stderr — the
            // re-pin knob (RHO_RC_COUNT's own precedent, off by
            // default)
            if (getenv("RHO_BUMP_DBG"))
                fprintf(stderr, "BUMP %u\n", heap_bump);
            int n = snprintf(line, sizeof line, "heap: bump=%u\n",
                             heap_bump);
            usize need = l1 + (usize)n + 1;
            char *grown = realloc(o1, need);
            if (grown) {
                memcpy(grown + l1, line, (usize)n + 1);
                o1 = grown;
                l1 += (usize)n;
            }
        }
        if (tc->nout > 0 && !lines_match(o1, tc->out_lines, tc->nout)) {
            snprintf(why, sizeof why,
                     "stdout golden mismatch: got '%.*s'",
                     (int)(l1 > 120 ? 120 : l1), o1);
            verdict_write(vfd, false, why);
            _exit(1);
        }
        if (tc->nerr > 0 && !lines_match(o2, tc->err_lines, tc->nerr)) {
            snprintf(why, sizeof why,
                     "stderr golden mismatch: got '%.*s'",
                     (int)(l2 > 120 ? 120 : l2), o2);
            verdict_write(vfd, false, why);
            _exit(1);
        }
        verdict_write(vfd, true, NULL);
        _exit(0);
    }
}

// ---- the parent side ------------------------------------------------------------------

static double now_s(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

// ---- the parent-side graph cache (block cases) ------------------------------------------
//
// The block battery of one file repeats the same load+check per
// case — with the self tree past ~30 modules that replay was the
// battery's whole cost (127 blocks x ~1.9s). The compile is
// deterministic, so the parent checks the tree once per path and
// every forked child inherits the checked graph (copy-on-write).
// Per-case isolation keeps its meaning: each child still emits its
// own entry module and runs a fresh program instance. Cases that
// load+check differently (sets, must-fail) never touch the cache,
// and a failing check is not cached — each child reports it exactly
// as the un-cached path did.
static struct {
    char path[512];
    ModGraph *g;
} blk_graph;

static void prime_block_graph(TCase *tc) {
    tc->shared_g = NULL;
    if (!tc->is_block || tc->nsets || tc->nexpect) return;
    if (blk_graph.g && strcmp(blk_graph.path, tc->path) == 0) {
        tc->shared_g = blk_graph.g;
        return;
    }
    static char sink[SINK_CAP];   // swallow the parent-side render
    diag_set_sink(sink, SINK_CAP);
    ModGraph *g = mods_load(tc->path);
    bool ok = g && g->ok && check_graph_set(g, NULL, NULL, 0);
    diag_set_sink(NULL, 0);   // keep the registered files (fork)
    if (!ok) return;
    snprintf(blk_graph.path, sizeof blk_graph.path, "%s", tc->path);
    blk_graph.g = g;
    tc->shared_g = g;
}

// Run one case in a forked child under the wall cap. Returns 0 on
// pass; fills `why` on failure.
// debug path: run the child's logic in-process (RHO_TEST_NOFORK)
// so a crash lands under the debugger
static void run_case_child(const TCase *tc, int vfd);

static int run_case_inproc(const TCase *tc, char *why, usize cap) {
    int scratch[2];
    if (pipe(scratch) != 0) return 1;
    run_case_child(tc, scratch[1]);
    char line[REASON_CAP + 8];
    ssize_t got = read(scratch[0], line, sizeof line - 1);
    close(scratch[0]);
    close(scratch[1]);
    line[got > 0 ? got : 0] = 0;
    if (got <= 0 || line[0] != 'O' || line[1] != 'K') {
        char *nl = strchr(line, '\n');
        if (nl) *nl = 0;
        const char *reason = line[0] == 'N' && line[1] == 'O'
                             ? line + 3 : line;
        if (!reason[0]) reason = "no verdict from the case";
        snprintf(why, cap, "%s", reason);
        return 1;
    }
    return 0;
}

static int run_case_forked(TCase *tc, char *why, usize cap) {
    prime_block_graph(tc);
    if (getenv("RHO_TEST_NOFORK"))
        return run_case_inproc(tc, why, cap);
    fflush(stdout);
    fflush(stderr);
    int pfd[2];
    if (pipe(pfd) != 0) {
        snprintf(why, cap, "pipe failed");
        return 1;
    }
    pid_t pid = fork();
    if (pid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        snprintf(why, cap, "fork failed");
        return 1;
    }
    if (pid == 0) {
        close(pfd[0]);
        run_case_child(tc, pfd[1]);
        _exit(1);   // unreachable
    }
    close(pfd[1]);

    // the effective wall cap (§12, 2026-11-13): the file's
    // declared `// cap:` seconds replace the harness default —
    // the same total-precedence law as case_fuel, minus the
    // knob (a wall cap is a promise about the slowest honest
    // case, not an operator's ambient)
    double cap_s = tc->wall_set ? (double)tc->wall_s
                                : (double)CASE_CAP_S;
    double deadline = now_s() + cap_s;
    int st = 0;
    bool timed_out = false;
    for (;;) {
        pid_t w = waitpid(pid, &st, WNOHANG);
        if (w == pid) break;
        if (w < 0) break;
        if (now_s() > deadline) {
            kill(pid, SIGKILL);
            waitpid(pid, &st, 0);
            timed_out = true;
            break;
        }
        usleep(10000);
    }

    char line[REASON_CAP + 8];
    ssize_t got = read(pfd[0], line, sizeof line - 1);
    close(pfd[0]);
    line[got > 0 ? got : 0] = 0;
    if (timed_out) {
        snprintf(why, cap, "time cap exceeded (%.0fs)", cap_s);
        return 1;
    }
    if (WIFSIGNALED(st)) {
        snprintf(why, cap, "crashed (signal %d)", WTERMSIG(st));
        return 1;
    }
    if (got <= 0 || line[0] != 'O' || line[1] != 'K') {
        char *nl = strchr(line, '\n');
        if (nl) *nl = 0;
        const char *reason = line[0] == 'N' && line[1] == 'O'
                             ? line + 3 : line;
        if (!reason[0]) reason = "no verdict from the case";
        snprintf(why, cap, "%s", reason);
        return 1;
    }
    return 0;
}

// ---- the verb -------------------------------------------------------------------------

int drv_test(const Cli *c) {
    TCase *cases = NULL;
    usize n = 0;
    const char *filter = NULL;
    usize npaths = ALEN(c->paths);
    if (npaths > 1) {
        // the trailing [filter] word: not a path shape (no '/',
        // not a .rho file). A lone input is always a path.
        const char *last = c->paths[npaths - 1];
        usize ll = strlen(last);
        if (!strchr(last, '/')
            && !(ll > 4 && memcmp(last + ll - 4, ".rho", 4) == 0)) {
            filter = last;
            npaths--;
        }
    }
    for (usize i = 0; i < npaths; i++)
        collect_path(c->paths[i], &cases, &n, filter);
    if (n > 1) qsort(cases, n, sizeof *cases, case_cmp);

    if (n == 0) {
        diag_say("rho test: no tests matched");
        return 1;
    }

    usize failed = 0;
    for (usize i = 0; i < n; i++) {
        char why[REASON_CAP + 8];
        double t0 = c->flag_timing ? now_s() : 0;
        if (run_case_forked(&cases[i], why, sizeof why) == 0) {
            if (c->flag_timing)
                printf("ok   %s  [%.1fms]\n", cases[i].name,
                       (now_s() - t0) * 1e3);
            else
                printf("ok   %s\n", cases[i].name);
        } else {
            failed++;
            printf("FAIL %s: %s\n", cases[i].name, why);
            fflush(stdout);
        }
    }
    printf("%zu/%zu passed\n", n - failed, n);
    return failed ? 1 : 0;
}
