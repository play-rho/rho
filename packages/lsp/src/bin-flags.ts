/**
 * The shared `--help` / `--version` faces of the `rho-lsp` and `rho-dap`
 * bins — the one spelling both answer with, so an editor author (or a
 * human probing the toolchain) gets the same answer from either.
 *
 * The imports stay light on purpose: the compiler's constants entry only,
 * the same one `rho --help` reads, so a probe of the version or the manual
 * never compiles the server graph (the whole point of the bins' dynamic
 * import of the server module).
 */

import { VERSION } from "@play-rho/compiler/constants";

/** The flags one bin answers before starting its server. */
export interface BinFace {
  /** The executable's name, as the help and version lines spell it. */
  readonly name: string;
  /** The one-line summary under the usage. */
  readonly summary: readonly string[];
  /** The name of what the server decodes (a rho_debug section, nothing). */
  readonly serverNote: string;
}

/**
 * Read `process.argv` (minus node and the script path) and answer the
 * informational flags: returns `"help"` or `"version"` when the caller
 * should print and exit 0, `undefined` when the server should start.
 */
export function binFaceCommand(argv: readonly string[]): "help" | "version" | undefined {
  if (argv.some((a) => a === "-h" || a === "--help")) return "help";
  if (argv.some((a) => a === "-v" || a === "-V" || a === "--version")) return "version";
  return undefined;
}

/** The manual's text: usage, summary, options, the unknown-argument law. */
export function renderBinHelp(face: BinFace): string {
  const lines: string[] = [];
  lines.push(`${face.name} ${VERSION} — ${face.serverNote}`);
  lines.push("");
  lines.push(`Usage: ${face.name} [<flags>]`);
  lines.push("");
  for (const line of face.summary) lines.push(`  ${line}`);
  lines.push("");
  lines.push("Options:");
  lines.push("  --stdio            serve over stdio (the default and only transport; accepted so a generic editor launch line works verbatim)");
  lines.push("  -h, --help         print this manual and exit 0");
  lines.push("  -v, -V, --version  print the version line and exit 0");
  lines.push("");
  lines.push("Any other argument prints one warning on stderr (the log channel, never");
  lines.push("the protocol) and the server still starts — an unknown editor flag must");
  lines.push("not cost the session.");
  return lines.join("\n");
}

/** The version line: the toolchain's own VERSION, the one `rho --version` prints. */
export function renderBinVersion(face: BinFace): string {
  return `${face.name} ${VERSION}`;
}

/** The stderr warning for arguments no flag answers. */
export function renderBinUnknownArgs(face: BinFace, argv: readonly string[]): string {
  return `${face.name}: ignoring unknown argument${argv.length === 1 ? "" : "s"} ${argv.map((a) => `'${a}'`).join(" ")} — '${face.name} --help' names the flags the bin answers`;
}

/** True when the argument list carries a flag the bin documents. */
export function isDocumentedArg(arg: string): boolean {
  return arg === "--stdio" || arg === "-h" || arg === "--help" || arg === "-v" || arg === "-V" || arg === "--version";
}
