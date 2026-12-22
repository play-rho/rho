import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer } from "../src/server.js";

/**
 * The generic-method and ext-block editor surfaces: a method with type
 * parameters of its own hovers with its own parameter list spelled (the
 * resolved instantiation is one binding; the declaration's own list is the
 * law the source wrote), and an ext block's methods join the dot completions
 * beside the type's own — the same lookup the checker dispatches through.
 */

interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: Array<{ message: string; severity?: number; code?: string }>;
}

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request(method: string, params?: unknown): any;
  notify(method: string, params?: unknown): void;
  open(uri: string, text: string): void;
  lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    onExit: () => {},
  });
  return {
    server,
    notifications,
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) {
        throw new Error(`${method} failed: ${resp.error.message}`);
      }
      return resp.result;
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
    },
    open(uri: string, text: string): void {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
    },
    lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as PublishDiagnosticsParams;
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
  };
}

interface CompletionItem {
  label: string;
  detail?: string;
  kind?: number;
}

interface Hover {
  contents: unknown;
  range?: unknown;
}

function positionAt(source: string, marker: string, back = 0): { line: number; character: number } {
  const at = source.indexOf(marker) + marker.length - back;
  assert.ok(at >= marker.length - back, `fixture must contain '${marker}'`);
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function completionsAt(h: Harness, uri: string, source: string, marker: string, back = 0): CompletionItem[] {
  return h.request("textDocument/completion", {
    textDocument: { uri },
    position: positionAt(source, marker, back),
  }) as CompletionItem[];
}

function hoverAt(h: Harness, uri: string, source: string, marker: string, back = 0): Hover {
  return h.request("textDocument/hover", {
    textDocument: { uri },
    position: positionAt(source, marker, back),
  }) as Hover;
}

const URI = "file:///generic-methods.rho";

const SOURCE = `
struct View[T, U] {
  data: Array[T],
  f: (T) -> U,
}

impl View[T, U] {
  fn project[V](self, g: (U) -> V) -> View[T, V] {
    let old = self.f;
    View[T, V] { data: self.data, f: fn(x: T) -> V { g(old(x)) } }
  }
  fn last(self) -> Option[U] {
    Option.None
  }
}

impl View[T, i32] {
  fn sum(self) -> i32 {
    0
  }
}

struct Pt {
  x: i32,
}

impl Pt {
  fn x2(self) -> i32 {
    self.x * 2
  }
}

ext Pt {
  fn x3(self) -> i32 {
    self.x * 3
  }
}

fn main() -> i32 {
  let ints = View[i32, i32] { data: [1], f: fn(x: i32) -> i32 { x } };
  let text = ints.project(fn(v: i32) -> string { "a" });
  let p = Pt { x: 1 };
  return p.x3() + ints.sum() + (if text.last().isNone() { 1 } else { 0 }) + p.x2();
}
`.trimStart();

describe("generic methods and ext blocks in the editor", () => {
  it("the document checks clean", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const diags = h.lastDiagnostics(URI);
    const errors = (diags?.diagnostics ?? []).filter((d) => d.severity === 1);
    assert.deepEqual(errors, [], JSON.stringify((diags?.diagnostics ?? []).map((d) => d.message)));
  });

  it("hovering the method's declaration spells its own type parameters", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const hover = hoverAt(h, URI, SOURCE, "fn project[V]", 5);
    assert.ok(hover !== null, "expected a hover on the method's name");
    const text = "contents" in hover ? (hover.contents as { value?: string }).value ?? "" : "";
    assert.ok(text.includes("fn project[V]"), `the own parameter list spells: ${text}`);
    assert.ok(!text.includes("project[V][V]"), `no doubled list: ${text}`);
  });

  it("hovering the call site spells the method's own parameters too", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const hover = hoverAt(h, URI, SOURCE, "ints.project(fn", 4);
    assert.ok(hover !== null, "expected a hover on the call's method name");
    const text = "contents" in hover ? (hover.contents as { value?: string }).value ?? "" : "";
    assert.ok(text.includes("fn project[V]"), `the call hover spells the own list: ${text}`);
  });

  it("the dot completions list the ext methods beside the type's own", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const items = completionsAt(h, URI, SOURCE, "p.x3()", 4);
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("x2"), `the type's own method lists: ${labels.join(", ")}`);
    assert.ok(labels.includes("x3"), `the ext method lists beside it: ${labels.join(", ")}`);
    const ext = items.find((i) => i.label === "x3");
    assert.ok(ext !== undefined && (ext.detail ?? "").includes("fn x3() -> i32"), `the ext detail spells: ${ext?.detail}`);
  });

  it("the dot completions spell a method's own type parameters", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    const items = completionsAt(h, URI, SOURCE, "ints.", 0);
    const project = items.find((i) => i.label === "project");
    assert.ok(project !== undefined, `project lists: ${items.map((i) => i.label).join(", ")}`);
    assert.ok(
      (project.detail ?? "").includes("fn project[V]("),
      `the detail spells the own list: ${project.detail}`,
    );
  });
});
