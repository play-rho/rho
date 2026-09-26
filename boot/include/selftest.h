// selftest.h — in-binary unit test harness.
//
// A test is a void function that returns on success and calls
// ST_FAIL (via the CHECK macros) on failure. Tests run in
// registration order; failures print file:line and a message; the
// run exits 1 when anything failed. No test may sleep or wait.

#ifndef SELFTEST_H
#define SELFTEST_H

typedef void (*TestFn)(void);

typedef struct {
  const char *name;
  TestFn fn;
} TestCase;

// Implemented in selftest.c; modules append via REGISTER_TEST below.
extern TestCase g_tests[512];
extern int g_test_count;

#define REGISTER_TEST(fname)                                            \
  static void register_##fname(void) __attribute__((constructor));      \
  static void register_##fname(void) {                                  \
    g_tests[g_test_count].name = #fname;                                \
    g_tests[g_test_count].fn = fname;                                   \
    g_test_count++;                                                     \
  }

// Current test bookkeeping (set by the runner).
extern const char *g_test_cur;
extern int g_test_failures;

void st_fail(const char *file, int line, const char *fmt, ...)
    __attribute__((format(printf, 3, 4)));

#define CHECK(cond)                                                     \
  do {                                                                  \
    if (!(cond))                                                        \
      st_fail(__FILE__, __LINE__, "CHECK(%s) failed", #cond);            \
  } while (0)

#define CHECK_I64(a, b)                                                 \
  do {                                                                  \
    long long va_ = (long long)(a), vb_ = (long long)(b);               \
    if (va_ != vb_)                                                     \
      st_fail(__FILE__, __LINE__, "CHECK_I64(%s == %s): %lld != %lld",  \
              #a, #b, va_, vb_);                                        \
  } while (0)

#define CHECK_STR(a, b)                                                 \
  do {                                                                  \
    const char *va_ = (a), *vb_ = (b);                                  \
    if (!va_ || !vb_ || strcmp(va_, vb_) != 0)                           \
      st_fail(__FILE__, __LINE__, "CHECK_STR(%s == %s): %s != %s",      \
              #a, #b, va_ ? va_ : "(null)", vb_ ? vb_ : "(null)");       \
  } while (0)

#define CHECK_TRUE(cond) CHECK(cond)

#endif // SELFTEST_H
