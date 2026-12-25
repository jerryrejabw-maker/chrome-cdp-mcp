#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ChromeCdpClient } from "./cdp-client.js";
import { registerChromeTools } from "./tools.js";

function resolveCdpUrl(argv: string[]): string {
  let cdpUrl = process.env.CHROME_CDP_URL;
  let host = process.env.CHROME_HOST ?? "127.0.0.1";
  let port = process.env.CHROME_PORT ?? "9222";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cdp-url" && argv[i + 1]) {
      cdpUrl = argv[++i];
    } else if (arg.startsWith("--cdp-url=")) {
      cdpUrl = arg.slice("--cdp-url=".length);
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[++i];
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--port" && argv[i + 1]) {
      port = argv[++i];
    } else if (arg.startsWith("--port=")) {
      port = arg.slice("--port=".length);
    }
  }

  return cdpUrl ?? `http://${host}:${port}`;
}

async function main(): Promise<void> {
  const cdpUrl = resolveCdpUrl(process.argv.slice(2));
  const chrome = new ChromeCdpClient({ cdpUrl });

  const server = new McpServer({
    name: "antigravity-chrome-cdp-mcp",
    version: "1.0.0",
  });

  registerChromeTools(server, chrome);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // IMPORTANT: Always log diagnostics to stderr (never stdout) in stdio MCP servers
  console.error(`[antigravity-chrome-cdp-mcp] Connected via stdio (CDP target: ${cdpUrl})`);

  const shutdown = () => {
    chrome.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[antigravity-chrome-cdp-mcp] Fatal error:", err);
  process.exit(1);
});
