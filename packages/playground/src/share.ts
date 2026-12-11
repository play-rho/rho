/**
 * Share links: the whole program travels in the URL fragment, so sharing needs
 * no server and never leaves the browser.
 */

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  // String.fromCharCode takes its arguments on the stack; go in safe chunks.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array {
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Encode a program for the URL fragment (`#c=...`). */
export function encodeProgram(source: string): string {
  return toBase64Url(new TextEncoder().encode(source));
}

/** Decode a program from the URL fragment; `undefined` when it is malformed. */
export function decodeProgram(encoded: string): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(encoded));
  } catch {
    return undefined;
  }
}

/** Read the shared program from a page URL's `#c=` fragment. */
export function programFromUrl(url: string): string | undefined {
  const fragment = url.indexOf("#");
  if (fragment === -1) return undefined;
  const hash = url.slice(fragment + 1);
  if (!hash.startsWith("c=")) return undefined;
  return decodeProgram(hash.slice(2));
}

/** The same URL with its `#c=` fragment replaced by (or cleared of) a program. */
export function urlWithProgram(url: string, source: string | undefined): string {
  const base = url.split("#")[0] ?? url;
  return source === undefined ? base : `${base}#c=${encodeProgram(source)}`;
}
