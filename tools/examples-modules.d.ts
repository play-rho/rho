/**
 * Types for the virtual modules provided by `tools/esbuild-examples.mjs`.
 * Bundled by esbuild only; there is no file to resolve at type-check time.
 */

/** One showcased rho program, as bundled from `examples/`. */
interface BundledExample {
  /** File name inside `examples/`, e.g. `01-fibonacci.rho`. */
  file: string;
  /** Display name from the `// title:` header. */
  title: string;
  /** What `main()` returns, from the `// expect:` header. */
  expect: string;
  /** The whole file, metadata header included. */
  text: string;
  /** The program without its metadata header. */
  program: string;
}

declare module "examples:playground" {
  const examples: ReadonlyArray<BundledExample>;
  export default examples;
}

declare module "examples:bench" {
  const benchmarks: ReadonlyArray<BundledExample>;
  export default benchmarks;
}
