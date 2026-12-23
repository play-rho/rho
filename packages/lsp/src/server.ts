#!/usr/bin/env node
/**
 * @play-rho/lsp — Language Server Protocol stdio entry point for rho.
 */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "@play-rho/compiler";
import { LspServer, MessageType, type LogMessageParams } from "./handlers.js";
import { identityCheckMessage, selfCheckCompilerIdentity } from "./identity.js";
import { StdioTransport, type JsonRpcMessage } from "./transport.js";

export function serverInfo(): { name: string; version: string } {
  return { name: "@play-rho/lsp", version: VERSION };
}

/**
 * The startup self-check of the compiler's identity: the artifact's
 * recorded hash against the compiler this process actually resolved.
 * Inert by law — the answer only lands in the client's log (a warning on a
 * mismatch, a quiet line otherwise) and the session always continues. The
 * degrade laws' page documents the shape; the identity module owns the
 * mechanics.
 */
export function runStartupSelfCheck(notify: (method: string, params: unknown) => void): void {
  try {
    const result = selfCheckCompilerIdentity();
    notify("window/logMessage", {
      type: result.status === "mismatch" ? MessageType.Warning : MessageType.Log,
      message: identityCheckMessage(result),
    } satisfies LogMessageParams);
  } catch {
    // The check itself threw: inert means inert — the session continues
    // with no verdict logged rather than a startup failure.
  }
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
  /**
   * The degrade budgets the session starts with (the client's
   * `rho.analysis.*` section overrides them per value at the handshake):
   * the analysis budget in ms, the deferred-request wait in ms (0
   * disables either), and the document size above which analysis is
   * skipped (W0214). Defaults: 30s / 10s / 1 MiB.
   */
  analysisTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxDocumentBytes?: number;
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
    ...(options.analysisTimeoutMs !== undefined || options.requestTimeoutMs !== undefined || options.maxDocumentBytes !== undefined
      ? {
          analysisTimeoutMs: options.analysisTimeoutMs,
          requestTimeoutMs: options.requestTimeoutMs,
          maxDocumentBytes: options.maxDocumentBytes,
        }
      : {}),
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

  // The startup self-check rides the same transport the session uses; its
  // log line is the first thing in the client's output channel.
  runStartupSelfCheck((method, params) => {
    transport.sendNotification(method, params);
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
  DEGRADED_AFTER_FAILURES,
  DEGRADED_NOTIFICATION_METHOD,
  DEFAULT_RHO_ANALYSIS_CONFIG,
  DOCUMENT_TOO_LARGE_CODE,
  type DegradedStateParams,
  type RhoAnalysisConfig,
} from "./handlers.js";
export { selfCheckCompilerIdentity, type IdentityCheckResult } from "./identity.js";
export {
  ContentLengthParser,
  JSON_RPC_ERROR_CODES,
  StdioTransport,
  encodeMessage,
} from "./transport.js";
