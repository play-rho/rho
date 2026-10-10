#!/usr/bin/env python3
"""lsp_e2e.py — a scripted LSP session against `rho lsp` (Phase E1.1).

Drives the protocol over stdin/stdout: initialize, didOpen (with an
error), publishDiagnostics, didChange (fixed), hover, definition,
completion, formatting, shutdown, exit. Asserts every response and
the byte-identity of diagnostics with `rho check` on the same text.

Usage: tools/lsp_e2e.py <path-to-rho-binary> <fixture-dir>
"""

import json
import os
import subprocess
import sys
import threading

RHO = sys.argv[1]
FIX = sys.argv[2]


def fail(msg):
    print(f"lsp_e2e FAIL: {msg}")
    sys.exit(1)


class Server:
    def __init__(self):
        self.proc = subprocess.Popen(
            [RHO, "lsp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL)
        self.buf = b""
        self.lock = threading.Lock()

    def send(self, obj):
        body = json.dumps(obj).encode()
        self.proc.stdin.write(
            b"Content-Length: %d\r\n\r\n" % len(body) + body)
        self.proc.stdin.flush()

    def read_msg(self, timeout=10.0):
        # blocking read with a watchdog; LSP framing on stdout
        import select
        deadline = os.times()[-1] if False else None
        result = {}

        def _read():
            while True:
                idx = self.buf.find(b"\r\n\r\n")
                if idx >= 0:
                    header = self.buf[:idx].decode()
                    length = None
                    for line in header.split("\r\n"):
                        if line.lower().startswith("content-length:"):
                            length = int(line.split(":", 1)[1].strip())
                    if length is None:
                        fail("frame without Content-Length")
                    start = idx + 4
                    if len(self.buf) >= start + length:
                        body = self.buf[start:start + length]
                        self.buf = self.buf[start + length:]
                        result["msg"] = json.loads(body)
                        return
                chunk = self.proc.stdout.read1(65536)
                if not chunk:
                    result["eof"] = True
                    return
                self.buf += chunk

        t = threading.Thread(target=_read, daemon=True)
        t.start()
        t.join(timeout)
        if t.is_alive():
            fail(f"timeout waiting for a message (buf={self.buf[:200]!r})")
        if "eof" in result:
            fail("server closed stdout early")
        return result["msg"]


def main():
    srv = Server()

    # --- initialize -------------------------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "1", "method": "initialize",
              "params": {}})
    r = srv.read_msg()
    if r.get("id") != "1" or "result" not in r:
        fail(f"initialize reply malformed: {r}")
    caps = r["result"]["capabilities"]
    for key in ("hoverProvider", "definitionProvider",
                "documentFormattingProvider"):
        if not caps.get(key):
            fail(f"capability {key} missing")

    # --- didOpen with a type error ---------------------------------------
    bad = "fn main() { let x: i32 = \"no\"; }\n"
    uri = f"file://{FIX}/e2e_doc.rho"
    srv.send({"jsonrpc": "2.0", "method": "textDocument/didOpen",
              "params": {"textDocument": {"uri": uri, "languageId": "rho",
                                          "version": 1, "text": bad}}})
    d = srv.read_msg()
    if d.get("method") != "textDocument/publishDiagnostics":
        fail(f"expected publishDiagnostics, got {d.get('method')}")
    diags = d["params"]["diagnostics"]
    if not diags:
        fail("no diagnostics for the bad doc")
    msg = diags[0]["message"]
    # byte-identity with rho check on the same text: write it, check it
    path = os.path.join(FIX, "e2e_doc.rho")
    with open(path, "w") as f:
        f.write(bad)
    out = subprocess.run([RHO, "check", path], capture_output=True,
                         text=True)
    # the check line: <path>:1:20: error: <message>
    check_lines = [l for l in out.stderr.splitlines() if "error:" in l]
    if not check_lines:
        fail("rho check produced no error for the same text")
    check_msg = check_lines[0].split("error:", 1)[1].strip()
    if msg.strip() != check_msg:
        fail(f"diagnostic diverges from rho check:\n lsp: {msg}\n cli: {check_msg}")
    # the position agrees with the cli's line:col
    line_no = int(check_lines[0].split(":")[1])
    if diags[0]["range"]["start"]["line"] != line_no - 1:
        fail("diagnostic line disagrees with rho check")

    # --- hover over the fn name -------------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "2", "method": "textDocument/hover",
              "params": {"textDocument": {"uri": uri},
                         "position": {"line": 0, "character": 4}}})
    r = srv.read_msg()
    if r.get("id") != "2":
        fail("hover reply id")
    if "(fn) main" not in r["result"]["contents"]:
        fail(f"hover missed the fn signature: {r}")

    # --- W.0.2.4c: hover over a local binding reports the INFERRED type
    # (the checker's own table — i32 standalone, usize when the
    # context froze it)
    infer_doc = ("fn main() {\n"
                 "  let n: usize = 2;\n"
                 "  let mut i = 0;\n"
                 "  while i < n {\n"
                 "    i = i + 1;\n"
                 "  }\n"
                 "}\n")
    srv.send({"jsonrpc": "2.0", "method": "textDocument/didChange",
              "params": {"textDocument": {"uri": uri, "version": 2},
                         "contentChanges": [{"text": infer_doc}]}})
    d = srv.read_msg()
    if d.get("method") != "textDocument/publishDiagnostics":
        fail(f"infer-doc didChange did not publish: {d.get('method')}")
    if d["params"]["diagnostics"]:
        fail(f"the infer doc must be clean: {d['params']['diagnostics']}")
    srv.send({"jsonrpc": "2.0", "id": "2b",
              "method": "textDocument/hover",
              "params": {"textDocument": {"uri": uri},
                         "position": {"line": 2, "character": 10}}})
    r = srv.read_msg()
    if r.get("id") != "2b":
        fail("inferred-hover reply id")
    got = r["result"]["contents"] if r.get("result") else ""
    if "(let) i: usize" not in got:
        fail(f"inferred hover missed the frozen width: {got!r}")
    # and the plain default: `n` is annotated usize; a bare `k`
    # with no demand hovers i32
    srv.send({"jsonrpc": "2.0", "method": "textDocument/didChange",
              "params": {"textDocument": {"uri": uri, "version": 3},
                         "contentChanges": [{"text":
                             "fn main() {\n  let k = 0;\n  printf(\"{}\\n\", k);\n}\n"}]}})
    d = srv.read_msg()
    if d.get("method") != "textDocument/publishDiagnostics":
        fail("k-doc didChange did not publish")
    if d["params"]["diagnostics"]:
        fail(f"the k doc must be clean: {d['params']['diagnostics']}")
    srv.send({"jsonrpc": "2.0", "id": "2c",
              "method": "textDocument/hover",
              "params": {"textDocument": {"uri": uri},
                         "position": {"line": 1, "character": 6}}})
    r = srv.read_msg()
    got2 = r["result"]["contents"] if r.get("result") else ""
    if "(let) k: i32" not in got2:
        fail(f"inferred hover missed the i32 default: {got2!r}")

    # --- definition of a local decl ----------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "3",
              "method": "textDocument/definition",
              "params": {"textDocument": {"uri": uri},
                         "position": {"line": 0, "character": 4}}})
    r = srv.read_msg()
    if r.get("id") != "3" or not r["result"].get("uri"):
        fail(f"definition missed main: {r}")
    if r["result"]["range"]["start"]["line"] != 0:
        fail("definition line wrong")

    # --- completion ----------------------------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "4",
              "method": "textDocument/completion",
              "params": {"textDocument": {"uri": uri},
                         "position": {"line": 0, "character": 0}}})
    r = srv.read_msg()
    labels = [i["label"] for i in r["result"]]
    for want in ("main", "fn", "match", "defer"):
        if want not in labels:
            fail(f"completion missed '{want}'")

    # --- didChange to a format-dirty but correct doc -------------------------
    dirty = "fn add(a: i32,b:i32)->i32 {return a+b;}\nfn main(){printf(\"{}\\n\", add(1,2));}\n"
    srv.send({"jsonrpc": "2.0", "method": "textDocument/didChange",
              "params": {"textDocument": {"uri": uri, "version": 2},
                         "contentChanges": [{"text": dirty}]}})
    d = srv.read_msg()
    if d.get("method") != "textDocument/publishDiagnostics":
        fail("didChange did not publish")
    if d["params"]["diagnostics"]:
        fail(f"clean doc still diagnosed: {d['params']['diagnostics']}")

    # --- formatting (byte-identity with rho fmt is the fmt law) ---------------
    srv.send({"jsonrpc": "2.0", "id": "5",
              "method": "textDocument/formatting",
              "params": {"textDocument": {"uri": uri}, "options": {}}})
    r = srv.read_msg()
    edits = r["result"]
    if not edits:
        fail("formatting returned no edit for a dirty doc")
    formatted = edits[0]["newText"]
    with open(path, "w") as f:
        f.write(dirty)
    cli = subprocess.run([RHO, "fmt", path], capture_output=True, text=True)
    cli_text = cli.stdout
    if formatted != cli_text:
        fail(f"formatted text diverges from rho fmt:\n lsp: {formatted!r}\n"
             f" cli: {cli_text!r}")

    # --- unknown method -> MethodNotFound ------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "6", "method": "workspace/symbol",
              "params": {"query": "x"}})
    r = srv.read_msg()
    if r.get("id") != "6" or "error" not in r or r["error"]["code"] != -32601:
        fail(f"unknown method must answer MethodNotFound: {r}")

    # --- shutdown / exit -------------------------------------------------------
    srv.send({"jsonrpc": "2.0", "id": "7", "method": "shutdown"})
    r = srv.read_msg()
    if r.get("id") != "7" or "result" not in r:
        fail("shutdown reply malformed")
    srv.send({"jsonrpc": "2.0", "method": "exit"})
    rc = srv.proc.wait(timeout=10)
    if rc != 0:
        fail(f"exit after shutdown must be 0, got {rc}")

    # cleanup the fixture file
    os.unlink(path)
    print("lsp_e2e: green — diagnostics/hover/def/completion/fmt all hold")


if __name__ == "__main__":
    main()
