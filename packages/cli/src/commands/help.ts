/** The `rho help` arm: the command list, or one command's manual. */

import { commandManual, commandNames, renderCommandList, renderCommandManual } from "../help.js";
import { USAGE_EXIT, closestMatch } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runHelp({ args, cmd }: CommandContext): Promise<void> {
  // `rho help` is the command list; `rho help <command>` one command's
  // manual — `help` itself included, so `rho help help` answers too.
  const topic = args[1] === "--help" || args[1] === "-h" ? "help" : args[1];
  if (topic === undefined) {
    console.log(renderCommandList());
    process.exit(0);
  }
  // One topic only — and a later --help/-h is still a help request, never
  // a stray argument. Anything else is refused, never silently ignored.
  const extra = args.slice(2).find((a) => a !== "--help" && a !== "-h");
  if (extra !== undefined) {
    console.error(
      `error: unexpected argument '${extra}' for 'rho help' — it takes one command name; 'rho help' with none prints the command list`,
    );
    process.exit(USAGE_EXIT);
  }
  const manual = commandManual(topic);
  if (manual === undefined) {
    const near = closestMatch(topic, commandNames());
    console.error(
      `error: unknown command '${topic}' — ${
        near !== undefined ? `did you mean '${near}'?` : `'rho help' knows: ${commandNames().join(", ")}`
      }`,
    );
    process.exit(USAGE_EXIT);
  }
  console.log(renderCommandManual(manual));
  process.exit(0);
}
