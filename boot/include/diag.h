// diag.h — diagnostics: source locations, the error catalog, exit codes.
//
// Law (TODO B0.1, docs/development.md): exit code 1 = compile error,
// exit code 2 = usage / --set refusal. Unknown flags and malformed
// invocations refuse with exit 2 — never silently swallowed. Nothing
// in the compiler exits on its own: diagnostics are recorded, the
// driver turns them into the process exit code.
//
// Rendered form (what `// expect:` substrings anchor on):
//     <file>:<line>:<col>: error: <message>
// Advisory form (W.D7a — never counted, never an exit code):
//     <file>:<line>:<col>: warning: <message>
//
// The catalog: every diagnostic message is written once — in the wave
// that introduces it — and stays stable; the suites anchor on
// substrings of it.

#ifndef DIAG_H
#define DIAG_H

#include "rho.h"

// Register a source file's normalized text so spans can render
// line/column (byte columns, 1-based).
void diag_register_file(const char *name, const char *text);

void diag_err(Span sp, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
int  diag_errors(void);        // compile errors recorded so far
// W.D7a: the advisory channel — rendered like an error but never
// counted, never an exit code, never part of the 0.2.0 floor.
// diag_set_warnings(false) mutes (the --no-warn flag).
void diag_warn(Span sp, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
void diag_set_warnings(bool on);
void diag_line_col(const char *file, u32 off, int *line, int *col);
bool diag_usage_hit(void);     // a usage refusal was recorded

// Record a usage refusal, rendered "rho: <message>". The driver
// turns it into exit 2.
void diag_usage(const char *fmt, ...)
    __attribute__((format(printf, 1, 2)));

// One line to the current sink, no error counted — informational
// output on the diagnostics channel.
void diag_say(const char *fmt, ...)
    __attribute__((format(printf, 1, 2)));

// Capture mode for tests and in-process reuse: rendering goes to a
// buffer instead of stderr. diag_reset restores stderr and clears
// all state (registered files, counts, sink).
void diag_set_sink(char *buf, usize cap);
void diag_reset(void);

// The multi-file verbs' seat: drop the registered-file registry
// only (span resolution and the walk's memory). Unlike
// diag_reset it keeps the capture sink, the warning state and the
// hold depth alive — a batched verb resets BETWEEN files, never
// the channel its caller is reading.
void diag_forget_files(void);

// W.0.2.3i2: the probe channel — while the suppression depth is
// positive, diag_err renders nothing and counts nothing (warnings
// too). For checker probes that re-check an expression the real
// walk will check again: each error reports exactly once, at the
// real site. Pairs must nest; the counter never goes negative.
void diag_hold_begin(void);
void diag_hold_end(void);

#endif // DIAG_H
