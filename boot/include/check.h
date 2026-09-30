// check.h — the checker (B4): symbols, types, traits over the
// module graph. `check_graph` is the whole-program pass; it records
// diagnostics and returns false when any did.
//
// Resolution order (module-system §9 + type-system): locals →
// module items → root build-parameter consts → the prelude. The
// prelude is ordinary rho source (boot/prelude/prelude.rho) loaded
// like any module; its types (Option/Result) and traits (Eq/Ord/
// Hash/Show) are addressed by identity.

#ifndef CHECK_H
#define CHECK_H

#include "mods.h"

bool check_graph(ModGraph *g);

// The full pipeline entry with build parameters (--set overrides).
bool check_graph_set(ModGraph *g, const char **names, const char **values,
                     usize nsets);

// Test blocks (B8.2): the wrapper fn of a checked test decl — the
// test verb's emission entry (NULL before the pass runs). The
// wrapper is a synthesized unit fn over the test's body.
Node *ck_test_fn_of(Node *test_decl);

#endif // CHECK_H
