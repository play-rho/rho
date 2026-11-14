/* native118_consumer.c — D2c cut 2's C consumer: dlopen the
 * rho-compiled dylib (argv[1]) and call exports that touch the
 * runtime whole — the heap (a Vec of the first n odds, summed),
 * the fmt builder + the literal pool (a formatted string's
 * length), and a plain pool literal. The initializer's window and
 * the thunks' per-call x27 reload carry all three; the expected
 * values are exact (sum of the first 100 odds = 10000, "n=-12345"
 * = 8 chars, "hello, dylib" = 12). "runtime ok" + exit 0 is the
 * smoke's expected pair */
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
  long (*sum)(long) = (long (*)(long))dlsym(h, "rho_heap_sum");
  long (*flen)(long) = (long (*)(long))dlsym(h, "rho_fmt_len");
  long (*llen)(void) = (long (*)(void))dlsym(h, "rho_lit_len");
  if (sum == NULL || flen == NULL || llen == NULL) {
    fprintf(stderr, "dlsym: %s\n", dlerror());
    dlclose(h);
    return 1;
  }
  long a = sum(100);
  long f = flen(-12345);
  long l = llen();
  if (a != 10000) {
    fprintf(stderr, "rho_heap_sum(100) = %ld\n", a);
    dlclose(h);
    return 1;
  }
  if (f != 8) {
    fprintf(stderr, "rho_fmt_len(-12345) = %ld\n", f);
    dlclose(h);
    return 1;
  }
  if (l != 12) {
    fprintf(stderr, "rho_lit_len() = %ld\n", l);
    dlclose(h);
    return 1;
  }
  dlclose(h);
  printf("runtime ok\n");
  return 0;
}
