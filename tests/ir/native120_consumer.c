/* native120_consumer.c — the pool-tail witness's C consumer:
 * dlopen the rho-compiled dylib (argv[1]), call rho_len5 (the
 * export whose module image ends mid-word — the 5-byte pool),
 * and assert the answer across the padded thunk band. The
 * "pooltail ok" line + exit 0 is the smoke's expected pair */
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: %s <lib.dylib>\n", argv[0]);
    return 2;
  }
  void *h = dlopen(argv[1], RTLD_NOW);
  if (h == NULL) {
    fprintf(stderr, "dlopen: %s\n", dlerror());
    return 1;
  }
  long (*len5)(void) = (long (*)(void))dlsym(h, "rho_len5");
  if (len5 == NULL) {
    fprintf(stderr, "dlsym: %s\n", dlerror());
    dlclose(h);
    return 1;
  }
  long v = len5();
  if (v != 5) {
    fprintf(stderr, "rho_len5() = %ld\n", v);
    dlclose(h);
    return 1;
  }
  dlclose(h);
  printf("pooltail ok\n");
  return 0;
}
