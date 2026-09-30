// fmtdirtest.c — the format-placeholder grammar's white-box suite
// (F1.5): the scan law (holes, escapes, literal runs) and the
// directive parser (order, caps, exclusivity, refusals).

#include "selftest.h"
#include "fmtdir.h"

#include <string.h>

// scan a literal and return one line of text: 'h' per hole, '.'
// per literal run, 'E' never (malformation fails the test instead)
static bool scan_ok(const char *s, FmtEv **evs, u32 *nev) {
    const char *err = NULL;
    u32 errpos = 0;
    return fmt_scan(s, strlen(s), evs, nev, &err, &errpos);
}

static void t_ev(const char *in, const char *want) {
    FmtEv *evs = NULL;
    u32 nev = 0;
    if (!scan_ok(in, &evs, &nev)) {
        t_ok(false, "scan refused: %s", in);
        return;
    }
    char got[128];
    u32 n = 0;
    for (u32 i = 0; i < nev && n + 1 < sizeof got; i++)
        got[n++] = evs[i].is_hole ? 'h' : '.';
    got[n] = 0;
    t_eq_str(got, want);
}

static void scan_shapes(void) {
    t_ev("", "");
    t_ev("plain", ".");
    t_ev("a{}b", ".h.");
    t_ev("{}", "h");
    t_ev("{}{}", "hh");
    t_ev("a{{b", "...");      // run 'a', escape '{', run 'b'
    t_ev("}}x", "..");
    t_ev("a{{}}b", "....");   // 'a', '{', '}', 'b' — both escapes, no hole
    t_ev("a{{{}}}b", "..h..");   // 'a', '{', hole, '}', 'b'
    t_ev("{:x}", "h");
    t_ev("v={:>8.3}", ".h");
}

static void scan_refusals(void) {
    const char *bad[] = {
        "{", "}", "a{b", "a}b", "{:}", "{:5", "{:{", "{:5x4}",
        "{:q}", "{:<0>5}", "{:5.3x}", "{:0}", "{:2000}", "{:.100}",
        "{:.}", "{:x.3}", "{:0<5}",
    };
    for (usize i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        FmtEv *evs = NULL;
        u32 nev = 0;
        t_ok(!scan_ok(bad[i], &evs, &nev), "must refuse: %s", bad[i]);
    }
}

static void dir_fields(void) {
    FmtEv *evs = NULL;
    u32 nev = 0;
    if (!scan_ok("{:>10.3}", &evs, &nev) || nev != 1) {
        t_ok(false, "scan {:>10.3}");
        return;
    }
    t_ok(evs[0].is_hole && evs[0].dir.align == '>'
         && !evs[0].dir.zero && evs[0].dir.width == 10
         && evs[0].dir.has_prec && evs[0].dir.prec == 3
         && !evs[0].dir.base, "fields of {:>10.3}");
    if (!scan_ok("{:08x}", &evs, &nev) || nev != 1) {
        t_ok(false, "scan {:08x}");
        return;
    }
    t_ok(evs[0].dir.zero && evs[0].dir.width == 8
         && evs[0].dir.base && evs[0].dir.base_ch == 'x'
         && !evs[0].dir.align && !evs[0].dir.has_prec,
         "fields of {:08x}");
    if (!scan_ok("{:^3}", &evs, &nev) || nev != 1) return;
    t_ok(evs[0].dir.align == '^' && evs[0].dir.width == 3
         && !evs[0].dir.zero, "fields of {:^3}");
    // bare '{}' carries an all-default directive
    if (!scan_ok("{}", &evs, &nev) || nev != 1) return;
    t_ok(!evs[0].dir.align && !evs[0].dir.zero && !evs[0].dir.width
         && !evs[0].dir.has_prec && !evs[0].dir.base,
         "fields of {}");
}

static Test tests[] = {
    { "scan shapes", scan_shapes },
    { "scan refusals", scan_refusals },
    { "directive fields", dir_fields },
    { NULL, NULL },
};

Suite fmtdir_suite(void) {
    Suite su = { "fmtdir", tests };
    return su;
}
