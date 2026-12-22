/**
 * The playground's fs-tier host shims: re-exported from @play-rho/runtime,
 * where the page faces live beside the streams shim — the seeded in-memory
 * root (`wasiFileRootImports`) and the Origin-Private File System shim
 * (`opfsFileRootImports`, the persistent page root). `rho run` binds the
 * CLI's `node:fs` shim (its own `wasiByteImports`), wasmtime binds the
 * functions natively over a preopen, and a page binds one of THESE: the
 * same preview1 contract, so a file-reading program runs in the browser
 * exactly as it runs on the command line and answers the same bytes.
 */

export {
  wasiFileRootImports,
  opfsFileRootImports,
  type FsSeedFiles,
  type FsWrite,
  type OpfsDirectoryHandle,
  type OpfsFileHandle,
  type OpfsSyncAccessHandle,
} from "@play-rho/runtime";
