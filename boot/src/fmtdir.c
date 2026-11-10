// fmtdir.c — the format-placeholder scanner/parser (F1.5). The
// grammar lives in fmtdir.h; this file is pure syntax — type
// agreement (base needs an integer, precision a float, the '0'
// flag a number) is the checker's law, not this parse.

#include "fmtdir.h"

#include <string.h>

#define FMT_MAX_WIDTH 1024
#define FMT_MAX_PREC    99

static bool is_digit(char c) { return c >= '0' && c <= '9'; }

// Parse one directive body (between ':' and '}', both exclusive).
// Order is enforced: align, '0', width, '.' prec, base; the
// flag/precision/base exclusivity pairs that are purely syntactic
// are refused here.
static bool parse_dir(const char *s, u32 n, FmtDir *d, const char **err) {
    memset(d, 0, sizeof *d);
    u32 i = 0;
    if (n == 0) {
        *err = "the directive is empty";
        return false;
    }
    // the Debug directive stands alone (A8, type-system §16.1):
    // the spec is exactly '?' — any companion is a refusal
    if (s[0] == '?') {
        if (n != 1) {
            *err = "the debug directive takes no companions in "
                   "0.4.0 — the spec is exactly '?'";
            return false;
        }
        d->debug = true;
        return true;
    }
    if (s[i] == '<' || s[i] == '>' || s[i] == '^') {
        d->align = s[i];
        i++;
    }
    if (i < n && s[i] == '0') {
        d->zero = true;
        i++;
    }
    u64 w = 0;
    bool has_w = false;
    while (i < n && is_digit(s[i])) {
        w = w * 10 + (u64)(s[i] - '0');
        has_w = true;
        i++;
        if (w > FMT_MAX_WIDTH) {
            *err = "the width exceeds 1024";
            return false;
        }
    }
    if (d->zero && (!has_w || w == 0)) {
        *err = "the '0' flag needs a width";
        return false;
    }
    d->width = (u32)w;
    if (i < n && s[i] == '.') {
        i++;
        u64 p = 0;
        bool any = false;
        while (i < n && is_digit(s[i])) {
            p = p * 10 + (u64)(s[i] - '0');
            any = true;
            i++;
            if (p > FMT_MAX_PREC) {
                *err = "the precision exceeds 99";
                return false;
            }
        }
        if (!any) {
            *err = "the precision needs digits";
            return false;
        }
        d->has_prec = true;
        d->prec = (u32)p;
    }
    if (i < n && (s[i] == 'x' || s[i] == 'X' || s[i] == 'o'
                  || s[i] == 'b')) {
        d->base = true;
        d->base_ch = s[i];
        i++;
    }
    if (i != n) {
        *err = "unknown directive (the order is align, '0', width, "
               "'.prec', base)";
        return false;
    }
    if (d->zero && d->align) {
        *err = "the '0' flag and an explicit alignment are exclusive";
        return false;
    }
    if (d->has_prec && d->base) {
        *err = "a precision and a base are exclusive";
        return false;
    }
    return true;
}

bool fmt_scan(const char *s, usize n, FmtEv **evs, u32 *nev,
              const char **err, u32 *errpos) {
    FmtEv *out = NULL;
    u32 lit_start = 0;
    u32 i = 0;
    *evs = NULL;
    *nev = 0;
    *err = NULL;
    *errpos = 0;

    // close the literal run ending at `to` (empty runs skip)
    #define FLUSH_LIT(to) do { \
        if ((to) != lit_start) { \
            FmtEv ev; \
            memset(&ev, 0, sizeof ev); \
            ev.pos = lit_start; \
            ev.len = (to) - lit_start; \
            APUSH(out, ev); \
        } \
    } while (0)

    while (i < n) {
        char c = s[i];
        if (c == '{') {
            if (i + 1 < n && s[i + 1] == '{') {
                // '{{' folds to a one-byte literal run
                FLUSH_LIT(i);
                FmtEv ev;
                memset(&ev, 0, sizeof ev);
                ev.pos = i;
                ev.len = 1;
                APUSH(out, ev);
                i += 2;
                lit_start = i;
                continue;
            }
            if (i + 1 < n && s[i + 1] == '}') {
                FLUSH_LIT(i);
                FmtEv ev;
                memset(&ev, 0, sizeof ev);
                ev.is_hole = true;
                ev.pos = i;
                ev.len = 2;
                APUSH(out, ev);
                i += 2;
                lit_start = i;
                continue;
            }
            if (i + 1 < n && s[i + 1] == ':') {
                u32 j = i + 2;
                while (j < n && s[j] != '}' && s[j] != '{') j++;
                if (j >= n || s[j] != '}') {
                    *err = "a '{:' directive has no closing '}'";
                    *errpos = i;
                    return false;
                }
                FmtDir dir;
                const char *derr = NULL;
                if (!parse_dir(s + i + 2, j - (i + 2), &dir, &derr)) {
                    *err = derr;
                    *errpos = i;
                    return false;
                }
                FLUSH_LIT(i);
                FmtEv ev;
                memset(&ev, 0, sizeof ev);
                ev.is_hole = true;
                ev.pos = i;
                ev.len = j + 1 - i;
                ev.dir = dir;
                APUSH(out, ev);
                i = j + 1;
                lit_start = i;
                continue;
            }
            *err = "stray '{' (write '{{' for a literal brace)";
            *errpos = i;
            return false;
        }
        if (c == '}') {
            if (i + 1 < n && s[i + 1] == '}') {
                FLUSH_LIT(i);
                FmtEv ev;
                memset(&ev, 0, sizeof ev);
                ev.pos = i;
                ev.len = 1;
                APUSH(out, ev);
                i += 2;
                lit_start = i;
                continue;
            }
            *err = "stray '}' (write '}}' for a literal brace)";
            *errpos = i;
            return false;
        }
        i++;
    }
    FLUSH_LIT((u32)n);
    *evs = out;
    *nev = (u32)ALEN(out);
    return true;
}
