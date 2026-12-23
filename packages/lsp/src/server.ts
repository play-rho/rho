#!/usr/bin/env node
/**
 * @play-rho/lsp — Language Server Protocol stdio entry point for rho.
 */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "@play-rho/compiler";
import { LspServer } from "./handlers.js";
import { StdioTransport, type JsonRpcMessage } from "./transport.js";

export function serverInfo(): { name: string; version: string } {
  return { name: "@play-rho/lsp", version: VERSION };
}

export interface RunningServer {
  transport: StdioTransport;
  server: LspServer;
  stop: () => void;
}

/** Options a stdio host may pin. */
export interface StdioServerOptions {
  /**
   * Run the analysis inline on the server thread instead of the worker:
   * the synchronous fallback a host (or a test pinning the inline mode's
   * exact output ordering) opts into explicitly. The default is the worker.
   */
  workerAnalysis?: boolean;
}

/**
 * Wire an LspServer instance to a readable/writable stream pair using
 * JSON-RPC 2.0 Content-Length framing.
 *
 * The production mode is the analysis worker: every parse and type check
 * runs off the server thread, requests deferred behind an in-flight
 * analysis answer from the freshest state, and `$/cancelRequest` lands at
 * the analysis checkpoints. `RHO_LSP_INLINE=1` (or the options object)
 * pins the old inline mode — the debugging hatch for a worker-thread
 * problem, not the default.
 */
export function startStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  onExit: (code: number) => void = (code) => process.exit(code),
  options: StdioServerOptions = {},
): RunningServer {
  const transport = new StdioTransport(input, output);
  const server = new LspServer({
    sendNotification: (method, params) => {
      transport.sendNotification(method, params);
    },
    // The server-to-client request channel: the configuration pull rides it
    // (and any future server-initiated request); the client's responses come
    // back through the same message stream and the server routes them by id.
    sendRequest: (request) => {
      transport.send(request);
    },
    onExit: (code) => {
      transport.close();
      onExit(code);
    },
    workerAnalysis: options.workerAnalysis ?? process.env.RHO_LSP_INLINE !== "1",
  });

  transport.listen({
    onMessage: (message: JsonRpcMessage) => {
      const response = server.handleMessageAsync(message);
      if (response instanceof Promise) {
        void response.then((settled) => {
          if (settled !== undefined) transport.send(settled);
        });
      } else if (response !== undefined) {
        transport.send(response);
      }
    },
    onParseError: (code, message) => {
      transport.sendError(null, code, message);
    },
  });

  return {
    transport,
    server,
    stop: () => {
      server.disposeWorker();
      transport.close();
    },
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry)
    );
  } catch {
    return fileURLToPath(import.meta.url) === entry;
  }
}

if (isMainModule()) {
  startStdioServer();
}

export { LspServer } from "./handlers.js";
export {
  ContentLengthParser,
  JSON_RPC_ERROR_CODES,
  StdioTransport,
  encodeMessage,
} from "./transport.js";
