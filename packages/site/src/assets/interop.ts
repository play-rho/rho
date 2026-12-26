/**
 * Engine of the interop page, mounted by the page's React route once the
 * frame is on the page: the editable demo module, its compile step, and the
 * export calls a visitor makes from JavaScript terms.
 *
 * The demo follows the page's own story: arguments are validated in
 * JavaScript before anything crosses (a wrong call raises a TypeError-shaped
 * message naming the parameter and never touches the module), every call
 * instantiates a fresh module in a worker (a fresh heap, a fresh trap
 * record, and a runaway export is stopped instead of freezing the page),
 * and rich values cross by the same alloc/write/call/read/free protocol the
 * `rho build --web` glue implements — the worker carries it.
 *
 * The worker itself comes from the page's pool (`worker-pool.ts`): the
 * first call spawns the boundary worker, and every call after rides the
 * spare the last clean call handed back. The instance per call stays fresh
 * — the story above is unchanged — and so does the killability law: a call
 * that ran past its time limit, or a worker that failed to load, is
 * terminated and never recycled.
 */

import {
  compileProgram,
  compilerUrl,
  isCallableExport,
  loadCompiler,
  parseScalarArgument,
  type CompilerApi,
} from "@play-rho/playground/core";
import type { RhoAbi, RhoAbiValueType } from "@play-rho/compiler";
import { INTEROP_COPY } from "./interop-copy.js";
import { attachCardTools } from "./card-tools.js";
import {
  onLangChange,
  registerCopy,
  registerPageTitle,
  t,
  tf,
} from "./i18n.js";
import { WorkerPool } from "./worker-pool.js";

/** How long one export call may run before its worker is terminated. */
const CALL_LIMIT_MS = 5000;

/**
 * The page's boundary-worker pool: one idle spare over the interop worker
 * script. Exported for the tests that reset the pool between cases; the
 * page itself rides the module's own instance.
 */
export const interopWorkerPool = new WorkerPool(() =>
  new Worker(new URL("./interop-worker.ts", import.meta.url), { type: "module" }),
);

/**
 * How a settled call's worker ends: `"recycle"` — the call answered
 * cleanly, its worker becomes the next call's spare — or `"kill"`, the
 * killability law's path (the limit fired, or the worker already errored)
 * where the worker terminates and is never recycled.
 */
type WorkerDisposition = "recycle" | "kill";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`this page has no #${id}`);
  return node as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const problem = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Show dynamic content in a container that carries a `data-i18n` idle text:
 * the attribute has to go, or the next language switch would overwrite the
 * content with the idle string.
 */
function setDynamic(container: HTMLElement, text: string): void {
  container.removeAttribute("data-i18n");
  container.removeAttribute("data-i18n-html");
  container.textContent = text;
}

/** The rho spelling of one boundary value, as the `rho_abi` section records it. */
function valueName(value: RhoAbiValueType): string {
  if (value.kind === "scalar") return value.name ?? "?";
  return value.kind === "bytes" ? "Bytes" : value.kind === "array-byte" ? "Array[byte]" : "string";
}

/** The phrase the generated glue uses for what a kind expects, word for word. */
function expectedOf(value: RhoAbiValueType): string {
  if (value.kind === "scalar") {
    switch (value.name) {
      case "i32":
        return "an i32 (integer in [-2147483648, 2147483647])";
      case "i64":
        return "an i64 (bigint, or a safe integer number)";
      case "f32":
      case "f64":
        return "a number (NaN and ±Infinity pass through exactly)";
      case "byte":
        return "a byte (integer in [0, 255])";
      case "char":
        return "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
      case "bool":
        return "a boolean";
    }
  }
  if (value.kind === "string") return "a string";
  return "a Uint8Array";
}

/** Validate one argument the way the generated glue does, before anything crosses. */
function validateArg(value: RhoAbiValueType, arg: unknown): string | undefined {
  if (value.kind === "scalar") {
    switch (value.name) {
      case "i32":
        if (!(typeof arg === "number" && Number.isSafeInteger(arg) && arg >= -2147483648 && arg <= 2147483647)) {
          return expectedOf(value);
        }
        return undefined;
      case "i64":
        // The generated glue's law: a bigint in range, or a safe integer
        // number (the worker converts with BigInt(v) before the call).
        if (
          !(
            (typeof arg === "bigint" && arg >= -9223372036854775808n && arg <= 9223372036854775807n) ||
            (typeof arg === "number" && Number.isSafeInteger(arg))
          )
        ) {
          return expectedOf(value);
        }
        return undefined;
      case "f32":
      case "f64":
        if (typeof arg !== "number") return expectedOf(value);
        return undefined;
      case "byte":
        if (!(typeof arg === "number" && Number.isSafeInteger(arg) && arg >= 0 && arg <= 255)) {
          return expectedOf(value);
        }
        return undefined;
      case "char":
        if (
          !(
            typeof arg === "number" &&
            Number.isSafeInteger(arg) &&
            arg >= 0 &&
            arg <= 0x10ffff &&
            !(arg >= 0xd800 && arg <= 0xdfff)
          )
        ) {
          return expectedOf(value);
        }
        return undefined;
      case "bool":
        if (typeof arg !== "boolean") return expectedOf(value);
        return undefined;
    }
  }
  if (value.kind === "string") {
    if (typeof arg !== "string") return expectedOf(value);
    return undefined;
  }
  if (!(arg instanceof Uint8Array)) return expectedOf(value);
  return undefined;
}

