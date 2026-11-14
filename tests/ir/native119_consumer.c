/* native119_consumer.c — D2c cut 4's C consumer: dlopen the
 * rho-compiled dylib (argv[1]) whose own load commands pull the
 * clang-compiled helper dylib in transitively, then call the
 * export that answers through BOTH imports (the helper's add +
 * libSystem's getpid guards the path). The prototypes come from
 * the generated header (-include at the compile). "extern-in-dylib
 * ok" + exit 0 is the smoke's expected pair */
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
  int64_t (*sum)(int64_t, int64_t) = (int64_t (*)(int64_t, int64_t))dlsym(h, "rho_sum_via");
  if (sum == NULL) {
    fprintf(stderr, "dlsym: %s\n", dlerror());
    dlclose(h);
    return 1;
  }
  long r = sum(19, 23);
  if (r != 42) {
    fprintf(stderr, "rho_sum_via(19,23) = %ld\n", r);
    dlclose(h);
    return 1;
  }
  dlclose(h);
  printf("extern-in-dylib ok\n");
  return 0;
}
