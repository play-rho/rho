// native131_consumer.c — the panic-boundary consumer (D2d cut
// 1): dlopen the artifact, prove the runtime live through the
// ok export, then call the panicking export — the process dies
// by rho's defined trap (the smoke asserts the death and the
// absence of every row past it; this line never returns)
#include <dlfcn.h>
#include <stdio.h>
#include <stdint.h>

int main(int argc, char** argv) {
  if (argc < 2) { fprintf(stderr, "usage: consumer <dylib>\n"); return 2; }
  void* h = dlopen(argv[1], RTLD_NOW);
  if (!h) { fprintf(stderr, "dlopen: %s\n", dlerror()); return 3; }
  int64_t (*ok)(void) = (int64_t (*)(void))dlsym(h, "rho_ok");
  int64_t (*boom)(void) = (int64_t (*)(void))dlsym(h, "rho_boom");
  if (!ok || !boom) { fprintf(stderr, "dlsym failed\n"); return 4; }
  if (ok() != 7) { fprintf(stderr, "ok wrong\n"); return 5; }
  printf("consumer ok\n");
  fflush(stdout);
  int64_t v = boom();
  fprintf(stderr, "UNREACHABLE %ld\n", (long)v);
  return 6;
}
