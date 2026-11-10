// fmtdir.h — the format-placeholder grammar (F1.5, spec §5 /
// type-system §16): one scan law shared by the checker (validation)
// and the emitters (printf/eprintf/format rendering), so the two
// can never drift.

#ifndef RHO_FMTDIR_H
#define RHO_FMTDIR_H

#include "rho.h"

// The directed placeholder grammar (spec §5):
//
//   placeholder := '{}' | '{' ':' directive '}'
//   directive   := [align] ['0'] [width] ['.' prec] [base] | '?'
//   align       := '<' | '>' | '^'
//   width       := digits          (1..=1024)
//   prec        := digits          (0..=99)
//   base        := 'x' | 'X' | 'o' | 'b'
//
// '?' is the Debug directive (A8, type-system §16.1) and takes no
// companions: the spec is exactly '?'. plus the escapes '{{' and
// '}}' for literal braces. Any other stray brace is a compile
// error, as is every malformed directive.
typedef struct FmtDir {
    char align;      // 0 none (type default), '<', '>', '^'
    bool zero;       // the '0' flag (numbers only; needs a width)
    u32 width;       // 0 = none
    bool has_prec;   // '.' present (floats only)
    u32 prec;        // fractional digits
    bool base;       // a base directive present
    char base_ch;    // 'x' | 'X' | 'o' | 'b'
    bool debug;      // the '?' Debug directive, alone (A8)
} FmtDir;

// One scan event: a literal run (possibly a single escaped brace)
// or a placeholder. Runs between escapes stay separate events so
// the emitted text never needs unescaping.
typedef struct FmtEv {
    bool is_hole;    // false: a literal run
    u32 pos;         // byte offset in the format string
    u32 len;         // run length / placeholder length
    FmtDir dir;      // holes only
} FmtEv;

// Scan a format literal into events. Bare '{}' and directed
// '{:…}' are holes; '{{'/'}}' fold to one-byte literal runs; every
// other byte joins the surrounding run. Returns false with a
// static message and the offending byte offset on malformation.
bool fmt_scan(const char *s, usize n, FmtEv **evs, u32 *nev,
              const char **err, u32 *errpos);

#endif // RHO_FMTDIR_H
