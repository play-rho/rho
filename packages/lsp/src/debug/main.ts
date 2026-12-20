#!/usr/bin/env node
/**
 * rho-dap — the Debug Adapter Protocol stdio entry point for rho.
 *
 * Speaks DAP over stdin/stdout with Content-Length framing (the framing VS
 * Code's debug client and every DAP client use), driving a `DebugSession`
 * whose debuggee runs in a worker thread. Launch shape:
 *
 *   { "type": "rho", "request": "launch", "name": "...", "program": "app.rho" }
 *
 * or, transport-side, `{ "source": "...", "path": "..." }` when the client
 * carries the text itself (the playground's shape).
 */

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile, type Diagnostic } from "@play-rho/compiler";
import { DebugSession } from "./session.js";
import { offsetToPosition } from "./section.js";
import { WorkerRunner } from "./runner.js";
import { DapServer, type DapRequest } from "./dap.js";

/**
 * The compile diagnostics, rendered one per line the way the CLI prints
 * them: `error[E0200]: message` with the 1-based position when known. The
 * session's launch reports the compile's story through this text (the
 * session itself is compiler-free; the Node adapter owns the rendering).
 */
function formatDiagnostics(diagnostics: Diagnostic[], source: string): string {
  return diagnostics
    .map((d) => {
      const pos = offsetToPosition(source, d.start);
      const file = d.file !== undefined ? `${d.file}:` : "";
      const severity = d.severity === "warning" ? "warning" : "error";
      const code = d.code !== undefined ? `[${d.code}] ` : "";
      return `${file}${pos.line}:${pos.column}: ${severity}: ${code}${d.message}`;
    })
    .join("\n");
}

/** The framed message reader: Content-Length headers, then the JSON body. */
function serve(input: NodeJS.ReadableStream, output: NodeJS.WritableStream, onDone: () => void): void {
  const server = new DapServer(new DebugSession(() => new WorkerRunner(), {
    // The Node compile: the single-source instrumented build a launched
    // program needs, with the diagnostics rendered for the transport. The
    // playground binds its own project compile (or adopts its wasm).
    compile: (source, path) => {
      const compiled = compile(source, {
        ...(path !== undefined ? { path } : {}),
        build: { debug: "full" },
      });
      return compiled.ok && compiled.wasm !== undefined
        ? { ok: true, wasm: compiled.wasm }
        : { ok: false, error: formatDiagnostics(compiled.diagnostics, source) };
    },
  }), (msg) => {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    output.write(`Content-Length: ${body.length}\r\n\r\n`);
    output.write(body);
  }, {
    readFile: async (path) => readFileSync(path, "utf8"),
  });
  let buffer = Buffer.alloc(0);
  let pending: { headers: Map<string, string>; needed: number } | undefined;
  input.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (pending === undefined) {
        const head = buffer.indexOf("\r\n\r\n");
        if (head === -1) return;
        const headerText = buffer.subarray(0, head).toString("utf8");
        const headers = new Map<string, string>();
        for (const line of headerText.split("\r\n")) {
          const colon = line.indexOf(":");
          if (colon !== -1) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
        }
        const needed = Number(headers.get("content-length") ?? "0");
        buffer = buffer.subarray(head + 4);
        pending = { headers, needed };
      }
      if (buffer.length < pending.needed) return;
      const body = buffer.subarray(0, pending.needed);
      buffer = buffer.subarray(pending.needed);
      pending = undefined;
      let request: DapRequest;
      try {
        request = JSON.parse(body.toString("utf8")) as DapRequest;
      } catch {
        continue;
      }
      void server.handle(request);
    }
  });
  input.on("end", onDone);
  input.on("close", onDone);
}

export function startDapServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  onDone: () => void = () => process.exit(0),
): void {
  serve(input, output, onDone);
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return fileURLToPath(import.meta.url) === entry;
  }
}

if (isMainModule()) {
  startDapServer();
}
