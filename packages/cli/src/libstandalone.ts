/**
 * The standalone library package shape (`rho build --lib`): the text tails
 * that turn one generated glue into a self-contained npm package's entry
 * module. The shape's laws:
 *
 * - The wasm is static — the ordinary `library: true` build, no `rho.core`
 *   import — and ships as `<name>.wasm` beside `<name>.js`.
 * - The glue carries its typed runtime machinery locally (the frozen bundle
 *   `scripts/bundle-lib-runtime.mjs` emits, embedded by the generator's
 *   `vendoredRuntime` option): the tarball has no undeclared import and no
 *   network or registry dependency.
 * - The module initializes ONCE, at import: a top-level await loads the
 *   sibling wasm (Node fs or fetch — the glue's own sibling reader) and
 *   instantiates it, and every exported function/member becomes one direct
 *   named export — the exact validated binding the module object carries,
 *   so the declarations type each as `<Module>["name"]`.
 * - The module object stays the default export, and the
 *   `load<Name>(source?, options?)` / `compile<Name>` named exports stay
 *   for hosts that manage bytes or instances themselves.
 *
 * Node-only by construction (the CLI reads the frozen bundle from its own
 * dist); the generated text is host-free.
 */

import { readFileSync } from "node:fs";
import type { RhoTsNames } from "@play-rho/compiler";

/** The frozen runtime bundle's text, read once per process. */
let cachedBundle: string | undefined;

/**
 * The runtime bundle the CLI build froze (`dist/lib-runtime.js`, from
 * `src/lib-runtime-entry.ts` over `@play-rho/runtime`). Missing is a named
 * build-tool refusal — a CLI whose build step did not run cannot produce a
 * self-contained package, and a silent broken glue is the one outcome the
 * law forbids.
 */
export function libRuntimeBundle(): string {
  if (cachedBundle === undefined) {
    const url = new URL("./lib-runtime.js", import.meta.url);
    try {
      cachedBundle = readFileSync(url, "utf8");
    } catch {
      throw new Error(
        "the CLI's frozen runtime bundle is missing (dist/lib-runtime.js) — rebuild the CLI so 'rho build --lib' can embed the runtime machinery a standalone package carries",
      );
    }
  }
  return cachedBundle;
}

/** The inputs the standalone tails are generated from. */
export interface StandaloneTailInput {
  /** The TS names of the module (prefix-carrying load/compile/module). */
  names: RhoTsNames;
  /** The wasm file name the glue reads (`<name>.wasm`). */
  wasmName: string;
  /**
   * The module object's declared surface (the generator's
   * `moduleMembers`), minus the names the glue file already exports
   * top-level (`load<Name>`, `compile<Name>`) — a module export sharing one
   * of those names keeps its method on the module object and skips the
   * direct export, the same skip-never-approximate law the walk applies.
   */
  members: string[];
}

/**
 * The default module object's identifier: the PascalCase prefix + a
 * `Package` suffix, suffixed further until free of every declared name in
 * the file — deterministic, and collision-free against the module surface,
 * the load/compile entries and the generated type names.
 */
export function packageObjectName(input: StandaloneTailInput): string {
  const taken = new Set<string>([
    ...input.members,
    input.names.load,
    input.names.compile,
    input.names.module,
    input.names.error,
    input.names.imports,
    input.names.loadOptions,
    input.names.coreExports,
  ]);
  let name = `${input.names.prefix}Package`;
  while (taken.has(name)) {
    name = `${name}Default`;
  }
  return name;
}

/**
 * The standalone JS tail: the once-per-import instantiation and the direct
 * named exports. Each named export binds the SAME value the module object
 * carries (a closure or a class), so calling it crosses the identical
 * validated wrapper — no second implementation, no divergence.
 */
export function standalonePackageJs(input: StandaloneTailInput): string {
  const objectName = packageObjectName(input);
  const lines: string[] = [
    ``,
    `// The package's module: instantiated ONCE, at import, from ${input.wasmName}`,
    `// beside this file (Node fs or fetch — the sibling reader ${input.names.load}() itself`,
    `// uses). Everything below binds off this one instance.`,
    `const ${objectName} = await ${input.names.load}();`,
    ``,
    `// One direct named export per exported function/member — the exact`,
    `// validated binding the module object carries.`,
  ];
  for (const member of input.members) {
    lines.push(`export const ${member} = ${objectName}.${member};`);
  }
  lines.push(``, `export default ${objectName};`, ``);
  return lines.join("\n");
}

/**
 * The standalone declarations tail: one `export declare const` per named
 * export, typed straight off the module interface (`<Module>["name"]`), and
 * the module object as the default export. Every call a consumer makes
 * through the bare specifier types exactly as the same call through
 * `load<Name>()`'s module object.
 */
export function standalonePackageDts(input: StandaloneTailInput): string {
  const objectName = packageObjectName(input);
  const lines: string[] = [
    ``,
    `/**`,
    ` * The package's module object, instantiated once at import from`,
    ` * ${input.wasmName}: one validated method per export, the same surface`,
    ` * ${input.names.load}() answers.`,
    ` */`,
    `declare const ${objectName}: ${input.names.module};`,
    ``,
  ];
  for (const member of input.members) {
    lines.push(`export declare const ${member}: ${input.names.module}["${member}"];`);
  }
  lines.push(``, `export default ${objectName};`, ``);
  return lines.join("\n");
}
