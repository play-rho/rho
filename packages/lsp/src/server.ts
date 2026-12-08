#!/usr/bin/env node
import { VERSION } from "@play-rho/compiler";

export function serverInfo(): { name: string; version: string } {
  return { name: "@play-rho/lsp", version: VERSION };
}
