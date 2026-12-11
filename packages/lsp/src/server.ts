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

/**
 * Wire an LspServer instance to a readable/writable stream pair using
 * JSON-RPC 2.0 Content-Length framing.
 */
export function startStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  onExit: (code: number) => void = (code) => process.exit(code),
): RunningServer {
  const transport = new StdioTransport(input, output);
  const server = new LspServer({
    sendNotification: (method, params) => {
      transport.sendNotification(method, params);
    },
    onExit: (code) => {
      transport.close();
      onExit(code);
    },
  });

  transport.listen({
    onMessage: (message: JsonRpcMessage) => {
      const response = server.handleMessage(message);
      if (response !== undefined) {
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
    stop: () => transport.close(),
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
