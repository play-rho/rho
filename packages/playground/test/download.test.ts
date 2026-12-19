import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import { downloadBlob, downloadWasm, wasmBlob } from "../src/download.js";

/**
 * The download path the page's save button rides, minus the browser: Node
 * has `Blob` and `URL.createObjectURL`, and the anchor dance around them —
 * a temporary link carrying the filename, one programmatic click, the link
 * removed, the object URL revoked once the download has started — is
 * pinned here with a stubbed DOM and a captured timer. The stubs live only
 * for the duration of each capture; the globals are restored afterwards,
 * after the captured revoke callback has had its run under the stubs.
 */

/** The record of what the stubbed DOM and URL layer saw. */
interface DownloadRecord {
  href: string;
  filename: string;
  blob: Blob | undefined;
  appended: boolean;
  clicked: boolean;
  removed: boolean;
  /** True when the revoke already happened during the synchronous dance. */
  revokedDuringDance: boolean;
  revokedUrl: string | undefined;
}

/** Install the stubs, run `body`, run the captured revoke, restore, report. */
function captureDownload(body: () => void): DownloadRecord {
  const record: DownloadRecord = {
    href: "",
    filename: "",
    blob: undefined,
    appended: false,
    clicked: false,
    removed: false,
    revokedDuringDance: false,
    revokedUrl: undefined,
  };

  const anchor = {
    href: "",
    download: "",
    click: () => {
      record.clicked = true;
    },
    remove: () => {
      record.removed = true;
    },
  } as unknown as HTMLAnchorElement;

  const documentStub = {
    createElement: () => anchor,
    body: {
      append: () => {
        record.appended = true;
      },
    },
  } as unknown as Document;

  let fireRevoke: (() => void) | undefined;
  const windowStub = {
    setTimeout: (callback: () => void) => {
      fireRevoke = callback;
      return 0;
    },
  } as unknown as Window & typeof globalThis;

  const realCreateObjectURL = URL.createObjectURL;
  const realRevokeObjectURL = URL.revokeObjectURL;
  const realDocument = (globalThis as { document?: unknown }).document;
  const realWindow = (globalThis as { window?: unknown }).window;

  URL.createObjectURL = (blob: Blob): string => {
    record.blob = blob;
    record.href = "blob:test-object";
    return record.href;
  };
  URL.revokeObjectURL = (url: string) => {
    record.revokedUrl = url;
  };
  Object.defineProperty(globalThis, "document", { value: documentStub, configurable: true });
  Object.defineProperty(globalThis, "window", { value: windowStub, configurable: true });

  try {
    body();
    // The dance is synchronous up to the click; only the revoke is deferred.
    // Fire the captured callback while the stubs still own the URL layer,
    // exactly what the page's timer does one second later.
    record.filename = anchor.download;
    record.revokedDuringDance = record.revokedUrl !== undefined;
    fireRevoke?.();
  } finally {
    URL.createObjectURL = realCreateObjectURL;
    URL.revokeObjectURL = realRevokeObjectURL;
    if (realDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", { value: realDocument, configurable: true });
    if (realWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { value: realWindow, configurable: true });
  }
  return record;
}

describe("the download dance", () => {
  afterEach(() => {
    assert.equal((globalThis as { document?: unknown }).document, undefined, "the DOM stub is gone afterwards");
  });

  it("downloadBlob offers the blob under the filename and cleans the link up", () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "application/wasm" });
    const record = captureDownload(() => downloadBlob(blob, "program.wasm"));
    assert.equal(record.blob, blob, "the caller's blob is what the object URL wraps");
    assert.equal(record.href, "blob:test-object", "the link points at the created object URL");
    assert.equal(record.filename, "program.wasm", "the link carries the download name");
    assert.equal(record.appended, true, "the temporary link is attached to the body");
    assert.equal(record.clicked, true, "the click happens while attached");
    assert.equal(record.removed, true, "the link is removed after the click");
    assert.equal(record.revokedDuringDance, false, "the revoke is deferred, not synchronous");
    assert.equal(record.revokedUrl, "blob:test-object", "the deferred revoke frees the object URL");
  });

  it("downloadWasm wraps the bytes in a wasm-typed blob, named by default", () => {
    const wasm = api.compile("fn main() -> i32 {\n  7\n}\n").wasm!;
    const record = captureDownload(() => downloadWasm(wasm));
    assert.equal(record.blob?.type, "application/wasm");
    assert.equal(record.blob?.size, wasm.length, "the module's exact bytes are offered");
    assert.equal(record.filename, "rho-program.wasm", "the default name applies");
  });

  it("downloadWasm honors an explicit filename", () => {
    const record = captureDownload(() => downloadWasm(new Uint8Array([0x00]), "custom-name.wasm"));
    assert.equal(record.filename, "custom-name.wasm");
  });

  it("wasmBlob accepts zero bytes: an empty module is still a wasm blob", () => {
    const blob = wasmBlob(new Uint8Array(0));
    assert.equal(blob.size, 0);
    assert.equal(blob.type, "application/wasm");
  });
});
