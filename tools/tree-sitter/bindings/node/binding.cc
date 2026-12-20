// The Node addon the tree-sitter runtime binding loads with `setLanguage`:
// it exports the generated TSLanguage pointer behind the `language` property,
// tagged so node-tree-sitter recognizes it (see its UnwrapLanguage).

#include <node_api.h>

extern "C" {
#include "tree_sitter/parser.h"

// The generated parser's entry point.
TSLanguage *tree_sitter_rho(void);
}

// The type tag node-tree-sitter checks before unwrapping the external.
static const napi_type_tag LANGUAGE_TYPE_TAG = {
    0x8AF2E5212AD58ABF, 0xD5006CAD83ABBA16};

static napi_value Init(napi_env env, napi_value exports) {
  napi_value name;
  napi_create_string_utf8(env, "rho", NAPI_AUTO_LENGTH, &name);
  napi_set_named_property(env, exports, "name", name);

  napi_value language;
  napi_create_external(env, (void *)tree_sitter_rho(), nullptr, nullptr,
                       &language);
  napi_type_tag_object(env, language, &LANGUAGE_TYPE_TAG);
  napi_set_named_property(env, exports, "language", language);

  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
