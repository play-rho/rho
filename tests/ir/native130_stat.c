// native130_stat.c — the D2b cut 9b live fixture's C half: the
// archive the smoke compiles and ar packs. Two functions with a
// cross-file shape: add is plain, twice calls it (an intra-
// archive branch — the relocation engine's own pull chain).
// CUT 11 splits the pointer row into its own container
// (native130_ptr.c) — the smoke's two --static rows answer one
// program (the container concat's own E2E)
int stat_add(int a, int b) { return a + b; }
int stat_twice(int v) { return stat_add(v, v); }
