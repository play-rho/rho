import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decodeProgram, encodeProgram, programFromUrl, urlWithProgram } from "../src/share.js";

describe("share links", () => {
  it("round-trips ASCII, non-ASCII and emoji through the URL fragment", () => {
    for (const source of [
      "fn main() -> i32 {\n  1\n}\n",
      "// 你好，ρ\nfn main() -> i32 {\n  42\n}\n",
      "// 🚀\r\nfn main() -> i32 {\n  0\n}\n",
      "",
    ]) {
      assert.equal(decodeProgram(encodeProgram(source)), source);
      assert.equal(
        programFromUrl(urlWithProgram("https://example.org/rho/playground/", source)),
        source,
      );
    }
  });

  it("produces URL-safe encodings that stay short", () => {
    const encoded = encodeProgram("fn main() -> i32 {\n  1\n}\n");
    assert.match(encoded, /^[A-Za-z0-9_-]+$/);
    assert.ok(encoded.length < 40);
  });

  it("round-trips programs long enough to need chunked encoding", () => {
    const source = `${"// padding line to pass the chunk size\n".repeat(5000)}fn main() -> i32 {\n  1\n}\n`;
    assert.ok(source.length > 0x8000);
    assert.equal(decodeProgram(encodeProgram(source)), source);
  });

  it("rejects malformed input instead of throwing", () => {
    assert.equal(decodeProgram("!!!not base64!!!"), undefined);
    // Valid base64 of bytes that are not valid UTF-8.
    assert.equal(decodeProgram(Buffer.from([0xff, 0xfe, 0xfd]).toString("base64")), undefined);
    assert.equal(programFromUrl("https://example.org/#c=%zz"), undefined);
    assert.equal(programFromUrl("https://example.org/#other=1"), undefined);
    assert.equal(programFromUrl("https://example.org/"), undefined);
  });

  it("clears the fragment when no program is given", () => {
    assert.equal(
      urlWithProgram("https://example.org/rho/playground/#c=abc", undefined),
      "https://example.org/rho/playground/",
    );
  });
});
