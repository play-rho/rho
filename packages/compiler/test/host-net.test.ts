/**
 * The network seam's host face, end to end through the real pipeline: the
 * `rho_net` group std/net's `Socket` wraps. Sockets are live connections —
 * no host invents one — so the group has NO default binding: the section
 * records the group, the import section names exactly the group's four
 * functions (spelled the imported-file way, `net$N.<name>`), a host that
 * binds none fails at instantiate with the engine's own missing-import
 * error naming the group (the loud refusal every extern gives), and a
 * scripted peer — the shape every recorded device pins beside the fences
 * it serves — drives the acceptance law: a socket's reader feeds
 * `io.readLine`, the trait layer unchanged.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  type ProjectScope,
} from "../src/index.js";
import { readRhoAbi } from "../src/abi.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [{ name: "std", root: STD_ROOT }] },
];

const NET_SOURCE = [
  'import "std/io";',
  'import "std/net";',
  "",
  "fn main() -> i32 {",
  '  let mut s = match net.connect("127.0.0.1", 8080) {',
  "    Result.Ok(s) => s,",
  "    Result.Err(_) => return 1,",
  "  };",
  '  match io.writeAll(s, "hello\\n".intoBytes()) {',
  "    Result.Err(_) => return 2,",
  "    Result.Ok(_) => {},",
  "  }",
  "  match io.readLine(s) {",
  '    Result.Ok(Option.Some(line)) => println("peer: ${line}"),',
  "    _ => return 3,",
  "  }",
  "  match s.close() {",
  "    Result.Err(_) => return 4,",
  "    Result.Ok(_) => {},",
  "  }",
  "  0",
  "}",
].join("\n");

function compileNet() {
  return compileProject(NET_SOURCE, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
  });
}

describe("the rho_net group: std/net's socket seam", () => {
  it("a socket program records the net group beside the wrapper's wasi-streams", () => {
    const project = compileNet();
    assert.equal(
      project.result.ok,
      true,
      `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
    const abi = readRhoAbi(project.result.wasm!);
    assert.ok(abi?.capabilities.includes("rho_net"), String(abi?.capabilities));
    assert.ok(abi?.capabilities.includes("wasi-streams"), String(abi?.capabilities));
    assert.ok(!abi!.capabilities.includes("wasi-fs"), String(abi?.capabilities));
  });

  it("the import section names exactly the group's four functions, spelled the imported-file way", () => {
    const project = compileNet();
    const pairs = WebAssembly.Module.imports(new WebAssembly.Module(project.result.wasm!.slice()))
      .filter((imp) => imp.kind === "function" && imp.module === "rho_net")
      .map((imp) => imp.name);
    const plains = pairs.map((name) => name.slice(name.lastIndexOf(".") + 1)).sort();
    assert.deepEqual(plains, [
      "netCloseHost",
      "netConnectHost",
      "netRecvHost",
      "netSendHost",
    ]);
    for (const name of pairs) {
      assert.ok(
        name.includes(".") && name !== name.slice(name.lastIndexOf(".") + 1),
        `an extern declared in an imported file arrives qualified: ${name}`,
      );
    }
  });

  it("a host binding no rho_net fails at instantiate naming the group — the loud refusal every extern gives", async () => {
    const project = compileNet();
    let refused: unknown;
    try {
      await instantiateRho(project.result.wasm!.slice(), () => {}, () => null);
      assert.fail("the socket program instantiated with no rho_net binding");
    } catch (err) {
      refused = err;
    }
    assert.ok(refused instanceof Error, String(refused));
    assert.match(
      refused.message,
      /rho_net/,
      `the engine's missing-import error names the group: ${refused.message}`,
    );
  });

  it("a scripted peer feeds the socket's reader: io.readLine answers the reply line, leak-free", async () => {
    const project = compileNet();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let instance: WebAssembly.Instance | undefined;
    const memory = () => instance!.exports["memory"] as WebAssembly.Memory;
    let stage = encoder.encode("first reply line\nsecond\n");
    const sent: string[] = [];
    let connectAddr = "";
    let connectPort = -1;
    const table: Record<string, (...args: never[]) => unknown> = {
      netConnectHost: (addrPtr: number, addrLen: number, port: number) => {
        connectAddr = decoder.decode(new Uint8Array(memory().buffer, addrPtr, addrLen));
        connectPort = port;
        return 4242n;
      },
      netSendHost: (fd: bigint, ptr: number, len: number) => {
        assert.equal(fd, 4242n, "the sends ride the connect's handle");
        sent.push(decoder.decode(new Uint8Array(memory().buffer, ptr, len)));
        return len;
      },
      netRecvHost: (fd: bigint, ptr: number, len: number) => {
        assert.equal(fd, 4242n, "the receives ride the connect's handle");
        const take = Math.min(len, stage.length);
        new Uint8Array(memory().buffer, ptr, len).set(stage.subarray(0, take));
        stage = stage.subarray(take);
        return take;
      },
      netCloseHost: (fd: bigint) => {
        assert.equal(fd, 4242n, "the close rides the connect's handle");
        return 0;
      },
    };
    const group: Record<string, unknown> = {};
    for (const imp of WebAssembly.Module.imports(new WebAssembly.Module(project.result.wasm!.slice()))) {
      if (imp.kind !== "function" || imp.module !== "rho_net") continue;
      const plain = imp.name.slice(imp.name.lastIndexOf(".") + 1);
      assert.ok(plain in table, `the module's rho_net import '${imp.name}' has a scripted peer`);
      group[imp.name] = table[plain] as (...args: never[]) => unknown;
    }
    const stdout = { text: "" };
    instance = await instantiateRho(project.result.wasm!.slice(), (chunk) => {
      stdout.text += chunk;
    }, () => null, { imports: { rho_net: group } as never });
    const exit = (instance.exports["main"] as () => number)();
    assert.equal(exit, 0, `main() must answer 0 (stdout:\n${stdout.text})`);
    assert.equal(connectAddr, "127.0.0.1", "the host read the address's bytes from the named span");
    assert.equal(connectPort, 8080, "the host read the port");
    assert.deepEqual(sent, ["hello\n"], "the peer received exactly the program's line");
    assert.equal(stdout.text, "peer: first reply line\n", "the socket's reader fed io.readLine");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
