/* native116_helper.c — D2b cut 3's C-compiled helper (the smoke
 * compiles it into a dylib beside the fixture; the build's
 * --dylib flag binds its exports). The functions are deliberately
 * trivial: the E2E proves the LIBRARY lane (a second ordinal,
 * the export-trie resolution), not the arithmetic */
int rho_helper_add(int a, int b) { return a + b; }
int rho_helper_scale(int a) { return a * 7; }
/* the float and wide lanes (the coverage repayment): a double
 * through the v0 seat, a long through the x0 64-bit seat */
double rho_helper_frac(double x) { return x - (double)(int)x; }
long rho_helper_wide(long a) { return a * 1000003L; }
