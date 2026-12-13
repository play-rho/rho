/**
 * Where the extension finds the `rho` CLI and what it can do with it: the
 * version probe behind the status bar and the `rho.cli.path` resolution the
 * task provider uses. Kept free of the `vscode` module so it can be
 * unit-tested and reused without an extension host.
 */
import { spawn } from "node:child_process";

/** The outcome of probing the rho CLI for its version. */
export interface RhoToolchain {
  /** The version string ("0.1.0"), or null when the CLI could not be probed. */
  version: string | null;
  /** The full first output line ("rho 0.1.0"), when there was one. */
  detail: string | null;
  /** Why the probe failed, when version is null. */
  error: string | null;
}

/** How long `rho --version` may take before we give up on it. */
export const VERSION_TIMEOUT_MS = 5000;

/**
 * The version out of `rho --version` output ("rho 0.1.0 — ..."): the second
 * whitespace-delimited field of the first line. Null when the output does
 * not look like rho's.
 */
export function parseVersionOutput(output: string): string | null {
  const firstLine = output.trimEnd().split("\n", 1)[0] ?? "";
  const match = /^rho\s+(\S+)/.exec(firstLine);
  return match?.[1] ?? null;
}

/** The spawn for a version probe: the configured CLI path with `--version`. */
export function versionSpawn(cliPath: string): { command: string; args: string[] } {
  return { command: cliPath, args: ["--version"] };
}

/**
 * Run `rho --version` and report the toolchain state. A missing binary, a
 * nonzero exit and a timeout all answer `version: null` with the reason —
 * the status bar renders the failure, it never throws.
 */
export function probeVersion(
  cliPath: string,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Promise<RhoToolchain> {
  const { command, args } = versionSpawn(cliPath);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ version: null, detail: null, error: messageOf(err) });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: RhoToolchain) => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve(result);
    };

    const timer = setTimeout(
      () => finish({ version: null, detail: null, error: `timed out after ${timeoutMs} ms` }),
      timeoutMs,
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err: Error) => {
      clearTimeout(timer);
      finish({ version: null, detail: null, error: messageOf(err) });
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      const detail = stdout.trimEnd().split("\n", 1)[0] ?? "";
      const version = parseVersionOutput(stdout);
      if (code === 0 && version !== null) {
        finish({ version, detail: detail || null, error: null });
        return;
      }
      const reason =
        code === 0
          ? `'${command} --version' printed no recognizable version`
          : `'${command} --version' exited with code ${code === null ? "null" : code}` +
            (stderr.trim() ? `: ${stderr.trimEnd().split("\n", 1)[0]}` : "");
      finish({ version: null, detail: null, error: reason });
    });
  });
}

function messageOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Node's ENOENT wording is long; the actionable part is the command name.
  return raw.includes("ENOENT") ? `ENOENT: '${raw.match(/spawn (\S+) ENOENT/)?.[1] ?? "command"}' was not found` : raw;
}
