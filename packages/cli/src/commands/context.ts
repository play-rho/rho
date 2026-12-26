/**
 * The one context every command arm receives: what `runCommand` parsed
 * before the dispatch decided. The arms read the raw argv — the command
 * word is `args[0]` — and nothing else; every shared capability lives in
 * the modules beside this file.
 */
export interface CommandContext {
  /** The process argv after the program name; `args[0]` is the command word. */
  args: string[];
  /** The resolved command word (`args[0]`); the dispatcher has already handled the bare invocation. */
  cmd: string;
}
