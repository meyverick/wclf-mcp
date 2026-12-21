#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { Upstream } from "./upstream.ts";

async function main(): Promise<void> {
  const parsed = parseConfig(process.argv.slice(2), process.env);

  if (parsed.kind === "help") {
    process.stdout.write(parsed.text);
    process.exit(0);
  }
  if (parsed.kind === "version") {
    process.stdout.write(parsed.text);
    process.exit(0);
  }
  if (parsed.kind === "error") {
    console.error(parsed.message);
    process.exit(1);
  }

  const upstream = new Upstream({ config: parsed.config });
  const server = createServer(upstream);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