/** One value in JavaScript source terms, the way a REPL would print it. */
function jsRepr(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "boolean") return String(value);
  if (value instanceof Uint8Array) {
    const head = [...value.slice(0, 12)].join(", ");
    return `Uint8Array(${value.length}) [${head}${value.length > 12 ? ", …" : ""}]`;
  }
  return String(value);
}

/** One call in JavaScript source terms: `lib.shout("rho")`. */
function jsExpr(name: string, values: unknown[]): string {
  const parts = values.map((value) =>
    value instanceof Uint8Array
      ? value.length <= 8
        ? `new Uint8Array([${[...value].join(", ")}])`
        : `new Uint8Array(${value.length})`
      : jsRepr(value),
  );
  return `lib.${name}(${parts.join(", ")})`;
}

// ---- The worker round trip ----

interface BoundaryCallMessage {
  name: string;
  params: Array<{ kind: string; name?: string }>;
  result?: { kind: string; name?: string };
  args: unknown[];
}

interface BoundaryReply {
  ok: boolean;
  value?: unknown;
  printed?: string;
  runMs?: number;
  liveObjects?: number;
  runtimeError?: string;
  /** Set when the page stopped the call at its time limit. */
  timedOut?: boolean;
}

/**
 * One call on a pooled boundary worker, stopped after the time limit: the
 * page terminates the worker at the limit (killability — that worker is
 * never recycled), so a call that never returns cannot freeze the page. A
 * clean call hands its worker back to the pool as the next call's spare,
 * which is what keeps the fresh-instance story above while dropping the
 * per-call worker boot.
 */
export function callInWorker(wasm: Uint8Array, call: BoundaryCallMessage, source?: string): Promise<BoundaryReply> {
  return new Promise((resolve) => {
    const worker = interopWorkerPool.acquire();
    if (worker === undefined) {
      resolve({ ok: false, runtimeError: "the boundary worker did not start" });
      return;
    }
    let finished = false;
    const finish = (result: BoundaryReply, disposition: WorkerDisposition): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (disposition === "recycle") interopWorkerPool.release(worker);
      else interopWorkerPool.kill(worker);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, timedOut: true }, "kill"), CALL_LIMIT_MS);
    worker.onmessage = (event: MessageEvent<{ id: number; result: BoundaryReply }>) => finish(event.data.result, "recycle");
    worker.onerror = (event) => {
      event.preventDefault();
      interopWorkerPool.kill(worker);
      finish({ ok: false, runtimeError: "the boundary worker failed to load" }, "kill");
    };
    worker.postMessage({ id: 0, wasm, source, call });
  });
}

