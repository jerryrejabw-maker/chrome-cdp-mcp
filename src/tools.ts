import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ChromeCdpClient } from "./cdp-client.js";

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Error: ${message}`,
      },
    ],
  };
}

export function registerChromeTools(server: McpServer, chrome: ChromeCdpClient): void {
  // =========================================================================
  // 1. TAB MANAGEMENT & STATUS
  // =========================================================================

  server.tool(
    "chrome_status",
    "Cek koneksi ke Google Chrome CDP endpoint, versi browser, dan tab aktif saat ini.",
    {},
    async () => {
      try {
        const [version, tabs] = await Promise.all([chrome.getVersion(), chrome.listTabs(false)]);
        return jsonResult({
          connected: true,
          cdpUrl: chrome.getCdpUrl(),
          browser: version.Browser,
          protocolVersion: version["Protocol-Version"],
          userAgent: version["User-Agent"],
          activeTargetId: chrome.getActiveTargetId(),
          openPageTabs: tabs.length,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_list_tabs",
    "Daftar semua tab yang terbuka di Google Chrome beserta targetId, judul, URL, dan status aktif.",
    {
      includeAllTargets: z
        .boolean()
        .optional()
        .describe("Jika true, tampilkan juga target selain tab halaman (service worker, iframe, dll)."),
    },
    async ({ includeAllTargets }) => {
      try {
        const tabs = await chrome.listTabs(Boolean(includeAllTargets));
        const activeId = chrome.getActiveTargetId();
        return jsonResult({
          activeTargetId: activeId,
          count: tabs.length,
          tabs: tabs.map((t) => ({
            targetId: t.id,
            type: t.type,
            title: t.title,
            url: t.url,
            isActiveInMcp: t.id === activeId,
          })),
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_new_tab",
    "Buka tab baru di Google Chrome (opsional langsung menuju URL tertentu) dan jadikan tab aktif di sesi MCP.",
    {
      url: z.string().optional().describe("URL awal yang akan dibuka pada tab baru (contoh: https://example.com)."),
    },
    async ({ url }) => {
      try {
        const target = await chrome.newTab(url);
        return jsonResult({
          targetId: target.id,
          title: target.title,
          url: target.url,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_select_tab",
    "Pilih dan aktifkan tab Chrome berdasarkan targetId (ambil targetId dari chrome_list_tabs).",
    {
      targetId: z.string().min(1).describe("ID target tab yang akan dipilih."),
    },
    async ({ targetId }) => {
      try {
        const target = await chrome.selectTab(targetId);
        return jsonResult({
          selected: true,
          targetId: target.id,
          title: target.title,
          url: target.url,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_close_tab",
    "Tutup tab Google Chrome berdasarkan targetId.",
    {
      targetId: z.string().min(1).describe("ID target tab yang akan ditutup."),
    },
    async ({ targetId }) => {
      try {
        await chrome.closeTab(targetId);
        return jsonResult({ closed: true, targetId });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // =========================================================================
  // 2. NAVIGATION & PAGE INTERACTION
  // =========================================================================

  server.tool(
    "chrome_navigate",
    "Navigasi tab aktif ke URL tertentu.",
    {
      url: z.string().min(1).describe("URL tujuan (contoh: https://google.com)."),
      waitForLoad: z.boolean().optional().default(true).describe("Tunggu hingga event load halaman selesai."),
      timeoutMs: z.number().int().positive().optional().default(15000).describe("Timeout menunggu load (ms)."),
    },
    async ({ url, waitForLoad, timeoutMs }) => {
      try {
        const result = await chrome.navigate(url, waitForLoad, timeoutMs);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_go_back",
    "Kembali ke halaman sebelumnya pada riwayat navigasi tab aktif.",
    {},
    async () => {
      try {
        return jsonResult(await chrome.goBack());
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_go_forward",
    "Maju ke halaman berikutnya pada riwayat navigasi tab aktif.",
    {},
    async () => {
      try {
        return jsonResult(await chrome.goForward());
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_reload",
    "Muat ulang (reload) halaman aktif di Google Chrome.",
    {
      ignoreCache: z.boolean().optional().default(false).describe("Jika true, lakukan hard reload tanpa cache."),
    },
    async ({ ignoreCache }) => {
      try {
        return jsonResult(await chrome.reload(ignoreCache));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_click",
    "Klik elemen menggunakan CSS selector atau koordinat (x, y) pada viewport.",
    {
      selector: z.string().optional().describe("CSS selector elemen yang ingin diklik (contoh: button[type='submit'])."),
      x: z.number().optional().describe("Koordinat horizontal X viewport jika tidak memakai selector."),
      y: z.number().optional().describe("Koordinat vertikal Y viewport jika tidak memakai selector."),
      button: z.enum(["left", "right", "middle"]).optional().default("left").describe("Tombol mouse."),
      clickCount: z.number().int().min(1).max(3).optional().default(1).describe("Jumlah klik (1=klik tunggal, 2=double click)."),
    },
    async ({ selector, x, y, button, clickCount }) => {
      try {
        return jsonResult(await chrome.click({ selector, x, y, button, clickCount }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_type",
    "Ketik teks ke elemen input/textarea/contenteditable (opsional membersihkan isi sebelumnya dan menekan Enter).",
    {
      selector: z.string().optional().describe("CSS selector elemen input. Jika kosong, mengetik di elemen yang sedang fokus."),
      text: z.string().describe("Teks yang akan diketik."),
      clear: z.boolean().optional().default(false).describe("Jika true, bersihkan teks sebelumnya terlebih dahulu."),
      pressEnter: z.boolean().optional().default(false).describe("Jika true, tekan tombol Enter setelah mengetik."),
    },
    async ({ selector, text, clear, pressEnter }) => {
      try {
        return jsonResult(await chrome.typeText({ selector, text, clear, pressEnter }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_press_key",
    "Tekan tombol keyboard tertentu (mis. Enter, Escape, Tab, ArrowDown, a) dengan modifier opsional.",
    {
      key: z.string().min(1).describe("Nama tombol (Enter, Tab, Escape, Backspace, ArrowDown, Space, a, dll)."),
      ctrl: z.boolean().optional().default(false).describe("Tahan tombol Ctrl."),
      alt: z.boolean().optional().default(false).describe("Tahan tombol Alt."),
      shift: z.boolean().optional().default(false).describe("Tahan tombol Shift."),
      meta: z.boolean().optional().default(false).describe("Tahan tombol Meta/Command."),
    },
    async ({ key, ctrl, alt, shift, meta }) => {
      try {
        await chrome.pressKey(key, { ctrl, alt, shift, meta });
        return jsonResult({ pressed: key, modifiers: { ctrl, alt, shift, meta } });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_scroll",
    "Scroll halaman atau kontainer tertentu ke arah dan jarak yang diinginkan.",
    {
      selector: z.string().optional().describe("CSS selector elemen untuk di-scroll (kosongkan untuk scroll window)."),
      direction: z
        .enum(["up", "down", "left", "right", "top", "bottom"])
        .optional()
        .describe("Arah scroll. Jika selector diisi tanpa direction, elemen akan di-scroll ke tengah layar."),
      amount: z.number().int().positive().optional().default(600).describe("Jarak scroll dalam piksel (untuk up/down/left/right)."),
    },
    async ({ selector, direction, amount }) => {
      try {
        return jsonResult(await chrome.scroll({ selector, direction, amount }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_wait_for_selector",
    "Tunggu hingga elemen dengan CSS selector tertentu muncul di DOM (dan opsional terlihat).",
    {
      selector: z.string().min(1).describe("CSS selector yang ditunggu."),
      visible: z.boolean().optional().default(false).describe("Jika true, tunggu sampai elemen benar-benar terlihat."),
      timeoutMs: z.number().int().positive().optional().default(10000).describe("Batas waktu tunggu dalam milidetik."),
    },
    async ({ selector, visible, timeoutMs }) => {
      try {
        return jsonResult(await chrome.waitForSelector(selector, visible, timeoutMs));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // =========================================================================
  // 3. PAGE CONTENT & SCREENSHOT
  // =========================================================================

  server.tool(
    "chrome_get_content",
    "Ambil konten halaman aktif dalam mode teks bersih, HTML, daftar tautan, atau daftar elemen interaktif beserta CSS selector-nya.",
    {
      mode: z
        .enum(["text", "html", "links", "interactive"])
        .default("text")
        .describe("Format konten: 'text' (innerText), 'html' (outerHTML), 'links' (semua tautan), 'interactive' (tombol/input/link + selector)."),
      selector: z.string().optional().describe("Batasi ekstraksi pada subtree CSS selector tertentu."),
      maxLength: z.number().int().positive().optional().default(50000).describe("Batas maksimum karakter output untuk mode text/html."),
    },
    async ({ mode, selector, maxLength }) => {
      try {
        return jsonResult(await chrome.getContent({ mode, selector, maxLength }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_screenshot",
    "Ambil screenshot halaman aktif (viewport atau halaman penuh), kembalikan sebagai gambar MCP dan opsional simpan ke file.",
    {
      format: z.enum(["png", "jpeg"]).optional().default("png").describe("Format gambar."),
      quality: z.number().int().min(1).max(100).optional().default(85).describe("Kualitas kompresi untuk format jpeg (1-100)."),
      fullPage: z.boolean().optional().default(false).describe("Jika true, tangkap seluruh tinggi halaman."),
      savePath: z.string().optional().describe("Path file lokal opsional untuk menyimpan gambar screenshot."),
    },
    async ({ format, quality, fullPage, savePath }) => {
      try {
        const shot = await chrome.captureScreenshot({ format, quality, fullPage, savePath });
        const content: Array<
          | { type: "image"; data: string; mimeType: string }
          | { type: "text"; text: string }
        > = [
          {
            type: "image",
            data: shot.data,
            mimeType: shot.mimeType,
          },
        ];
        if (shot.savedTo) {
          content.push({
            type: "text",
            text: `Screenshot berhasil disimpan ke: ${shot.savedTo}`,
          });
        }
        return { content };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // =========================================================================
  // 4. DEBUGGING & INSPECTION (JS, CONSOLE, NETWORK)
  // =========================================================================

  server.tool(
    "chrome_evaluate",
    "Eksekusi ekspresi JavaScript pada konteks tab aktif di Google Chrome dan kembalikan hasilnya.",
    {
      expression: z.string().min(1).describe("Kode/ekspresi JavaScript yang akan dieksekusi (mendukung Promise/async IIFE)."),
      awaitPromise: z.boolean().optional().default(true).describe("Jika true, tunggu Promise selesai sebelum mengembalikan hasil."),
    },
    async ({ expression, awaitPromise }) => {
      try {
        const value = await chrome.evaluate(expression, awaitPromise);
        return jsonResult({ result: value });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_get_console_logs",
    "Ambil log console browser (log, warn, error, info, uncaught exception) yang terekam pada tab aktif.",
    {
      level: z
        .enum(["log", "info", "warning", "error", "debug"])
        .optional()
        .describe("Filter berdasarkan level console."),
      limit: z.number().int().positive().optional().default(100).describe("Jumlah entri terbaru maksimum."),
      clear: z.boolean().optional().default(false).describe("Jika true, bersihkan buffer log setelah dibaca."),
    },
    async ({ level, limit, clear }) => {
      try {
        await chrome.ensureAttached();
        const logs = chrome.getConsoleLogs({ level, limit, clear });
        return jsonResult({ count: logs.length, logs });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_get_network_requests",
    "Ambil daftar request & response jaringan (HTTP/XHR/Fetch/Document/Script) yang terekam pada tab aktif.",
    {
      urlFilter: z.string().optional().describe("Filter substring URL (case-insensitive)."),
      statusFilter: z.number().int().optional().describe("Filter kode status HTTP tertentu (mis. 404 atau 500)."),
      resourceType: z.string().optional().describe("Filter tipe resource (mis. Fetch, XHR, Document, Script)."),
      limit: z.number().int().positive().optional().default(100).describe("Jumlah request terbaru maksimum."),
      clear: z.boolean().optional().default(false).describe("Jika true, bersihkan buffer network setelah dibaca."),
    },
    async ({ urlFilter, statusFilter, resourceType, limit, clear }) => {
      try {
        await chrome.ensureAttached();
        const requests = chrome.getNetworkRequests({
          urlFilter,
          statusFilter,
          resourceType,
          limit,
          clear,
        });
        return jsonResult({ count: requests.length, requests });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "chrome_get_network_response_body",
    "Ambil isi body respons dari requestId tertentu yang diperoleh dari chrome_get_network_requests.",
    {
      requestId: z.string().min(1).describe("ID request jaringan dari hasil chrome_get_network_requests."),
      maxLength: z.number().int().positive().optional().default(50000).describe("Batas maksimum panjang teks respons."),
    },
    async ({ requestId, maxLength }) => {
      try {
        const res = await chrome.getNetworkResponseBody(requestId);
        const truncated = res.body.length > maxLength;
        return jsonResult({
          requestId,
          base64Encoded: res.base64Encoded,
          length: res.body.length,
          truncated,
          body: truncated ? res.body.slice(0, maxLength) + "\n...[truncated]" : res.body,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}
