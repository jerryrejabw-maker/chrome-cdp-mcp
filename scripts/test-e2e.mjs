import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const TEST_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Chrome CDP MCP Test Page</title>
    <style>
      body { font-family: sans-serif; height: 2200px; padding: 24px; }
    </style>
  </head>
  <body>
    <h1>Halo Antigravity Chrome MCP</h1>
    <input id="name-input" type="text" placeholder="Masukkan nama" />
    <button id="submit-btn" type="button">Kirim</button>
    <button id="fetch-btn" type="button">Ambil Data</button>
    <p id="output">Belum ada input</p>
    <a id="sample-link" href="#section-2">Ke Bagian 2</a>
    <script>
      document.getElementById("submit-btn").addEventListener("click", () => {
        const val = document.getElementById("name-input").value;
        document.getElementById("output").textContent = "Halo, " + val + "!";
        console.log("SUBMIT_CLICKED:", val);
      });
      document.getElementById("fetch-btn").addEventListener("click", async () => {
        const res = await fetch("/api/data");
        const json = await res.json();
        document.getElementById("output").dataset.api = json.message;
        console.info("API_FETCHED:", json.message);
      });
    </script>
  </body>
</html>`;

async function startFixtureServer() {
  const server = http.createServer((req, res) => {
    if (req.url === "/api/data") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, message: "MCP_CDP_WORKS" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(TEST_HTML);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

async function waitForChromeCdp(cdpUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${cdpUrl}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Chrome CDP at ${cdpUrl} did not become ready within ${timeoutMs}ms`);
}

function parseToolJson(result) {
  assert.ok(!result.isError, `Tool returned error: ${JSON.stringify(result)}`);
  const textItem = result.content.find((c) => c.type === "text");
  assert.ok(textItem, "Expected text content in tool result");
  return JSON.parse(textItem.text);
}

async function main() {
  const cdpPort = 9333;
  const cdpUrl = `http://127.0.0.1:${cdpPort}`;
  const userDataDir = await mkdtemp(path.join(tmpdir(), "chrome-cdp-mcp-test-"));
  const fixture = await startFixtureServer();

  const chromeBin = process.env.CHROME_BIN ?? "google-chrome";
  const chromeProc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let client;
  let transport;

  try {
    await waitForChromeCdp(cdpUrl);

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve("dist/index.js"), "--port", String(cdpPort)],
      stderr: "pipe",
    });

    client = new Client({ name: "e2e-test-client", version: "1.0.0" });
    await client.connect(transport);

    // 1. Verify all 20 tools registered
    const { tools } = await client.listTools();
    console.log(`Registered tools (${tools.length}):`, tools.map((t) => t.name).join(", "));
    assert.equal(tools.length, 20, "Expected 20 Chrome CDP MCP tools");

    // 2. Check status
    const status = parseToolJson(await client.callTool({ name: "chrome_status", arguments: {} }));
    assert.equal(status.connected, true);
    console.log("✓ chrome_status:", status.browser);

    // 3. New tab + list tabs
    const tab = parseToolJson(
      await client.callTool({ name: "chrome_new_tab", arguments: { url: fixture.url } })
    );
    assert.ok(tab.targetId);
    const tabs = parseToolJson(await client.callTool({ name: "chrome_list_tabs", arguments: {} }));
    assert.ok(tabs.count >= 1);
    console.log("✓ chrome_new_tab & chrome_list_tabs:", tabs.count, "tab(s)");

    // 4. Navigate & wait for selector
    const nav = parseToolJson(
      await client.callTool({ name: "chrome_navigate", arguments: { url: fixture.url } })
    );
    assert.equal(nav.title, "Chrome CDP MCP Test Page");
    await client.callTool({
      name: "chrome_wait_for_selector",
      arguments: { selector: "#name-input", visible: true },
    });
    console.log("✓ chrome_navigate & chrome_wait_for_selector");

    // 5. Get content (text + interactive + links)
    const contentText = parseToolJson(
      await client.callTool({ name: "chrome_get_content", arguments: { mode: "text" } })
    );
    assert.ok(contentText.text.includes("Halo Antigravity Chrome MCP"));
    const interactive = parseToolJson(
      await client.callTool({ name: "chrome_get_content", arguments: { mode: "interactive" } })
    );
    assert.ok(interactive.elements.some((e) => e.selector === "#name-input"));
    const links = parseToolJson(
      await client.callTool({ name: "chrome_get_content", arguments: { mode: "links" } })
    );
    assert.equal(links.count, 1);
    console.log("✓ chrome_get_content (text, interactive, links)");

    // 6. Type & click & evaluate
    await client.callTool({
      name: "chrome_type",
      arguments: { selector: "#name-input", text: "Antigravity", clear: true },
    });
    await client.callTool({ name: "chrome_click", arguments: { selector: "#submit-btn" } });
    const evalOut = parseToolJson(
      await client.callTool({
        name: "chrome_evaluate",
        arguments: { expression: 'document.getElementById("output").textContent' },
      })
    );
    assert.equal(evalOut.result, "Halo, Antigravity!");
    console.log("✓ chrome_type, chrome_click, chrome_evaluate");

    // 7. Trigger network fetch + check console logs + network requests + response body
    await client.callTool({ name: "chrome_click", arguments: { selector: "#fetch-btn" } });
    await new Promise((r) => setTimeout(r, 300));

    const logs = parseToolJson(
      await client.callTool({ name: "chrome_get_console_logs", arguments: {} })
    );
    assert.ok(logs.logs.some((l) => l.text.includes("SUBMIT_CLICKED: Antigravity")));
    assert.ok(logs.logs.some((l) => l.text.includes("API_FETCHED: MCP_CDP_WORKS")));
    console.log("✓ chrome_get_console_logs:", logs.count, "entries");

    const net = parseToolJson(
      await client.callTool({
        name: "chrome_get_network_requests",
        arguments: { urlFilter: "/api/data" },
      })
    );
    assert.ok(net.count >= 1, "Expected /api/data network request");
    const body = parseToolJson(
      await client.callTool({
        name: "chrome_get_network_response_body",
        arguments: { requestId: net.requests[0].requestId },
      })
    );
    assert.ok(body.body.includes("MCP_CDP_WORKS"));
    console.log("✓ chrome_get_network_requests & chrome_get_network_response_body");

    // 8. Scroll & screenshot
    const scrollRes = parseToolJson(
      await client.callTool({
        name: "chrome_scroll",
        arguments: { direction: "down", amount: 500 },
      })
    );
    assert.ok(scrollRes.scrollY > 0);

    const shotRes = await client.callTool({
      name: "chrome_screenshot",
      arguments: { format: "png" },
    });
    assert.ok(!shotRes.isError);
    const img = shotRes.content.find((c) => c.type === "image");
    assert.ok(img && img.mimeType === "image/png" && img.data.length > 100);
    console.log("✓ chrome_scroll & chrome_screenshot (PNG bytes base64:", img.data.length + ")");

    // 9. Close tab
    const closed = parseToolJson(
      await client.callTool({ name: "chrome_close_tab", arguments: { targetId: tab.targetId } })
    );
    assert.equal(closed.closed, true);
    console.log("✓ chrome_close_tab");

    console.log("\nALL E2E MCP TESTS PASSED!");
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    chromeProc.kill("SIGTERM");
    fixture.server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("E2E test failed:", err);
  process.exit(1);
});