/** Mount the demo onto the page's shells. */
export function mountInterop(): void {
  const source = byId<HTMLTextAreaElement>("demo-source");
  const runButton = byId<HTMLButtonElement>("demo-run");
  const statusLine = byId("demo-status");
  const exportsBody = byId("demo-exports");

  let api: CompilerApi | undefined;
  let loading: Promise<CompilerApi> | undefined;

  /** The compiler, loaded once. A failed load is retried on the next call. */
  function compiler(): Promise<CompilerApi> {
    if (loading === undefined) {
      loading = loadCompiler(compilerUrl()).catch((error: unknown) => {
        loading = undefined;
        throw error;
      });
    }
    return loading;
  }

  /** The compiled module and the source it came from, for the export rows. */
  let module_: { wasm: Uint8Array; sourceText: string; abi: RhoAbi } | undefined;
  /** The latest rows, so a language switch can re-render them in place. */
  const rowState: Array<{
    name: string;
    signature: string;
    params: RhoAbiValueType[];
    result?: RhoAbiValueType;
  }> = [];
  /** The latest call expression and reply per row, for re-rendering. */
  const rowReplies = new Map<number, { expr: string; reply: BoundaryReply }>();

  const compilerStart = performance.now();

  /** Read one input's text into the JavaScript value the boundary expects. */
  function parseInput(kind: RhoAbiValueType, text: string): { ok: true; value: unknown } | { ok: false; message: string } {
    if (kind.kind === "scalar") {
      const parsed = parseScalarArgument(kind.name ?? "", text);
      return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, message: parsed.message };
    }
    if (kind.kind === "string") return { ok: true, value: text };
    // Bytes and Array[byte] inputs are text in the demo; the bytes are the
    // text's UTF-8 encoding, exactly what the glue's TextEncoder step does.
    return { ok: true, value: new TextEncoder().encode(text) };
  }

  /** The status line's ready text after a compile. */
  function readyStatus(abi: RhoAbi, wasmBytes: number): string {
    const exports = abi.exports.filter((exp) => exp.kind === "fn").length;
    const kb = wasmBytes < 1024 ? `${wasmBytes} B` : `${(wasmBytes / 1024).toFixed(1)} KB`;
    return tf("interop.demo.ready", { count: String(exports), bytes: kb });
  }

  /** Build the row for one exported `pub fn`. */
  function buildRow(row: (typeof rowState)[number], index: number): HTMLElement {
    const item = el("div", "export-row", "");

    const head = el("div", "export-head", "");
    head.append(el("span", "export-name", row.name), el("span", "export-sig", row.signature));
    item.append(head);

    const args = el("div", "export-args", "");
    const inputs: HTMLInputElement[] = [];
    for (const param of row.params) {
      if (param.kind === "scalar" && param.name === "bool") {
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.setAttribute("aria-label", tf("interop.demo.arg", { type: valueName(param) }));
        args.append(checkbox);
        inputs.push(checkbox);
      } else {
        const input = document.createElement("input");
        input.type = "text";
        input.spellcheck = false;
        input.autocapitalize = "off";
        input.autocomplete = "off";
        input.placeholder = param.kind === "string" ? "text" : param.kind === "scalar" ? (param.name ?? "?") : "UTF-8 text";
        input.setAttribute("aria-label", tf("interop.demo.arg", { type: valueName(param) }));
        input.addEventListener("input", () => hideOutcome());
        args.append(input);
        inputs.push(input);
      }
    }
    item.append(args);

    const outcome = el("div", "export-result", "");
    outcome.setAttribute("aria-live", "polite");
    outcome.hidden = true;
    item.append(outcome);

    const button = el("button", "btn btn-small export-run", t("pg.run"));
    button.type = "button";
    button.setAttribute("aria-label", `${t("pg.run")} ${row.name}`);
    args.append(button);

    const readArgs = (): { ok: true; values: unknown[] } | { ok: false; message: string } => {
      const values: unknown[] = [];
      for (let i = 0; i < row.params.length; i++) {
        const param = row.params[i]!;
        if (param.kind === "scalar" && param.name === "bool") {
          values.push(inputs[i]!.checked);
          continue;
        }
        const parsed = parseInput(param, inputs[i]?.value ?? "");
        if (!parsed.ok) return { ok: false, message: `arg${i}: ${parsed.message}` };
        const why = validateArg(param, parsed.value);
        if (why !== undefined) return { ok: false, message: `${row.name}: parameter 'arg${i}' must be ${why}` };
        values.push(parsed.value);
      }
      return { ok: true, values };
    };

    const hideOutcome = (): void => {
      outcome.hidden = true;
    };

    const showOutcome = (expr: string, reply: BoundaryReply): void => {
      rowReplies.set(index, { expr, reply });
      outcome.hidden = false;
      outcome.classList.toggle("is-error", reply.ok !== true);
      if (reply.ok !== true) {
        const text = reply.timedOut === true
          ? tf("card.stopped", { seconds: CALL_LIMIT_MS / 1000 })
          : (reply.runtimeError ?? t("card.noCompile"));
        outcome.replaceChildren(`${expr} — ${text}`);
        return;
      }
      const parts: Node[] = [];
      if (reply.printed !== undefined && reply.printed !== "") {
        parts.push(el("span", "export-printed", reply.printed.endsWith("\n") ? reply.printed : `${reply.printed}\n`));
      }
      parts.push(el("span", "export-expr", expr));
      parts.push(el("span", "export-value", ` → ${jsRepr(reply.value)}`));
      outcome.replaceChildren(...parts);
    };

    button.addEventListener("click", () => {
      if (module_ === undefined) return;
      const parsed = readArgs();
      if (!parsed.ok) {
        outcome.hidden = false;
        outcome.classList.add("is-error");
        outcome.replaceChildren(parsed.message);
        return;
      }
      const expr = jsExpr(row.name, parsed.values);
      button.disabled = true;
      button.textContent = t("pg.running");
      hideOutcome();
      void callInWorker(
        module_.wasm,
        {
          name: row.name,
          // The ABI's scalar members carry a `name` the compound members
          // lack, so the guard is an `in` check: that is the one narrowing
          // TypeScript accepts across a union whose members disagree on the
          // property existing at all.
          params: row.params.map((param) => ({ kind: param.kind, ...("name" in param && param.name !== undefined ? { name: param.name } : {}) })),
          ...(row.result !== undefined
            ? { result: { kind: row.result.kind, ...("name" in row.result && row.result.name !== undefined ? { name: row.result.name } : {}) } }
            : {}),
          args: parsed.values,
        },
        module_.sourceText,
      ).then((reply) => {
        button.disabled = false;
        button.textContent = t("pg.run");
        showOutcome(expr, reply);
      });
    });

    // A previous call's result re-renders after a language switch.
    const previous = rowReplies.get(index);
    if (previous !== undefined) showOutcome(previous.expr, previous.reply);

    return item;
  }

  function renderRows(): void {
    if (module_ === undefined) {
      exportsBody.classList.add("is-empty");
      setDynamic(exportsBody, t("interop.demo.empty"));
      return;
    }
    exportsBody.classList.remove("is-empty");
    const items = rowState.map((row, index) => buildRow(row, index));
    exportsBody.replaceChildren(...items);
  }

  async function compileDemo(): Promise<void> {
    runButton.disabled = true;
    setDynamic(statusLine, t("card.compiling"));
    statusLine.classList.remove("is-error");
    try {
      const loaded = api ?? (await compiler());
      api = loaded;
      const text = source.value;
      const compiled = compileProgram(loaded, text);
      if (!compiled.ok) {
        exportsBody.classList.add("is-empty");
        setDynamic(exportsBody, t("interop.demo.empty"));
        statusLine.classList.add("is-error");
        const lines = compiled.diagnostics
          .map((d) => `${d.line}:${d.col} ${d.severity === "warning" ? t("common.warning") : t("common.error")}: ${d.message}`)
          .join("\n");
        setDynamic(statusLine, lines === "" ? t("card.noCompile") : lines);
        module_ = undefined;
        rowState.length = 0;
        rowReplies.clear();
        renderRows();
        return;
      }
      const abi = loaded.readRhoAbi(compiled.wasm);
      if (abi === undefined) {
        statusLine.classList.add("is-error");
        setDynamic(statusLine, "the module carries no rho_abi section");
        return;
      }
      module_ = { wasm: compiled.wasm, sourceText: text, abi };
      rowState.length = 0;
      rowReplies.clear();
      // The same rule the playground's panel applies: the module's own surface
      // (main, _start, the leak counter, the boundary helpers) is plumbing,
      // never a row.
      const callable = abi.exports.filter(isCallableExport);
      for (const exp of callable) {
        const params = exp.params.map(valueName);
        const signature =
          exp.result !== undefined
            ? `${exp.name}(${params.join(", ")}) -> ${valueName(exp.result)}`
            : `${exp.name}(${params.join(", ")})`;
        rowState.push({ name: exp.name, signature, params: exp.params, ...(exp.result !== undefined ? { result: exp.result } : {}) });
      }
      renderRows();
      statusLine.classList.remove("is-error");
      setDynamic(statusLine, readyStatus(abi, compiled.wasm.length));
    } catch (error) {
      statusLine.classList.add("is-error");
      setDynamic(statusLine, tf("card.compilerError", { error: problem(error) }));
    } finally {
      runButton.disabled = false;
    }
  }

  runButton.addEventListener("click", () => void compileDemo());

  // Every code card's bar gets the copy button (the vite-project cards'
  // playground links are static, computed at build time; the extern-carrying
  // src/app.rho card is the one rho card without a link — the run worker
  // binds no `env` externs, so the playground could not run it honestly).
  for (const card of document.querySelectorAll<HTMLElement>("figure.code-card")) {
    attachCardTools(card);
  }

  registerCopy(INTEROP_COPY);
  registerPageTitle("interop.title");

  onLangChange(() => {
    renderRows();
    if (module_ !== undefined) setDynamic(statusLine, readyStatus(module_.abi, module_.wasm.length));
    else if (!statusLine.classList.contains("is-error")) setDynamic(statusLine, t("interop.demo.idle"));
  });

  // Fetch the compiler once the page itself is done, so the first Compile is instant.
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData !== true && "requestIdleCallback" in window) {
    requestIdleCallback(() => {
      compiler().catch(() => undefined);
    });
  }

  /**
   * `?selftest` compiles the demo and leaves the export rows on the `<html>`
   * element; the site tests drive the calls from there, the way a click would.
   */
  async function selftest(): Promise<void> {
    await compileDemo();
    document.documentElement.dataset["selftest"] = JSON.stringify({
      status: statusLine.textContent ?? "",
      rows: rowState.map((row) => ({ name: row.name, sig: row.signature })),
      compilerReadyInMs: Math.round(performance.now() - compilerStart),
    });
  }

  if (new URLSearchParams(window.location.search).has("selftest")) {
    void selftest();
  }
}
