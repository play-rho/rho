/**
 * The exports panel, minus the browser: a minimal element fake stands in for
 * the DOM (the house pattern — the same shape the download test's stubbed
 * globals use), so the panel's own decisions are pinned here rather than
 * only in the site's browser test. What is pinned: the placeholder for a
 * module with no callable exports, one row per `pub fn` with its inputs, the
 * typed-input survival across a re-set module, the invalid-argument refusal,
 * the run call's exact shape and its in-flight button state, the result's
 * rendering (printed output, the value arrow, the failure line), the
 * in-place relabel of a language switch, and a module swapped mid-call.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import {
  attachExportsPanel,
  type ExportCall,
  type ExportsPanelStrings,
} from "../src/exports-panel.js";
import type { ExecutionResult } from "../src/core.js";

// ---- The minimal element fake ----

type Child = FakeElement | string;
type Listener = () => void;

/** The compound selector matcher the panel's relabel queries need. */
function matchesSimple(el: FakeElement, simple: string): boolean {
  const parts = simple.split(".");
  const tag = parts[0] ?? "";
  if (tag !== "" && el.tag !== tag) return false;
  for (const cls of parts.slice(1)) {
    if (!el.classes.includes(cls)) return false;
  }
  return true;
}

function matchesChain(el: FakeElement, parts: string[]): boolean {
  if (!matchesSimple(el, parts[parts.length - 1]!)) return false;
  let rest = parts.slice(0, -1);
  let walker = el.parent;
  while (walker !== undefined && rest.length > 0) {
    if (matchesSimple(walker, rest[rest.length - 1]!)) rest = rest.slice(0, -1);
    walker = walker.parent;
  }
  return rest.length === 0;
}

