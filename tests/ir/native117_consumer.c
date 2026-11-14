/* native117_consumer.c — D2c cut 1's C consumer: dlopen the
 * rho-compiled dylib (argv[1]), resolve the exported C symbols
 * through the export trie, and call them across the ABI. The
 * "dylib ok" line + exit 0 is the smoke's expected pair */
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
  long (*add)(long, long) = (long (*)(long, long))dlsym(h, "rho_add");
  long (*scale)(long, long) = (long (*)(long, long))dlsym(h, "rho_scale");
  if (add == NULL || scale == NULL) {
    fprintf(stderr, "dlsym: %s\n", dlerror());
    dlclose(h);
    return 1;
  }
  long a = add(2, 5);
  long s = scale(3, 4);
  if (a != 7) {
    fprintf(stderr, "rho_add(2,5) = %ld\n", a);
    dlclose(h);
    return 1;
  }
  if (s != 12) {
    fprintf(stderr, "rho_scale(3,4) = %ld\n", s);
    dlclose(h);
    return 1;
  }
  dlclose(h);
  printf("dylib ok\n");
  return 0;
}
