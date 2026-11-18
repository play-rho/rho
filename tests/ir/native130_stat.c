// native130_stat.c — the D2b cut 9b live fixture's C half: the
// archive the smoke compiles and ar packs. Two functions with a
// cross-file shape: add is plain, twice calls it (an intra-
// archive branch — the relocation engine's own pull chain).
// CUT 10's pointer row: pptr is a __DATA word an UNSIGNED
// relocation patches with pcell's absolute seat — PIE slides the
// image, so the word rides dyld's rebase stream (the stat_ptr
// read answers 7 only through a slid pointer; an unslid word
// reads wherever the link-time seat landed under ASLR)
int stat_add(int a, int b) { return a + b; }
int stat_twice(int v) { return stat_add(v, v); }
static long pcell = 7;
static void* pptr = &pcell;
int stat_ptr(void) { return (int)*(long*)pptr; }