class FakeElement {
  readonly tag: string;
  readonly classes: string[] = [];
  readonly children: Child[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  parent: FakeElement | undefined;
  ownText = "";
  hidden = false;
  value = "";
  checked = false;
  type = "";
  disabled = false;
  placeholder = "";

  constructor(tag: string) {
    this.tag = tag;
  }

  get className(): string {
    return this.classes.join(" ");
  }

  set className(text: string) {
    this.classes.length = 0;
    this.classes.push(...text.split(" ").filter((name) => name !== ""));
  }

  get classList() {
    const self = this;
    return {
      add(...names: string[]): void {
        for (const name of names) {
          if (!self.classes.includes(name)) self.classes.push(name);
        }
      },
      remove(...names: string[]): void {
        for (const name of names) {
          const at = self.classes.indexOf(name);
          if (at !== -1) self.classes.splice(at, 1);
        }
      },
      toggle(name: string, force?: boolean): void {
        const has = self.classes.includes(name);
        const want = force === undefined ? !has : force;
        if (want && !has) self.classes.push(name);
        if (!want && has) self.classes.splice(self.classes.indexOf(name), 1);
      },
      contains(name: string): boolean {
        return self.classes.includes(name);
      },
    };
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }

  set textContent(text: string) {
    this.children.length = 0;
    this.ownText = text;
  }

  append(...nodes: Child[]): void {
    for (const node of nodes) {
      if (typeof node !== "string") node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: Child[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | undefined {
    return this.attributes.get(name);
  }

  addEventListener(type: string, listener: Listener): void {
    const queue = this.listeners.get(type) ?? [];
    queue.push(listener);
    this.listeners.set(type, queue);
  }

  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.trim().split(/\s+/);
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (typeof child === "string") continue;
        if (matchesChain(child, parts)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | undefined {
    return this.querySelectorAll(selector)[0];
  }
}

/** Install the document stub, run `body` to its end, restore. */
async function withDocument(body: () => Promise<void> | void): Promise<void> {
  const stub = {
    createElement: (tag: string) => new FakeElement(tag),
  } as unknown as Document;
  const real = (globalThis as { document?: unknown }).document;
  Object.defineProperty(globalThis, "document", {
    value: stub,
    configurable: true,
  });
  try {
    await body();
  } finally {
    if (real === undefined)
      delete (globalThis as { document?: unknown }).document;
    else
      Object.defineProperty(globalThis, "document", {
        value: real,
        configurable: true,
      });
  }
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

// ---- The fixture module and the panel harness ----

const FIXTURE_SOURCE = `pub fn add(a: i32, b: i32) -> i32 {
  a + b
}

pub fn toggle(flag: bool) -> bool {
  !flag
}

pub fn mark() {
}

fn main() -> i32 {
  0
}
`;

function fixtureAbi(): api.RhoAbi {
  const compiled = api.compile(FIXTURE_SOURCE);
  assert.equal(
    compiled.ok,
    true,
    compiled.diagnostics.map((d) => d.message).join("; "),
  );
  const abi = api.readRhoAbi(compiled.wasm!);
  assert.ok(abi !== undefined, "the fixture module carries its abi section");
  return abi;
}

function abiOf(source: string): api.RhoAbi {
  const compiled = api.compile(source);
  assert.equal(
    compiled.ok,
    true,
    compiled.diagnostics.map((d) => d.message).join("; "),
  );
  const abi = api.readRhoAbi(compiled.wasm!);
  assert.ok(abi !== undefined, "the module carries its abi section");
  return abi;
}

const EN: ExportsPanelStrings = {
  run: "Run",
  running: "Running…",
  arg: "arg {type}",
  empty: "No callable exports",
};

describe("the exports panel", () => {
  afterEach(() => {
    assert.equal(
      (globalThis as { document?: unknown }).document,
      undefined,
      "the DOM stub is gone afterwards",
    );
  });

  it("an undefined module renders the placeholder, on the very first set", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(undefined);
      assert.ok(container.classes.includes("is-empty"));
      assert.equal(container.textContent, "No callable exports");
    });
  });

  it("a module with only plumbing exports renders the placeholder too, on the first set", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(abiOf("fn main() -> i32 {\n  0\n}\n"));
      assert.ok(container.classes.includes("is-empty"));
      assert.equal(container.textContent, "No callable exports");
    });
  });

  it("a module renders one row per pub fn, with an input per scalar parameter", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const rows = container.querySelectorAll(".export-row");
      assert.equal(rows.length, 3);
      const [add, toggle, mark] = rows;
      assert.equal(add!.querySelector(".export-name")!.textContent, "add");
      assert.equal(
        add!.querySelector(".export-sig")!.textContent,
        "add(i32, i32) -> i32",
      );
      const addInputs = add!.querySelectorAll(".export-args input");
      assert.equal(addInputs.length, 2);
      for (const input of addInputs) {
        assert.equal(input.type, "text");
        assert.equal(input.value, "0", "a text input starts at zero");
        assert.equal(input.placeholder, "i32");
        assert.equal(input.getAttribute("aria-label"), "arg i32");
      }
      const toggleInputs = toggle!.querySelectorAll(".export-args input");
      assert.equal(toggleInputs.length, 1);
      assert.equal(toggleInputs[0]!.type, "checkbox");
      assert.equal(toggleInputs[0]!.checked, false);
      assert.equal(toggleInputs[0]!.getAttribute("aria-label"), "arg bool");
      const button = mark!.querySelector("button.export-run")!;
      assert.equal(button.textContent, "Run");
      assert.equal(button.getAttribute("aria-label"), "Run mark");
      assert.equal(mark!.querySelectorAll(".export-args input").length, 0);
    });
  });

  it("re-setting the same module keeps the rows and the operator's typing", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const before = container.querySelectorAll(".export-row");
      (
        before[0]!.querySelectorAll(".export-args input")[0] as FakeElement
      ).value = "7";
      panel.setModule(fixtureAbi());
      const after = container.querySelectorAll(".export-row");
      assert.ok(after[0] === before[0], "unchanged exports rebuild nothing");
      assert.equal(
        (after[0]!.querySelectorAll(".export-args input")[0] as FakeElement)
          .value,
        "7",
        "the typed argument survives",
      );
    });
  });

  it("a signature change rebuilds the rows from scratch", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const before = container.querySelectorAll(".export-row");
      (
        before[0]!.querySelectorAll(".export-args input")[0] as FakeElement
      ).value = "7";
      panel.setModule(
        abiOf("pub fn only() -> i32 {\n  5\n}\nfn main() -> i32 {\n  0\n}\n"),
      );
      const after = container.querySelectorAll(".export-row");
      assert.equal(after.length, 1);
      assert.ok(after[0] !== before[0], "a changed surface rebuilds the rows");
      assert.equal(
        after[0]!.querySelector(".export-name")!.textContent,
        "only",
      );
    });
  });

  it("an invalid argument stops the call and names the argument on the row", async () => {
    await withDocument(async () => {
      const calls: ExportCall[] = [];
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async (call) => {
          calls.push(call);
          return { ok: true, value: "0" };
        },
        EN,
      );
      panel.setModule(fixtureAbi());
      const row = container.querySelectorAll(".export-row")[0]!;
      const input = row.querySelectorAll(
        ".export-args input",
      )[0] as FakeElement;
      input.value = "not a number";
      row.querySelector("button.export-run")!.fire("click");
      await tick();
      assert.equal(
        calls.length,
        0,
        "a refused argument never reaches the runner",
      );
      const outcome = row.querySelector(".export-result")!;
      assert.equal(outcome.hidden, false);
      assert.ok(outcome.classes.includes("is-error"));
      assert.equal(outcome.textContent, "arg0: not an integer");
    });
  });

  it("a valid call carries the exact arguments and reports the value and the printed output", async () => {
    await withDocument(async () => {
      const calls: ExportCall[] = [];
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async (call) => {
          calls.push(call);
          return { ok: true, value: "7", printed: "logging" };
        },
        EN,
      );
      panel.setModule(fixtureAbi());
      const row = container.querySelectorAll(".export-row")[0]!;
      const inputs = row.querySelectorAll(
        ".export-args input",
      ) as FakeElement[];
      inputs[0]!.value = "3";
      inputs[1]!.value = "4";
      const button = row.querySelector("button.export-run")!;
      button.fire("click");
      assert.equal(
        button.disabled,
        true,
        "the button disables while the call is in flight",
      );
      assert.equal(button.textContent, "Running…");
      await tick();
      assert.deepEqual(calls, [
        { name: "add", params: ["i32", "i32"], result: "i32", args: [3, 4] },
      ]);
      assert.equal(
        button.disabled,
        false,
        "the button comes back after the call",
      );
      assert.equal(button.textContent, "Run");
      const outcome = row.querySelector(".export-result")!;
      assert.equal(outcome.hidden, false);
      assert.ok(!outcome.classes.includes("is-error"));
      assert.equal(
        outcome.querySelector(".export-printed")!.textContent,
        "logging\n",
      );
      assert.equal(
        outcome.querySelector(".export-value")!.textContent,
        "\u2192 7",
      );
    });
  });

  it("a bool checkbox rides across as true or false", async () => {
    await withDocument(async () => {
      const calls: ExportCall[] = [];
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async (call) => {
          calls.push(call);
          return { ok: true, value: "true" };
        },
        EN,
      );
      panel.setModule(fixtureAbi());
      const row = container.querySelectorAll(".export-row")[1]!;
      const checkbox = row.querySelectorAll(
        ".export-args input",
      )[0] as FakeElement;
      checkbox.checked = true;
      row.querySelector("button.export-run")!.fire("click");
      await tick();
      assert.deepEqual(calls, [
        { name: "toggle", params: ["bool"], result: "bool", args: [true] },
      ]);
    });
  });

  it("a failed call renders the runtime error as the row's outcome", async () => {
    await withDocument(async () => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({
          ok: false,
          runtimeError: "index 3 out of bounds (length 0) at 3:11",
        }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const row = container.querySelectorAll(".export-row")[0]!;
      row.querySelector("button.export-run")!.fire("click");
      await tick();
      const outcome = row.querySelector(".export-result")!;
      assert.equal(outcome.hidden, false);
      assert.ok(outcome.classes.includes("is-error"));
      assert.equal(
        outcome.textContent,
        "index 3 out of bounds (length 0) at 3:11",
      );
    });
  });

  it("a language switch relabels in place and keeps the typing", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const before = container.querySelectorAll(".export-row");
      (
        before[0]!.querySelectorAll(".export-args input")[0] as FakeElement
      ).value = "9";
      panel.setStrings({
        run: "Ausführen",
        running: "Läuft",
        arg: "Arg {type}",
        empty: "leer",
      });
      const after = container.querySelectorAll(".export-row");
      assert.ok(after[0] === before[0], "the rows are relabeled, not rebuilt");
      assert.equal(
        (after[0]!.querySelectorAll(".export-args input")[0] as FakeElement)
          .value,
        "9",
      );
      assert.equal(
        after[0]!.querySelector("button.export-run")!.textContent,
        "Ausführen",
      );
      assert.equal(
        after[0]!
          .querySelector("button.export-run")!
          .getAttribute("aria-label"),
        "Ausführen add",
      );
      assert.equal(
        after[0]!
          .querySelectorAll(".export-args input")[0]!
          .getAttribute("aria-label"),
        "Arg i32",
      );
    });
  });

  it("a language switch mid-call leaves the running label; the restored label is the new one", async () => {
    await withDocument(async () => {
      let release: (() => void) | undefined;
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        () =>
          new Promise<ExecutionResult>((resolve) => {
            release = () => resolve({ ok: true, value: "0" });
          }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const row = container.querySelectorAll(".export-row")[0]!;
      const button = row.querySelector("button.export-run")!;
      button.fire("click");
      const localized: ExportsPanelStrings = {
        run: "Ausführen",
        running: "Läuft",
        arg: "Arg {type}",
        empty: "leer",
      };
      panel.setStrings(localized);
      assert.equal(
        button.textContent,
        "Running…",
        "an in-flight button keeps its label",
      );
      release?.();
      await tick();
      assert.equal(
        button.textContent,
        "Ausführen",
        "the restore speaks the new language",
      );
    });
  });

  it("a module swapped mid-call leaves the panel on the new rows, uncorrupted", async () => {
    await withDocument(async () => {
      let release: (() => void) | undefined;
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        () =>
          new Promise<ExecutionResult>((resolve) => {
            release = () => resolve({ ok: true, value: "late" });
          }),
        EN,
      );
      panel.setModule(fixtureAbi());
      const oldRow = container.querySelectorAll(".export-row")[0]!;
      const oldButton = oldRow.querySelector("button.export-run")!;
      oldButton.fire("click");
      panel.setModule(
        abiOf("pub fn solo() -> i32 {\n  1\n}\nfn main() -> i32 {\n  0\n}\n"),
      );
      const newRows = container.querySelectorAll(".export-row");
      assert.equal(newRows.length, 1);
      assert.equal(
        newRows[0]!.querySelector(".export-name")!.textContent,
        "solo",
      );
      release?.();
      await tick();
      assert.equal(
        oldButton.textContent,
        "Run",
        "the detached row's button resets, harmlessly",
      );
      assert.equal(
        newRows[0]!.querySelector("button.export-run")!.textContent,
        "Run",
        "the new rows stay intact",
      );
    });
  });

  it("a language switch on the empty panel re-renders the placeholder", async () => {
    await withDocument(() => {
      const container = new FakeElement("div");
      const panel = attachExportsPanel(
        container as unknown as HTMLElement,
        async () => ({ ok: true, value: "0" }),
        EN,
      );
      panel.setModule(undefined);
      panel.setStrings({
        run: "Run",
        running: "Running…",
        arg: "arg {type}",
        empty: "leer",
      });
      assert.equal(container.textContent, "leer");
    });
  });
});
