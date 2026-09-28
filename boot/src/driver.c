// driver.c — verb implementations.
//
// The pipeline arrives with the waves; until its wave lands a verb
// refuses honestly with exit 1 (a usage-shaped problem would be a
// lie — the invocation is valid, the compiler is not done).

#include "driver.h"
#include "diag.h"

static int not_yet(const char *verb, const char *wave) {
    diag_say("rho: %s is not implemented yet (%s)", verb, wave);
    return 1;
}

int drv_build(const Cli *c) { (void)c; return not_yet("build", "the pipeline lands with B6.3"); }
int drv_run(const Cli *c)   { (void)c; return not_yet("run",   "the pipeline lands with B6.3"); }
int drv_check(const Cli *c) { (void)c; return not_yet("check", "the checker lands with B4"); }
int drv_fmt(const Cli *c)   { (void)c; return not_yet("fmt",   "the printer lands with B8.1"); }
int drv_test(const Cli *c)  { (void)c; return not_yet("test",  "the runner lands with B8.2"); }
