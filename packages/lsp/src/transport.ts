/**
 * Zero-dependency JSON-RPC 2.0 transport with LSP Content-Length stdio framing.
 */

export type JsonRpcId = number | string | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcResponse;

export const JSON_RPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_NOT_INITIALIZED: -32002,
} as const;

export type MessageParseEvent =
  | { kind: "message"; message: JsonRpcMessage }
  | { kind: "error"; code: number; message: string };

const HEADER_TERMINATOR = Buffer.from("\r\n\r\n", "ascii");

export function isJsonRpcRequest(msg: JsonRpcMessage): msg is JsonRpcRequest {
  return (
    "method" in msg &&
    typeof msg.method === "string" &&
    "id" in msg &&
    (typeof msg.id === "number" || typeof msg.id === "string")
  );
}

export function isJsonRpcNotification(
  msg: JsonRpcMessage,
): msg is JsonRpcNotification {
  return (
    "method" in msg &&
    typeof msg.method === "string" &&
    !("id" in msg)
  );
}

/**
 * Encode a JSON-RPC 2.0 message with an LSP Content-Length header.
 * Byte length is always computed in UTF-8 bytes as required by the LSP specification.
 */
export function encodeMessage(message: JsonRpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(
    `Content-Length: ${body.byteLength}\r\n\r\n`,
    "ascii",
  );
  return Buffer.concat([header, body]);
}

function parseContentLength(headerText: string): number | undefined {
  const lines = headerText.split("\r\n");
  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const name = line.slice(0, colonIdx).trim().toLowerCase();
    if (name !== "content-length") continue;
    const rawValue = line.slice(colonIdx + 1).trim();
    if (!/^\d+$/.test(rawValue)) return undefined;
    const length = Number.parseInt(rawValue, 10);
    if (!Number.isSafeInteger(length) || length < 0) return undefined;
    return length;
  }
  return undefined;
}

/**
 * Stateful incremental parser for LSP Content-Length framed JSON-RPC streams.
 * Handles arbitrary chunk boundaries, multi-byte UTF-8 payloads, and multiple
 * messages per chunk.
 */
export class ContentLengthParser {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer | Uint8Array | string): MessageParseEvent[] {
    const incoming =
      typeof chunk === "string"
        ? Buffer.from(chunk, "utf8")
        : Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk);

    if (incoming.byteLength === 0) {
      return [];
    }

    this.buffer =
      this.buffer.byteLength === 0
        ? incoming
        : Buffer.concat([this.buffer, incoming]);

    const events: MessageParseEvent[] = [];

    while (true) {
      const headerEnd = this.buffer.indexOf(HEADER_TERMINATOR);
      if (headerEnd === -1) {
        break;
      }

      const headerText = this.buffer.subarray(0, headerEnd).toString("ascii");
      const contentLength = parseContentLength(headerText);
      const bodyStart = headerEnd + HEADER_TERMINATOR.byteLength;

      if (contentLength === undefined) {
        this.buffer = this.buffer.subarray(bodyStart);
        events.push({
          kind: "error",
          code: JSON_RPC_ERROR_CODES.PARSE_ERROR,
          message: "Missing or invalid Content-Length header",
        });
        continue;
      }

      const bodyEnd = bodyStart + contentLength;
      if (this.buffer.byteLength < bodyEnd) {
        break;
      }

      const bodyText = this.buffer.subarray(bodyStart, bodyEnd).toString("utf8");
      this.buffer = this.buffer.subarray(bodyEnd);

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        events.push({
          kind: "error",
          code: JSON_RPC_ERROR_CODES.PARSE_ERROR,
          message: `Failed to parse JSON-RPC payload: ${detail}`,
        });
        continue;
      }

      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        (parsed as Record<string, unknown>)["jsonrpc"] !== "2.0"
      ) {
        events.push({
          kind: "error",
          code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          message: "Invalid JSON-RPC 2.0 message object",
        });
        continue;
      }

      events.push({
        kind: "message",
        message: parsed as JsonRpcMessage,
      });
    }

    return events;
  }

  pendingBytes(): number {
    return this.buffer.byteLength;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}

export interface TransportCallbacks {
  onMessage: (message: JsonRpcMessage) => void;
  onParseError?: (code: number, message: string) => void;
  onClose?: () => void;
}

/**
 * Bidirectional JSON-RPC 2.0 transport over Node.js readable/writable streams
 * (typically process.stdin and process.stdout).
 */
export class StdioTransport {
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly parser = new ContentLengthParser();
  private closed = false;
  private dataListener: ((chunk: Buffer | string) => void) | undefined;
  private endListener: (() => void) | undefined;

  constructor(
    input: NodeJS.ReadableStream,
    output: NodeJS.WritableStream,
  ) {
    this.input = input;
    this.output = output;
  }

  send(message: JsonRpcMessage): void {
    if (this.closed) return;
    this.output.write(encodeMessage(message));
  }

  sendResponse(id: JsonRpcId, result: unknown): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  sendError(id: JsonRpcId, code: number, message: string, data?: unknown): void {
    const error: JsonRpcError =
      data !== undefined ? { code, message, data } : { code, message };
    this.send({ jsonrpc: "2.0", id, error });
  }

  sendNotification(method: string, params?: unknown): void {
    const notification: JsonRpcNotification =
      params !== undefined
        ? { jsonrpc: "2.0", method, params }
        : { jsonrpc: "2.0", method };
    this.send(notification);
  }

  listen(callbacks: TransportCallbacks): void {
    this.dataListener = (chunk: Buffer | string) => {
      const events = this.parser.push(chunk);
      for (const event of events) {
        if (event.kind === "error") {
          if (callbacks.onParseError !== undefined) {
            callbacks.onParseError(event.code, event.message);
          } else {
            this.sendError(null, event.code, event.message);
          }
        } else {
          callbacks.onMessage(event.message);
        }
      }
    };

    this.endListener = () => {
      if (this.closed) return;
      this.closed = true;
      callbacks.onClose?.();
    };

    this.input.on("data", this.dataListener);
    this.input.on("end", this.endListener);
    this.input.on("close", this.endListener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.dataListener !== undefined) {
      this.input.off("data", this.dataListener);
      this.dataListener = undefined;
    }
    if (this.endListener !== undefined) {
      this.input.off("end", this.endListener);
      this.input.off("close", this.endListener);
      this.endListener = undefined;
    }
  }
}
