// checktest_i.h — the white-box test drivers' shared harness: the
// sh/write_file pair the wr5 family's two TUs both ride (definitions
// in checktest_wr5.c; interp_i.h's cross-TU pattern — the helper
// loses static, the header carries the contract)
#ifndef CHECKTEST_I_H
#define CHECKTEST_I_H
int sh(const char *cmd);
void write_file(const char *path, const char *txt);
extern u64 wr5fs_seed;
u32 wr5fs_next(u32 bound);
#endif
